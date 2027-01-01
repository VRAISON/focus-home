// Two people (or two tabs) editing the same layout: the second save is told, not silently applied.
import { describe, expect, it } from 'vitest'
import type { Profile } from '../shared/types.ts'
import { addViewer, claim, start } from './access-helpers.ts'

async function setup() {
  const built = await start()
  const owner = await claim(built.app, built.dataDir)
  const get = async (headers = owner, layout = 'home') =>
    (await built.app.inject({ url: `/api/state?profile=${layout}`, headers })).json()
  const put = (body: unknown, layout = 'home') =>
    built.app.inject({ method: 'PUT', url: `/api/profiles/${layout}`, headers: owner, payload: body as object })
  const first = await get()
  if (first.profile.id !== 'home') {
    await built.app.inject({ method: 'POST', url: '/api/profiles', headers: owner, payload: { name: 'Home' } })
  }
  return { ...built, owner, get, put }
}
const renamed = (p: Profile, name: string): Profile => ({ ...p, name })

describe('saving a layout that someone else changed meanwhile', () => {
  it('gives the owner the revision with the layout, and a new one after each real change', async () => {
    const { app, get, put } = await setup()
    const state = await get()
    expect(state.revision).toMatch(/^r\d+$/)
    const saved = await put({ ...renamed(state.profile, 'Home base'), baseRevision: state.revision })
    expect(saved.statusCode, saved.body).toBe(200)
    expect(saved.json().revision).toMatch(/^r\d+$/)
    expect(saved.json().revision).not.toBe(state.revision)
    expect(saved.json().profile.name).toBe('Home base')
    // `baseRevision` is not part of the layout and is not stored with it.
    expect(saved.json().profile).not.toHaveProperty('baseRevision')
    expect((await get()).profile).not.toHaveProperty('baseRevision')
    expect((await get()).revision).toBe(saved.json().revision)
    // Saving the same content again is not a change, so the revision stays.
    const same = await put({ ...saved.json().profile, baseRevision: saved.json().revision })
    expect(same.statusCode).toBe(200)
    expect(same.json().revision).toBe(saved.json().revision)
    await app.close()
  })

  it('two writers: the first save wins, the second gets 409 with the current layout and changes nothing', async () => {
    const { app, get, put, store } = await setup()
    const tabA = await get()
    const tabB = await get()
    expect(tabB.revision).toBe(tabA.revision)

    const a = await put({ ...renamed(tabA.profile, 'From tab A'), baseRevision: tabA.revision })
    expect(a.statusCode).toBe(200)
    const b = await put({ ...renamed(tabB.profile, 'From tab B'), baseRevision: tabB.revision })
    expect(b.statusCode).toBe(409)
    const refused = b.json()
    expect(refused.code).toBe('layout_changed')
    expect(refused.error).toContain('Nothing was saved')
    expect(refused.revision).toBe(a.json().revision)
    expect(refused.profile.name).toBe('From tab A')
    expect(Object.keys(refused).sort()).toEqual(['code', 'error', 'profile', 'revision'])
    expect(store.getProfile('home')!.name).toBe('From tab A')

    // With the revision from the refusal, tab B can save on top of what is there now.
    const retry = await put({ ...renamed(refused.profile, 'From tab B'), baseRevision: refused.revision })
    expect(retry.statusCode).toBe(200)
    expect(store.getProfile('home')!.name).toBe('From tab B')
    // A revision that never existed, or one of another layout, is refused the same way.
    for (const baseRevision of ['r0', 'r999999', 'nonsense', 12])
      expect((await put({ ...retry.json().profile, name: 'X', baseRevision })).statusCode, String(baseRevision)).toBe(
        409,
      )
    expect(store.getProfile('home')!.name).toBe('From tab B')
    await app.close()
  })

  it('a save without baseRevision works as before and always applies', async () => {
    const { app, owner, get, put, store } = await setup()
    const old = await get()
    expect((await put(renamed(old.profile, 'First'))).statusCode).toBe(200)
    // The layout moved on; a save that does not say where it started from still goes through.
    const blind = await put(renamed(old.profile, 'Second'))
    expect(blind.statusCode).toBe(200)
    expect(blind.json().revision).toMatch(/^r\d+$/)
    expect(store.getProfile('home')!.name).toBe('Second')
    expect((await put({ ...renamed(old.profile, 'Third'), baseRevision: null })).statusCode).toBe(200)
    // A new layout comes with its revision too.
    const made = await app.inject({ method: 'POST', url: '/api/profiles', headers: owner, payload: { name: 'Other' } })
    expect(made.json().revision).toMatch(/^r\d+$/)
    expect(made.json().revision).not.toBe(blind.json().revision)
    await app.close()
  })

  it('an unsafe link is still refused before anything else, and a refused save does not move the revision', async () => {
    const { app, get, put } = await setup()
    const state = await get()
    const apps = [
      { id: 'x', name: 'X', url: 'javascript:alert(1)', categoryId: state.profile.categories[0]?.id ?? 'c' },
    ]
    const bad = await put({ ...state.profile, apps, baseRevision: state.revision })
    expect(bad.statusCode).toBe(400)
    expect(bad.json().code).toBe('invalid_link')
    expect((await get()).revision).toBe(state.revision)
    await app.close()
  })

  it('viewers are scoped as before: no revision, no saving, and nothing of a layout they may not see', async () => {
    const { app, owner, get, store } = await setup()
    await app.inject({ method: 'POST', url: '/api/profiles', headers: owner, payload: { name: 'Private' } })
    const sam = await addViewer(app, owner, 'Sam', ['home'])
    const mine = await get(sam.headers)
    expect(mine.profile.id).toBe('home')
    expect(mine).not.toHaveProperty('revision')
    expect(mine.profiles.map((p: any) => p.id)).toEqual(['home'])
    // Asking for the other layout gives their own, as before, and still no revision.
    const other = await get(sam.headers, 'private')
    expect(other.profile.id).toBe('home')
    expect(other).not.toHaveProperty('revision')
    // A viewer cannot save, with or without a revision, and learns nothing from trying.
    const ownerState = await get()
    for (const layout of ['home', 'private'])
      for (const baseRevision of [undefined, ownerState.revision, 'r0']) {
        const res = await app.inject({
          method: 'PUT',
          url: `/api/profiles/${layout}`,
          headers: sam.headers,
          payload: { ...mine.profile, name: 'Mine now', baseRevision },
        })
        expect(res.statusCode).toBe(403)
        expect(res.json()).not.toHaveProperty('revision')
        expect(res.json()).not.toHaveProperty('profile')
      }
    expect(store.getProfile('home')!.name).not.toBe('Mine now')
    await app.close()
  })
})

