import { describe, expect, it } from 'vitest'
import { enableCheck, newCheckState, reduce } from '../server/health/engine.ts'
import { MemoryHealthRepository } from '../server/health/repository.ts'
import {
  acknowledge,
  EVERYTHING,
  history,
  inScope,
  latencyChange,
  listChanges,
  readCursor,
  scopeOf,
  sinceLastVisit,
  summarize,
  visibleStates,
} from '../server/health/summary.ts'
import { type CheckState, type HealthState, type ObservationSample, resolveCheckConfig } from '../shared/health.ts'
import { MINUTE, OBSERVER, ok, refused, rig, spec, T0 } from './health-helpers.ts'

const cfg = resolveCheckConfig()
const healthy = { schedulerHealthy: true, lastTickAt: new Date(T0).toISOString(), observer: OBSERVER }

/** A state built by the engine itself, at T0 + 1 minute. */
function stateOf(layoutId: string, appId: string, state: HealthState): CheckState {
  const idle = newCheckState({ layoutId, appId }, OBSERVER, T0)
  if (state === 'unmonitored') return idle
  let s = enableCheck(idle, cfg, T0).state
  const good = { kind: 'response', statusCode: 200, latencyMs: 20 } as const
  const bad = { kind: 'failure', reason: 'timeout' } as const
  const feed = { checking: [], up: [good], warning: [bad], down: [bad, bad], stale: [good] }[state]
  feed.forEach((o, i) => {
    s = reduce(s, o, cfg, T0 + (i + 1) * 1000).state
  })
  return state === 'stale' ? reduce(s, null, cfg, T0 + 30 * MINUTE).state : s
}

const count = (states: CheckState[], nowMs = T0 + MINUTE, monitor = healthy) =>
  summarize({ states, scope: EVERYTHING, monitor, nowMs })

describe('health summary: counts and the overall word', () => {
  it('zero checks is unknown, never ok', () => {
    expect(count([])).toMatchObject({ overall: 'unknown', total: 0, monitored: 0, up: 0 })
    expect(count([], T0, { ...healthy, schedulerHealthy: false }).overall).toBe('unknown')
  })

  it('only unmonitored applications is unknown', () => {
    const s = count([stateOf('home', 'a', 'unmonitored'), stateOf('home', 'b', 'unmonitored')])
    expect(s).toMatchObject({ overall: 'unknown', total: 2, monitored: 0, unmonitored: 2 })
  })

  it('checks that have not finished are unknown, never ok', () => {
    const s = count([stateOf('home', 'a', 'checking'), stateOf('home', 'b', 'unmonitored')])
    expect(s).toMatchObject({ overall: 'unknown', monitored: 1, checking: 1, up: 0, lastCheckedAt: null })
  })

  it('counts every state exactly', () => {
    const states = [
      stateOf('home', 'a', 'up'),
      stateOf('home', 'b', 'up'),
      stateOf('home', 'c', 'up'),
      stateOf('home', 'd', 'warning'),
      stateOf('home', 'e', 'down'),
      stateOf('home', 'f', 'down'),
      stateOf('home', 'g', 'checking'),
      stateOf('home', 'h', 'unmonitored'),
      stateOf('home', 'i', 'unmonitored'),
    ]
    const s = count(states)
    expect(s).toEqual({
      overall: 'attention',
      total: 9,
      monitored: 7,
      up: 3,
      warning: 1,
      down: 2,
      stale: 0,
      checking: 1,
      unmonitored: 2,
      affected: 3,
      schedulerHealthy: true,
      lastTickAt: healthy.lastTickAt,
      observer: OBSERVER,
      lastCheckedAt: new Date(T0 + 2000).toISOString(),
      at: new Date(T0 + MINUTE).toISOString(),
    })
    expect(s.up + s.warning + s.down + s.stale + s.checking).toBe(s.monitored)
    expect(s.monitored + s.unmonitored).toBe(s.total)
  })

  it('ok needs at least one finished check and nothing wrong', () => {
    expect(count([stateOf('home', 'a', 'up')]).overall).toBe('ok')
    expect(count([stateOf('home', 'a', 'up'), stateOf('home', 'b', 'checking')]).overall).toBe('ok')
    expect(count([stateOf('home', 'a', 'up'), stateOf('home', 'b', 'warning')]).overall).toBe('attention')
  })

  it('a healthy result is not healthy forever: it reads as stale once overdue', () => {
    const up = stateOf('home', 'a', 'up')
    expect(count([up], T0 + 2 * MINUTE)).toMatchObject({ overall: 'ok', up: 1, stale: 0 })
    expect(count([up], T0 + 60 * MINUTE)).toMatchObject({ overall: 'attention', up: 0, stale: 1 })
    expect(count([stateOf('home', 'a', 'stale')], T0 + 31 * MINUTE)).toMatchObject({ stale: 1, up: 0 })
  })

  it('an unhealthy scheduler is a monitoring problem whatever the stored states say', () => {
    const states = [stateOf('home', 'a', 'up'), stateOf('home', 'b', 'down')]
    const s = count(states, T0 + MINUTE, { ...healthy, schedulerHealthy: false })
    expect(s).toMatchObject({ overall: 'monitoring_problem', up: 1, down: 1, schedulerHealthy: false })
  })
})

