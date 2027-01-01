// Runs the checks. It owns no network code and no storage code: it is handed a `probe` function,
// a `HealthRepository` and a `Clock`, and it feeds what the probe reports through the pure state
// machine in engine.ts.
//
// Guarantees:
//   - one list of checks keyed by layout and app, and one timer. Calling `sync` or `start` again
//     can never create a second worker for the same check.
//   - at most one probe in flight per target, and a fixed number in flight overall.
//   - a probe that throws, or that answers with nonsense, is a MISSING observation. It is never
//     counted as a failure, so a bug inside FOCUS cannot look like every service going down.
//   - a probe that does not answer in time is recorded as a timeout, and its slot stays taken
//     until it really settles, so stuck probes cannot pile up.
//   - storage errors are counted and reported. They never stop the checks.
import {
  type CheckConfig,
  type CheckConfigInput,
  type CheckState,
  checkKey,
  type HealthEventDraft,
  type HealthReason,
  type Incident,
  type MonitorStatus,
  type ObservationSample,
  resolveCheckConfig,
  toHealthReason,
} from '../../shared/health.ts'
import { type Clock, systemClock } from './clock.ts'
import {
  classify,
  disableCheck,
  enableCheck,
  type IncidentChange,
  newCheckState,
  type Observation,
  type ReduceResult,
  reduce,
  scheduleNext,
} from './engine.ts'
import { DEFAULT_RETENTION, HEARTBEAT_KEY, type HealthRepository, type RetentionPolicy } from './repository.ts'

/** One application as the scheduler needs to know it. Pass every visible application of every
 *  layout, monitored or not, so that the counts of unmonitored applications are right. */
export interface CheckSpec {
  layoutId: string
  appId: string
  /** The owner switched the check on. */
  enabled: boolean
  /** Set when the check is on but must not run, for example `not_approved`. The application is
   *  then shown as unmonitored with this reason. */
  blockedReason?: HealthReason | null
  /** Names the destination (for example the id of the approved target). Two checks with the same
   *  key are never probed at the same moment, and a check whose key changes starts over in
   *  `checking`. Defaults to the check's own key. Never shown to anyone. */
  targetKey?: string
  config?: CheckConfigInput | null
  /** Anything the probe needs. The scheduler passes it through untouched. */
  target?: unknown
}

/** What a probe reports. `latencyMs` may be left out of a response; the scheduler then uses the
 *  time the probe took. */
export type ProbeObservation =
  | { kind: 'response'; statusCode: number; latencyMs?: number }
  | { kind: 'failure'; reason: HealthReason; latencyMs?: number | null }
  | { kind: 'skipped'; reason: HealthReason }

/** Checks one destination once. It must give up when `signal` aborts and within `timeoutMs`.
 *  It should report unreachable destinations as `{ kind: 'failure' }` and reserve throwing for
 *  real defects. */
export type Probe = (
  spec: CheckSpec,
  options: { timeoutMs: number; signal: AbortSignal },
) => Promise<ProbeObservation> | ProbeObservation

export interface BackoffOptions {
  /** Each further failure while down multiplies the wait by this. */
  backoffFactor: number
  /** The wait never grows beyond this many normal intervals... */
  backoffMaxFactor: number
  /** ...nor beyond this long, unless the normal interval is itself longer. */
  backoffMaxMs: number
  /** The wait is moved by up to this share either way, so checks do not line up. */
  jitterRatio: number
}

export const DEFAULT_BACKOFF: BackoffOptions = {
  backoffFactor: 2,
  backoffMaxFactor: 4,
  backoffMaxMs: 300_000,
  jitterRatio: 0.1,
}

