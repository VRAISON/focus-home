// Ownership, accounts, sign-in and sessions.
//
//   - One owner, any number of viewers (read-only household accounts limited to chosen layouts).
//   - A fresh installation is claimed with a one-time setup code that only someone with access to
//     the machine can read (`focus-admin setup-token`). See `setup.ts`.
//   - A session is an opaque random token in a cookie. Only its SHA-256 is stored, with the time it
//     was made and last used; it ends after a period of no use and, whatever happens, after a fixed
//     lifetime. Signing in, changing a password, a reset and disabling an account all end sessions.
//
// Routes never call this file to decide who may do what: they use the helpers on `AppContext`
// (see `access.ts`).
import crypto from 'node:crypto'
import type { Role, SessionInfo, Viewer } from '../../shared/types.ts'
import type { Store } from '../db/index.ts'
import { Audit } from './audit.ts'
import { generateCode, hashCode, hashToken, newToken, sameHash } from './codes.ts'
import { hashPassword, needsRehash, passwordProblem, verifyAgainstNothing, verifyPassword } from './passwords.ts'
import {
  isMarkedClaimed,
  readSetupToken,
  removeSetupToken,
  takeLockoutReset,
  writeClaimedMarker,
  writeLockoutReset,
  writeSetupToken,
} from './setup.ts'
import { Pace, Throttle } from './throttle.ts'

export { Audit } from './audit.ts'
export { generateCode, hashCode, hashToken, normalizeCode } from './codes.ts'
export {
  hashPassword,
  legacyHashPassword,
  MAX_PASSWORD,
  MIN_PASSWORD,
  needsRehash,
  passwordProblem,
  verifyPassword,
} from './passwords.ts'
export { SECRETS_KEY_FILE, SecretBox, SecretsKeyError } from './secrets.ts'
export {
  CLAIMED_FILE,
  isMarkedClaimed,
  LOCKOUT_RESET_FILE,
  RecoveryNeededError,
  type RecoveryReason,
  SETUP_TOKEN_FILE,
} from './setup.ts'
export { Pace, Throttle } from './throttle.ts'

const HOUR = 3_600_000
const DAY = 24 * HOUR
export const DEFAULT_SESSION_IDLE_MS = 7 * DAY
export const DEFAULT_SESSION_MAX_MS = 30 * DAY
export const DEFAULT_SETUP_CODE_MS = 24 * HOUR
export const SIGNIN_CODE_MS = 24 * HOUR
/** How often "last used" is written for a session that is in constant use. */
const TOUCH_EVERY_MS = 60_000
const MAX_SESSIONS_PER_ACCOUNT = 20
const MAX_VIEWERS = 50

export interface AuthOptions {
  now?: () => number
  /** A session ends after this long without a request. */
  sessionIdleMs?: number
  /** A session ends this long after sign-in, whatever happens. */
  sessionMaxMs?: number
  /** How long a setup code can be used. */
  setupCodeMs?: number
  /**
   * For tests and development only (FOCUS_TEST_RELAXED_LIMITS): no lock and no slow-down on
   * setup, sign-in and password change. Never set on a real installation.
   */
  relaxedLimits?: boolean
  /** Waits this many milliseconds. For tests, which do not want to wait. */
  sleep?: (ms: number) => Promise<void>
}

/** Who is making a request. */
export interface Principal {
  accountId: string
  role: Role
  name: string
  /** Layout ids this person may see; `'all'` for the owner. */
  layouts: string[] | 'all'
  /** May see system metrics. Always true for the owner. */
  showMetrics: boolean
  mustChangePassword: boolean
  sessionId: string
  sessionExpiresAt: number
}

export interface RequestMeta {
  ip: string
  userAgent?: string
}

/** A refusal with a plain message for the person, a status for HTTP and a stable code for the interface. */
export class AuthError extends Error {
  status: number
  code: string
  retryAfter?: number
  constructor(status: number, code: string, message: string, retryAfter?: number) {
    super(message)
    this.name = 'AuthError'
    this.status = status
    this.code = code
    this.retryAfter = retryAfter
  }
}

const tooMany = (seconds: number) =>
  new AuthError(
    429,
    'too_many_attempts',
    `Too many attempts. Try again in ${seconds < 90 ? `${seconds} seconds` : `${Math.ceil(seconds / 60)} minutes`}.`,
    seconds,
  )
const BAD_SETUP_CODE = () =>
  new AuthError(
    403,
    'bad_setup_code',
    'That setup code is not right, or it has expired. Run "focus-admin setup-token" on the server to see the current one.',
  )
