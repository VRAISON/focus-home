// A local stand-in for the services a home dashboard links to. It listens on 127.0.0.1 only and can
// pretend that a service is up, slow, failing, asking for a sign-in, refusing connections or hanging,
// and it can change on command, in-process or over a small control address. It also remembers every
// request it received, so a test can prove that saving or importing a link contacted nothing.
//
// Each pretend service lives under its own path:  http://127.0.0.1:<port>/s/<name>/...
// Control (for a second process such as a demo script):
//   GET  /__control                 -> every service, its mode and its request count
//   POST /__control/<name>          -> {"mode":"down"}  (any field of ServiceBehaviour)
//   POST /__control/<name>/reset    -> forget recorded requests
import http from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import { HOST } from '../support/ports.ts'

export type ServiceMode =
  /** Answers 200 straight away. */
  | 'up'
  /** Answers 200 after `delayMs`. */
  | 'slow'
  /** Answers 500. */
  | 'failing'
  /** Answers 401 with a sign-in challenge: the service is there, the visitor is just not signed in. */
  | 'unauthorized'
  /** Answers 302 to another path on this same server. */
  | 'redirect'
  /** Closes the connection without answering, like a stopped service. */
  | 'down'
  /** Accepts the request and never answers, until the server stops. */
  | 'hang'

export interface ServiceBehaviour {
  mode: ServiceMode
  /** Delay before answering in "slow" mode. */
  delayMs: number
  /** Status sent in "up" and "slow" mode. */
  status: number
  /** Body sent with a successful answer. JSON when it is an object. */
  body: string | Record<string, unknown>
}

export interface SeenRequest {
  at: number
  method: string
  path: string
  headers: http.IncomingHttpHeaders
}

const DEFAULTS: ServiceBehaviour = { mode: 'up', delayMs: 3000, status: 200, body: 'ok' }

export class FixtureServices {
  private server: http.Server | null = null
  private sockets = new Set<Socket>()
  private services = new Map<string, { behaviour: ServiceBehaviour; seen: SeenRequest[] }>()
  private timers = new Set<NodeJS.Timeout>()
  port = 0

  get origin(): string {
    return `http://${HOST}:${this.port}`
  }

  /** The address to use as a launch link or health-check target for one pretend service. */
  url(name: string, path = ''): string {
    this.ensure(name)
    return `${this.origin}/s/${encodeURIComponent(name)}${path}`
  }

  /** Changes how a service behaves from now on. Creating it if needed. */
  set(name: string, change: Partial<ServiceBehaviour> | ServiceMode): ServiceBehaviour {
    const entry = this.ensure(name)
    Object.assign(entry.behaviour, typeof change === 'string' ? { mode: change } : change)
    return entry.behaviour
  }

  /** Requests a service has received, oldest first. */
  seen(name: string): SeenRequest[] {
    return [...this.ensure(name).seen]
  }

  /** Total requests received by every service (control requests are not counted). */
  totalSeen(): number {
    let n = 0
    for (const s of this.services.values()) n += s.seen.length
    return n
  }

  /** Forgets recorded requests and puts every service back to "up". */
  reset(): void {
    for (const s of this.services.values()) {
      s.behaviour = { ...DEFAULTS }
      s.seen = []
    }
  }

  async start(port: number): Promise<this> {
    if (this.server) throw new Error('This fixture server is already running.')
    const server = http.createServer((req, res) => this.handle(req, res))
    server.on('connection', (socket) => {
      this.sockets.add(socket)
      socket.on('close', () => this.sockets.delete(socket))
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen({ port, host: HOST, exclusive: true }, resolve)
    })
    this.server = server
    this.port = (server.address() as AddressInfo).port
    return this
  }

  async stop(): Promise<void> {
    const server = this.server
    if (!server) return
    this.server = null
    for (const t of this.timers) clearTimeout(t)
    this.timers.clear()
    for (const socket of this.sockets) socket.destroy()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }

  private ensure(name: string) {
    let entry = this.services.get(name)
    if (!entry) {
      entry = { behaviour: { ...DEFAULTS }, seen: [] }
      this.services.set(name, entry)
    }
    return entry
  }

  private json(res: http.ServerResponse, status: number, data: unknown) {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    res.end(JSON.stringify(data))
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const url = new URL(req.url ?? '/', this.origin)
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent)

    if (parts[0] === '__control') return this.control(req, res, parts.slice(1))
    if (parts[0] !== 's' || !parts[1]) return this.json(res, 404, { error: 'No such fixture service.' })

    const entry = this.ensure(parts[1])
    entry.seen.push({
      at: Date.now(),
      method: req.method ?? 'GET',
      path: url.pathname + url.search,
      headers: req.headers,
    })
    const b = entry.behaviour
    const ok = () => {
      if (typeof b.body === 'string') {
        res.writeHead(b.status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
        res.end(req.method === 'HEAD' ? undefined : b.body)
      } else this.json(res, b.status, b.body)
    }
    switch (b.mode) {
      case 'up':
        return ok()
      case 'slow': {
        const t = setTimeout(() => {
          this.timers.delete(t)
          if (!res.destroyed) ok()
        }, b.delayMs)
        this.timers.add(t)
        return
      }
      case 'failing':
        return this.json(res, 500, { error: 'The fixture service is failing on purpose.' })
      case 'unauthorized':
        res.writeHead(401, { 'www-authenticate': 'Basic realm="fixture"', 'content-type': 'text/plain' })
        return res.end('Sign in first.')
      case 'redirect':
        res.writeHead(302, { location: `/s/${encodeURIComponent(parts[1])}/landed` })
        return res.end()
      case 'down':
        return void req.socket.destroy()
      case 'hang':
        return
    }
  }

  private control(req: http.IncomingMessage, res: http.ServerResponse, parts: string[]) {
    if (req.method === 'GET' && parts.length === 0) {
      const all = Object.fromEntries(
        [...this.services].map(([name, s]) => [name, { ...s.behaviour, requests: s.seen.length }]),
      )
      return this.json(res, 200, { services: all })
    }
    if (req.method !== 'POST' || !parts[0]) return this.json(res, 404, { error: 'Unknown control request.' })
    if (parts[1] === 'reset') {
      this.ensure(parts[0]).seen = []
      return this.json(res, 200, { ok: true })
    }
    let text = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      text += chunk
      if (text.length > 64 * 1024) req.destroy()
    })
    req.on('end', () => {
      try {
        const change = text ? (JSON.parse(text) as Partial<ServiceBehaviour>) : {}
        const modes: ServiceMode[] = ['up', 'slow', 'failing', 'unauthorized', 'redirect', 'down', 'hang']
        if (change.mode && !modes.includes(change.mode))
          return this.json(res, 400, { error: `Unknown mode. Use one of: ${modes.join(', ')}.` })
        this.json(res, 200, this.set(parts[0], change))
      } catch {
        this.json(res, 400, { error: 'Send a JSON object, for example {"mode":"down"}.' })
      }
    })
  }
}

// Run directly to get a fixture server for manual work or a demo:
//   npx tsx e2e/fixtures/service-server.ts [port]
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const port = Number(process.argv[2] ?? 18239)
  const services = await new FixtureServices().start(port)
  console.log(
    `Fixture services on ${services.origin}  (try ${services.url('films')} and POST ${services.origin}/__control/films {"mode":"down"})`,
  )
  for (const sig of ['SIGINT', 'SIGTERM'] as const)
    process.on(sig, () => void services.stop().then(() => process.exit(0)))
}