describe('health summary: scoping before aggregation', () => {
  async function twoLayouts() {
    const r = rig()
    r.probe.set('films', [ok(), refused, refused, ok(), ok()]).set('cameras', [ok(), refused, refused])
    r.scheduler.sync([
      spec('films'),
      spec('photos'),
      spec('notes', { enabled: false }),
      spec('cameras', { layoutId: 'private' }),
      spec('backups', { layoutId: 'private' }),
      spec('ledger', { layoutId: 'private', enabled: false }),
    ])
    r.scheduler.start()
    await r.run(10 * MINUTE)
    const read = (scope = EVERYTHING, extra: { readerId?: string; cursor?: number; limit?: number } = {}) =>
      sinceLastVisit({
        repo: r.repo,
        states: r.scheduler.states(),
        scope,
        monitor: r.scheduler.status(),
        nowMs: r.clock.now(),
        ...extra,
      })
    const sum = (scope = EVERYTHING) =>
      summarize({ states: r.scheduler.states(), scope, monitor: r.scheduler.status(), nowMs: r.clock.now() })
    return { r, read, sum }
  }

  it('the owner sees both layouts', async () => {
    const { read, sum } = await twoLayouts()
    expect(sum()).toMatchObject({ overall: 'attention', total: 6, monitored: 4, up: 3, down: 1, unmonitored: 2 })
    const all = read()
    expect(all.currentIncidents.map((i) => i.appId)).toEqual(['cameras'])
    expect(all.recoveries.map((i) => i.appId)).toEqual(['films'])
    expect(new Set(all.events.map((e) => e.layoutId))).toEqual(new Set(['home', 'private']))
  })

  it('a viewer of one layout gets counts, events, incidents and cursors from that layout only', async () => {
    const { r, read, sum } = await twoLayouts()
    const viewer = scopeOf(['home'])
    expect(sum(viewer)).toMatchObject({ overall: 'ok', total: 3, monitored: 2, up: 2, down: 0, unmonitored: 1 })

    const seen = read(viewer)
    expect(seen.currentIncidents).toEqual([])
    expect(seen.warnings).toEqual([])
    expect(seen.recoveries.map((i) => i.appId)).toEqual(['films'])
    expect(seen.events.length).toBeGreaterThan(0)
    expect(seen.events.every((e) => e.layoutId === 'home')).toBe(true)
    const text = JSON.stringify([seen, sum(viewer)])
    for (const hidden of ['private', 'cameras', 'backups', 'ledger']) expect(text).not.toContain(hidden)

    // The newest event overall belongs to the hidden layout or not: either way the viewer's
    // acknowledgement point is one of their own events.
    expect(seen.ackCursor).toBe(seen.events[seen.events.length - 1].id)
    expect(seen.events.map((e) => e.id)).not.toContain(r.repo.listEvents({ layoutIds: ['private'], limit: 1 })[0].id)
    expect(listChanges({ repo: r.repo, scope: viewer }).events).toEqual(seen.events)
    expect(
      history({
        repo: r.repo,
        scope: viewer,
        layoutId: 'private',
        appId: 'cameras',
        fromMs: T0,
        toMs: r.clock.now(),
        intervalSec: 60,
      }),
    ).toBeNull()
  })

  it('a scope can be narrowed to chosen applications inside a layout', async () => {
    const { read, sum } = await twoLayouts()
    const narrow = scopeOf(['home', 'private'], ['photos', 'backups'])
    expect(sum(narrow)).toMatchObject({ overall: 'ok', total: 2, monitored: 2, up: 2, down: 0, unmonitored: 0 })
    const seen = read(narrow)
    expect(seen.currentIncidents).toEqual([])
    expect(seen.recoveries).toEqual([])
    expect(new Set(seen.events.map((e) => e.appId))).toEqual(new Set(['photos', 'backups']))
    expect(inScope(narrow, { layoutId: 'home', appId: 'films' })).toBe(false)
  })

  it('an empty scope sees nothing at all', async () => {
    const { r, read, sum } = await twoLayouts()
    const none = scopeOf([])
    expect(sum(none)).toMatchObject({ overall: 'unknown', total: 0, monitored: 0, up: 0, down: 0, lastCheckedAt: null })
    const seen = read(none)
    expect(seen).toMatchObject({ unread: 0, ackCursor: 0, truncated: false, lastCheckedAt: null })
    expect([seen.events, seen.currentIncidents, seen.recoveries, seen.warnings, seen.latencyChanges]).toEqual([
      [],
      [],
      [],
      [],
      [],
    ])
    expect(visibleStates(r.scheduler.states(), none, r.clock.now())).toEqual([])
  })

  it('the limit applies after scoping, so hidden events cannot crowd out visible ones', () => {
    const repo = new MemoryHealthRepository()
    const draft = (layoutId: string, appId: string) => ({
      at: new Date(T0).toISOString(),
      layoutId,
      appId,
      type: 'warning' as const,
      from: 'up' as const,
      to: 'warning' as const,
      reason: null,
      incidentId: null,
      latencyMs: null,
    })
    repo.appendEvents(Array.from({ length: 1200 }, () => draft('home', 'hidden-app')))
    const mine = repo.appendEvents([draft('home', 'photos'), draft('home', 'photos'), draft('home', 'photos')])
    const got = listChanges({ repo, scope: scopeOf(['home'], ['photos']), limit: 2 })
    expect(got.events.map((e) => e.id)).toEqual([mine[0].id, mine[1].id])
    expect(got.truncated).toBe(true)
    expect(listChanges({ repo, scope: scopeOf(['home'], ['photos']), limit: 5 })).toMatchObject({ truncated: false })
  })
})