const BAD_SIGN_IN = () => new AuthError(401, 'invalid_credentials', 'That name, password or code is not right.')

interface AccountRow {
  id: string
  role: Role
  name: string
  name_key: string
  password_hash: string
  must_change: number
  layouts: string
  show_metrics: number
  disabled: number
  created_at: number
  last_seen_at: number | null
}

const nameKey = (name: string) => name.trim().toLowerCase()
const cleanLayouts = (v: unknown): string[] | null =>
  Array.isArray(v) && v.every((x) => typeof x === 'string' && x.length <= 200) ? [...new Set(v as string[])] : null

export class Auth {
  readonly audit: Audit
  readonly now: () => number
  readonly idleMs: number
  readonly maxMs: number
  readonly setupCodeMs: number
  private byAddress: Throttle
  private byAccountAndAddress: Throttle
  private accountPace: Pace
  private passwordChange: Throttle
  private setupByAddress: Throttle
  private relaxed: boolean
  private sleep: (ms: number) => Promise<void>
  private lastLockoutReset: string | undefined

  constructor(
    private store: Store,
    opts: AuthOptions = {},
  ) {
    this.now = opts.now ?? Date.now
    this.idleMs = opts.sessionIdleMs ?? DEFAULT_SESSION_IDLE_MS
    this.maxMs = opts.sessionMaxMs ?? DEFAULT_SESSION_MAX_MS
    this.setupCodeMs = opts.setupCodeMs ?? DEFAULT_SETUP_CODE_MS
    this.audit = new Audit(store, this.now)
    this.relaxed = !!opts.relaxedLimits
    this.sleep = opts.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
    // Five wrong passwords for one account FROM ONE ADDRESS lock that pair for a minute, then two,
    // four… up to fifteen. The lock is not on the account alone: if it were, anyone on the network
    // could keep the owner out for good by guessing wrongly every few minutes.
    this.byAccountAndAddress = new Throttle({ free: 5, baseMs: 60_000, maxMs: 15 * 60_000, now: this.now })
    // What holds for the account as a whole is a slow-down. After ten wrong passwords in a quarter
    // of an hour, from anywhere, every attempt on that account waits (half a second, doubling to
    // four) before it is looked at. Nobody is refused by it.
    this.accountPace = new Pace({ free: 10, windowMs: 15 * 60_000, baseMs: 500, maxMs: 4000, now: this.now })
    // One address gets more room, because a household shares one.
    this.byAddress = new Throttle({ free: 20, baseMs: 60_000, maxMs: 15 * 60_000, now: this.now })
    // Changing a password needs a session, so only the person signed in can trip this one.
    this.passwordChange = new Throttle({ free: 5, baseMs: 60_000, maxMs: 15 * 60_000, now: this.now })
    this.setupByAddress = new Throttle({ free: 5, baseMs: 60_000, maxMs: 60 * 60_000, now: this.now })
  }

  private get db() {
    return this.store.db
  }
  private get dataDir() {
    return this.store.dataDir
  }

  // ---------- Ownership ----------

  ownerExists(): boolean {
    return !!this.db.prepare("SELECT 1 FROM accounts WHERE role = 'owner'").get()
  }

  /**
   * Called at every start. With an owner: makes sure the marker exists and no setup code is left.
   * Without one: makes sure a usable setup code exists, and says whether a new one was made.
   */
  prepare(): { claimed: true } | { claimed: false; created: boolean; expiresAt: number } {
    if (this.ownerExists()) {
      writeClaimedMarker(this.dataDir, this.now(), 'found an owner at start')
      this.db.prepare("DELETE FROM one_time_codes WHERE purpose = 'setup'").run()
      removeSetupToken(this.dataDir)
      return { claimed: true }
    }
    const current = this.currentSetupCode()
    if (current) return { claimed: false, created: false, expiresAt: current.expiresAt }
    return { claimed: false, created: true, expiresAt: this.newSetupCode().expiresAt }
  }

  /** The setup code that works right now, if the file and the database agree and it has not expired. */
  currentSetupCode(): { code: string; expiresAt: number } | null {
    const row = this.db.prepare("SELECT code_hash, expires_at FROM one_time_codes WHERE purpose = 'setup'").get() as
      | { code_hash: string; expires_at: number }
      | undefined
    const code = readSetupToken(this.dataDir)
    if (!row || !code || Number(row.expires_at) <= this.now() || !sameHash(hashCode(code), row.code_hash)) return null
    return { code, expiresAt: Number(row.expires_at) }
  }

