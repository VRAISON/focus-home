// Integration secrets at rest: encrypted in the database with a key file beside it, reported
// plainly when the key is gone, and handled deliberately by backups.
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { CLAIMED_FILE, SECRETS_KEY_FILE, SETUP_TOKEN_FILE, SecretBox } from '../server/auth/index.ts'
import { createBackup, restoreBackup } from '../server/db/backup.ts'
import { Store } from '../server/db/index.ts'
import { claim, start, tmpDir } from './access-helpers.ts'
import { DB } from './helpers-db.ts'

const SECRET = 'ptr_synthetic_secret_4f9a1c'
const portainer = (apiKey: string, name = 'Containers') => ({
  id: 'p1',
  type: 'portainer',
  name,
  enabled: false,
  config: { url: 'https://containers.home.example', apiKey },
})
/** True when any file of the database (the file itself and its write-ahead files) holds the text. */
const onDisk = (dir: string, text: string) =>
  fs
    .readdirSync(dir)
    .filter((f) => f.startsWith(DB))
    .some((f) => fs.readFileSync(path.join(dir, f)).includes(text))

async function withSecret() {
  const built = await start()
  const owner = await claim(built.app, built.dataDir)
  const put = (body: any) =>
    built.app.inject({ method: 'PUT', url: '/api/integrations/p1', headers: owner, payload: body })
  const shown = async () =>
    (await built.app.inject({ url: '/api/integrations', headers: owner }))
      .json()
      .instances.find((i: any) => i.id === 'p1')
  expect((await put(portainer(SECRET))).statusCode).toBe(200)
  return { ...built, owner, put, shown, key: path.join(built.dataDir, SECRETS_KEY_FILE) }
}

