// Ownership and sign-in: the setup code, recovery, sessions, cookies, cross-site protection,
// rate limits and the two recovery commands.
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildApp, buildRecoveryApp } from '../server/app.ts'
import {
  Auth,
  CLAIMED_FILE,
  generateCode,
  hashToken,
  LOCKOUT_RESET_FILE,
  normalizeCode,
  Pace,
  RecoveryNeededError,
  SETUP_TOKEN_FILE,
  Throttle,
} from '../server/auth/index.ts'
import { runCli } from '../server/cli.ts'
import { loadConfig } from '../server/config.ts'
import { Store } from '../server/db/index.ts'
import {
  claim,
  cookieOf,
  del,
  H,
  OWNER_PASSWORD,
  setupCode,
  signIn,
  start,
  testOptions,
  tmpDir,
} from './access-helpers.ts'
import { DB, PASSWORD, realV010 } from './helpers-db.ts'

const HOUR = 3_600_000
const DAY = 24 * HOUR
/** A clock the test moves by hand. */
const clock = (t = Date.parse('2027-01-10T08:00:00Z')) => ({
  now: () => t,
  advance: (ms: number) => {
    t += ms
  },
})
const post = (app: any, url: string, payload: unknown, headers: Record<string, string> = H) =>
  app.inject({ method: 'POST', url, headers, payload })
const cli = async (args: string[], dataDir: string, password?: string) => {
  const out: string[] = []
  const err: string[] = []
  const code = await runCli(args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    env: { FOCUS_DATA_DIR: dataDir },
    readPassword: async () => password ?? '',
  })
  return { code, out: out.join('\n'), err: err.join('\n') }
}

