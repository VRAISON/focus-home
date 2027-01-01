import { describe, expect, it } from 'vitest'
import { ManualClock } from '../server/health/clock.ts'
import { enableCheck, newCheckState } from '../server/health/engine.ts'
import { HEARTBEAT_KEY, type MemoryHealthRepository } from '../server/health/repository.ts'
import { baseDelayMs, DEFAULT_BACKOFF, nextDelayMs, type ProbeObservation } from '../server/health/scheduler.ts'
import { EVERYTHING, summarize } from '../server/health/summary.ts'
import { type CheckState, resolveCheckConfig } from '../shared/health.ts'
import { deferred, MINUTE, OBSERVER, ok, refused, rig, spec, T0 } from './health-helpers.ts'

const HOUR = 60 * MINUTE
const types = (r: { repo: MemoryHealthRepository }, appId?: string) =>
  r.repo.listEvents({ limit: 10_000, appId }).map((e) => e.type)
const summaryOf = (r: ReturnType<typeof rig>) =>
  summarize({
    states: r.scheduler.states(),
    scope: EVERYTHING,
    monitor: r.scheduler.status(),
    nowMs: r.clock.now(),
  })

describe('health scheduler: start-up', () => {
  it('shows checking until the first result, and never claims all is well before it', async () => {
    const r = rig({ startupSpreadMs: 5000 })
    r.scheduler.sync([spec('films'), spec('photos'), spec('notes', { enabled: false })])
    expect(r.scheduler.states().map((s) => s.state)).toEqual(['checking', 'checking', 'unmonitored'])
    r.scheduler.start()
    const before = summaryOf(r)
    expect(before).toMatchObject({ overall: 'unknown', monitored: 2, checking: 2, up: 0, unmonitored: 1, total: 3 })
    expect(before.schedulerHealthy).toBe(true)
    expect(r.probe.calls).toHaveLength(0)

    await r.run(10_000)
    expect(summaryOf(r)).toMatchObject({ overall: 'ok', monitored: 2, up: 2, checking: 0, unmonitored: 1 })
    expect(r.probe.count('notes')).toBe(0)
    expect(r.scheduler.state('home', 'films')).toMatchObject({ state: 'up', observer: OBSERVER })
    expect(types(r)).toEqual(['check_enabled', 'check_enabled'])
  })

  it('a destination that is not approved is unmonitored with that reason and is never contacted', async () => {
    const r = rig()
    r.scheduler.sync([spec('films', { blockedReason: 'not_approved' })])
    r.scheduler.start()
    await r.run(5 * MINUTE)
    expect(r.probe.calls).toHaveLength(0)
    expect(r.scheduler.state('home', 'films')).toMatchObject({ state: 'unmonitored', reason: 'not_approved' })
    expect(summaryOf(r)).toMatchObject({ overall: 'unknown', monitored: 0, unmonitored: 1 })
  })
})

