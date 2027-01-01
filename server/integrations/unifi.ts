// UniFi Network 9.1 to 11.1 on a UniFi OS console: devices, connected clients and the gateway's
// uplink rate (not labelled as internet download or upload: the vendor does not say that it is), through the official UniFi Network API ("integration" API) with an API key.
//
// GET requests only, all under https://<console>/proxy/network/integration/v1:
//   /info                                              applicationVersion
//   /sites                                             id, internalReference, name
//   /sites/{siteId}/devices                            state and features of each adopted device
//   /sites/{siteId}/clients                            totalCount of connected clients
//   /sites/{siteId}/devices/{deviceId}/statistics/latest   uplink.rxRateBps / txRateBps of the gateway
//
// The official API has no "internet is up" state and no latency, so this provider no longer
// reports them (the Internet check integration does). The unofficial controller API
// (/proxy/network/api/s/<site>/stat/health) that an earlier version read is not used.
// Sources and versions: docs/COMPATIBILITY.md.
//
// Status: experimental. Tested against fixtures only, never against a real UniFi console.
import { z } from 'zod'
import type { Metric } from '../../shared/types.ts'
import { classify, IntegrationFailure, parseVersion, read, requireHttps } from './failures.ts'
import type { Integration } from './types.ts'
import { baseUrl } from './types.ts'

const PRODUCT = 'UniFi'
const TIMEOUT_MS = 10_000
/** The API returns at most 200 entries a page. */
const PAGE = 200
/** Device pages read in one poll (1,000 devices). Beyond that the online count is not given. */
const MAX_PAGES = 5
export const UNIFI_SUPPORTED = { from: '9.1', to: '11.1' }

// Every field is optional: a field that is missing, null or of another type reads as null, and the
// figure that needs it is reported as unavailable. Unknown fields are ignored.
const num = z.number().finite().nullable().optional().catch(null)
const text = z.string().nullable().optional().catch(null)
const page = <T extends z.ZodType>(item: T) =>
  z.object({ count: num, totalCount: num, data: z.array(item).nullable().optional().catch(null) })

export const Info = z.object({ applicationVersion: text })
export const Sites = page(z.object({ id: text, internalReference: text, name: text }))
export const Devices = page(
  z.object({ id: text, state: text, features: z.array(z.string()).nullable().optional().catch(null) }),
)
export const Clients = page(z.object({}))
export const Statistics = z.object({
  uplink: z.object({ rxRateBps: num, txRateBps: num }).nullable().optional().catch(null),
})

type Device = NonNullable<z.infer<typeof Devices>['data']>[number]

export interface UnifiReadings {
  clientCount: number | null
  deviceCount: number | null
  /** Null when the list was not read in full. */
  devices: Device[] | null
  /** Null when the site has no gateway or its statistics could not be read. */
  uplink: { rxRateBps?: number | null; txRateBps?: number | null } | null
}

/** Turns what was read into figures. Nothing is estimated: a figure whose inputs are incomplete is null. */
export function unifiMetrics(r: UnifiReadings): Metric[] {
  const allStates = r.devices?.every((d) => typeof d.state === 'string') ?? false
  return [
    // Reported as what the vendor calls it. Whether a gateway's uplink rate is the internet download
    // and upload is not documented, so these do not use the wan.down / wan.up keys.
    { key: 'uplink.rx', label: 'Gateway uplink, received', value: r.uplink?.rxRateBps ?? null, unit: 'bps' },
    { key: 'uplink.tx', label: 'Gateway uplink, sent', value: r.uplink?.txRateBps ?? null, unit: 'bps' },
    { key: 'clients.count', label: 'Connected devices', value: r.clientCount },
    { key: 'devices.count', label: 'Network devices', value: r.deviceCount },
    {
      key: 'devices.online',
      label: 'Network devices online',
      value: r.devices && allStates ? r.devices.filter((d) => d.state === 'ONLINE').length : null,
      ...(r.deviceCount !== null ? { max: r.deviceCount } : {}),
    },
  ]
}

const notOffered = (found?: string) =>
  new IntegrationFailure(
    'version',
    `${found ? `UniFi Network ${found}` : 'This UniFi address'} does not offer the official UniFi Network API. It needs Network ${UNIFI_SUPPORTED.from} or later on a UniFi OS console (a gateway, Cloud Key or UNVR).`,
  )

