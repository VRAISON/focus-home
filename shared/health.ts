// The health model shared by the server, the browser and the MCP bridge.
//
// Everything here is a plain type or a small pure function. Times are UTC ISO-8601 strings
// (`Date.prototype.toISOString`), so they sort as text and mean the same thing everywhere.

/** What the dashboard can say about one application.
 *  - `unmonitored`: no check is configured, or its destination is not approved.
 *  - `checking`:    a check is configured and no result has arrived yet.
 *  - `up`:          the latest results are the expected ones.
 *  - `warning`:     a failure has been seen and is not yet confirmed as an outage.
 *  - `down`:        enough consecutive failures to call it an outage.
 *  - `stale`:       the last result is too old to trust. The last known state is kept beside it. */
export const HEALTH_STATES = ['unmonitored', 'checking', 'up', 'warning', 'down', 'stale'] as const
export type HealthState = (typeof HEALTH_STATES)[number]

/** A state that comes from a result, as opposed to `stale`, which comes from the lack of one. */
export type ObservedState = Exclude<HealthState, 'stale'>

/** The only reasons that ever leave the server. Raw error text, addresses and links never do. */
export const HEALTH_REASONS = [
  'timeout',
  'refused',
  'dns',
  'tls',
  'unreachable',
  'reset',
  'unexpected_status',
  'redirect',
  'too_large',
  'not_approved',
  'blocked',
  'invalid_target',
  'internal',
  'error',
] as const
export type HealthReason = (typeof HEALTH_REASONS)[number]

/** Maps anything to the controlled vocabulary. An unknown value becomes `error`. */
export function toHealthReason(value: unknown): HealthReason {
  return (HEALTH_REASONS as readonly unknown[]).includes(value) ? (value as HealthReason) : 'error'
}

/** One accepted status code, or an inclusive range of them. */
export type StatusRule = number | readonly [number, number]

export interface ExpectedResult {
  /** Status codes that count as the expected answer. Add 401 and 403 here when the address
   *  is a sign-in page and being asked to sign in is the healthy answer. */
  statuses: StatusRule[]
  /** An answer slower than this gets a "slow" note. It is never a failure. Null turns the note off. */
  slowMs: number | null
}

export interface CheckThresholds {
  /** Consecutive failures before `warning`. */
  failuresToWarn: number
  /** Consecutive failures before `down`. */
  failuresToDown: number
  /** Consecutive successes, while down, before `up` again. */
  successesToRecover: number
}

/** The full settings of one check, after defaults and limits are applied. */
export interface CheckConfig {
  intervalSec: number
  timeoutMs: number
  expected: ExpectedResult
  thresholds: CheckThresholds
  /** A check is `stale` when no result has arrived for about this many intervals. */
  staleFactor: number
}

/** What an owner may set on one check, or for the whole instance. Anything left out is inherited. */
export interface CheckConfigInput {
  intervalSec?: number
  timeoutMs?: number
  expected?: Partial<ExpectedResult>
  thresholds?: Partial<CheckThresholds>
  staleFactor?: number
}

export const DEFAULT_CHECK_CONFIG: CheckConfig = {
  intervalSec: 60,
  timeoutMs: 5000,
  expected: { statuses: [[200, 399]], slowMs: 1500 },
  thresholds: { failuresToWarn: 1, failuresToDown: 2, successesToRecover: 2 },
  staleFactor: 3,
}

export const CHECK_LIMITS = {
  intervalSec: [15, 86_400],
  timeoutMs: [500, 30_000],
  threshold: [1, 10],
  staleFactor: [2, 20],
  slowMs: [1, 60_000],
} as const

function clampInt(value: unknown, [min, max]: readonly [number, number], fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.round(value)))
}

function validCode(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= 100 && n <= 599
}

