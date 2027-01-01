// Assistant access as it is stored: the owner's switch, the credentials, and the keys that make
// IDs and cursors opaque.
//
// A credential is `fha_` followed by 43 URL-safe characters (256 random bits). It is shown once,
// when it is made or rotated. The database keeps only:
//   verifier  SHA-256 of the credential. With 256 random bits a fast hash is enough: there is
//             nothing to guess, so a slow password hash would add cost and no safety.
//   lookup    twelve characters of a different hash, used to find the row. A request is accepted
//             only when the full verifier matches in a constant-time comparison, and a request
//             with an unknown credential is compared too, against a verifier that matches nothing.
//
// IDs. Layouts, groups and apps are named in the API by an HMAC of their internal id under a key
// kept in this installation. Internal ids are made from names ("media-player"), so handing them to
// a credential without the `catalog` permission would give the names away. The key is per
// installation, not per credential: an ID then stays the same when a credential is rotated or
// replaced, and it is the permission check, never the secrecy of an ID, that protects a record.
import crypto from 'node:crypto'
import {
  ASSISTANT_SCOPES,
  type AssistantScope,
  CREDENTIAL_PATTERN,
  CREDENTIAL_PREFIX,
} from '../../shared/assistant-api.ts'
import type { Store } from '../db/index.ts'

export const DEFAULT_EXPIRY_DAYS = 90
export const MAX_EXPIRY_DAYS = 366
export const MAX_CREDENTIALS = 50
const DAY = 86_400_000

export interface CredentialRecord {
  id: string
  name: string
  scopes: AssistantScope[]
  /** Internal layout ids this credential may see. Layouts that no longer exist are not listed. */
  layouts: string[]
  createdAt: number
  expiresAt: number
  revokedAt: number | null
  rotatedAt: number | null
  lastUsedAt: number | null
  lastUsedRoute: string | null
  lastWhoamiAt: number | null
  useCount: number
}

/** A credential as the owner sees it. It never carries the secret or the verifier. */
export interface CredentialInfo {
  id: string
  name: string
  scopes: AssistantScope[]
  layouts: string[]
  status: 'active' | 'expired' | 'revoked'
  createdAt: string
  expiresAt: string
  revokedAt: string | null
  rotatedAt: string | null
  lastUsedAt: string | null
  /** The last thing it asked for, for example "summary". Never the request itself. */
  lastUsedRoute: string | null
  /** The last time `focus-mcp test` (or any connection check) got through with this credential. */
  lastConnectionTestAt: string | null
  useCount: number
}

export type VerifyResult =
  { ok: true; credential: CredentialRecord } | { ok: false; code: 'unauthorized' | 'revoked' | 'expired' }

export class AssistantInputError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 400,
  ) {
    super(message)
  }
}

const iso = (ms: number) => new Date(ms).toISOString()
const isoOrNull = (ms: number | null) => (ms === null ? null : iso(ms))
const sha = (text: string) => crypto.createHash('sha256').update(text).digest()
const verifierOf = (credential: string) => sha(`focus-home-assistant-credential:${credential}`)
const lookupOf = (credential: string) => sha(`focus-home-assistant-lookup:${credential}`).toString('hex').slice(0, 12)
const NO_MATCH = sha('focus-home-assistant-credential:no such credential')

/** Puts scopes in the canonical order, drops unknown words, and always includes `status`. */
export function cleanScopes(input: unknown): AssistantScope[] {
  const asked = new Set(Array.isArray(input) ? input.map(String) : [])
  asked.add('status')
  return ASSISTANT_SCOPES.filter((scope) => asked.has(scope))
}

export class AssistantStore {
  private keyCache: Buffer | null = null

  constructor(
    private store: Store,
    readonly now: () => number,
  ) {}

  private get db() {
    return this.store.db
  }

  // ---------- Settings ----------

