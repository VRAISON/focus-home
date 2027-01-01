// Port bookkeeping for the browser tests. Everything listens on 127.0.0.1 only, inside the range
// reserved for this area (18200-18239), so parallel areas never collide.
import net from 'node:net'

export const HOST = '127.0.0.1'
/** How many parallel workers the port plan supports. Keep `workers` in playwright.config.ts at or below this. */
export const MAX_WORKERS = 8

/**
 * Several areas run the browser tests in the same checkout at the same time. Setting
 * FOCUS_E2E_PORT_FIRST moves the whole plan to 40 ports of the caller's own, starting there: one
 * port per worker for servers, one for fixture services, four for scripts, two per worker for the
 * servers single tests start for themselves, and four for the https fixture.
 */
const OWN_FIRST = Number(process.env.FOCUS_E2E_PORT_FIRST) || 0

export const RANGES = OWN_FIRST
  ? {
      app: { first: OWN_FIRST, last: OWN_FIRST + 7 },
      services: { first: OWN_FIRST + 8, last: OWN_FIRST + 15 },
      scripts: { first: OWN_FIRST + 16, last: OWN_FIRST + 19 },
      // A worker runs one test at a time, so the access and the assistant tests can share these.
      accessFresh: { first: OWN_FIRST + 20, last: OWN_FIRST + 35 },
      assistantFresh: { first: OWN_FIRST + 20, last: OWN_FIRST + 35 },
      tls: { first: OWN_FIRST + 36, last: OWN_FIRST + 39 },
    }
  : ({
      /** FOCUS Home servers under test: two candidate ports per worker. */
      app: { first: 18200, last: 18215 },
      /** Fixture service servers (pretend home services): two candidate ports per worker. */
      services: { first: 18216, last: 18231 },
      /** Stand-alone scripts: baseline capture, performance measurement, manual runs. */
      scripts: { first: 18232, last: 18239 },
      /** Servers a single access test starts for itself (an unclaimed or locked installation): two per worker. */
      accessFresh: { first: 18400, last: 18419 },
      /** The server every assistant and share test starts for itself: two per worker. */
      assistantFresh: { first: 18420, last: 18435 },
      /** The https fixture with a certificate it signed itself. */
      tls: { first: 18456, last: 18459 },
    } as const)

export function isFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = net.createServer()
    probe.once('error', () => resolve(false))
    probe.listen({ port, host: HOST, exclusive: true }, () => probe.close(() => resolve(true)))
  })
}

/** Ports a worker may use inside a range: every MAX_WORKERS-th port starting at its own slot. */
export function candidates(range: { first: number; last: number }, slot: number): number[] {
  const out: number[] = []
  for (let p = range.first + (slot % MAX_WORKERS); p <= range.last; p += MAX_WORKERS) out.push(p)
  return out
}

/** The first free port among a worker's candidates. Throws with a plain explanation when none is free. */
export async function claimPort(range: { first: number; last: number }, slot: number): Promise<number> {
  const list = candidates(range, slot)
  for (const port of list) if (await isFree(port)) return port
  throw new Error(
    `No free port for worker slot ${slot}: ${list.join(', ')} are all in use on ${HOST}. ` +
      'A server from an earlier run may still be running; stop it and try again.',
  )
}

/** The first free port anywhere in a range (for stand-alone scripts, which run one at a time). */
export async function claimAny(range: { first: number; last: number }): Promise<number> {
  for (let port = range.first; port <= range.last; port++) if (await isFree(port)) return port
  throw new Error(`No free port between ${range.first} and ${range.last} on ${HOST}.`)
}
