// The health state machine. Pure: no clock, no timers, no storage, no network.
// Give it a state, what was observed, the check's settings and the time; it returns the next
// state, the events to append and the incident changes to store.
//
// The rules (with default thresholds):
//   - one failure            -> warning
//   - two failures in a row  -> down, and one incident opens
//   - a success while in warning clears it (-> up)
//   - while down, one success is not enough: the state stays down and the incident stays open
//   - two successes in a row while down -> up (recovered), and the incident closes
//   - no result for too long -> stale. A missing result is never a success and never a failure.
//   - a check that is switched off is unmonitored, whatever arrives late
import {
  type CheckConfig,
  type CheckState,
  type HealthEventDraft,
  type HealthEventType,
  type HealthReason,
  type HealthState,
  type Incident,
  type ObservedState,
  statusAccepted,
  toHealthReason,
} from '../../shared/health.ts'

/** What one attempt to check an application produced.
 *  - `response`: the destination answered with a status code.
 *  - `failure`:  it could not be reached, for a reason from the controlled vocabulary.
 *  - `skipped`:  no attempt reached the network (not allowed, or an error inside FOCUS).
 *                This is a missing observation. It changes no counters. */
export type Observation =
  | { kind: 'response'; statusCode: number; latencyMs: number }
  | { kind: 'failure'; reason: HealthReason; latencyMs?: number | null }
  | { kind: 'skipped'; reason: HealthReason }

export type IncidentChange =
  | { type: 'opened'; incident: Incident }
  | {
      type: 'closed'
      incidentId: string
      layoutId: string
      appId: string
      startedAt: string | null
      recoveredAt: string | null
      closedAt: string
      downtimeMs: number | null
    }

export interface ReduceResult {
  state: CheckState
  events: HealthEventDraft[]
  incidents: IncidentChange[]
  /** False when the returned state is the one passed in. */
  changed: boolean
}

export interface Verdict {
  ok: boolean
  reason: HealthReason | null
  slow: boolean
}

const iso = (ms: number) => new Date(ms).toISOString()
const ms = (at: string | null) => (at === null ? Number.NaN : Date.parse(at))

/** Decides whether a result is the expected one. A slow expected answer is still a success. */
export function classify(observation: Exclude<Observation, { kind: 'skipped' }>, config: CheckConfig): Verdict {
  if (observation.kind === 'failure') return { ok: false, reason: toHealthReason(observation.reason), slow: false }
  if (!statusAccepted(observation.statusCode, config.expected))
    return { ok: false, reason: 'unexpected_status', slow: false }
  const slowMs = config.expected.slowMs
  return { ok: true, reason: null, slow: slowMs !== null && observation.latencyMs > slowMs }
}

/** Incident ids are derived from the check and the outage start, so replaying the same
 *  observations can never create a second incident for the same outage. */
export function incidentId(layoutId: string, appId: string, startedAt: string): string {
  return `${layoutId}:${appId}:${Date.parse(startedAt).toString(36)}`
}

/** How long after the due time a check may go without a result before it reads as stale. */
export function staleMarginMs(config: CheckConfig): number {
  return (config.staleFactor - 1) * config.intervalSec * 1000 + config.timeoutMs
}

/** Sets when the next check is due, and from that the time at which the state goes stale. */
export function scheduleNext(state: CheckState, nextDueMs: number, config: CheckConfig): CheckState {
  if (state.state === 'unmonitored') return state
  return { ...state, nextDueAt: iso(nextDueMs), staleAt: iso(nextDueMs + staleMarginMs(config)) }
}

/** A state for an application that is not being checked. Every check starts here. */
export function newCheckState(
  ids: { layoutId: string; appId: string },
  observer: string,
  nowMs: number,
  reason: HealthReason | null = null,
): CheckState {
  return {
    layoutId: ids.layoutId,
    appId: ids.appId,
    state: 'unmonitored',
    since: iso(nowMs),
    lastKnownState: null,
    lastCheckedAt: null,
    lastOkAt: null,
    lastLatencyMs: null,
    lastStatusCode: null,
    latencyNote: null,
    consecutiveFailures: 0,
    consecutiveSuccesses: 0,
    streakStartedAt: null,
    openIncidentId: null,
    incidentStartedAt: null,
    reason,
    skipReason: null,
    observer,
    nextDueAt: null,
    staleAt: null,
  }
}

