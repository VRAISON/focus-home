import { describe, expect, it } from 'vitest'
import {
  classify,
  disableCheck,
  enableCheck,
  type IncidentChange,
  incidentId,
  newCheckState,
  type Observation,
  reduce,
  withStaleness,
} from '../server/health/engine.ts'
import {
  type CheckConfig,
  type CheckState,
  type HealthEventDraft,
  resolveCheckConfig,
  statusAccepted,
  toHealthReason,
} from '../shared/health.ts'
import { MINUTE, OBSERVER, T0 } from './health-helpers.ts'

const cfg = resolveCheckConfig()
const ok: Observation = { kind: 'response', statusCode: 200, latencyMs: 20 }
const fail: Observation = { kind: 'failure', reason: 'refused' }
const at = (minutes: number) => new Date(T0 + minutes * MINUTE).toISOString()

function started(config: CheckConfig = cfg): CheckState {
  return enableCheck(newCheckState({ layoutId: 'home', appId: 'films' }, OBSERVER, T0), config, T0).state
}

/** Feeds one observation per minute, starting one minute after T0. */
function play(state: CheckState, steps: (Observation | null)[], config: CheckConfig = cfg, firstMinute = 1) {
  const events: HealthEventDraft[] = []
  const incidents: IncidentChange[] = []
  const states: CheckState[] = []
  let current = state
  steps.forEach((step, i) => {
    const r = reduce(current, step, config, T0 + (firstMinute + i) * MINUTE)
    current = r.state
    states.push(current)
    events.push(...r.events)
    incidents.push(...r.incidents)
  })
  return { state: current, states, events, incidents }
}

describe('health engine: starting', () => {
  it('a new application is unmonitored and a switched-on check starts in checking', () => {
    const idle = newCheckState({ layoutId: 'home', appId: 'films' }, OBSERVER, T0)
    expect(idle.state).toBe('unmonitored')
    const on = enableCheck(idle, cfg, T0)
    expect(on.state.state).toBe('checking')
    expect(on.state.lastCheckedAt).toBeNull()
    expect(on.state.lastOkAt).toBeNull()
    expect(on.state.lastLatencyMs).toBeNull()
    expect(on.state.observer).toBe(OBSERVER)
    expect(on.events.map((e) => e.type)).toEqual(['check_enabled'])
  })

  it('the first success moves checking to up without an event', () => {
    const r = play(started(), [ok])
    expect(r.state.state).toBe('up')
    expect(r.state.lastCheckedAt).toBe(at(1))
    expect(r.state.lastOkAt).toBe(at(1))
    expect(r.state.lastLatencyMs).toBe(20)
    expect(r.events).toEqual([])
  })

  it('does not mutate the state it is given', () => {
    const before = started()
    const copy = structuredClone(before)
    reduce(before, fail, cfg, T0 + MINUTE)
    expect(before).toEqual(copy)
  })
})