export interface HealthSchedulerOptions extends Partial<BackoffOptions> {
  probe: Probe
  repository: HealthRepository
  /** The named place the checks run from, for example "FOCUS on nas". */
  observer: string
  clock?: Clock
  /** Returns a number in [0, 1). */
  random?: () => number
  /** Instance-wide check settings. A check's own settings win over these. */
  defaults?: CheckConfigInput | null
  /** Probes in flight at once, over all checks. */
  concurrency?: number
  /** How often the scheduler looks for due checks. Also its heartbeat. */
  tickMs?: number
  /** No tick for this long means the scheduler is not healthy. */
  stallAfterMs?: number
  /** New and resumed checks are spread over this long, so a restart is not a burst. */
  startupSpreadMs?: number
  /** Extra time a probe gets beyond its own timeout before the scheduler records a timeout. */
  probeGraceMs?: number
  retention?: Partial<RetentionPolicy>
  pruneIntervalMs?: number
  /** The heartbeat is written to storage at most this often. */
  heartbeatPersistMs?: number
  /** Told about problems inside monitoring. `area` is safe to log; `error` may not be. */
  onError?: (area: 'probe' | 'storage' | 'prune', error: unknown) => void
}

export interface SyncResult {
  /** Checks now being run that were not before (new, or switched on). */
  enabled: number
  /** Checks switched off or blocked. */
  disabled: number
  /** Checks whose destination changed and that started over. */
  reset: number
  /** Checks carried over from storage after a restart. */
  resumed: number
  /** Applications no longer present. */
  removed: number
  unchanged: number
}

/** How long to wait before the next check of this state, before jitter.
 *  Normal interval, except while an outage is confirmed and still failing: then the wait grows
 *  by `backoffFactor` per further failure, up to a cap, so a dead service is not hammered and a
 *  recovery is still noticed within a known time. */
export function baseDelayMs(state: CheckState, config: CheckConfig, options: BackoffOptions = DEFAULT_BACKOFF): number {
  const interval = config.intervalSec * 1000
  if (state.state !== 'down' || state.consecutiveFailures === 0) return interval
  const cap = Math.max(interval, Math.min(interval * options.backoffMaxFactor, options.backoffMaxMs))
  const steps = Math.max(0, state.consecutiveFailures - config.thresholds.failuresToDown)
  return Math.min(cap, interval * options.backoffFactor ** Math.min(steps, 30))
}

/** `baseDelayMs` moved by the jitter: always within `base * (1 ± jitterRatio)`. */
export function nextDelayMs(
  state: CheckState,
  config: CheckConfig,
  random: number,
  options: BackoffOptions = DEFAULT_BACKOFF,
): number {
  const r = Math.min(1, Math.max(0, random))
  return Math.round(baseDelayMs(state, config, options) * (1 + options.jitterRatio * (2 * r - 1)))
}

interface Flight {
  controller: AbortController
  watchdog: unknown
}

interface Entry {
  key: string
  spec: CheckSpec
  config: CheckConfig
  targetKey: string
  state: CheckState
  /** Bumped whenever the check is switched on, off or started over. A result from an older
   *  generation is dropped. */
  generation: number
  flight: Flight | null
}

const iso = (ms: number) => new Date(ms).toISOString()

export class HealthScheduler {
  private readonly probe: Probe
  private readonly repo: HealthRepository
  private readonly clock: Clock
  private readonly random: () => number
  private readonly observer: string
  private readonly defaults: CheckConfigInput | null
  private readonly concurrency: number
  private readonly tickMs: number
  private readonly stallAfterMs: number
  private readonly startupSpreadMs: number
  private readonly probeGraceMs: number
  private readonly backoff: BackoffOptions
  private readonly retention: RetentionPolicy
  private readonly pruneIntervalMs: number
  private readonly heartbeatPersistMs: number
  private readonly onError: (area: 'probe' | 'storage' | 'prune', error: unknown) => void

  private entries = new Map<string, Entry>()
  private busyTargets = new Set<string>()
  private flights = new Set<Flight>()
  private idleWaiters: (() => void)[] = []
  private timer: unknown = null
  private running = false
  private loaded = false
  private lastTickMs: number | null = null
  private lastHeartbeatMs: number | null = null
  private lastPruneMs: number | null = null
  private persistenceFailures = 0

