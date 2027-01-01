import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { buildApp } from '../server/app.ts'
import { hashPassword, legacyHashPassword, needsRehash, verifyPassword } from '../server/auth/index.ts'
import { PRODUCTION_COST, setPasswordCostForTests } from '../server/auth/passwords.ts'
import { ConfigError, loadConfig } from '../server/config.ts'
import { pick } from '../server/integrations/http-json.ts'
import { parseLines } from '../server/integrations/prometheus.ts'
import { emptyProfile } from '../shared/defaults.ts'
import { claim, del, H, OWNER_PASSWORD, start as startServer, testOptions, tmpDir as tmp } from './access-helpers.ts'
import { TEST_PASSWORD_COST } from './setup.ts'

const start = (extra = {}) => startServer(extra)
const signedIn = (app: any, dataDir: string) => claim(app, dataDir)

describe('first start', () => {
  it('creates an empty Home layout and an Example layout, and shows them to nobody until there is an owner', async () => {
    const { app, dataDir } = await start()
    expect((await app.inject({ url: '/api/state' })).statusCode).toBe(401)
    expect((await app.inject({ url: '/api/session' })).json()).toMatchObject({
      state: 'setup',
      claimed: false,
      role: null,
      configured: false,
      admin: false,
    })
    const h = await signedIn(app, dataDir)
    const state = (await app.inject({ url: '/api/state', headers: h })).json()
    expect(state.profiles.map((p: any) => p.id).sort()).toEqual(['demo', 'home'])
    expect(state.profile.id).toBe('demo')
    expect(state.profile.apps.every((a: any) => a.demo)).toBe(true)
    expect(state.session).toMatchObject({ state: 'ready', claimed: true, role: 'owner', configured: true, admin: true })
    await app.close()
  })
})

describe('owner', () => {
  it('refuses changes without a sign-in and without the request header', async () => {
    const { app } = await start()
    const body = emptyProfile('home', 'Home')
    expect((await app.inject({ method: 'PUT', url: '/api/profiles/home', headers: H, payload: body })).statusCode).toBe(
      401,
    )
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: '/api/profiles/home',
          headers: { 'content-type': 'application/json' },
          payload: body,
        })
      ).statusCode,
    ).toBe(400)
    expect((await app.inject({ url: '/api/integrations' })).statusCode).toBe(401)
    expect((await app.inject({ url: '/api/export' })).statusCode).toBe(401)
    await app.close()
  })

  it('is claimed once with the setup code, then signs in with the password', async () => {
    const { app, dataDir } = await start()
    const h = await signedIn(app, dataDir)
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/setup',
          headers: H,
          payload: { code: 'AAAA-AAAA-AAAA-AAAA-AAAA', password: 'another one entirely' },
        })
      ).statusCode,
    ).toBe(409)
    expect((await app.inject({ url: '/api/session', headers: h })).json()).toMatchObject({ role: 'owner', admin: true })
    expect(
      (await app.inject({ method: 'POST', url: '/api/login', headers: H, payload: { password: 'wrong' } })).statusCode,
    ).toBe(401)
    expect(
      (await app.inject({ method: 'POST', url: '/api/login', headers: H, payload: { password: OWNER_PASSWORD } }))
        .statusCode,
    ).toBe(200)
    await app.close()
  })

  it('locks sign-in for a minute after five wrong passwords', async () => {
    const { app, dataDir } = await start()
    await signedIn(app, dataDir)
    for (let i = 0; i < 5; i++)
      await app.inject({ method: 'POST', url: '/api/login', headers: H, payload: { password: 'no' } })
    const locked = await app.inject({
      method: 'POST',
      url: '/api/login',
      headers: H,
      payload: { password: OWNER_PASSWORD },
    })
    expect(locked.statusCode).toBe(429)
    expect(locked.json()).toMatchObject({ code: 'too_many_attempts', retryAfter: 60 })
    await app.close()
  })

  it('hashes at the production cost unless the test suite says otherwise, and only the test suite can', async () => {
    expect(PRODUCTION_COST).toEqual({ N: 65536, r: 8, p: 2 })
    expect(Object.isFrozen(PRODUCTION_COST)).toBe(true)
    // The rest of the suite runs at a small cost (tests/setup.ts).
    const cheap = await hashPassword('secret one')
    expect(cheap).toMatch(/^scrypt\$N=1024,r=8,p=1\$/)
    setPasswordCostForTests(null)
    try {
      // A hash made at a small cost is outdated under the real one, so it would be replaced.
      expect(needsRehash(cheap)).toBe(true)
      expect(await verifyPassword('secret one', cheap)).toBe(true)
      // Outside the test runner the switch does nothing but throw.
      const runner = process.env.VITEST
      delete process.env.VITEST
      try {
        expect(() => setPasswordCostForTests(TEST_PASSWORD_COST)).toThrow(/only be changed by the test suite/)
      } finally {
        process.env.VITEST = runner
      }
      expect(await hashPassword('secret one')).toMatch(/^scrypt\$N=65536,r=8,p=2\$/)
    } finally {
      setPasswordCostForTests(TEST_PASSWORD_COST)
    }
  }, 60_000)

  it('stores passwords as salted hashes, and still reads the form 0.1.0 wrote', async () => {
    // At the production cost: this is the one place the real settings are exercised.
    setPasswordCostForTests(null)
    onTestFinished(() => setPasswordCostForTests(TEST_PASSWORD_COST))
    const a = await hashPassword('secret one'),
      b = await hashPassword('secret one')
    expect(a).not.toBe(b)
    expect(a).toMatch(/^scrypt\$N=65536,r=8,p=2\$/)
    expect(await verifyPassword('secret one', a)).toBe(true)
    expect(await verifyPassword('secret two', a)).toBe(false)
    expect(needsRehash(a)).toBe(false)
    const old = legacyHashPassword('secret one')
    expect(await verifyPassword('secret one', old)).toBe(true)
    expect(await verifyPassword('secret two', old)).toBe(false)
    expect(needsRehash(old)).toBe(true)
    expect(await verifyPassword('secret one', 'not a hash')).toBe(false)
  }, 60_000)
})