function cleanStatuses(rules: unknown): StatusRule[] {
  if (!Array.isArray(rules)) return []
  const out: StatusRule[] = []
  for (const rule of rules) {
    if (validCode(rule)) out.push(rule)
    else if (Array.isArray(rule) && rule.length === 2 && validCode(rule[0]) && validCode(rule[1]) && rule[0] <= rule[1])
      out.push([rule[0], rule[1]])
  }
  return out
}

/** Layers a check's own settings over the instance defaults over the built-in defaults, and keeps
 *  every number inside `CHECK_LIMITS`. Unusable values fall back to the layer below. */
export function resolveCheckConfig(check?: CheckConfigInput | null, instance?: CheckConfigInput | null): CheckConfig {
  const base = DEFAULT_CHECK_CONFIG
  const pick = <T>(get: (c: CheckConfigInput) => T | undefined): T | undefined => {
    const own = check ? get(check) : undefined
    return own !== undefined ? own : instance ? get(instance) : undefined
  }
  const statuses = [cleanStatuses(check?.expected?.statuses), cleanStatuses(instance?.expected?.statuses)].find(
    (s) => s.length > 0,
  )
  const slow = pick((c) => c.expected?.slowMs)
  const failuresToDown = clampInt(
    pick((c) => c.thresholds?.failuresToDown),
    CHECK_LIMITS.threshold,
    base.thresholds.failuresToDown,
  )
  const failuresToWarn = Math.min(
    failuresToDown,
    clampInt(
      pick((c) => c.thresholds?.failuresToWarn),
      CHECK_LIMITS.threshold,
      base.thresholds.failuresToWarn,
    ),
  )
  return {
    intervalSec: clampInt(
      pick((c) => c.intervalSec),
      CHECK_LIMITS.intervalSec,
      base.intervalSec,
    ),
    timeoutMs: clampInt(
      pick((c) => c.timeoutMs),
      CHECK_LIMITS.timeoutMs,
      base.timeoutMs,
    ),
    expected: {
      statuses: statuses ?? base.expected.statuses.map((r) => (typeof r === 'number' ? r : ([r[0], r[1]] as const))),
      slowMs: slow === null ? null : clampInt(slow, CHECK_LIMITS.slowMs, base.expected.slowMs ?? 1500),
    },
    thresholds: {
      failuresToWarn,
      failuresToDown,
      successesToRecover: clampInt(
        pick((c) => c.thresholds?.successesToRecover),
        CHECK_LIMITS.threshold,
        base.thresholds.successesToRecover,
      ),
    },
    staleFactor: clampInt(
      pick((c) => c.staleFactor),
      CHECK_LIMITS.staleFactor,
      base.staleFactor,
    ),
  }
}

/** True when a status code is one of the expected answers. */
export function statusAccepted(code: number, expected: ExpectedResult): boolean {
  return expected.statuses.some((rule) =>
    typeof rule === 'number' ? code === rule : code >= rule[0] && code <= rule[1],
  )
}

/** The stable name of one check: an application inside a layout. */
export function checkKey(layoutId: string, appId: string): string {
  return `${layoutId}:${appId}`
}

/** The current, persisted standing of one check. */
export interface CheckState {
  layoutId: string
  appId: string
  state: HealthState
  /** When the current state began. */
  since: string
  /** Only while `stale`: the state the last result left behind. */
  lastKnownState: ObservedState | null
  /** When the last result arrived. Null until one has. */
  lastCheckedAt: string | null
  /** When the last expected answer arrived. */
  lastOkAt: string | null
  /** Response time of the last check that got an answer. Null when it got none. */
  lastLatencyMs: number | null
  lastStatusCode: number | null
  /** "slow" when the last expected answer took longer than the slow threshold. Not a failure. */
  latencyNote: 'slow' | null
  consecutiveFailures: number
  consecutiveSuccesses: number
  /** When the current run of failures or successes began. */
  streakStartedAt: string | null
  openIncidentId: string | null
  /** When the open incident's first failure was seen. */
  incidentStartedAt: string | null
  /** Why the check is failing, or why it is not monitored. Null when there is nothing to explain. */
  reason: HealthReason | null
  /** Why the latest attempt produced no result at all (it was not allowed, or broke inside FOCUS). */
  skipReason: HealthReason | null
  /** The named place the check runs from, for example "FOCUS on nas". A result says what this
   *  observer could reach. It does not prove another device can. */
  observer: string
  /** When the next check is due. Null when unmonitored. */
  nextDueAt: string | null
  /** With no newer result by this time, the check reads as `stale`. Null when unmonitored. */
  staleAt: string | null
}