  /** Replaces the setup code. Refused once there is an owner. */
  newSetupCode(): { code: string; expiresAt: number } {
    if (this.ownerExists()) throw new AuthError(409, 'already_claimed', 'This FOCUS Home already has an owner.')
    const code = generateCode(5)
    const at = this.now()
    const expiresAt = at + this.setupCodeMs
    this.db
      .prepare(
        "INSERT INTO one_time_codes (purpose, account_id, code_hash, created_at, expires_at) VALUES ('setup', '', ?, ?, ?) ON CONFLICT (purpose, account_id) DO UPDATE SET code_hash = excluded.code_hash, created_at = excluded.created_at, expires_at = excluded.expires_at",
      )
      .run(hashCode(code), at, expiresAt)
    writeSetupToken(this.dataDir, code)
    this.audit.record('setup.code_created', { detail: { expiresAt: new Date(expiresAt).toISOString() } })
    return { code, expiresAt }
  }

  private setupCodeMatches(code: string): boolean {
    const row = this.db.prepare("SELECT code_hash, expires_at FROM one_time_codes WHERE purpose = 'setup'").get() as
      | { code_hash: string; expires_at: number }
      | undefined
    // Compare even when there is nothing to compare with, so the answer takes the same time.
    const match = sameHash(hashCode(code), row?.code_hash ?? hashCode('none'))
    return !!row && match && Number(row.expires_at) > this.now()
  }

  /**
   * Claims a fresh installation: checks the setup code, creates the owner and uses the code up, all
   * in one database transaction. Of two claims made at the same moment exactly one succeeds.
   */
  async claim(code: unknown, password: unknown, meta: RequestMeta): Promise<{ token: string; expiresAt: number }> {
    const wait = this.relaxed ? 0 : this.setupByAddress.retryAfter(meta.ip)
    if (wait) throw tooMany(wait)
    if (this.ownerExists()) throw new AuthError(409, 'already_claimed', 'This FOCUS Home already has an owner.')
    const problem = passwordProblem(password)
    if (problem) throw new AuthError(400, 'weak_password', problem)
    const refuse = () => {
      this.setupByAddress.fail(meta.ip)
      this.audit.record('setup.failure', { ip: meta.ip, repeat: true })
      return BAD_SETUP_CODE()
    }
    if (typeof code !== 'string' || !this.setupCodeMatches(code)) throw refuse()
    // The slow part happens outside the transaction; the code is checked again inside it.
    const hash = await hashPassword(password as string)
    const at = this.now()
    const won = this.store.transaction(() => {
      if (this.ownerExists()) return 'claimed' as const
      if (!this.setupCodeMatches(code)) return 'bad' as const
      this.db
        .prepare(
          "INSERT INTO accounts (id, role, name, name_key, password_hash, created_at, password_changed_at) VALUES ('owner', 'owner', 'Owner', 'owner', ?, ?, ?)",
        )
        .run(hash, at, at)
      this.db.prepare("DELETE FROM one_time_codes WHERE purpose = 'setup'").run()
      this.audit.record('setup.claimed', { accountId: 'owner', accountName: 'Owner', ip: meta.ip })
      return 'won' as const
    })
    if (won === 'claimed') throw new AuthError(409, 'already_claimed', 'This FOCUS Home already has an owner.')
    if (won === 'bad') throw refuse()
    writeClaimedMarker(this.dataDir, at, 'setup code')
    removeSetupToken(this.dataDir)
    this.setupByAddress.succeed(meta.ip)
    return this.issue('owner', meta)
  }

  /**
   * Local recovery (`focus-admin reset-owner`): sets the owner's password, creating the owner if the
   * database has none, and ends every session of every account.
   */
  async resetOwner(password: unknown): Promise<{ created: boolean; sessionsEnded: number }> {
    const problem = passwordProblem(password)
    if (problem) throw new AuthError(400, 'weak_password', problem)
    const hash = await hashPassword(password as string)
    const at = this.now()
    const result = this.store.transaction(() => {
      const created = !this.ownerExists()
      if (created)
        this.db
          .prepare(
            "INSERT INTO accounts (id, role, name, name_key, password_hash, created_at, password_changed_at) VALUES ('owner', 'owner', 'Owner', 'owner', ?, ?, ?)",
          )
          .run(hash, at, at)
      else
        this.db
          .prepare(
            "UPDATE accounts SET password_hash = ?, must_change = 0, disabled = 0, password_changed_at = ? WHERE role = 'owner'",
          )
          .run(hash, at)
      const sessionsEnded = Number(this.db.prepare('DELETE FROM sessions').run().changes)
      this.db.prepare("DELETE FROM one_time_codes WHERE purpose = 'setup'").run()
      this.audit.record('owner.reset', {
        accountId: 'owner',
        accountName: 'Owner',
        detail: { by: 'focus-admin reset-owner on the server', created, sessionsEnded },
      })
      return { created, sessionsEnded }
    })
    writeClaimedMarker(this.dataDir, at, 'reset-owner')
    removeSetupToken(this.dataDir)
    // A server that is running keeps its sign-in locks in memory: leave it a note to forget them.
    writeLockoutReset(this.dataDir, at)
    this.clearLocks()
    return result
  }