describe('claiming a fresh installation', () => {
  it('makes a setup code that is only in a private file, never in an answer or a log line', async () => {
    const logged: string[] = []
    const write = process.stdout.write.bind(process.stdout)
    process.stdout.write = ((chunk: any, ...rest: any[]) => {
      logged.push(String(chunk))
      return (write as any)(chunk, ...rest)
    }) as typeof process.stdout.write
    let built: Awaited<ReturnType<typeof start>>
    try {
      built = await start({ logger: { level: 'debug', requests: true } })
    } finally {
      process.stdout.write = write
    }
    const { app, dataDir, ownership, store } = built
    expect(ownership).toMatchObject({ claimed: false, created: true })
    const file = path.join(dataDir, SETUP_TOKEN_FILE)
    const code = setupCode(dataDir)
    expect(code).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){4}[0-9A-HJKMNP-TV-Z]{4}$/)
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    expect(fs.existsSync(path.join(dataDir, CLAIMED_FILE))).toBe(false)

    // The database holds a hash of the code, not the code.
    store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    const raw = fs.readFileSync(path.join(dataDir, DB))
    expect(raw.includes(code)).toBe(false)
    expect(raw.includes(normalizeCode(code))).toBe(false)

    // Nothing the server says over HTTP, and nothing it logs, contains it.
    const answers = [
      await app.inject({ url: '/api/session' }),
      await app.inject({ url: '/api/health' }),
      await app.inject({ url: '/api/state' }),
      await app.inject({ url: `/${SETUP_TOKEN_FILE}` }),
      await post(app, '/api/setup', { code: 'AAAA-AAAA-AAAA-AAAA-AAAA', password: OWNER_PASSWORD }),
    ]
    for (const a of answers) {
      expect(a.body).not.toContain(code)
      expect(JSON.stringify(a.headers)).not.toContain(code)
    }
    expect(logged.join('')).not.toContain(code)
    expect((await app.inject({ url: '/api/session' })).json()).toEqual({
      state: 'setup',
      claimed: false,
      role: null,
      version: expect.any(String),
      cookieMode: 'insecure-local',
      passwordMinLength: 10,
      configured: false,
      admin: false,
    })
    await app.close()
  })

  it('needs the code and a long enough password; a wrong or missing code never creates an owner', async () => {
    const { app, dataDir, auth } = await start()
    const code = setupCode(dataDir)
    // The 0.1.0 way (a password alone) no longer works.
    expect((await post(app, '/api/setup', { password: OWNER_PASSWORD })).statusCode).toBe(403)
    const wrong = await post(app, '/api/setup', { code: 'AAAA-AAAA-AAAA-AAAA-AAAA', password: OWNER_PASSWORD })
    expect(wrong.statusCode).toBe(403)
    expect(wrong.json().code).toBe('bad_setup_code')
    expect(wrong.headers['set-cookie']).toBeUndefined()
    expect((await post(app, '/api/setup', { code, password: 'short' })).json()).toMatchObject({
      code: 'weak_password',
    })
    expect(auth.ownerExists()).toBe(false)

    // The right code works however it is typed: lower case, spaces, no dashes.
    const typed = code.toLowerCase().replace(/-/g, ' ')
    const won = await post(app, '/api/setup', { code: typed, password: OWNER_PASSWORD })
    expect(won.statusCode).toBe(200)
    expect(won.json()).toMatchObject({ state: 'ready', claimed: true, role: 'owner' })
    const headers = { ...H, cookie: cookieOf(won) }
    expect((await app.inject({ url: '/api/state', headers })).statusCode).toBe(200)

    // The code is used up, the file is gone, and the marker is written.
    expect(fs.existsSync(path.join(dataDir, SETUP_TOKEN_FILE))).toBe(false)
    expect(fs.existsSync(path.join(dataDir, CLAIMED_FILE))).toBe(true)
    expect((await post(app, '/api/setup', { code, password: 'a second owner!' })).statusCode).toBe(409)
    expect(auth.currentSetupCode()).toBeNull()
    await app.close()
  })

  it('refuses an expired code exactly like a wrong one, and makes a new one at the next start', async () => {
    const time = clock()
    const first = await start({ now: time.now, setupCodeMs: 2 * HOUR })
    const old = setupCode(first.dataDir)
    const wrong = await post(first.app, '/api/setup', { code: 'BBBB-BBBB-BBBB-BBBB-BBBB', password: OWNER_PASSWORD })
    time.advance(2 * HOUR + 1)
    const expired = await post(first.app, '/api/setup', { code: old, password: OWNER_PASSWORD })
    expect(expired.statusCode).toBe(403)
    expect(expired.json()).toEqual(wrong.json())
    expect(first.auth.ownerExists()).toBe(false)
    await first.app.close()

    const second = await start({ now: time.now, setupCodeMs: 2 * HOUR }, first.dataDir)
    expect(second.ownership).toMatchObject({ claimed: false, created: true })
    const fresh = setupCode(second.dataDir)
    expect(fresh).not.toBe(old)
    expect((await post(second.app, '/api/setup', { code: old, password: OWNER_PASSWORD })).statusCode).toBe(403)
    expect((await post(second.app, '/api/setup', { code: fresh, password: OWNER_PASSWORD })).statusCode).toBe(200)
    await second.app.close()
  })

  it('keeps an unexpired code across a restart, so the one the operator just read still works', async () => {
    const first = await start()
    const code = setupCode(first.dataDir)
    await first.app.close()
    const second = await start({}, first.dataDir)
    expect(second.ownership).toMatchObject({ claimed: false, created: false })
    expect(setupCode(second.dataDir)).toBe(code)
    await second.app.close()
  })

  it('lets exactly one of two claims made at the same moment win', async () => {
    const { app, dataDir, store } = await start()
    const code = setupCode(dataDir)
    const both = await Promise.all([
      post(app, '/api/setup', { code, password: 'the first owner!' }),
      post(app, '/api/setup', { code, password: 'the second owner' }),
    ])
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 409])
    expect(Number((store.db.prepare('SELECT count(*) AS n FROM accounts').get() as any).n)).toBe(1)
    // Only the winner's password signs in.
    const winner = both[0].statusCode === 200 ? 'the first owner!' : 'the second owner'
    const loser = both[0].statusCode === 200 ? 'the second owner' : 'the first owner!'
    expect((await post(app, '/api/login', { password: winner })).statusCode).toBe(200)
    expect((await post(app, '/api/login', { password: loser })).statusCode).toBe(401)
    await app.close()
  })

  it('lets exactly one win when two processes claim through separate database connections', async () => {
    const dir = tmpDir()
    const a = new Store(dir)
    const b = new Store(dir)
    const authA = new Auth(a)
    const authB = new Auth(b)
    const { code } = authA.newSetupCode()
    const results = await Promise.allSettled([
      authA.claim(code, 'the first owner!', { ip: '192.0.2.1' }),
      authB.claim(code, 'the second owner', { ip: '192.0.2.2' }),
    ])
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    const lost = results.find((r) => r.status === 'rejected') as PromiseRejectedResult
    expect(lost.reason).toMatchObject({ status: 409, code: 'already_claimed' })
    expect(Number((a.db.prepare("SELECT count(*) AS n FROM accounts WHERE role = 'owner'").get() as any).n)).toBe(1)
    // The database itself refuses a second owner, whatever the code above it does.
    expect(() =>
      b.db
        .prepare(
          "INSERT INTO accounts (id, role, name, name_key, password_hash, created_at) VALUES ('x', 'owner', 'X', 'x', '', 0)",
        )
        .run(),
    ).toThrow()
    a.close()
    b.close()
  })

  it('slows down guessing of the setup code from one address', async () => {
    const time = clock()
    const { app, dataDir } = await start({ now: time.now })
    for (let i = 0; i < 5; i++)
      expect((await post(app, '/api/setup', { code: generateCode(5), password: OWNER_PASSWORD })).statusCode).toBe(403)
    const locked = await post(app, '/api/setup', { code: setupCode(dataDir), password: OWNER_PASSWORD })
    expect(locked.statusCode).toBe(429)
    expect(locked.headers['retry-after']).toBe('60')
    time.advance(61_000)
    expect((await post(app, '/api/setup', { code: setupCode(dataDir), password: OWNER_PASSWORD })).statusCode).toBe(200)
    await app.close()
  })
})