describe('saving', () => {
  it('keeps a saved layout across a restart and writes it to the YAML file', async () => {
    const first = await start()
    const h = await signedIn(first.app, first.dataDir)
    const p = emptyProfile('home', 'Home')
    p.apps.push({
      id: 'nas',
      name: 'TrueNAS',
      url: 'https://nas.home.example',
      categoryId: 'network',
      favorite: true,
      health: { enabled: true },
    })
    p.settings.clock.hour12 = false
    expect(
      (await first.app.inject({ method: 'PUT', url: '/api/profiles/home', headers: h, payload: p })).statusCode,
    ).toBe(200)
    const yaml = fs.readFileSync(path.join(first.dataDir, 'focus.yaml'), 'utf8')
    expect(yaml).toContain('name: TrueNAS')
    await first.app.close()

    const again = await buildApp(testOptions(first.dataDir))
    // The session is a row in the database, so it is still good after a restart.
    const state = (await again.app.inject({ url: '/api/state?profile=home', headers: h })).json()
    expect(state.profile.apps[0]).toMatchObject({ name: 'TrueNAS', favorite: true })
    expect(state.profile.settings.clock.hour12).toBe(false)
    await again.app.close()
  })

  it('reads a YAML file that was edited while the server was stopped', async () => {
    const dataDir = tmp(),
      file = path.join(dataDir, 'focus.yaml')
    fs.writeFileSync(
      file,
      'default: lab\nprofiles:\n  - id: lab\n    name: Lab\n    categories:\n      - { id: tools, name: Tools }\n    apps:\n      - { name: Grafana, url: "https://grafana.home.example", category: Tools }\n',
    )
    const { app } = await buildApp(testOptions(dataDir, { configFile: file }))
    const state = (await app.inject({ url: '/api/state', headers: await claim(app, dataDir) })).json()
    expect(state.profile).toMatchObject({ id: 'lab', name: 'Lab' })
    expect(state.profile.apps[0]).toMatchObject({ name: 'Grafana', categoryId: 'tools' })
    await app.close()
  })

  it('creates, makes default and deletes layouts, but never the last one', async () => {
    const { app, dataDir } = await start()
    const h = await signedIn(app, dataDir)
    const made = (
      await app.inject({ method: 'POST', url: '/api/profiles', headers: h, payload: { name: 'Kids', from: 'demo' } })
    ).json()
    expect(made.profile.id).toBe('kids')
    expect(made.profile.apps.length).toBeGreaterThan(20)
    await app.inject({ method: 'POST', url: '/api/profiles/kids/default', headers: h, payload: {} })
    expect((await app.inject({ url: '/api/state', headers: h })).json().profile.id).toBe('kids')
    expect((await del(app, '/api/profiles/demo', h)).statusCode).toBe(200)
    expect((await del(app, '/api/profiles/home', h)).statusCode).toBe(200)
    const last = await del(app, '/api/profiles/kids', h)
    expect(last.statusCode).toBe(400)
    expect(last.json().error).toContain('last layout')
    await app.close()
  })
})