describe('health summary: since your last visit', () => {
  async function outageAndRecovery() {
    const r = rig()
    r.probe.set('films', [ok(), refused, refused, ok(), ok()]).set('photos', [ok(), ok(), ok(), refused, refused])
    r.scheduler.sync([spec('films'), spec('photos'), spec('notes')])
    r.scheduler.start()
    const read = (extra: { readerId?: string; cursor?: number; limit?: number } = {}) =>
      sinceLastVisit({
        repo: r.repo,
        states: r.scheduler.states(),
        scope: EVERYTHING,
        monitor: r.scheduler.status(),
        nowMs: r.clock.now(),
        ...extra,
      })
    return { r, read }
  }

  it('lists current incidents, recoveries with downtime, and when things were last checked', async () => {
    const { r, read } = await outageAndRecovery()
    await r.run(10 * MINUTE)
    const seen = read({ readerId: 'owner' })
    expect(seen.cursor).toBe(0)
    expect(seen.events.map((e) => `${e.appId}:${e.type}`)).toEqual([
      'films:check_enabled',
      'photos:check_enabled',
      'notes:check_enabled',
      'films:warning',
      'films:down',
      'photos:warning',
      'films:recovered',
      'photos:down',
    ])
    expect(seen.recoveries).toHaveLength(1)
    expect(seen.recoveries[0]).toMatchObject({
      appId: 'films',
      downtimeMs: 2 * MINUTE,
      durationMs: 2 * MINUTE,
      state: 'up',
      recoveredAt: new Date(T0 + 3 * MINUTE).toISOString(),
    })
    expect(seen.currentIncidents).toHaveLength(1)
    expect(seen.currentIncidents[0]).toMatchObject({
      appId: 'photos',
      state: 'down',
      reason: 'refused',
      recoveredAt: null,
      downtimeMs: null,
      durationMs: r.clock.now() - (T0 + 3 * MINUTE),
    })
    expect(seen.currentIncidents[0].lastCheckedAt).toBe(r.scheduler.state('home', 'photos')?.lastCheckedAt)
    expect(seen.lastCheckedAt).toBe(r.scheduler.state('home', 'notes')?.lastCheckedAt)
    expect(seen.observer).toBe(OBSERVER)
    expect(seen.unread).toBe(8)
    expect(seen.ackCursor).toBe(seen.events[7].id)
  })

  it('shows an unconfirmed failure as a warning, not as an incident', async () => {
    const { r, read } = await outageAndRecovery()
    await r.run(3 * MINUTE + 1000)
    const seen = read()
    expect(seen.warnings.map((s) => s.appId)).toEqual(['photos'])
    expect(seen.currentIncidents.map((i) => i.appId)).toEqual(['films'])
    expect(r.repo.listIncidents().map((i) => i.appId)).toEqual(['films'])
  })

  it('reading does not move the cursor, so a second tab still shows what is unread', async () => {
    const { r, read } = await outageAndRecovery()
    await r.run(10 * MINUTE)
    const firstTab = read({ readerId: 'owner' })
    const secondTab = read({ readerId: 'owner' })
    const third = read({ readerId: 'owner' })
    expect(secondTab).toEqual(firstTab)
    expect(third.unread).toBe(8)
    expect(readCursor(r.repo, 'owner')).toBe(0)
    expect(r.repo.getCursor('owner')).toBe(0)
  })

  it('acknowledging is explicit, per reader, monotonic and bounded', async () => {
    const { r, read } = await outageAndRecovery()
    await r.run(3 * MINUTE)
    const early = read({ readerId: 'owner' })
    expect(acknowledge(r.repo, 'owner', early.ackCursor)).toBe(early.ackCursor)
    expect(read({ readerId: 'owner' })).toMatchObject({
      unread: 0,
      cursor: early.ackCursor,
      events: [],
      recoveries: [],
    })
    // Another reader is untouched.
    expect(read({ readerId: 'tablet' }).unread).toBe(early.unread)

    await r.run(7 * MINUTE)
    const later = read({ readerId: 'owner' })
    expect(later.events.map((e) => `${e.appId}:${e.type}`)).toEqual(['films:recovered', 'photos:down'])
    expect(later.recoveries.map((i) => i.appId)).toEqual(['films'])
    // Still current, though its events may have been read already.
    expect(later.currentIncidents.map((i) => i.appId)).toEqual(['photos'])

    expect(acknowledge(r.repo, 'owner', 1)).toBe(early.ackCursor)
    expect(acknowledge(r.repo, 'owner', Number.NaN)).toBe(early.ackCursor)
    expect(acknowledge(r.repo, 'owner', 1e9)).toBe(r.repo.latestEventId())
    const done = read({ readerId: 'owner' })
    expect(done.unread).toBe(0)
    expect(done.currentIncidents.map((i) => i.appId)).toEqual(['photos'])
  })

  it('an assistant can read changes from its own cursor without touching a reader', async () => {
    const { r, read } = await outageAndRecovery()
    await r.run(10 * MINUTE)
    const all = read({ cursor: 0 })
    const tail = read({ cursor: all.events[5].id })
    expect(tail.events.map((e) => e.id)).toEqual(all.events.slice(6).map((e) => e.id))
    const recent = listChanges({ repo: r.repo, scope: EVERYTHING, since: new Date(T0 + 3 * MINUTE).toISOString() })
    expect(recent.events.map((e) => e.type)).toEqual(['warning', 'recovered', 'down'])
    expect(r.repo.getCursor('owner')).toBe(0)
  })

  it('a bounded read says it was cut short and acknowledges only what it showed', async () => {
    const { r, read } = await outageAndRecovery()
    await r.run(10 * MINUTE)
    const page = read({ readerId: 'owner', limit: 3 })
    expect(page).toMatchObject({ unread: 3, truncated: true, ackCursor: page.events[2].id })
    acknowledge(r.repo, 'owner', page.ackCursor)
    const rest = read({ readerId: 'owner' })
    expect(rest).toMatchObject({ unread: 5, truncated: false })
  })
})

