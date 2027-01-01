// TrueNAS (SCALE / Community Edition) 24.04 to 27: storage use, load, uptime and running apps.
//
// TrueNAS has two interfaces and this provider reads whichever the system offers:
//
//   25.04 to 27.x   JSON-RPC 2.0 over WebSocket at wss://<nas>/api/current, when PollContext offers
//                   `jsonRpc` and GET /api/versions answers. Calls: auth.login_ex (or the older
//                   auth.login_with_api_key), system.info, pool.query, app.query.
//   24.04, 24.10    REST, GET /api/v2.0/system/info, /pool, /app (24.10) or /chart/release (24.04).
//                   Also used on 25.04 and 25.10 while PollContext has no `jsonRpc`.
//
// REST was deprecated in 25.04 and removed in 27.0 (released 2026-12-08). Both interfaces return the
// same documents, so `truenasMetrics` serves both. Only reading calls are made. The roles needed are
// READONLY_ADMIN (system.info), POOL_READ (pool.query) and APPS_READ (app.query).
// Sources and versions: docs/COMPATIBILITY.md.
//
// Status: experimental. Tested against fixtures only, never against a real TrueNAS. This file opens
// no connection itself: the WebSocket is supplied through PollContext.
import { z } from 'zod'
import type { Metric } from '../../shared/types.ts'
import { classify, IntegrationFailure, parseVersion, read, requireHttps } from './failures.ts'
import type { Integration, JsonRpcCall, JsonRpcOutcome, PollContext } from './types.ts'
import { baseUrl } from './types.ts'

const PRODUCT = 'TrueNAS'
const TIMEOUT_MS = 10_000
/** First and last release lines whose REST API is documented. */
export const TRUENAS_SUPPORTED = { from: '24.04', to: '27' }
/** Last release line that still has the REST API. */
const REST_UNTIL = '25.10'

// Every field is optional: a field that is missing, null or of another type reads as null, and the
// figure that needs it is reported as unavailable. Unknown fields are ignored.
const num = z.number().finite().nullable().optional().catch(null)
const text = z.string().nullable().optional().catch(null)
const flag = z.boolean().nullable().optional().catch(null)

export const SystemInfo = z.object({
  version: text,
  cores: num,
  loadavg: z.array(z.unknown()).nullable().optional().catch(null),
  uptime_seconds: num,
})
export const Pools = z.array(z.object({ healthy: flag, size: num, allocated: num, free: num }))
/** `state` is the 24.10+ field (RUNNING, STOPPED, ...); `status` is the 24.04 one (ACTIVE, STOPPED, ...). */
export const Apps = z.array(z.object({ state: text, status: text }))

export type SystemInfo = z.infer<typeof SystemInfo>
export type Pools = z.infer<typeof Pools>
export type Apps = z.infer<typeof Apps>

const round = (n: number, places: number) => Math.round(n * 10 ** places) / 10 ** places

/** Turns the three documents into figures. `apps` is null when the app list could not be read.
 *  Nothing is estimated: a figure whose inputs are incomplete is null. */
export function truenasMetrics(info: SystemInfo, pools: Pools, apps: Apps | null): Metric[] {
  // Totals are only given when every pool reports the numbers, so a partial sum never passes for the whole.
  const total = (key: 'size' | 'allocated' | 'free'): number | null => {
    if (!pools.length) return null
    let sum = 0
    for (const p of pools) {
      const v = p[key]
      if (typeof v !== 'number') return null
      sum += v
    }
    return sum
  }
  const size = total('size')
  const used = total('allocated')
  const unhealthy = pools.every((p) => typeof p.healthy === 'boolean')
    ? pools.filter((p) => p.healthy === false).length
    : null

  const load = info.loadavg?.[0]
  const state = (a: Apps[number]) => a.state ?? a.status
  // Counted only when every app reports a state.
  const running = apps?.every((a) => typeof state(a) === 'string')
    ? apps.filter((a) => ['RUNNING', 'ACTIVE'].includes(String(state(a)))).length
    : null

  return [
    {
      key: 'storage',
      label: 'Storage used',
      value: size !== null && used !== null && size > 0 ? round((used / size) * 100, 1) : null,
      unit: '%',
      max: 100,
    },
    { key: 'storage.free', label: 'Storage free', value: total('free'), unit: 'B' },
    { key: 'pools.count', label: 'Pools', value: pools.length },
    { key: 'pools.unhealthy', label: 'Unhealthy pools', value: unhealthy },
    {
      key: 'load',
      label: 'Load (1 min)',
      value: typeof load === 'number' && Number.isFinite(load) ? round(load, 2) : null,
      ...(typeof info.cores === 'number' && info.cores > 0 ? { max: info.cores } : {}),
    },
    {
      key: 'uptime',
      label: 'Uptime',
      value: typeof info.uptime_seconds === 'number' ? Math.round(info.uptime_seconds) : null,
      unit: 's',
    },
    {
      key: 'apps.running',
      label: 'Running apps',
      value: running,
      ...(apps ? { max: apps.length } : {}),
    },
  ]
}