describe('changing a health check from its own form', () => {
  const check = (app: any, owner: Record<string, string>, body: unknown) =>
    app.inject({ method: 'PUT', url: '/api/apps/films/check?profile=home', headers: owner, payload: body as any })

  it('answers with the revision before and after, so the editor can follow and its next save is no conflict', async () => {
    const { app, owner, get, put } = await setup()
    const first = await get()
    const films = { id: 'films', name: 'Films', url: 'https://films.home.example/', categoryId: 'media' }
    const saved = (await put({ ...first.profile, apps: [films], baseRevision: first.revision })).json()

    // Switching the check on changes the layout (the entry now says it is checked).
    const on = await check(app, owner, { enabled: true, intervalSec: 120 })
    expect(on.statusCode, on.body).toBe(200)
    expect(on.json().previousRevision).toBe(saved.revision)
    expect(on.json().revision).toMatch(/^r\d+$/)
    expect(on.json().revision).not.toBe(saved.revision)
    expect(on.json().health).toEqual({ enabled: true, intervalSec: 120 })
    expect((await get()).revision).toBe(on.json().revision)

    // An editor that held the layout at `previousRevision` takes `health` and `revision` from the
    // answer; its next save goes through and the check is still on.
    const mine: Profile = { ...saved.profile, apps: [{ ...films, health: on.json().health }] }
    const next = await put({ ...renamed(mine, 'Home base'), baseRevision: on.json().revision })
    expect(next.statusCode, next.body).toBe(200)
    expect(next.json().profile.apps[0].health).toEqual({ enabled: true, intervalSec: 120 })
    // One that did not follow is told, as for any other change made elsewhere.
    expect((await put({ ...renamed(mine, 'Other'), baseRevision: saved.revision })).statusCode).toBe(409)

    // Settings kept outside the layout do not change it: the revision stays.
    const before = (await get()).revision
    const outside = await check(app, owner, {
      expected: { statuses: [[200, 299]] },
      thresholds: { failuresToDown: 3 },
      staleFactor: 4,
    })
    expect(outside.statusCode, outside.body).toBe(200)
    expect(outside.json()).toMatchObject({ previousRevision: before, revision: before })
    // Nor does sending what is already there.
    const same = await check(app, owner, { enabled: true, intervalSec: 120 })
    expect(same.json()).toMatchObject({ previousRevision: before, revision: before })
    expect((await get()).revision).toBe(before)
    await app.close()
  })
})