describe('integration secrets at rest', () => {
  it('are never written to the database in plain text, and the key is a private file made on first need', async () => {
    const fresh = await start()
    expect(fs.existsSync(path.join(fresh.dataDir, SECRETS_KEY_FILE))).toBe(false)
    await fresh.app.close()

    const { app, store, dataDir, key, shown } = await withSecret()
    expect(onDisk(dataDir, SECRET)).toBe(false)
    store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    expect(onDisk(dataDir, SECRET)).toBe(false)
    expect(fs.statSync(key).mode & 0o777).toBe(0o600)
    expect(fs.readFileSync(key, 'utf8')).toMatch(/^[a-f0-9]{64}\n$/)

    const row = store.db.prepare("SELECT config, secrets FROM integrations WHERE id = 'p1'").get() as any
    expect(JSON.parse(row.config)).toEqual({ url: 'https://containers.home.example' })
    expect(row.secrets).toMatch(/^v1\.[a-f0-9]{8}\./)
    // The server itself still has the value; the browser never does.
    expect(store.listIntegrations().find((i) => i.id === 'p1')!.config.apiKey).toBe(SECRET)
    expect(await shown()).toMatchObject({ config: { apiKey: '' }, hasSecret: { apiKey: true } })
    expect((await shown()).secretsProblem).toBeUndefined()
    await app.close()

    // Still readable after a restart, with the same key.
    const again = new Store(dataDir)
    expect(again.listIntegrations().find((i) => i.id === 'p1')!.config.apiKey).toBe(SECRET)
    again.close()
    expect(onDisk(dataDir, SECRET)).toBe(false)
  })

  it('with the key missing: nothing crashes, the integration says so, and putting the key back restores it', async () => {
    const { app, store, key, put, shown, owner, runner } = await withSecret()
    const saved = fs.readFileSync(key)
    fs.rmSync(key)

    const inst = store.listIntegrations().find((i) => i.id === 'p1')!
    expect(inst.secretsProblem).toBe('key-missing')
    expect(inst.config.apiKey).toBeUndefined()
    expect(await shown()).toMatchObject({ secretsProblem: 'key-missing', hasSecret: { apiKey: false } })
    expect((await app.inject({ url: '/api/state', headers: owner })).statusCode).toBe(200)
    expect((await app.inject({ url: '/api/metrics', headers: owner })).statusCode).toBe(200)
    // Switched on, it reports the reason instead of polling without its secret.
    store.db.prepare("UPDATE integrations SET enabled = 1 WHERE id = 'p1'").run()
    runner.sync(store.listIntegrations())
    await runner.tick()
    const report = runner.reports().find((r) => r.id === 'p1')!
    expect(report.state).toBe('error')
    expect(report.error).toContain('secrets key is missing')

    // Renaming it without entering the secret keeps the encrypted value, and makes no new key.
    expect((await put(portainer('', 'Renamed'))).statusCode).toBe(200)
    expect(fs.existsSync(key)).toBe(false)
    fs.writeFileSync(key, saved, { mode: 0o600 })
    expect(store.listIntegrations().find((i) => i.id === 'p1')).toMatchObject({
      name: 'Renamed',
      config: { apiKey: SECRET },
    })
    expect((await shown()).secretsProblem).toBeUndefined()
    await app.close()
  })

  it('with the key missing, entering the secret again works and starts a new key', async () => {
    const { app, store, key, put, shown } = await withSecret()
    const old = fs.readFileSync(key, 'utf8')
    fs.rmSync(key)
    expect((await put(portainer('ptr_entered_again_77'))).statusCode).toBe(200)
    expect(fs.readFileSync(key, 'utf8')).not.toBe(old)
    expect(store.listIntegrations().find((i) => i.id === 'p1')!.config.apiKey).toBe('ptr_entered_again_77')
    expect(await shown()).toMatchObject({ hasSecret: { apiKey: true } })
    await app.close()
  })

  it('with another or an unusable key: reported, never overwritten', async () => {
    const { app, store, key, put, shown } = await withSecret()
    fs.writeFileSync(key, `${'ab'.repeat(32)}\n`)
    expect((await shown()).secretsProblem).toBe('wrong-key')

    fs.writeFileSync(key, 'not a key at all\n')
    expect((await shown()).secretsProblem).toBe('wrong-key')
    const refused = await put(portainer('ptr_new_value_123'))
    expect(refused.statusCode).toBe(409)
    expect(refused.json().code).toBe('secrets_key')
    expect(fs.readFileSync(key, 'utf8')).toBe('not a key at all\n')
    expect(store.listIntegrations()).toBeDefined()
    await app.close()
  })

  it('the box itself: a changed value, a value moved to another integration and an old format all fail safely', () => {
    const box = new SecretBox(tmpDir())
    const sealed = box.seal('{"apiKey":"x"}', 'p1')
    expect(box.open(sealed, 'p1')).toEqual({ ok: true, plain: '{"apiKey":"x"}' })
    expect(box.seal('{"apiKey":"x"}', 'p1')).not.toBe(sealed)
    expect(box.open(sealed, 'p2')).toEqual({ ok: false, problem: 'damaged' })
    const parts = sealed.split('.')
    parts[3] = Buffer.from('tampered').toString('base64url')
    expect(box.open(parts.join('.'), 'p1')).toEqual({ ok: false, problem: 'damaged' })
    expect(box.open('plain text', 'p1')).toEqual({ ok: false, problem: 'damaged' })
    expect(new SecretBox(tmpDir()).open(sealed, 'p1')).toEqual({ ok: false, problem: 'key-missing' })
  })
})

