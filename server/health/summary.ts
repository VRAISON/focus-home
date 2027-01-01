// Reading the health model: counts, "since your last visit", changes and history.
//
// Every function here takes a scope and applies it FIRST, before anything is counted, joined or
// limited. A viewer or an assistant credential that may see two layouts gets numbers, events,
// incidents and cursors computed from those two layouts only; nothing about the rest can be
// worked out from the answer.
//
// Nothing here writes, except `acknowledge`. Reading never moves a reader's cursor.
import {
  type CheckState,
  checkKey,
  type HealthEvent,
  type HealthSummary,
  type HistoryWindow,
  type Incident,
  type IncidentView,
  type LatencyChange,
  type MonitorStatus,
  type ObservationSample,
  type OverallHealth,
  type SinceLastVisit,
} from '../../shared/health.ts'
import { withStaleness } from './engine.ts'
import type { HealthRepository } from './repository.ts'

/** What a reader may see. `layoutIds: null` means every layout (the owner). `appIds`, when set,
 *  narrows further to those applications inside the allowed layouts. */
export interface HealthScope {
  layoutIds: ReadonlySet<string> | null
  appIds?: ReadonlySet<string> | null
}

export const EVERYTHING: HealthScope = { layoutIds: null, appIds: null }

export function scopeOf(layoutIds: Iterable<string> | null, appIds: Iterable<string> | null = null): HealthScope {
  return { layoutIds: layoutIds === null ? null : new Set(layoutIds), appIds: appIds === null ? null : new Set(appIds) }
}

export function inScope(scope: HealthScope, item: { layoutId: string; appId: string }): boolean {
  if (scope.layoutIds !== null && !scope.layoutIds.has(item.layoutId)) return false
  return scope.appIds === null || scope.appIds === undefined || scope.appIds.has(item.appId)
}

const layoutList = (scope: HealthScope) => (scope.layoutIds === null ? null : [...scope.layoutIds])
const iso = (ms: number) => new Date(ms).toISOString()

type MonitorView = Pick<MonitorStatus, 'schedulerHealthy' | 'lastTickAt' | 'observer'>

/** The states a reader may see, as they should be shown now: overdue ones read as `stale`. */
export function visibleStates(states: readonly CheckState[], scope: HealthScope, nowMs: number): CheckState[] {
  return states.filter((s) => inScope(scope, s)).map((s) => withStaleness(s, nowMs))
}

function newest(states: readonly CheckState[]): string | null {
  let latest: string | null = null
  for (const s of states)
    if (s.lastCheckedAt !== null && (latest === null || s.lastCheckedAt > latest)) latest = s.lastCheckedAt
  return latest
}

/** Counts, and one overall word.
 *  - `monitoring_problem`: something is monitored and the scheduler is not healthy. This wins
 *    over everything, because no other answer can be trusted as current.
 *  - `attention`: anything in warning, down or stale.
 *  - `unknown`: nothing is monitored, or no check has produced a result yet.
 *  - `ok`: at least one check is up and nothing needs attention. */
export function summarize(input: {
  states: readonly CheckState[]
  scope: HealthScope
  monitor: MonitorView
  nowMs: number
}): HealthSummary {
  const states = visibleStates(input.states, input.scope, input.nowMs)
  const counts = { up: 0, warning: 0, down: 0, stale: 0, checking: 0, unmonitored: 0 }
  for (const s of states) counts[s.state]++
  const monitored = states.length - counts.unmonitored
  let overall: OverallHealth
  if (monitored === 0) overall = 'unknown'
  else if (!input.monitor.schedulerHealthy) overall = 'monitoring_problem'
  else if (counts.down + counts.warning + counts.stale > 0) overall = 'attention'
  else if (counts.up === 0) overall = 'unknown'
  else overall = 'ok'
  return {
    overall,
    total: states.length,
    monitored,
    ...counts,
    affected: counts.warning + counts.down,
    schedulerHealthy: input.monitor.schedulerHealthy,
    lastTickAt: input.monitor.lastTickAt,
    observer: input.monitor.observer,
    lastCheckedAt: newest(states),
    at: iso(input.nowMs),
  }
}

export interface LatencyRule {
  /** The newest this many successful results are "recent". */
  recentCount: number
  /** Up to this many successful results before those are "previous". */
  previousCount: number
  minRecent: number
  minPrevious: number
  /** The recent median must be at least this many times the previous one (or that many times smaller). */
  ratio: number
  /** ...and differ from it by at least this much. */
  minDeltaMs: number
}