export const HEALTH_EVENT_TYPES = [
  'warning',
  'down',
  'recovered',
  'cleared',
  'stale',
  'resumed',
  'check_enabled',
  'check_disabled',
] as const
export type HealthEventType = (typeof HEALTH_EVENT_TYPES)[number]

/** One line of the append-only change log. `id` only ever grows, so it works as a read cursor. */
export interface HealthEvent {
  id: number
  at: string
  layoutId: string
  appId: string
  type: HealthEventType
  from: HealthState | null
  to: HealthState
  reason: HealthReason | null
  incidentId: string | null
  latencyMs: number | null
}
export type HealthEventDraft = Omit<HealthEvent, 'id'>

/** One confirmed outage of one application. */
export interface Incident {
  id: string
  layoutId: string
  appId: string
  /** The first failure of the run that became the outage. */
  startedAt: string
  /** When enough failures had been seen to call it an outage. */
  confirmedAt: string
  /** The first success of the run that confirmed recovery. Null while open, and null when the
   *  incident ended because monitoring stopped. */
  recoveredAt: string | null
  /** When the incident ended, by recovery or because its check was switched off or removed. */
  closedAt: string | null
  /** `recoveredAt - startedAt`. Null unless recovery was observed. */
  downtimeMs: number | null
  reason: HealthReason | null
}

/** One stored check result. A missing result is never stored as a sample. */
export interface ObservationSample {
  layoutId: string
  appId: string
  at: string
  ok: boolean
  latencyMs: number | null
  statusCode: number | null
  reason: HealthReason | null
}

/** Whether the part of FOCUS that runs the checks is itself alive. */
export interface MonitorStatus {
  running: boolean
  schedulerHealthy: boolean
  lastTickAt: string | null
  observer: string
  /** Checks waiting for an answer right now. */
  inFlight: number
  /** Results that could not be written to storage since start-up. */
  persistenceFailures: number
}

/** - `ok`: at least one check has finished and nothing needs attention.
 *  - `attention`: something is in warning, down or stale.
 *  - `unknown`: nothing has finished checking, or nothing is monitored. Never shown as "all normal".
 *  - `monitoring_problem`: the checker itself is not running, so nothing below can be trusted as current. */
export type OverallHealth = 'ok' | 'attention' | 'unknown' | 'monitoring_problem'

export interface HealthSummary {
  overall: OverallHealth
  /** Every application counted, monitored or not. */
  total: number
  /** Applications with a check switched on: up + warning + down + stale + checking. */
  monitored: number
  up: number
  warning: number
  down: number
  stale: number
  checking: number
  unmonitored: number
  /** warning + down. */
  affected: number
  schedulerHealthy: boolean
  lastTickAt: string | null
  observer: string
  /** The newest result among the counted checks. */
  lastCheckedAt: string | null
  /** When this summary was computed. */
  at: string
}

/** A response-time shift large enough to mention. See `latencyChange` in server/health/summary.ts. */
export interface LatencyChange {
  layoutId: string
  appId: string
  direction: 'slower' | 'faster'
  previousMedianMs: number
  recentMedianMs: number
  recentSamples: number
  previousSamples: number
}

