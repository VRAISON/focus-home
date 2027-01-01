// Live information: health of the applications, what changed since the last visit, history,
// integration metrics and the weather.
//
// Everything a viewer can reach here is reduced to what they may see BEFORE anything is counted
// or joined: the scope is built from `ctx.visibleAppIds`, and the summary functions in
// server/health/summary.ts apply it first. An overdue result reads as `stale` on every read, so a
// scheduler that has stopped cannot leave "up" on the page.
import type { FastifyRequest } from 'fastify'
import {
  type AppHealth,
  type AppHistory,
  type CheckState,
  checkKey,
  type HealthChanges,
  type HealthStatusReport,
  type HealthSummary,
  type IncidentView,
  type MonitorStatus,
  type SinceLastVisit,
} from '../../shared/health.ts'
import type { Weather } from '../../shared/types.ts'
import type { RoutePlugin } from '../context.ts'
import {
  acknowledge,
  EVERYTHING,
  type HealthScope,
  history,
  listChanges,
  scopeOf,
  sinceLastVisit,
  summarize,
  visibleStates,
} from '../health/summary.ts'
import type { CheckPlan } from '../monitoring/index.ts'

/** The weather service asked when a layout has weather switched on. Nothing else is ever sent to it
 *  than a position rounded to about a kilometre and the unit. */
export const WEATHER_PROVIDER = 'api.open-meteo.com'

const COUNTS = ['total', 'monitored', 'up', 'warning', 'down', 'stale', 'checking', 'unmonitored', 'affected'] as const

/** One check as the API shows it. `plan` and `owner` add the two owner-only fields. */
export function appHealth(s: CheckState, plan: CheckPlan | undefined, owner: boolean): AppHealth {
  return {
    state: s.state,
    since: s.since,
    lastKnownState: s.lastKnownState,
    lastCheckedAt: s.lastCheckedAt,
    lastOkAt: s.lastOkAt,
    latencyMs: s.lastLatencyMs,
    latencyNote: s.latencyNote,
    reason: s.reason ?? (s.state === 'stale' || s.state === 'checking' ? s.skipReason : null),
    incidentStartedAt: s.incidentStartedAt,
    observer: s.observer,
    ...(owner ? { needs: s.state === 'unmonitored' ? (plan?.needs ?? null) : null, statusCode: s.lastStatusCode } : {}),
  }
}

/** Counts over several scopes added together, with the one overall word worked out again.
 *  Application ids are only unique inside a layout, so each layout is counted with its own list. */
export function addSummaries(parts: HealthSummary[], monitor: MonitorStatus, nowMs: number): HealthSummary {
  const total = summarize({ states: [], scope: EVERYTHING, monitor, nowMs })
  for (const c of parts) {
    for (const k of COUNTS) total[k] += c[k]
    if (c.lastCheckedAt && (!total.lastCheckedAt || c.lastCheckedAt > total.lastCheckedAt))
      total.lastCheckedAt = c.lastCheckedAt
  }
  total.overall =
    total.monitored === 0
      ? 'unknown'
      : !monitor.schedulerHealthy
        ? 'monitoring_problem'
        : total.down + total.warning + total.stale > 0
          ? 'attention'
          : total.up === 0
            ? 'unknown'
            : 'ok'
  return total
}

