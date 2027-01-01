import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import {
  acquireLock,
  DamagedDatabaseError,
  LOCK_FILE,
  LockedError,
  latestVersion,
  listSnapshots,
  MIGRATIONS,
  MigrationError,
  SchemaTooNewError,
  Store,
  UnknownDatabaseError,
} from '../server/db/index.ts'
import { emptyProfile } from '../shared/defaults.ts'
import { baseline, contents, DB, runHelper, stepTwo, syntheticV010, tablesIn, tmp } from './helpers-db.ts'

describe('a new installation', () => {
  it('creates the database at the current schema, with no pre-upgrade copy and no lock left behind', () => {
    const dir = tmp()
    const store = new Store(dir)
    expect(store.migration).toMatchObject({ from: 0, to: latestVersion(), created: true, legacy: false })
    expect(store.migration.snapshot).toBeUndefined()
    expect(store.schemaVersion).toBe(latestVersion())
    store.close()
    expect(tablesIn(path.join(dir, DB)).filter((t) => t !== 'sqlite_sequence')).toEqual([
      'accounts',
      'app_meta',
      'approved_targets',
      'assistant_credential_layouts',
      'assistant_credentials',
      'assistant_links',
      'assistant_proposals',
      'assistant_settings',
      'audit_log',
      'health_check',
      'health_check_settings',
      'health_cursor',
      'health_event',
      'health_incident',
      'health_meta',
      'health_sample',
      'integrations',
      'layout_revision_seq',
      'one_time_codes',
      'profiles',
      'schema_version',
      'sessions',
    ])
    expect(listSnapshots(dir)).toEqual([])
    expect(fs.existsSync(path.join(dir, LOCK_FILE))).toBe(false)
  })

  it('works in memory, for tests, without touching the disk', () => {
    const store = new Store(':memory:')
    store.setMeta('a', 'b')
    expect(store.getMeta('a')).toBe('b')
    expect(store.schemaVersion).toBe(latestVersion())
    store.close()
  })
})

describe('a restart', () => {
  it('opens the same database again, changes nothing and keeps what was saved', () => {
    const dir = tmp()
    const first = new Store(dir)
    first.saveProfile(emptyProfile('home', 'Home'))
    first.setMeta('default_profile', 'home')
    first.close()
    const before = contents(path.join(dir, DB))

    const second = new Store(dir)
    expect(second.migration).toMatchObject({ applied: [], created: false, from: latestVersion(), to: latestVersion() })
    expect(second.getProfile('home')?.name).toBe('Home')
    second.close()
    expect(contents(path.join(dir, DB))).toEqual(before)
    expect(listSnapshots(dir)).toEqual([])
  })

  it('records each step once, with its name and time', () => {
    const dir = tmp()
    new Store(dir).close()
    new Store(dir).close()
    const db = new DatabaseSync(path.join(dir, DB), { readOnly: true })
    const rows = db.prepare('SELECT version, name, applied_at FROM schema_version').all() as any[]
    db.close()
    expect(rows).toHaveLength(MIGRATIONS.length)
    expect(rows[0]).toMatchObject({ version: 1, name: 'baseline' })
    expect(Number.isNaN(Date.parse(rows[0].applied_at))).toBe(false)
  })
})

describe('an upgrade with a later step', () => {
  it('takes a verified copy first, applies the step, and keeps the newest copies only', () => {
    const dir = tmp()
    new Store(dir, { migrations: [baseline] }).close()
    const before = contents(path.join(dir, DB))

    const store = new Store(dir, { migrations: [baseline, stepTwo] })
    expect(store.migration).toMatchObject({ from: 1, to: 2, applied: [2], created: false })
    expect(store.db.prepare('SELECT body FROM test_notes').get()).toMatchObject({ body: 'hello' })
    store.close()

    const [copy] = listSnapshots(dir)
    expect(path.basename(copy)).toMatch(/^before-upgrade-schema1-to-2-\d{8}T\d{6}Z\.db$/)
    expect(copy).toBe(store.migration.snapshot)
    expect(contents(copy)).toEqual(before)
    expect(tablesIn(copy)).not.toContain('test_notes')
    expect(fs.statSync(copy).mode & 0o077).toBe(0)
  })

  it('keeps only as many copies as asked for', () => {
    const dir = tmp()
    const steps = [baseline]
    new Store(dir, { migrations: steps }).close()
    for (let v = 2; v <= 6; v++) {
      steps.push({ version: v, name: `step_${v}`, up: (db) => db.exec(`CREATE TABLE t${v} (id INTEGER)`) })
      new Store(dir, { migrations: [...steps], keepSnapshots: 2 }).close()
    }
    const kept = listSnapshots(dir).map((f) => path.basename(f))
    expect(kept).toHaveLength(2)
    expect(kept.some((f) => f.includes('schema5-to-6'))).toBe(true)
    expect(kept.some((f) => f.includes('schema4-to-5'))).toBe(true)
  })

  it('applies a step that was added with a lower number than one already applied', () => {
    const dir = tmp()
    const five: typeof stepTwo = { version: 5, name: 'five', up: (db) => db.exec('CREATE TABLE five (id INTEGER)') }
    new Store(dir, { migrations: [baseline, five] }).close()
    const store = new Store(dir, { migrations: [baseline, stepTwo, five] })
    expect(store.migration.applied).toEqual([2])
    expect(store.schemaVersion).toBe(5)
    store.close()
  })
})