describe('health scheduler: transitions through storage', () => {
  it('warning, then cleared', async () => {
    const r = rig()
    r.probe.set('films', [ok(), refused, ok()])
    r.scheduler.sync([spec('films')])
    r.scheduler.start()
    await r.run(1000)
    expect(r.scheduler.state('home', 'films')?.state).toBe('up')
    await r.run(MINUTE)
    expect(r.scheduler.state('home', 'films')).toMatchObject({ state: 'warning', reason: 'refused' })
    expect(summaryOf(r)).toMatchObject({ overall: 'attention', warning: 1, down: 0, affected: 1 })
    await r.run(MINUTE)
    expect(r.scheduler.state('home', 'films')).toMatchObject({ state: 'up', reason: null })
    expect(types(r)).toEqual(['check_enabled', 'warning', 'cleared'])
    expect(r.repo.listIncidents()).toEqual([])
  })

  it('warning, down, first success still down, second success recovered with downtime', async () => {
    const r = rig()
    r.probe.set('films', [ok(), refused, refused, ok(), ok()])
    r.scheduler.sync([spec('films')])
    r.scheduler.start()
    await r.run(1000 + 2 * MINUTE)
    expect(r.scheduler.state('home', 'films')?.state).toBe('down')
    expect(summaryOf(r)).toMatchObject({ overall: 'attention', down: 1, warning: 0, up: 0 })
    const open = r.repo.listIncidents({ open: true })
    expect(open).toHaveLength(1)
    expect(open[0]).toMatchObject({
      startedAt: new Date(T0 + MINUTE).toISOString(),
      confirmedAt: new Date(T0 + 2 * MINUTE).toISOString(),
      recoveredAt: null,
      downtimeMs: null,
    })

    await r.run(MINUTE)
    expect(r.scheduler.state('home', 'films')).toMatchObject({ state: 'down', consecutiveSuccesses: 1 })
    expect(r.repo.listIncidents({ open: true })).toHaveLength(1)

    await r.run(MINUTE)
    expect(r.scheduler.state('home', 'films')).toMatchObject({ state: 'up', openIncidentId: null })
    expect(r.repo.listIncidents({ open: true })).toHaveLength(0)
    const closed = r.repo.listIncidents()
    expect(closed).toHaveLength(1)
    expect(closed[0]).toMatchObject({
      id: open[0].id,
      recoveredAt: new Date(T0 + 3 * MINUTE).toISOString(),
      closedAt: new Date(T0 + 4 * MINUTE).toISOString(),
      downtimeMs: 2 * MINUTE,
    })
    expect(types(r)).toEqual(['check_enabled', 'warning', 'down', 'recovered'])
    // Every real result is a stored sample.
    expect(r.repo.listSamples('home', 'films').map((s) => s.ok)).toEqual([true, false, false, true, true])
  })

  it('flapping during an outage stores exactly one incident', async () => {
    const r = rig()
    r.probe.set('films', [refused, refused, ok(), refused, ok(), refused, ok(), refused, refused, ok(), ok()])
    r.scheduler.sync([spec('films')])
    r.scheduler.start()
    await r.run(30 * MINUTE)
    expect(r.scheduler.state('home', 'films')?.state).toBe('up')
    expect(r.repo.listIncidents()).toHaveLength(1)
    expect(types(r).filter((t) => t === 'down')).toHaveLength(1)
    expect(types(r).filter((t) => t === 'recovered')).toHaveLength(1)
  })

  it('an expected 401 counts as up when the check says so', async () => {
    const r = rig()
    r.probe.set('router', ok(40, 401)).set('vault', ok(40, 401))
    r.scheduler.sync([spec('router', { config: { expected: { statuses: [[200, 399], 401, 403] } } }), spec('vault')])
    r.scheduler.start()
    await r.run(1000)
    expect(r.scheduler.state('home', 'router')).toMatchObject({ state: 'up', lastStatusCode: 401, reason: null })
    expect(r.scheduler.state('home', 'vault')).toMatchObject({ state: 'warning', reason: 'unexpected_status' })
    expect(summaryOf(r)).toMatchObject({ up: 1, warning: 1, monitored: 2 })
  })
})

