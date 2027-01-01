// Database upgrades.
//
// Each step applied to a database is recorded in the `schema_version` table. On start the recorded
// steps are compared with the steps this build knows (see `migrations/index.ts`):
//
//   - Nothing to do: the database is opened as it is.
//   - Steps pending: the upgrade lock is taken, a verified copy of the database is written to
//     `<data>/snapshots/`, and all pending steps run inside one transaction. If any step fails the
//     transaction is rolled back, so the database is exactly as it was, and the error says so.
//   - The database holds a step this build does not know (it was written by a newer FOCUS Home):
//     it is refused and left untouched. It is never downgraded or reset.
//
// A database made by 0.1.0 has the tables but no `schema_version`. It is copied like any other,
// then recorded as schema 1; its rows are not rewritten.
import type { DatabaseSync } from 'node:sqlite'
import { acquireLock } from './lock.ts'
import { MIGRATIONS } from './migrations/index.ts'
import { DEFAULT_SNAPSHOT_KEEP, listTables, pruneSnapshots, takeSnapshot } from './snapshot.ts'

export interface Migration {
  /** A whole number, unique, never reused. */
  version: number
  name: string
  /** Runs inside the upgrade transaction. Throw to cancel the whole upgrade. */
  up(db: DatabaseSync): void
}

export interface MigrateOptions {
  /** Replaces the built-in list. For tests. */
  migrations?: Migration[]
  /** How many pre-upgrade copies to keep. */
  keepSnapshots?: number
  /** Read the schema and refuse a newer one, but never change anything. */
  readOnly?: boolean
}

export interface SchemaState {
  /** `empty`: no tables. `legacy`: made by 0.1.0. `versioned`: has recorded steps. `foreign`: not ours. */
  kind: 'empty' | 'legacy' | 'versioned' | 'foreign'
  /** Highest recorded step; 0 when none is recorded. */
  version: number
  applied: number[]
  tables: string[]
}

export interface MigrateResult {
  /** Schema before and after. 0 means no recorded schema (a new database, or one made by 0.1.0). */
  from: number
  to: number
  /** Steps applied in this run. */
  applied: number[]
  /** True when the database was made by 0.1.0 and has just been recorded as schema 1. */
  legacy: boolean
  /** True when the database did not exist before this run. */
  created: boolean
  /** Path of the verified copy taken before upgrading, when there was data to copy. */
  snapshot?: string
}

/** The database was written by a newer FOCUS Home than this one. */
export class SchemaTooNewError extends Error {
  found: number
  supported: number
  constructor(found: number, supported: number) {
    super(
      `This database was written by a newer FOCUS Home (schema ${found}; this version understands up to schema ${supported}). ` +
        'Nothing was changed. Start the newer version again, or restore the backup that matches this version into an empty data directory.',
    )
    this.name = 'SchemaTooNewError'
    this.found = found
    this.supported = supported
  }
}

/** The file is a database, but not one FOCUS Home made. */
export class UnknownDatabaseError extends Error {
  constructor(tables: string[]) {
    super(
      `The database file does not look like a FOCUS Home database (tables found: ${tables.slice(0, 5).join(', ')}). ` +
        'Nothing was changed. Point FOCUS_DATA_DIR at the right directory, or at an empty one to start fresh.',
    )
    this.name = 'UnknownDatabaseError'
  }
}

/** The file cannot be read as a database at all. */
export class DamagedDatabaseError extends Error {
  constructor(file: string, reason: string) {
    super(
      `The database file ${file} cannot be read (${reason}). Nothing was changed and nothing was reset. ` +
        'Restore your latest backup into an empty directory with "focus-admin restore", or use one of the copies in the snapshots folder.',
    )
    this.name = 'DamagedDatabaseError'
  }
}

/** An upgrade step failed. The database is unchanged. */
export class MigrationError extends Error {
  step: string
  snapshot?: string
  constructor(step: string, reason: string, stillAt: number, snapshot?: string) {
    super(
      `The database upgrade stopped at step ${step}: ${reason}\n` +
        `Nothing was changed: the database is still at schema ${stillAt}, exactly as before.\n` +
        (snapshot ? `A verified copy taken just before the upgrade is at ${snapshot}.\n` : '') +
        'To keep running, start the version of FOCUS Home you used before; it will open this database as usual. ' +
        'Please report the message above so the upgrade can be fixed.',
    )
    this.name = 'MigrationError'
    this.step = step
    this.snapshot = snapshot
  }
}

