// What the server reports about health checks, integrations and the weather, and when it is asked.
//
// The interface reads the health model in shared/health.ts: every application has a `state`
// (unmonitored, checking, up, warning, down, stale) and the counts come from the server, already
// limited to what the signed-in person may see. Nothing here invents a state: until the server has
// answered, an application's state is "not known yet", never "up" and never "not monitored".
import type { AppHealth, HealthState, HealthSummary } from '../../shared/health.ts'
import type { AppEntry } from '../../shared/types.ts'
import { ApiError, api, healthApi } from '../api.ts'
import { demoWave } from '../lib.ts'
import type { MonitoringSlice, Slice, Store } from './types.ts'

/** One application's health as the interface shows it. */
export interface AppHealthView extends AppHealth {
  /** A pretend state in a layout marked as an example. Always labelled as such. */
  example?: boolean
  /** The server has not said anything about this application yet (still loading, or unreachable). */
  unknown?: boolean
}

/** Marks a status map that really came from the server, as opposed to the empty one before it answers. */
const LOADED = Symbol('loaded')
const isLoaded = (live: Record<string, AppHealth>) => (live as { [LOADED]?: true })[LOADED] === true

const base = (state: HealthState): AppHealth => ({
  state,
  since: '',
  lastKnownState: null,
  lastCheckedAt: null,
  lastOkAt: null,
  latencyMs: null,
  latencyNote: null,
  reason: null,
  incidentStartedAt: null,
  observer: '',
})
const UNMONITORED: AppHealthView = Object.freeze(base('unmonitored'))
const NOT_KNOWN: AppHealthView = Object.freeze({ ...base('checking'), unknown: true })

const SAME: (keyof AppHealth)[] = [
  'state',
  'since',
  'lastKnownState',
  'lastCheckedAt',
  'lastOkAt',
  'latencyMs',
  'latencyNote',
  'reason',
  'incidentStartedAt',
  'observer',
  'needs',
  'statusCode',
]

/** Keeps only the fields of the health model, and the object from last time when nothing changed, so a
 *  refresh redraws only the cards whose state moved. */
function keep(next: Record<string, AppHealth>, old: Record<string, AppHealth>): Record<string, AppHealth> {
  const out: Record<string, AppHealth> = {}
  Object.defineProperty(out, LOADED, { value: true })
  for (const [id, raw] of Object.entries(next)) {
    const h = {} as Record<string, unknown>
    for (const k of SAME) if (raw[k] !== undefined) h[k] = raw[k]
    const before = old[id] as unknown as Record<string, unknown> | undefined
    out[id] =
      before && SAME.every((k) => before[k] === h[k]) ? (before as unknown as AppHealth) : (h as unknown as AppHealth)
  }
  return out
}

const signature = (s: HealthSummary | null) =>
  s ? `${s.overall}/${s.up}/${s.warning}/${s.down}/${s.stale}/${s.unmonitored}` : ''

export const monitoringSlice: Slice<MonitoringSlice> = (set, get) => ({
  status: {},
  summary: null,
  observer: '',
  changes: null,
  metrics: [],
  weather: null,

  async poll() {
    await Promise.all([get().refreshStatus(), get().refreshMetrics(), get().refreshWeather()])
  },

  async refreshStatus() {
    const p = get().profile
    if (!p) return
    // Monitoring never blocks the page: a failure here leaves the launcher alone.
    try {
      const r = await api.status(p.id)
      // The layout was switched while the answer was on its way: it belongs to the other one.
      if (get().profile?.id !== p.id) return
      const wasOffline = get().offline
      const before = signature(get().summary)
      const first = !get().changes
      set((s) => ({ status: keep(r.apps, s.status), summary: r.summary, observer: r.observer, offline: false }))
      // Back in touch after showing the saved copy: ask again who is signed in and read the real layout.
      if (wasOffline) void get().boot({ quiet: true })
      // Something changed state: what is unread has changed too.
      if (first || before !== signature(r.summary)) void get().refreshChanges()
    } catch (err) {
      // Only a server that gave no answer counts as unreachable; a refusal (signed out) is handled where it is reported.
      // States shown from before are no longer current, so they are dropped, not left looking live.
      if (!(err instanceof ApiError) || err.unreachable) set({ offline: true, status: {}, summary: null })
    }
  },

  async refreshMetrics() {
    const st = get()
    if (!st.profile) return
    // System figures are not asked for on behalf of a household member who may not see them.
    if (!(st.session.admin || st.account?.showMetrics !== false)) {
      if (st.metrics.length) set({ metrics: [] })
      return
    }
    try {
      set({ metrics: (await api.metrics()).integrations })
    } catch {
      // The last figures stay; the next try is soon.
    }
  },

  async refreshWeather() {
    const p = get().profile
    if (!p) return
    if (!p.settings.weather.enabled) {
      if (get().weather) set({ weather: null })
      return
    }
    try {
      set({ weather: (await api.weather(p.id)) ?? null })
    } catch {
      // No weather is better than an old one shown as current.
    }
  },

  async refreshChanges() {
    if (!get().profile || get().offline) return
    try {
      set({ changes: await healthApi.changes() })
    } catch {
      // The drawer says when it could not be read; the launcher is not affected.
    }
  },

  async markChangesSeen() {
    const c = get().changes
    if (!c) return
    await healthApi.ack(c.ackCursor)
    set({ changes: await healthApi.changes() })
  },
})