describe('health scheduler: one worker per check', () => {
  it('keeps one probe in flight per target however long it takes', async () => {
    const r = rig({ probeGraceMs: 10 * HOUR })
    const slow = deferred<ProbeObservation>()
    r.probe.set('films', () => slow.promise)
    r.scheduler.sync([spec('films', { config: { timeoutMs: 30_000 } })])
    r.scheduler.start()
    r.clock.advance(20 * MINUTE)
    expect(r.probe.count('films')).toBe(1)
    expect(r.scheduler.status().inFlight).toBe(1)
    slow.resolve(ok())
    await r.scheduler.whenIdle()
    expect(r.scheduler.status().inFlight).toBe(0)
    await r.run(2 * MINUTE)
    expect(r.probe.count('films')).toBeGreaterThan(1)
    expect(r.probe.maxActivePerTarget).toBe(1)
  })

  it('two checks that share a destination are served by one probe, never two at the same moment', async () => {
    const r = rig()
    const gates: ReturnType<typeof deferred<ProbeObservation>>[] = []
    const gated = () => {
      const gate = deferred<ProbeObservation>()
      gates.push(gate)
      return gate.promise
    }
    r.probe.set('films', gated).set('films-copy', gated)
    r.scheduler.sync([spec('films', { targetKey: 'target-7' }), spec('films-copy', { targetKey: 'target-7' })])
    r.scheduler.start()
    r.clock.advance(3000)
    expect(r.probe.calls).toHaveLength(1)
    gates[0].resolve(ok())
    await r.scheduler.whenIdle()
    // The one answer counted for both; the copy is not asked separately.
    expect(r.scheduler.states().map((s) => s.state)).toEqual(['up', 'up'])
    r.clock.advance(1000)
    expect(r.probe.calls).toHaveLength(1)
    // And so it stays: one request for each interval, however many checks share the destination.
    for (let i = 0; i < 5; i++) {
      r.clock.advance(70_000)
      gates.at(-1)?.resolve(ok())
      await r.scheduler.whenIdle()
    }
    expect(r.probe.calls.length).toBeGreaterThanOrEqual(5)
    expect(r.probe.calls.length).toBeLessThanOrEqual(6)
    expect(r.probe.maxActivePerTarget).toBe(1)
    expect(r.scheduler.states().map((s) => s.lastCheckedAt)).toEqual([
      r.scheduler.states()[0].lastCheckedAt,
      r.scheduler.states()[0].lastCheckedAt,
    ])
  })

  it('never runs more probes at once than the limit', async () => {
    const r = rig({ concurrency: 3 })
    const gates: ReturnType<typeof deferred<ProbeObservation>>[] = []
    const apps = Array.from({ length: 10 }, (_, i) => `app-${i}`)
    for (const app of apps)
      r.probe.set(app, () => {
        const gate = deferred<ProbeObservation>()
        gates.push(gate)
        return gate.promise
      })
    r.scheduler.sync(apps.map((a) => spec(a)))
    r.scheduler.start()
    r.clock.advance(5000)
    expect(r.probe.active).toBe(3)
    while (gates.length > 0) {
      for (const gate of gates.splice(0)) gate.resolve(ok())
      await r.scheduler.whenIdle()
      r.clock.advance(1000)
    }
    expect(r.probe.maxActive).toBe(3)
    expect(new Set(r.probe.calls.map((c) => c.key)).size).toBe(10)
  })

  it('syncing and starting again does not duplicate workers', async () => {
    const r = rig()
    const specs = [spec('films'), spec('photos')]
    r.scheduler.sync(specs)
    r.scheduler.start()
    r.scheduler.start()
    for (let i = 0; i < 5; i++) expect(r.scheduler.sync(specs)).toMatchObject({ enabled: 0, unchanged: 2 })
    r.scheduler.start()
    await r.scheduler.whenIdle()
    expect(r.clock.pending).toBe(1)
    await r.run(10 * MINUTE)
    r.scheduler.sync(specs)
    // One check a minute for ten minutes, plus the one at start-up.
    expect(r.probe.count('films')).toBe(11)
    expect(r.probe.count('photos')).toBe(11)
    expect(r.clock.pending).toBe(1)
    expect(r.scheduler.states()).toHaveLength(2)
    expect(types(r)).toEqual(['check_enabled', 'check_enabled'])
  })

  it('a hung probe is recorded as a timeout and keeps its slot until it settles', async () => {
    const r = rig()
    const hung = deferred<ProbeObservation>()
    let signal: AbortSignal | undefined
    const scheduler = r.restart({
      probe: (s, options) => {
        r.probe.calls.push({ key: s.appId, at: r.clock.now() })
        signal = options.signal
        return hung.promise
      },
    })
    scheduler.sync([spec('films')])
    scheduler.start()
    r.clock.advance(5000 + 1000)
    expect(signal?.aborted).toBe(true)
    expect(scheduler.state('home', 'films')).toMatchObject({ state: 'warning', reason: 'timeout' })
    r.clock.advance(10 * MINUTE)
    expect(r.probe.count('films')).toBe(1)
    // The late answer is dropped: the timeout was already recorded for this attempt.
    hung.resolve(ok())
    await scheduler.whenIdle()
    expect(scheduler.state('home', 'films')?.state).not.toBe('up')
    expect(r.repo.listSamples('home', 'films')).toHaveLength(1)
  })
})