const LEGACY_TABLES = ['meta', 'profiles', 'integrations']
const label = (m: Migration) => `${String(m.version).padStart(3, '0')}_${m.name}`

export function latestVersion(migrations: Migration[] = MIGRATIONS): number {
  return migrations.reduce((max, m) => Math.max(max, m.version), 0)
}

export function inspectSchema(db: DatabaseSync): SchemaState {
  const tables = listTables(db)
  let applied: number[] = []
  if (tables.includes('schema_version'))
    applied = (db.prepare('SELECT version FROM schema_version ORDER BY version').all() as { version: number }[]).map(
      (r) => Number(r.version),
    )
  const version = applied.length ? applied[applied.length - 1] : 0
  const others = tables.filter((t) => t !== 'schema_version')
  if (applied.length) return { kind: 'versioned', version, applied, tables }
  if (!others.length) return { kind: 'empty', version, applied, tables }
  if (LEGACY_TABLES.some((t) => others.includes(t))) return { kind: 'legacy', version, applied, tables }
  return { kind: 'foreign', version, applied, tables }
}

function checkList(migrations: Migration[]) {
  const seen = new Set<number>()
  for (const m of migrations) {
    if (!Number.isInteger(m.version) || m.version < 1) throw new Error(`Upgrade step "${m.name}" needs a whole number.`)
    if (seen.has(m.version)) throw new Error(`Two upgrade steps share the number ${m.version}.`)
    seen.add(m.version)
  }
}

/** Refuses a database this build cannot open safely. Changes nothing. */
function refuseIfUnusable(state: SchemaState, migrations: Migration[]) {
  if (state.kind === 'foreign') throw new UnknownDatabaseError(state.tables)
  const known = new Set(migrations.map((m) => m.version))
  const unknown = state.applied.filter((v) => !known.has(v))
  if (unknown.length) throw new SchemaTooNewError(Math.max(...unknown), latestVersion(migrations))
}

const pendingFor = (state: SchemaState, migrations: Migration[]) =>
  migrations.filter((m) => !state.applied.includes(m.version)).sort((a, b) => a.version - b.version)

/**
 * Brings `db` up to date. `dataDir` is where the lock and the pre-upgrade copy go; pass undefined for
 * an in-memory database, which needs neither.
 */
export function migrate(db: DatabaseSync, dataDir: string | undefined, opts: MigrateOptions = {}): MigrateResult {
  const migrations = opts.migrations ?? MIGRATIONS
  checkList(migrations)
  let state = inspectSchema(db)
  refuseIfUnusable(state, migrations)
  const unchanged = (s: SchemaState): MigrateResult => ({
    from: s.version,
    to: s.version,
    applied: [],
    legacy: false,
    created: false,
  })
  if (opts.readOnly || !pendingFor(state, migrations).length) return unchanged(state)

  const release = dataDir ? acquireLock(dataDir) : () => {}
  try {
    // Look again now that the lock is held: another process may have just finished the upgrade.
    state = inspectSchema(db)
    refuseIfUnusable(state, migrations)
    const pending = pendingFor(state, migrations)
    if (!pending.length) return unchanged(state)
    const target = Math.max(state.version, ...pending.map((m) => m.version))

    let snapshot: string | undefined
    if (dataDir && state.kind !== 'empty') {
      try {
        snapshot = takeSnapshot(db, dataDir, state.version, target)
      } catch (err: any) {
        throw new MigrationError(
          'copy before upgrade',
          `a verified copy of the database could not be made (${err?.message ?? err}).`,
          state.version,
        )
      }
    }

    let step = 'start'
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec(
        'CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)',
      )
      const record = db.prepare('INSERT INTO schema_version (version, name, applied_at) VALUES (?, ?, ?)')
      for (const m of pending) {
        step = label(m)
        m.up(db)
        record.run(m.version, m.name, new Date().toISOString())
      }
      step = 'save'
      db.exec('COMMIT')
    } catch (err: any) {
      try {
        db.exec('ROLLBACK')
      } catch {
        // The transaction was already closed by the failure.
      }
      throw new MigrationError(step, String(err?.message ?? err), state.version, snapshot)
    }
    if (dataDir) pruneSnapshots(dataDir, opts.keepSnapshots ?? DEFAULT_SNAPSHOT_KEEP)
    return {
      from: state.version,
      to: target,
      applied: pending.map((m) => m.version),
      legacy: state.kind === 'legacy',
      created: state.kind === 'empty',
      snapshot,
    }
  } finally {
    release()
  }
}