// ---------- When the server is asked ----------

const SECOND = 1000
/** How often each part is refreshed while the dashboard is on screen and the tab is visible. */
export const REFRESH = {
  /** While a first result is awaited, so "Checking" turns into a state promptly. */
  statusChecking: 10 * SECOND,
  status: 30 * SECOND,
  /** Nothing is monitored (or this is an example layout): there is nothing to change, so ask rarely. */
  statusIdle: 300 * SECOND,
  metrics: 30 * SECOND,
  /** No integration is reporting: ask rarely, in case one is connected from another device. */
  metricsIdle: 300 * SECOND,
  weather: 900 * SECOND,
  changes: 300 * SECOND,
  /** Coming back to the tab refreshes at once, but not more often than this. */
  onReturn: 5 * SECOND,
} as const

interface StoreApi {
  getState(): Store
  setState(partial: Partial<Store>): void
  subscribe(listener: (state: Store, previous: Store) => void): () => void
}

/**
 * Keeps health, figures and weather fresh while someone is signed in, the dashboard is showing and
 * the tab is visible. Hidden tabs and the screens before the dashboard ask for nothing. Returns the
 * function that stops it.
 */
export function startMonitoring(store: StoreApi): () => void {
  // Time between requests is measured with the page's own running clock, not the date: the date can be
  // changed (or pinned by a test) without any time having passed.
  const clock = () => performance.now()
  const never = Number.NEGATIVE_INFINITY
  const last = { status: never, metrics: never, weather: never, changes: never }
  // On a quiet layout the three slow requests (state, figures, what changed) each come every five
  // minutes. They are spread out rather than sent together, so that a page left open notices within
  // about a third of that time that its sign-in has ended, for the same number of requests.
  const early = { metrics: 0, changes: 0 }
  const showing = () => !document.hidden && store.getState().gate === 'app' && !!store.getState().profile

  /** `returning`: the tab or window came back. `atOnce`: the tab became visible again, so the state of
   *  the applications (and whether this person is still signed in) is asked without waiting. */
  const tick = (returning = false, atOnce = false) => {
    if (!showing()) return
    const s = store.getState()
    const now = clock()
    const due = (at: number, every: number) => now - at >= (returning ? Math.min(every, REFRESH.onReturn) : every)
    const sum = s.summary
    const statusEvery = !sum
      ? REFRESH.status
      : sum.monitored === 0
        ? REFRESH.statusIdle
        : sum.checking > 0
          ? REFRESH.statusChecking
          : REFRESH.status
    if (atOnce || due(last.status, statusEvery)) {
      last.status = now
      void s.refreshStatus()
    }
    const reporting = s.metrics.some((r) => r.state !== 'disabled')
    if (due(last.metrics, reporting ? REFRESH.metrics : REFRESH.metricsIdle - early.metrics)) {
      last.metrics = now
      early.metrics = 0
      void s.refreshMetrics()
    }
    if (s.profile?.settings.weather.enabled && due(last.weather, REFRESH.weather)) {
      last.weather = now
      void s.refreshWeather()
    }
    if (due(last.changes, REFRESH.changes - early.changes)) {
      last.changes = now
      early.changes = 0
      void s.refreshChanges()
    }
  }

  const timer = setInterval(() => tick(), 5 * SECOND)
  const back = () => tick(true)
  const visible = () => tick(true, true)
  document.addEventListener('visibilitychange', visible)
  window.addEventListener('focus', back)
  window.addEventListener('online', back)

  // A layout coming on screen (sign-in, a switch) is read at once by `load`; leaving the dashboard forgets what was read.
  const unsubscribe = store.subscribe((s, prev) => {
    const on = s.gate === 'app' && !!s.profile
    const was = prev.gate === 'app' && !!prev.profile
    if (on && (!was || s.profile?.id !== prev.profile?.id)) {
      const now = clock()
      last.status = last.metrics = last.weather = last.changes = now
      early.changes = (REFRESH.changes * 2) / 3
      early.metrics = REFRESH.metricsIdle / 3
      if (s.summary || s.changes) store.setState({ summary: null, changes: null })
    } else if (!on && was && (s.summary || s.changes)) store.setState({ summary: null, changes: null })
  })

  return () => {
    clearInterval(timer)
    document.removeEventListener('visibilitychange', visible)
    window.removeEventListener('focus', back)
    window.removeEventListener('online', back)
    unsubscribe()
  }
}