describe('health engine: warning, down and recovery', () => {
  it('one failure is a warning and a success clears it', () => {
    const r = play(started(), [ok, fail, ok])
    expect(r.states.map((s) => s.state)).toEqual(['up', 'warning', 'up'])
    expect(r.events.map((e) => e.type)).toEqual(['warning', 'cleared'])
    expect(r.events[0].reason).toBe('refused')
    expect(r.incidents).toEqual([])
    expect(r.state.reason).toBeNull()
    expect(r.state.openIncidentId).toBeNull()
  })

  it('two failures in a row are down; one success is not a recovery; two are', () => {
    const r = play(started(), [ok, fail, fail, ok, ok])
    expect(r.states.map((s) => s.state)).toEqual(['up', 'warning', 'down', 'down', 'up'])
    expect(r.events.map((e) => e.type)).toEqual(['warning', 'down', 'recovered'])

    const afterFirstSuccess = r.states[3]
    expect(afterFirstSuccess.openIncidentId).not.toBeNull()
    expect(afterFirstSuccess.consecutiveSuccesses).toBe(1)
    expect(afterFirstSuccess.reason).toBe('refused')

    const id = incidentId('home', 'films', at(2))
    expect(r.incidents).toEqual([
      {
        type: 'opened',
        incident: {
          id,
          layoutId: 'home',
          appId: 'films',
          startedAt: at(2),
          confirmedAt: at(3),
          recoveredAt: null,
          closedAt: null,
          downtimeMs: null,
          reason: 'refused',
        },
      },
      {
        type: 'closed',
        incidentId: id,
        layoutId: 'home',
        appId: 'films',
        startedAt: at(2),
        recoveredAt: at(4),
        closedAt: at(5),
        downtimeMs: 2 * MINUTE,
      },
    ])
    expect(r.events[1].incidentId).toBe(id)
    expect(r.events[2].incidentId).toBe(id)
    expect(r.state.openIncidentId).toBeNull()
    expect(r.state.since).toBe(at(5))
  })

  it('flapping while down keeps one incident and adds no events', () => {
    const r = play(started(), [fail, fail, ok, fail, ok, fail, fail, ok, fail, ok, ok])
    expect(r.incidents.filter((i) => i.type === 'opened')).toHaveLength(1)
    expect(r.incidents.filter((i) => i.type === 'closed')).toHaveLength(1)
    expect(r.events.map((e) => e.type)).toEqual(['warning', 'down', 'recovered'])
    expect(r.states.slice(1, 10).every((s) => s.state === 'down')).toBe(true)
    const opened = r.incidents[0]
    const closed = r.incidents[1]
    if (opened.type !== 'opened' || closed.type !== 'closed') throw new Error('unexpected order')
    expect(closed.incidentId).toBe(opened.incident.id)
    // First failure at minute 1; the confirming run of successes began at minute 10.
    expect(closed.downtimeMs).toBe(9 * MINUTE)
  })

  it('a later outage is a new incident', () => {
    const r = play(started(), [fail, fail, ok, ok, fail, fail])
    const opened = r.incidents.filter((i) => i.type === 'opened')
    expect(opened).toHaveLength(2)
    expect(new Set(opened.map((i) => (i.type === 'opened' ? i.incident.id : ''))).size).toBe(2)
  })

  it('replaying the same failures gives the same incident id', () => {
    const a = play(started(), [fail, fail])
    const b = play(started(), [fail, fail])
    expect(a.state.openIncidentId).toBe(b.state.openIncidentId)
  })

  it('thresholds are configurable per check', () => {
    const patient = resolveCheckConfig({ thresholds: { failuresToWarn: 2, failuresToDown: 4, successesToRecover: 3 } })
    const r = play(started(patient), [ok, fail, fail, fail, fail, ok, ok, ok], patient)
    expect(r.states.map((s) => s.state)).toEqual(['up', 'up', 'warning', 'warning', 'down', 'down', 'down', 'up'])
    expect(r.events.map((e) => e.type)).toEqual(['warning', 'down', 'recovered'])

    const strict = resolveCheckConfig({ thresholds: { failuresToDown: 1, successesToRecover: 1 } })
    const s = play(started(strict), [fail, ok], strict)
    expect(s.states.map((x) => x.state)).toEqual(['down', 'up'])
    expect(strict.thresholds.failuresToWarn).toBe(1)
  })
})