export const statusRoutes: RoutePlugin = async (app, { ctx }) => {
  const { store, runner, health } = ctx
  const query = (req: FastifyRequest) => (req.query ?? {}) as Record<string, string | undefined>

  /** The layout asked for, or the person's own default. An id they may not see is used as given:
   *  nothing in it is visible to them, so it answers exactly like an id that does not exist. */
  const layoutOf = (req: FastifyRequest) => query(req).profile || ctx.resolveLayout(req)?.id || ''
  const layoutScope = (req: FastifyRequest, layoutId: string): HealthScope =>
    scopeOf([layoutId], ctx.visibleAppIds(req, layoutId))

  // Any signed-in person, limited to what they may see.
  app.get('/api/status', { config: { access: 'session' } }, async (req): Promise<HealthStatusReport> => {
    const layoutId = layoutOf(req)
    const owner = ctx.isOwner(req)
    const nowMs = health.now()
    const scope = layoutScope(req, layoutId)
    const all = health.states()
    const monitor = health.status()
    const apps: HealthStatusReport['apps'] = {}
    for (const s of visibleStates(all, scope, nowMs)) {
      apps[s.appId] = appHealth(s, health.planFor(s.layoutId, s.appId), owner)
    }
    return {
      at: new Date(nowMs).toISOString(),
      observer: health.observer,
      // Example applications are shown but never counted.
      summary: summarize({ states: health.countedStates(), scope, monitor, nowMs }),
      apps,
    }
  })

  // ---------- Since your last visit ----------

  const namesFor = (keys: Iterable<string>, layoutIds: string[], req: FastifyRequest) => {
    const wanted = new Set(keys)
    const names: HealthChanges['names'] = {}
    for (const id of layoutIds) {
      const visible = ctx.visibleAppIds(req, id)
      if (visible.size === 0) continue
      const profile = store.getProfile(id)
      for (const a of profile?.apps ?? []) {
        const key = checkKey(id, a.id)
        if (visible.has(a.id) && wanted.has(key)) names[key] = { app: a.name, layout: profile!.name }
      }
    }
    return names
  }

  /** Several scoped answers as one. Only events up to the last one every part has fully reported
   *  are kept, so acknowledging `ackCursor` can never skip an event that was not shown. */
  const merge = (parts: SinceLastVisit[], cursor: number, limit: number, nowMs: number): SinceLastVisit => {
    let complete = Number.POSITIVE_INFINITY
    for (const p of parts) if (p.truncated) complete = Math.min(complete, p.ackCursor)
    let events = parts
      .flatMap((p) => p.events)
      .filter((e) => e.id <= complete)
      .sort((a, b) => a.id - b.id)
    let truncated = parts.some((p) => p.truncated)
    if (events.length > limit) {
      events = events.slice(0, limit)
      truncated = true
    }
    const shown = new Set(events.filter((e) => e.type === 'recovered').map((e) => e.incidentId))
    const unique = (list: IncidentView[]) => [...new Map(list.map((i) => [i.id, i])).values()]
    let lastCheckedAt: string | null = null
    for (const p of parts)
      if (p.lastCheckedAt && (!lastCheckedAt || p.lastCheckedAt > lastCheckedAt)) lastCheckedAt = p.lastCheckedAt
    return {
      cursor,
      ackCursor: events.length ? events[events.length - 1].id : cursor,
      unread: events.length,
      truncated,
      currentIncidents: unique(parts.flatMap((p) => p.currentIncidents)),
      warnings: parts.flatMap((p) => p.warnings),
      recoveries: unique(parts.flatMap((p) => p.recoveries)).filter((i) => shown.has(i.id)),
      latencyChanges: parts.flatMap((p) => p.latencyChanges),
      events,
      lastCheckedAt,
      observer: health.observer,
      at: new Date(nowMs).toISOString(),
    }
  }

  // Reading this changes nothing: a second tab sees the same unread items until one of them
  // acknowledges. The reader is the account, so the cursor follows the person across devices.
  // Query: profile (one layout; left out: every layout the person may see), limit (1 to 500).
  app.get('/api/health/changes', { config: { access: 'session' } }, async (req): Promise<HealthChanges> => {
    const p = ctx.principal(req)!
    const limit = Math.min(500, Math.max(1, Number(query(req).limit) || 200))
    const nowMs = health.now()
    const states = health.states()
    // Example applications are never counted.
    const counted = health.countedStates()
    const monitor = health.status()
    const repo = health.repository
    const cursor = repo.getCursor(p.accountId)
    const wanted = query(req).profile
    const layouts = wanted ? [wanted] : ctx.visibleLayouts(req).map((l) => l.id)

    let visit: SinceLastVisit
    let summary: HealthSummary
    if (ctx.isOwner(req) && !wanted) {
      // The owner, over everything: one read, which also covers layouts that were since removed.
      visit = sinceLastVisit({ repo, states, scope: EVERYTHING, monitor, nowMs, cursor, limit })
      summary = summarize({ states: counted, scope: EVERYTHING, monitor, nowMs })
    } else {
      const scopes = layouts.map((id) => layoutScope(req, id))
      visit = merge(
        scopes.map((scope) => sinceLastVisit({ repo, states, scope, monitor, nowMs, cursor, limit })),
        cursor,
        limit,
        nowMs,
      )
      summary = addSummaries(
        scopes.map((scope) => summarize({ states: counted, scope, monitor, nowMs })),
        monitor,
        nowMs,
      )
    }
    const mentioned = [
      ...visit.events,
      ...visit.currentIncidents,
      ...visit.recoveries,
      ...visit.warnings,
      ...visit.latencyChanges,
    ].map((x) => checkKey(x.layoutId, x.appId))
    // The status code of an answer is for the owner; a viewer gets the plain reason only.
    if (!ctx.isOwner(req)) visit = { ...visit, warnings: visit.warnings.map((w) => ({ ...w, lastStatusCode: null })) }
    return { ...visit, summary, names: namesFor(mentioned, layouts, req) }
  })

  // Body: { cursor }. Marks everything up to that event as read for this person. It never moves
  // backwards, and never past the newest event the person could have been shown.
  app.post('/api/health/ack', { config: { access: 'session', viewerWrites: true } }, async (req, reply) => {
    const p = ctx.principal(req)!
    const upTo = Number((req.body as { cursor?: unknown } | null)?.cursor)
    if (!Number.isFinite(upTo) || upTo < 0)
      return reply.code(400).send({ error: 'Give the cursor to mark as read.', code: 'bad_cursor' })
    const repo = health.repository
    let newest = repo.latestEventId()
    if (!ctx.isOwner(req)) {
      // A viewer's cursor stops at the newest event they may see, so the number they get back
      // says nothing about activity in layouts that are not theirs.
      newest = repo.getCursor(p.accountId)
      for (const id of ctx.visibleLayouts(req).map((l) => l.id)) {
        const visible = ctx.visibleAppIds(req, id)
        const last = repo.listEvents({ layoutIds: [id], order: 'desc', limit: 500 }).find((e) => visible.has(e.appId))
        if (last && last.id > newest) newest = last.id
      }
    }
    return { cursor: acknowledge(repo, p.accountId, Math.min(upTo, newest)) }
  })

  // One application's stored results, outages and state changes.
  // Query: profile (layout id), hours (1 to 168, default 24), limit (samples, default 500).
  // An application the person may not see answers exactly like one that does not exist.
  app.get('/api/apps/:id/history', { config: { access: 'session' } }, async (req, reply) => {
    const appId = String((req.params as { id: string }).id)
    const layoutId = layoutOf(req)
    const scope = layoutScope(req, layoutId)
    const missing = () => reply.code(404).send({ error: 'No such application.', code: 'no_such_app' })
    if (!scope.appIds?.has(appId)) return missing()
    const nowMs = health.now()
    const hours = Math.min(168, Math.max(1, Number(query(req).hours) || 24))
    const window = history({
      repo: health.repository,
      scope,
      layoutId,
      appId,
      fromMs: nowMs - hours * 3_600_000,
      // A result stored this very millisecond belongs to the window.
      toMs: nowMs + 1,
      intervalSec: health.configFor(layoutId, appId).intervalSec,
      maxSamples: Math.min(2000, Math.max(1, Number(query(req).limit) || 500)),
    })
    if (!window) return missing()
    const state = visibleStates(health.states(), scope, nowMs).find((s) => s.appId === appId)
    const answer: AppHistory = {
      history: window,
      incidents: health.repository
        .listIncidents({ layoutIds: [layoutId] })
        .filter((i) => i.appId === appId)
        .slice(0, 50),
      events: listChanges({ repo: health.repository, scope: scopeOf([layoutId], [appId]), appId, limit: 1000 })
        .events.reverse()
        .slice(0, 100),
      state: state ? appHealth(state, health.planFor(layoutId, appId), ctx.isOwner(req)) : null,
    }
    return answer
  })

  // System metrics: the owner, and viewers the owner allowed ("show system metrics"). Others get an empty list.
  app.get('/api/metrics', { config: { access: 'session' } }, async (req) => {
    const at = new Date().toISOString()
    if (!ctx.canSeeMetrics(req)) return { at, integrations: [] }
    const reports = runner.reports()
    if (ctx.isOwner(req)) return { at, integrations: reports }
    return { at, integrations: reports.map((r) => ({ ...r, error: r.error ? 'Not available' : undefined })) }
  })

  // Weather is the one request to somebody else's service, and it is off until the owner switches
  // it on for a layout and enters a position. Then, and only then, that position (rounded to
  // about a kilometre) and the unit are sent to the weather service. Nothing else is.
  const weatherCache = new Map<string, { at: number; data: Weather }>()
  app.get('/api/weather', { config: { access: 'session' } }, async (req, reply) => {
    const wanted = query(req).profile
    const p = wanted ? (ctx.canSeeLayout(req, wanted) ? store.getProfile(wanted) : undefined) : ctx.resolveLayout(req)
    const w = p?.settings.weather
    if (!w?.enabled || typeof w.latitude !== 'number' || typeof w.longitude !== 'number') return reply.code(204).send()
    if (!(Math.abs(w.latitude) <= 90) || !(Math.abs(w.longitude) <= 180)) return reply.code(204).send()
    const latitude = Math.round(w.latitude * 100) / 100
    const longitude = Math.round(w.longitude * 100) / 100
    const unit = w.unit === 'F' ? 'F' : 'C'
    const key = `${latitude},${longitude},${unit}`
    const hit = weatherCache.get(key)
    if (hit && Date.now() - hit.at < 15 * 60_000) return { ...hit.data, label: w.label }
    try {
      const res = await health.client.fetch(
        `https://${WEATHER_PROVIDER}/v1/forecast?latitude=${latitude}&longitude=${longitude}&current=temperature_2m,weather_code,is_day&temperature_unit=${unit === 'F' ? 'fahrenheit' : 'celsius'}`,
        { purpose: 'weather', timeoutMs: 6000, headers: { accept: 'application/json' } },
      )
      if (!res.ok) throw new Error('The weather service answered with an error.')
      const d = res.json<any>()
      const code = Number(d?.current?.weather_code ?? 0)
      const temperature = Number(d?.current?.temperature_2m)
      if (!Number.isFinite(temperature)) throw new Error('The weather service sent an answer that could not be read.')
      const data: Weather = {
        label: w.label,
        temperature: Math.round(temperature),
        unit,
        code,
        summary: weatherText(code),
        isDay: d.current.is_day === 1,
        at: new Date().toISOString(),
        provider: WEATHER_PROVIDER,
      }
      if (weatherCache.size > 50) weatherCache.clear()
      weatherCache.set(key, { at: Date.now(), data })
      return data
    } catch {
      return hit ? { ...hit.data, label: w.label } : reply.code(204).send()
    }
  })
}

function weatherText(code: number): string {
  if (code === 0) return 'Clear'
  if (code <= 2) return 'Partly cloudy'
  if (code === 3) return 'Overcast'
  if (code <= 48) return 'Fog'
  if (code <= 57) return 'Drizzle'
  if (code <= 67) return 'Rain'
  if (code <= 77) return 'Snow'
  if (code <= 82) return 'Showers'
  if (code <= 86) return 'Snow showers'
  return 'Thunderstorm'
}