const notOffered = (found?: string) =>
  new IntegrationFailure(
    'version',
    `${found ? `TrueNAS ${found}` : 'This TrueNAS'} cannot be read yet. TrueNAS 27 and later needs a connection type this server does not have yet; TrueNAS ${TRUENAS_SUPPORTED.from} to ${REST_UNTIL} can be read.`,
  )
const tooOld = (found: string) =>
  new IntegrationFailure(
    'version',
    `TrueNAS ${found} is not supported. This integration reads TrueNAS ${TRUENAS_SUPPORTED.from} and later.`,
  )
const keyRefused = (status?: number) =>
  new IntegrationFailure('auth', `${PRODUCT} did not accept the key. Check that it is current and may read.`, status)

const LoginEx = z.object({ response_type: text })
const Versions = z.array(z.unknown())
const METHOD_NOT_FOUND = -32601
const errname = (o: JsonRpcOutcome) => (o.ok ? undefined : o.error?.data?.errname)
const notSignedIn = (o: JsonRpcOutcome) => !o.ok && (errname(o) === 'ENOTAUTHENTICATED' || o.error?.data?.error === 207)
const notAllowed = (o: JsonRpcOutcome) => !o.ok && (errname(o) === 'EACCES' || o.error?.data?.error === 13)

/** Checks one call's outcome and its document. The far end's own error text is never repeated. */
function rpcResult<S extends z.ZodType>(o: JsonRpcOutcome | undefined, what: string, schema: S): z.infer<S> {
  if (!o?.ok) {
    if (o && (notSignedIn(o) || notAllowed(o))) throw keyRefused()
    throw new IntegrationFailure('error', `${PRODUCT} answered with an error when asked for ${what}.`)
  }
  const parsed = schema.safeParse(o.result)
  if (!parsed.success) {
    throw new IntegrationFailure('shape', `${PRODUCT} sent an answer in a form that is not understood (${what}).`)
  }
  return parsed.data
}

/** One poll over JSON-RPC: sign in, three reads, on one connection. */
async function pollRpc(
  base: string,
  c: Record<string, unknown>,
  ctx: PollContext & { jsonRpc: NonNullable<PollContext['jsonRpc']> },
) {
  const user = String(c.username ?? '').trim()
  const key = String(c.apiKey)
  // auth.login_ex needs the user name and is the only sign-in left from TrueNAS 28 on.
  // auth.login_with_api_key needs none and exists on 25.04 to 27.
  const signIn: JsonRpcCall[] = [
    ...(user
      ? [{ method: 'auth.login_ex', params: [{ mechanism: 'API_KEY_PLAIN', username: user, api_key: key }] }]
      : []),
    { method: 'auth.login_with_api_key', params: [key], ...(user ? { unlessOk: 0 } : {}) },
  ]
  const reads: JsonRpcCall[] = [
    { method: 'system.info', params: [] },
    { method: 'pool.query', params: [] },
    { method: 'app.query', params: [] },
  ]
  const url = `${base.replace(/^http/, 'ws')}/api/current`
  let outcomes: JsonRpcOutcome[]
  try {
    outcomes = await ctx.jsonRpc(url, [...signIn, ...reads], { timeoutMs: TIMEOUT_MS })
  } catch (err) {
    throw classify(err, PRODUCT)
  }
  if (!Array.isArray(outcomes) || outcomes.length !== signIn.length + reads.length) {
    throw new IntegrationFailure('shape', `${PRODUCT} sent an answer in a form that is not understood (connection).`)
  }
  const [infoOut, poolOut, appOut] = outcomes.slice(signIn.length)
  const answered = outcomes.slice(0, signIn.length).find((o) => o.ok)
  if (answered?.ok) {
    // login_ex answers an object with response_type; login_with_api_key answers true or false.
    const r = answered.result
    const fine = r === true || LoginEx.safeParse(r).data?.response_type === 'SUCCESS'
    if (!fine) throw keyRefused()
  } else {
    const last = outcomes[signIn.length - 1]
    if (!user && !last.ok && last.error?.code === METHOD_NOT_FOUND) {
      throw new IntegrationFailure(
        'setup',
        'This TrueNAS version needs the name of the user the API key belongs to. Enter it under "User name".',
      )
    }
    throw new IntegrationFailure('error', `${PRODUCT} answered with an error when signing in with the key.`)
  }
  const info = rpcResult(infoOut, 'system information', SystemInfo)
  ctx.memory.productVersion = info.version ?? null
  const pools = rpcResult(poolOut, 'storage pools', Pools)
  // The key may not read apps: the figure is unavailable, the rest still counts.
  const apps = appOut && notAllowed(appOut) ? null : rpcResult(appOut, 'apps', Apps)
  return truenasMetrics(info, pools, apps)
}

