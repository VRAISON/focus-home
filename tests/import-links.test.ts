// Import review: a link that cannot be a launch link is shown to the owner with the reason and can
// never be imported. It is not dropped silently, and no route takes it in.
import { describe, expect, it } from 'vitest'
import { safeLink } from '../server/assistant/catalog.ts'
import { parseImport } from '../server/importers.ts'
import { validateLaunchLink as fromOutbound } from '../server/outbound/index.ts'
import { validateLaunchLink as fromOutboundFile } from '../server/outbound/launch.ts'
import { validateLaunchLink } from '../shared/launch.ts'
import type { ImportCandidate, Profile } from '../shared/types.ts'
import { claim, start } from './access-helpers.ts'

const REFUSED: [string, string, string][] = [
  ['a script', 'javascript:alert(document.cookie)', 'scheme'],
  ['inline content', 'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==', 'scheme'],
  ['a local file', 'file:///etc/passwd', 'scheme'],
  ['a script in another case', 'JaVaScRiPt:alert(1)', 'scheme'],
  ['vbscript', 'vbscript:msgbox(1)', 'scheme'],
  ['a browser page', 'about:config', 'scheme'],
  ['another program', 'ssh://nas.home.example', 'scheme'],
  ['a user name and password', 'https://sam:hunter2@files.home.example/browse', 'credentials'],
  ['a user name alone', 'https://sam@files.home.example/', 'credentials'],
]

const bookmarks = (links: [string, string][]) =>
  `<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<DL><p>\n${links.map(([name, href]) => `<DT><A HREF="${href}">${name}</A>`).join('\n')}\n</DL><p>`

