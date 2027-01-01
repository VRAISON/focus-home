// Who may see what: nothing without a sign-in, and a viewer only their own layouts, on every
// surface that carries data (state, status, metrics, weather, uploaded images, export, counts).
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { PUBLIC_ROUTES } from '../server/auth/access.ts'
import { DEFAULT_SETTINGS, emptyProfile } from '../shared/defaults.ts'
import { validateLaunchLink } from '../shared/launch.ts'
import type { Profile } from '../shared/types.ts'
import { addViewer, claim, cookieOf, del, H, OWNER_PASSWORD, signIn, start } from './access-helpers.ts'

const svg = (colour: string) =>
  Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="${colour}"/></svg>`,
  ).toString('base64')

/** Two layouts: "family", which the viewer may see, and "lab", which they may not. */
async function household() {
  const built = await start()
  const { app, dataDir } = built
  const owner = await claim(app, dataDir)
  const upload = async (colour: string) =>
    (
      await app.inject({
        method: 'POST',
        url: '/api/icons',
        headers: owner,
        payload: { data: svg(colour), mime: 'image/svg+xml' },
      })
    ).json().icon as string
  const icons = { films: await upload('#aa0000'), router: await upload('#00aa00'), cupboard: await upload('#0000aa') }
  const layout = async (id: string, name: string, fill: (p: Profile) => void) => {
    const made = await app.inject({ method: 'POST', url: '/api/profiles', headers: owner, payload: { name } })
    expect(made.json().profile.id).toBe(id)
    const p = emptyProfile(id, name)
    fill(p)
    const saved = await app.inject({ method: 'PUT', url: `/api/profiles/${id}`, headers: owner, payload: p })
    expect(saved.statusCode).toBe(200)
  }
  await layout('family', 'Family', (p) => {
    p.apps = [
      {
        id: 'films',
        name: 'Films',
        url: 'https://films.home.example',
        categoryId: 'media',
        icon: icons.films,
        favorite: true,
        health: { enabled: true, url: 'http://192.168.50.10:8096/health', timeoutMs: 900 },
        metric: { integration: 'host', key: 'cpu' },
      },
      { id: 'notes', name: 'Notes', url: 'https://notes.home.example', categoryId: 'media' },
      {
        id: 'cupboard',
        name: 'Hidden cupboard',
        url: 'https://cupboard.home.example',
        categoryId: 'media',
        icon: icons.cupboard,
        hidden: true,
        health: { enabled: true },
      },
    ]
    p.widgets = [{ id: 'w1', kind: 'stat', title: 'Processor', metric: { integration: 'host', key: 'cpu' } }]
  })
  await layout('lab', 'Lab', (p) => {
    p.apps = [
      {
        id: 'router',
        name: 'Router',
        url: 'https://router.home.example',
        categoryId: 'network',
        icon: icons.router,
        health: { enabled: true },
      },
    ]
    p.settings.weather = { enabled: true, label: 'Lab', latitude: 1, longitude: 2, unit: 'C' }
  })
  const sam = await addViewer(app, owner, 'Sam', ['family'])
  const get = (url: string, headers: Record<string, string>) => app.inject({ url, headers })
  return { ...built, owner, sam, icons, get }
}
const fileOf = (icon: string) => icon.slice('file:'.length)

describe('without a sign-in', () => {
  it('every route answers 401 except liveness, session state, setup and sign-in', async () => {
    const { app, apiRoutes, dataDir } = await start()
    await claim(app, dataDir)
    expect(apiRoutes.length).toBeGreaterThan(25)
    const open = apiRoutes
      .filter((r) => r.access === 'public' && r.method !== 'HEAD')
      .map((r) => `${r.method} ${r.url}`)
    expect(open.sort()).toEqual([...PUBLIC_ROUTES].sort())
    // The assistant API checks a credential of its own ("custom"). It is the only such group, and
    // it is covered by the loop below: without a credential it answers 401 in its own error shape.
    const custom = apiRoutes.filter((r) => r.access === 'custom')
    expect(custom.length).toBeGreaterThan(0)
    expect(custom.every((r) => r.url.startsWith('/api/assistant/v1/'))).toBe(true)
    for (const route of apiRoutes) {
      if (route.access === 'public') continue
      const url = route.url.replace(/:[A-Za-z]+/g, 'x').replace(/\*$/, 'x')
      const res = await app.inject({
        method: route.method as any,
        url,
        headers: route.method === 'GET' || route.method === 'HEAD' ? {} : H,
        payload: route.method === 'GET' || route.method === 'HEAD' || route.method === 'DELETE' ? undefined : {},
      })
      expect(res.statusCode, `${route.method} ${route.url}`).toBe(401)
      if (route.access === 'custom') {
        if (route.method !== 'HEAD') expect(res.json().error?.code, `${route.method} ${route.url}`).toBe('unauthorized')
      } else if (route.method !== 'HEAD') expect(res.json().code, `${route.method} ${route.url}`).toBe('not_signed_in')
      expect(res.headers['cache-control']).toBe('no-store')
    }
    // An address that is not a route gives nothing away either.
    expect([401, 404]).toContain((await app.inject({ url: '/api/does-not-exist' })).statusCode)
    expect([401, 404]).toContain((await app.inject({ url: '/api/state/../state' })).statusCode)
    await app.close()
  })

  it('a new installation does not search the web until someone switches that on', async () => {
    expect(DEFAULT_SETTINGS.search.web).toBe(false)
    const { app, dataDir } = await start()
    const owner = await claim(app, dataDir)
    const state = (await app.inject({ url: '/api/state', headers: owner })).json()
    expect(state.profile.settings.search.web).toBe(false)
    expect(state.profile.settings.search).not.toHaveProperty('optedIn')
    const made = await app.inject({
      method: 'POST',
      url: '/api/profiles',
      headers: owner,
      payload: { name: 'Upstairs' },
    })
    expect(made.json().profile.settings.search.web).toBe(false)
    await app.close()
  })

  it('tells the signed-in owner, and nobody else, which kinds of link a tile may open', async () => {
    const plain = await household()
    expect((await plain.get('/api/session', plain.owner)).json().linkSchemes).toEqual(['http', 'https'])
    expect((await plain.get('/api/session', plain.sam.headers)).json()).not.toHaveProperty('linkSchemes')
    expect((await plain.get('/api/session', {})).json()).not.toHaveProperty('linkSchemes')
    await plain.app.close()

    // With FOCUS_LINK_SCHEMES=ssh,VNC:,javascript the list is what the server will accept: the two
    // extra kinds, and never one that can run code, whatever was configured.
    const { app, dataDir } = await start({ linkSchemes: ['ssh', 'VNC:', 'javascript', 'ssh'] })
    const owner = await claim(app, dataDir)
    const schemes: string[] = (await app.inject({ url: '/api/session', headers: owner })).json().linkSchemes
    expect(schemes).toEqual(['http', 'https', 'ssh', 'vnc'])
    for (const scheme of [...schemes, 'javascript', 'file', 'smb'])
      expect(
        validateLaunchLink(`${scheme}://nas.home.example/x`, { extraSchemes: ['ssh', 'VNC:', 'javascript'] }).ok,
        scheme,
      ).toBe(schemes.includes(scheme))
    // The sign-in answer carries it too, so the form has it from the first page.
    const login = await app.inject({
      method: 'POST',
      url: '/api/login',
      headers: H,
      payload: { password: OWNER_PASSWORD },
    })
    expect(login.json().linkSchemes).toEqual(['http', 'https', 'ssh', 'vnc'])
    await app.close()
  })

  it('the public answers carry no names, layouts or counts', async () => {
    const { app, get } = await household()
    const session = await get('/api/session', {})
    expect(Object.keys(session.json()).sort()).toEqual(
      ['admin', 'claimed', 'configured', 'cookieMode', 'passwordMinLength', 'role', 'state', 'version'].sort(),
    )
    for (const word of ['Sam', 'Family', 'Lab', 'films', 'home.example']) expect(session.body).not.toContain(word)
    expect((await get('/api/health', {})).json()).toEqual({ ok: true })
    const refused = await app.inject({ method: 'POST', url: '/api/login', headers: H, payload: { name: 'Sam' } })
    for (const word of ['Sam', 'Family', 'Lab']) expect(refused.body).not.toContain(word)
    await app.close()
  })
})

