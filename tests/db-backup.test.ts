// Private backups, restoring them, and the focus-admin commands around them.
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { buildApp } from '../server/app.ts'
import { runCli } from '../server/cli.ts'
import { createBackup, KEY_FILES, restoreBackup } from '../server/db/backup.ts'
import { LOCK_FILE, latestVersion, listSnapshots, Store } from '../server/db/index.ts'
import { extractTarGz, safeName, writeTarGz } from '../server/db/tar.ts'
import { VERSION } from '../server/version.ts'
import { baseline, contents, DB, filesIn, PASSWORD, realV010, stepTwo, tmp } from './helpers-db.ts'

const H = { 'x-focus': '1', 'content-type': 'application/json' }
const KEY = KEY_FILES[0]

/** An upgraded installation with uploads, a layout file and a secrets key. */
function installation() {
  const dir = realV010()
  // Opening the store encrypts the integration secret the 0.1.0 fixture holds, which creates the key.
  new Store(dir).close()
  return dir
}
const listing = (dir: string) => fs.readdirSync(dir).sort()

describe('backup and restore', () => {
  it('restores into a separate directory with identical content, and the restored copy runs', async () => {
    const dir = installation()
    const out = path.join(tmp(), 'backup.tar.gz')
    const manifest = await createBackup({ dataDir: dir, file: out })

    expect(manifest).toMatchObject({
      format: 'focus-home-backup',
      formatVersion: 1,
      appVersion: VERSION,
      schemaVersion: latestVersion(),
      includesKey: false,
      keyExists: true,
    })
    expect(manifest.files.map((f) => f.path).sort()).toEqual(
      [DB, 'focus.yaml', ...Object.keys(filesIn(path.join(dir, 'icons'))).map((f) => `icons/${f}`)].sort(),
    )
    expect(fs.statSync(out).mode & 0o077).toBe(0)
    // Nothing temporary is left beside the archive, and the source is untouched.
    expect(listing(path.dirname(out))).toEqual(['backup.tar.gz'])

    const target = path.join(tmp(), 'restored')
    const restored = await restoreBackup({ file: out, into: target })
    expect(restored).toEqual(manifest)
    expect(listing(target)).toEqual([DB, 'focus.yaml', 'icons'])
    expect(contents(path.join(target, DB))).toEqual(contents(path.join(dir, DB)))
    expect(fs.readFileSync(path.join(target, 'focus.yaml'), 'utf8')).toBe(
      fs.readFileSync(path.join(dir, 'focus.yaml'), 'utf8'),
    )
    expect(filesIn(path.join(target, 'icons'))).toEqual(filesIn(path.join(dir, 'icons')))

    const { app, store } = await buildApp({
      dataDir: target,
      configFile: path.join(target, 'focus.yaml'),
      insecureLocal: true,
    })
    expect(store.migration.applied).toEqual([])
    const login = await app.inject({ method: 'POST', url: '/api/login', headers: H, payload: { password: PASSWORD } })
    expect(login.statusCode).toBe(200)
    const cookie = String(login.headers['set-cookie']).split(';')[0]
    const state = (await app.inject({ url: '/api/state', headers: { cookie } })).json()
    expect(state.profile.apps.map((a: any) => a.id)).toEqual(['films', 'files', 'music', 'notes', 'router'])
    expect(state.profile.apps.filter((a: any) => a.favorite).map((a: any) => a.id)).toEqual(['films', 'files', 'notes'])
    await app.close()
  })

  it('leaves the secrets key out unless asked, and says which in the manifest', async () => {
    const dir = installation()
    const box = tmp()
    const without = await createBackup({ dataDir: dir, file: path.join(box, 'a.tar.gz') })
    expect(without.files.some((f) => f.path === KEY)).toBe(false)
    await restoreBackup({ file: path.join(box, 'a.tar.gz'), into: path.join(box, 'a') })
    expect(fs.existsSync(path.join(box, 'a', KEY))).toBe(false)

    const withKey = await createBackup({ dataDir: dir, file: path.join(box, 'b.tar.gz'), includeKey: true })
    expect(withKey).toMatchObject({ includesKey: true, keyExists: true })
    await restoreBackup({ file: path.join(box, 'b.tar.gz'), into: path.join(box, 'b') })
    expect(fs.readFileSync(path.join(box, 'b', KEY), 'utf8')).toBe(fs.readFileSync(path.join(dir, KEY), 'utf8'))
    expect(fs.statSync(path.join(box, 'b', KEY)).mode & 0o077).toBe(0)

    fs.rmSync(path.join(dir, KEY))
    const none = await createBackup({ dataDir: dir, file: path.join(box, 'c.tar.gz'), includeKey: true })
    expect(none).toMatchObject({ includesKey: false, keyExists: false })
  })

  it('can be taken while the server is running, and holds what was saved up to that moment', async () => {
    const dir = tmp()
    const { app, store } = await buildApp({ dataDir: dir, configFile: path.join(dir, 'focus.yaml') })
    store.setMeta('marker', 'before backup')
    const out = path.join(tmp(), 'live.tar.gz')
    await createBackup({ dataDir: dir, file: out })
    store.setMeta('marker', 'after backup')
    const target = path.join(tmp(), 'restored')
    await restoreBackup({ file: out, into: target })
    await app.close()
    expect((contents(path.join(target, DB)).meta as any[]).find((m) => m.key === 'marker').value).toBe('before backup')
  })

  it('backs up a 0.1.0 database that has not been upgraded yet; restoring it upgrades it and keeps a copy as it was', async () => {
    const dir = realV010()
    const before = contents(path.join(dir, DB))
    const out = path.join(tmp(), 'old.tar.gz')
    expect((await createBackup({ dataDir: dir, file: out })).schemaVersion).toBe(0)
    const target = path.join(tmp(), 'restored')
    await restoreBackup({ file: out, into: target })
    // The restored folder is never left in a form 0.1.0 would open and misread as having no owner.
    const [copy] = listSnapshots(target)
    expect(contents(copy)).toEqual(before)
    expect(fs.existsSync(path.join(target, LOCK_FILE))).toBe(false)
    const store = new Store(target)
    expect(store.migration).toMatchObject({ applied: [], from: latestVersion(), to: latestVersion() })
    store.close()
  })

  it('never overwrites an existing backup file, and refuses a directory with no database', async () => {
    const dir = installation()
    const out = path.join(tmp(), 'backup.tar.gz')
    fs.writeFileSync(out, 'keep me')
    await expect(createBackup({ dataDir: dir, file: out })).rejects.toThrow(/already exists/)
    expect(fs.readFileSync(out, 'utf8')).toBe('keep me')
    const empty = tmp()
    await expect(createBackup({ dataDir: empty, file: path.join(tmp(), 'x.tar.gz') })).rejects.toThrow(/no database/)
    expect(listing(empty)).toEqual([])
  })
})

