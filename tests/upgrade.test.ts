// Upgrading from FOCUS Home 0.1.0: nothing the owner set up may change, the owner keeps their
// password, and nobody can claim the installation again.
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import YAML from 'yaml'
import { buildApp } from '../server/app.ts'
import { CLAIMED_FILE, needsRehash, SECRETS_KEY_FILE, SETUP_TOKEN_FILE, verifyPassword } from '../server/auth/index.ts'
import { latestVersion, listSnapshots, Store } from '../server/db/index.ts'
import { contents, DB, filesIn, PASSWORD, REAL_V010, realV010, syntheticV010, tablesIn } from './helpers-db.ts'

const H = { 'x-focus': '1', 'content-type': 'application/json' }
const open = (dataDir: string) =>
  buildApp({
    dataDir,
    configFile: path.join(dataDir, 'focus.yaml'),
    probe: async () => ({ kind: 'response', statusCode: 200, latencyMs: 12 }),
    insecureLocal: true,
  })
const ownerHash = (file: string) => {
  const store = new Store(path.dirname(file), { readOnly: true })
  try {
    return (store.db.prepare("SELECT password_hash FROM accounts WHERE role = 'owner'").get() as any)?.password_hash
  } finally {
    store.close()
  }
}
/** What must not change at all: layouts, and everything in `meta` except the two sign-in values that moved. */
const kept = (c: ReturnType<typeof contents>) => ({
  profiles: c.profiles,
  meta: (c.meta as any[]).filter((m) => !['admin_hash', 'session_secret', 'secrets_tidy'].includes(m.key)),
  integrations: (c.integrations as any[]).map((i) => ({ id: i.id, type: i.type, name: i.name, enabled: i.enabled })),
})