describe('health scheduler: restart', () => {
  it('resumes an outage from storage without a new incident or a second set of workers', async () => {
    const r = rig()
    r.probe.set('films', [ok(), refused, refused, refused, ok(), ok()])
    r.scheduler.sync([spec('films'), spec('photos')])
    r.scheduler.start()
    await r.run(1000 + 2 * MINUTE)
    const before = r.scheduler.state('home', 'films') as CheckState
    expect(before.state).toBe('down')
    const eventsBefore = types(r)

    const next = r.restart()
    expect(r.clock.pending).toBe(0)
    expect(next.sync([spec('films'), spec('photos')])).toMatchObject({ resumed: 2, enabled: 0 })
    const resumed = next.state('home', 'films') as CheckState
    expect(resumed).toMatchObject({
      state: 'down',
      openIncidentId: before.openIncidentId,
      lastCheckedAt: before.lastCheckedAt,
      consecutiveFailures: 2,
    })
    expect(types(r)).toEqual(eventsBefore)
    next.start()
    await r.run(5 * MINUTE)
    expect(next.state('home', 'films')?.state).toBe('up')
    expect(r.repo.listIncidents()).toHaveLength(1)
    expect(r.repo.listIncidents()[0].closedAt).not.toBeNull()
    expect(r.clock.pending).toBe(1)
  })

  it('after a long time off, old results show as stale with their times, then resume', async () => {
    const r = rig()
    r.scheduler.sync([spec('films')])
    r.scheduler.start()
    await r.run(MINUTE)
    const lastChecked = r.scheduler.state('home', 'films')?.lastCheckedAt
    r.scheduler.stop()
    r.clock.jump(6 * HOUR)

    const next = r.restart()
    next.sync([spec('films')])
    expect(next.state('home', 'films')).toMatchObject({
      state: 'stale',
      lastKnownState: 'up',
      lastCheckedAt: lastChecked,
      lastOkAt: lastChecked,
    })
    next.start()
    await r.run(2000)
    expect(next.state('home', 'films')).toMatchObject({ state: 'up', lastKnownState: null })
    expect(types(r)).toEqual(['check_enabled', 'stale', 'resumed'])
  })

  it('drops stored checks whose application no longer exists and ends their incident', async () => {
    const r = rig()
    r.probe.set('films', refused)
    r.scheduler.sync([spec('films'), spec('photos')])
    r.scheduler.start()
    await r.run(3 * MINUTE)
    expect(r.repo.listIncidents({ open: true })).toHaveLength(1)
    const next = r.restart()
    expect(next.sync([spec('photos')])).toMatchObject({ removed: 1, resumed: 1 })
    expect(r.repo.loadCheckStates().map((s) => s.appId)).toEqual(['photos'])
    expect(r.repo.listIncidents({ open: true })).toHaveLength(0)
    expect(r.repo.listIncidents()[0]).toMatchObject({ recoveredAt: null, downtimeMs: null })
  })
})