function event(
  state: CheckState,
  type: HealthEventType,
  from: HealthState | null,
  to: HealthState,
  nowMs: number,
  extra: { reason?: HealthReason | null; incidentId?: string | null; latencyMs?: number | null } = {},
): HealthEventDraft {
  return {
    at: iso(nowMs),
    layoutId: state.layoutId,
    appId: state.appId,
    type,
    from,
    to,
    reason: extra.reason ?? null,
    incidentId: extra.incidentId ?? null,
    latencyMs: extra.latencyMs ?? null,
  }
}

/** Switches a check on. It starts in `checking`, due at once, with no result invented. */
export function enableCheck(state: CheckState, config: CheckConfig, nowMs: number): ReduceResult {
  if (state.state !== 'unmonitored') return { state, events: [], incidents: [], changed: false }
  const next = scheduleNext(
    {
      ...newCheckState(state, state.observer, nowMs),
      state: 'checking',
      lastCheckedAt: state.lastCheckedAt,
      lastOkAt: state.lastOkAt,
    },
    nowMs,
    config,
  )
  return {
    state: next,
    events: [event(state, 'check_enabled', 'unmonitored', 'checking', nowMs)],
    incidents: [],
    changed: true,
  }
}

/** Switches a check off. An open incident ends without a recovery time, because none was seen. */
export function disableCheck(state: CheckState, nowMs: number, reason: HealthReason | null = null): ReduceResult {
  if (state.state === 'unmonitored') {
    if (state.reason === reason) return { state, events: [], incidents: [], changed: false }
    return { state: { ...state, reason }, events: [], incidents: [], changed: true }
  }
  const incidents: IncidentChange[] = []
  if (state.openIncidentId)
    incidents.push({
      type: 'closed',
      incidentId: state.openIncidentId,
      layoutId: state.layoutId,
      appId: state.appId,
      startedAt: state.incidentStartedAt,
      recoveredAt: null,
      closedAt: iso(nowMs),
      downtimeMs: null,
    })
  const next: CheckState = {
    ...newCheckState(state, state.observer, nowMs, reason),
    lastCheckedAt: state.lastCheckedAt,
    lastOkAt: state.lastOkAt,
  }
  return {
    state: next,
    events: [
      event(state, 'check_disabled', state.state, 'unmonitored', nowMs, { reason, incidentId: state.openIncidentId }),
    ],
    incidents,
    changed: true,
  }
}

/** True when a monitored state has gone too long without a result. */
export function isOverdue(state: CheckState, nowMs: number): boolean {
  if (state.state === 'unmonitored' || state.state === 'stale') return false
  return state.staleAt !== null && nowMs >= ms(state.staleAt)
}

/** The state as it should be shown at `nowMs`: stale when overdue, otherwise unchanged.
 *  Use this on every read, so that a scheduler that has died cannot leave "up" on screen forever. */
export function withStaleness(state: CheckState, nowMs: number): CheckState {
  if (!isOverdue(state, nowMs)) return state
  return {
    ...state,
    state: 'stale',
    lastKnownState: state.state as ObservedState,
    since: state.staleAt ?? iso(nowMs),
  }
}

function goStale(state: CheckState, nowMs: number): ReduceResult {
  const next = withStaleness(state, nowMs)
  if (next === state) return { state, events: [], incidents: [], changed: false }
  return {
    state: next,
    events: [
      event(state, 'stale', state.state, 'stale', nowMs, {
        reason: state.skipReason,
        incidentId: state.openIncidentId,
      }),
    ],
    incidents: [],
    changed: true,
  }
}

/** The state machine.
 *  Pass `null` as the observation when time has passed and nothing was observed: the only thing
 *  that can happen then is `stale`. */