describe('health engine: expected results', () => {
  it('a 401 is a failure by default and a success when the owner expects it', () => {
    const signIn: Observation = { kind: 'response', statusCode: 401, latencyMs: 30 }
    const byDefault = play(started(), [signIn])
    expect(byDefault.state.state).toBe('warning')
    expect(byDefault.state.reason).toBe('unexpected_status')
    expect(byDefault.state.lastStatusCode).toBe(401)

    const expecting = resolveCheckConfig({ expected: { statuses: [[200, 399], 401, 403] } })
    const configured = play(started(expecting), [signIn, { ...signIn, statusCode: 403 }], expecting)
    expect(configured.state.state).toBe('up')
    expect(configured.state.reason).toBeNull()
    expect(configured.events).toEqual([])
    expect(statusAccepted(500, expecting.expected)).toBe(false)
  })

  it('a slow expected answer is up with a note, not a failure', () => {
    const slow: Observation = { kind: 'response', statusCode: 200, latencyMs: 4000 }
    const r = play(started(), [slow])
    expect(r.state.state).toBe('up')
    expect(r.state.latencyNote).toBe('slow')
    expect(r.state.consecutiveFailures).toBe(0)
    expect(classify(slow, resolveCheckConfig({ expected: { slowMs: null } })).slow).toBe(false)
  })

  it('reasons are limited to the controlled vocabulary', () => {
    const leaky = { kind: 'failure', reason: 'connect ECONNREFUSED 192.168.1.20:8443' } as unknown as Observation
    const r = play(started(), [leaky])
    expect(r.state.reason).toBe('error')
    expect(r.events[0].reason).toBe('error')
    expect(JSON.stringify(r)).not.toContain('192.168')
    expect(toHealthReason('tls')).toBe('tls')
    expect(toHealthReason({})).toBe('error')
  })

  it('settings fall back layer by layer and stay inside limits', () => {
    const c = resolveCheckConfig(
      { intervalSec: 1, thresholds: { failuresToWarn: 9 } },
      { timeoutMs: 999_999, thresholds: { failuresToDown: 3 }, expected: { statuses: [204] } },
    )
    expect(c.intervalSec).toBe(15)
    expect(c.timeoutMs).toBe(30_000)
    expect(c.thresholds).toEqual({ failuresToWarn: 3, failuresToDown: 3, successesToRecover: 2 })
    expect(c.expected.statuses).toEqual([204])
    expect(resolveCheckConfig({ expected: { statuses: ['x' as never, 99, [500, 200]] } }).expected.statuses).toEqual([
      [200, 399],
    ])
    expect(resolveCheckConfig().thresholds).toEqual({ failuresToWarn: 1, failuresToDown: 2, successesToRecover: 2 })
  })
})