describe('a restore that must fail', () => {
  async function backup() {
    const dir = installation()
    const out = path.join(tmp(), 'backup.tar.gz')
    await createBackup({ dataDir: dir, file: out, includeKey: true })
    return out
  }

  it('refuses a directory that is not empty and leaves it exactly as it was', async () => {
    const out = await backup()
    const target = tmp()
    fs.writeFileSync(path.join(target, 'focus-home.db'), 'the database already here')
    await expect(restoreBackup({ file: out, into: target })).rejects.toThrow(/not empty/)
    expect(listing(target)).toEqual(['focus-home.db'])
    expect(fs.readFileSync(path.join(target, 'focus-home.db'), 'utf8')).toBe('the database already here')
  })

  it('leaves nothing behind when the archive is cut short, damaged or not an archive', async () => {
    const out = await backup()
    const bytes = fs.readFileSync(out)
    const box = tmp()
    const cases: Record<string, Buffer> = {
      short: bytes.subarray(0, Math.floor(bytes.length / 2)),
      flipped: Buffer.from(bytes.map((b, i) => (i > 200 && i < 260 ? b ^ 0xff : b))),
      text: Buffer.from('this is not a backup'),
      empty: Buffer.alloc(0),
      // A valid gzip whose tar ends before its end marker.
      noend: zlib.gzipSync(zlib.gunzipSync(bytes).subarray(0, 1024)),
    }
    for (const [name, data] of Object.entries(cases)) {
      const file = path.join(box, `${name}.tar.gz`)
      fs.writeFileSync(file, data)
      // Into a directory that does not exist yet: it must not be created.
      const fresh = path.join(box, `into-${name}`)
      await expect(restoreBackup({ file, into: fresh }), name).rejects.toThrow(
        /damaged|incomplete|not a backup|ends early/,
      )
      expect(fs.existsSync(fresh), name).toBe(false)
      // Into an existing empty directory: it must stay empty.
      const existing = fs.mkdtempSync(path.join(box, 'empty-'))
      await expect(restoreBackup({ file, into: existing }), name).rejects.toThrow()
      expect(listing(existing), name).toEqual([])
    }
  })

  it('refuses a backup whose files do not match its list', async () => {
    const out = await backup()
    const box = tmp()
    const unpacked = path.join(box, 'unpacked')
    fs.mkdirSync(unpacked)
    const entries = await extractTarGz(out, unpacked)
    const repack = async (name: string, change: (file: string, data: Buffer) => Buffer | null) => {
      const file = path.join(box, `${name}.tar.gz`)
      const sources = entries.flatMap((e) => {
        const data = change(e.name, fs.readFileSync(path.join(unpacked, e.name)))
        return data ? [{ name: e.name, data }] : []
      })
      await writeTarGz(file, sources)
      return file
    }
    const target = path.join(box, 'target')
    const tampered = await repack('tampered', (f, d) =>
      f === 'focus.yaml' ? Buffer.concat([d, Buffer.from('\n# changed')]) : d,
    )
    await expect(restoreBackup({ file: tampered, into: target })).rejects.toThrow(
      /focus\.yaml .* does not match its recorded checksum/,
    )
    const missing = await repack('missing', (f, d) => (f.startsWith('icons/') ? null : d))
    await expect(restoreBackup({ file: missing, into: target })).rejects.toThrow(/missing icons\//)
    const unlisted = await repack('nolist', (f, d) => (f === 'manifest.json' ? null : d))
    await expect(restoreBackup({ file: unlisted, into: target })).rejects.toThrow(/no list of its files/)
    const extra = path.join(box, 'extra.tar.gz')
    await writeTarGz(extra, [
      { name: 'icons/surprise.png', data: Buffer.from('x') },
      ...entries.map((e) => ({ name: e.name, data: fs.readFileSync(path.join(unpacked, e.name)) })),
    ])
    await expect(restoreBackup({ file: extra, into: target })).rejects.toThrow(/not on its list/)
    expect(fs.existsSync(target)).toBe(false)
  })

  it('refuses a backup from a newer schema than this version understands', async () => {
    const dir = realV010()
    new Store(dir, { migrations: [baseline, stepTwo] }).close()
    const out = path.join(tmp(), 'newer.tar.gz')
    expect((await createBackup({ dataDir: dir, file: out })).schemaVersion).toBe(2)
    const target = path.join(tmp(), 'target')
    await expect(restoreBackup({ file: out, into: target, migrations: [baseline] })).rejects.toThrow(/newer FOCUS Home/)
    expect(fs.existsSync(target)).toBe(false)
    // The version that made it restores it.
    await restoreBackup({ file: out, into: target, migrations: [baseline, stepTwo] })
    expect(listing(target)).toContain(DB)
  })

  it('only accepts plain relative file names inside an archive', async () => {
    for (const bad of ['../up.txt', '/etc/passwd', 'a/../../b', 'a\\b', '', 'a//b', './a', 'a/b/c/d/e'])
      expect(safeName(bad), bad).toBe(false)
    for (const good of ['focus-home.db', 'icons/0123456789abcdef0123.png', 'ca/home root.pem'])
      expect(safeName(good), good).toBe(true)
    await expect(
      writeTarGz(path.join(tmp(), 'x.tar.gz'), [{ name: '../escape', data: Buffer.from('x') }]),
    ).rejects.toThrow(/not a name/)
  })

  it('refuses an archive that holds a link instead of a file', async () => {
    const box = tmp()
    const good = path.join(box, 'good.tar.gz')
    await writeTarGz(good, [{ name: 'manifest.json', data: Buffer.from('{}') }])
    const tar = zlib.gunzipSync(fs.readFileSync(good))
    tar[156] = '2'.charCodeAt(0) // mark the entry as a symbolic link
    let sum = 0
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : tar[i]
    tar.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148)
    const bad = path.join(box, 'link.tar.gz')
    fs.writeFileSync(bad, zlib.gzipSync(tar))
    const target = path.join(box, 'target')
    await expect(restoreBackup({ file: bad, into: target })).rejects.toThrow(/not a plain file/)
    expect(fs.existsSync(target)).toBe(false)
  })
})