export function reduce(
  state: CheckState,
  observation: Observation | null,
  config: CheckConfig,
  nowMs: number,
): ReduceResult {
  // A result that arrives after a check was switched off is dropped.
  if (state.state === 'unmonitored') return { state, events: [], incidents: [], changed: false }
  if (observation === null) return goStale(state, nowMs)
  if (observation.kind === 'skipped') {
    const reason = toHealthReason(observation.reason)
    const noted = state.skipReason === reason ? state : { ...state, skipReason: reason }
    const result = goStale(noted, nowMs)
    return { ...result, changed: result.changed || noted !== state }
  }

  const at = iso(nowMs)
  const verdict = classify(observation, config)
  const { failuresToWarn, failuresToDown, successesToRecover } = config.thresholds
  const wasStale = state.state === 'stale'
  const prev: ObservedState = wasStale ? (state.lastKnownState ?? 'checking') : (state.state as ObservedState)
  const events: HealthEventDraft[] = []
  const incidents: IncidentChange[] = []
  const latencyMs =
    observation.kind === 'response' ? Math.max(0, Math.round(observation.latencyMs)) : (observation.latencyMs ?? null)

  const next: CheckState = {
    ...state,
    state: prev,
    lastKnownState: null,
    lastCheckedAt: at,
    lastLatencyMs: observation.kind === 'response' ? latencyMs : null,
    lastStatusCode: observation.kind === 'response' ? observation.statusCode : null,
    skipReason: null,
  }

  if (verdict.ok) {
    next.consecutiveSuccesses = state.consecutiveSuccesses + 1
    next.consecutiveFailures = 0
    next.streakStartedAt = state.consecutiveSuccesses > 0 ? (state.streakStartedAt ?? at) : at
    next.lastOkAt = at
    next.latencyNote = verdict.slow ? 'slow' : null
    if (prev === 'down') {
      if (next.consecutiveSuccesses >= successesToRecover) {
        // The service was first seen working again at the start of this run of successes.
        const recoveredAt = next.streakStartedAt
        const started = ms(state.incidentStartedAt)
        const downtimeMs = Number.isNaN(started) ? null : Math.max(0, ms(recoveredAt) - started)
        next.state = 'up'
        next.reason = null
        events.push(event(state, 'recovered', 'down', 'up', nowMs, { incidentId: state.openIncidentId, latencyMs }))
        if (state.openIncidentId)
          incidents.push({
            type: 'closed',
            incidentId: state.openIncidentId,
            layoutId: state.layoutId,
            appId: state.appId,
            startedAt: state.incidentStartedAt,
            recoveredAt,
            closedAt: at,
            downtimeMs,
          })
        next.openIncidentId = null
        next.incidentStartedAt = null
      }
      // Otherwise: still down, incident still open, until recovery is confirmed.
    } else {
      next.state = 'up'
      next.reason = null
      if (prev === 'warning') events.push(event(state, 'cleared', 'warning', 'up', nowMs, { latencyMs }))
    }
  } else {
    next.consecutiveFailures = state.consecutiveFailures + 1
    next.consecutiveSuccesses = 0
    next.streakStartedAt = state.consecutiveFailures > 0 ? (state.streakStartedAt ?? at) : at
    next.latencyNote = null
    if (prev === 'down') {
      // Same outage. No new incident and no new event, however often it flaps.
      next.reason = verdict.reason
    } else if (next.consecutiveFailures >= failuresToDown) {
      const startedAt = next.streakStartedAt
      const id = incidentId(state.layoutId, state.appId, startedAt)
      next.state = 'down'
      next.reason = verdict.reason
      next.openIncidentId = id
      next.incidentStartedAt = startedAt
      incidents.push({
        type: 'opened',
        incident: {
          id,
          layoutId: state.layoutId,
          appId: state.appId,
          startedAt,
          confirmedAt: at,
          recoveredAt: null,
          closedAt: null,
          downtimeMs: null,
          reason: verdict.reason,
        },
      })
      events.push(event(state, 'down', prev, 'down', nowMs, { reason: verdict.reason, incidentId: id, latencyMs }))
    } else if (next.consecutiveFailures >= failuresToWarn) {
      next.state = 'warning'
      next.reason = verdict.reason
      if (prev !== 'warning')
        events.push(event(state, 'warning', prev, 'warning', nowMs, { reason: verdict.reason, latencyMs }))
    }
    // Otherwise: below the warning threshold. The state keeps what it was.
  }

  if (wasStale)
    events.unshift(
      event(state, 'resumed', 'stale', next.state, nowMs, {
        reason: next.reason,
        incidentId: next.openIncidentId,
        latencyMs,
      }),
    )
  if (next.state !== state.state) next.since = at
  return {
    state: scheduleNext(next, nowMs + config.intervalSec * 1000, config),
    events,
    incidents,
    changed: true,
  }
}
