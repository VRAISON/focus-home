// Fixture tests for the TrueNAS provider. No network connection is opened and no real TrueNAS is
// involved: answers come from tests/fixtures/integrations/truenas.ts through a stand-in context.
import { describe, expect, it } from 'vitest'
import { IntegrationFailure } from '../server/integrations/failures.ts'
import { truenas, truenasMetrics } from '../server/integrations/truenas.ts'
import {
  connectError,
  fails,
  fakeCtx,
  fakeRpc,
  json,
  type Reply,
  type RpcAnswer,
  result,
  rpcError,
  status,
  text,
  timeoutError,
} from './fixtures/integrations/ctx.ts'
import * as fx from './fixtures/integrations/truenas.ts'

const KEY = '1-fixtureKeyNotARealOne'
const config = { url: 'https://attic-nas.home.example/', apiKey: KEY }
const INFO = '/api/v2.0/system/info'
const POOL = '/api/v2.0/pool'
const APP = '/api/v2.0/app'
const CHART = '/api/v2.0/chart/release'
const GiB = 1024 ** 3

const happy = (): Record<string, Reply> => ({
  [INFO]: json(fx.systemInfo),
  [POOL]: json(fx.pools),
  [APP]: json(fx.apps),
})
const byKey = (metrics: { key: string; value: unknown }[]) => Object.fromEntries(metrics.map((m) => [m.key, m.value]))
const failure = async (routes: Record<string, Reply>, cfg: Record<string, any> = config) => {
  const made = fakeCtx(routes)
  const err = await truenas.poll(cfg, made.ctx).then(
    () => null,
    (e) => e,
  )
  expect(err).toBeInstanceOf(IntegrationFailure)
  expect(String(err.message)).not.toContain(KEY)
  return { err: err as IntegrationFailure, ...made }
}

describe('truenas: a healthy 25.10 system', () => {
  it('reports storage, pools, load, uptime and running apps', async () => {
    const { ctx } = fakeCtx(happy())
    const metrics = await truenas.poll(config, ctx)
    expect(byKey(metrics)).toEqual({
      storage: 75, // 3000 of 4000 GiB
      'storage.free': 1000 * GiB,
      'pools.count': 2,
      'pools.unhealthy': 1,
      load: 1.23,
      uptime: 1047846,
      'apps.running': 2,
    })
    expect(metrics.find((m) => m.key === 'load')?.max).toBe(16)
    expect(metrics.find((m) => m.key === 'apps.running')?.max).toBe(5)
    expect(ctx.memory.productVersion).toBe('25.10.1')
  })

  it('every figure it can report is declared, and nothing else', async () => {
    const { ctx } = fakeCtx(happy())
    const keys = (await truenas.poll(config, ctx)).map((m) => m.key)
    expect(keys.sort()).toEqual(truenas.provides.map((p) => p.key).sort())
  })

  it('only makes GET requests to the configured address, with the key as a bearer token and a time limit', async () => {
    const { ctx, seen } = fakeCtx(happy())
    await truenas.poll(config, ctx)
    expect(seen.map((s) => s.path).sort()).toEqual([APP, POOL, INFO].sort())
    for (const s of seen) {
      expect(s.method).toBe('GET')
      expect(s.url.startsWith('https://attic-nas.home.example/api/v2.0/')).toBe(true)
      expect(s.url).not.toContain(KEY)
      expect(s.headers).toEqual({ Authorization: `Bearer ${KEY}` })
      expect(s.timeoutMs).toBe(10_000)
    }
  })
})

