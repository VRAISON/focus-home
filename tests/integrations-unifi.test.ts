// Fixture tests for the UniFi provider. No network connection is opened and no real console is
// involved: answers come from tests/fixtures/integrations/unifi.ts through a stand-in context.
import { describe, expect, it } from 'vitest'
import { IntegrationFailure } from '../server/integrations/failures.ts'
import { unifi } from '../server/integrations/unifi.ts'
import {
  connectError,
  fails,
  fakeCtx,
  json,
  type Reply,
  status,
  text,
  timeoutError,
} from './fixtures/integrations/ctx.ts'
import * as fx from './fixtures/integrations/unifi.ts'

const KEY = 'fixtureUnifiKeyNotARealOne'
const config = { url: 'https://192.168.50.1', apiKey: KEY }
const V1 = '/proxy/network/integration/v1'
const INFO = `${V1}/info`
const SITES = `${V1}/sites?limit=200`
const site = (id = fx.SITE_ID) => `${V1}/sites/${id}`
const CLIENTS = `${site()}/clients?limit=1`
const DEVICES = `${site()}/devices?offset=0&limit=200`
const STATS = `${site()}/devices/${fx.GATEWAY_ID}/statistics/latest`

const happy = (): Record<string, Reply> => ({
  [INFO]: json(fx.info),
  [SITES]: json(fx.sites),
  [CLIENTS]: json(fx.clients),
  [DEVICES]: json(fx.devices),
  [STATS]: json(fx.gatewayStatistics),
})
const byKey = (metrics: { key: string; value: unknown }[]) => Object.fromEntries(metrics.map((m) => [m.key, m.value]))
const failure = async (routes: Record<string, Reply>, cfg: Record<string, any> = config, memory = {}) => {
  const made = fakeCtx(routes, memory)
  const err = await unifi.poll(cfg, made.ctx).then(
    () => null,
    (e) => e,
  )
  expect(err).toBeInstanceOf(IntegrationFailure)
  expect(String(err.message)).not.toContain(KEY)
  return { err: err as IntegrationFailure, ...made }
}

describe('unifi: a healthy console', () => {
  it('reports the gateway rates, clients and devices', async () => {
    const { ctx } = fakeCtx(happy())
    const metrics = await unifi.poll(config, ctx)
    expect(byKey(metrics)).toEqual({
      'uplink.rx': 48_500_000,
      'uplink.tx': 1_250_000,
      'clients.count': 23,
      'devices.count': 4,
      'devices.online': 3,
    })
    expect(metrics.find((m) => m.key === 'devices.online')?.max).toBe(4)
    expect(ctx.memory.productVersion).toBe('11.1.69')
  })

  it('every figure it can report is declared, and it no longer claims internet state or latency', async () => {
    const { ctx } = fakeCtx(happy())
    const keys = (await unifi.poll(config, ctx)).map((m) => m.key)
    expect(keys.sort()).toEqual(unifi.provides.map((p) => p.key).sort())
    expect(keys).not.toContain('internet.up')
    expect(keys).not.toContain('internet.latency')
  })

  it('only makes GET requests to the official API under the configured address, with X-API-KEY and a time limit', async () => {
    const { ctx, seen } = fakeCtx(happy())
    await unifi.poll(config, ctx)
    expect(seen.map((s) => s.path)).toEqual([INFO, SITES, CLIENTS, DEVICES, STATS])
    for (const s of seen) {
      expect(s.method).toBe('GET')
      expect(s.url.startsWith(`https://192.168.50.1${V1}/`)).toBe(true)
      expect(s.url).not.toContain(KEY)
      expect(s.url).not.toContain('/api/s/')
      expect(s.headers).toEqual({ 'X-API-KEY': KEY })
      expect(s.timeoutMs).toBe(10_000)
    }
  })

  it('remembers the site between polls and looks it up again when the site setting changes', async () => {
    const memory: Record<string, any> = {}
    await unifi.poll(config, fakeCtx(happy(), memory).ctx)
    const second = fakeCtx(happy(), memory)
    await unifi.poll(config, second.ctx)
    expect(second.seen.map((s) => s.path)).not.toContain(SITES)
    const third = fakeCtx({ ...happy(), [SITES]: json(fx.twoSites) }, memory)
    await failure({ ...happy(), [SITES]: json(fx.twoSites) }, { ...config, site: 'Nowhere' }, memory)
    await unifi.poll({ ...config, site: 'default' }, third.ctx)
    expect(third.seen.map((s) => s.path)).toContain(SITES)
  })

  it('works with the fields documented for Network 9.1', async () => {
    const { ctx } = fakeCtx({ ...happy(), [INFO]: json(fx.info91) })
    expect(byKey(await unifi.poll(config, ctx))['devices.count']).toBe(4)
    expect(ctx.memory.productVersion).toBe('9.1.120')
  })
})