  constructor(options: HealthSchedulerOptions) {
    this.probe = options.probe
    this.repo = options.repository
    this.clock = options.clock ?? systemClock
    this.random = options.random ?? Math.random
    this.observer = options.observer
    this.defaults = options.defaults ?? null
    this.concurrency = Math.max(1, Math.floor(options.concurrency ?? 6))
    this.tickMs = Math.max(50, options.tickMs ?? 1000)
    this.stallAfterMs = Math.max(this.tickMs * 2, options.stallAfterMs ?? 15_000)
    this.startupSpreadMs = Math.max(0, options.startupSpreadMs ?? 5000)
    this.probeGraceMs = Math.max(0, options.probeGraceMs ?? 1000)
    this.backoff = {
      backoffFactor: Math.max(1, options.backoffFactor ?? DEFAULT_BACKOFF.backoffFactor),
      backoffMaxFactor: Math.max(1, options.backoffMaxFactor ?? DEFAULT_BACKOFF.backoffMaxFactor),
      backoffMaxMs: Math.max(0, options.backoffMaxMs ?? DEFAULT_BACKOFF.backoffMaxMs),
      jitterRatio: Math.min(0.5, Math.max(0, options.jitterRatio ?? DEFAULT_BACKOFF.jitterRatio)),
    }
    this.retention = { ...DEFAULT_RETENTION, ...options.retention }
    this.pruneIntervalMs = Math.max(this.tickMs, options.pruneIntervalMs ?? 600_000)
    this.heartbeatPersistMs = Math.max(0, options.heartbeatPersistMs ?? 15_000)
    this.onError = options.onError ?? (() => {})
  }

  /** Makes the set of checks match `specs`. Safe to call as often as the layouts change, and
   *  after a restart: states stored earlier are picked up, not started over.
   *  Applications missing from `specs` are dropped, and an open incident of theirs is ended. */
  sync(specs: readonly CheckSpec[]): SyncResult {
    const now = this.clock.now()
    const result: SyncResult = { enabled: 0, disabled: 0, reset: 0, resumed: 0, removed: 0, unchanged: 0 }
    const stored = this.loadStored()
    const wanted = new Map<string, CheckSpec>()
    for (const spec of specs) wanted.set(checkKey(spec.layoutId, spec.appId), spec)

    for (const [key, spec] of wanted) {
      const config = resolveCheckConfig(spec.config, this.defaults)
      const targetKey = spec.targetKey ?? key
      const blocked = spec.blockedReason ? toHealthReason(spec.blockedReason) : null
      const monitored = spec.enabled && !blocked
      let entry = this.entries.get(key)
      let fresh = false

      if (!entry) {
        const persisted = stored.get(key)
        stored.delete(key)
        fresh = !persisted
        entry = {
          key,
          spec,
          config,
          targetKey,
          state: persisted ?? newCheckState(spec, this.observer, now, blocked),
          generation: 0,
          flight: null,
        }
        this.entries.set(key, entry)
        if (persisted && monitored && persisted.state !== 'unmonitored') {
          // Carried over a restart. Old results stay visible with their times; if they are too
          // old they read as stale until a new result arrives.
          const staleness = reduce(persisted, null, config, now)
          let state = staleness.state
          const due = state.nextDueAt === null ? Number.NaN : Date.parse(state.nextDueAt)
          if (!(due > now)) state = { ...state, nextDueAt: iso(now + this.spread()) }
          this.commit(entry, { ...state, observer: this.observer }, staleness.events, staleness.incidents, null)
          result.resumed++
          continue
        }
      } else {
        entry.spec = spec
        entry.config = config
        if (entry.targetKey !== targetKey) {
          const wasMonitored = entry.state.state !== 'unmonitored'
          entry.targetKey = targetKey
          if (wasMonitored && monitored) {
            // A different destination: what was known about the old one says nothing about this one.
            const off = disableCheck(entry.state, now)
            const on = enableCheck(off.state, config, now)
            entry.generation++
            this.commit(
              entry,
              { ...on.state, nextDueAt: iso(now + this.spread()) },
              [...off.events, ...on.events],
              [...off.incidents, ...on.incidents],
              null,
            )
            result.reset++
            continue
          }
        }
      }

      const isMonitored = entry.state.state !== 'unmonitored'
      if (monitored && !isMonitored) {
        const on = enableCheck({ ...entry.state, observer: this.observer }, config, now)
        entry.generation++
        this.commit(entry, { ...on.state, nextDueAt: iso(now + this.spread()) }, on.events, on.incidents, null)
        result.enabled++
      } else if (!monitored && isMonitored) {
        const off = disableCheck(entry.state, now, blocked)
        entry.generation++
        this.commit(entry, off.state, off.events, off.incidents, null)
        result.disabled++
      } else if (!monitored) {
        const off = disableCheck(entry.state, now, blocked)
        if (off.changed || fresh) this.commit(entry, off.state, [], [], null)
        result.unchanged++
      } else {
        result.unchanged++
      }
    }

    // Applications that are gone: from this run, and left in storage by an earlier one.
    const gone: CheckState[] = [...stored.values()]
    for (const [key, entry] of this.entries)
      if (!wanted.has(key)) {
        entry.generation++
        this.entries.delete(key)
        gone.push(entry.state)
      }
    for (const state of gone) {
      const off = disableCheck(state, now)
      this.persist(() => {
        if (off.events.length > 0) this.repo.appendEvents(off.events)
        this.applyIncidents(off.incidents)
        this.repo.deleteCheckState(state.layoutId, state.appId)
      })
      result.removed++
    }
    return result
  }