describe('backups, the key and the ownership files', () => {
  /** Names of the files inside a backup archive. */
  const namesIn = (file: string) => {
    const tar = zlib.gunzipSync(fs.readFileSync(file))
    const names: string[] = []
    for (let at = 0; at + 512 <= tar.length; ) {
      const name = tar
        .subarray(at, at + 100)
        .toString('utf8')
        .replace(/\0.*$/, '')
      if (!name) break
      const size = Number.parseInt(
        tar
          .subarray(at + 124, at + 136)
          .toString('utf8')
          .replace(/\0.*$/, '')
          .trim(),
        8,
      )
      names.push(name)
      at += 512 + Math.ceil(size / 512) * 512
    }
    return names
  }

  it('leaves the key out by default: the archive alone cannot reveal a secret, and the restored copy says the key is missing', async () => {
    const { app, dataDir } = await withSecret()
    await app.close()
    const box = tmpDir()
    const file = path.join(box, 'backup.tar.gz')
    const manifest = await createBackup({ dataDir, file })
    expect(manifest).toMatchObject({ includesKey: false, keyExists: true })
    const names = namesIn(file)
    expect(names).toContain(CLAIMED_FILE)
    expect(names).not.toContain(SECRETS_KEY_FILE)
    expect(zlib.gunzipSync(fs.readFileSync(file)).includes(SECRET)).toBe(false)
    expect(
      zlib
        .gunzipSync(fs.readFileSync(file))
        .includes(fs.readFileSync(path.join(dataDir, SECRETS_KEY_FILE), 'utf8').trim()),
    ).toBe(false)

    const into = path.join(box, 'restored')
    await restoreBackup({ file, into })
    const restored = await start({}, into)
    // It is an owned installation: no setup, the owner signs in, and the integration explains itself.
    expect(restored.ownership).toEqual({ claimed: true })
    expect(fs.existsSync(path.join(into, SETUP_TOKEN_FILE))).toBe(false)
    expect(restored.store.listIntegrations().find((i) => i.id === 'p1')!.secretsProblem).toBe('key-missing')
    expect(fs.existsSync(path.join(into, SECRETS_KEY_FILE))).toBe(false)
    await restored.app.close()
  })

  it('includes the key only when asked, and then the restored copy can read its secrets', async () => {
    const { app, dataDir } = await withSecret()
    await app.close()
    const box = tmpDir()
    const file = path.join(box, 'with-key.tar.gz')
    const manifest = await createBackup({ dataDir, file, includeKey: true })
    expect(manifest).toMatchObject({ includesKey: true, keyExists: true })
    expect(namesIn(file)).toContain(SECRETS_KEY_FILE)
    const into = path.join(box, 'restored')
    await restoreBackup({ file, into })
    expect(fs.statSync(path.join(into, SECRETS_KEY_FILE)).mode & 0o777).toBe(0o600)
    const store = new Store(into)
    expect(store.listIntegrations().find((i) => i.id === 'p1')!.config.apiKey).toBe(SECRET)
    store.close()
  })

  it('never includes the setup code, even with the key, and a restored unclaimed copy gets a code of its own', async () => {
    const { app, dataDir } = await start()
    const code = fs.readFileSync(path.join(dataDir, SETUP_TOKEN_FILE), 'utf8').trim()
    const box = tmpDir()
    const file = path.join(box, 'unclaimed.tar.gz')
    await createBackup({ dataDir, file, includeKey: true })
    await app.close()
    expect(namesIn(file)).not.toContain(SETUP_TOKEN_FILE)
    expect(namesIn(file)).not.toContain(CLAIMED_FILE)
    expect(zlib.gunzipSync(fs.readFileSync(file)).includes(code)).toBe(false)

    const into = path.join(box, 'restored')
    await restoreBackup({ file, into })
    expect(fs.existsSync(path.join(into, SETUP_TOKEN_FILE))).toBe(false)
    const restored = await start({}, into)
    expect(restored.ownership).toMatchObject({ claimed: false, created: true })
    expect(fs.readFileSync(path.join(into, SETUP_TOKEN_FILE), 'utf8').trim()).not.toBe(code)
    // The code from the original installation does not open the copy.
    const old = await restored.app.inject({
      method: 'POST',
      url: '/api/setup',
      headers: { 'x-focus': '1', 'content-type': 'application/json' },
      payload: { code, password: 'someone with the old code' },
    })
    expect(old.statusCode).toBe(403)
    await restored.app.close()
  })
})
