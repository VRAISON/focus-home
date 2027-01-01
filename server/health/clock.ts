// The scheduler never reads the time or sets a timer directly. It goes through a Clock, so tests
// can move time by hand.

export interface Clock {
  /** Milliseconds since the Unix epoch. */
  now(): number
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

/** The real clock. Its timers do not keep the process alive on their own. */
export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => {
    const handle = setTimeout(fn, ms)
    handle.unref?.()
    return handle
  },
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
}

interface ManualTimer {
  id: number
  at: number
  fn: () => void
}

/** A clock that only moves when told to. Timers run synchronously, in time order. */
export class ManualClock implements Clock {
  private time: number
  private timers: ManualTimer[] = []
  private nextId = 1

  constructor(start: number | string = '2027-01-01T00:00:00.000Z') {
    this.time = typeof start === 'string' ? Date.parse(start) : start
  }

  now(): number {
    return this.time
  }

  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.nextId++
    this.timers.push({ id, at: this.time + Math.max(0, ms), fn })
    return id
  }

  clearTimeout(handle: unknown): void {
    this.timers = this.timers.filter((t) => t.id !== handle)
  }

  /** How many timers are waiting. */
  get pending(): number {
    return this.timers.length
  }

  /** Moves time forward and runs every timer that comes due on the way. */
  advance(ms: number): void {
    const end = this.time + ms
    for (;;) {
      let next: ManualTimer | undefined
      for (const t of this.timers)
        if (t.at <= end && (!next || t.at < next.at || (t.at === next.at && t.id < next.id))) next = t
      if (!next) break
      this.timers = this.timers.filter((t) => t !== next)
      this.time = Math.max(this.time, next.at)
      next.fn()
    }
    this.time = end
  }

  /** Moves time forward WITHOUT running timers: what a frozen or suspended process looks like
   *  from the outside. Timers that came due run on the next `advance`. */
  jump(ms: number): void {
    this.time += ms
  }
}