export const truenas: Integration = {
  type: 'truenas',
  name: 'TrueNAS',
  intervalSec: 60,
  description: `Storage use, pool health, load, uptime and running apps from TrueNAS ${TRUENAS_SUPPORTED.from} to ${TRUENAS_SUPPORTED.to}. Experimental: not yet tried on real hardware. In TrueNAS, create a user that has only the Read-Only Administrator privilege, then an API key for that user.`,
  fields: [
    {
      key: 'url',
      label: 'TrueNAS address',
      type: 'url',
      required: true,
      placeholder: 'https://nas.home.example',
      help: 'Must start with https://. TrueNAS revokes an API key that is sent over plain http.',
    },
    {
      key: 'apiKey',
      label: 'API key',
      type: 'secret',
      required: true,
      help: 'A key for a user with the Read-Only Administrator privilege is enough. Nothing is ever changed on TrueNAS.',
    },
    {
      key: 'username',
      label: 'User name',
      type: 'text',
      placeholder: 'focus-readonly',
      help: 'The TrueNAS user the API key belongs to. Needed on TrueNAS 28 and later; best filled in on 25.04 and later.',
    },
  ],
  provides: [
    { key: 'storage', label: 'Storage used', unit: '%' },
    { key: 'storage.free', label: 'Storage free', unit: 'B' },
    { key: 'pools.count', label: 'Pools' },
    { key: 'pools.unhealthy', label: 'Unhealthy pools' },
    { key: 'load', label: 'Load (1 min)' },
    { key: 'uptime', label: 'Uptime', unit: 's' },
    { key: 'apps.running', label: 'Running apps' },
  ],
  async poll(c, ctx) {
    requireHttps(String(c.url), PRODUCT, 'TrueNAS revokes an API key that is sent over plain http.')
    const api = `${baseUrl(c)}/api/v2.0`
    const o = { headers: { Authorization: `Bearer ${c.apiKey}` }, timeoutMs: TIMEOUT_MS }
    const get = <S extends z.ZodType>(path: string, what: string, schema: S) =>
      read(PRODUCT, what, schema, () => ctx.getJson(`${api}${path}`, o))

    ctx.memory.productVersion = null

    // Systems with the WebSocket API (25.04 and later) list its versions at /api/versions; 24.04 and
    // 24.10 answer "not found". The request carries no key.
    if (ctx.jsonRpc) {
      const listed = await read(PRODUCT, 'API versions', Versions, () =>
        ctx.getJson(`${baseUrl(c)}/api/versions`, { timeoutMs: TIMEOUT_MS }),
      ).then(
        () => true,
        (err) => {
          const f = classify(err, PRODUCT)
          if (f.status === 404) return false
          if (f.kind === 'auth') return true
          throw f
        },
      )
      if (listed) return pollRpc(baseUrl(c), c, { ...ctx, jsonRpc: ctx.jsonRpc })
    }

    const info = await get('/system/info', 'system information', SystemInfo).catch((err) => {
      // The address answers, the key was not refused, but the REST API is not there: TrueNAS 27 or later.
      throw classify(err, PRODUCT).status === 404 ? notOffered() : err
    })
    ctx.memory.productVersion = info.version ?? null
    const v = parseVersion(info.version)
    if (v && v.major < 24) throw tooOld(`${v.major}.${String(v.minor).padStart(2, '0')}`)
    if (v && v.major >= 27) throw notOffered(`${v.major}.${String(v.minor).padStart(2, '0')}`)

    // 24.04 lists apps under /chart/release; 24.10 and later under /app. Without a version, try both.
    const appPaths = v && v.major === 24 && v.minor < 10 ? ['/chart/release'] : ['/app', '/chart/release']
    const readApps = async (): Promise<Apps | null> => {
      for (const path of appPaths) {
        try {
          return await get(path, 'apps', Apps)
        } catch (err) {
          const f = classify(err, PRODUCT)
          // Not offered here, or the key may not read apps: the figure is unavailable, the rest still counts.
          if (f.status === 404 || f.status === 403) continue
          throw f
        }
      }
      return null
    }
    const [pools, apps] = await Promise.all([get('/pool', 'storage pools', Pools), readApps()])
    return truenasMetrics(info, pools, apps)
  },
}
