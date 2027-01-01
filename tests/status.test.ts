// What each person is told about health: a viewer gets the states, counts, outages and changes of
// the applications shown to them, and nothing that would reveal the rest. Also how the
// "since your last visit" cursor behaves. The probe is scripted; nothing is contacted.
import { describe, expect, it } from 'vitest'
import type { ProbeObservation } from '../server/health/index.ts'
import { addViewer } from './access-helpers.ts'
import { appEntry, claim, MINUTE, monitored, saveLayout } from './monitoring-helpers.ts'

const checked = { health: { enabled: true } }
const up: ProbeObservation = { kind: 'response', statusCode: 200, latencyMs: 20 }
const refused: ProbeObservation = { kind: 'failure', reason: 'refused' }

/** "family" (Sam may see it; one application in it is hidden) and "lab" (Sam may not). Both have an
 *  application with the id "router", which must never be mixed up. */
async function household() {
  const answers = new Map<string, ProbeObservation>()
  const m = await monitored({
    probe: async (spec) => answers.get(`${spec.layoutId}/${spec.appId}`) ?? up,
  })
  const owner = await claim(m.app, m.dataDir)
  await saveLayout(m.app, owner, 'family', 'Family', [
    appEntry('films', 'https://films.home.example/', checked),
    appEntry('music', 'https://music.home.example/', checked),
    appEntry('notes', 'https://notes.home.example/'),
    appEntry('cupboard', 'https://cupboard.home.example/', { ...checked, name: 'Secret cupboard', hidden: true }),
    appEntry('router', 'https://wifi.home.example/', { ...checked, name: 'Wi-Fi' }),
  ])
  await saveLayout(m.app, owner, 'lab', 'Lab', [
    appEntry('router', 'https://router.home.example/', { ...checked, name: 'Core router' }),
    appEntry('vault', 'https://vault.home.example/', { ...checked, name: 'Key store' }),
  ])
  const o = m.as(owner)
  const pending = (await o.get('/api/targets')).json().pending.map((p: any) => p.destination)
  const approved = await o.post('/api/targets', { destinations: pending })
  if (approved.statusCode !== 200) throw new Error(approved.body)
  const sam = await addViewer(m.app, owner, 'Sam', ['family'])
  m.health.start()
  await m.step(1000)
  return { ...m, owner, o, sam, s: m.as(sam.headers), answers }
}
const HIDDEN_WORDS = ['Lab', 'Core router', 'Key store', 'vault', 'Secret cupboard', 'cupboard', 'home.example']

describe('a viewer and health', () => {
  it('gets states and counts only for the applications shown to them', async () => {
    const h = await household()
    h.answers.set('lab/router', refused)
    h.answers.set('lab/vault', refused)
    h.answers.set('family/music', refused)
    await h.step(2 * MINUTE)

    const all = (await h.o.get('/api/status?profile=family')).json()
    expect(Object.keys(all.apps).sort()).toEqual(['cupboard', 'films', 'music', 'notes', 'router'])
    // A hidden application is never checked, for anyone.
    expect(all.apps.cupboard).toMatchObject({ state: 'unmonitored' })
    expect(all.summary).toMatchObject({ total: 5, monitored: 3, up: 2, down: 1, unmonitored: 2, overall: 'attention' })
    expect(all.apps.music).toMatchObject({ state: 'down', reason: 'refused', statusCode: null, needs: null })

    const mine = await h.s.get('/api/status?profile=family')
    const seen = mine.json()
    expect(Object.keys(seen.apps).sort()).toEqual(['films', 'music', 'notes', 'router'])
    expect(seen.summary).toMatchObject({ total: 4, monitored: 3, up: 2, down: 1, unmonitored: 1, overall: 'attention' })
    expect(seen.apps.music).toMatchObject({ state: 'down', reason: 'refused' })
    // The viewer's "router" is the one in their layout, which is fine; the lab's is down.
    expect(seen.apps.router.state).toBe('up')
    for (const field of ['statusCode', 'needs', 'code', 'error']) expect(seen.apps.music).not.toHaveProperty(field)
    for (const word of HIDDEN_WORDS) expect(mine.body, word).not.toContain(word)

    // A layout that is not theirs answers exactly like one that does not exist.
    const lab = (await h.s.get('/api/status?profile=lab')).json()
    const none = (await h.s.get('/api/status?profile=no-such-layout')).json()
    expect(lab.apps).toEqual({})
    expect(lab.summary).toMatchObject({ total: 0, monitored: 0, down: 0, overall: 'unknown' })
    expect({ ...lab.summary, at: 0 }).toEqual({ ...none.summary, at: 0 })
    expect((await h.o.get('/api/status?profile=lab')).json().summary).toMatchObject({ total: 2, down: 2 })
    await h.app.close()
  })

  it('gets changes, outages and history only for what they can see, with counts that match', async () => {
    const h = await household()
    h.answers.set('lab/router', refused)
    h.answers.set('lab/vault', refused)
    h.answers.set('family/music', refused)
    await h.step(2 * MINUTE)
    h.answers.set('family/music', up)
    h.answers.set('lab/vault', up)
    await h.step(30 * MINUTE)

    const everything = (await h.o.get('/api/health/changes')).json()
    expect(everything.currentIncidents.map((i: any) => `${i.layoutId}/${i.appId}`)).toEqual(['lab/router'])
    expect(everything.recoveries.map((i: any) => `${i.layoutId}/${i.appId}`).sort()).toEqual([
      'family/music',
      'lab/vault',
    ])
    expect(
      everything.names['lab:router'] ?? everything.names[Object.keys(everything.names).find((k) => k.includes('lab'))!],
    ).toBeTruthy()

    const res = await h.s.get('/api/health/changes')
    const mine = res.json()
    expect(mine.currentIncidents).toEqual([])
    expect(mine.recoveries.map((i: any) => `${i.layoutId}/${i.appId}`)).toEqual(['family/music'])
    expect(mine.events.length).toBeGreaterThan(0)
    expect(mine.events.every((e: any) => e.layoutId === 'family' && e.appId !== 'cupboard')).toBe(true)
    expect(mine.unread).toBe(mine.events.length)
    expect(mine.unread).toBeLessThan(everything.unread)
    expect(mine.summary).toMatchObject({ total: 4, monitored: 3, up: 3, down: 0, overall: 'ok' })
    expect(Object.values(mine.names)).toEqual(expect.arrayContaining([{ app: 'Music', layout: 'Family' }]))
    for (const word of HIDDEN_WORDS) expect(res.body, word).not.toContain(word)
    // Asking for a layout that is not theirs gives an empty answer, not an error that confirms it.
    const lab = await h.s.get('/api/health/changes?profile=lab')
    expect(lab.statusCode).toBe(200)
    expect(lab.json()).toMatchObject({ events: [], currentIncidents: [], recoveries: [], unread: 0, names: {} })
    expect(lab.json().summary.total).toBe(0)

    // History: theirs is there; a hidden one, another layout's and a made-up one all look the same.
    const music = await h.s.get('/api/apps/music/history?profile=family')
    expect(music.statusCode).toBe(200)
    expect(music.json().incidents).toHaveLength(1)
    expect(music.json().state).not.toHaveProperty('statusCode')
    const answers = await Promise.all([
      h.s.get('/api/apps/cupboard/history?profile=family'),
      h.s.get('/api/apps/vault/history?profile=lab'),
      h.s.get('/api/apps/router/history?profile=lab'),
      h.s.get('/api/apps/no-such-app/history?profile=family'),
    ])
    for (const a of answers) {
      expect(a.statusCode).toBe(404)
      expect(a.body).toBe(answers[3].body)
    }
    // With no layout named it is their own: the family's router, never the lab's.
    const router = (await h.s.get('/api/apps/router/history')).json()
    expect(router.history).toMatchObject({ layoutId: 'family', failed: 0 })
    expect(router.incidents).toEqual([])
    await h.app.close()
  })
})