describe('truenas: versions', () => {
  it('reads apps from chart releases on 24.04', async () => {
    const { ctx, seen } = fakeCtx({
      [INFO]: json(fx.systemInfo2404),
      [POOL]: json(fx.pools),
      [CHART]: json(fx.chartReleases),
    })
    const m = await truenas.poll(config, ctx)
    expect(byKey(m)['apps.running']).toBe(1)
    expect(seen.map((s) => s.path)).not.toContain(APP)
    expect(ctx.memory.productVersion).toBe('TrueNAS-SCALE-24.04.2.5')
  })

  it('falls back to chart releases when the version is not given and /app is missing', async () => {
    const { version: _v, ...noVersion } = fx.systemInfo
    const { ctx } = fakeCtx({ [INFO]: json(noVersion), [POOL]: json(fx.pools), [CHART]: json(fx.chartReleases) })
    expect(byKey(await truenas.poll(config, ctx))['apps.running']).toBe(1)
    expect(ctx.memory.productVersion).toBeNull()
  })

  it('without a WebSocket, says a system whose REST API is gone (TrueNAS 27 and later) cannot be read yet', async () => {
    const { err, seen } = await failure({})
    expect(err.kind).toBe('version')
    expect(err.message).toMatch(/cannot be read yet/)
    expect(err.message).toMatch(/24\.04 to 25\.10 can be read/)
    expect(seen.map((s) => s.path)).toEqual([INFO])
  })

  it('refuses a version outside the range over REST, and reads nothing further', async () => {
    for (const [info, shown] of [
      [fx.systemInfo27, 'TrueNAS 27.00 cannot be read yet'],
      [fx.systemInfoCore, 'TrueNAS 13.00 is not supported'],
    ] as const) {
      const { err, seen } = await failure({ [INFO]: json(info), [POOL]: json(fx.pools), [APP]: json(fx.apps) })
      expect(err.kind).toBe('version')
      expect(err.message).toContain(shown)
      expect(seen.map((s) => s.path)).toEqual([INFO])
    }
  })
})

describe('truenas: missing and unexpected fields', () => {
  it('gives null, never zero, for figures whose fields are missing', async () => {
    const { ctx } = fakeCtx({
      [INFO]: json({ version: '25.10.1' }),
      [POOL]: json([{ name: 'tank' }]),
      [APP]: json([{ name: 'photos' }]),
    })
    expect(byKey(await truenas.poll(config, ctx))).toEqual({
      storage: null,
      'storage.free': null,
      'pools.count': 1,
      'pools.unhealthy': null,
      load: null,
      uptime: null,
      'apps.running': null,
    })
  })

  it('gives null for fields of the wrong type instead of failing or guessing', async () => {
    const { ctx } = fakeCtx({
      [INFO]: json({ version: 2510, cores: '16', loadavg: ['high'], uptime_seconds: 'long' }),
      [POOL]: json([{ healthy: 'yes', size: '1000', allocated: 250, free: null }]),
      [APP]: json([{ state: 7 }]),
    })
    const m = byKey(await truenas.poll(config, ctx))
    expect(m.storage).toBeNull()
    expect(m['storage.free']).toBeNull()
    expect(m['pools.unhealthy']).toBeNull()
    expect(m.load).toBeNull()
    expect(m.uptime).toBeNull()
    expect(m['apps.running']).toBeNull()
  })

  it('does not pass off a partial sum as the total when one pool reports no sizes', async () => {
    const { ctx } = fakeCtx({ ...happy(), [POOL]: json(fx.poolsOneOffline) })
    const m = byKey(await truenas.poll(config, ctx))
    expect(m.storage).toBeNull()
    expect(m['storage.free']).toBeNull()
    expect(m['pools.unhealthy']).toBe(1)
  })

  it('reports no storage figure, and zero unhealthy pools, when there are no pools', () => {
    const m = byKey(truenasMetrics({}, [], []))
    expect(m.storage).toBeNull()
    expect(m['storage.free']).toBeNull()
    expect(m['pools.count']).toBe(0)
    expect(m['pools.unhealthy']).toBe(0)
    expect(m['apps.running']).toBe(0)
  })

  it('ignores extra fields', async () => {
    const { ctx } = fakeCtx({
      [INFO]: json({ ...fx.systemInfo, brand_new_field: { nested: true } }),
      [POOL]: json(fx.pools.map((p) => ({ ...p, another: 1 }))),
      [APP]: json(fx.apps),
    })
    expect(byKey(await truenas.poll(config, ctx)).storage).toBe(75)
  })

  it('leaves running apps unavailable when the key may not read apps, and keeps the rest', async () => {
    const { ctx } = fakeCtx({ ...happy(), [APP]: status(403), [CHART]: status(403) })
    const metrics = await truenas.poll(config, ctx)
    expect(byKey(metrics)['apps.running']).toBeNull()
    expect(byKey(metrics).storage).toBe(75)
    expect(metrics.find((m) => m.key === 'apps.running')).not.toHaveProperty('max')
  })

  it('fails with "not understood" when a document has the wrong overall form', async () => {
    const a = await failure({ ...happy(), [POOL]: json({ pools: [] }) })
    expect(a.err.kind).toBe('shape')
    expect(a.err.message).toMatch(/storage pools/)
    const b = await failure({ ...happy(), [INFO]: json(['not', 'an', 'object']) })
    expect(b.err.kind).toBe('shape')
    const c = await failure({ ...happy(), [INFO]: json(null) })
    expect(c.err.kind).toBe('shape')
  })
})