describe('health summary: latency changes', () => {
  const samples = (latencies: (number | null)[]): ObservationSample[] =>
    latencies.map((latencyMs, i) => ({
      layoutId: 'home',
      appId: 'films',
      at: new Date(T0 + i * MINUTE).toISOString(),
      ok: latencyMs !== null,
      latencyMs,
      statusCode: latencyMs === null ? null : 200,
      reason: latencyMs === null ? 'timeout' : null,
    }))
  const fill = (n: number, ms: number) => Array.from({ length: n }, () => ms)

  it('reports slower when the recent median is at least double and 100 ms more', () => {
    expect(latencyChange(samples([...fill(30, 80), ...fill(10, 400)]))).toEqual({
      direction: 'slower',
      previousMedianMs: 80,
      recentMedianMs: 400,
      recentSamples: 10,
      previousSamples: 30,
    })
  })

  it('reports faster the same way round', () => {
    expect(latencyChange(samples([...fill(20, 900), ...fill(10, 300)]))).toMatchObject({ direction: 'faster' })
  })

  it('stays quiet for small, brief or poorly supported changes', () => {
    // Double, but only a few milliseconds.
    expect(latencyChange(samples([...fill(30, 4), ...fill(10, 12)]))).toBeNull()
    // 100 ms more, but not double.
    expect(latencyChange(samples([...fill(30, 300), ...fill(10, 450)]))).toBeNull()
    // One slow answer does not move a median.
    expect(latencyChange(samples([...fill(39, 80), 5000]))).toBeNull()
    // Too little to compare with.
    expect(latencyChange(samples([...fill(5, 80), ...fill(10, 400)]))).toBeNull()
    expect(latencyChange(samples(fill(4, 400)))).toBeNull()
    expect(latencyChange([])).toBeNull()
  })

  it('ignores failed checks instead of counting them as zero', () => {
    const mixed = [...fill(30, 80), null, null, null, ...fill(10, 90), null]
    expect(latencyChange(samples(mixed))).toBeNull()
    const slow = [...fill(30, 80), null, null, ...fill(10, 400)]
    expect(latencyChange(samples(slow))).toMatchObject({ direction: 'slower', previousMedianMs: 80 })
  })

  it('appears in the drawer for applications that are up', async () => {
    const r = rig()
    r.probe.set('films', (call) => ok(call < 30 ? 50 : 600)).set('photos', ok(50))
    r.scheduler.sync([spec('films'), spec('photos')])
    r.scheduler.start()
    await r.run(45 * MINUTE)
    const seen = sinceLastVisit({
      repo: r.repo,
      states: r.scheduler.states(),
      scope: EVERYTHING,
      monitor: r.scheduler.status(),
      nowMs: r.clock.now(),
    })
    expect(seen.latencyChanges).toEqual([
      {
        layoutId: 'home',
        appId: 'films',
        direction: 'slower',
        previousMedianMs: 50,
        recentMedianMs: 600,
        recentSamples: 10,
        previousSamples: 30,
      },
    ])
    expect(r.scheduler.state('home', 'films')).toMatchObject({ state: 'up', latencyNote: null })
  })
})