describe('import review', () => {
  for (const [what, link, code] of REFUSED) {
    it(`lists ${what} as written, with the reason, and never importable`, () => {
      const result = parseImport(
        bookmarks([
          ['Photos', 'https://photos.home.example/'],
          ['Odd one', link],
        ]),
      )
      expect(result.kind).toBe('bookmarks')
      expect(result.candidates).toHaveLength(2)
      const [good, bad] = result.candidates
      expect(good).toMatchObject({ name: 'Photos', url: 'https://photos.home.example/' })
      expect(good).not.toHaveProperty('problem')
      expect(good).not.toHaveProperty('importable')
      const expected = validateLaunchLink(link)
      expect(expected).toMatchObject({ ok: false, code })
      expect(bad).toEqual({
        name: 'Odd one',
        url: link,
        source: 'bookmarks',
        note: undefined,
        problem: { code, reason: (expected as { reason: string }).reason },
        importable: false,
      })
      expect(bad.problem!.reason.length).toBeGreaterThan(10)
    })
  }

  it('does the same for every kind of file that can carry a link', () => {
    const cases: [string, string][] = [
      ['csv', 'name,url\nOdd one,javascript:alert(1)\nPhotos,https://photos.home.example/'],
      [
        'json',
        JSON.stringify([
          { name: 'Odd one', url: 'data:text/html,x' },
          { name: 'Photos', url: 'https://photos.home.example/' },
        ]),
      ],
      [
        'yaml',
        '- name: Odd one\n  url: "https://sam:hunter2@files.home.example/"\n- name: Photos\n  url: https://photos.home.example/\n',
      ],
      [
        'homepage',
        '- Media:\n    - Odd one:\n        href: file:///etc/passwd\n    - Photos:\n        href: https://photos.home.example/\n',
      ],
    ]
    for (const [kind, content] of cases) {
      const { candidates } = parseImport(content, kind as 'csv')
      const bad = candidates.filter((c) => c.importable === false)
      expect(bad, kind).toHaveLength(1)
      expect(bad[0].problem, kind).toBeDefined()
      expect(
        candidates.filter((c) => !c.problem).map((c) => c.url),
        kind,
      ).toEqual(['https://photos.home.example/'])
    }
  })

  it('a plain list of addresses lists a refused line too, with the same reason codes', () => {
    const list = [
      '# my links',
      'Photos https://photos.home.example/',
      'javascript:alert(document.cookie)',
      'Odd one, file:///etc/passwd',
      'Shell | ssh://nas.home.example',
      'JaVaScRiPt:alert(1)',
      'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
      'Files https://sam:hunter2@files.home.example/browse',
      'notes.home.example:8443/wiki',
      'Router, 192.168.50.1',
      'just some words',
    ].join('\n')
    const { candidates } = parseImport(list, 'urls')
    const bad = candidates.filter((c) => c.importable === false)
    expect(bad.map((c) => [c.url, c.problem?.code])).toEqual([
      ['javascript:alert(document.cookie)', 'scheme'],
      ['file:///etc/passwd', 'scheme'],
      ['ssh://nas.home.example', 'scheme'],
      ['JaVaScRiPt:alert(1)', 'scheme'],
      ['data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==', 'scheme'],
      ['https://sam:hunter2@files.home.example/browse', 'credentials'],
    ])
    for (const c of bad) expect(c.problem?.reason).toBeTruthy()
    expect(bad.find((c) => c.url.startsWith('file:'))?.name).toBe('Odd one')
    // The same codes the other kinds of file give for the same links.
    for (const c of bad) {
      const viaCsv = parseImport(`name,url\nX,"${c.url}"`, 'csv').candidates[0]
      expect(viaCsv.problem?.code, c.url).toBe(c.problem?.code)
      const viaBookmarks = parseImport(bookmarks([['X', c.url]])).candidates[0]
      expect(viaBookmarks.problem?.code, c.url).toBe(c.problem?.code)
    }
    // Ordinary lines are read as before, and a line with no address at all is still not an entry.
    expect(candidates.filter((c) => !c.problem).map((c) => c.url)).toEqual([
      'https://photos.home.example/',
      'https://notes.home.example:8443/wiki',
      'http://192.168.50.1/',
    ])
    // Allowed by the owner, the extra kind is an entry; a script never is.
    const allowed = parseImport('Shell | ssh://nas.home.example\njavascript:alert(1)', 'urls', {
      linkSchemes: ['ssh', 'javascript'],
    })
    expect(allowed.candidates.map((c) => [c.url, c.importable === false])).toEqual([
      ['ssh://nas.home.example', false],
      ['javascript:alert(1)', true],
    ])
  })

  it('an entry without any link is still left out, and an extra scheme counts only when the owner allowed it', () => {
    expect(parseImport(bookmarks([['Nothing', '']])).candidates).toEqual([])
    const file = bookmarks([['Console', 'ssh://nas.home.example']])
    expect(parseImport(file).candidates[0]).toMatchObject({ importable: false, problem: { code: 'scheme' } })
    const allowed = parseImport(file, 'auto', { linkSchemes: ['ssh'] }).candidates[0]
    expect(allowed).toMatchObject({ name: 'Console', url: 'ssh://nas.home.example' })
    expect(allowed).not.toHaveProperty('problem')
    // A scheme that runs code can never be allowed.
    const script = parseImport(bookmarks([['Odd', 'javascript:alert(1)']]), 'auto', { linkSchemes: ['javascript'] })
    expect(script.candidates[0]).toMatchObject({ importable: false, problem: { code: 'scheme' } })
  })
})