describe('health scheduler: when monitoring itself fails', () => {
  it('a dead scheduler is a monitoring problem and stale checks, not a mass outage', async () => {
    const r = rig()
    const apps = Array.from({ length: 12 }, (_, i) => `app-${i}`)
    r.probe.set('app-0', refused)
    r.scheduler.sync(apps.map((a) => spec(a)))
    r.scheduler.start()
    await r.run(3 * MINUTE)
    expect(summaryOf(r)).toMatchObject({ overall: 'attention', up: 11, down: 1, schedulerHealthy: true })
    const eventsBefore = types(r)
    const lastTick = r.scheduler.status().lastTickAt

    // The process freezes: time passes, no timer runs.
    r.clock.jump(20_000)
    expect(r.scheduler.status().schedulerHealthy).toBe(false)
    expect(summaryOf(r)).toMatchObject({ overall: 'monitoring_problem', up: 11, down: 1, stale: 0 })

    r.clock.jump(HOUR)
    const frozen = summaryOf(r)
    expect(frozen).toMatchObject({
      overall: 'monitoring_problem',
      schedulerHealthy: false,
      monitored: 12,
      up: 0,
      down: 0,
      warning: 0,
      stale: 12,
      lastTickAt: lastTick,
    })
    expect(types(r)).toEqual(eventsBefore)
    expect(r.repo.listIncidents()).toHaveLength(1)

    // It wakes up: the gap is written down, checks run again, nothing new is reported as down.
    await r.run(5000)
    expect(summaryOf(r)).toMatchObject({ overall: 'attention', schedulerHealthy: true, up: 11, down: 1, stale: 0 })
    const after = types(r).slice(eventsBefore.length)
    expect(after.filter((t) => t === 'stale')).toHaveLength(12)
    expect(after.filter((t) => t === 'resumed')).toHaveLength(12)
    expect(after.filter((t) => t === 'down' || t === 'warning')).toHaveLength(0)
    expect(r.repo.listIncidents()).toHaveLength(1)
  })

  it('a stopped scheduler reports a monitoring problem', async () => {
    const r = rig()
    r.scheduler.sync([spec('films')])
    expect(summaryOf(r).overall).toBe('monitoring_problem')
    r.scheduler.start()
    await r.run(1000)
    expect(summaryOf(r).overall).toBe('ok')
    r.scheduler.stop()
    expect(r.scheduler.status()).toMatchObject({ running: false, schedulerHealthy: false })
    expect(summaryOf(r).overall).toBe('monitoring_problem')
    expect(r.repo.getMeta(HEARTBEAT_KEY)).toBe(r.scheduler.status().lastTickAt)
  })

  it('a probe that throws is a missing observation: stale in time, never warning or down', async () => {
    const r = rig()
    const errors: string[] = []
    r.probe.set('films', [ok(), ok()])
    let broken = false
    const scheduler = r.restart({
      probe: (s) => {
        if (broken) throw new Error('boom at https://films.home.example/secret')
        return r.probe.probe(s)
      },
      onError: (area) => errors.push(area),
    })
    scheduler.sync([spec('films')])
    scheduler.start()
    await r.run(1000)
    broken = true
    const seen = new Set<string>()
    for (let i = 0; i < 20; i++) {
      await r.run(MINUTE)
      seen.add(scheduler.state('home', 'films')?.state ?? '')
    }
    expect([...seen].sort()).toEqual(['stale', 'up'])
    expect(scheduler.state('home', 'films')).toMatchObject({
      state: 'stale',
      skipReason: 'internal',
      consecutiveFailures: 0,
      lastCheckedAt: new Date(T0).toISOString(),
    })
    expect(r.repo.listSamples('home', 'films')).toHaveLength(1)
    expect(errors).toContain('probe')
    expect(JSON.stringify([scheduler.states(), r.repo.listEvents({ limit: 100 })])).not.toContain('home.example')
    expect(r.repo.listIncidents()).toEqual([])
  })

  it('a storage failure is counted and does not stop the checks', async () => {
    const r = rig()
    r.probe.set('films', [ok(), refused, refused])
    r.scheduler.sync([spec('films')])
    r.scheduler.start()
    await r.run(1000)
    r.repo.saveCheckState = () => {
      throw new Error('disk full')
    }
    await r.run(3 * MINUTE)
    expect(r.scheduler.state('home', 'films')?.state).toBe('down')
    expect(r.scheduler.status().persistenceFailures).toBeGreaterThan(0)
    expect(r.scheduler.status().schedulerHealthy).toBe(true)
  })
})