describe('an upgrade that fails', () => {
  const broken = {
    version: 2,
    name: 'broken',
    up(db: DatabaseSync) {
      db.exec("CREATE TABLE half_done (id INTEGER); DELETE FROM profiles; UPDATE meta SET value = 'changed'")
      throw new Error('disk on fire')
    },
  }

  it('leaves the database exactly as it was, releases the lock and says how to carry on', () => {
    const dir = syntheticV010()
    new Store(dir, { migrations: [baseline] }).close()
    const file = path.join(dir, DB)
    const before = contents(file)
    const tables = tablesIn(file)

    let error: MigrationError | undefined
    try {
      new Store(dir, { migrations: [baseline, broken] })
    } catch (err) {
      error = err as MigrationError
    }
    expect(error).toBeInstanceOf(MigrationError)
    expect(error!.message).toContain('002_broken')
    expect(error!.message).toContain('disk on fire')
    expect(error!.message).toContain('Nothing was changed')
    expect(error!.message).toContain('still at schema 1')
    expect(error!.message).toContain(error!.snapshot!)

    expect(contents(file)).toEqual(before)
    expect(tablesIn(file)).toEqual(tables)
    expect(fs.existsSync(path.join(dir, LOCK_FILE))).toBe(false)
    // The copy taken before the attempt is there and is complete.
    expect(contents(error!.snapshot!)).toEqual(before)

    // The version that was running before still opens it, and a fixed step then goes through.
    new Store(dir, { migrations: [baseline] }).close()
    const fixed = new Store(dir, { migrations: [baseline, stepTwo] })
    expect(fixed.schemaVersion).toBe(2)
    fixed.close()
    expect(contents(file)).toEqual(before)
  })

  it('undoes every step of the run, not only the one that failed', () => {
    const dir = tmp()
    new Store(dir, { migrations: [baseline] }).close()
    const three = { ...broken, version: 3 }
    expect(() => new Store(dir, { migrations: [baseline, stepTwo, three] })).toThrow(MigrationError)
    expect(tablesIn(path.join(dir, DB))).not.toContain('test_notes')
    const store = new Store(dir, { migrations: [baseline] })
    expect(store.schemaVersion).toBe(1)
    store.close()
  })

  it('survives the process being killed halfway: the database is intact and the dead lock is taken over', async () => {
    const dir = syntheticV010()
    new Store(dir, { migrations: [baseline] }).close()
    const file = path.join(dir, DB)
    const before = contents(file)

    const child = runHelper('crash-mid-upgrade.ts', dir)
    const [, signal] = await once(child, 'exit')
    expect(signal).toBe('SIGKILL')
    // The dead process left its lock behind.
    expect(fs.existsSync(path.join(dir, LOCK_FILE))).toBe(true)

    const store = new Store(dir, { migrations: [baseline, stepTwo] })
    expect(store.migration).toMatchObject({ from: 1, to: 2, applied: [2] })
    store.close()
    expect(contents(file)).toEqual(before)
    expect(tablesIn(file)).not.toContain('half_done')
    expect(fs.existsSync(path.join(dir, LOCK_FILE))).toBe(false)
  }, 30_000)
})