describe('an installation that was claimed never offers setup again', () => {
  const claimed = async () => {
    const built = await start()
    await claim(built.app, built.dataDir)
    await built.app.close()
    return built.dataDir
  }
  const locked = async (dir: string, reason: string) => {
    const err = await buildApp(testOptions(dir)).then(
      () => undefined,
      (e) => e,
    )
    expect(err).toBeInstanceOf(RecoveryNeededError)
    expect(err.reason).toBe(reason)
    expect(fs.existsSync(path.join(dir, SETUP_TOKEN_FILE))).toBe(false)
    const { app } = await buildRecoveryApp(testOptions(dir), err)
    const session = (await app.inject({ url: '/api/session' })).json()
    expect(session).toMatchObject({ state: 'recovery', claimed: true, role: null, recovery: { reason } })
    expect(session.recovery.steps.join(' ')).toMatch(/focus-admin (restore|reset-owner)/)
    // No paths or failure details in what anyone can read.
    expect(JSON.stringify(session)).not.toContain(dir)
    expect((await app.inject({ url: '/api/health' })).json()).toEqual({ ok: true })
    const setup = await post(app, '/api/setup', { code: 'AAAA-AAAA-AAAA-AAAA-AAAA', password: OWNER_PASSWORD })
    expect(setup.statusCode).toBe(503)
    expect(setup.json().code).toBe('recovery_needed')
    expect((await post(app, '/api/login', { password: OWNER_PASSWORD })).statusCode).toBe(503)
    expect((await app.inject({ url: '/api/state' })).statusCode).toBe(503)
    await app.close()
  }

  it('when the database is deleted: locked, and no new database is made', async () => {
    const dir = await claimed()
    for (const f of fs.readdirSync(dir).filter((f) => f.startsWith(DB))) fs.rmSync(path.join(dir, f))
    await locked(dir, 'database-missing')
    expect(fs.existsSync(path.join(dir, DB))).toBe(false)
    // The setup-token command does not hand out a code either.
    const token = await cli(['setup-token'], dir)
    expect(token.code).toBe(1)
    expect(token.out).toBe('')
    expect(fs.existsSync(path.join(dir, DB))).toBe(false)
  })

  it('when the database cannot be read: locked, and the file is left as it is', async () => {
    const dir = await claimed()
    for (const f of fs.readdirSync(dir).filter((f) => f.startsWith(`${DB}-`))) fs.rmSync(path.join(dir, f))
    const garbage = Buffer.from('this is not a database '.repeat(400))
    fs.writeFileSync(path.join(dir, DB), garbage)
    await locked(dir, 'database-damaged')
    expect(fs.readFileSync(path.join(dir, DB)).equals(garbage)).toBe(true)
  })

  it('when the database has no owner: locked until reset-owner is run on the server', async () => {
    const dir = await claimed()
    const store = new Store(dir)
    store.db.exec('DELETE FROM sessions; DELETE FROM accounts')
    store.close()
    await locked(dir, 'no-owner')

    const reset = await cli(['reset-owner'], dir, 'a brand new password')
    expect(reset.code).toBe(0)
    expect(reset.out).toContain('An owner account was created')
    const { app } = await buildApp(testOptions(dir))
    expect((await post(app, '/api/login', { password: 'a brand new password' })).statusCode).toBe(200)
    await app.close()
  })

  it('refuses to start without the marker when the database is damaged, rather than starting fresh', async () => {
    const dir = realV010()
    fs.writeFileSync(path.join(dir, DB), Buffer.from('this is not a database '.repeat(400)))
    await expect(buildApp(testOptions(dir))).rejects.toThrow(/cannot be read/)
    expect(fs.existsSync(path.join(dir, SETUP_TOKEN_FILE))).toBe(false)
  })
})

describe('the owner from 0.1.0', () => {
  it('signs in with the old password after the upgrade, is marked as claimed, and cannot be claimed again', async () => {
    const dir = realV010()
    const { app, store, ownership } = await buildApp(testOptions(dir))
    expect(ownership).toEqual({ claimed: true })
    expect(fs.existsSync(path.join(dir, CLAIMED_FILE))).toBe(true)
    expect(fs.existsSync(path.join(dir, SETUP_TOKEN_FILE))).toBe(false)
    expect((await post(app, '/api/setup', { code: generateCode(5), password: 'a new owner here' })).statusCode).toBe(
      409,
    )
    const headers = await signIn(app, { password: PASSWORD })
    expect((await app.inject({ url: '/api/account', headers })).json().account).toMatchObject({
      role: 'owner',
      layouts: 'all',
    })
    const events = (await app.inject({ url: '/api/audit', headers })).json().events.map((e: any) => e.event)
    expect(events).toEqual(expect.arrayContaining(['owner.upgraded', 'signin.success']))
    expect(store.getMeta('admin_hash')).toBeUndefined()
    await app.close()
  })
})

