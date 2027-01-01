// Sharing a layout and taking one in, against the real server: what a share file holds and does
// not hold, that a file is checked before anything is created, and that applying one only ever
// creates a NEW layout.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  buildImportedLayout,
  exportLayout,
  previewImport,
  readShareFile,
  SHARE_MAX_BYTES,
  ShareDocumentSchema,
  ShareError,
} from '../server/recipes.ts'
import { BUILT_IN_RECIPES } from '../server/routes/recipes.ts'
import { addViewer, claim, start } from './access-helpers.ts'
import { type Seeded, seeded } from './assistant-helpers.ts'

let s: Seeded
beforeAll(async () => {
  s = await seeded()
  // Give the layout the private things an export must leave behind.
  const home = s.store.getProfile('home')!
  home.settings.weather = {
    ...home.settings.weather,
    enabled: true,
    label: 'Springfield',
    latitude: 12.34567,
    longitude: -76.54321,
  }
  home.settings.background = { ...home.settings.background, image: 'file:wallpaper0123456789ab.jpg' }
  s.store.saveProfile(home)
}, 120_000)
afterAll(async () => {
  await s?.stop()
})

/** Everything about the seeded layout that is private: where things are, how they are checked, who signs in. */
const PRIVATE = [
  'home.example',
  'https://',
  'http://',
  'hunter2',
  'sam:',
  'token=',
  'healthz',
  'timeoutMs',
  'health',
  'metric',
  'integration',
  'Springfield',
  '12.34567',
  '76.54321',
  'wallpaper0123456789ab',
  '0123456789abcdef0123',
  'file:',
  'Hidden Cupboard',
  'cupboard',
  'Lab',
]

const post = (url: string, body: unknown, headers?: Record<string, string>) => s.send('POST', url, body, headers)