describe('two processes upgrading at once', () => {
  it('lets only one hold the lock; the other is refused and changes nothing', async () => {
    const dir = syntheticV010()
    const file = path.join(dir, DB)
    const before = contents(file)
    const tables = tablesIn(file)

    const holder = runHelper('hold-lock.ts', dir)
    await once(holder.stdout!, 'data')

    expect(() => new Store(dir)).toThrow(LockedError)
    expect(() => new Store(dir)).toThrow(/Another FOCUS Home process is upgrading/)
    expect(contents(file)).toEqual(before)
    expect(tablesIn(file)).toEqual(tables)
    expect(listSnapshots(dir)).toEqual([])
    // The other process still holds its lock.
    expect(fs.existsSync(path.join(dir, LOCK_FILE))).toBe(true)

    holder.kill('SIGKILL')
    await once(holder, 'exit')
    const store = new Store(dir)
    expect(store.migration).toMatchObject({ legacy: true, to: latestVersion() })
    store.close()
  }, 30_000)

  it('refuses a second attempt from inside the same process while the first is running', () => {
    const dir = tmp()
    new Store(dir, { migrations: [baseline] }).close()
    let inner: unknown
    const nested = {
      version: 2,
      name: 'nested',
      up() {
        try {
          new Store(dir, { migrations: [baseline, stepTwo] })
        } catch (err) {
          inner = err
        }
      },
    }
    new Store(dir, { migrations: [baseline, nested] }).close()
    expect(inner).toBeInstanceOf(LockedError)
  })

  it('does not need the lock when there is nothing to upgrade', () => {
    const dir = tmp()
    new Store(dir).close()
    const release = acquireLock(dir)
    const store = new Store(dir)
    expect(store.migration.applied).toEqual([])
    store.close()
    release()
  })

  it('trusts a fresh lock from another machine, and takes over an old one', () => {
    const dir = syntheticV010()
    const lock = path.join(dir, LOCK_FILE)
    const write = (at: number) =>
      fs.writeFileSync(lock, JSON.stringify({ pid: 1, host: `not-${os.hostname()}`, at, token: 'x' }))
    write(Date.now())
    expect(() => new Store(dir)).toThrow(LockedError)
    write(Date.now() - 10 * 60_000)
    new Store(dir).close()
    expect(fs.existsSync(lock)).toBe(false)
  })

  it('releases only its own lock', () => {
    const dir = tmp()
    const release = acquireLock(dir)
    expect(() => acquireLock(dir)).toThrow(LockedError)
    release()
    const second = acquireLock(dir)
    release() // a second call from the first owner must not remove the new owner's lock
    expect(fs.existsSync(path.join(dir, LOCK_FILE))).toBe(true)
    second()
    expect(fs.existsSync(path.join(dir, LOCK_FILE))).toBe(false)
  })
})

describe('a database this version must not open', () => {
  it('refuses one written by a newer version and leaves it untouched', () => {
    const dir = syntheticV010()
    new Store(dir, { migrations: [baseline, stepTwo] }).close()
    const file = path.join(dir, DB)
    const bytes = fs.readFileSync(file)
    const copies = listSnapshots(dir)

    let error: SchemaTooNewError | undefined
    try {
      new Store(dir, { migrations: [baseline] })
    } catch (err) {
      error = err as SchemaTooNewError
    }
    expect(error).toBeInstanceOf(SchemaTooNewError)
    expect(error).toMatchObject({ found: 2, supported: 1 })
    expect(error!.message).toContain('newer FOCUS Home')
    expect(error!.message).toContain('Nothing was changed')
    expect(fs.readFileSync(file).equals(bytes)).toBe(true)
    expect(listSnapshots(dir)).toEqual(copies)
    expect(fs.existsSync(path.join(dir, LOCK_FILE))).toBe(false)
  })

  it('refuses a database that is not a FOCUS Home database, rather than adding tables to it', () => {
    const dir = tmp()
    const file = path.join(dir, DB)
    const other = new DatabaseSync(file)
    other.exec('CREATE TABLE recipes (id INTEGER PRIMARY KEY, title TEXT)')
    other.close()
    expect(() => new Store(dir)).toThrow(UnknownDatabaseError)
    expect(tablesIn(file)).toEqual(['recipes'])
  })

  it('refuses a damaged file without replacing it', () => {
    const dir = tmp()
    const file = path.join(dir, DB)
    fs.writeFileSync(file, Buffer.alloc(8192, 7))
    expect(() => new Store(dir)).toThrow(DamagedDatabaseError)
    expect(() => new Store(dir)).toThrow(/Nothing was changed and nothing was reset/)
    expect(fs.readFileSync(file).equals(Buffer.alloc(8192, 7))).toBe(true)
  })

  it('rejects a list of steps that reuses a number', () => {
    expect(() => new Store(':memory:', { migrations: [baseline, { ...stepTwo, version: 1 }] })).toThrow(
      /share the number 1/,
    )
  })
})