describe('sessions', () => {
  it('stores only a hash of the token, and a made-up or altered token is nobody', async () => {
    const { app, dataDir, store } = await start()
    const headers = await claim(app, dataDir)
    const token = headers.cookie.split('=')[1]
    expect(Buffer.from(token, 'base64url')).toHaveLength(32)
    const rows = store.db.prepare('SELECT token_hash FROM sessions').all() as any[]
    expect(rows).toEqual([{ token_hash: hashToken(token) }])
    store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    expect(fs.readFileSync(path.join(dataDir, DB)).includes(token)).toBe(false)
    for (const cookie of [
      `focus_session=${token.slice(0, -2)}xx`,
      `focus_session=${hashToken(token)}`,
      'focus_session=',
      `focus_admin=${token}`,
    ])
      expect((await app.inject({ url: '/api/state', headers: { cookie } })).statusCode).toBe(401)
    await app.close()
  })

  it('ends after a period without use, and in any case after its full lifetime', async () => {
    const time = clock()
    const { app, dataDir } = await start({ now: time.now, sessionIdleMs: 2 * DAY, sessionMaxMs: 5 * DAY })
    const idle = await claim(app, dataDir)
    const get = (headers: Record<string, string>) => app.inject({ url: '/api/state', headers })
    time.advance(2 * DAY - 1000)
    expect((await get(idle)).statusCode).toBe(200)
    // That request counted as use, so two more days are allowed from then.
    time.advance(2 * DAY - 1000)
    expect((await get(idle)).statusCode).toBe(200)
    time.advance(2 * DAY + 1000)
    const ended = await get(idle)
    expect(ended.statusCode).toBe(401)
    expect(ended.json().code).toBe('not_signed_in')
    // The dead cookie is cleared.
    expect(String(ended.headers['set-cookie'])).toMatch(/focus_session=;.*Max-Age=0/)

    // Used every day, a session still ends five days after sign-in.
    const busy = await signIn(app, { password: OWNER_PASSWORD })
    for (let day = 1; day <= 4; day++) {
      time.advance(DAY)
      expect((await get(busy)).statusCode, `day ${day}`).toBe(200)
    }
    time.advance(DAY)
    expect((await get(busy)).statusCode).toBe(401)
    await app.close()
  })

  it('gives a new token at every sign-in and ends the one the browser held', async () => {
    const { app, dataDir } = await start()
    const first = await claim(app, dataDir)
    const again = await app.inject({
      method: 'POST',
      url: '/api/login',
      headers: first,
      payload: { password: OWNER_PASSWORD },
    })
    const second = { ...H, cookie: cookieOf(again) }
    expect(second.cookie).not.toBe(first.cookie)
    expect((await app.inject({ url: '/api/state', headers: first })).statusCode).toBe(401)
    expect((await app.inject({ url: '/api/state', headers: second })).statusCode).toBe(200)
    await app.close()
  })

  it('changing the password needs the current one, ends every other session and replaces this one', async () => {
    const { app, dataDir } = await start()
    const here = await claim(app, dataDir)
    const elsewhere = await signIn(app, { password: OWNER_PASSWORD })
    const refused = await post(
      app,
      '/api/password',
      { currentPassword: 'not it', newPassword: 'the next password' },
      here,
    )
    expect(refused.statusCode).toBe(403)
    expect(refused.json().code).toBe('wrong_password')
    // The 0.1.0 body (a new password alone) is refused too.
    expect((await post(app, '/api/password', { password: 'the next password' }, here)).statusCode).toBe(403)
    expect(
      (await post(app, '/api/password', { currentPassword: OWNER_PASSWORD, newPassword: 'short' }, here)).json().code,
    ).toBe('weak_password')

    const changed = await post(
      app,
      '/api/password',
      { currentPassword: OWNER_PASSWORD, newPassword: 'the next password' },
      here,
    )
    expect(changed.statusCode).toBe(200)
    const renewed = { ...H, cookie: cookieOf(changed) }
    expect(renewed.cookie).not.toBe(here.cookie)
    expect((await app.inject({ url: '/api/state', headers: here })).statusCode).toBe(401)
    expect((await app.inject({ url: '/api/state', headers: elsewhere })).statusCode).toBe(401)
    expect((await app.inject({ url: '/api/state', headers: renewed })).statusCode).toBe(200)
    expect((await post(app, '/api/login', { password: OWNER_PASSWORD })).statusCode).toBe(401)
    expect((await post(app, '/api/login', { password: 'the next password' })).statusCode).toBe(200)
    await app.close()
  })

  it("lists the person's own sessions, ends one, signs out, and signs out everywhere", async () => {
    const { app, dataDir } = await start()
    const a = await claim(app, dataDir)
    const b = await signIn(app, { password: OWNER_PASSWORD })
    const c = await signIn(app, { password: OWNER_PASSWORD })
    const list = (await app.inject({ url: '/api/sessions', headers: a })).json().sessions
    expect(list).toHaveLength(3)
    expect(list.filter((s: any) => s.current)).toHaveLength(1)
    expect(JSON.stringify(list)).not.toContain(a.cookie.split('=')[1])

    const other = list.find((s: any) => !s.current)
    expect((await del(app, `/api/sessions/${other.id}`, a)).statusCode).toBe(200)
    expect((await del(app, '/api/sessions/nope', a)).statusCode).toBe(404)
    const alive = await Promise.all([b, c].map((h) => app.inject({ url: '/api/state', headers: h })))
    expect(alive.map((r) => r.statusCode).sort()).toEqual([200, 401])

    const out = await post(app, '/api/logout', {}, a)
    expect(out.statusCode).toBe(200)
    expect(String(out.headers['set-cookie'])).toMatch(/focus_session=;/)
    expect((await app.inject({ url: '/api/state', headers: a })).statusCode).toBe(401)

    const left = alive[0].statusCode === 200 ? b : c
    expect((await post(app, '/api/logout/all', {}, left)).json()).toMatchObject({ ok: true, revoked: 1 })
    expect((await app.inject({ url: '/api/state', headers: left })).statusCode).toBe(401)
    await app.close()
  })

  it('reset-owner on the server ends every session at once, even while the server runs', async () => {
    const { app, dataDir } = await start()
    const owner = await claim(app, dataDir)
    const made = await post(app, '/api/viewers', { name: 'Sam', layouts: ['home'] }, owner)
    const viewer = await signIn(app, { name: 'Sam', code: made.json().code })

    const weak = await cli(['reset-owner'], dataDir, 'short')
    expect(weak.code).toBe(1)
    expect(weak.err).toContain('at least 10 characters')
    expect((await app.inject({ url: '/api/state', headers: owner })).statusCode).toBe(200)

    const reset = await cli(['reset-owner'], dataDir, 'reset from the server')
    expect(reset.code).toBe(0)
    expect(reset.out).toContain('The owner password was changed')
    expect(reset.out).toContain('2 sessions ended')
    expect(reset.out + reset.err).not.toContain('reset from the server')
    expect((await app.inject({ url: '/api/state', headers: owner })).statusCode).toBe(401)
    expect((await app.inject({ url: '/api/account', headers: viewer })).statusCode).toBe(401)
    expect((await post(app, '/api/login', { password: OWNER_PASSWORD })).statusCode).toBe(401)
    const back = await signIn(app, { password: 'reset from the server' })
    const log = (await app.inject({ url: '/api/audit', headers: back })).json().events
    const line = log.find((e: any) => e.event === 'owner.reset')
    expect(line.detail).toMatchObject({ created: false, sessionsEnded: 2 })
    expect(JSON.stringify(log)).not.toContain('reset from the server')
    await app.close()
  })
})