describe('truenas: failures', () => {
  it('says the key was not accepted on 401 and on 403', async () => {
    for (const code of [401, 403]) {
      const { err, seen } = await failure({ [INFO]: status(code) })
      expect(err.kind).toBe('auth')
      expect(err.status).toBe(code)
      expect(err.message).toBe('TrueNAS did not accept the key. Check that it is current and may read.')
      expect(seen).toHaveLength(1)
    }
    // The key reads system information but not pools.
    const { err } = await failure({ ...happy(), [POOL]: status(403) })
    expect(err.kind).toBe('auth')
  })

  it('tells "did not answer in time" from "could not be reached"', async () => {
    expect((await failure({ [INFO]: fails(timeoutError()) })).err.kind).toBe('timeout')
    for (const code of ['ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH']) {
      const { err } = await failure({ [INFO]: fails(connectError(code)) })
      expect(err.kind).toBe('offline')
      expect(err.message).toBe('TrueNAS could not be reached.')
    }
    // Going away between two requests of one poll fails the whole poll: no half report.
    expect((await failure({ ...happy(), [POOL]: fails(connectError()) })).err.kind).toBe('offline')
    expect((await failure({ ...happy(), [APP]: fails(timeoutError()) })).err.kind).toBe('timeout')
  })

  it('recognises an untrusted certificate', async () => {
    const { err } = await failure({ [INFO]: fails(connectError('DEPTH_ZERO_SELF_SIGNED_CERT')) })
    expect(err.kind).toBe('tls')
  })

  it('fails on a body that is not JSON', async () => {
    const { err } = await failure({ [INFO]: text('<!doctype html><title>Sign in</title>') })
    expect(err.kind).toBe('shape')
    expect(err.message).toMatch(/could not be read as JSON/)
    expect((await failure({ ...happy(), [POOL]: text('[{"name": "tank"') })).err.kind).toBe('shape')
  })

  it('reports other error answers and redirects without guessing', async () => {
    const a = await failure({ [INFO]: status(500) })
    expect(a.err.kind).toBe('error')
    expect(a.err.message).toContain('HTTP 500')
    const b = await failure({ [INFO]: status(302) })
    expect(b.err.message).toMatch(/redirect/)
  })

  it('refuses a plain http address before sending the key anywhere', async () => {
    const { err, seen } = await failure(happy(), { ...config, url: 'http://attic-nas.home.example' })
    expect(err.kind).toBe('setup')
    expect(err.message).toMatch(/https:\/\//)
    expect(err.message).toMatch(/revokes/)
    expect(seen).toHaveLength(0)
    expect((await failure(happy(), { ...config, url: 'attic-nas' })).err.kind).toBe('setup')
  })
})

describe('truenas: JSON-RPC over WebSocket (25.04 to 27)', () => {
  const VERSIONS = '/api/versions'
  const USER = 'focus-readonly'
  const withUser = { ...config, username: USER }
  const methods = (over: Record<string, RpcAnswer> = {}): Record<string, RpcAnswer> => ({
    'auth.login_ex': result(fx.loginSuccess),
    'auth.login_with_api_key': result(true),
    'system.info': result(fx.systemInfo27),
    'pool.query': result(fx.pools),
    'app.query': result(fx.apps),
    ...over,
  })
  const rpcPoll = (
    m: Record<string, RpcAnswer>,
    cfg: Record<string, any> = withUser,
    routes?: Record<string, Reply>,
    down?: Error,
  ) => {
    const http = fakeCtx(routes ?? { [VERSIONS]: json(fx.apiVersions) })
    const rpc = fakeRpc(m, down)
    const ctx = { ...http.ctx, jsonRpc: rpc.jsonRpc }
    return { ctx, http, rpc, run: () => truenas.poll(cfg, ctx) }
  }
  const rpcFailure = async (...a: Parameters<typeof rpcPoll>) => {
    const made = rpcPoll(...a)
    const err = await made.run().then(
      () => null,
      (e) => e,
    )
    expect(err).toBeInstanceOf(IntegrationFailure)
    expect(String(err.message)).not.toContain(KEY)
    expect(String(err.message)).not.toContain('fixture') // the far end's own text is not repeated
    return { err: err as IntegrationFailure, ...made }
  }

  it('reads TrueNAS 27 over one connection: sign in, then three reads', async () => {
    const { ctx, http, rpc, run } = rpcPoll(methods())
    const metrics = await run()
    expect(byKey(metrics)).toEqual({
      storage: 75,
      'storage.free': 1000 * GiB,
      'pools.count': 2,
      'pools.unhealthy': 1,
      load: 1.23,
      uptime: 1047846,
      'apps.running': 2,
    })
    expect(ctx.memory.productVersion).toBe('27.0.0')
    expect(rpc.sessions).toHaveLength(1)
    expect(rpc.sessions[0].url).toBe('wss://attic-nas.home.example/api/current')
    expect(rpc.sessions[0].timeoutMs).toBe(10_000)
    expect(rpc.sessions[0].sent).toEqual(['auth.login_ex', 'system.info', 'pool.query', 'app.query'])
    expect(rpc.sessions[0].calls[0].params).toEqual([{ mechanism: 'API_KEY_PLAIN', username: USER, api_key: KEY }])
    // Over plain requests only the version list was asked for, and without the key.
    expect(http.seen.map((s) => s.path)).toEqual([VERSIONS])
    expect(http.seen[0].headers).toEqual({})
  })

  it('only ever calls sign-in and reading methods', async () => {
    const { rpc, run } = rpcPoll(methods())
    await run()
    const allowed = ['auth.login_ex', 'auth.login_with_api_key', 'system.info', 'pool.query', 'app.query']
    expect(rpc.sessions[0].calls.every((c) => allowed.includes(c.method))).toBe(true)
  })

  it('falls back to the older sign-in when the new one does not exist, or no user name was given', async () => {
    const { 'auth.login_ex': _x, ...older } = methods()
    const a = rpcPoll(older)
    expect(byKey(await a.run()).storage).toBe(75)
    expect(a.rpc.sessions[0].sent.slice(0, 2)).toEqual(['auth.login_ex', 'auth.login_with_api_key'])

    const b = rpcPoll(methods(), config)
    await b.run()
    expect(b.rpc.sessions[0].sent[0]).toBe('auth.login_with_api_key')
    expect(b.rpc.sessions[0].sent).not.toContain('auth.login_ex')
  })

  it('asks for the user name when only the new sign-in exists (TrueNAS 28) and none was given', async () => {
    const { 'auth.login_with_api_key': _x, ...newer } = methods()
    const { err } = await rpcFailure(newer, config)
    expect(err.kind).toBe('setup')
    expect(err.message).toMatch(/User name/)
  })

  it('says the key was not accepted for every refusal TrueNAS can answer', async () => {
    for (const response_type of ['AUTH_ERR', 'EXPIRED', 'DENIED', 'OTP_REQUIRED', 'REDIRECT']) {
      const { err, rpc } = await rpcFailure(methods({ 'auth.login_ex': result({ response_type }) }))
      expect(err.kind).toBe('auth')
      // A refused key is not tried a second time the old way.
      expect(rpc.sessions[0].sent).not.toContain('auth.login_with_api_key')
    }
    expect((await rpcFailure(methods({ 'auth.login_with_api_key': result(false) }), config)).err.kind).toBe('auth')
    expect((await rpcFailure(methods({ 'auth.login_ex': result({}) }))).err.kind).toBe('auth')
    const unsigned = await rpcFailure(methods({ 'system.info': rpcError('ENOTAUTHENTICATED', 207) }))
    expect(unsigned.err.kind).toBe('auth')
    expect((await rpcFailure(methods({ 'pool.query': rpcError('EACCES', 13) }))).err.kind).toBe('auth')
  })

  it('leaves running apps unavailable when the key may not read apps', async () => {
    const m = byKey(await rpcPoll(methods({ 'app.query': rpcError('EACCES', 13) })).run())
    expect(m['apps.running']).toBeNull()
    expect(m.storage).toBe(75)
  })

  it('gives null for missing fields and fails on documents of the wrong form', async () => {
    const sparse = methods({
      'system.info': result({}),
      'pool.query': result([{ name: 'tank' }]),
      'app.query': result([{}]),
    })
    const made = rpcPoll(sparse)
    const m = byKey(await made.run())
    expect(m).toMatchObject({
      storage: null,
      'storage.free': null,
      load: null,
      uptime: null,
      'apps.running': null,
      'pools.unhealthy': null,
    })
    expect(made.ctx.memory.productVersion).toBeNull()
    expect((await rpcFailure(methods({ 'pool.query': result({ pools: [] }) }))).err.kind).toBe('shape')
    expect((await rpcFailure(methods({ 'system.info': result('27.0.0') }))).err.kind).toBe('shape')
  })

  it('reports an error answer to a read, or to the sign-in, without repeating its text', async () => {
    expect((await rpcFailure(methods({ 'pool.query': rpcError('EFAULT', 14) }))).err.kind).toBe('error')
    const busy = { 'auth.login_ex': rpcError('EBUSY', 16), 'auth.login_with_api_key': rpcError('EOPNOTSUPP', 95) }
    const { err } = await rpcFailure(methods(busy))
    expect(err.kind).toBe('error')
    expect(err.message).toMatch(/signing in/)
  })

  it('classifies a connection that fails', async () => {
    const http = { [VERSIONS]: json(fx.apiVersions) }
    expect((await rpcFailure(methods(), withUser, http, timeoutError())).err.kind).toBe('timeout')
    expect((await rpcFailure(methods(), withUser, http, connectError())).err.kind).toBe('offline')
    expect((await rpcFailure(methods(), withUser, http, connectError('DEPTH_ZERO_SELF_SIGNED_CERT'))).err.kind).toBe(
      'tls',
    )
    const refused = Object.assign(new Error('This destination has not been approved.'), { code: 'not_approved' })
    expect((await rpcFailure(methods(), withUser, http, refused)).err.kind).toBe('refused')
    // The version list itself unreachable: nothing further is tried.
    const off = await rpcFailure(methods(), withUser, { [VERSIONS]: fails(connectError()) })
    expect(off.err.kind).toBe('offline')
    expect(off.rpc.sessions).toHaveLength(0)
  })

  it('fails when the connection returns something other than one outcome per call', async () => {
    const made = rpcPoll(methods())
    made.ctx.jsonRpc = async () => []
    await expect(truenas.poll(withUser, made.ctx)).rejects.toMatchObject({ kind: 'shape' })
  })

  it('uses REST on 24.04 and 24.10, which have no version list, even when a WebSocket is available', async () => {
    const { rpc, http, run } = rpcPoll(methods(), withUser, {
      [INFO]: json(fx.systemInfo2404),
      [POOL]: json(fx.pools),
      [CHART]: json(fx.chartReleases),
    })
    expect(byKey(await run())['apps.running']).toBe(1)
    expect(rpc.sessions).toHaveLength(0)
    expect(http.seen.map((s) => s.path)).toEqual([VERSIONS, INFO, POOL, CHART])
  })

  it('still refuses plain http, before anything is sent', async () => {
    const { err, http, rpc } = await rpcFailure(methods(), { ...withUser, url: 'http://attic-nas.home.example' })
    expect(err.kind).toBe('setup')
    expect(http.seen).toHaveLength(0)
    expect(rpc.sessions).toHaveLength(0)
  })
})