describe('unifi: choosing the site', () => {
  const other = {
    [`${site(fx.OTHER_SITE_ID)}/clients?limit=1`]: json(fx.page([], 2, 0, 1)),
    [`${site(fx.OTHER_SITE_ID)}/devices?offset=0&limit=200`]: json(fx.devicesNoGateway),
  }

  it('finds a site by its name, whatever the letter case', async () => {
    const { ctx } = fakeCtx({ [INFO]: json(fx.info), [SITES]: json(fx.twoSites), ...other })
    const m = byKey(await unifi.poll({ ...config, site: 'garden office' }, ctx))
    expect(m['clients.count']).toBe(2)
    expect(ctx.memory.siteId).toBe(fx.OTHER_SITE_ID)
  })

  it('uses the site UniFi calls "default" when none is named', async () => {
    const { ctx } = fakeCtx({ ...happy(), [SITES]: json(fx.twoSites) })
    await unifi.poll(config, ctx)
    expect(ctx.memory.siteId).toBe(fx.SITE_ID)
  })

  it('asks for a site name instead of picking one when it cannot tell', async () => {
    const a = await failure({ ...happy(), [SITES]: json(fx.twoNamedSites) })
    expect(a.err.kind).toBe('setup')
    expect(a.err.message).toMatch(/more than one site/)
    const b = await failure({ ...happy(), [SITES]: json(fx.twoSites) }, { ...config, site: 'Attic' })
    expect(b.err.message).toMatch(/no site called "Attic"/)
    const c = await failure({ ...happy(), [SITES]: json(fx.page([])) })
    expect(c.err.message).toMatch(/no sites/)
  })

  it('forgets a remembered site that no longer exists', async () => {
    const memory: Record<string, any> = {}
    await unifi.poll(config, fakeCtx(happy(), memory).ctx)
    const { err } = await failure({ [INFO]: json(fx.info), [SITES]: json(fx.sites) }, config, memory)
    expect(err.message).toMatch(/no longer has the site/)
    expect(memory.siteId).toBeUndefined()
  })
})

describe('unifi: missing and unexpected fields', () => {
  it('gives null rates when the site has no gateway, without asking for statistics', async () => {
    const { ctx, seen } = fakeCtx({ ...happy(), [DEVICES]: json(fx.devicesNoGateway) })
    const m = byKey(await unifi.poll(config, ctx))
    expect(m['uplink.rx']).toBeNull()
    expect(m['uplink.tx']).toBeNull()
    expect(m['devices.online']).toBe(2)
    expect(seen.map((s) => s.path)).not.toContain(STATS)
  })

  it('gives null, never zero, when the uplink or its rates are missing', async () => {
    const { uplink: _u, ...noUplink } = fx.gatewayStatistics
    for (const stats of [noUplink, { ...noUplink, uplink: {} }, { ...noUplink, uplink: { rxRateBps: 'fast' } }, {}]) {
      const { ctx } = fakeCtx({ ...happy(), [STATS]: json(stats) })
      const m = byKey(await unifi.poll(config, ctx))
      expect(m['uplink.rx']).toBeNull()
      expect(m['uplink.tx']).toBeNull()
      expect(m['clients.count']).toBe(23)
    }
    const oneRate = fakeCtx({ ...happy(), [STATS]: json({ uplink: { rxRateBps: 0 } }) })
    const m = byKey(await unifi.poll(config, oneRate.ctx))
    expect(m['uplink.rx']).toBe(0) // a reported zero is a real reading
    expect(m['uplink.tx']).toBeNull()
  })

  it('gives null rates when the gateway has no statistics (404) and keeps the counts', async () => {
    const { [STATS]: _s, ...routes } = happy()
    const m = byKey(await unifi.poll(config, fakeCtx(routes).ctx))
    expect(m['uplink.rx']).toBeNull()
    expect(m['devices.count']).toBe(4)
  })

  it('gives null counts when totals, lists or states are missing', async () => {
    const { ctx } = fakeCtx({ ...happy(), [CLIENTS]: json({ data: [] }), [DEVICES]: json({ count: 0 }) })
    expect(byKey(await unifi.poll(config, ctx))).toEqual({
      'uplink.rx': null,
      'uplink.tx': null,
      'clients.count': null,
      'devices.count': null,
      'devices.online': null,
    })
    const noState = fx.page(fx.devices.data.map(({ state: _s, ...d }) => d))
    const m = byKey(await unifi.poll(config, fakeCtx({ ...happy(), [DEVICES]: json(noState) }).ctx))
    expect(m['devices.count']).toBe(4)
    expect(m['devices.online']).toBeNull()
    expect(m['uplink.rx']).toBe(48_500_000)
  })

  it('reads further pages, and gives no online count when the list is not complete', async () => {
    const paged = {
      ...happy(),
      [DEVICES]: json(fx.devicePage(200, 250, 0)),
      [`${site()}/devices?offset=200&limit=200`]: json(fx.devicePage(50, 250, 200)),
    }
    const m = byKey(await unifi.poll(config, fakeCtx(paged).ctx))
    expect(m['devices.count']).toBe(250)
    expect(m['devices.online']).toBe(250)

    // The total says 250 but only 4 were listed.
    const short = byKey(
      await unifi.poll(config, fakeCtx({ ...happy(), [DEVICES]: json(fx.page(fx.devices.data, 250)) }).ctx),
    )
    expect(short['devices.count']).toBe(250)
    expect(short['devices.online']).toBeNull()
  })

  it('ignores extra fields', async () => {
    const { ctx } = fakeCtx({ ...happy(), [INFO]: json({ ...fx.info, isCloudHosted: false, runtime: { x: 1 } }) })
    expect(byKey(await unifi.poll(config, ctx))['clients.count']).toBe(23)
  })

  it('fails with "not understood" when a document has the wrong overall form', async () => {
    expect((await failure({ ...happy(), [INFO]: json([]) })).err.kind).toBe('shape')
    expect((await failure({ ...happy(), [DEVICES]: json([fx.devices.data[0]]) })).err.kind).toBe('shape')
    expect((await failure({ ...happy(), [CLIENTS]: json('23') })).err.kind).toBe('shape')
  })
})