describe('the session cookie', () => {
  const cookieLine = (res: any) => String([res.headers['set-cookie']].flat()[0])

  it('in the default mode is Secure, HttpOnly, SameSite=Strict, host-only, and refused over plain http with an explanation', async () => {
    const { app, dataDir } = await start({ insecureLocal: false })
    const code = setupCode(dataDir)
    expect((await app.inject({ url: '/api/session' })).json().cookieMode).toBe('secure')

    // Plain http: nothing is claimed and no cookie is set; the answer says what to do.
    const plain = await post(app, '/api/setup', { code, password: OWNER_PASSWORD })
    expect(plain.statusCode).toBe(400)
    expect(plain.json().code).toBe('insecure_connection')
    expect(plain.json().error).toContain('FOCUS_INSECURE_LOCAL=1')
    expect(plain.headers['set-cookie']).toBeUndefined()
    // A forwarded header from a proxy that is not trusted changes nothing.
    const spoofed = await post(
      app,
      '/api/setup',
      { code, password: OWNER_PASSWORD },
      { ...H, 'x-forwarded-proto': 'https' },
    )
    expect(spoofed.statusCode).toBe(400)

    // Over https (the browser says so in Origin), the claim works and the cookie is locked down.
    const https = { ...H, host: 'focus.home.example', origin: 'https://focus.home.example' }
    const won = await post(app, '/api/setup', { code, password: OWNER_PASSWORD }, https)
    expect(won.statusCode).toBe(200)
    const line = cookieLine(won)
    expect(line).toMatch(/^__Host-focus_session=[\w-]{43};/)
    expect(line).toContain('Secure')
    expect(line).toContain('HttpOnly')
    expect(line).toContain('SameSite=Strict')
    expect(line).toContain('Path=/')
    expect(line).not.toContain('Domain')
    expect(Number(/Max-Age=(\d+)/.exec(line)![1])).toBeGreaterThan(29 * 86400)
    expect((await app.inject({ url: '/api/state', headers: { cookie: cookieOf(won) } })).statusCode).toBe(200)
    expect((await post(app, '/api/login', { password: OWNER_PASSWORD })).json().code).toBe('insecure_connection')
    await app.close()
  })

  it('believes X-Forwarded-Proto only from a listed proxy', async () => {
    const { app, dataDir } = await start({ insecureLocal: false, trustedProxies: ['127.0.0.1'] })
    const won = await post(
      app,
      '/api/setup',
      { code: setupCode(dataDir), password: OWNER_PASSWORD },
      { ...H, 'x-forwarded-proto': 'https', 'x-forwarded-for': '192.0.2.44' },
    )
    expect(won.statusCode).toBe(200)
    expect(cookieLine(won)).toContain('Secure')
    const log = (await app.inject({ url: '/api/audit', headers: { cookie: cookieOf(won) } })).json().events
    expect(log.find((e: any) => e.event === 'setup.claimed').ip).toBe('192.0.2.44')
    await app.close()
  })

  it('in the explicit local mode works over plain http, without Secure, and says so', async () => {
    const { app, dataDir } = await start({ insecureLocal: true })
    const won = await post(app, '/api/setup', { code: setupCode(dataDir), password: OWNER_PASSWORD })
    const line = cookieLine(won)
    expect(line).toMatch(/^focus_session=/)
    expect(line).not.toContain('Secure')
    expect(line).toContain('HttpOnly')
    expect(line).toContain('SameSite=Strict')
    expect(line).toContain('Path=/')
    expect((await app.inject({ url: '/api/session' })).json().cookieMode).toBe('insecure-local')
    await app.close()
  })
})

