// Shared by the monitoring tests: a server whose clock only moves when told to, real outbound
// requests, and a practice service on 127.0.0.1 (ports 18320 to 18339) that records what reaches it.
// Nothing here can reach anything but this machine: names resolve through a table that is empty
// unless a test fills it, and every lookup is recorded.
import http from 'node:http'
import { afterEach } from 'vitest'
import type { AppOptions } from '../server/app.ts'
import { ManualClock } from '../server/health/clock.ts'
import { emptyProfile } from '../shared/defaults.ts'
import type { AppEntry, Profile } from '../shared/types.ts'
import { claim, start } from './access-helpers.ts'
import { tableResolver } from './outbound.fixtures.ts'

export const MINUTE = 60_000
// Each test file starts somewhere else in the range, so they rarely meet.
let nextPort = Math.floor(Math.random() * 20)
const servers: { close: () => Promise<void> }[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close()
})

/** Runs `listen` on the first free port of this area's range (18320 to 18339). Test files run
 *  side by side, so a port may be taken by another file's practice service. */
export async function onFreePort<T>(listen: (port: number) => Promise<T>): Promise<{ port: number; value: T }> {
  for (let tries = 0; tries < 60; tries++) {
    const port = 18320 + (nextPort++ % 20)
    try {
      return { port, value: await listen(port) }
    } catch (err: any) {
      if (err?.code !== 'EADDRINUSE') throw err
      if (tries % 20 === 19) await new Promise((r) => setTimeout(r, 100))
    }
  }
  throw new Error('No free test port between 18320 and 18339.')
}

/** A small service that answers every request with `status` and records it. */
export async function practiceService(status = 200) {
  const seen: string[] = []
  const state = { status, headers: {} as Record<string, string>, body: 'ok' as string | Buffer }
  const { port, value: server } = await onFreePort(
    (port) =>
      new Promise<http.Server>((resolve, reject) => {
        const server = http.createServer((req, res) => {
          seen.push(`${req.method} ${req.url}`)
          res.writeHead(state.status, { 'content-type': 'text/plain', ...state.headers })
          res.end(state.body)
        })
        server.once('error', reject)
        server.listen(port, '127.0.0.1', () => resolve(server))
      }),
  )
  let closed = false
  const close = () =>
    closed
      ? Promise.resolve()
      : new Promise<void>((done) => {
          closed = true
          server.closeAllConnections()
          server.close(() => done())
        })
  servers.push({ close })
  return { port, origin: `http://127.0.0.1:${port}`, seen, state, close }
}

/** A server with a hand-moved clock and the real outbound client, limited to this machine. */
export async function monitored(extra: Partial<AppOptions> = {}, dataDir?: string) {
  const clock = (extra.clock as ManualClock | undefined) ?? new ManualClock('2027-03-01T08:00:00.000Z')
  const names = tableResolver({})
  const built = await start(
    {
      clock,
      probe: undefined,
      allowLoopback: true,
      resolver: names.resolver,
      observerName: 'FOCUS on test-box',
      // No spreading and no jitter: a check is due exactly one interval after the last one.
      health: { startupSpreadMs: 0, random: () => 0.5 },
      ...extra,
    },
    dataDir,
  )
  const { app, health } = built
  /** Moves the clock, lets the scheduler do what is due, and waits for the answers. Time moves a
   *  second at a time, so that a real request started on the way is answered before the clock
   *  reaches its time limit. */
  const step = async (ms = MINUTE) => {
    for (let left = ms; left > 0; left -= 1000) {
      clock.advance(Math.min(1000, left))
      health.scheduler.tick()
      await health.scheduler.whenIdle()
    }
  }
  const as = (headers: Record<string, string>) => ({
    get: (url: string) => app.inject({ url, headers }),
    post: (url: string, payload: unknown = {}) => app.inject({ method: 'POST', url, headers, payload: payload as any }),
    put: (url: string, payload: unknown) => app.inject({ method: 'PUT', url, headers, payload: payload as any }),
  })
  return { ...built, clock, lookups: names.calls, step, as }
}

export const appEntry = (id: string, url: string, extra: Partial<AppEntry> = {}): AppEntry => ({
  id,
  name: id[0].toUpperCase() + id.slice(1),
  url,
  categoryId: 'media',
  ...extra,
})

/** Creates (or replaces) a layout through the API, as the owner. */
export async function saveLayout(
  app: any,
  owner: Record<string, string>,
  id: string,
  name: string,
  apps: AppEntry[],
  change: (p: Profile) => void = () => {},
) {
  const exists = (await app.inject({ url: '/api/state', headers: owner })).json().profiles.some((p: any) => p.id === id)
  if (!exists) {
    const made = await app.inject({ method: 'POST', url: '/api/profiles', headers: owner, payload: { name } })
    if (made.statusCode !== 200 || made.json().profile.id !== id)
      throw new Error(`creating layout ${id} answered ${made.statusCode}: ${made.body}`)
  }
  const p = emptyProfile(id, name)
  p.apps = apps
  change(p)
  const saved = await app.inject({ method: 'PUT', url: `/api/profiles/${id}`, headers: owner, payload: p })
  if (saved.statusCode !== 200) throw new Error(`saving layout ${id} answered ${saved.statusCode}: ${saved.body}`)
  return saved.json().profile as Profile
}

export { claim }