export const unifi: Integration = {
  type: 'unifi',
  name: 'UniFi Network',
  intervalSec: 30,
  description: `Connected devices, network devices and the gateway's uplink rate and network devices from UniFi Network ${UNIFI_SUPPORTED.from} or later on a UniFi OS console. Experimental: not yet tried on real hardware. Create an API key in the Network application under Integrations.`,
  fields: [
    {
      key: 'url',
      label: 'Console address',
      type: 'url',
      required: true,
      placeholder: 'https://192.168.1.1',
      help: 'The address of the UniFi console on your network. Must start with https://.',
    },
    {
      key: 'apiKey',
      label: 'API key',
      type: 'secret',
      required: true,
      help: 'Only read requests are made. UniFi does not document a read-only key; see docs/COMPATIBILITY.md.',
    },
    {
      key: 'site',
      label: 'Site',
      type: 'text',
      placeholder: 'Default',
      help: 'Needed only when the console has more than one site.',
    },
  ],
  provides: [
    { key: 'uplink.rx', label: 'Gateway uplink, received', unit: 'bps' },
    { key: 'uplink.tx', label: 'Gateway uplink, sent', unit: 'bps' },
    { key: 'clients.count', label: 'Connected devices' },
    { key: 'devices.count', label: 'Network devices' },
    { key: 'devices.online', label: 'Network devices online' },
  ],
  async poll(c, ctx) {
    requireHttps(String(c.url), PRODUCT, 'The key would otherwise cross your network unprotected.')
    const api = `${baseUrl(c)}/proxy/network/integration/v1`
    const o = { headers: { 'X-API-KEY': String(c.apiKey) }, timeoutMs: TIMEOUT_MS }
    const get = <S extends z.ZodType>(path: string, what: string, schema: S) =>
      read(PRODUCT, what, schema, () => ctx.getJson(`${api}${path}`, o))

    ctx.memory.productVersion = null
    const info = await get('/info', 'application information', Info).catch((err) => {
      const f = classify(err, PRODUCT)
      if (f.status === 404) throw notOffered()
      // This request has no parameters, so "bad request" can only be about the key: the vendor's own
      // example pairs status 400 with UNAUTHORIZED.
      if (f.status === 400)
        throw new IntegrationFailure(
          'auth',
          `${PRODUCT} did not accept the key. Check that it is current and may read.`,
          400,
        )
      throw f
    })
    ctx.memory.productVersion = info.applicationVersion ?? null
    const v = parseVersion(info.applicationVersion)
    if (v && v.major < 9) throw notOffered(info.applicationVersion ?? undefined)

    // The site id does not change, so it is looked up once and remembered for this address and site name.
    const wanted = String(c.site ?? '').trim()
    const siteKey = `${api}|${wanted.toLowerCase()}`
    if (ctx.memory.siteKey !== siteKey || typeof ctx.memory.siteId !== 'string') {
      const sites = (await get(`/sites?limit=${PAGE}`, 'sites', Sites)).data ?? []
      const same = (a: string | null | undefined) => !!a && a.toLowerCase() === wanted.toLowerCase()
      const found = wanted
        ? sites.find((s) => same(s.id) || same(s.name) || same(s.internalReference))
        : sites.length === 1
          ? sites[0]
          : sites.find((s) => s.internalReference === 'default')
      if (!found?.id) {
        throw new IntegrationFailure(
          'setup',
          wanted
            ? `UniFi has no site called "${wanted}". Enter the site name exactly as UniFi shows it.`
            : sites.length
              ? 'UniFi has more than one site. Enter the name of the site to read.'
              : 'UniFi listed no sites for this key.',
        )
      }
      ctx.memory.siteKey = siteKey
      ctx.memory.siteId = found.id
    }
    const site = `/sites/${encodeURIComponent(ctx.memory.siteId)}`
    const forgetSiteOn404 = (err: unknown) => {
      const f = classify(err, PRODUCT)
      if (f.status === 404) {
        // The remembered site is gone: look it up again on the next poll.
        ctx.memory.siteId = undefined
        throw new IntegrationFailure(
          'error',
          'UniFi no longer has the site that was being read. It is looked up again next time.',
          404,
        )
      }
      throw f
    }

    const clients = await get(`${site}/clients?limit=1`, 'clients', Clients).catch(forgetSiteOn404)

    // Read the device list page by page. `complete` turns false when the list could not be read in full.
    let deviceCount: number | null = null
    let complete = true
    const listed: Device[] = []
    for (let p = 0; p < MAX_PAGES; p++) {
      const path = `${site}/devices?offset=${p * PAGE}&limit=${PAGE}`
      const got = await get(path, 'devices', Devices).catch(forgetSiteOn404)
      if (p === 0) deviceCount = got.totalCount ?? null
      if (!got.data) {
        complete = false
        break
      }
      listed.push(...got.data)
      if (got.data.length < PAGE || (deviceCount !== null && listed.length >= deviceCount)) break
      if (p === MAX_PAGES - 1) complete = false
    }
    if (deviceCount !== null && listed.length !== deviceCount) complete = false
    const devices = complete ? listed : null

    const gateways = listed.filter((d) => d.id && d.features?.includes('gateway'))
    const gateway = gateways.find((d) => d.state === 'ONLINE') ?? gateways[0]
    let uplink: UnifiReadings['uplink'] = null
    if (gateway?.id) {
      try {
        const stats = await get(
          `${site}/devices/${encodeURIComponent(gateway.id)}/statistics/latest`,
          'gateway statistics',
          Statistics,
        )
        uplink = stats.uplink ?? null
      } catch (err) {
        const f = classify(err, PRODUCT)
        // No statistics for this device: the rates are unavailable, the counts still stand.
        if (f.status !== 404) throw f
      }
    }
    return unifiMetrics({ clientCount: clients.totalCount ?? null, deviceCount, devices, uplink })
  },
}