export const DEFAULT_LATENCY_RULE: LatencyRule = {
  recentCount: 10,
  previousCount: 30,
  minRecent: 5,
  minPrevious: 10,
  ratio: 2,
  minDeltaMs: 100,
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

/** Decides whether response time has changed enough to mention.
 *
 *  The rule: look only at successful results that have a response time. The newest 10 are the
 *  recent window; the 30 before them are the previous window. With at least 5 recent and 10
 *  previous results, compare the two medians. It is a change worth showing when the recent
 *  median is at least twice the previous one (slower) or at most half of it (faster), AND the
 *  two differ by at least 100 ms. Medians ignore a single slow answer; the 100 ms floor ignores
 *  3 ms becoming 7 ms. Failed checks and missing results take no part. */
export function latencyChange(
  samples: readonly ObservationSample[],
  rule: LatencyRule = DEFAULT_LATENCY_RULE,
): Omit<LatencyChange, 'layoutId' | 'appId'> | null {
  const timed = samples.filter((s) => s.ok && s.latencyMs !== null).map((s) => s.latencyMs as number)
  const recent = timed.slice(-rule.recentCount)
  const previous = timed.slice(0, timed.length - recent.length).slice(-rule.previousCount)
  if (recent.length < rule.minRecent || previous.length < rule.minPrevious) return null
  const recentMedianMs = median(recent)
  const previousMedianMs = median(previous)
  if (Math.abs(recentMedianMs - previousMedianMs) < rule.minDeltaMs) return null
  const slower = recentMedianMs >= previousMedianMs * rule.ratio
  const faster = recentMedianMs * rule.ratio <= previousMedianMs
  if (!slower && !faster) return null
  return {
    direction: slower ? 'slower' : 'faster',
    previousMedianMs: Math.round(previousMedianMs),
    recentMedianMs: Math.round(recentMedianMs),
    recentSamples: recent.length,
    previousSamples: previous.length,
  }
}

const PAGE = 500
const MAX_PAGES = 20

/** Events after a cursor (and optionally after a time), oldest first, scoped, at most `limit`.
 *  `truncated` says more exist. This is the read behind the assistant's "what changed" too:
 *  it takes a cursor as a plain number and never touches any reader's stored cursor. */
export function listChanges(input: {
  repo: HealthRepository
  scope: HealthScope
  afterId?: number
  since?: string
  appId?: string
  limit?: number
}): { events: HealthEvent[]; truncated: boolean } {
  const limit = Math.min(1000, Math.max(1, Math.floor(input.limit ?? 200)))
  const layoutIds = layoutList(input.scope)
  const events: HealthEvent[] = []
  if (layoutIds !== null && layoutIds.length === 0) return { events, truncated: false }
  let afterId = Math.max(0, Math.floor(input.afterId ?? 0))
  for (let page = 0; page < MAX_PAGES; page++) {
    const batch = input.repo.listEvents({
      afterId,
      since: input.since,
      layoutIds,
      appId: input.appId,
      order: 'asc',
      limit: PAGE,
    })
    for (const e of batch) {
      if (!inScope(input.scope, e)) continue
      if (events.length === limit) return { events, truncated: true }
      events.push(e)
    }
    if (batch.length < PAGE) return { events, truncated: false }
    afterId = batch[batch.length - 1].id
  }
  return { events, truncated: true }
}

function incidentView(incident: Incident, state: CheckState | undefined, nowMs: number): IncidentView {
  return {
    ...incident,
    durationMs: incident.closedAt === null ? Math.max(0, nowMs - Date.parse(incident.startedAt)) : incident.downtimeMs,
    state: state?.state ?? null,
    lastCheckedAt: state?.lastCheckedAt ?? null,
  }
}

/** The reader's stored cursor. Reading it changes nothing. */
export function readCursor(repo: HealthRepository, readerId: string): number {
  return repo.getCursor(readerId)
}

/** What is going on now and what changed since the reader's cursor.
 *  Pass `readerId` to use their stored cursor, or `cursor` to use a given one.
 *  This function never writes. Opening the drawer in a second tab shows the same unread items,
 *  until one of the tabs calls `acknowledge`. */
export function sinceLastVisit(input: {
  repo: HealthRepository
  states: readonly CheckState[]
  scope: HealthScope
  monitor: MonitorView
  nowMs: number
  readerId?: string
  cursor?: number
  limit?: number
  latencyRule?: LatencyRule
}): SinceLastVisit {
  const { repo, scope, nowMs } = input
  const cursor = Math.max(0, Math.floor(input.cursor ?? (input.readerId ? repo.getCursor(input.readerId) : 0)))
  const states = visibleStates(input.states, scope, nowMs)
  const byKey = new Map(states.map((s) => [checkKey(s.layoutId, s.appId), s]))
  const stateOf = (i: { layoutId: string; appId: string }) => byKey.get(checkKey(i.layoutId, i.appId))
  const layoutIds = layoutList(scope)
  const nothingVisible = layoutIds !== null && layoutIds.length === 0

  const { events, truncated } = listChanges({ repo, scope, afterId: cursor, limit: input.limit })

  const currentIncidents = nothingVisible
    ? []
    : repo
        .listIncidents({ open: true, layoutIds })
        .filter((i) => inScope(scope, i))
        .map((i) => incidentView(i, stateOf(i), nowMs))

  const recoveries: IncidentView[] = []
  const seen = new Set<string>()
  for (const e of events) {
    if (e.type !== 'recovered' || e.incidentId === null || seen.has(e.incidentId)) continue
    seen.add(e.incidentId)
    const incident = repo.getIncident(e.incidentId)
    if (incident && inScope(scope, incident)) recoveries.push(incidentView(incident, stateOf(incident), nowMs))
  }

  const latencyChanges: LatencyChange[] = []
  const rule = input.latencyRule ?? DEFAULT_LATENCY_RULE
  for (const s of states) {
    if (s.state !== 'up') continue
    const samples = repo.listSamples(s.layoutId, s.appId, { limit: (rule.recentCount + rule.previousCount) * 2 })
    const change = latencyChange(samples, rule)
    if (change) latencyChanges.push({ layoutId: s.layoutId, appId: s.appId, ...change })
  }

  return {
    cursor,
    ackCursor: events.length > 0 ? events[events.length - 1].id : cursor,
    unread: events.length,
    truncated,
    currentIncidents,
    warnings: states.filter((s) => s.state === 'warning'),
    recoveries,
    latencyChanges,
    events,
    lastCheckedAt: newest(states),
    observer: input.monitor.observer,
    at: iso(nowMs),
  }
}

/** Marks everything up to `upTo` as read for one reader. This is the ONLY way a cursor moves.
 *  It never moves backwards and never past the newest event. Returns the cursor afterwards. */
export function acknowledge(repo: HealthRepository, readerId: string, upTo: number): number {
  const current = repo.getCursor(readerId)
  if (!Number.isFinite(upTo)) return current
  const next = Math.min(Math.floor(upTo), repo.latestEventId())
  if (next <= current) return current
  repo.setCursor(readerId, next)
  return next
}

/** The stored results of one check between two times, with gaps and coverage stated.
 *  Returns null when the reader may not see the application: answer that exactly as you would
 *  for an application that does not exist.
 *  A gap is a stretch longer than `gapMs` (default five intervals, which is longer than the
 *  longest backoff) with no result. Time inside gaps is not counted as up or as down. */
export function history(input: {
  repo: HealthRepository
  scope: HealthScope
  layoutId: string
  appId: string
  fromMs: number
  toMs: number
  intervalSec: number
  gapMs?: number
  maxSamples?: number
}): HistoryWindow | null {
  if (!inScope(input.scope, input)) return null
  const maxSamples = Math.min(5000, Math.max(1, Math.floor(input.maxSamples ?? 500)))
  const toMs = Math.max(input.fromMs, input.toMs)
  let fromMs = input.fromMs
  const samples = input.repo.listSamples(input.layoutId, input.appId, {
    from: iso(fromMs),
    to: iso(toMs),
    limit: maxSamples + 1,
  })
  const truncated = samples.length > maxSamples
  if (truncated) {
    samples.shift()
    fromMs = Date.parse(samples[0].at)
  }
  const gapMs = Math.max(1, input.gapMs ?? input.intervalSec * 1000 * 5)
  const gaps: { from: string; to: string }[] = []
  let gapTotal = 0
  let last = fromMs
  for (const at of [...samples.map((s) => Date.parse(s.at)), toMs]) {
    if (at - last > gapMs) {
      gaps.push({ from: iso(last), to: iso(at) })
      gapTotal += at - last
    }
    last = at
  }
  const ok = samples.filter((s) => s.ok).length
  const span = toMs - fromMs
  return {
    layoutId: input.layoutId,
    appId: input.appId,
    from: iso(fromMs),
    to: iso(toMs),
    samples,
    observed: samples.length,
    ok,
    failed: samples.length - ok,
    okRatio: samples.length === 0 ? null : ok / samples.length,
    coverage: samples.length === 0 || span <= 0 ? 0 : Math.max(0, 1 - gapTotal / span),
    gaps,
    truncated,
  }
}