// ---------- Reading a state ----------

/** The pretend state of an entry in an example layout: steady, so the example does not flicker. */
function exampleHealth(app: AppEntry, now: number): AppHealthView {
  // Two of the example's entries show what trouble looks like; the rest are up.
  const state: HealthState = /rendering|audiobook/i.test(app.name)
    ? 'down'
    : /pipelines|weather/i.test(app.name)
      ? 'warning'
      : 'up'
  const ms = Math.round(demoWave(`${app.id}ms`, 0, 12, 180))
  // Whole minutes, so the object is the same from one drawing to the next within a minute.
  const minute = Math.floor(now / 60_000) * 60_000
  const since = new Date(minute - (state === 'down' ? 47 : state === 'warning' ? 2 : 2211) * 60_000).toISOString()
  return {
    ...base(state),
    example: true,
    since,
    incidentStartedAt: state === 'down' ? since : null,
    lastCheckedAt: new Date(minute).toISOString(),
    lastOkAt: state === 'up' ? new Date(minute).toISOString() : since,
    latencyMs: state === 'up' ? ms : null,
    reason: state === 'down' ? 'refused' : state === 'warning' ? 'timeout' : null,
    observer: 'the example',
  }
}

const examples = new Map<string, { minute: number; view: AppHealthView }>()

/** The health shown for an application: what the server said, or a labelled pretend one in an example layout. */
export function statusOf(app: AppEntry, live: Record<string, AppHealth>, demo: boolean, now: number): AppHealthView {
  if (app.demo || (demo && !live[app.id])) {
    if (!demo) return UNMONITORED
    const minute = Math.floor(now / 60_000)
    const key = `${app.id}\n${app.name}`
    const hit = examples.get(key)
    if (hit && hit.minute === minute) return hit.view
    const view = exampleHealth(app, now)
    if (examples.size > 2000) examples.clear()
    examples.set(key, { minute, view })
    return view
  }
  if (!isLoaded(live)) return NOT_KNOWN
  return live[app.id] ?? UNMONITORED
}

/** Counts for an example layout, from its pretend states. A real layout uses the server's own summary. */
export function exampleSummary(apps: AppEntry[], now: number): HealthSummary {
  const n = { up: 0, warning: 0, down: 0 }
  let total = 0
  for (const a of apps) {
    if (a.hidden) continue
    total++
    n[exampleHealth(a, now).state as 'up' | 'warning' | 'down']++
  }
  const at = new Date(now).toISOString()
  return {
    overall: total === 0 ? 'unknown' : n.down + n.warning > 0 ? 'attention' : 'ok',
    total,
    monitored: total,
    ...n,
    stale: 0,
    checking: 0,
    unmonitored: 0,
    affected: n.down + n.warning,
    schedulerHealthy: true,
    lastTickAt: at,
    observer: 'the example',
    lastCheckedAt: at,
    at,
  }
}

/** The counts to show for the layout on screen: the server's, or the example's own. Null until known. */
export function summarize(s: Pick<Store, 'profile' | 'summary'>, now: number): HealthSummary | null {
  if (!s.profile) return null
  return s.profile.settings.demo ? exampleSummary(s.profile.apps, now) : s.summary
}