describe('health scheduler: timing', () => {
  const cfg = resolveCheckConfig()
  const downAfter = (failures: number): CheckState => ({
    ...enableCheck(newCheckState({ layoutId: 'home', appId: 'films' }, OBSERVER, T0), cfg, T0).state,
    state: 'down',
    consecutiveFailures: failures,
  })

  it('backs off while an outage continues, up to a cap', () => {
    expect([2, 3, 4, 5, 9, 500].map((n) => baseDelayMs(downAfter(n), cfg))).toEqual([
      60_000, 120_000, 240_000, 240_000, 240_000, 240_000,
    ])
    // Healthy, warning and recovering checks keep the normal pace.
    const up = { ...downAfter(0), state: 'up' as const }
    expect(baseDelayMs(up, cfg)).toBe(60_000)
    expect(baseDelayMs({ ...up, state: 'warning', consecutiveFailures: 1 }, cfg)).toBe(60_000)
    expect(baseDelayMs({ ...downAfter(0), consecutiveSuccesses: 1 }, cfg)).toBe(60_000)
    // A long interval is never stretched past itself by the absolute cap.
    const hourly = resolveCheckConfig({ intervalSec: 3600 })
    expect(baseDelayMs(downAfter(50), hourly)).toBe(3_600_000)
    // The cap always leaves a check inside its stale window.
    expect(240_000 * (1 + DEFAULT_BACKOFF.jitterRatio)).toBeLessThan((cfg.staleFactor + 2) * cfg.intervalSec * 1000)
  })

  it('jitter stays within ten percent either way', () => {
    const up = { ...downAfter(0), state: 'up' as const }
    expect(nextDelayMs(up, cfg, 0)).toBe(54_000)
    expect(nextDelayMs(up, cfg, 0.5)).toBe(60_000)
    expect(nextDelayMs(up, cfg, 0.999999)).toBeLessThanOrEqual(66_000)
    expect(nextDelayMs(up, cfg, 7)).toBe(66_000)
    expect(nextDelayMs(up, cfg, -7)).toBe(54_000)
    for (let i = 0; i <= 100; i++) {
      const d = nextDelayMs(downAfter(2 + (i % 6)), cfg, i / 100)
      const base = baseDelayMs(downAfter(2 + (i % 6)), cfg)
      expect(d).toBeGreaterThanOrEqual(base * 0.9)
      expect(d).toBeLessThanOrEqual(base * 1.1)
    }
  })

  it('real schedules: jittered when healthy, slower but bounded when down, quick again to confirm recovery', async () => {
    let seed = 42
    const random = () => {
      seed = (seed * 1664525 + 1013904223) % 2 ** 32
      return seed / 2 ** 32
    }
    const r = rig({ random, startupSpreadMs: 5000 })
    r.probe.set('films', (call) => (call >= 3 && call < 14 ? refused : ok()))
    r.scheduler.sync([spec('films'), spec('photos')])
    r.scheduler.start()
    await r.run(90 * MINUTE)

    const gaps = (app: string) => {
      const t = r.probe.times(app)
      return t.slice(1).map((at, i) => at - t[i])
    }
    // The first check lands inside the start-up spread, not all at the first instant.
    expect(r.probe.times('photos')[0] - T0).toBeLessThanOrEqual(5000)
    // Healthy: every gap within the jitter band (plus one tick of timer granularity).
    const healthy = gaps('photos')
    expect(healthy.length).toBeGreaterThan(70)
    expect(Math.min(...healthy)).toBeGreaterThanOrEqual(54_000)
    expect(Math.max(...healthy)).toBeLessThanOrEqual(67_000)
    expect(new Set(healthy).size).toBeGreaterThan(3)

    const films = gaps('films')
    // Calls 3 and 4 fail and confirm the outage; from then on the wait grows and is capped.
    const duringOutage = films.slice(4, 13)
    expect(Math.max(...duringOutage)).toBeGreaterThan(200_000)
    expect(Math.max(...films)).toBeLessThanOrEqual(240_000 * 1.1 + 1000)
    // Call 14 is the first success: the confirming check follows at the normal pace.
    expect(films[14]).toBeLessThanOrEqual(67_000)
    expect(r.scheduler.state('home', 'films')?.state).toBe('up')
    expect(r.repo.listIncidents()).toHaveLength(1)
  })
})

describe('health scheduler: retention', () => {
  it('keeps a bounded number of samples per check and prunes old events, never an open incident', async () => {
    const r = rig({
      pruneIntervalMs: 5 * MINUTE,
      retention: { maxSamplesPerCheck: 20, maxSampleAgeMs: HOUR, maxEventAgeMs: 2 * HOUR, maxIncidentAgeMs: HOUR },
    })
    r.probe.set('films', [ok(), refused, refused, ok(), ok()]).set('photos', [ok(), refused])
    r.scheduler.sync([spec('films'), spec('photos'), spec('notes', { config: { intervalSec: 1800 } })])
    r.scheduler.start()
    await r.run(30 * MINUTE)
    expect(r.repo.listIncidents()).toHaveLength(2)
    expect(r.repo.listEvents({ limit: 100 }).length).toBeGreaterThanOrEqual(7)
    const firstEventId = r.repo.listEvents({ limit: 1 })[0].id

    await r.run(4 * HOUR)
    // Bounded by count: at most the limit plus what arrives between two prunes.
    expect(r.repo.listSamples('home', 'films').length).toBeLessThanOrEqual(20 + 5)
    // Bounded by age: the half-hourly check has far fewer than 20, and none older than an hour.
    const notes = r.repo.listSamples('home', 'notes')
    expect(notes.length).toBeLessThanOrEqual(3)
    expect(notes.every((s) => Date.parse(s.at) >= r.clock.now() - HOUR - 5 * MINUTE)).toBe(true)
    // The early events are gone, and ids are not reused.
    expect(r.repo.listEvents({ limit: 100 })).toEqual([])
    expect(r.repo.latestEventId()).toBeGreaterThanOrEqual(firstEventId + 6)
    const fresh = r.repo.appendEvents([
      {
        ...{ at: new Date(r.clock.now()).toISOString(), layoutId: 'home', appId: 'x', type: 'stale' as const },
        from: 'up',
        to: 'stale',
        reason: null,
        incidentId: null,
        latencyMs: null,
      },
    ])
    expect(fresh[0].id).toBeGreaterThan(firstEventId + 6)
    // The recovered incident has aged out. The outage that is still going on has not.
    const left = r.repo.listIncidents()
    expect(left).toHaveLength(1)
    expect(left[0]).toMatchObject({ appId: 'photos', closedAt: null })
    expect(r.scheduler.state('home', 'photos')?.openIncidentId).toBe(left[0].id)
  })
})

