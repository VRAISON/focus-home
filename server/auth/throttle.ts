// Slows down guessing. Each key (an address, or an account) gets a few free mistakes; after that
// every further mistake locks the key for longer, doubling up to a ceiling. A success clears it.
// Kept in memory: a restart forgets it, which is acceptable because passwords are slow to check
// and the setup code is long.

export interface ThrottleOptions {
  /** Mistakes allowed before the first lock. */
  free: number
  /** Length of the first lock. */
  baseMs: number
  /** Longest lock. */
  maxMs: number
  now?: () => number
  /** Keys remembered at once. */
  maxKeys?: number
}

interface Entry {
  n: number
  until: number
  last: number
}

export class Throttle {
  private entries = new Map<string, Entry>()
  private now: () => number
  constructor(private opts: ThrottleOptions) {
    this.now = opts.now ?? Date.now
  }

  /** Seconds to wait before `key` may try again; 0 when it may try now. */
  retryAfter(key: string): number {
    const e = this.entries.get(key)
    const now = this.now()
    if (!e) return 0
    if (e.until > now) return Math.ceil((e.until - now) / 1000)
    // Old mistakes are forgotten once the longest lock has long passed.
    if (now - e.last > this.opts.maxMs * 2) this.entries.delete(key)
    return 0
  }

  fail(key: string) {
    const now = this.now()
    const old = this.entries.get(key)
    const e: Entry = old && now - old.last <= this.opts.maxMs * 2 ? old : { n: 0, until: 0, last: now }
    e.n++
    e.last = now
    if (e.n >= this.opts.free)
      e.until = now + Math.min(this.opts.maxMs, this.opts.baseMs * 2 ** Math.min(20, e.n - this.opts.free))
    this.entries.delete(key)
    this.entries.set(key, e)
    const max = this.opts.maxKeys ?? 5000
    // The oldest keys go first when there are too many.
    while (this.entries.size > max) this.entries.delete(this.entries.keys().next().value as string)
  }

  succeed(key: string) {
    this.entries.delete(key)
  }

  /** Forgets every key (local recovery: `focus-admin reset-owner`). */
  clear() {
    this.entries.clear()
  }
}

export interface PaceOptions {
  /** Mistakes within the window that cost nothing. */
  free: number
  /** Mistakes older than this no longer count. */
  windowMs: number
  /** The first delay; it doubles with each further mistake. */
  baseMs: number
  /** The longest delay. */
  maxMs: number
  now?: () => number
  maxKeys?: number
}

/**
 * A slow-down, not a lock. It counts recent mistakes for a key (an account, whatever address they
 * came from) and says how long the next attempt should be made to wait before it is looked at.
 * Nobody is ever refused by it, so someone else's mistakes cannot keep the right person out: at
 * worst the right person waits a few seconds.
 */
export class Pace {
  private entries = new Map<string, number[]>()
  private now: () => number
  private opts: PaceOptions

  constructor(opts: PaceOptions) {
    this.opts = opts
    this.now = opts.now ?? Date.now
  }

  private recent(key: string): number[] {
    const since = this.now() - this.opts.windowMs
    const kept = (this.entries.get(key) ?? []).filter((t) => t > since)
    if (kept.length) this.entries.set(key, kept)
    else this.entries.delete(key)
    return kept
  }

  /** Milliseconds the next attempt on `key` should wait; 0 for most people, always. */
  delayMs(key: string): number {
    const over = this.recent(key).length - this.opts.free
    if (over < 0) return 0
    return Math.min(this.opts.maxMs, this.opts.baseMs * 2 ** Math.min(20, over))
  }

  fail(key: string) {
    const kept = this.recent(key)
    kept.push(this.now())
    // Only the newest matter for the delay; the list never grows without limit.
    this.entries.delete(key)
    this.entries.set(key, kept.slice(-64))
    const max = this.opts.maxKeys ?? 5000
    while (this.entries.size > max) this.entries.delete(this.entries.keys().next().value as string)
  }

  clear() {
    this.entries.clear()
  }
}
