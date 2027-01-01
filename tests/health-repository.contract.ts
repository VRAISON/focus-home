// What every HealthRepository must do. The in-memory one is checked in
// health-repository.test.ts; the SQLite one should call `repositoryContract` with its own factory.
import { describe, expect, it } from 'vitest'
import { newCheckState } from '../server/health/engine.ts'
import type { HealthRepository } from '../server/health/repository.ts'
import type { HealthEventDraft, Incident, ObservationSample } from '../shared/health.ts'

const T0 = Date.parse('2027-01-01T00:00:00.000Z')
const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString()

const draft = (minute: number, layoutId: string, appId: string, type: HealthEventDraft['type'] = 'warning') =>
  ({
    at: at(minute),
    layoutId,
    appId,
    type,
    from: 'up',
    to: 'warning',
    reason: 'timeout',
    incidentId: null,
    latencyMs: null,
  }) satisfies HealthEventDraft

const sample = (minute: number, appId = 'films', okay = true): ObservationSample => ({
  layoutId: 'home',
  appId,
  at: at(minute),
  ok: okay,
  latencyMs: okay ? 20 + minute : null,
  statusCode: okay ? 200 : null,
  reason: okay ? null : 'refused',
})

const incident = (id: string, layoutId: string, start: number, end: number | null): Incident => ({
  id,
  layoutId,
  appId: 'films',
  startedAt: at(start),
  confirmedAt: at(start + 1),
  recoveredAt: end === null ? null : at(end),
  closedAt: end === null ? null : at(end + 1),
  downtimeMs: end === null ? null : (end - start) * 60_000,
  reason: 'refused',
})

const KEEP_ALL = {
  maxSampleAgeMs: 1e15,
  maxSamplesPerCheck: 1e9,
  maxEventAgeMs: 1e15,
  maxEvents: 1e9,
  maxIncidentAgeMs: 1e15,
}