describe('requests that change something', () => {
  it('need the x-focus header and must come from this site', async () => {
    const { app, dataDir } = await start({ trustedOrigins: ['https://dash.home.example'] })
    const owner = await claim(app, dataDir)
    const send = (extra: Record<string, string>, headers: Record<string, string> = owner) =>
      app.inject({
        method: 'POST',
        url: '/api/profiles',
        headers: { ...headers, host: 'focus.home.example:8090', ...extra },
        payload: { name: `Layout ${Math.random()}` },
      })

    const { 'x-focus': _dropped, ...noHeader } = owner
    const missing = await send({}, noHeader)
    expect(missing.statusCode).toBe(400)
    expect(missing.json().code).toBe('missing_header')

    const refusedHeaders: Record<string, string>[] = [
      { origin: 'https://evil.example' },
      { origin: 'http://focus.home.example:9999' },
      { origin: 'https://focus.home.example.evil.example' },
      { origin: 'null' },
      { 'sec-fetch-site': 'cross-site' },
      { 'sec-fetch-site': 'same-site' },
      { origin: 'http://focus.home.example:8090', 'sec-fetch-site': 'cross-site' },
    ]
    for (const bad of refusedHeaders) {
      const res = await send(bad)
      expect(res.statusCode, JSON.stringify(bad)).toBe(403)
      expect(res.json().code).toBe('bad_origin')
    }
    const acceptedHeaders: Record<string, string>[] = [
      {},
      { origin: 'http://focus.home.example:8090' },
      { origin: 'http://focus.home.example:8090', 'sec-fetch-site': 'same-origin' },
      // https in front of this server (a reverse proxy), same host.
      { origin: 'https://focus.home.example:8090' },
      // Another address, listed in FOCUS_TRUSTED_ORIGINS.
      { origin: 'https://dash.home.example', 'sec-fetch-site': 'cross-site' },
    ]
    for (const good of acceptedHeaders) expect((await send(good)).statusCode, JSON.stringify(good)).toBe(200)

    // Sign-in itself is protected the same way.
    const login = await app.inject({
      method: 'POST',
      url: '/api/login',
      headers: { ...H, origin: 'https://evil.example' },
      payload: { password: OWNER_PASSWORD },
    })
    expect(login.statusCode).toBe(403)
    expect(login.headers['set-cookie']).toBeUndefined()
    // No answer ever invites another site in.
    const preflight = await app.inject({
      method: 'OPTIONS',
      url: '/api/profiles',
      headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' },
    })
    expect(preflight.headers['access-control-allow-origin']).toBeUndefined()
    await app.close()
  })
})

