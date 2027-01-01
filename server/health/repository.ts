// Where the health model keeps what it knows. The scheduler and the summary code only ever talk
// to this interface. `MemoryHealthRepository` below is the reference implementation; the SQLite
// one must behave the same way (tests/health-repository.test.ts can be pointed at either).
//
// Every method is synchronous, which matches `node:sqlite`. All times are UTC ISO-8601 strings.
import {
  type CheckState,
  checkKey,
  type HealthEvent,
  type HealthEventDraft,
  type Incident,
  type ObservationSample,
} from '../../shared/health.ts'

export interface EventQuery {
  /** Only events with an id greater than this. */
  afterId?: number
  /** Only events at or after this time. */
  since?: string
  /** Only these layouts. Null or left out means every layout. An empty list means none. */
  layoutIds?: readonly string[] | null
  appId?: string
  /** Oldest first (`asc`, the default) or newest first. */
  order?: 'asc' | 'desc'
  limit: number
}

export interface SampleQuery {
  /** Inclusive lower bound. */
  from?: string
  /** Exclusive upper bound. */
  to?: string
  /** Keep only the newest this many. */
  limit?: number
}

export interface IncidentQuery {
  /** True: only open incidents. False: only ended ones. Left out: both. */
  open?: boolean
  layoutIds?: readonly string[] | null
  limit?: number
}

export interface RetentionPolicy {
  /** Samples older than this are removed. */
  maxSampleAgeMs: number
  /** At most this many samples are kept per check (the newest). */
  maxSamplesPerCheck: number
  /** Events older than this are removed. */
  maxEventAgeMs: number
  /** At most this many events are kept in total (the newest). */
  maxEvents: number
  /** Ended incidents older than this are removed. Open incidents are always kept. */
  maxIncidentAgeMs: number
}

export const DEFAULT_RETENTION: RetentionPolicy = {
  maxSampleAgeMs: 7 * 24 * 3600_000,
  maxSamplesPerCheck: 3000,
  maxEventAgeMs: 90 * 24 * 3600_000,
  maxEvents: 50_000,
  maxIncidentAgeMs: 365 * 24 * 3600_000,
}

export interface PruneResult {
  samples: number
  events: number
  incidents: number
}

export interface HealthRepository {
  /** Runs `fn` so that its writes are stored together or not at all. */
  transaction<T>(fn: () => T): T

  loadCheckStates(): CheckState[]
  /** Inserts or replaces the state of one check (keyed by layout and app). */
  saveCheckState(state: CheckState): void
  deleteCheckState(layoutId: string, appId: string): void

  /** Appends events and returns them with their new ids. Ids only grow and are never reused,
   *  even after pruning. */
  appendEvents(events: readonly HealthEventDraft[]): HealthEvent[]
  listEvents(query: EventQuery): HealthEvent[]
  /** The highest id ever given out, or 0. */
  latestEventId(): number

  appendSample(sample: ObservationSample): void
  /** Samples of one check, oldest first. */
  listSamples(layoutId: string, appId: string, query?: SampleQuery): ObservationSample[]

  /** Inserts or replaces one incident (keyed by id). */
  saveIncident(incident: Incident): void
  getIncident(id: string): Incident | null
  /** Newest first, by start time. */
  listIncidents(query?: IncidentQuery): Incident[]

  /** The last event a reader (a signed-in person or a device) acknowledged, or 0. */
  getCursor(readerId: string): number
  setCursor(readerId: string, eventId: number): void

  /** Small named values, such as the scheduler heartbeat. */
  getMeta(key: string): string | null
  setMeta(key: string, value: string): void

  /** Removes what the policy no longer keeps. Never removes open incidents or check states. */
  prune(policy: RetentionPolicy, nowMs: number): PruneResult
}

/** The meta key under which the scheduler stores its heartbeat. */
export const HEARTBEAT_KEY = 'health.lastTickAt'

const inLayouts = (layoutIds: readonly string[] | null | undefined, layoutId: string) =>
  layoutIds === null || layoutIds === undefined || layoutIds.includes(layoutId)

/** Keeps everything in memory. Used by tests, and a safe fallback when storage is unavailable. */
export class MemoryHealthRepository implements HealthRepository {
  private states = new Map<string, CheckState>()
  private events: HealthEvent[] = []
  private nextEventId = 1
  private samples = new Map<string, ObservationSample[]>()
  private incidents = new Map<string, Incident>()
  private cursors = new Map<string, number>()
  private meta = new Map<string, string>()