  /** Starts the timer. Calling it again while running does nothing. */
  start(): void {
    if (this.running) return
    this.running = true
    this.tick()
    this.arm()
  }

  /** Stops the timer, cancels probes in flight and drops their results. Nothing runs afterwards. */
  stop(): void {
    this.running = false
    if (this.timer !== null) this.clock.clearTimeout(this.timer)
    this.timer = null
    for (const entry of this.entries.values()) entry.generation++
    for (const flight of this.flights) {
      this.clock.clearTimeout(flight.watchdog)
      flight.controller.abort()
    }
    this.persistHeartbeat(true)
  }

  /** One pass: heartbeat, mark overdue checks stale, start what is due, prune now and then.
   *  Runs on the timer; may also be called directly. Never throws. */
  tick(): void {
    const now = this.clock.now()
    this.lastTickMs = now
    try {
      this.persistHeartbeat(false)
      for (const entry of this.entries.values()) {
        if (entry.state.state === 'unmonitored' || entry.flight) continue
        const staleness = reduce(entry.state, null, entry.config, now)
        if (staleness.changed) this.commit(entry, staleness.state, staleness.events, staleness.incidents, null)
      }
      const due = [...this.entries.values()]
        .filter((e) => e.state.state !== 'unmonitored' && !e.flight && dueMs(e.state) <= now)
        .sort((a, b) => dueMs(a.state) - dueMs(b.state) || (a.key < b.key ? -1 : 1))
      for (const entry of due) {
        if (this.flights.size >= this.concurrency) break
        if (this.busyTargets.has(entry.targetKey)) continue
        this.launch(entry)
      }
      if (this.lastPruneMs === null || now - this.lastPruneMs >= this.pruneIntervalMs) {
        this.lastPruneMs = now
        try {
          this.repo.prune(this.retention, now)
        } catch (error) {
          this.onError('prune', error)
        }
      }
    } catch (error) {
      this.onError('storage', error)
    }
  }

  /** Asks for one check to run at the next tick instead of waiting for its turn. */
  requestCheck(layoutId: string, appId: string): boolean {
    const entry = this.entries.get(checkKey(layoutId, appId))
    if (!entry || entry.state.state === 'unmonitored') return false
    entry.state = { ...entry.state, nextDueAt: iso(this.clock.now()) }
    return true
  }

  /** Resolves when no probe is in flight. */
  whenIdle(): Promise<void> {
    if (this.flights.size === 0) return Promise.resolve()
    return new Promise((resolve) => this.idleWaiters.push(resolve))
  }

  /** The stored state of every application. Pass these through summary.ts before showing them:
   *  that is where overdue states become `stale` even if this scheduler has stopped ticking. */
  states(): CheckState[] {
    return [...this.entries.values()].map((e) => ({ ...e.state }))
  }

  state(layoutId: string, appId: string): CheckState | null {
    const entry = this.entries.get(checkKey(layoutId, appId))
    return entry ? { ...entry.state } : null
  }