describe('health engine: missing observations', () => {
  it('no observation changes nothing until the check is overdue, then it is stale', () => {
    const up = play(started(), [ok]).state
    const soon = reduce(up, null, cfg, T0 + 2 * MINUTE)
    expect(soon.changed).toBe(false)
    expect(soon.state).toBe(up)

    // Checked at minute 1, due at minute 2, stale two more intervals plus the timeout after that.
    const staleAt = T0 + 4 * MINUTE + cfg.timeoutMs
    expect(up.staleAt).toBe(new Date(staleAt).toISOString())
    expect(reduce(up, null, cfg, staleAt - 1).state.state).toBe('up')
    const late = reduce(up, null, cfg, staleAt)
    expect(late.state.state).toBe('stale')
    expect(late.state.lastKnownState).toBe('up')
    expect(late.state.lastCheckedAt).toBe(at(1))
    expect(late.state.lastOkAt).toBe(at(1))
    expect(late.state.consecutiveSuccesses).toBe(1)
    expect(late.state.consecutiveFailures).toBe(0)
    expect(late.events.map((e) => e.type)).toEqual(['stale'])
    expect(late.incidents).toEqual([])
  })

  it('a check that never gets a first result goes stale, never up', () => {
    const r = reduce(started(), null, cfg, T0 + 10 * MINUTE)
    expect(r.state.state).toBe('stale')
    expect(r.state.lastKnownState).toBe('checking')
    expect(r.state.lastCheckedAt).toBeNull()
  })

  it('a skipped attempt is not a success and not a failure', () => {
    const up = play(started(), [ok]).state
    const r = reduce(up, { kind: 'skipped', reason: 'not_approved' }, cfg, T0 + 2 * MINUTE)
    expect(r.state.state).toBe('up')
    expect(r.state.skipReason).toBe('not_approved')
    expect(r.state.consecutiveFailures).toBe(0)
    expect(r.state.consecutiveSuccesses).toBe(1)
    expect(r.state.lastCheckedAt).toBe(at(1))
    expect(r.state.staleAt).toBe(up.staleAt)
    expect(r.events).toEqual([])
  })

  it('the read-time view shows stale without changing what is stored', () => {
    const up = play(started(), [ok]).state
    expect(withStaleness(up, T0 + 2 * MINUTE)).toBe(up)
    const view = withStaleness(up, T0 + 60 * MINUTE)
    expect(view.state).toBe('stale')
    expect(view.since).toBe(up.staleAt)
    expect(up.state).toBe('up')
  })

  it('a result after stale resumes from the last known state', () => {
    const up = play(started(), [ok]).state
    const stale = reduce(up, null, cfg, T0 + 30 * MINUTE).state
    const good = reduce(stale, ok, cfg, T0 + 31 * MINUTE)
    expect(good.state.state).toBe('up')
    expect(good.state.lastKnownState).toBeNull()
    expect(good.events.map((e) => [e.type, e.from, e.to])).toEqual([['resumed', 'stale', 'up']])

    const bad = reduce(stale, fail, cfg, T0 + 31 * MINUTE)
    expect(bad.state.state).toBe('warning')
    expect(bad.events.map((e) => [e.type, e.from, e.to])).toEqual([
      ['resumed', 'stale', 'warning'],
      ['warning', 'up', 'warning'],
    ])
  })

  it('an outage that went stale keeps its incident until recovery is confirmed', () => {
    const down = play(started(), [fail, fail]).state
    const stale = reduce(down, null, cfg, T0 + 60 * MINUTE)
    expect(stale.state.state).toBe('stale')
    expect(stale.state.lastKnownState).toBe('down')
    expect(stale.state.openIncidentId).toBe(down.openIncidentId)
    expect(stale.incidents).toEqual([])
    const r = play(stale.state, [ok, ok], cfg, 61)
    expect(r.states.map((s) => s.state)).toEqual(['down', 'up'])
    expect(r.incidents).toHaveLength(1)
    expect(r.incidents[0].type).toBe('closed')
    expect(r.events.map((e) => e.type)).toEqual(['resumed', 'recovered'])
  })
})

describe('health engine: switching checks off', () => {
  it('a disabled check is unmonitored and ignores late results', () => {
    const up = play(started(), [ok]).state
    const off = disableCheck(up, T0 + 2 * MINUTE)
    expect(off.state.state).toBe('unmonitored')
    expect(off.state.nextDueAt).toBeNull()
    expect(off.state.staleAt).toBeNull()
    expect(off.events.map((e) => e.type)).toEqual(['check_disabled'])
    const late = reduce(off.state, fail, cfg, T0 + 3 * MINUTE)
    expect(late.changed).toBe(false)
    expect(late.state).toBe(off.state)
    expect(reduce(off.state, null, cfg, T0 + 999 * MINUTE).state.state).toBe('unmonitored')
  })

  it('switching off during an outage ends the incident without claiming a recovery', () => {
    const down = play(started(), [fail, fail]).state
    const off = disableCheck(down, T0 + 5 * MINUTE, 'not_approved')
    expect(off.state.reason).toBe('not_approved')
    expect(off.incidents).toEqual([
      {
        type: 'closed',
        incidentId: down.openIncidentId,
        layoutId: 'home',
        appId: 'films',
        startedAt: at(1),
        recoveredAt: null,
        closedAt: at(5),
        downtimeMs: null,
      },
    ])
  })

  it('switching back on starts again in checking with no counters carried over', () => {
    const down = play(started(), [fail, fail]).state
    const on = enableCheck(disableCheck(down, T0 + 5 * MINUTE).state, cfg, T0 + 6 * MINUTE)
    expect(on.state.state).toBe('checking')
    expect(on.state.consecutiveFailures).toBe(0)
    expect(on.state.openIncidentId).toBeNull()
    expect(on.state.lastCheckedAt).toBe(at(2))
  })
})