export interface IncidentView extends Incident {
  /** For an open incident: time since it started, up to now. For a closed one: `downtimeMs`. */
  durationMs: number | null
  /** The check's current state, when it still exists. */
  state: HealthState | null
  lastCheckedAt: string | null
}

/** What changed for one reader since the event they last acknowledged. Reading it changes nothing:
 *  the reader's cursor only moves when they acknowledge `ackCursor`. */
export interface SinceLastVisit {
  /** The cursor this answer was computed from. */
  cursor: number
  /** The newest event included here. Acknowledge this value to mark everything shown as read. */
  ackCursor: number
  unread: number
  /** True when more unread events exist than were returned. */
  truncated: boolean
  currentIncidents: IncidentView[]
  /** Applications with an unconfirmed failure right now. */
  warnings: CheckState[]
  /** Outages that ended after the cursor. */
  recoveries: IncidentView[]
  latencyChanges: LatencyChange[]
  events: HealthEvent[]
  lastCheckedAt: string | null
  observer: string
  at: string
}

/** The stored results of one check over a window of time, with what is missing said plainly. */
export interface HistoryWindow {
  layoutId: string
  appId: string
  from: string
  to: string
  /** Oldest first. */
  samples: ObservationSample[]
  observed: number
  ok: number
  failed: number
  /** Share of observed results that were the expected one. Null when nothing was observed:
   *  no uptime is ever claimed for time without results. */
  okRatio: number | null
  /** Share of the window (0 to 1) that is not inside a gap. */
  coverage: number
  /** Stretches with no result for longer than the gap threshold. */
  gaps: { from: string; to: string }[]
  /** True when older samples in the window were left out to respect the limit. `from` is then
   *  the time of the oldest sample returned. */
  truncated: boolean
}

// ---------- What the HTTP API answers (server/routes/status.ts, server/routes/targets.ts) ----------

/** One application in `GET /api/status`. Everything here is safe to show to a viewer of the
 *  layout except the two fields marked "owner only", which are left out for anyone else. */
export interface AppHealth {
  state: HealthState
  /** When the current state began. */
  since: string
  /** Only while `stale`: the state the last result left behind. */
  lastKnownState: ObservedState | null
  lastCheckedAt: string | null
  lastOkAt: string | null
  /** Response time of the last check that got an answer. */
  latencyMs: number | null
  latencyNote: 'slow' | null
  /** Why it is failing, or why it is not monitored. From the fixed vocabulary; never raw error text. */
  reason: HealthReason | null
  /** When the open outage's first failure was seen. */
  incidentStartedAt: string | null
  /** The named place the check runs from. "Reached from here" does not prove another device can. */
  observer: string
  /** Owner only. What the owner has to do before this check can run: approve its destination, or
   *  confirm its certificate. */
  needs?: 'approval' | 'certificate' | null
  /** Owner only. The status code of the last answer. */
  statusCode?: number | null
}

/** `GET /api/status?profile=<layout id>`: the applications of one layout that the signed-in
 *  person may see, and counts computed from exactly those. */
export interface HealthStatusReport {
  at: string
  observer: string
  summary: HealthSummary
  apps: Record<string, AppHealth>
}

/** `GET /api/health/changes`: "since your last visit" for the signed-in person, over every layout
 *  they may see (or one, with `?profile=`). Reading it never moves their cursor;
 *  `POST /api/health/ack { cursor: ackCursor }` does. */
export interface HealthChanges extends SinceLastVisit {
  summary: HealthSummary
  /** Names for what the answer mentions, keyed by `checkKey(layoutId, appId)`. Only applications
   *  the person may see appear; one that was removed has no entry. */
  names: Record<string, { app: string; layout: string }>
}

/** `GET /api/apps/:id/history?profile=<layout id>&hours=24`. */
export interface AppHistory {
  history: HistoryWindow
  /** Outages of this application, newest first. */
  incidents: Incident[]
  /** State changes of this application, newest first. */
  events: HealthEvent[]
  state: AppHealth | null
}