  status(): MonitorStatus {
    const now = this.clock.now()
    let lastTickAt = this.lastTickMs === null ? null : iso(this.lastTickMs)
    if (lastTickAt === null) {
      try {
        lastTickAt = this.repo.getMeta(HEARTBEAT_KEY)
      } catch {
        lastTickAt = null
      }
    }
    return {
      running: this.running,
      schedulerHealthy: this.running && this.lastTickMs !== null && now - this.lastTickMs <= this.stallAfterMs,
      lastTickAt,
      observer: this.observer,
      inFlight: this.flights.size,
      persistenceFailures: this.persistenceFailures,
    }
  }

  private arm(): void {
    this.timer = this.clock.setTimeout(() => {
      if (!this.running) return
      this.tick()
      this.arm()
    }, this.tickMs)
  }

  private spread(): number {
    return Math.floor(this.random() * this.startupSpreadMs)
  }

  private loadStored(): Map<string, CheckState> {
    const stored = new Map<string, CheckState>()
    if (this.loaded) return stored
    this.loaded = true
    try {
      for (const state of this.repo.loadCheckStates()) stored.set(checkKey(state.layoutId, state.appId), state)
    } catch (error) {
      this.persistenceFailures++
      this.onError('storage', error)
    }
    return stored
  }

  private launch(entry: Entry): void {
    const generation = entry.generation
    const targetKey = entry.targetKey
    const timeoutMs = entry.config.timeoutMs
    const startedMs = this.clock.now()
    const controller = new AbortController()
    let recorded = false

    const deliver = (observation: Observation) => {
      if (recorded) return
      recorded = true
      if (this.entries.get(entry.key) === entry && entry.generation === generation) this.record(entry, observation)
      this.share(entry, targetKey, observation)
    }
    const flight: Flight = {
      controller,
      watchdog: this.clock.setTimeout(() => {
        controller.abort()
        deliver({ kind: 'failure', reason: 'timeout' })
      }, timeoutMs + this.probeGraceMs),
    }
    const settle = () => {
      this.clock.clearTimeout(flight.watchdog)
      this.flights.delete(flight)
      this.busyTargets.delete(targetKey)
      if (entry.flight === flight) entry.flight = null
      if (this.flights.size === 0) for (const resolve of this.idleWaiters.splice(0)) resolve()
    }

    entry.flight = flight
    this.flights.add(flight)
    this.busyTargets.add(targetKey)

    let pending: Promise<ProbeObservation>
    try {
      pending = Promise.resolve(this.probe(entry.spec, { timeoutMs, signal: controller.signal }))
    } catch (error) {
      pending = Promise.reject(error)
    }
    pending.then(
      (raw) => {
        deliver(this.normalize(raw, this.clock.now() - startedMs))
        settle()
      },
      (error) => {
        // A defect in the probe is a missing observation, not an outage.
        this.onError('probe', error)
        deliver({ kind: 'skipped', reason: 'internal' })
        settle()
      },
    )
  }

  /**
   * One answer serves every check of the same target. Several layouts may show the same
   * application (a copy of a layout, for example); the destination is then asked once, and each of
   * those checks judges the answer by its own settings. A check takes part when it is due now or
   * within half of its own interval, which also keeps such checks in step from then on.
   */
  private share(leader: Entry, targetKey: string, observation: Observation): void {
    // A check that did not run (blocked, not approved) says nothing about the others.
    if (observation.kind === 'skipped') return
    const now = this.clock.now()
    for (const other of this.entries.values()) {
      if (other === leader || other.targetKey !== targetKey || other.flight) continue
      if (other.state.state === 'unmonitored') continue
      if (dueMs(other.state) - now > other.config.intervalSec * 500) continue
      this.record(other, observation)
    }
  }