describe('a viewer', () => {
  it('is refused by every route that is not explicitly open to viewers, and can change nothing', async () => {
    const { app, apiRoutes, sam } = await household()
    const allowed: string[] = []
    for (const route of apiRoutes) {
      if (route.access === 'public' || route.method === 'HEAD') continue
      const reads = route.method === 'GET'
      if (route.access === 'session' && (reads || route.viewerWrites)) {
        allowed.push(`${route.method} ${route.url}`)
        continue
      }
      const res = await app.inject({
        method: route.method as any,
        url: route.url.replace(/:[A-Za-z]+/g, 'x'),
        headers: reads ? { cookie: sam.headers.cookie } : sam.headers,
        payload: reads || route.method === 'DELETE' ? undefined : {},
      })
      if (route.access === 'custom') {
        // The assistant API takes a credential only. A signed-in viewer is nobody to it.
        expect(res.statusCode, `${route.method} ${route.url}`).toBe(401)
        expect(res.json().error?.code, `${route.method} ${route.url}`).toBe('unauthorized')
        continue
      }
      expect(res.statusCode, `${route.method} ${route.url}`).toBe(403)
      expect(['owner_only', 'read_only']).toContain(res.json().code)
    }
    // The complete list of what a viewer can reach. A new entry here needs a reason and a scoping test.
    expect(allowed.sort()).toEqual(
      [
        'DELETE /api/sessions/:id',
        'GET /api/account',
        // Health history and "since your last visit": scoped to the viewer's own layouts and the
        // applications shown to them in those (tests/status.test.ts).
        'GET /api/apps/:id/history',
        'GET /api/health/changes',
        'GET /api/icons/:name',
        'GET /api/metrics',
        'GET /api/sessions',
        'GET /api/state',
        'GET /api/status',
        'GET /api/weather',
        // Marks health changes as read for that viewer alone; it changes nothing else.
        'POST /api/health/ack',
        'POST /api/logout',
        'POST /api/logout/all',
        'POST /api/password',
      ].sort(),
    )
    await app.close()
  })

  it('sees only their layouts in the dashboard state, and a guessed id behaves like one that does not exist', async () => {
    const { app, owner, sam, get } = await household()
    const mine = (await get('/api/state', sam.headers)).json()
    expect(mine.profiles.map((p: any) => p.id)).toEqual(['family'])
    expect(mine.profile.id).toBe('family')
    expect(mine.session).toMatchObject({ role: 'viewer', admin: false })
    // Hidden entries are left out of the layout and of the count, not just greyed.
    expect(mine.profile.apps.map((a: any) => a.id)).toEqual(['films', 'notes'])
    expect(mine.profiles[0].apps).toBe(2)
    expect(mine.profiles[0].isDefault).toBe(true)
    // What is checked, and how, stays with the owner. So do metric tiles unless allowed.
    expect(mine.profile.apps[0].health).toEqual({ enabled: true })
    expect(mine.profile.apps[0].metric).toBeUndefined()
    expect(mine.profile.widgets).toEqual([])

    const guessed = await get('/api/state?profile=lab', sam.headers)
    const missing = await get('/api/state?profile=no-such-layout', sam.headers)
    expect(guessed.json()).toEqual(missing.json())
    expect(guessed.json().profile.id).toBe('family')
    for (const body of [mine, guessed.json(), missing.json()].map((b) => JSON.stringify(b)))
      for (const word of ['Lab', 'router', 'Hidden cupboard', 'cupboard.home.example', '192.0.2.10', 'Example'])
        expect(body).not.toContain(word)

    // The owner sees everything.
    const all = (await get('/api/state?profile=lab', owner)).json()
    expect(all.profiles.map((p: any) => p.id).sort()).toEqual(['demo', 'family', 'home', 'lab'])
    expect(all.profile.id).toBe('lab')
    expect((await get('/api/state?profile=family', owner)).json().profile.apps).toHaveLength(3)
    await app.close()
  })

  it('gets status only for applications they can see, without the technical reason for a failure', async () => {
    const { app, health, owner, sam, get } = await household()
    // Nothing is checked until the owner approves where the checks go.
    const waiting = (await get('/api/status?profile=family', owner)).json()
    expect(waiting.apps.films).toMatchObject({ state: 'unmonitored', reason: 'not_approved', needs: 'approval' })
    const pending = (await get('/api/targets', owner)).json().pending.map((p: any) => p.destination)
    const approved = await app.inject({
      method: 'POST',
      url: '/api/targets',
      headers: owner,
      payload: { destinations: pending },
    })
    expect(approved.statusCode).toBe(200)
    health.scheduler.tick()
    await health.scheduler.whenIdle()
    const full = (await get('/api/status?profile=family', owner)).json()
    expect(Object.keys(full.apps)).toContain('films')
    expect(full.apps.films.statusCode).toBe(200)

    const mine = (await get('/api/status?profile=family', sam.headers)).json()
    // Every application shown to them has a state; the one without a check says so. The hidden one is absent.
    expect(Object.keys(mine.apps).sort()).toEqual(['films', 'notes'])
    expect(mine.apps.notes).toMatchObject({ state: 'unmonitored' })
    expect(mine.apps.films.state).toBe('up')
    // The names the 0.1.0 interface read are gone, for everyone.
    for (const answer of [full, mine])
      for (const app of Object.values(answer.apps) as Record<string, unknown>[])
        for (const old of ['status', 'ms', 'checkedAt', 'history', 'code', 'error'])
          expect(app, old).not.toHaveProperty(old)
    expect(mine.apps.films.statusCode).toBeUndefined()
    expect(mine.apps.films.needs).toBeUndefined()
    // The counts are made from what they may see, never from the whole layout.
    expect(mine.summary.total).toBe(Object.keys(mine.apps).length)
    expect(full.summary.total).toBe(Object.keys(full.apps).length)
    // With no layout named, it is their own default, never the installation's.
    expect(Object.keys((await get('/api/status', sam.headers)).json().apps).sort()).toEqual(['films', 'notes'])

    expect(Object.keys((await get('/api/status?profile=lab', owner)).json().apps)).toEqual(['router'])
    const guessed = (await get('/api/status?profile=lab', sam.headers)).json()
    const missing = (await get('/api/status?profile=no-such-layout', sam.headers)).json()
    expect(guessed.apps).toEqual({})
    expect(missing.apps).toEqual({})
    await app.close()
  }, 15_000)

  it('gets an uploaded image only when one of their layouts shows it', async () => {
    const { app, owner, sam, icons, get, dataDir } = await household()
    const url = (icon: string) => `/api/icons/${fileOf(icon)}`
    for (const icon of Object.values(icons)) {
      expect(fs.existsSync(path.join(dataDir, 'icons', fileOf(icon)))).toBe(true)
      expect((await get(url(icon), owner)).statusCode).toBe(200)
      expect((await get(url(icon), {})).statusCode).toBe(401)
    }
    const ok = await get(url(icons.films), sam.headers)
    expect(ok.statusCode).toBe(200)
    expect(ok.headers['cache-control']).toContain('private')
    expect(ok.headers['content-security-policy']).toContain('sandbox')
    // Another layout's image, and the image of a hidden entry, look exactly like a missing file.
    const other = await get(url(icons.router), sam.headers)
    const hidden = await get(url(icons.cupboard), sam.headers)
    const missing = await get('/api/icons/0123456789abcdef0123.png', sam.headers)
    for (const res of [other, hidden]) {
      expect(res.statusCode).toBe(404)
      expect(res.body).toBe(missing.body)
    }

    // Once the owner shares the other layout, its image is served; once it is taken away, it is not.
    const share = (layouts: string[]) =>
      app.inject({ method: 'PATCH', url: `/api/viewers/${sam.id}`, headers: owner, payload: { layouts } })
    await share(['family', 'lab'])
    expect((await get(url(icons.router), sam.headers)).statusCode).toBe(200)
    await share(['lab'])
    expect((await get(url(icons.films), sam.headers)).statusCode).toBe(404)
    expect((await get('/api/state', sam.headers)).json().profile.id).toBe('lab')
    await app.close()
  })

  it('cannot export, import, read integrations, other accounts or the security log', async () => {
    const { app, owner, sam, get } = await household()
    for (const url of ['/api/export', '/api/export?format=json', '/api/integrations', '/api/viewers', '/api/audit']) {
      expect((await get(url, owner)).statusCode, url).toBe(200)
      const res = await get(url, sam.headers)
      expect(res.statusCode, url).toBe(403)
      expect(res.body).not.toContain('Lab')
    }
    const writes: [string, string, any][] = [
      ['PUT', '/api/profiles/family', emptyProfile('family', 'Mine now')],
      ['POST', '/api/profiles', { name: 'Another' }],
      ['POST', '/api/profiles/family/default', {}],
      ['POST', '/api/icons', { data: svg('#123456'), mime: 'image/svg+xml' }],
      ['POST', '/api/import/parse', { content: 'x' }],
      ['POST', '/api/import/config', { content: 'profiles: []', replace: true }],
      ['PUT', '/api/integrations/host', { type: 'host', name: 'Mine', enabled: false, config: {} }],
      ['POST', '/api/viewers', { name: 'Friend', layouts: ['family', 'lab'] }],
      ['PATCH', `/api/viewers/${sam.id}`, { layouts: ['family', 'lab'] }],
    ]
    for (const [method, url, payload] of writes)
      expect(
        (await app.inject({ method: method as any, url, headers: sam.headers, payload })).statusCode,
        `${method} ${url}`,
      ).toBe(403)
    expect((await del(app, '/api/profiles/family', sam.headers)).statusCode).toBe(403)
    expect(
      (await get('/api/state', owner))
        .json()
        .profiles.map((p: any) => p.id)
        .sort(),
    ).toEqual(['demo', 'family', 'home', 'lab'])
    // Their own account says what they may see, and nothing about anyone else.
    expect((await get('/api/account', sam.headers)).json()).toEqual({
      account: {
        id: sam.id,
        role: 'viewer',
        name: 'Sam',
        layouts: ['family'],
        showMetrics: false,
        mustChangePassword: false,
      },
    })
    await app.close()
  })

  it('gets system metrics only when the owner allows it for them, and weather only for their layouts', async () => {
    const { app, owner, sam, get } = await household()
    expect((await get('/api/metrics', owner)).json().integrations.map((i: any) => i.id)).toEqual(['host'])
    expect((await get('/api/metrics', sam.headers)).json().integrations).toEqual([])

    await app.inject({
      method: 'PATCH',
      url: `/api/viewers/${sam.id}`,
      headers: owner,
      payload: { showMetrics: true },
    })
    expect((await get('/api/metrics', sam.headers)).json().integrations.map((i: any) => i.id)).toEqual(['host'])
    const state = (await get('/api/state', sam.headers)).json()
    expect(state.profile.widgets).toHaveLength(1)
    expect(state.profile.apps[0].metric).toEqual({ integration: 'host', key: 'cpu' })
    expect((await get('/api/account', sam.headers)).json().account.showMetrics).toBe(true)

    // The lab layout has weather switched on; a viewer without that layout learns nothing of it.
    expect((await get('/api/weather?profile=lab', sam.headers)).statusCode).toBe(204)
    expect((await get('/api/weather?profile=family', sam.headers)).statusCode).toBe(204)
    await app.close()
  })
})