  private setting(key: string): string | undefined {
    return (
      this.db.prepare('SELECT value FROM assistant_settings WHERE key = ?').get(key) as { value: string } | undefined
    )?.value
  }
  private setSetting(key: string, value: string) {
    this.db
      .prepare(
        'INSERT INTO assistant_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      )
      .run(key, value)
  }

  /** The owner's switch. Off until the owner turns it on. */
  get enabled(): boolean {
    return this.setting('enabled') === '1'
  }
  setEnabled(on: boolean) {
    this.setSetting('enabled', on ? '1' : '0')
  }

  // ---------- Opaque IDs and cursors ----------

  private key(): Buffer {
    if (this.keyCache) return this.keyCache
    let stored = this.setting('id_key')
    if (!stored) {
      stored = crypto.randomBytes(32).toString('base64url')
      this.setSetting('id_key', stored)
    }
    this.keyCache = Buffer.from(stored, 'base64url')
    return this.keyCache
  }

  private derive(purpose: string, ...parts: string[]): Buffer {
    const mac = crypto.createHmac('sha256', this.key())
    mac.update(purpose)
    for (const part of parts) mac.update(`\0${part.length}:${part}`)
    return mac.digest()
  }

  /** The public ID of a layout, a group or an app. Stable, and says nothing about what it names. */
  publicId(kind: 'lay' | 'grp' | 'app', ...parts: string[]): string {
    return `${kind}_${this.derive(`id:${kind}`, ...parts)
      .toString('base64url')
      .slice(0, 22)}`
  }

  /** Encrypts a small value into a cursor only this installation can read or make. */
  sealCursor(value: Record<string, string | number>): string {
    const iv = crypto.randomBytes(12)
    const cipher = crypto.createCipheriv('aes-256-gcm', this.derive('cursor'), iv)
    const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()])
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url')
  }

  /** Reads a cursor back. Null when it was not made here, was altered, or is of another kind. */
  openCursor(cursor: string, kind: string): Record<string, string | number> | null {
    try {
      const raw = Buffer.from(cursor, 'base64url')
      if (raw.length < 29) return null
      const decipher = crypto.createDecipheriv('aes-256-gcm', this.derive('cursor'), raw.subarray(0, 12))
      decipher.setAuthTag(raw.subarray(12, 28))
      const text = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8')
      const value = JSON.parse(text)
      return value && typeof value === 'object' && value.k === kind ? value : null
    } catch {
      return null
    }
  }

  // ---------- Credentials ----------

  private existingLayouts(): Set<string> {
    return new Set((this.db.prepare('SELECT id FROM profiles').all() as { id: string }[]).map((r) => r.id))
  }

  private read(row: any): CredentialRecord {
    const layouts = (
      this.db
        .prepare(
          'SELECT l.layout_id AS id FROM assistant_credential_layouts l JOIN profiles p ON p.id = l.layout_id WHERE l.credential_id = ? ORDER BY l.layout_id',
        )
        .all(row.id) as { id: string }[]
    ).map((r) => r.id)
    return {
      id: row.id,
      name: row.name,
      scopes: cleanScopes(JSON.parse(row.scopes)),
      layouts,
      createdAt: Number(row.created_at),
      expiresAt: Number(row.expires_at),
      revokedAt: row.revoked_at === null ? null : Number(row.revoked_at),
      rotatedAt: row.rotated_at === null ? null : Number(row.rotated_at),
      lastUsedAt: row.last_used_at === null ? null : Number(row.last_used_at),
      lastUsedRoute: row.last_used_route ?? null,
      lastWhoamiAt: row.last_whoami_at === null ? null : Number(row.last_whoami_at),
      useCount: Number(row.use_count),
    }
  }

  info(c: CredentialRecord): CredentialInfo {
    return {
      id: c.id,
      name: c.name,
      scopes: c.scopes,
      layouts: c.layouts,
      status: c.revokedAt !== null ? 'revoked' : c.expiresAt <= this.now() ? 'expired' : 'active',
      createdAt: iso(c.createdAt),
      expiresAt: iso(c.expiresAt),
      revokedAt: isoOrNull(c.revokedAt),
      rotatedAt: isoOrNull(c.rotatedAt),
      lastUsedAt: isoOrNull(c.lastUsedAt),
      lastUsedRoute: c.lastUsedRoute,
      lastConnectionTestAt: isoOrNull(c.lastWhoamiAt),
      useCount: c.useCount,
    }
  }

  get(id: string): CredentialRecord | null {
    const row = this.db.prepare('SELECT * FROM assistant_credentials WHERE id = ?').get(id)
    return row ? this.read(row) : null
  }

  list(): CredentialInfo[] {
    return (this.db.prepare('SELECT * FROM assistant_credentials ORDER BY created_at DESC, id').all() as any[]).map(
      (row) => this.info(this.read(row)),
    )
  }

  private cleanName(input: unknown): string {
    const name = String(input ?? '')
      // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is removed
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .trim()
      .slice(0, 80)
    if (!name) throw new AssistantInputError('name_required', 'Give the credential a name, for example "Laptop".')
    return name
  }

  private cleanLayouts(input: unknown): string[] {
    const known = this.existingLayouts()
    const asked = [...new Set(Array.isArray(input) ? input.map(String) : [])]
    if (asked.length === 0)
      throw new AssistantInputError('layouts_required', 'Choose at least one layout this credential may see.')
    if (asked.some((id) => !known.has(id))) throw new AssistantInputError('no_such_layout', 'No such layout.')
    return asked
  }

  private cleanExpiry(days: unknown): number {
    const n = days === undefined || days === null ? DEFAULT_EXPIRY_DAYS : Number(days)
    if (!Number.isFinite(n) || n < 1 || n > MAX_EXPIRY_DAYS)
      throw new AssistantInputError('bad_expiry', `A credential can last between 1 and ${MAX_EXPIRY_DAYS} days.`)
    return this.now() + Math.round(n * DAY)
  }

  private setLayouts(id: string, layouts: string[]) {
    this.db.prepare('DELETE FROM assistant_credential_layouts WHERE credential_id = ?').run(id)
    const add = this.db.prepare('INSERT INTO assistant_credential_layouts (credential_id, layout_id) VALUES (?, ?)')
    for (const layout of layouts) add.run(id, layout)
  }

  private newSecret() {
    const secret = CREDENTIAL_PREFIX + crypto.randomBytes(32).toString('base64url')
    return { secret, lookup: lookupOf(secret), verifier: verifierOf(secret).toString('hex') }
  }

  /** Makes a credential. `secret` is returned here and never again. */
  create(input: { name?: unknown; scopes?: unknown; layouts?: unknown; expiresInDays?: unknown }): {
    credential: CredentialInfo
    secret: string
  } {
    const name = this.cleanName(input.name)
    const scopes = cleanScopes(input.scopes)
    const layouts = this.cleanLayouts(input.layouts)
    const expiresAt = this.cleanExpiry(input.expiresInDays)
    const made = this.newSecret()
    const id = `cred_${crypto.randomBytes(9).toString('base64url')}`
    return this.store.transaction(() => {
      const count = (this.db.prepare('SELECT COUNT(*) AS n FROM assistant_credentials').get() as { n: number }).n
      if (count >= MAX_CREDENTIALS)
        throw new AssistantInputError('too_many', 'Remove a credential that is no longer used before adding another.')
      this.db
        .prepare(
          'INSERT INTO assistant_credentials (id, name, lookup, verifier, scopes, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .run(id, name, made.lookup, made.verifier, JSON.stringify(scopes), this.now(), expiresAt)
      this.setLayouts(id, layouts)
      return { credential: this.info(this.get(id)!), secret: made.secret }
    })
  }

  private must(id: string): CredentialRecord {
    const found = this.get(id)
    if (!found) throw new AssistantInputError('no_such_credential', 'No such credential.', 404)
    return found
  }

  /** Changes the name, the permissions or the layouts. The secret stays the same. */
  update(id: string, patch: { name?: unknown; scopes?: unknown; layouts?: unknown }): CredentialInfo {
    return this.store.transaction(() => {
      const current = this.must(id)
      if (current.revokedAt !== null)
        throw new AssistantInputError('revoked', 'A revoked credential cannot be changed.', 409)
      if (patch.name !== undefined)
        this.db.prepare('UPDATE assistant_credentials SET name = ? WHERE id = ?').run(this.cleanName(patch.name), id)
      if (patch.scopes !== undefined)
        this.db
          .prepare('UPDATE assistant_credentials SET scopes = ? WHERE id = ?')
          .run(JSON.stringify(cleanScopes(patch.scopes)), id)
      if (patch.layouts !== undefined) this.setLayouts(id, this.cleanLayouts(patch.layouts))
      return this.info(this.must(id))
    })
  }

  /** Stops a credential for good. Its row stays, so the proposals it made keep their author. */
  revoke(id: string): CredentialInfo {
    const current = this.must(id)
    if (current.revokedAt === null)
      this.db.prepare('UPDATE assistant_credentials SET revoked_at = ? WHERE id = ?').run(this.now(), id)
    return this.info(this.must(id))
  }

  /** Replaces the secret. The old one stops working at once; everything else stays. */
  rotate(id: string, expiresInDays?: unknown): { credential: CredentialInfo; secret: string } {
    const current = this.must(id)
    if (current.revokedAt !== null)
      throw new AssistantInputError('revoked', 'A revoked credential cannot be rotated. Create a new one.', 409)
    const expiresAt =
      expiresInDays !== undefined || current.expiresAt <= this.now()
        ? this.cleanExpiry(expiresInDays)
        : current.expiresAt
    const made = this.newSecret()
    this.db
      .prepare('UPDATE assistant_credentials SET lookup = ?, verifier = ?, rotated_at = ?, expires_at = ? WHERE id = ?')
      .run(made.lookup, made.verifier, this.now(), expiresAt, id)
    return { credential: this.info(this.must(id)), secret: made.secret }
  }

  /** Removes a credential that can no longer be used. An active one must be revoked first. */
  remove(id: string) {
    const current = this.must(id)
    if (current.revokedAt === null && current.expiresAt > this.now())
      throw new AssistantInputError('still_active', 'Revoke the credential before removing it.', 409)
    this.db.prepare('DELETE FROM assistant_credentials WHERE id = ?').run(id)
  }

  /**
   * Checks a presented credential. Called on every request: nothing about a credential is
   * remembered between requests, so a revocation or an expiry holds from the very next one.
   */
  verify(presented: string | undefined): VerifyResult {
    const wellFormed = typeof presented === 'string' && CREDENTIAL_PATTERN.test(presented)
    const candidate = wellFormed ? (presented as string) : `${CREDENTIAL_PREFIX}malformed`
    const verifier = verifierOf(candidate)
    const rows = this.db
      .prepare('SELECT * FROM assistant_credentials WHERE lookup = ?')
      .all(lookupOf(candidate)) as any[]
    let match: any = null
    for (const row of rows) {
      const stored = Buffer.from(String(row.verifier), 'hex')
      if (stored.length === verifier.length && crypto.timingSafeEqual(stored, verifier)) match = row
    }
    // An unknown credential costs one comparison too, so "no such row" is not quicker to answer.
    if (rows.length === 0) crypto.timingSafeEqual(NO_MATCH, verifier)
    if (!wellFormed || !match) return { ok: false, code: 'unauthorized' }
    if (match.revoked_at !== null) return { ok: false, code: 'revoked' }
    if (Number(match.expires_at) <= this.now()) return { ok: false, code: 'expired' }
    return { ok: true, credential: this.read(match) }
  }

  /** Notes that a credential was used: when, and for which route. Never what was asked. */
  touch(id: string, route: string, connectionTest: boolean) {
    const now = this.now()
    this.db
      .prepare(
        'UPDATE assistant_credentials SET last_used_at = ?, last_used_route = ?, use_count = use_count + 1, last_whoami_at = CASE WHEN ? THEN ? ELSE last_whoami_at END WHERE id = ?',
      )
      .run(now, route, connectionTest ? 1 : 0, now, id)
  }
}

/** A fixed number of requests per minute for each key. Kept in memory; a restart starts afresh. */
export class RateLimiter {
  private windows = new Map<string, { start: number; count: number }>()
  constructor(
    private perMinute: number,
    private now: () => number,
  ) {}

  /** 0 when the request may go ahead, otherwise the seconds to wait. */
  take(key: string): number {
    const now = this.now()
    let w = this.windows.get(key)
    if (!w || now - w.start >= 60_000 || now < w.start) {
      w = { start: now, count: 0 }
      this.windows.delete(key)
      this.windows.set(key, w)
      while (this.windows.size > 2000) this.windows.delete(this.windows.keys().next().value as string)
    }
    if (w.count >= this.perMinute) return Math.min(3600, Math.max(1, Math.ceil((w.start + 60_000 - now) / 1000)))
    w.count++
    return 0
  }
}
