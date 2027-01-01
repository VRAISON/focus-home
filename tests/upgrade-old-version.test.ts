// What FOCUS Home 0.1.0 does when it is started on data a newer version has upgraded.
//
// 0.1.0 knows nothing about schema versions. Without a guard it would find no administrator password
// where it looks for one, report the installation as unclaimed, and let the first visitor set a
// password. Migration 006 makes it stop at start instead. This test runs the real 0.1.0 code, taken
// from the `v0.1.0` tag, on 127.0.0.1 ports 18102-18104.
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createBackup, restoreBackup } from '../server/db/backup.ts'
import { listSnapshots, Store } from '../server/db/index.ts'
import { DB, PASSWORD, realV010, tmp } from './helpers-db.ts'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const H = { 'x-focus': '1', 'content-type': 'application/json' }

function tagAvailable(): boolean {
  try {
    execFileSync('git', ['-C', repo, 'rev-parse', '--verify', '--quiet', 'v0.1.0^{commit}'], { stdio: 'ignore' })
    return fs.existsSync(path.join(repo, 'node_modules', 'tsx'))
  } catch {
    return false
  }
}
const available = tagAvailable()
if (!available)
  console.warn('SKIPPED: the 0.1.0 rollback test needs git and the v0.1.0 tag (not present in a source export).')

let source = ''
const running: ReturnType<typeof spawn>[] = []
beforeAll(() => {
  if (!available) return
  source = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR ?? '/tmp'), 'focus-w1-v010src-'))
  const tar = execFileSync('git', ['-C', repo, 'archive', '--format=tar', 'v0.1.0'], { maxBuffer: 1 << 30 })
  execFileSync('tar', ['-x', '-C', source], { input: tar })
  fs.symlinkSync(path.join(repo, 'node_modules'), path.join(source, 'node_modules'))
})
afterAll(() => {
  for (const c of running) c.kill('SIGKILL')
  if (source) fs.rmSync(source, { recursive: true, force: true })
})

/** Starts the real 0.1.0 server on `dataDir` and waits until it either answers or exits. */
async function startOld(dataDir: string, port: number) {
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/main.ts'], {
    cwd: source,
    env: {
      PATH: process.env.PATH,
      FOCUS_DATA_DIR: dataDir,
      PORT: String(port),
      HOST: '127.0.0.1',
      FOCUS_WEB_DIR: path.join(source, 'no-web'),
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  running.push(child)
  let stderr = ''
  child.stderr!.on('data', (d) => {
    stderr += d
  })
  let exit: number | null | undefined
  child.once('exit', (code) => {
    exit = code ?? -1
  })
  const base = `http://127.0.0.1:${port}`
  const call = async (method: string, url: string, body?: unknown) => {
    try {
      const res = await fetch(base + url, { method, headers: H, body: body ? JSON.stringify(body) : undefined })
      return { status: res.status, body: await res.text() }
    } catch {
      return { status: 0, body: '' } // nothing is listening
    }
  }
  let listening = false
  for (let i = 0; i < 200 && exit === undefined && !listening; i++) {
    listening = (await call('GET', '/api/session')).status !== 0
    if (!listening) await new Promise((r) => setTimeout(r, 100))
  }
  return {
    listening,
    call,
    exitCode: () => exit,
    stderr: () => stderr,
    async stop() {
      if (exit === undefined) {
        child.kill('SIGTERM')
        await once(child, 'exit')
      }
    },
  }
}

/** Nobody can take over or read the installation through this server. */
async function expectClosed(old: Awaited<ReturnType<typeof startOld>>) {
  const setup = await old.call('POST', '/api/setup', { password: 'taken over by a stranger' })
  expect(setup.status === 0 || setup.status >= 400, `setup answered ${setup.status}`).toBe(true)
  const state = await old.call('GET', '/api/state')
  expect(state.status === 0 || state.status >= 400, `state answered ${state.status}`).toBe(true)
  expect(state.body).not.toContain('films')
  const session = await old.call('GET', '/api/session')
  expect(session.body).not.toContain('"configured":false')
}

describe.skipIf(!available)('FOCUS Home 0.1.0 started on data from a newer version', () => {
  it('runs normally on its own data (this proves the test really starts 0.1.0)', async () => {
    const old = await startOld(realV010(), 18102)
    expect(old.listening).toBe(true)
    expect(JSON.parse((await old.call('GET', '/api/session')).body)).toMatchObject({
      configured: true,
      version: '0.1.0',
    })
    expect((await old.call('GET', '/api/state')).body).toContain('films')
    await old.stop()
  }, 60_000)

  it('refuses to start on an upgraded folder: no password can be set and no layout can be read', async () => {
    const dir = realV010()
    new Store(dir).close()
    const bytes = fs.readFileSync(path.join(dir, DB))

    const old = await startOld(dir, 18103)
    await expectClosed(old)
    // It stops before it listens, with the failure the guard causes.
    expect(old.listening).toBe(false)
    expect(old.exitCode()).not.toBe(0)
    expect(old.exitCode()).not.toBeUndefined()
    expect(old.stderr()).toContain('no such column: value')
    await old.stop()

    // 0.1.0 changed nothing: no administrator was created, and the new version opens the data as before.
    const db = new DatabaseSync(path.join(dir, DB), { readOnly: true })
    expect(
      db.prepare("SELECT count(*) AS n FROM app_meta WHERE key IN ('admin_hash', 'session_secret')").get(),
    ).toMatchObject({ n: 0 })
    expect(db.prepare("SELECT count(*) AS n FROM accounts WHERE role = 'owner'").get()).toMatchObject({ n: 1 })
    db.close()
    expect(fs.readFileSync(path.join(dir, DB)).equals(bytes)).toBe(true)
    const store = new Store(dir)
    expect(store.migration.applied).toEqual([])
    expect(store.getProfile('home')?.apps.map((a) => a.id)).toEqual(['films', 'files', 'music', 'notes', 'router'])
    store.close()
  }, 60_000)

  it('refuses a fresh installation of the new version and a restored backup in the same way', async () => {
    const fresh = tmp()
    new Store(fresh).close()
    const onFresh = await startOld(fresh, 18103)
    await expectClosed(onFresh)
    expect(onFresh.listening).toBe(false)
    await onFresh.stop()

    // A backup taken from 0.1.0 data before any upgrade, restored with the new focus-admin.
    const box = tmp()
    await createBackup({ dataDir: realV010(), file: path.join(box, 'old.tar.gz') })
    const restored = path.join(box, 'restored')
    await restoreBackup({ file: path.join(box, 'old.tar.gz'), into: restored })
    const onRestored = await startOld(restored, 18103)
    await expectClosed(onRestored)
    expect(onRestored.listening).toBe(false)
    await onRestored.stop()
  }, 60_000)

  it('still runs on a fresh folder made from the copy taken before the upgrade, with the old password', async () => {
    const dir = realV010()
    new Store(dir).close()
    const [copy] = listSnapshots(dir)
    const rollback = tmp()
    fs.copyFileSync(copy, path.join(rollback, DB))
    fs.cpSync(path.join(dir, 'icons'), path.join(rollback, 'icons'), { recursive: true })

    const old = await startOld(rollback, 18104)
    expect(old.listening).toBe(true)
    expect(JSON.parse((await old.call('GET', '/api/session')).body)).toMatchObject({ configured: true })
    expect((await old.call('POST', '/api/setup', { password: 'taken over by a stranger' })).status).toBe(409)
    expect((await old.call('POST', '/api/login', { password: PASSWORD })).status).toBe(200)
    await old.stop()
  }, 60_000)
})