describe('focus-admin', () => {
  const run = async (args: string[], env: Record<string, string> = {}) => {
    const out: string[] = []
    const err: string[] = []
    const code = await runCli(args, { out: (l) => out.push(l), err: (l) => err.push(l), env })
    return { code, out: out.join('\n'), err: err.join('\n') }
  }

  it('prints the version and lists its commands', async () => {
    expect((await run(['version'])).out).toBe(`FOCUS Home ${VERSION} (database schema ${latestVersion()})`)
    const help = await run(['help'])
    expect(help.code).toBe(0)
    for (const c of ['migrate', 'backup', 'restore', 'diagnostics', 'version']) expect(help.out).toContain(c)
    expect((await run([])).code).toBe(2)
    expect(await run(['frobnicate'])).toMatchObject({ code: 2, err: expect.stringContaining('Unknown command') })
    expect(await run(['backup'])).toMatchObject({
      code: 2,
      err: expect.stringContaining('Usage: focus-admin backup <file>'),
    })
    expect((await run(['version', '--verbose'])).code).toBe(2)
  })

  it('migrate upgrades a 0.1.0 database once and reports the copy it took', async () => {
    const dir = realV010()
    const first = await run(['migrate'], { FOCUS_DATA_DIR: dir })
    expect(first.code).toBe(0)
    expect(first.out).toContain(`upgraded from schema 0 (made by 0.1.0) to ${latestVersion()}`)
    expect(first.out).toContain(listSnapshots(dir)[0])
    const second = await run(['--data-dir', dir, 'migrate'])
    expect(second).toMatchObject({ code: 0, out: expect.stringContaining('up to date') })
  })

  it('migrate exits non-zero with a plain message for a newer database or a held lock', async () => {
    const dir = realV010()
    new Store(dir, { migrations: [baseline, { ...stepTwo, version: 900 }] }).close()
    const newer = await run(['migrate', '--data-dir', dir])
    expect(newer.code).toBe(1)
    expect(newer.err).toContain('newer FOCUS Home')
    expect(newer.err).not.toContain('    at ')

    const locked = realV010()
    fs.writeFileSync(
      path.join(locked, LOCK_FILE),
      JSON.stringify({ pid: 1, host: 'elsewhere', at: Date.now(), token: 'x' }),
    )
    expect(await run(['migrate'], { FOCUS_DATA_DIR: locked })).toMatchObject({
      code: 1,
      err: expect.stringContaining('Another FOCUS Home process'),
    })
  })

  it('backup then restore through the commands, with the key only when asked', async () => {
    const dir = installation()
    const box = tmp()
    const file = path.join(box, 'b.tar.gz')
    const made = await run(['backup', file], { FOCUS_DATA_DIR: dir })
    expect(made.code).toBe(0)
    expect(made.out).toContain('The secrets key was left out')
    const into = path.join(box, 'restored')
    const restored = await run(['restore', file, '--into', into])
    expect(restored.code).toBe(0)
    expect(restored.out).toContain('does not hold the secrets key')
    expect(contents(path.join(into, DB))).toEqual(contents(path.join(dir, DB)))
    expect(fs.existsSync(path.join(into, KEY))).toBe(false)

    const again = await run(['restore', file, '--into', into])
    expect(again).toMatchObject({ code: 1, err: expect.stringContaining('not empty') })
    expect((await run(['restore', file])).code).toBe(2)

    const keyed = path.join(box, 'k.tar.gz')
    expect((await run(['backup', keyed, '--include-key'], { FOCUS_DATA_DIR: dir })).out).toContain(
      'also holds the secrets key',
    )
    await run(['restore', keyed, `--into=${path.join(box, 'keyed')}`])
    expect(fs.existsSync(path.join(box, 'keyed', KEY))).toBe(true)
  })

  it('diagnostics reports the installation without upgrading it or showing private settings', async () => {
    const dir = realV010()
    const bytes = fs.readFileSync(path.join(dir, DB))
    const env = {
      FOCUS_DATA_DIR: dir,
      FOCUS_ALLOWED_HOSTS: 'nas.home.example,192.0.2.0/24',
      FOCUS_ADMIN_PASSWORD: 'hunter2hunter2',
    }
    const old = await run(['diagnostics'], env)
    expect(old.code).toBe(0)
    expect(old.out).toContain(`FOCUS Home ${VERSION}`)
    expect(old.out).toMatch(/Database\s+needs-upgrade/)
    expect(old.out).toMatch(/integrity check\s+ok/)
    expect(old.out).toMatch(/can be written\s+yes/)
    expect(old.out).toMatch(/layouts\s+3/)
    expect(old.out).not.toContain('nas.home.example')
    expect(old.out).not.toContain('192.0.2.0')
    expect(old.out).not.toContain('hunter2')
    expect(old.out).not.toContain('films.home.example')
    // It only reads.
    expect(fs.readFileSync(path.join(dir, DB)).equals(bytes)).toBe(true)
    expect(listSnapshots(dir)).toEqual([])
    // (SQLite may create its empty side files when it reads a database kept in write-ahead mode.)
    expect(listing(dir).filter((f) => !/-(wal|shm)$/.test(f))).toEqual([DB, 'focus.yaml', 'icons'])

    const shown = await run(['diagnostics', '--show-private'], env)
    expect(shown.out).toContain('nas.home.example')
    expect(shown.out).not.toContain('hunter2')

    new Store(dir).close()
    const json = JSON.parse((await run(['diagnostics', '--json'], env)).out)
    expect(json.database).toMatchObject({
      state: 'ok',
      schemaVersion: latestVersion(),
      integrity: 'ok',
      layouts: 3,
      integrations: 2,
    })
    expect(json.snapshots.count).toBe(1)
    expect(json.uploads.files).toBe(2)
    expect(JSON.stringify(json)).not.toContain('home.example')
  })

  it('diagnostics exits non-zero when the data directory is missing or the database is too new', async () => {
    const missing = path.join(tmp(), 'nowhere')
    const none = await run(['diagnostics'], { FOCUS_DATA_DIR: missing })
    expect(none.code).toBe(1)
    expect(none.out).toMatch(/exists\s+no/)
    expect(fs.existsSync(missing)).toBe(false)

    const dir = realV010()
    new Store(dir, { migrations: [baseline, { ...stepTwo, version: 900 }] }).close()
    const newer = await run(['diagnostics'], { FOCUS_DATA_DIR: dir })
    expect(newer.code).toBe(1)
    expect(newer.out).toMatch(/Database\s+newer-than-this-version/)
  })

  it('reports a bad setting plainly', async () => {
    const bad = await run(['migrate'], { FOCUS_DATA_DIR: tmp(), PORT: 'eighty' })
    expect(bad).toMatchObject({ code: 1, err: expect.stringContaining('PORT must be a whole number') })
  })
})