describe('since your last visit', () => {
  it('reading changes nothing; acknowledging moves one person forward and never back', async () => {
    const h = await household()
    h.answers.set('family/music', refused)
    h.answers.set('lab/router', refused)
    await h.step(2 * MINUTE)

    const first = (await h.s.get('/api/health/changes')).json()
    const again = (await h.s.get('/api/health/changes')).json()
    expect(first.cursor).toBe(0)
    expect(first.unread).toBeGreaterThan(0)
    expect(again.events).toEqual(first.events)
    expect(again.unread).toBe(first.unread)

    // A cursor is needed; a viewer may acknowledge although they can change nothing else.
    expect((await h.s.post('/api/health/ack', {})).statusCode).toBe(400)
    const ack = await h.s.post('/api/health/ack', { cursor: first.ackCursor })
    expect(ack.statusCode).toBe(200)
    expect(ack.json()).toEqual({ cursor: first.ackCursor })
    const read = (await h.s.get('/api/health/changes')).json()
    expect(read).toMatchObject({ cursor: first.ackCursor, unread: 0, events: [] })
    // What is still wrong stays on the page after it was read.
    expect(read.currentIncidents.map((i: any) => i.appId)).toEqual(['music'])

    // The owner has a cursor of their own and still sees everything as unread.
    const owner = (await h.o.get('/api/health/changes')).json()
    expect(owner.cursor).toBe(0)
    expect(owner.unread).toBeGreaterThan(first.unread)

    // Going backwards is ignored. Going past what they could have seen stops at what they can see,
    // so the number tells them nothing about other layouts.
    expect((await h.s.post('/api/health/ack', { cursor: 1 })).json()).toEqual({ cursor: first.ackCursor })
    const far = (await h.s.post('/api/health/ack', { cursor: 1_000_000 })).json()
    expect(far.cursor).toBe(first.ackCursor)
    expect(far.cursor).toBeLessThan(owner.ackCursor)
    expect((await h.o.post('/api/health/ack', { cursor: 1_000_000 })).json()).toEqual({ cursor: owner.ackCursor })

    // New events appear after the cursor, for the person who has not seen them.
    h.answers.set('family/music', up)
    await h.step(30 * MINUTE)
    const later = (await h.s.get('/api/health/changes')).json()
    expect(later.cursor).toBe(first.ackCursor)
    expect(later.events.map((e: any) => e.type)).toEqual(['recovered'])
    expect(later.recoveries).toHaveLength(1)
    expect(later.events.every((e: any) => e.id > first.ackCursor)).toBe(true)
    await h.app.close()
  })

  it('needs a sign-in, and keeps a second session of the same person in step', async () => {
    const h = await household()
    h.answers.set('family/films', refused)
    await h.step(2 * MINUTE)
    expect((await h.app.inject({ url: '/api/health/changes' })).statusCode).toBe(401)
    expect((await h.app.inject({ url: '/api/apps/films/history' })).statusCode).toBe(401)
    const other = await h.app.inject({
      method: 'POST',
      url: '/api/login',
      headers: { 'x-focus': '1', 'content-type': 'application/json' },
      payload: { name: 'Sam', password: h.sam.password },
    })
    const second = h.as({
      'x-focus': '1',
      'content-type': 'application/json',
      cookie: String(other.headers['set-cookie']).split(';')[0],
    })
    const a = (await h.s.get('/api/health/changes')).json()
    await second.post('/api/health/ack', { cursor: a.ackCursor })
    expect((await h.s.get('/api/health/changes')).json().unread).toBe(0)
    await h.app.close()
  })
})