for (const [label, make] of [
  ['a database built from the 0.1.0 schema statements', syntheticV010],
  ['a data directory written by the real 0.1.0 server', realV010],
] as const) {
  describe(`upgrade from 0.1.0: ${label}`, () => {
    it('records the schema, keeps every layout row as it was, and keeps a verified copy', () => {
      const dir = make()
      const file = path.join(dir, DB)
      const before = contents(file)
      const icons = filesIn(path.join(dir, 'icons'))
      const oldHash = (before.meta as any[]).find((m) => m.key === 'admin_hash').value
      expect(tablesIn(file)).toEqual(['integrations', 'meta', 'profiles'])

      const store = new Store(dir)
      expect(store.migration).toMatchObject({ from: 0, to: latestVersion(), legacy: true, created: false })
      store.close()

      const after = contents(file)
      expect(kept(after)).toEqual(kept(before))
      // The password hash moved to the owner account, unchanged. The old cookie-signing secret is gone.
      expect(ownerHash(file)).toBe(oldHash)
      expect((after.meta as any[]).map((m) => m.key)).not.toContain('admin_hash')
      expect((after.meta as any[]).map((m) => m.key)).not.toContain('session_secret')
      expect(tablesIn(file)).toEqual(expect.arrayContaining(['schema_version', 'accounts', 'sessions', 'audit_log']))
      expect(filesIn(path.join(dir, 'icons'))).toEqual(icons)
      const [copy] = listSnapshots(dir)
      expect(path.basename(copy)).toMatch(/^before-upgrade-schema0-to-\d+-/)
      expect(contents(copy)).toEqual(before)
      expect(tablesIn(copy)).toEqual(['integrations', 'meta', 'profiles'])

      // A second start has nothing to do and takes no second copy.
      const again = new Store(dir)
      expect(again.migration.applied).toEqual([])
      again.close()
      expect(listSnapshots(dir)).toHaveLength(1)
    })

    it('encrypts the stored integration secret, which is no longer readable in the database file', () => {
      const dir = make()
      const file = path.join(dir, DB)
      const was = JSON.parse((contents(file).integrations as any[]).find((i) => i.id === 'metrics').config)
      expect(String(was.token).length).toBeGreaterThan(8)
      expect(fs.readFileSync(file).includes(was.token)).toBe(true)

      const store = new Store(dir)
      expect(store.listIntegrations().find((i) => i.id === 'metrics')!.config).toEqual(was)
      store.close()

      const row = (contents(file).integrations as any[]).find((i) => i.id === 'metrics')
      expect(JSON.parse(row.config)).toEqual({ ...was, token: undefined })
      for (const f of fs.readdirSync(dir).filter((f) => f.startsWith(DB)))
        expect(fs.readFileSync(path.join(dir, f)).includes(was.token), f).toBe(false)
      expect(fs.statSync(path.join(dir, SECRETS_KEY_FILE)).mode & 0o077).toBe(0)
    })

    it('keeps the password, favourites, order, hidden entries, settings, integrations and icon files', async () => {
      const dir = make()
      const before = contents(path.join(dir, DB))
      const home = JSON.parse((before.profiles as any[]).find((p) => p.id === 'home').doc)
      const hash = (before.meta as any[]).find((m) => m.key === 'admin_hash').value
      const icons = filesIn(path.join(dir, 'icons'))

      const { app, store, ownership } = await open(dir)
      // The installation is owned: no setup code exists and the marker is written.
      expect(ownership).toEqual({ claimed: true })
      expect(fs.existsSync(path.join(dir, CLAIMED_FILE))).toBe(true)
      expect(fs.existsSync(path.join(dir, SETUP_TOKEN_FILE))).toBe(false)
      expect(ownerHash(path.join(dir, DB))).toBe(hash)
      expect(await verifyPassword(PASSWORD, hash)).toBe(true)
      expect((await app.inject({ url: '/api/session' })).json()).toMatchObject({
        state: 'ready',
        claimed: true,
        role: null,
        configured: true,
        admin: false,
      })
      // Nobody can claim the installation again, and nothing is shown without a sign-in.
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/setup',
            headers: H,
            payload: { code: 'AAAA-AAAA-AAAA-AAAA-AAAA', password: 'someone else entirely' },
          })
        ).statusCode,
      ).toBe(409)
      expect((await app.inject({ url: '/api/state' })).statusCode).toBe(401)
      expect(
        (await app.inject({ method: 'POST', url: '/api/login', headers: H, payload: { password: 'wrong password' } }))
          .statusCode,
      ).toBe(401)
      const login = await app.inject({ method: 'POST', url: '/api/login', headers: H, payload: { password: PASSWORD } })
      expect(login.statusCode).toBe(200)
      expect(login.json()).toMatchObject({ role: 'owner', admin: true })
      const auth = { ...H, cookie: String(login.headers['set-cookie']).split(';')[0] }
      // Web search stays as the 0.1.0 file had it, and the upgrade does not claim that anyone
      // chose it: `optedIn` is only ever set by the person, in the interface.
      // (The upgrade rewrites no layout: what the stored layout says is what is read. The real
      // 0.1.0 server always wrote the setting; a stored layout that never mentions it reads as off.)
      const kept = (await app.inject({ url: '/api/state', headers: auth })).json().profile.settings.search
      // A database with no stored choice gets today's default (off); one that stored a choice keeps it.
      const storedChoice = home.settings?.search?.web
      if (label.includes('real')) {
        expect(storedChoice).toBe(true)
        expect(kept.web).toBe(true)
      } else {
        expect(storedChoice).toBeUndefined()
        expect(kept.web).toBe(false)
      }
      expect(kept).not.toHaveProperty('optedIn')
      // The first sign-in replaced the 0.1.0 hash with one made with the current settings.
      const rehashed = ownerHash(path.join(dir, DB))
      expect(rehashed).not.toBe(hash)
      expect(needsRehash(hash)).toBe(true)
      expect(needsRehash(rehashed)).toBe(false)
      expect(await verifyPassword(PASSWORD, rehashed)).toBe(true)

      const state = (await app.inject({ url: '/api/state', headers: auth })).json()
      expect(state.profile.id).toBe('home')
      expect(state.profiles.map((p: any) => p.id).sort()).toEqual((before.profiles as any[]).map((p) => p.id).sort())
      const apps = state.profile.apps
      expect(apps.map((a: any) => a.id)).toEqual(home.apps.map((a: any) => a.id))
      expect(apps.filter((a: any) => a.favorite).map((a: any) => a.id)).toEqual(
        home.apps.filter((a: any) => a.favorite).map((a: any) => a.id),
      )
      expect(apps.filter((a: any) => a.hidden).map((a: any) => a.id)).toEqual(
        home.apps.filter((a: any) => a.hidden).map((a: any) => a.id),
      )
      expect(apps.map((a: any) => [a.url, a.categoryId, a.icon])).toEqual(
        home.apps.map((a: any) => [a.url, a.categoryId, a.icon]),
      )
      expect(state.profile.categories).toMatchObject(home.categories)
      expect(state.profile.categories).toHaveLength(home.categories.length)
      expect(state.profile.settings).toMatchObject(home.settings)

      // The integration works with the same secret as before; the browser still never sees it.
      const stored = store.listIntegrations().find((i) => i.id === 'metrics')!
      const was = (before.integrations as any[]).find((i) => i.id === 'metrics')
      expect(stored.config).toEqual(JSON.parse(was.config))
      expect(stored.enabled).toBe(false)
      const shown = (await app.inject({ url: '/api/integrations', headers: auth }))
        .json()
        .instances.find((i: any) => i.id === 'metrics')
      expect(shown.config.token).toBe('')
      expect(shown.hasSecret.token).toBe(true)

      // Uploaded images are the same files and are still served to the owner.
      expect(filesIn(path.join(dir, 'icons'))).toEqual(icons)
      for (const a of home.apps.filter((x: any) => String(x.icon ?? '').startsWith('file:'))) {
        const name = a.icon.slice(5)
        const res = await app.inject({ url: `/api/icons/${name}`, headers: auth })
        expect(res.statusCode).toBe(200)
        expect(res.rawPayload.toString('base64')).toBe(icons[name])
      }
      await app.close()

      // After a restart of the new version everything is still there, and the sign-in still holds.
      const second = await open(dir)
      expect(second.store.migration.applied).toEqual([])
      expect(
        (await second.app.inject({ url: '/api/state', headers: auth })).json().profile.apps.map((a: any) => a.id),
      ).toEqual(home.apps.map((a: any) => a.id))
      expect(ownerHash(path.join(dir, DB))).toBe(rehashed)
      await second.app.close()
      expect(listSnapshots(dir)).toHaveLength(1)
    })
  })
}

describe('the real 0.1.0 fixture', () => {
  it('holds what the test expects: favourites, a hidden entry, two uploads and a stored secret', () => {
    const c = contents(path.join(REAL_V010, DB))
    const home = JSON.parse((c.profiles as any[]).find((p) => p.id === 'home').doc)
    expect(home.apps.map((a: any) => a.id)).toEqual(['films', 'files', 'music', 'notes', 'router'])
    expect(home.apps.filter((a: any) => a.favorite).map((a: any) => a.id)).toEqual(['films', 'files', 'notes'])
    expect(home.apps.find((a: any) => a.id === 'router').hidden).toBe(true)
    expect(home.settings).toMatchObject({ ownerName: 'Robin', accent: '#7dd3fc', density: 'cozy', launch: 'new' })
    expect(Object.keys(filesIn(path.join(REAL_V010, 'icons')))).toHaveLength(2)
    expect((c.profiles as any[]).map((p) => p.id)).toEqual(['demo', 'home', 'workshop'])
    expect(YAML.parse(fs.readFileSync(path.join(REAL_V010, 'focus.yaml'), 'utf8')).default).toBe('home')
  })
})