describe('household access, managed by the owner', () => {
  it('creates a viewer with a one-time code that works once and makes them choose a password', async () => {
    const { app, dataDir, store } = await start()
    const owner = await claim(app, dataDir)
    const made = await app.inject({
      method: 'POST',
      url: '/api/viewers',
      headers: owner,
      payload: { name: '  Robin   Q ', layouts: ['home'] },
    })
    expect(made.statusCode).toBe(201)
    const { viewer, code, codeExpiresAt } = made.json()
    expect(viewer).toMatchObject({
      name: 'Robin Q',
      layouts: ['home'],
      showMetrics: false,
      disabled: false,
      hasPassword: false,
      mustChangePassword: true,
      sessions: 0,
      lastSeenAt: null,
    })
    expect(code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/)
    expect(Date.parse(codeExpiresAt)).toBeGreaterThan(Date.now())
    // Only a hash of the code is kept, and the list never shows it again.
    expect(JSON.stringify(store.db.prepare('SELECT * FROM one_time_codes').all())).not.toContain(code)
    const listed = (await app.inject({ url: '/api/viewers', headers: owner })).json().viewers
    expect(listed).toHaveLength(1)
    expect(listed[0].codeExpiresAt).toBe(codeExpiresAt)
    expect(JSON.stringify(listed)).not.toContain(code)

    const first = await app.inject({
      method: 'POST',
      url: '/api/login',
      headers: H,
      payload: { name: 'robin q', code: code.toLowerCase() },
    })
    expect(first.statusCode).toBe(200)
    expect(first.json()).toMatchObject({ role: 'viewer', mustChangePassword: true })
    const pending = { ...H, cookie: cookieOf(first) }
    expect(
      (await app.inject({ method: 'POST', url: '/api/login', headers: H, payload: { name: 'Robin Q', code } }))
        .statusCode,
    ).toBe(401)

    // Until they choose a password, nothing else answers.
    const blocked = await app.inject({ url: '/api/state', headers: pending })
    expect(blocked.statusCode).toBe(403)
    expect(blocked.json().code).toBe('password_change_required')
    expect((await app.inject({ url: '/api/account', headers: pending })).json().account.mustChangePassword).toBe(true)
    const chosen = await app.inject({
      method: 'POST',
      url: '/api/password',
      headers: pending,
      payload: { newPassword: 'robin chose this one' },
    })
    expect(chosen.statusCode).toBe(200)
    const ready = { ...H, cookie: cookieOf(chosen) }
    expect((await app.inject({ url: '/api/state', headers: ready })).json().profile.id).toBe('home')
    expect((await app.inject({ url: '/api/state', headers: pending })).statusCode).toBe(401)
    await signIn(app, { name: 'Robin Q', password: 'robin chose this one' })
    // The owner's own sign-in (no name) is not affected by a viewer's password.
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/login',
          headers: H,
          payload: { password: 'robin chose this one' },
        })
      ).statusCode,
    ).toBe(401)
    await app.close()
  })

  it('creates a viewer with a temporary password, and can set a new one or a new code later', async () => {
    const { app, dataDir } = await start()
    const owner = await claim(app, dataDir)
    const made = await app.inject({
      method: 'POST',
      url: '/api/viewers',
      headers: owner,
      payload: { name: 'Alex', layouts: ['home', 'demo'], password: 'a temporary one', showMetrics: true },
    })
    expect(made.json().code).toBeUndefined()
    expect(made.json().viewer).toMatchObject({ hasPassword: true, mustChangePassword: true, showMetrics: true })
    const id = made.json().viewer.id
    const temp = await signIn(app, { name: 'Alex', password: 'a temporary one' })
    expect((await app.inject({ url: '/api/state', headers: temp })).statusCode).toBe(403)
    const own = await app.inject({
      method: 'POST',
      url: '/api/password',
      headers: temp,
      payload: { newPassword: 'alex chose this one' },
    })
    const alex = { ...H, cookie: cookieOf(own) }
    expect((await app.inject({ url: '/api/state', headers: alex })).statusCode).toBe(200)

    // The owner sets a new temporary password: Alex is signed out and the old password is gone.
    const reset = await app.inject({
      method: 'POST',
      url: `/api/viewers/${id}/password`,
      headers: owner,
      payload: { password: 'another temporary' },
    })
    expect(reset.json().viewer).toMatchObject({ mustChangePassword: true, sessions: 0 })
    expect((await app.inject({ url: '/api/state', headers: alex })).statusCode).toBe(401)
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/login',
          headers: H,
          payload: { name: 'Alex', password: 'alex chose this one' },
        })
      ).statusCode,
    ).toBe(401)

    // Or a one-time code, shown once.
    const coded = await app.inject({ method: 'POST', url: `/api/viewers/${id}/code`, headers: owner, payload: {} })
    expect(coded.json().code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/)
    await signIn(app, { name: 'Alex', code: coded.json().code })

    // Refusals: a weak password, a taken name (whatever its case), the owner's name, an unknown layout.
    const bad = async (payload: any) =>
      (await app.inject({ method: 'POST', url: '/api/viewers', headers: owner, payload })).json().code
    expect(await bad({ name: 'Kim', layouts: [], password: 'short' })).toBe('weak_password')
    expect(await bad({ name: 'ALEX', layouts: [] })).toBe('name_taken')
    expect(await bad({ name: 'owner', layouts: [] })).toBe('name_taken')
    expect(await bad({ name: '', layouts: [] })).toBe('bad_name')
    expect(await bad({ name: 'Kim', layouts: ['no-such-layout'] })).toBe('unknown_layout')
    expect(await bad({ name: 'Kim', layouts: 'home' })).toBe('bad_layouts')
    expect(
      (await app.inject({ method: 'PATCH', url: '/api/viewers/owner', headers: owner, payload: { disabled: true } }))
        .statusCode,
    ).toBe(404)
    expect((await del(app, '/api/viewers/owner', owner)).statusCode).toBe(404)
    await app.close()
  })

  it('disabling, ending sessions and removing take effect on the very next request', async () => {
    const { app, dataDir } = await start()
    const owner = await claim(app, dataDir)
    const sam = await addViewer(app, owner, 'Sam', ['home'])
    const alive = async () => (await app.inject({ url: '/api/state', headers: sam.headers })).statusCode
    const patch = (payload: any) =>
      app.inject({ method: 'PATCH', url: `/api/viewers/${sam.id}`, headers: owner, payload })
    expect(await alive()).toBe(200)

    expect((await patch({ disabled: true })).json().viewer).toMatchObject({ disabled: true, sessions: 0 })
    expect(await alive()).toBe(401)
    const refused = await app.inject({
      method: 'POST',
      url: '/api/login',
      headers: H,
      payload: { name: 'Sam', password: sam.password },
    })
    expect(refused.statusCode).toBe(401)
    expect(
      (await app.inject({ method: 'POST', url: `/api/viewers/${sam.id}/code`, headers: owner, payload: {} }))
        .statusCode,
    ).toBe(409)

    await patch({ disabled: false })
    const back = await signIn(app, { name: 'Sam', password: sam.password })
    const revoked = await app.inject({
      method: 'POST',
      url: `/api/viewers/${sam.id}/revoke`,
      headers: owner,
      payload: {},
    })
    expect(revoked.json()).toEqual({ revoked: 1 })
    expect((await app.inject({ url: '/api/state', headers: back })).statusCode).toBe(401)

    const again = await signIn(app, { name: 'Sam', password: sam.password })
    expect((await del(app, `/api/viewers/${sam.id}`, owner)).json()).toEqual({ viewers: [] })
    expect((await app.inject({ url: '/api/state', headers: again })).statusCode).toBe(401)
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/login',
          headers: H,
          payload: { name: 'Sam', password: sam.password },
        })
      ).statusCode,
    ).toBe(401)
    // The owner was never affected.
    expect((await app.inject({ url: '/api/state', headers: owner })).statusCode).toBe(200)
    await app.close()
  })

  it('a deleted layout is forgotten, so a new layout with the same id is not shared by accident', async () => {
    const { app, dataDir } = await start()
    const owner = await claim(app, dataDir)
    await app.inject({ method: 'POST', url: '/api/profiles', headers: owner, payload: { name: 'Kids' } })
    const sam = await addViewer(app, owner, 'Sam', ['kids'])
    expect((await app.inject({ url: '/api/state', headers: sam.headers })).json().profile.id).toBe('kids')

    expect((await del(app, '/api/profiles/kids', owner)).statusCode).toBe(200)
    const none = await app.inject({ url: '/api/state', headers: sam.headers })
    expect(none.statusCode).toBe(404)
    expect(none.json().code).toBe('no_layout')
    await app.inject({ method: 'POST', url: '/api/profiles', headers: owner, payload: { name: 'Kids' } })
    expect((await app.inject({ url: '/api/state', headers: sam.headers })).statusCode).toBe(404)
    expect((await app.inject({ url: '/api/viewers', headers: owner })).json().viewers[0].layouts).toEqual([])
    await app.close()
  })

  it('keeps a security log for the owner: what happened, to whom, from where, and never a secret', async () => {
    const { app, dataDir } = await start()
    const owner = await claim(app, dataDir)
    const sam = await addViewer(app, owner, 'Sam', ['home'])
    for (let i = 0; i < 3; i++)
      await app.inject({
        method: 'POST',
        url: '/api/login',
        headers: H,
        payload: { name: 'Sam', password: 'a wrong guess' },
      })
    await app.inject({
      method: 'POST',
      url: '/api/login',
      headers: H,
      payload: { name: 'typed-my-password-here', password: 'x' },
    })
    await app.inject({ method: 'PATCH', url: `/api/viewers/${sam.id}`, headers: owner, payload: { disabled: true } })

    const log = (await app.inject({ url: '/api/audit?limit=200', headers: owner })).json()
    const events = log.events.map((e: any) => e.event)
    for (const e of [
      'setup.code_created',
      'setup.claimed',
      'viewer.created',
      'signin.success',
      'password.changed',
      'signin.failure',
      'viewer.disabled',
    ])
      expect(events, e).toContain(e)
    // Newest first, with the three wrong guesses counted on one line.
    expect(events[0]).toBe('viewer.disabled')
    const failures = log.events.find((e: any) => e.event === 'signin.failure' && e.accountId === sam.id)
    expect(failures).toMatchObject({ count: 3, accountName: 'Sam', ip: '127.0.0.1' })
    expect(log.events.find((e: any) => e.event === 'viewer.disabled').detail).toEqual({ sessionsEnded: 1 })
    const text = JSON.stringify(log)
    for (const secret of [
      OWNER_PASSWORD,
      sam.password,
      'a wrong guess',
      'typed-my-password-here',
      owner.cookie.split('=')[1],
    ])
      expect(text).not.toContain(secret)

    // Pages: two at a time, each page older than the last.
    const one = (await app.inject({ url: '/api/audit?limit=2', headers: owner })).json()
    expect(one.events).toHaveLength(2)
    const two = (await app.inject({ url: `/api/audit?limit=2&before=${one.nextBefore}`, headers: owner })).json()
    expect(two.events[0].id).toBeLessThan(one.events[1].id)
    await app.close()
  })
})