describe('slowing down guessing', () => {
  it('locks one account after five wrong passwords, for longer each time, and a success clears it', async () => {
    const time = clock()
    const { app, dataDir } = await start({ now: time.now })
    await claim(app, dataDir)
    const attempt = (password: string) => post(app, '/api/login', { password })
    for (let i = 0; i < 5; i++) expect((await attempt('wrong password')).statusCode).toBe(401)
    const first = await attempt(OWNER_PASSWORD)
    expect(first.statusCode).toBe(429)
    expect(first.json()).toMatchObject({ code: 'too_many_attempts', retryAfter: 60 })
    expect(first.headers['retry-after']).toBe('60')

    time.advance(61_000)
    expect((await attempt('wrong again')).statusCode).toBe(401)
    expect((await attempt(OWNER_PASSWORD)).json().retryAfter).toBe(120)
    time.advance(121_000)
    expect((await attempt(OWNER_PASSWORD)).statusCode).toBe(200)
    // Cleared: the next mistakes start from nothing.
    for (let i = 0; i < 4; i++) expect((await attempt('wrong password')).statusCode).toBe(401)
    expect((await attempt(OWNER_PASSWORD)).statusCode).toBe(200)
    await app.close()
  })

  it('a neighbour guessing wrongly cannot keep the owner out: the lock is on account and address together', async () => {
    const time = clock()
    const waits: number[] = []
    const { app, dataDir } = await start({
      now: time.now,
      authSleep: async (ms) => {
        waits.push(ms)
      },
    })
    await claim(app, dataDir)
    const from = (remoteAddress: string, password: string) =>
      app.inject({ method: 'POST', url: '/api/login', headers: H, payload: { password }, remoteAddress })
    // Someone on the network guesses the owner password until they are locked out...
    for (let i = 0; i < 5; i++) expect((await from('192.168.1.66', 'a wrong guess')).statusCode).toBe(401)
    expect((await from('192.168.1.66', 'a wrong guess')).statusCode).toBe(429)
    // ...and the owner, at their own address, signs in at the first try.
    expect((await from('192.168.1.20', OWNER_PASSWORD)).statusCode).toBe(200)
    expect(waits).toEqual([])
    // The neighbour stays locked, with the right password too, and for longer each time.
    expect((await from('192.168.1.66', OWNER_PASSWORD)).statusCode).toBe(429)
    time.advance(61_000)
    expect((await from('192.168.1.66', 'another guess')).statusCode).toBe(401)
    expect((await from('192.168.1.66', OWNER_PASSWORD)).json()).toMatchObject({ retryAfter: 120 })
    await app.close()
  })

  it('slows every attempt on an account that is being guessed from many addresses, without refusing anyone', async () => {
    const time = clock()
    const waits: number[] = []
    const { app, dataDir } = await start({
      now: time.now,
      authSleep: async (ms) => {
        waits.push(ms)
      },
    })
    const owner = await claim(app, dataDir)
    await post(app, '/api/viewers', { name: 'Sam', layouts: [], password: 'a temporary one' }, owner)
    const from = (remoteAddress: string, payload: object) =>
      app.inject({ method: 'POST', url: '/api/login', headers: H, payload, remoteAddress })
    // Three guesses each from four addresses: no address is locked, the account has twelve mistakes.
    for (let a = 1; a <= 4; a++)
      for (let i = 0; i < 3; i++)
        expect((await from(`192.168.1.${100 + a}`, { password: 'guess' })).statusCode).toBe(401)
    expect(waits).toEqual([500, 1000])
    // The owner is made to wait a few seconds, and gets in.
    const ok = await from('192.168.1.20', { password: OWNER_PASSWORD })
    expect(ok.statusCode).toBe(200)
    expect(waits).toEqual([500, 1000, 2000])
    // It never grows past four seconds, and another account is not slowed at all.
    for (let i = 0; i < 3; i++) await from('192.168.1.105', { password: 'guess' })
    expect(Math.max(...waits)).toBe(4000)
    const before = waits.length
    expect((await from('192.168.1.21', { name: 'Sam', password: 'a temporary one' })).statusCode).toBe(200)
    expect(waits).toHaveLength(before)
    // A quarter of an hour without mistakes and the owner is not slowed any more.
    time.advance(16 * 60_000)
    expect((await from('192.168.1.20', { password: OWNER_PASSWORD })).statusCode).toBe(200)
    expect(waits).toHaveLength(before)
    await app.close()
  })

  it('focus-admin reset-owner clears the locks of a running server through a note in the data directory', async () => {
    const time = clock()
    const { app, dataDir, store } = await start({ now: time.now })
    await claim(app, dataDir)
    const attempt = (password: string) => post(app, '/api/login', { password })
    for (let i = 0; i < 6; i++) await attempt('wrong password')
    expect((await attempt(OWNER_PASSWORD)).statusCode).toBe(429)

    // What the command does, from its own process: a second connection to the same database.
    const other = new Store(dataDir)
    await new Auth(other).resetOwner('a brand new password')
    other.close()
    expect(fs.existsSync(path.join(dataDir, LOCKOUT_RESET_FILE))).toBe(true)
    expect(fs.readFileSync(path.join(dataDir, LOCKOUT_RESET_FILE), 'utf8')).not.toContain('brand new')

    const again = await attempt('a brand new password')
    expect(again.statusCode).toBe(200)
    // The note is used once and removed; the old password is gone and mistakes count from nothing.
    expect(fs.existsSync(path.join(dataDir, LOCKOUT_RESET_FILE))).toBe(false)
    for (let i = 0; i < 4; i++) expect((await attempt(OWNER_PASSWORD)).statusCode).toBe(401)
    expect((await attempt('a brand new password')).statusCode).toBe(200)
    expect(store.db.prepare("SELECT count(*) AS n FROM audit_log WHERE event = 'signin.locks_cleared'").get()).toEqual({
      n: 1,
    })
    await app.close()
  })

  it('the test-only switch takes the limits away, and is refused outside local development', async () => {
    expect(() => loadConfig({ FOCUS_TEST_RELAXED_LIMITS: '1' })).toThrow(/FOCUS_INSECURE_LOCAL=1/)
    expect(loadConfig({ FOCUS_TEST_RELAXED_LIMITS: '1', FOCUS_INSECURE_LOCAL: '1' }).relaxedLimits).toBe(true)
    expect(loadConfig({}).relaxedLimits).toBe(false)

    const { app, dataDir } = await start({ relaxedLimits: true, rateLimitMax: 3 })
    await claim(app, dataDir)
    for (let i = 0; i < 12; i++)
      expect((await post(app, '/api/login', { password: 'wrong password' })).statusCode).toBe(401)
    expect((await post(app, '/api/login', { password: OWNER_PASSWORD })).statusCode).toBe(200)
    await app.close()
  }, 30_000)

  it('the slow-down itself: free mistakes, doubling, a ceiling, and a window that forgets', () => {
    const time = clock()
    const p = new Pace({ free: 2, windowMs: 10_000, baseMs: 100, maxMs: 400, now: time.now })
    expect(p.delayMs('a')).toBe(0)
    p.fail('a')
    expect(p.delayMs('a')).toBe(0)
    p.fail('a')
    expect(p.delayMs('a')).toBe(100)
    for (let i = 0; i < 200; i++) p.fail('a')
    expect(p.delayMs('a')).toBe(400)
    expect(p.delayMs('b')).toBe(0)
    time.advance(10_001)
    expect(p.delayMs('a')).toBe(0)
    p.fail('a')
    p.fail('a')
    p.clear()
    expect(p.delayMs('a')).toBe(0)
  })

  it('answers the same for an unknown name, a wrong password and a disabled account', async () => {
    const { app, dataDir } = await start()
    const owner = await claim(app, dataDir)
    const made = await post(app, '/api/viewers', { name: 'Sam', layouts: [], password: 'a temporary one' }, owner)
    await app.inject({
      method: 'PATCH',
      url: `/api/viewers/${made.json().viewer.id}`,
      headers: owner,
      payload: { disabled: true },
    })
    const answers = await Promise.all([
      post(app, '/api/login', { name: 'Nobody', password: 'a temporary one' }),
      post(app, '/api/login', { name: 'Sam', password: 'not the password' }),
      post(app, '/api/login', { name: 'Sam', password: 'a temporary one' }),
      post(app, '/api/login', { name: 'Sam', code: 'AAAA-AAAA-AAAA' }),
    ])
    for (const a of answers) {
      expect(a.statusCode).toBe(401)
      expect(a.json()).toEqual(answers[0].json())
    }
    await app.close()
  })

  it('locks password changes after repeated wrong current passwords', async () => {
    const { app, dataDir } = await start()
    const owner = await claim(app, dataDir)
    for (let i = 0; i < 5; i++)
      expect(
        (await post(app, '/api/password', { currentPassword: 'nope', newPassword: 'the next password' }, owner))
          .statusCode,
      ).toBe(403)
    expect(
      (await post(app, '/api/password', { currentPassword: OWNER_PASSWORD, newPassword: 'the next password' }, owner))
        .statusCode,
    ).toBe(429)
    await app.close()
  })

  it('limits requests per address on setup, sign-in and password change', async () => {
    const { app, dataDir } = await start({ rateLimitMax: 3 })
    const owner = await claim(app, dataDir)
    const codes: number[] = []
    for (let i = 0; i < 4; i++) codes.push((await post(app, '/api/login', { password: OWNER_PASSWORD })).statusCode)
    expect(codes).toEqual([200, 200, 200, 429])
    const limited = await post(app, '/api/login', { password: OWNER_PASSWORD })
    expect(limited.json()).toMatchObject({ code: 'too_many_requests' })
    expect(limited.headers['retry-after']).toBeDefined()
    // Other routes are not limited.
    for (let i = 0; i < 6; i++) expect((await app.inject({ url: '/api/state', headers: owner })).statusCode).toBe(200)
    await app.close()
  })

  it('the lock itself: free tries, doubling, a ceiling, and forgetting', () => {
    const time = clock()
    const t = new Throttle({ free: 2, baseMs: 1000, maxMs: 8000, now: time.now, maxKeys: 3 })
    t.fail('a')
    expect(t.retryAfter('a')).toBe(0)
    t.fail('a')
    expect(t.retryAfter('a')).toBe(1)
    for (let i = 0; i < 10; i++) t.fail('a')
    expect(t.retryAfter('a')).toBe(8)
    expect(t.retryAfter('b')).toBe(0)
    t.succeed('a')
    expect(t.retryAfter('a')).toBe(0)
    // Only so many keys are remembered.
    for (const k of ['p', 'q', 'r', 's']) for (let i = 0; i < 2; i++) t.fail(k)
    expect(t.retryAfter('p')).toBe(0)
    expect(t.retryAfter('s')).toBe(1)
    time.advance(20_000)
    expect(t.retryAfter('s')).toBe(0)
  })
})