  /** Forgets every sign-in lock and slow-down. */
  clearLocks() {
    for (const t of [
      this.byAddress,
      this.byAccountAndAddress,
      this.accountPace,
      this.passwordChange,
      this.setupByAddress,
    ])
      t.clear()
  }

  /** Acts on the note `focus-admin reset-owner` leaves in the data directory, once. */
  private heedLockoutReset() {
    const note = takeLockoutReset(this.dataDir)
    if (!note || note === this.lastLockoutReset) return
    this.lastLockoutReset = note
    this.clearLocks()
    this.audit.record('signin.locks_cleared', { detail: { by: 'focus-admin reset-owner on the server' } })
  }

  // ---------- Sign-in ----------

  private account(id: string): AccountRow | undefined {
    return this.db.prepare('SELECT * FROM accounts WHERE id = ?').get(id) as AccountRow | undefined
  }

  /**
   * Signs in with a password, or with a one-time sign-in code. Leaving the name out means the owner.
   * Every refusal reads the same, whether the name, the password or the account's state is the cause.
   * `replaces` is the session token the browser already holds, if any; it is ended.
   */
  async signIn(
    input: { name?: unknown; password?: unknown; code?: unknown },
    meta: RequestMeta,
    replaces?: string,
  ): Promise<{ token: string; expiresAt: number; role: Role; mustChangePassword: boolean }> {
    const named = typeof input.name === 'string' && input.name.trim() !== ''
    const key = named ? nameKey(input.name as string).slice(0, 80) : 'owner'
    const pair = `${key}\n${meta.ip}`
    this.heedLockoutReset()
    if (!this.relaxed) {
      const wait = Math.max(this.byAddress.retryAfter(meta.ip), this.byAccountAndAddress.retryAfter(pair))
      if (wait) throw tooMany(wait)
      const delay = this.accountPace.delayMs(key)
      if (delay) await this.sleep(delay)
    }

    const row = (
      named
        ? this.db.prepare('SELECT * FROM accounts WHERE name_key = ?').get(key)
        : this.db.prepare("SELECT * FROM accounts WHERE role = 'owner'").get()
    ) as AccountRow | undefined
    let ok = false
    let usedCode = false
    if (typeof input.code === 'string' && input.code.trim()) {
      const code = row
        ? (this.db
            .prepare("SELECT code_hash, expires_at FROM one_time_codes WHERE purpose = 'signin' AND account_id = ?")
            .get(row.id) as { code_hash: string; expires_at: number } | undefined)
        : undefined
      ok =
        sameHash(hashCode(input.code), code?.code_hash ?? hashCode('none')) &&
        !!code &&
        Number(code.expires_at) > this.now()
      usedCode = ok
    } else if (typeof input.password === 'string' && row?.password_hash)
      ok = await verifyPassword(input.password, row.password_hash)
    else await verifyAgainstNothing(String(input.password ?? ''))

    if (ok && row && usedCode) {
      // A code works once: only the request that removes it gets in.
      const used = this.db
        .prepare("DELETE FROM one_time_codes WHERE purpose = 'signin' AND account_id = ? AND expires_at > ?")
        .run(row.id, this.now())
      ok = Number(used.changes) === 1
    }
    if (!ok || !row || row.disabled) {
      this.byAddress.fail(meta.ip)
      this.byAccountAndAddress.fail(pair)
      this.accountPace.fail(key)
      // The name that was typed is not kept: people type passwords into the wrong box.
      this.audit.record('signin.failure', {
        accountId: row?.id ?? null,
        accountName: row?.name ?? null,
        ip: meta.ip,
        repeat: true,
      })
      throw BAD_SIGN_IN()
    }
    this.byAccountAndAddress.succeed(pair)
    this.byAddress.succeed(meta.ip)
    if (usedCode) this.db.prepare('UPDATE accounts SET must_change = 1 WHERE id = ?').run(row.id)
    else if (needsRehash(row.password_hash))
      // An older hash (for example from 0.1.0) is replaced now that the password is known to be right.
      this.db
        .prepare('UPDATE accounts SET password_hash = ? WHERE id = ?')
        .run(await hashPassword(input.password as string), row.id)
    if (replaces) this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(replaces))
    const session = this.issue(row.id, meta)
    this.audit.record('signin.success', {
      accountId: row.id,
      accountName: row.name,
      ip: meta.ip,
      detail: usedCode ? { with: 'one-time code' } : undefined,
    })
    return { ...session, role: row.role, mustChangePassword: usedCode || !!row.must_change }
  }

  // ---------- Sessions ----------

  private issue(accountId: string, meta: RequestMeta): { token: string; expiresAt: number } {
    const token = newToken()
    const at = this.now()
    const expiresAt = at + this.maxMs
    this.db.prepare('DELETE FROM sessions WHERE expires_at <= ? OR last_seen_at <= ?').run(at, at - this.idleMs)
    this.db
      .prepare(
        'INSERT INTO sessions (token_hash, id, account_id, created_at, last_seen_at, expires_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        hashToken(token),
        crypto.randomBytes(8).toString('hex'),
        accountId,
        at,
        at,
        expiresAt,
        meta.ip.slice(0, 64),
        String(meta.userAgent ?? '').slice(0, 200),
      )
    // One account cannot pile up sessions without limit: the oldest go first.
    this.db
      .prepare(
        'DELETE FROM sessions WHERE account_id = ? AND token_hash NOT IN (SELECT token_hash FROM sessions WHERE account_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?)',
      )
      .run(accountId, accountId, MAX_SESSIONS_PER_ACCOUNT)
    this.db.prepare('UPDATE accounts SET last_seen_at = ? WHERE id = ?').run(at, accountId)
    return { token, expiresAt }
  }

  /** Who a session token belongs to, or null when it is unknown, expired, unused for too long, or its account is disabled. */
  authenticate(token: string | undefined): Principal | null {
    if (!token || token.length > 200) return null
    const hash = hashToken(token)
    const s = this.db
      .prepare(
        'SELECT s.id AS sid, s.last_seen_at AS seen, s.expires_at AS expires, a.* FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE s.token_hash = ?',
      )
      .get(hash) as (AccountRow & { sid: string; seen: number; expires: number }) | undefined
    if (!s) return null
    const at = this.now()
    if (at >= Number(s.expires) || at - Number(s.seen) >= this.idleMs || s.disabled) {
      this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hash)
      return null
    }
    if (at - Number(s.seen) >= TOUCH_EVERY_MS) {
      this.db.prepare('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?').run(at, hash)
      this.db.prepare('UPDATE accounts SET last_seen_at = ? WHERE id = ?').run(at, s.id)
    }
    return {
      accountId: s.id,
      role: s.role,
      name: s.name,
      layouts: s.role === 'owner' ? 'all' : (JSON.parse(s.layouts) as string[]),
      showMetrics: s.role === 'owner' || !!s.show_metrics,
      mustChangePassword: !!s.must_change,
      sessionId: s.sid,
      sessionExpiresAt: Number(s.expires),
    }
  }

  signOut(token: string | undefined, meta: RequestMeta) {
    if (!token) return
    const p = this.authenticate(token)
    this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token))
    if (p) this.audit.record('signout', { accountId: p.accountId, accountName: p.name, ip: meta.ip })
  }

  listSessions(p: Principal): SessionInfo[] {
    const at = this.now()
    return (
      this.db
        .prepare(
          'SELECT * FROM sessions WHERE account_id = ? AND expires_at > ? AND last_seen_at > ? ORDER BY last_seen_at DESC',
        )
        .all(p.accountId, at, at - this.idleMs) as any[]
    ).map((r) => ({
      id: r.id,
      current: r.id === p.sessionId,
      createdAt: new Date(Number(r.created_at)).toISOString(),
      lastSeenAt: new Date(Number(r.last_seen_at)).toISOString(),
      expiresAt: new Date(Math.min(Number(r.expires_at), Number(r.last_seen_at) + this.idleMs)).toISOString(),
      ip: r.ip,
      userAgent: r.user_agent,
    }))
  }

  /** Ends one of the person's own sessions. */
  revokeSession(p: Principal, sessionId: string, meta: RequestMeta): boolean {
    const n = Number(
      this.db.prepare('DELETE FROM sessions WHERE account_id = ? AND id = ?').run(p.accountId, sessionId).changes,
    )
    if (n)
      this.audit.record('sessions.revoked', {
        accountId: p.accountId,
        accountName: p.name,
        ip: meta.ip,
        detail: { sessions: n, why: 'signed out one session' },
      })
    return n > 0
  }

  /** Ends every session of an account ("sign out everywhere"). Returns how many ended. */
  revokeAll(accountId: string, why: string, meta?: RequestMeta): number {
    const a = this.account(accountId)
    const n = Number(this.db.prepare('DELETE FROM sessions WHERE account_id = ?').run(accountId).changes)
    this.audit.record('sessions.revoked', {
      accountId,
      accountName: a?.name ?? null,
      ip: meta?.ip ?? null,
      detail: { sessions: n, why },
    })
    return n
  }

  /**
   * Changes the signed-in person's own password. The current password is required, except when the
   * account was told to choose a new one (a temporary password or a one-time code was just used).
   * Every session of the account ends and a new one is returned for this browser.
   */
  async changePassword(
    p: Principal,
    current: unknown,
    next: unknown,
    meta: RequestMeta,
  ): Promise<{ token: string; expiresAt: number }> {
    const key = `password:${p.accountId}`
    const wait = this.relaxed ? 0 : this.passwordChange.retryAfter(key)
    if (wait) throw tooMany(wait)
    const row = this.account(p.accountId)
    if (!row) throw new AuthError(401, 'not_signed_in', 'Sign in to continue.')
    if (!row.must_change) {
      const ok = typeof current === 'string' && (await verifyPassword(current, row.password_hash))
      if (!ok) {
        this.passwordChange.fail(key)
        this.audit.record('password.change_refused', {
          accountId: row.id,
          accountName: row.name,
          ip: meta.ip,
          repeat: true,
        })
        throw new AuthError(403, 'wrong_password', 'The current password is not right.')
      }
    }
    const problem = passwordProblem(next)
    if (problem) throw new AuthError(400, 'weak_password', problem)
    const hash = await hashPassword(next as string)
    this.passwordChange.succeed(key)
    return this.store.transaction(() => {
      this.db
        .prepare('UPDATE accounts SET password_hash = ?, must_change = 0, password_changed_at = ? WHERE id = ?')
        .run(hash, this.now(), row.id)
      const ended = Number(this.db.prepare('DELETE FROM sessions WHERE account_id = ?').run(row.id).changes)
      this.db.prepare("DELETE FROM one_time_codes WHERE purpose = 'signin' AND account_id = ?").run(row.id)
      this.audit.record('password.changed', {
        accountId: row.id,
        accountName: row.name,
        ip: meta.ip,
        detail: { sessionsEnded: ended },
      })
      return this.issue(row.id, meta)
    })
  }

  // ---------- Viewers (household accounts) ----------

  private toViewer(r: AccountRow): Viewer {
    const at = this.now()
    const code = this.db
      .prepare("SELECT expires_at FROM one_time_codes WHERE purpose = 'signin' AND account_id = ? AND expires_at > ?")
      .get(r.id, at) as { expires_at: number } | undefined
    const sessions = this.db
      .prepare('SELECT count(*) AS n FROM sessions WHERE account_id = ? AND expires_at > ? AND last_seen_at > ?')
      .get(r.id, at, at - this.idleMs) as { n: number }
    return {
      id: r.id,
      name: r.name,
      layouts: JSON.parse(r.layouts),
      showMetrics: !!r.show_metrics,
      disabled: !!r.disabled,
      hasPassword: !!r.password_hash,
      mustChangePassword: !!r.must_change,
      codeExpiresAt: code ? new Date(Number(code.expires_at)).toISOString() : null,
      createdAt: new Date(Number(r.created_at)).toISOString(),
      lastSeenAt: r.last_seen_at ? new Date(Number(r.last_seen_at)).toISOString() : null,
      sessions: Number(sessions.n),
    }
  }

  listViewers(): Viewer[] {
    return (
      this.db.prepare("SELECT * FROM accounts WHERE role = 'viewer' ORDER BY name_key").all() as unknown as AccountRow[]
    ).map((r) => this.toViewer(r))
  }

  private viewerRow(id: string): AccountRow {
    const r = this.account(id)
    if (r?.role !== 'viewer') throw new AuthError(404, 'no_such_viewer', 'No such viewer.')
    return r
  }

  private checkName(name: unknown, exceptId?: string): string {
    const clean = typeof name === 'string' ? name.trim().replace(/\s+/g, ' ') : ''
    if (!clean || clean.length > 40)
      throw new AuthError(400, 'bad_name', 'Give the viewer a name of up to 40 characters.')
    const taken = this.db.prepare('SELECT id FROM accounts WHERE name_key = ?').get(nameKey(clean)) as
      | { id: string }
      | undefined
    if (taken && taken.id !== exceptId)
      throw new AuthError(409, 'name_taken', 'That name is already in use. Choose another.')
    return clean
  }

  private checkLayouts(layouts: unknown): string[] {
    const list = cleanLayouts(layouts)
    if (!list) throw new AuthError(400, 'bad_layouts', 'Choose the layouts this viewer may see.')
    const unknown = list.filter((id) => !this.store.getProfile(id))
    if (unknown.length) throw new AuthError(400, 'unknown_layout', 'One of the chosen layouts does not exist.')
    return list
  }

  private setSigninCode(accountId: string): { code: string; codeExpiresAt: string } {
    const code = generateCode(3)
    const at = this.now()
    this.db
      .prepare(
        "INSERT INTO one_time_codes (purpose, account_id, code_hash, created_at, expires_at) VALUES ('signin', ?, ?, ?, ?) ON CONFLICT (purpose, account_id) DO UPDATE SET code_hash = excluded.code_hash, created_at = excluded.created_at, expires_at = excluded.expires_at",
      )
      .run(accountId, hashCode(code), at, at + SIGNIN_CODE_MS)
    return { code, codeExpiresAt: new Date(at + SIGNIN_CODE_MS).toISOString() }
  }

  /**
   * Creates a viewer. With `password` the owner sets a temporary password; without, a one-time
   * sign-in code is made and returned once. Either way the viewer chooses their own password at
   * first sign-in.
   */
  async createViewer(
    input: { name?: unknown; layouts?: unknown; showMetrics?: unknown; password?: unknown },
    meta: RequestMeta,
  ): Promise<{ viewer: Viewer; code?: string; codeExpiresAt?: string }> {
    const name = this.checkName(input.name)
    const layouts = this.checkLayouts(input.layouts ?? [])
    const withPassword = typeof input.password === 'string' && input.password !== ''
    if (withPassword) {
      const problem = passwordProblem(input.password)
      if (problem) throw new AuthError(400, 'weak_password', problem)
    }
    const count = this.db.prepare("SELECT count(*) AS n FROM accounts WHERE role = 'viewer'").get() as { n: number }
    if (Number(count.n) >= MAX_VIEWERS)
      throw new AuthError(400, 'too_many_viewers', `There can be at most ${MAX_VIEWERS} viewers.`)
    const hash = withPassword ? await hashPassword(input.password as string) : ''
    const id = `v_${crypto.randomBytes(6).toString('hex')}`
    const at = this.now()
    return this.store.transaction(() => {
      // The name is checked again now that nothing can happen in between.
      this.checkName(name)
      this.db
        .prepare(
          "INSERT INTO accounts (id, role, name, name_key, password_hash, must_change, layouts, show_metrics, created_at, password_changed_at) VALUES (?, 'viewer', ?, ?, ?, 1, ?, ?, ?, ?)",
        )
        .run(
          id,
          name,
          nameKey(name),
          hash,
          JSON.stringify(layouts),
          input.showMetrics ? 1 : 0,
          at,
          withPassword ? at : null,
        )
      const code = withPassword ? undefined : this.setSigninCode(id)
      this.audit.record('viewer.created', {
        accountId: id,
        accountName: name,
        ip: meta.ip,
        detail: {
          layouts,
          showMetrics: !!input.showMetrics,
          firstSignIn: withPassword ? 'temporary password' : 'one-time code',
        },
      })
      return { viewer: this.toViewer(this.viewerRow(id)), ...code }
    })
  }

  /** Changes a viewer's name, layouts, metrics permission or disabled state. Disabling ends their sessions. */
  updateViewer(
    id: string,
    patch: { name?: unknown; layouts?: unknown; showMetrics?: unknown; disabled?: unknown },
    meta: RequestMeta,
  ): Viewer {
    return this.store.transaction(() => {
      const r = this.viewerRow(id)
      const name = patch.name === undefined ? r.name : this.checkName(patch.name, id)
      const layouts =
        patch.layouts === undefined ? (JSON.parse(r.layouts) as string[]) : this.checkLayouts(patch.layouts)
      const showMetrics = patch.showMetrics === undefined ? !!r.show_metrics : !!patch.showMetrics
      const disabled = patch.disabled === undefined ? !!r.disabled : !!patch.disabled
      this.db
        .prepare('UPDATE accounts SET name = ?, name_key = ?, layouts = ?, show_metrics = ?, disabled = ? WHERE id = ?')
        .run(name, nameKey(name), JSON.stringify(layouts), showMetrics ? 1 : 0, disabled ? 1 : 0, id)
      if (disabled !== !!r.disabled) {
        let sessionsEnded = 0
        if (disabled) {
          sessionsEnded = Number(this.db.prepare('DELETE FROM sessions WHERE account_id = ?').run(id).changes)
          this.db.prepare("DELETE FROM one_time_codes WHERE purpose = 'signin' AND account_id = ?").run(id)
        }
        this.audit.record(disabled ? 'viewer.disabled' : 'viewer.enabled', {
          accountId: id,
          accountName: name,
          ip: meta.ip,
          detail: disabled ? { sessionsEnded } : undefined,
        })
      }
      if (name !== r.name || JSON.stringify(layouts) !== r.layouts || showMetrics !== !!r.show_metrics)
        this.audit.record('viewer.updated', {
          accountId: id,
          accountName: name,
          ip: meta.ip,
          detail: { layouts, showMetrics },
        })
      return this.toViewer(this.viewerRow(id))
    })
  }

  /** The owner sets a temporary password for a viewer. Their sessions end; they choose their own at next sign-in. */
  async setViewerPassword(id: string, password: unknown, meta: RequestMeta): Promise<Viewer> {
    this.viewerRow(id)
    const problem = passwordProblem(password)
    if (problem) throw new AuthError(400, 'weak_password', problem)
    const hash = await hashPassword(password as string)
    return this.store.transaction(() => {
      const r = this.viewerRow(id)
      this.db
        .prepare('UPDATE accounts SET password_hash = ?, must_change = 1, password_changed_at = ? WHERE id = ?')
        .run(hash, this.now(), id)
      const sessionsEnded = Number(this.db.prepare('DELETE FROM sessions WHERE account_id = ?').run(id).changes)
      this.db.prepare("DELETE FROM one_time_codes WHERE purpose = 'signin' AND account_id = ?").run(id)
      this.audit.record('viewer.password_set', {
        accountId: id,
        accountName: r.name,
        ip: meta.ip,
        detail: { sessionsEnded },
      })
      return this.toViewer(this.viewerRow(id))
    })
  }

  /** Makes a new one-time sign-in code for a viewer, replacing any unused one. Shown once. */
  newSigninCode(id: string, meta: RequestMeta): { viewer: Viewer; code: string; codeExpiresAt: string } {
    const r = this.viewerRow(id)
    if (r.disabled) throw new AuthError(409, 'viewer_disabled', 'This viewer is disabled. Enable them first.')
    const code = this.setSigninCode(id)
    this.audit.record('viewer.code_created', { accountId: id, accountName: r.name, ip: meta.ip })
    return { viewer: this.toViewer(r), ...code }
  }

  removeViewer(id: string, meta: RequestMeta) {
    this.store.transaction(() => {
      const r = this.viewerRow(id)
      this.db.prepare('DELETE FROM sessions WHERE account_id = ?').run(id)
      this.db.prepare('DELETE FROM one_time_codes WHERE account_id = ?').run(id)
      this.db.prepare('DELETE FROM accounts WHERE id = ?').run(id)
      this.audit.record('viewer.removed', { accountId: id, accountName: r.name, ip: meta.ip })
    })
  }

  revokeViewerSessions(id: string, meta: RequestMeta): number {
    this.viewerRow(id)
    return this.revokeAll(id, 'ended by the owner', meta)
  }

  /**
   * Forgets layouts that no longer exist in every viewer's list, so a new layout that happens to
   * get an old id is not shared by accident. Call it whenever layouts may have been removed.
   */
  pruneLayouts() {
    const existing = new Set(this.store.listProfiles().map((p) => p.id))
    for (const r of this.db
      .prepare("SELECT id, layouts FROM accounts WHERE role = 'viewer'")
      .all() as unknown as AccountRow[]) {
      const list = JSON.parse(r.layouts) as string[]
      const kept = list.filter((id) => existing.has(id))
      if (kept.length !== list.length)
        this.db.prepare('UPDATE accounts SET layouts = ? WHERE id = ?').run(JSON.stringify(kept), r.id)
    }
  }

  /** True when the data directory was claimed at some point, whatever the database says now. */
  markedClaimed(): boolean {
    return isMarkedClaimed(this.dataDir)
  }
}