  transaction<T>(fn: () => T): T {
    return fn()
  }

  loadCheckStates(): CheckState[] {
    return [...this.states.values()].map((s) => ({ ...s }))
  }
  saveCheckState(state: CheckState): void {
    this.states.set(checkKey(state.layoutId, state.appId), { ...state })
  }
  deleteCheckState(layoutId: string, appId: string): void {
    this.states.delete(checkKey(layoutId, appId))
  }

  appendEvents(events: readonly HealthEventDraft[]): HealthEvent[] {
    const stored = events.map((e) => ({ ...e, id: this.nextEventId++ }))
    this.events.push(...stored)
    return stored.map((e) => ({ ...e }))
  }
  listEvents(query: EventQuery): HealthEvent[] {
    const afterId = query.afterId ?? 0
    const matches = this.events.filter(
      (e) =>
        e.id > afterId &&
        (query.since === undefined || e.at >= query.since) &&
        inLayouts(query.layoutIds, e.layoutId) &&
        (query.appId === undefined || e.appId === query.appId),
    )
    if (query.order === 'desc') matches.reverse()
    return matches.slice(0, Math.max(0, query.limit)).map((e) => ({ ...e }))
  }
  latestEventId(): number {
    return this.nextEventId - 1
  }

  appendSample(sample: ObservationSample): void {
    const key = checkKey(sample.layoutId, sample.appId)
    const list = this.samples.get(key)
    if (list) list.push({ ...sample })
    else this.samples.set(key, [{ ...sample }])
  }
  listSamples(layoutId: string, appId: string, query: SampleQuery = {}): ObservationSample[] {
    let list = (this.samples.get(checkKey(layoutId, appId)) ?? []).filter(
      (s) => (query.from === undefined || s.at >= query.from) && (query.to === undefined || s.at < query.to),
    )
    if (query.limit !== undefined) list = query.limit > 0 ? list.slice(-query.limit) : []
    return list.map((s) => ({ ...s }))
  }

  saveIncident(incident: Incident): void {
    this.incidents.set(incident.id, { ...incident })
  }
  getIncident(id: string): Incident | null {
    const found = this.incidents.get(id)
    return found ? { ...found } : null
  }
  listIncidents(query: IncidentQuery = {}): Incident[] {
    const list = [...this.incidents.values()]
      .filter(
        (i) =>
          (query.open === undefined || (i.closedAt === null) === query.open) && inLayouts(query.layoutIds, i.layoutId),
      )
      .sort((a, b) => (a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : 0))
    return (query.limit === undefined ? list : list.slice(0, Math.max(0, query.limit))).map((i) => ({ ...i }))
  }

  getCursor(readerId: string): number {
    return this.cursors.get(readerId) ?? 0
  }
  setCursor(readerId: string, eventId: number): void {
    this.cursors.set(readerId, eventId)
  }

  getMeta(key: string): string | null {
    return this.meta.get(key) ?? null
  }
  setMeta(key: string, value: string): void {
    this.meta.set(key, value)
  }

  prune(policy: RetentionPolicy, nowMs: number): PruneResult {
    const result: PruneResult = { samples: 0, events: 0, incidents: 0 }
    const sampleCutoff = new Date(nowMs - policy.maxSampleAgeMs).toISOString()
    for (const [key, list] of this.samples) {
      let kept = list.filter((s) => s.at >= sampleCutoff)
      if (kept.length > policy.maxSamplesPerCheck)
        kept = policy.maxSamplesPerCheck > 0 ? kept.slice(-policy.maxSamplesPerCheck) : []
      result.samples += list.length - kept.length
      if (kept.length === 0) this.samples.delete(key)
      else this.samples.set(key, kept)
    }
    const eventCutoff = new Date(nowMs - policy.maxEventAgeMs).toISOString()
    let keptEvents = this.events.filter((e) => e.at >= eventCutoff)
    if (keptEvents.length > policy.maxEvents)
      keptEvents = policy.maxEvents > 0 ? keptEvents.slice(-policy.maxEvents) : []
    result.events = this.events.length - keptEvents.length
    this.events = keptEvents
    const incidentCutoff = new Date(nowMs - policy.maxIncidentAgeMs).toISOString()
    for (const [id, incident] of this.incidents)
      if (incident.closedAt !== null && incident.closedAt < incidentCutoff) {
        this.incidents.delete(id)
        result.incidents++
      }
    return result
  }
}