describe('health summary: history', () => {
  it('reports samples, gaps and coverage without inventing uptime', async () => {
    const r = rig()
    r.probe.set('films', [ok(), ok(), ok(), refused, ok()])
    r.scheduler.sync([spec('films')])
    r.scheduler.start()
    await r.run(10 * MINUTE)
    r.scheduler.stop()
    r.clock.jump(50 * MINUTE)
    const resumed = r.restart()
    resumed.sync([spec('films')])
    resumed.start()
    await r.run(10 * MINUTE)

    const window = history({
      repo: r.repo,
      scope: EVERYTHING,
      layoutId: 'home',
      appId: 'films',
      fromMs: T0,
      toMs: r.clock.now(),
      intervalSec: 60,
    })
    if (!window) throw new Error('expected a window')
    expect(window.observed).toBe(window.samples.length)
    expect(window.failed).toBe(1)
    expect(window.ok).toBe(window.observed - 1)
    expect(window.okRatio).toBeCloseTo((window.observed - 1) / window.observed)
    expect(window.gaps).toHaveLength(1)
    expect(Date.parse(window.gaps[0].to) - Date.parse(window.gaps[0].from)).toBeGreaterThanOrEqual(50 * MINUTE)
    expect(window.coverage).toBeGreaterThan(0.2)
    expect(window.coverage).toBeLessThan(0.3)
    expect(window.truncated).toBe(false)

    const empty = history({
      repo: r.repo,
      scope: EVERYTHING,
      layoutId: 'home',
      appId: 'films',
      fromMs: T0 - 120 * MINUTE,
      toMs: T0 - 60 * MINUTE,
      intervalSec: 60,
    })
    expect(empty).toMatchObject({ observed: 0, okRatio: null, coverage: 0, samples: [] })
    expect(empty?.gaps).toHaveLength(1)

    const capped = history({
      repo: r.repo,
      scope: EVERYTHING,
      layoutId: 'home',
      appId: 'films',
      fromMs: T0,
      toMs: r.clock.now(),
      intervalSec: 60,
      maxSamples: 5,
    })
    expect(capped).toMatchObject({ observed: 5, truncated: true })
    expect(capped?.from).toBe(capped?.samples[0].at)
  })
})