describe('exporting', () => {
  it('writes a layout file without addresses, checks, sign-in details, uploads or hidden apps', async () => {
    const res = await post('/api/share/export', { layoutId: 'home' })
    expect(res.status, res.body).toBe(200)
    const out = res.json()
    for (const word of PRIVATE) expect(out.text, word).not.toContain(word)
    expect(out.filename).toBe('home.focus-layout.json')
    expect(JSON.parse(out.text)).toEqual(out.document)
    expect(ShareDocumentSchema.parse(out.document)).toEqual(out.document)
    expect(out.document).toMatchObject({ format: 'focus-home-share', version: 1, kind: 'layout', name: 'Home' })
    expect(out.document.groups.map((g: any) => g.name)).toEqual(['Media', 'Storage', 'Network'])
    expect(out.document.apps.map((a: any) => a.name)).toEqual([
      'Media Player',
      'Photo Library',
      'File Share',
      'DNS Filter',
      'Printer',
    ])
    expect(out.document.apps[0]).toEqual({
      name: 'Media Player',
      group: 'media',
      icon: 'di:plex',
      tags: ['video', 'living room'],
      favorite: true,
    })
    // The uploaded picture is not in the file, and the file says nothing about where it was.
    expect(out.document.apps[1]).toEqual({ name: 'Photo Library', group: 'media' })
    // What was left out is counted, so the owner can see it.
    expect(out.leftOut).toMatchObject({
      addresses: 5,
      uploadedIcons: 1,
      hiddenApps: 1,
      checks: 4,
      metrics: 1,
      wallpaper: true,
      weatherLocation: true,
    })
    expect(Object.keys(out.document).sort()).toEqual(['apps', 'format', 'groups', 'kind', 'name', 'style', 'version'])
  })

  it('includes addresses only when asked, and even then never sign-in details, a query or a fragment', async () => {
    const out = (await post('/api/share/export', { layoutId: 'home', includeAddresses: true })).json()
    expect(out.document.apps.map((a: any) => a.link)).toEqual([
      'https://media.home.example/',
      'https://photos.home.example/',
      'https://files.home.example/browse',
      'https://dns.home.example/admin',
      // The printer's stored link has a user name and password in it. It is left out, not repaired.
      undefined,
    ])
    for (const word of ['hunter2', 'sam:', 'token=', 'private-part', 'healthz', 'cupboard', 'Springfield', 'file:'])
      expect(out.text, word).not.toContain(word)
    expect(out.leftOut.addresses).toBe(1)
  })

  it('writes a recipe with general slot labels and no names unless the owner chooses them', async () => {
    const out = (
      await post('/api/share/export', {
        layoutId: 'home',
        kind: 'recipe',
        name: 'Evening',
        description: 'What we open after dinner.',
      })
    ).json()
    expect(out.filename).toBe('evening.focus-recipe.json')
    expect(out.document).toMatchObject({ kind: 'recipe', name: 'Evening', description: 'What we open after dinner.' })
    expect(out.document).not.toHaveProperty('apps')
    expect(out.document.slots.map((x: any) => x.label)).toEqual([
      'Media 1',
      'Media 2',
      'Storage 1',
      'Network 1',
      'Network 2',
    ])
    for (const word of [...PRIVATE, 'Media Player', 'File Share', 'Printer', 'Photo Library', 'DNS Filter'])
      expect(out.text, word).not.toContain(word)
    const named = (
      await post('/api/share/export', {
        layoutId: 'home',
        kind: 'recipe',
        slotLabels: { 'media-player': 'Media server' },
        useAppNames: false,
      })
    ).json()
    expect(named.document.slots[0]).toMatchObject({
      label: 'Media server',
      group: 'media',
      icon: 'di:plex',
      favorite: true,
    })
    const withNames = (await post('/api/share/export', { layoutId: 'home', kind: 'recipe', useAppNames: true })).json()
    expect(withNames.document.slots.map((x: any) => x.label)).toContain('File Share')
    expect((await post('/api/share/export', { layoutId: 'nope' })).status).toBe(404)
  })

  it('is for the owner alone, and leaves the owner’s private YAML and JSON copy as it was', async () => {
    const sam = await addViewer(s.app, s.owner, 'Sam', ['home'])
    for (const [url, body] of [
      ['/api/share/export', { layoutId: 'home' }],
      ['/api/share/preview', { recipe: 'troubleshooting' }],
      ['/api/share/apply', { recipe: 'troubleshooting' }],
    ] as const) {
      expect((await post(url, body, sam.headers)).status, url).toBe(403)
      const anonymous = await s.app.inject({ method: 'POST', url, headers: s.H, payload: body })
      expect(anonymous.statusCode, url).toBe(401)
      const credential = await s.app.inject({
        method: 'POST',
        url,
        headers: { ...s.H, authorization: `Bearer ${s.credentials.full.secret}` },
        payload: body,
      })
      expect(credential.statusCode, url).toBe(401)
    }
    expect((await s.send('GET', '/api/share/recipes', undefined, sam.headers)).status).toBe(403)
    // The private copy still holds everything, check settings included.
    const yaml = await s.send('GET', '/api/export?format=yaml')
    expect(yaml.status).toBe(200)
    expect(yaml.body).toContain('healthz')
    expect(yaml.body).toContain('Hidden Cupboard')
    const json = await s.send('GET', '/api/export?format=json')
    expect(json.status).toBe(200)
    expect(json.json().profiles.map((p: any) => p.id)).toEqual(expect.arrayContaining(['home', 'lab', 'spare']))
  })
})