describe('unifi: versions', () => {
  it('says the official API is not offered when /v1/info is missing', async () => {
    const { err, seen } = await failure({})
    expect(err.kind).toBe('version')
    expect(err.message).toMatch(/does not offer the official UniFi Network API/)
    expect(err.message).toMatch(/9\.1 or later/)
    expect(seen.map((s) => s.path)).toEqual([INFO])
  })

  it('says so for a version older than 9, and reads nothing further', async () => {
    const { err, seen } = await failure({ ...happy(), [INFO]: json(fx.infoOld) })
    expect(err.kind).toBe('version')
    expect(err.message).toContain('UniFi Network 8.6.9')
    expect(seen.map((s) => s.path)).toEqual([INFO])
  })
})

describe('unifi: failures', () => {
  it('says the key was not accepted on 401 and on 403', async () => {
    for (const code of [401, 403]) {
      const { err, seen } = await failure({ [INFO]: status(code) })
      expect(err.kind).toBe('auth')
      expect(err.message).toBe('UniFi did not accept the key. Check that it is current and may read.')
      expect(seen).toHaveLength(1)
    }
    // The vendor's example pairs status 400 with UNAUTHORIZED; on the request without parameters that means the key.
    expect((await failure({ [INFO]: status(400) })).err.kind).toBe('auth')
    expect((await failure({ ...happy(), [CLIENTS]: status(400) })).err.kind).toBe('error')
    expect((await failure({ ...happy(), [CLIENTS]: status(403) })).err.kind).toBe('auth')
    expect((await failure({ ...happy(), [STATS]: status(401) })).err.kind).toBe('auth')
  })

  it('recognises a status carried as a property, as a later network layer may do', async () => {
    const e = Object.assign(new Error('The request was refused'), { status: 401 })
    expect((await failure({ [INFO]: fails(e) })).err.kind).toBe('auth')
    const t = Object.assign(new Error('Took too long'), { name: 'OutboundError', code: 'timeout' })
    expect((await failure({ [INFO]: fails(t) })).err.kind).toBe('timeout')
    const d = Object.assign(new Error('This destination has not been approved.'), {
      name: 'OutboundError',
      code: 'not_approved',
    })
    const refused = await failure({ [INFO]: fails(d) })
    expect(refused.err.kind).toBe('refused')
    expect(refused.err.message).toBe('This destination has not been approved.')
  })

  it('tells "did not answer in time" from "could not be reached"', async () => {
    expect((await failure({ [INFO]: fails(timeoutError()) })).err.kind).toBe('timeout')
    const off = await failure({ [INFO]: fails(connectError('EHOSTUNREACH')) })
    expect(off.err.kind).toBe('offline')
    expect(off.err.message).toBe('UniFi could not be reached.')
    expect((await failure({ ...happy(), [DEVICES]: fails(connectError()) })).err.kind).toBe('offline')
    expect((await failure({ ...happy(), [STATS]: fails(timeoutError()) })).err.kind).toBe('timeout')
  })

  it('fails on a body that is not JSON', async () => {
    const { err } = await failure({ [INFO]: text('<html>UniFi OS</html>') })
    expect(err.kind).toBe('shape')
    expect((await failure({ ...happy(), [STATS]: text('') })).err.kind).toBe('shape')
  })

  it('refuses a plain http address before sending the key anywhere', async () => {
    const { err, seen } = await failure(happy(), { ...config, url: 'http://192.168.50.1' })
    expect(err.kind).toBe('setup')
    expect(seen).toHaveLength(0)
  })
})