  private normalize(raw: ProbeObservation, elapsedMs: number): Observation {
    const bad: Observation = { kind: 'skipped', reason: 'internal' }
    if (typeof raw !== 'object' || raw === null) return bad
    if (raw.kind === 'skipped') return { kind: 'skipped', reason: toHealthReason(raw.reason) }
    if (raw.kind === 'failure') {
      const latencyMs = typeof raw.latencyMs === 'number' && Number.isFinite(raw.latencyMs) ? raw.latencyMs : null
      return { kind: 'failure', reason: toHealthReason(raw.reason), latencyMs }
    }
    if (raw.kind === 'response') {
      if (!Number.isInteger(raw.statusCode) || raw.statusCode < 100 || raw.statusCode > 599) return bad
      const given = raw.latencyMs
      const latencyMs = typeof given === 'number' && Number.isFinite(given) && given >= 0 ? given : elapsedMs
      return { kind: 'response', statusCode: raw.statusCode, latencyMs: Math.max(0, Math.round(latencyMs)) }
    }
    return bad
  }

  private record(entry: Entry, observation: Observation): void {
    const now = this.clock.now()
    const result: ReduceResult = reduce(entry.state, observation, entry.config, now)
    const delay = nextDelayMs(result.state, entry.config, this.random(), this.backoff)
    // A skipped attempt must not push the stale time further out: nothing was learned.
    const state =
      observation.kind === 'skipped'
        ? { ...result.state, nextDueAt: result.state.state === 'unmonitored' ? null : iso(now + delay) }
        : scheduleNext(result.state, now + delay, entry.config)
    let sample: ObservationSample | null = null
    if (observation.kind !== 'skipped') {
      const verdict = classify(observation, entry.config)
      sample = {
        layoutId: entry.state.layoutId,
        appId: entry.state.appId,
        at: iso(now),
        ok: verdict.ok,
        latencyMs: observation.kind === 'response' ? observation.latencyMs : (observation.latencyMs ?? null),
        statusCode: observation.kind === 'response' ? observation.statusCode : null,
        reason: verdict.reason,
      }
    }
    this.commit(entry, { ...state, observer: this.observer }, result.events, result.incidents, sample)
  }

  /** Memory first, then storage in one transaction. If storage fails the checks carry on. */
  private commit(
    entry: Entry,
    state: CheckState,
    events: readonly HealthEventDraft[],
    incidents: readonly IncidentChange[],
    sample: ObservationSample | null,
  ): void {
    entry.state = state
    this.persist(() => {
      this.repo.saveCheckState(state)
      if (events.length > 0) this.repo.appendEvents(events)
      this.applyIncidents(incidents)
      if (sample) this.repo.appendSample(sample)
    })
  }

  private applyIncidents(changes: readonly IncidentChange[]): void {
    for (const change of changes) {
      if (change.type === 'opened') {
        // Never reopen or overwrite an incident that is already stored under this id.
        if (!this.repo.getIncident(change.incident.id)) this.repo.saveIncident(change.incident)
        continue
      }
      const existing: Incident = this.repo.getIncident(change.incidentId) ?? {
        id: change.incidentId,
        layoutId: change.layoutId,
        appId: change.appId,
        startedAt: change.startedAt ?? change.closedAt,
        confirmedAt: change.startedAt ?? change.closedAt,
        recoveredAt: null,
        closedAt: null,
        downtimeMs: null,
        reason: null,
      }
      this.repo.saveIncident({
        ...existing,
        recoveredAt: change.recoveredAt,
        closedAt: change.closedAt,
        downtimeMs: change.downtimeMs,
      })
    }
  }

  private persist(write: () => void): void {
    try {
      this.repo.transaction(write)
    } catch (error) {
      this.persistenceFailures++
      this.onError('storage', error)
    }
  }

  private persistHeartbeat(force: boolean): void {
    if (this.lastTickMs === null) return
    if (!force && this.lastHeartbeatMs !== null && this.lastTickMs - this.lastHeartbeatMs < this.heartbeatPersistMs)
      return
    this.lastHeartbeatMs = this.lastTickMs
    try {
      this.repo.setMeta(HEARTBEAT_KEY, iso(this.lastTickMs))
    } catch (error) {
      this.onError('storage', error)
    }
  }
}

function dueMs(state: CheckState): number {
  return state.nextDueAt === null ? Number.POSITIVE_INFINITY : Date.parse(state.nextDueAt)
}