export function repositoryContract(name: string, make: () => HealthRepository) {
  describe(`health repository contract: ${name}`, () => {
    it('stores one state per check and replaces it on save', () => {
      const repo = make()
      const a = newCheckState({ layoutId: 'home', appId: 'films' }, 'FOCUS on test-box', T0)
      repo.saveCheckState(a)
      repo.saveCheckState({ ...a, state: 'up', lastCheckedAt: at(1), lastLatencyMs: 12 })
      repo.saveCheckState(newCheckState({ layoutId: 'guests', appId: 'films' }, 'FOCUS on test-box', T0))
      const loaded = repo.loadCheckStates()
      expect(loaded).toHaveLength(2)
      expect(loaded.find((s) => s.layoutId === 'home')).toEqual({
        ...a,
        state: 'up',
        lastCheckedAt: at(1),
        lastLatencyMs: 12,
      })
      repo.deleteCheckState('home', 'films')
      expect(repo.loadCheckStates().map((s) => s.layoutId)).toEqual(['guests'])
    })

    it('gives events growing ids and filters by cursor, time, layout and application', () => {
      const repo = make()
      expect(repo.latestEventId()).toBe(0)
      const first = repo.appendEvents([draft(1, 'home', 'films'), draft(2, 'guests', 'films')])
      const second = repo.appendEvents([draft(3, 'home', 'photos', 'cleared')])
      const ids = [...first, ...second].map((e) => e.id)
      expect(ids).toEqual([...ids].sort((x, y) => x - y))
      expect(new Set(ids).size).toBe(3)
      expect(repo.latestEventId()).toBe(ids[2])
      expect(first[0]).toEqual({ ...draft(1, 'home', 'films'), id: ids[0] })

      expect(repo.listEvents({ limit: 10 }).map((e) => e.id)).toEqual(ids)
      expect(repo.listEvents({ limit: 10, order: 'desc' }).map((e) => e.id)).toEqual([...ids].reverse())
      expect(repo.listEvents({ limit: 2 }).map((e) => e.id)).toEqual(ids.slice(0, 2))
      expect(repo.listEvents({ limit: 1, order: 'desc' }).map((e) => e.id)).toEqual([ids[2]])
      expect(repo.listEvents({ afterId: ids[0], limit: 10 }).map((e) => e.id)).toEqual(ids.slice(1))
      expect(repo.listEvents({ since: at(2), limit: 10 }).map((e) => e.id)).toEqual(ids.slice(1))
      expect(repo.listEvents({ layoutIds: ['home'], limit: 10 }).map((e) => e.id)).toEqual([ids[0], ids[2]])
      expect(repo.listEvents({ layoutIds: null, limit: 10 })).toHaveLength(3)
      expect(repo.listEvents({ layoutIds: [], limit: 10 })).toEqual([])
      expect(repo.listEvents({ appId: 'photos', limit: 10 }).map((e) => e.id)).toEqual([ids[2]])
      expect(repo.listEvents({ limit: 0 })).toEqual([])
    })

    it('never reuses an event id after pruning', () => {
      const repo = make()
      const [old] = repo.appendEvents([draft(0, 'home', 'films')])
      expect(repo.prune({ ...KEEP_ALL, maxEventAgeMs: 60_000 }, T0 + 3_600_000).events).toBe(1)
      expect(repo.listEvents({ limit: 10 })).toEqual([])
      expect(repo.latestEventId()).toBe(old.id)
      expect(repo.appendEvents([draft(61, 'home', 'films')])[0].id).toBeGreaterThan(old.id)
    })

    it('lists samples oldest first, by window, keeping the newest under a limit', () => {
      const repo = make()
      for (let m = 0; m < 6; m++) repo.appendSample(sample(m, 'films', m !== 3))
      repo.appendSample(sample(2, 'photos'))
      expect(repo.listSamples('home', 'films').map((s) => s.at)).toEqual([0, 1, 2, 3, 4, 5].map(at))
      expect(repo.listSamples('home', 'films')[3]).toEqual(sample(3, 'films', false))
      expect(repo.listSamples('home', 'films', { limit: 2 }).map((s) => s.at)).toEqual([at(4), at(5)])
      expect(repo.listSamples('home', 'films', { from: at(1), to: at(4) }).map((s) => s.at)).toEqual([1, 2, 3].map(at))
      expect(repo.listSamples('home', 'films', { from: at(1), to: at(4), limit: 1 }).map((s) => s.at)).toEqual([at(3)])
      expect(repo.listSamples('home', 'photos')).toHaveLength(1)
      expect(repo.listSamples('guests', 'films')).toEqual([])
    })

    it('stores incidents by id and lists them newest first, open or ended, by layout', () => {
      const repo = make()
      repo.saveIncident(incident('a', 'home', 0, null))
      repo.saveIncident(incident('b', 'guests', 10, 20))
      repo.saveIncident(incident('c', 'home', 30, null))
      expect(repo.getIncident('a')).toEqual(incident('a', 'home', 0, null))
      expect(repo.getIncident('missing')).toBeNull()
      expect(repo.listIncidents().map((i) => i.id)).toEqual(['c', 'b', 'a'])
      expect(repo.listIncidents({ open: true }).map((i) => i.id)).toEqual(['c', 'a'])
      expect(repo.listIncidents({ open: false }).map((i) => i.id)).toEqual(['b'])
      expect(repo.listIncidents({ layoutIds: ['guests'] }).map((i) => i.id)).toEqual(['b'])
      expect(repo.listIncidents({ layoutIds: [] })).toEqual([])
      expect(repo.listIncidents({ limit: 1 }).map((i) => i.id)).toEqual(['c'])
      repo.saveIncident(incident('a', 'home', 0, 5))
      expect(repo.listIncidents({ open: true }).map((i) => i.id)).toEqual(['c'])
      expect(repo.getIncident('a')?.downtimeMs).toBe(5 * 60_000)
    })

    it('keeps a cursor per reader and small named values', () => {
      const repo = make()
      expect(repo.getCursor('owner')).toBe(0)
      repo.setCursor('owner', 7)
      repo.setCursor('tablet', 3)
      repo.setCursor('owner', 9)
      expect(repo.getCursor('owner')).toBe(9)
      expect(repo.getCursor('tablet')).toBe(3)
      expect(repo.getMeta('health.lastTickAt')).toBeNull()
      repo.setMeta('health.lastTickAt', at(1))
      repo.setMeta('health.lastTickAt', at(2))
      expect(repo.getMeta('health.lastTickAt')).toBe(at(2))
    })

    it('prunes by age and by count, and never an open incident or a check state', () => {
      const repo = make()
      repo.saveCheckState(newCheckState({ layoutId: 'home', appId: 'films' }, 'FOCUS on test-box', T0))
      for (let m = 0; m < 100; m++) repo.appendSample(sample(m))
      for (let m = 0; m < 5; m++) repo.appendSample(sample(m, 'photos'))
      repo.appendEvents(Array.from({ length: 50 }, (_, m) => draft(m, 'home', 'films')))
      repo.saveIncident(incident('open-old', 'home', 0, null))
      repo.saveIncident(incident('ended-old', 'home', 0, 5))
      repo.saveIncident(incident('ended-new', 'home', 90, 95))
      const now = T0 + 100 * 60_000

      const byAge = repo.prune(
        { ...KEEP_ALL, maxSampleAgeMs: 30 * 60_000, maxEventAgeMs: 70 * 60_000, maxIncidentAgeMs: 60 * 60_000 },
        now,
      )
      expect(byAge).toEqual({ samples: 70 + 5, events: 30, incidents: 1 })
      expect(repo.listSamples('home', 'films').map((s) => s.at)[0]).toBe(at(70))
      expect(repo.listSamples('home', 'photos')).toEqual([])
      expect(repo.listEvents({ limit: 100 })[0].at).toBe(at(30))
      expect(repo.listIncidents().map((i) => i.id)).toEqual(['ended-new', 'open-old'])

      const byCount = repo.prune({ ...KEEP_ALL, maxSamplesPerCheck: 10, maxEvents: 4 }, now)
      expect(byCount).toEqual({ samples: 20, events: 16, incidents: 0 })
      expect(repo.listSamples('home', 'films').map((s) => s.at)).toEqual(
        Array.from({ length: 10 }, (_, i) => at(90 + i)),
      )
      expect(repo.listEvents({ limit: 100 }).map((e) => e.at)).toEqual([46, 47, 48, 49].map(at))
      expect(repo.prune(KEEP_ALL, now)).toEqual({ samples: 0, events: 0, incidents: 0 })
      expect(repo.loadCheckStates()).toHaveLength(1)
    })

    it('a transaction returns what its body returns', () => {
      const repo = make()
      expect(
        repo.transaction(() => {
          repo.setMeta('k', 'v')
          return 42
        }),
      ).toBe(42)
      expect(repo.getMeta('k')).toBe('v')
    })

    it('hands out copies, so callers cannot change what is stored', () => {
      const repo = make()
      repo.saveCheckState(newCheckState({ layoutId: 'home', appId: 'films' }, 'FOCUS on test-box', T0))
      repo.loadCheckStates()[0].state = 'down'
      expect(repo.loadCheckStates()[0].state).toBe('unmonitored')
      repo.appendEvents([draft(1, 'home', 'films')])
      repo.listEvents({ limit: 1 })[0].appId = 'changed'
      expect(repo.listEvents({ limit: 1 })[0].appId).toBe('films')
    })
  })
}