describe('reading a file', () => {
  const good = () => ({
    format: 'focus-home-share',
    version: 1,
    kind: 'layout',
    name: 'Shared',
    groups: [{ key: 'media', name: 'Media' }],
    apps: [{ name: 'Media Player', group: 'media' }],
  })
  const codeOf = (content: unknown) => {
    try {
      readShareFile(content)
      return 'accepted'
    } catch (err) {
      if (err instanceof ShareError) return err.code
      throw err
    }
  }

  it('accepts a good file as text or as an object', () => {
    expect(codeOf(good())).toBe('accepted')
    expect(codeOf(JSON.stringify(good()))).toBe('accepted')
  })

  it('refuses another major version instead of guessing', () => {
    expect(codeOf({ ...good(), version: 2 })).toBe('unsupported_version')
    expect(codeOf({ ...good(), version: 0 })).toBe('unsupported_version')
    expect(codeOf({ ...good(), version: '1' })).toBe('unsupported_version')
    const { version: _none, ...without } = good()
    expect(codeOf(without)).toBe('unsupported_version')
    try {
      readShareFile({ ...good(), version: 2 })
    } catch (err) {
      expect((err as Error).message).toContain('newer FOCUS Home')
    }
  })

  it('refuses what is too large, not JSON, not a share file, or holds anything it should not', () => {
    expect(codeOf(`{"pad":"${'x'.repeat(SHARE_MAX_BYTES)}"}`)).toBe('too_large')
    expect(
      codeOf({ ...good(), apps: Array.from({ length: 501 }, (_, i) => ({ name: `App ${i}`, group: 'media' })) }),
    ).toBe('invalid')
    expect(codeOf('profiles:\n  - name: Home')).toBe('not_json')
    expect(codeOf('')).toBe('not_json')
    expect(codeOf(null)).toBe('wrong_format')
    expect(codeOf([])).toBe('wrong_format')
    expect(codeOf({ profiles: [] })).toBe('wrong_format')
    expect(codeOf({ ...good(), format: 'something-else' })).toBe('wrong_format')
    const bad: Record<string, unknown>[] = [
      { kind: 'other' },
      { groups: [] },
      { apps: [{ name: 'X', group: 'nope' }] },
      { apps: [{ name: 'X', group: 'media', icon: 'file:0123456789abcdef0123.png' }] },
      { apps: [{ name: 'X', group: 'media', icon: 'https://evil.example/x.png' }] },
      { kind: 'recipe' },
      { kind: 'recipe', apps: undefined, slots: [{ key: 'a', label: 'A', group: 'nope' }] },
      { name: '' },
    ]
    for (const extra of bad) expect(codeOf({ ...good(), ...extra }), JSON.stringify(extra)).toBe('invalid')
  })

  it('ignores anything the format does not define: a check, a metric, a key or a wallpaper never gets in', () => {
    const doc = readShareFile({
      ...good(),
      apps: [
        {
          name: 'X',
          group: 'media',
          health: { enabled: true, url: 'http://192.0.2.1/' },
          metric: { integration: 'host', key: 'cpu' },
          hidden: true,
          id: '../../etc',
        },
      ],
      integrations: [{ id: 'nas', apiKey: 'abc-secret' }],
      settings: { background: { image: 'https://evil.example/x.png' } },
      style: { theme: 'midnight', background: { image: 'https://evil.example/y.png' } },
    })
    expect(JSON.stringify(doc)).not.toMatch(/192\.0\.2\.1|abc-secret|evil\.example|health|metric|etc/)
    const built = buildImportedLayout(doc, [])
    expect(JSON.stringify(built)).not.toMatch(/192\.0\.2\.1|abc-secret|evil\.example|\.\.\//)
    expect(built.apps[0].health?.enabled ?? false).toBe(false)
    expect(built.apps[0].metric).toBeUndefined()
    expect(built.apps[0].hidden ?? false).toBe(false)
  })

  it('never takes in an address that is not a plain web link, and says so before applying', () => {
    const doc = readShareFile({
      ...good(),
      apps: [
        { name: 'Script', group: 'media', link: 'javascript:alert(1)' },
        { name: 'Data', group: 'media', link: 'data:text/html,<script>alert(1)</script>' },
        { name: 'File', group: 'media', link: 'file:///etc/passwd' },
        {
          name: 'Signed in',
          group: 'media',
          link: 'https://sam:hunter2@files.home.example/browse?token=abc123#private-part',
        },
        { name: 'Plain', group: 'media', link: 'https://plain.home.example/' },
      ],
    })
    const preview = previewImport(doc, [])
    expect(preview.willCreate).toMatchObject({ apps: 5, withAddress: 1, withoutAddress: 4 })
    expect(preview.conflicts.map((c) => c.type)).toEqual(['address_changed'])
    expect(preview.conflicts[0].message).toContain('4 addresses are not a plain web link')
    const built = buildImportedLayout(doc, [])
    expect(built.apps.map((a) => a.url)).toEqual([
      '',
      '',
      '',
      // Sign-in details in a link: refused whole, never repaired.
      '',
      'https://plain.home.example/',
    ])
    expect(JSON.stringify(built)).not.toMatch(/javascript|hunter2|token=|passwd|<script>/)
  })

  it('the examples that ship are valid, fictional and free of addresses', () => {
    const dir = path.join(import.meta.dirname, '..', 'config', 'examples', 'recipes')
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'))
    expect(files.length).toBeGreaterThanOrEqual(2)
    expect(files.length).toBe(Object.keys(BUILT_IN_RECIPES).length)
    for (const file of files) {
      const text = fs.readFileSync(path.join(dir, file), 'utf8')
      const doc = readShareFile(text)
      expect(text, file).not.toMatch(/https?:\/\/|\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/)
      expect(file.endsWith(doc.kind === 'recipe' ? '.focus-recipe.json' : '.focus-layout.json'), file).toBe(true)
    }
  })
})

describe('previewing and applying', () => {
  it('shows what would be created and creates nothing', async () => {
    const before = s.store.listProfiles()
    const file = (await post('/api/share/export', { layoutId: 'home', includeAddresses: true })).json().text
    const res = await post('/api/share/preview', { content: file })
    expect(res.status, res.body).toBe(200)
    const { preview, document } = res.json()
    expect(document).toEqual(JSON.parse(file))
    expect(preview).toMatchObject({
      kind: 'layout',
      name: 'Home',
      willCreate: {
        layoutName: 'Home (2)',
        groups: [
          { name: 'Media', apps: 2 },
          { name: 'Storage', apps: 1 },
          { name: 'Network', apps: 2 },
        ],
        apps: 5,
        withAddress: 4,
        withoutAddress: 1,
      },
      slots: [],
    })
    expect(preview.conflicts.map((c: any) => c.type)).toContain('layout_name_taken')
    expect(s.store.listProfiles()).toEqual(before)
    // Each refusal reaches the owner in plain words with a code, and still creates nothing.
    for (const [content, code, status] of [
      ['{nope', 'not_json', 400],
      [JSON.stringify({ ...JSON.parse(file), version: 9 }), 'unsupported_version', 400],
      [JSON.stringify({ hello: 'world' }), 'wrong_format', 400],
    ] as const) {
      for (const url of ['/api/share/preview', '/api/share/apply']) {
        const refused = await post(url, { content })
        expect(refused.status, `${url} ${code}`).toBe(status)
        expect(refused.json().code).toBe(code)
        expect(refused.json().error.length).toBeGreaterThan(10)
      }
    }
    const big = await post('/api/share/preview', { content: `{"pad":"${'x'.repeat(SHARE_MAX_BYTES)}"}` })
    expect(big.status).toBe(413)
    expect((await post('/api/share/preview', { recipe: 'nope' })).status).toBe(404)
    expect(s.store.listProfiles()).toEqual(before)
  })

  it('applies a layout file as a new layout and changes no existing one', async () => {
    const before = s.store.listProfiles().map((p) => s.store.getProfile(p.id)!)
    const file = (await post('/api/share/export', { layoutId: 'home' })).json().text
    const res = await post('/api/share/apply', { content: file, name: 'From a friend' })
    expect(res.status, res.body).toBe(201)
    const { profile, profiles } = res.json()
    expect(profile.id).toBe('from-a-friend')
    expect(profiles).toHaveLength(before.length + 1)
    expect(profile.apps.map((a: any) => [a.name, a.url, a.categoryId])).toEqual([
      ['Media Player', '', 'media'],
      ['Photo Library', '', 'media'],
      ['File Share', '', 'storage'],
      ['DNS Filter', '', 'network'],
      ['Printer', '', 'network'],
    ])
    // Nothing imported is ever checked or shown to anyone until the owner sets it up.
    expect(profile.apps.every((a: any) => !a.health?.enabled && !a.metric)).toBe(true)
    for (const old of before) expect(s.store.getProfile(old.id)).toEqual(old)
    expect(s.health.states().some((st) => st.layoutId === 'from-a-friend' && st.state !== 'unmonitored')).toBe(false)
    expect((await s.api(s.credentials.full.secret, '/layouts')).json().items).toHaveLength(1)
    expect(s.layoutFileText()).toContain('from-a-friend')
    // The same file again makes another new layout; it never overwrites the first.
    const again = await post('/api/share/apply', { content: file, name: 'From a friend' })
    expect(again.json().profile).toMatchObject({ id: 'from-a-friend-2', name: 'From a friend (2)' })
    const audit = (await s.must('GET', '/api/audit?limit=20')).events.map((e: any) => e.event)
    expect(audit).toContain('layout.imported')
  })

  it('applies a recipe by mapping its slots to the owner’s own apps', async () => {
    const preview = (await post('/api/share/preview', { recipe: 'media-evening', sourceLayoutId: 'home' })).json()
      .preview
    expect(preview.kind).toBe('recipe')
    expect(preview.slots.length).toBeGreaterThan(2)
    const first = preview.slots[0]
    const res = await post('/api/share/apply', {
      recipe: 'media-evening',
      sourceLayoutId: 'home',
      name: 'Evening',
      slots: { [first.key]: 'media-player', [preview.slots[1].key]: null },
    })
    expect(res.status, res.body).toBe(201)
    const made = res.json().profile
    // One slot was mapped to a real, visible app: that entry is the owner's own, address and all.
    // Unmapped slots make nothing.
    expect(made.apps).toHaveLength(1)
    // An app that is hidden, in another layout or unknown cannot be chosen, and nothing is created.
    const count = s.store.listProfiles().length
    for (const id of ['cupboard', 'lab-console', 'no-such-app']) {
      const refused = await post('/api/share/apply', {
        recipe: 'media-evening',
        sourceLayoutId: 'home',
        slots: { [first.key]: id },
      })
      expect(refused.status, id).toBe(400)
      expect(refused.json().code, id).toBe('no_such_app')
    }
    expect(s.store.listProfiles()).toHaveLength(count)
    const original = s.store.getProfile('home')!.apps.find((a) => a.id === 'media-player')!
    expect(made.apps[0]).toMatchObject({ name: 'Media Player', url: original.url, icon: original.icon })
    expect(JSON.stringify(made)).not.toContain('Cupboard')
    const placeholders = (
      await post('/api/share/apply', { recipe: 'media-evening', name: 'Evening plan', placeholders: true })
    ).json().profile
    expect(placeholders.apps).toHaveLength(preview.slots.length)
    expect(placeholders.apps.every((a: any) => a.url === '')).toBe(true)
    expect(placeholders.apps[0].name).toBe(first.label)
    expect((await post('/api/share/apply', { recipe: 'media-evening', sourceLayoutId: 'nope' })).status).toBe(404)

    const list = (await s.must('GET', '/api/share/recipes')).recipes
    expect(list.map((r: any) => r.id).sort()).toEqual(['media-evening', 'starter-home', 'troubleshooting'])
    for (const r of list) {
      expect(r.entries).toBeGreaterThan(0)
      expect(r.description.length).toBeGreaterThan(10)
    }
  })

  it('round trip: exported on one installation, applied on another, exported again, it is the same file', async () => {
    const first = (await post('/api/share/export', { layoutId: 'home', includeAddresses: true })).json()
    const other = await start()
    try {
      const owner = await claim(other.app, other.dataDir)
      const applied = await other.app.inject({
        method: 'POST',
        url: '/api/share/apply',
        headers: owner,
        payload: { content: first.text },
      })
      expect(applied.statusCode, applied.body).toBe(201)
      const made = applied.json().profile
      // A new installation already has a layout called "Home"; the imported one does not replace it.
      expect(made.name).toBe('Home (2)')
      expect(applied.json().profiles.filter((x: any) => x.name.startsWith('Home'))).toHaveLength(2)
      expect(made.apps.map((a: any) => a.url)).toEqual(first.document.apps.map((a: any) => a.link ?? ''))
      const second = await other.app.inject({
        method: 'POST',
        url: '/api/share/export',
        headers: owner,
        payload: { layoutId: made.id, includeAddresses: true, name: 'Home' },
      })
      expect(second.json().document).toEqual(first.document)
      expect(second.json().text).toBe(first.text)
      expect(second.json().leftOut).toMatchObject({
        checks: 0,
        metrics: 0,
        hiddenApps: 0,
        uploadedIcons: 0,
        wallpaper: false,
        weatherLocation: false,
      })
      // The style came across; the wallpaper, the weather location and the checks did not.
      const from = s.store.getProfile('home')!.settings
      expect(made.settings).toMatchObject({ theme: from.theme, displayMode: from.displayMode, density: from.density })
      expect(made.settings.background.image ?? '').toBe('')
      expect(made.settings.weather.location ?? '').toBe('')
      // Nothing is checked on the new installation: no destination there has been approved.
      expect(other.health.states().every((st) => st.state === 'unmonitored')).toBe(true)
    } finally {
      await other.app.close()
    }
  })
})

describe('the format, by itself', () => {
  it('export, preview and build agree with each other', () => {
    const profile = s.store.getProfile('home')!
    const out = exportLayout(profile, { kind: 'layout' })
    const doc = readShareFile(out.text)
    const preview = previewImport(doc, [{ id: 'home', name: 'Home' }])
    const built = buildImportedLayout(doc, [{ id: 'home', name: 'Home' }])
    expect(built.name).toBe(preview.willCreate.layoutName)
    expect(built.id).toBe('home-2')
    expect(built.apps).toHaveLength(preview.willCreate.apps)
    expect(new Set(built.apps.map((a) => a.id)).size).toBe(built.apps.length)
    expect(built.apps.every((a) => built.categories.some((c) => c.id === a.categoryId))).toBe(true)
  })
})