describe('health scheduler: changes and stopping', () => {
  it('switching a check off makes it unmonitored, ends its incident and ignores the late answer', async () => {
    const r = rig()
    const gate = deferred<ProbeObservation>()
    r.probe.set('films', (call) => (call < 2 ? refused : gate.promise))
    r.scheduler.sync([spec('films')])
    r.scheduler.start()
    await r.run(1000 + MINUTE)
    expect(r.scheduler.state('home', 'films')?.state).toBe('down')
    r.clock.advance(MINUTE)
    expect(r.scheduler.status().inFlight).toBe(1)

    expect(r.scheduler.sync([spec('films', { enabled: false })])).toMatchObject({ disabled: 1 })
    gate.resolve(ok())
    await r.scheduler.whenIdle()
    expect(r.scheduler.state('home', 'films')).toMatchObject({ state: 'unmonitored', openIncidentId: null })
    expect(r.repo.listIncidents({ open: true })).toEqual([])
    expect(types(r)).toEqual(['check_enabled', 'warning', 'down', 'check_disabled'])
    expect(summaryOf(r)).toMatchObject({ overall: 'unknown', monitored: 0, unmonitored: 1, down: 0 })
    await r.run(5 * MINUTE)
    expect(r.probe.count('films')).toBe(3)
  })

  it('a changed destination starts over in checking', async () => {
    const r = rig()
    r.probe.set('films', refused)
    r.scheduler.sync([spec('films', { targetKey: 'target-1' })])
    r.scheduler.start()
    await r.run(3 * MINUTE)
    expect(r.scheduler.state('home', 'films')?.state).toBe('down')
    expect(r.scheduler.sync([spec('films', { targetKey: 'target-2' })])).toMatchObject({ reset: 1 })
    expect(r.scheduler.state('home', 'films')).toMatchObject({ state: 'checking', consecutiveFailures: 0 })
    expect(r.repo.listIncidents({ open: true })).toEqual([])
    expect(types(r).slice(-2)).toEqual(['check_disabled', 'check_enabled'])
  })

  it('a requested check runs at the next tick', async () => {
    const r = rig()
    r.scheduler.sync([spec('films'), spec('notes', { enabled: false })])
    r.scheduler.start()
    await r.run(10_000)
    expect(r.probe.count('films')).toBe(1)
    expect(r.scheduler.requestCheck('home', 'films')).toBe(true)
    expect(r.scheduler.requestCheck('home', 'notes')).toBe(false)
    expect(r.scheduler.requestCheck('home', 'nothing')).toBe(false)
    await r.run(1000)
    expect(r.probe.count('films')).toBe(2)
  })

  it('stop leaves no timer behind, cancels probes and drops their results', async () => {
    const r = rig()
    const gate = deferred<ProbeObservation>()
    let signal: AbortSignal | undefined
    const scheduler = r.restart({
      probe: (_s, options) => {
        signal = options.signal
        return gate.promise
      },
    })
    scheduler.sync([spec('films')])
    scheduler.start()
    expect(scheduler.status().inFlight).toBe(1)
    scheduler.stop()
    expect(r.clock.pending).toBe(0)
    expect(signal?.aborted).toBe(true)
    gate.resolve(refused)
    await scheduler.whenIdle()
    expect(scheduler.state('home', 'films')?.state).toBe('checking')
    r.clock.advance(HOUR)
    expect(r.clock.pending).toBe(0)
    expect(r.repo.listSamples('home', 'films')).toEqual([])
  })

  it('the manual clock runs timers in order and can freeze', () => {
    const clock = new ManualClock(0)
    const order: string[] = []
    clock.setTimeout(() => order.push('b'), 20)
    clock.setTimeout(() => {
      order.push('a')
      clock.setTimeout(() => order.push('c'), 15)
    }, 10)
    const cancelled = clock.setTimeout(() => order.push('never'), 5)
    clock.clearTimeout(cancelled)
    clock.jump(12)
    expect(order).toEqual([])
    clock.advance(20)
    expect(order).toEqual(['a', 'b', 'c'])
    expect(clock.now()).toBe(32)
  })
})