describe('integration secrets', () => {
  it('never sends a stored secret to the browser and keeps it when saved again empty', async () => {
    const { app, store, dataDir } = await start()
    const h = await signedIn(app, dataDir)
    const inst = {
      id: 'p1',
      type: 'portainer',
      name: 'Portainer',
      enabled: false,
      config: { url: 'https://portainer.home.example', apiKey: 'ptr_secret_value' },
    }
    const saved = (await app.inject({ method: 'PUT', url: '/api/integrations/p1', headers: h, payload: inst })).json()
    const mine = saved.instances.find((i: any) => i.id === 'p1')
    expect(mine.config.apiKey).toBe('')
    expect(mine.hasSecret.apiKey).toBe(true)
    expect(JSON.stringify((await app.inject({ url: '/api/integrations', headers: h })).json())).not.toContain(
      'ptr_secret_value',
    )
    expect(JSON.stringify((await app.inject({ url: '/api/metrics', headers: h })).json())).not.toContain(
      'ptr_secret_value',
    )
    await app.inject({
      method: 'PUT',
      url: '/api/integrations/p1',
      headers: h,
      payload: { ...inst, name: 'Renamed', config: { url: 'https://portainer.home.example', apiKey: '' } },
    })
    expect(store.listIntegrations().find((i) => i.id === 'p1')).toMatchObject({
      name: 'Renamed',
      config: { apiKey: 'ptr_secret_value' },
    })
    await app.close()
  })
})

describe('integration helpers', () => {
  it('reads metric lines and JSON paths', () => {
    expect(parseLines('gpu.util | GPU | % | 100 | avg(DCGM_FI_DEV_GPU_UTIL)\n# note\n')).toEqual([
      { key: 'gpu.util', label: 'GPU', unit: '%', max: 100, expr: 'avg(DCGM_FI_DEV_GPU_UTIL)' },
    ])
    expect(() => parseLines('broken line')).toThrow()
    expect(pick({ a: { b: [{ c: 7 }] } }, 'a.b[0].c')).toBe(7)
    expect(pick({ a: 1 }, 'x.y')).toBeUndefined()
  })
})

describe('liveness', () => {
  it('answers without a sign-in, a layout or any integration', async () => {
    const { app, store } = await start({ configFile: undefined })
    for (const p of store.listProfiles()) store.deleteProfile(p.id)
    for (const i of store.listIntegrations()) store.deleteIntegration(i.id)
    const res = await app.inject({ url: '/api/health' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ ok: true })
    expect(res.headers['cache-control']).toBe('no-store')
    await app.close()
  })

  it('closes the database and stops its timers when the server closes', async () => {
    const { app, store, dataDir } = await start()
    await app.close()
    expect(() => store.getMeta('anything')).toThrow()
    // A clean close leaves no write-ahead files, so the directory can be copied or reopened at once.
    expect(fs.readdirSync(dataDir).filter((f) => /-(wal|shm)$/.test(f))).toEqual([])
    const again = await buildApp(testOptions(dataDir))
    expect((await again.app.inject({ url: '/api/state', headers: await claim(again.app, dataDir) })).statusCode).toBe(
      200,
    )
    await again.app.close()
  })

  it('serves an uploaded image with its own strict content policy', async () => {
    const { app, dataDir } = await start()
    const headers = await signedIn(app, dataDir)
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#336699"/></svg>',
    ).toString('base64')
    const up = await app.inject({
      method: 'POST',
      url: '/api/icons',
      headers,
      payload: { data: svg, mime: 'image/svg+xml' },
    })
    const res = await app.inject({ url: `/api/icons/${up.json().icon.slice(5)}`, headers })
    expect(res.statusCode).toBe(200)
    // A drawing is stored as pixels: what is served can never carry a script.
    expect(up.json().icon).toMatch(/^file:[a-f0-9]{32}\.png$/)
    expect(res.headers['content-type']).toBe('image/png')
    expect(res.headers['x-content-type-options']).toBe('nosniff')
    expect(res.headers['content-security-policy']).toContain('sandbox')
    expect(res.headers['cache-control']).toContain('private')
    // Without a sign-in an uploaded image is not served at all.
    expect((await app.inject({ url: `/api/icons/${up.json().icon.slice(5)}` })).statusCode).toBe(401)
    const page = (await app.inject({ url: '/api/session' })).headers
    expect(page['content-security-policy']).toContain("default-src 'self'")
    expect(page['content-security-policy']).toContain("script-src 'self'")
    expect(page['content-security-policy']).toContain("frame-ancestors 'none'")
    expect(page['content-security-policy']).not.toContain('upgrade-insecure-requests')
    expect(page['x-content-type-options']).toBe('nosniff')
    expect(page['x-frame-options']).toBe('DENY')
    expect(page['referrer-policy']).toBe('no-referrer')
    expect(page['cache-control']).toBe('no-store')
    expect(page['access-control-allow-origin']).toBeUndefined()
    await app.close()
  })
})