describe('no route takes a refused link in', () => {
  async function setup() {
    const built = await start()
    const owner = await claim(built.app, built.dataDir)
    const post = (url: string, payload: unknown) =>
      built.app.inject({ method: 'POST', url, headers: owner, payload: payload as object })
    const state = async () => (await built.app.inject({ url: '/api/state', headers: owner })).json()
    return { ...built, owner, post, state }
  }

  it('the review route returns them marked, and saving a layout with one is refused whole', async () => {
    const { app, owner, post, state, store } = await setup()
    const parsed = await post('/api/import/parse', {
      content: bookmarks([
        ['Photos', 'https://photos.home.example/'],
        ...REFUSED.map(([what, link]) => [what, link] as [string, string]),
      ]),
    })
    expect(parsed.statusCode).toBe(200)
    const candidates = parsed.json().candidates as ImportCandidate[]
    expect(candidates).toHaveLength(REFUSED.length + 1)
    expect(candidates.filter((c) => c.importable === false).map((c) => c.url)).toEqual(REFUSED.map(([, link]) => link))

    const { profile, revision } = await state()
    const before = store.getProfile(profile.id)
    for (const candidate of candidates.filter((c) => c.importable === false)) {
      // What an interface that ignored the mark would send.
      const apps = [
        ...profile.apps,
        { id: 'imported', name: candidate.name, url: candidate.url, categoryId: profile.categories[0].id },
      ]
      const res = await app.inject({
        method: 'PUT',
        url: `/api/profiles/${profile.id}`,
        headers: owner,
        payload: { ...profile, apps, baseRevision: revision },
      })
      expect(res.statusCode, candidate.url).toBe(400)
      expect(res.json().code, candidate.url).toBe('invalid_link')
      expect(res.json().links[0]).toMatchObject({ appId: 'imported', code: candidate.problem!.code })
    }
    expect(store.getProfile(profile.id)).toEqual(before)
    expect((await state()).revision).toBe(revision)
    await app.close()
  })

  it('importing a whole configuration file is refused when it brings in such a link, and nothing of it is kept', async () => {
    const { app, post, store } = await setup()
    const before = store.listProfiles().map((p) => store.getProfile(p.id))
    const file = (link: string) =>
      JSON.stringify({
        version: 1,
        profiles: [
          {
            id: 'fine',
            name: 'Fine',
            categories: [{ id: 'c', name: 'C' }],
            apps: [{ id: 'a', name: 'A', url: 'https://a.home.example/', categoryId: 'c' }],
          },
          {
            id: 'odd',
            name: 'Odd',
            categories: [{ id: 'c', name: 'C' }],
            apps: [{ id: 'b', name: 'Odd one', url: link, categoryId: 'c' }],
          },
        ],
      })
    for (const [what, link, code] of REFUSED) {
      if (link.startsWith('ssh:')) continue
      for (const replace of [false, true]) {
        const res = await post('/api/import/config', { content: file(link), replace })
        expect(res.statusCode, what).toBe(400)
        expect(res.json(), what).toMatchObject({ code: 'invalid_link', links: [{ appId: 'b', name: 'Odd one', code }] })
        expect(res.json().error).toContain('Nothing was imported')
        // Not even the layout that was fine, and with "replace" nothing was deleted either.
        expect(
          store.listProfiles().map((p) => store.getProfile(p.id)),
          what,
        ).toEqual(before)
      }
    }
    // The same file with a plain link is taken.
    const ok = await post('/api/import/config', { content: file('https://b.home.example/') })
    expect(ok.statusCode, ok.body).toBe(200)
    expect(store.getProfile('odd')!.apps[0].url).toBe('https://b.home.example/')

    // A link this installation already holds (stored by an older version) does not block a file
    // that merely repeats it: the owner can still restore their own copy.
    const legacy = 'https://sam:hunter2@files.home.example/browse'
    const odd = store.getProfile('odd')!
    store.saveProfile({ ...odd, apps: [{ ...odd.apps[0], url: legacy }] } as Profile)
    const again = await post('/api/import/config', { content: file(legacy) })
    expect(again.statusCode, again.body).toBe(200)
    expect(store.getProfile('odd')!.apps[0].url).toBe(legacy)
    await app.close()
  })
})

describe('one rule for launch links', () => {
  it('is the same function wherever it is imported from', () => {
    expect(fromOutbound).toBe(validateLaunchLink)
    expect(fromOutboundFile).toBe(validateLaunchLink)
  })

  it('decides what the assistant may be handed: never a refused link, and never a query or fragment', () => {
    for (const [, link] of REFUSED) expect(safeLink(link), link).toBeNull()
    for (const link of ['', 'photos.home.example', 'https://photos.home.example/a b', 'https:\\\\photos.home.example'])
      expect(safeLink(link), link).toBeNull()
    expect(safeLink('https://photos.home.example/')).toBe('https://photos.home.example/')
    expect(safeLink('http://192.168.50.10:8080/app?token=abc#frag')).toBe('http://192.168.50.10:8080/app')
  })
})