describe('focus-admin setup-token', () => {
  it('prints the current code, makes a new one when asked, and stops once there is an owner', async () => {
    const { app, dataDir } = await start()
    const shown = await cli(['setup-token'], dataDir)
    expect(shown.code).toBe(0)
    expect(shown.out).toBe(setupCode(dataDir))
    expect(shown.err).toContain('works once')

    const replaced = await cli(['setup-token', '--new'], dataDir)
    expect(replaced.out).not.toBe(shown.out)
    expect(replaced.out).toBe(setupCode(dataDir))
    // The running server takes the new code and refuses the old one, without a restart.
    expect((await post(app, '/api/setup', { code: shown.out, password: OWNER_PASSWORD })).statusCode).toBe(403)
    expect((await post(app, '/api/setup', { code: replaced.out, password: OWNER_PASSWORD })).statusCode).toBe(200)

    const after = await cli(['setup-token'], dataDir)
    expect(after.code).toBe(1)
    expect(after.out).toBe('')
    expect(after.err).toContain('already has an owner')
    expect((await cli(['setup-token', '--new'], dataDir)).code).toBe(1)
    await app.close()
  })

  it('works before the server has ever started, and the server then keeps that code', async () => {
    const dir = tmpDir()
    const shown = await cli(['setup-token'], dir)
    expect(shown.code).toBe(0)
    const { app, ownership } = await start({}, dir)
    expect(ownership).toMatchObject({ claimed: false, created: false })
    expect((await post(app, '/api/setup', { code: shown.out, password: OWNER_PASSWORD })).statusCode).toBe(200)
    await app.close()
  })

  it('is listed in help with reset-owner, and reset-owner refuses a directory with no database', async () => {
    const help = await cli(['help'], tmpDir())
    expect(help.out).toContain('setup-token')
    expect(help.out).toContain('reset-owner')
    const dir = tmpDir()
    const none = await cli(['reset-owner'], dir, 'a brand new password')
    expect(none.code).toBe(1)
    expect(none.err).toContain('There is no database')
    expect(fs.readdirSync(dir)).toEqual([])
    // A password given as an argument is refused, so it cannot end up in a process list.
    expect((await cli(['reset-owner', 'a brand new password'], dir)).code).toBe(2)
  })
})