describe('settings from the environment', () => {
  it('uses safe defaults when nothing is set', () => {
    const c = loadConfig({})
    expect(c).toMatchObject({
      dataDir: path.resolve('data'),
      configFile: path.resolve('data', 'focus.yaml'),
      webDir: path.resolve('dist/web'),
      legacyAdminPassword: false,
      allowedHosts: [],
      insecureLocal: false,
      trustedOrigins: [],
      trustedProxies: [],
      sessionIdleMs: 7 * 86_400_000,
      sessionMaxMs: 30 * 86_400_000,
      setupCodeMs: 86_400_000,
      port: 8090,
      host: '0.0.0.0',
      log: { level: 'warn', requests: false },
      snapshotKeep: 5,
    })
  })

  it('reads every variable', () => {
    const c = loadConfig({
      FOCUS_DATA_DIR: '/srv/focus',
      FOCUS_CONFIG_FILE: '',
      FOCUS_WEB_DIR: '/srv/web',
      FOCUS_ADMIN_PASSWORD: 'correct horse',
      FOCUS_ALLOWED_HOSTS: ' nas.home.example , *.home.example,192.0.2.0/24 ',
      FOCUS_SECURE_COOKIE: '1',
      FOCUS_INSECURE_LOCAL: '1',
      FOCUS_TRUSTED_ORIGINS: 'https://home.example, https://focus.home.example:8443/',
      FOCUS_TRUSTED_PROXIES: '172.18.0.0/16, 192.0.2.7, fd00::/8',
      FOCUS_SESSION_IDLE_HOURS: '12',
      FOCUS_SESSION_MAX_DAYS: '7',
      FOCUS_SETUP_CODE_HOURS: '2',
      FOCUS_LOG: '1',
      FOCUS_SNAPSHOT_KEEP: '9',
      FOCUS_PROPOSAL_DAYS: '3',
      PORT: '18100',
      HOST: '127.0.0.1',
    })
    expect(c).toEqual({
      dataDir: '/srv/focus',
      configFile: undefined,
      webDir: '/srv/web',
      // Only the fact that it is set is kept, never the value.
      legacyAdminPassword: true,
      allowedHosts: ['nas.home.example', '*.home.example', '192.0.2.0/24'],
      insecureLocal: true,
      trustedOrigins: ['https://home.example', 'https://focus.home.example:8443'],
      trustedProxies: ['172.18.0.0/16', '192.0.2.7', 'fd00::/8'],
      sessionIdleMs: 12 * 3_600_000,
      sessionMaxMs: 7 * 86_400_000,
      setupCodeMs: 2 * 3_600_000,
      port: 18100,
      host: '127.0.0.1',
      log: { level: 'info', requests: true },
      snapshotKeep: 9,
      allowLoopback: false,
      observerName: c.observerName,
      linkSchemes: [],
      proposalTtlMs: 3 * 86_400_000,
      relaxedLimits: false,
    })
    expect(c.observerName).toMatch(/^FOCUS on \S/)
    expect(loadConfig({ FOCUS_OBSERVER_NAME: ' The cupboard server ' }).observerName).toBe('The cupboard server')
    expect(loadConfig({ FOCUS_ALLOW_LOOPBACK: '1', FOCUS_LINK_SCHEMES: 'ssh, VNC:' })).toMatchObject({
      allowLoopback: true,
      linkSchemes: ['ssh', 'vnc'],
    })
    expect(JSON.stringify(c)).not.toContain('correct horse')
    expect(loadConfig({ FOCUS_LOG_LEVEL: 'silent' }).log.level).toBe('silent')
  })

  it('lists every problem at once, in plain words, without echoing secrets', () => {
    let error: ConfigError | undefined
    try {
      loadConfig({
        PORT: '99999',
        FOCUS_INSECURE_LOCAL: 'maybe',
        FOCUS_LOG_LEVEL: 'loud',
        FOCUS_SNAPSHOT_KEEP: '0',
        FOCUS_ALLOWED_HOSTS: 'http://nas.home.example',
        FOCUS_ADMIN_PASSWORD: 'correct horse',
        FOCUS_TRUSTED_ORIGINS: 'home.example',
        FOCUS_TRUSTED_PROXIES: 'the-proxy',
        FOCUS_SESSION_MAX_DAYS: '0',
      })
    } catch (err) {
      error = err as ConfigError
    }
    expect(error).toBeInstanceOf(ConfigError)
    expect(error!.problems).toHaveLength(8)
    expect(error!.message).toContain('PORT must be a whole number from 1 to 65535')
    expect(error!.message).toContain('FOCUS_TRUSTED_ORIGINS must be addresses such as https://home.example')
    expect(error!.message).toContain('FOCUS_TRUSTED_PROXIES must be addresses or ranges')
    expect(error!.message).not.toContain('correct horse')
    expect(error!.message).not.toContain('nas.home.example')
  })
})
