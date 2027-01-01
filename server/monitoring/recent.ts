// Small, bounded memories for diagnostics: the last few things that went wrong, the last few
// requests, and counters for outbound traffic. Nothing here grows without limit, and nothing here
// keeps a credential, a cookie, a query string or the text another machine sent.
import { type OutboundClient, OutboundError, type OutboundPurpose } from '../outbound/index.ts'

export interface RecentError {
  at: string
  /** Where it happened: `probe`, `storage`, `prune`, `integration`, `outbound`, `request`. */
  area: string
  /** A short machine word, for example an outbound error code. */
  code: string
  /** Plain words with links and addresses taken out. */
  message: string
  /** scheme://host:port, only when asked for. */
  destination?: string
  /** How many times in a row. */
  count: number
}

const LINK = /\b(?:https?|wss?):\/\/[^\s"'<>)]+/gi
const IPV4 = /\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g
const IPV6 = /\[[0-9a-f:.]+\](?::\d+)?/gi
const HOSTISH = /\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?\b/gi
const PATHISH = /(?:^|\s)(?:\/|[A-Za-z]:\\)[^\s:]+/g

/** Takes links, addresses, host names and file paths out of a message. */
export function redactText(text: string): string {
  return String(text)
    .replace(LINK, '[link]')
    .replace(IPV6, '[address]')
    .replace(IPV4, '[address]')
    .replace(HOSTISH, '[host]')
    .replace(PATHISH, ' [path]')
    .slice(0, 300)
}

export class RecentErrors {
  private items: (RecentError & { destination?: string })[] = []

  constructor(
    private max = 50,
    private now: () => number = Date.now,
  ) {}

  add(area: string, error: unknown): void {
    const e = error as any
    const outbound = error instanceof OutboundError ? error : null
    const code = String(outbound?.code ?? e?.code ?? e?.kind ?? e?.name ?? 'error').slice(0, 60)
    const message = redactText(String(e?.message ?? error ?? ''))
    const destination = outbound?.destination
    const last = this.items[this.items.length - 1]
    const at = new Date(this.now()).toISOString()
    if (
      last &&
      last.area === area &&
      last.code === code &&
      last.message === message &&
      last.destination === destination
    ) {
      last.count++
      last.at = at
      return
    }
    this.items.push({ at, area, code, message, destination, count: 1 })
    if (this.items.length > this.max) this.items.splice(0, this.items.length - this.max)
  }

  /** Newest first. Destinations are left out unless `reveal`. */
  list(reveal = false): RecentError[] {
    return [...this.items]
      .reverse()
      .map(({ destination, ...rest }) => (reveal && destination ? { ...rest, destination } : rest))
  }

  get size(): number {
    return this.items.length
  }
}

export interface RequestLine {
  at: string
  method: string
  /** The route pattern ("/api/apps/:id/history"), never the address as typed: no ids, no query. */
  route: string
  status: number
  ms: number
}

/** The last requests the server answered, for diagnostics. Never a query string, header or body. */
export class RequestLog {
  private items: RequestLine[] = []
  total = 0
  errors = 0

  constructor(private max = 200) {}

  add(line: RequestLine): void {
    this.total++
    if (line.status >= 500) this.errors++
    this.items.push(line)
    if (this.items.length > this.max) this.items.splice(0, this.items.length - this.max)
  }

  list(limit = 50): RequestLine[] {
    return this.items.slice(-limit).reverse()
  }
}

export interface OutboundStats {
  /** When counting began (server start). */
  since: string
  /** Connections opened for each purpose, and how they ended. */
  byPurpose: Record<string, { started: number; ok: number; failed: number; refused: number }>
  /** Failures by outbound error code. */
  failures: Record<string, number>
  total: number
  active: number
  queued: number
  lastAt: string | null
}

const REFUSALS = new Set([
  'invalid_url',
  'denied_scheme',
  'credentials_in_url',
  'denied_port',
  'denied_address',
  'denied_host',
  'not_approved',
  'invalid_request',
])

/** Wraps the outbound client so that every request is counted. `total` counts attempts that were
 *  allowed to leave: a request the policy refused is counted as `refused` and never as contact. */
export function countedClient(
  inner: OutboundClient,
  errors: RecentErrors,
  now: () => number = Date.now,
): OutboundClient & { outboundStats(): OutboundStats } {
  const since = new Date(now()).toISOString()
  const byPurpose: OutboundStats['byPurpose'] = {}
  const failures: Record<string, number> = {}
  let total = 0
  let lastAt: string | null = null

  const track = async <T>(purpose: OutboundPurpose | string, run: () => Promise<T>): Promise<T> => {
    const slot = (byPurpose[purpose] ??= { started: 0, ok: 0, failed: 0, refused: 0 })
    try {
      const out = await run()
      slot.started++
      slot.ok++
      total++
      lastAt = new Date(now()).toISOString()
      return out
    } catch (err) {
      const code = err instanceof OutboundError ? err.code : 'failed'
      failures[code] = (failures[code] ?? 0) + 1
      if (REFUSALS.has(code)) slot.refused++
      else {
        slot.started++
        slot.failed++
        total++
        lastAt = new Date(now()).toISOString()
      }
      // A cancelled request is the scheduler or the caller changing its mind, not a fault.
      if (code !== 'aborted') errors.add('outbound', err)
      throw err
    }
  }

  return {
    policy: inner.policy,
    fetch: (url, options) => track(options?.purpose, () => inner.fetch(url, options)),
    webSocket: (url, options) => track(options?.purpose, () => inner.webSocket(url, options)),
    inspectCertificate: (url, options) =>
      track(`${options?.purpose}:certificate`, () => inner.inspectCertificate(url, options)),
    resolve: (url, options) => inner.resolve(url, options),
    reloadCa: () => inner.reloadCa(),
    stats: () => inner.stats(),
    outboundStats: () => ({
      since,
      byPurpose: structuredClone(byPurpose),
      failures: { ...failures },
      total,
      ...inner.stats(),
      lastAt,
    }),
  }
}
