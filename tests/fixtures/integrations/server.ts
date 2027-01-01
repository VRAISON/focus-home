// A practice device for the smoke test: a small HTTP server on 127.0.0.1 that answers the TrueNAS
// and UniFi read paths from the synthetic fixtures in this folder. It is the only thing
// scripts/smoke-integrations.mjs is ever pointed at during development and in tests.
//
// Run by hand:  node tests/fixtures/integrations/server.ts [port]     (ports 18180 to 18199)
import http from 'node:http'
import { serveWebSocket } from '../../outbound.fixtures.ts'
import * as truenas from './truenas.ts'
import * as unifi from './unifi.ts'

export const FIXTURE_KEY = 'fixture-key-not-a-real-one'
export const FIXTURE_HOSTNAME = truenas.systemInfo.hostname

/** The user the fixture key belongs to, for the JSON-RPC sign-in that needs a name. */
export const FIXTURE_USER = 'focus-readonly'

/** `rpc` is a TrueNAS 27: no REST API, /api/versions answers, and JSON-RPC 2.0 over a WebSocket at
 *  /api/current. `rpc28` is the same without the older sign-in that needs no user name. */
export type Mode = 'ok' | 'html' | 'slow' | 'gone' | 'sparse' | 'redirect' | 'rpc' | 'rpc28'

const V1 = '/proxy/network/integration/v1'
const SITE = `${V1}/sites/${unifi.SITE_ID}`

function routes(mode: Mode): Record<string, unknown> {
  if (mode === 'gone' || mode === 'rpc' || mode === 'rpc28') return {}
  if (mode === 'sparse') {
    return {
      '/api/v2.0/system/info': { version: truenas.systemInfo.version },
      '/api/v2.0/pool': [{ name: 'tank' }],
      [`${V1}/info`]: unifi.info,
      [`${V1}/sites`]: unifi.sites,
      [`${SITE}/clients`]: { data: [] },
      [`${SITE}/devices`]: unifi.devicesNoGateway,
    }
  }
  return {
    '/api/v2.0/system/info': truenas.systemInfo,
    '/api/v2.0/pool': truenas.pools,
    '/api/v2.0/app': truenas.apps,
    [`${V1}/info`]: unifi.info,
    [`${V1}/sites`]: unifi.sites,
    [`${SITE}/clients`]: unifi.clients,
    [`${SITE}/devices`]: unifi.devices,
    [`${SITE}/devices/${unifi.GATEWAY_ID}/statistics/latest`]: unifi.gatewayStatistics,
  }
}

/** Starts the practice device. Every request is recorded in `seen` as "METHOD path". */
export function startFixtureServer(port: number, mode: Mode = 'ok') {
  const seen: string[] = []
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    seen.push(`${req.method} ${url.pathname}`)
    const send = (code: number, body: string, type = 'application/json') => {
      res.writeHead(code, { 'content-type': type })
      res.end(body)
    }
    if (req.method !== 'GET') return send(405, '{}')
    // The list of API versions is read without a key, as on the real system. Only systems with the
    // WebSocket API have it.
    if (url.pathname === '/api/versions') {
      return mode === 'rpc' || mode === 'rpc28'
        ? send(200, JSON.stringify(truenas.apiVersions))
        : send(404, '{"message":"Not found"}')
    }
    const key = req.headers['x-api-key'] ?? String(req.headers.authorization ?? '').replace(/^Bearer /, '')
    if (key !== FIXTURE_KEY) return send(401, JSON.stringify(unifi.unauthorized))
    if (mode === 'slow') return // never answers
    if (mode === 'redirect') {
      res.writeHead(302, { location: 'http://192.0.2.1/elsewhere' })
      return res.end()
    }
    if (mode === 'html') return send(200, '<!doctype html><title>Sign in</title>', 'text/html')
    const body = routes(mode)[url.pathname]
    if (body === undefined) return send(404, '{"message":"Not found"}')
    send(200, JSON.stringify(body))
  })
  if (mode === 'rpc' || mode === 'rpc28') {
    serveWebSocket(server, (socket, onText, req) => {
      seen.push(`WS ${new URL(req.url ?? '/', 'http://127.0.0.1').pathname}`)
      let signedIn = false
      const reads: Record<string, unknown> = {
        'system.info': truenas.systemInfo27,
        'pool.query': truenas.pools,
        'app.query': truenas.apps,
      }
      onText((text) => {
        const call = JSON.parse(text) as { id: number; method: string; params?: any[] }
        seen.push(`RPC ${call.method}`)
        const answer = (body: object) => socket.sendText(JSON.stringify({ jsonrpc: '2.0', id: call.id, ...body }))
        const missing = () => answer({ error: { code: -32601, message: 'Method does not exist' } })
        if (call.method === 'auth.login_ex') {
          const p = call.params?.[0] ?? {}
          signedIn = p.mechanism === 'API_KEY_PLAIN' && p.username === FIXTURE_USER && p.api_key === FIXTURE_KEY
          return answer({ result: signedIn ? truenas.loginSuccess : { response_type: 'AUTH_ERR' } })
        }
        if (call.method === 'auth.login_with_api_key') {
          if (mode === 'rpc28') return missing()
          signedIn = call.params?.[0] === FIXTURE_KEY
          return answer({ result: signedIn })
        }
        if (!(call.method in reads)) return missing()
        if (!signedIn)
          return answer({
            error: { code: -32000, message: 'Not authenticated', data: { errname: 'ENOTAUTHENTICATED' } },
          })
        answer({ result: reads[call.method] })
      })
    })
  }
  return new Promise<{ seen: string[]; close: () => Promise<void> }>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () =>
      resolve({
        seen,
        close: () =>
          new Promise<void>((done) => {
            server.closeAllConnections()
            server.close(() => done())
          }),
      }),
    )
  })
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replaceAll('\\', '/'))) {
  const port = Number(process.argv[2]) || 18180
  await startFixtureServer(port)
  console.log(`Practice device on http://127.0.0.1:${port} (key: ${FIXTURE_KEY}). Ctrl-C to stop.`)
}
