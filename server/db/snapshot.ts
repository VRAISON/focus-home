// Copies of the database taken just before an upgrade.
//
// A copy is made with SQLite's own `VACUUM INTO`, which writes a complete, consistent database file
// even while the original is in use. Each copy is checked before it is trusted: SQLite's integrity
// check must pass and every table must hold the same number of rows as the original.
//
// Retention: copies live in `<data>/snapshots/` and the newest five are kept (FOCUS_SNAPSHOT_KEEP
// changes the number). Older ones are removed only after an upgrade has finished successfully.

import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export const SNAPSHOT_DIR = 'snapshots'
export const DEFAULT_SNAPSHOT_KEEP = 5

export function listTables(db: DatabaseSync): string[] {
  return (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all() as { name: string }[]
  ).map((r) => r.name)
}

export function rowCounts(db: DatabaseSync): Record<string, number> {
  const out: Record<string, number> = {}
  for (const t of listTables(db))
    out[t] = Number((db.prepare(`SELECT count(*) AS n FROM "${t.replaceAll('"', '""')}"`).get() as any).n)
  return out
}

export function integrityProblems(db: DatabaseSync): string[] {
  const rows = db.prepare('PRAGMA integrity_check').all() as { integrity_check: string }[]
  return rows.map((r) => r.integrity_check).filter((line) => line !== 'ok')
}

/** Writes a consistent copy of `db` to `target` (which must not exist) and checks it. Throws if the copy is not exact. */
export function writeVerifiedCopy(db: DatabaseSync, target: string): Record<string, number> {
  const expected = rowCounts(db)
  try {
    db.prepare('VACUUM INTO ?').run(target)
    fs.chmodSync(target, 0o600)
    const copy = new DatabaseSync(target, { readOnly: true })
    try {
      const problems = integrityProblems(copy)
      if (problems.length) throw new Error(`the copy failed its integrity check (${problems[0]})`)
      const got = rowCounts(copy)
      const names = new Set([...Object.keys(expected), ...Object.keys(got)])
      for (const t of names)
        if (expected[t] !== got[t])
          throw new Error(`the copy of table "${t}" has ${got[t] ?? 'no'} rows; expected ${expected[t] ?? 'none'}`)
    } finally {
      copy.close()
    }
  } catch (err) {
    fs.rmSync(target, { force: true })
    throw err
  }
  return expected
}

const stamp = (d: Date) =>
  d
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z')

/** Takes the pre-upgrade copy. Returns its path. */
export function takeSnapshot(db: DatabaseSync, dataDir: string, from: number, to: number, now = new Date()): string {
  const dir = path.join(dataDir, SNAPSHOT_DIR)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const base = `before-upgrade-schema${from}-to-${to}-${stamp(now)}`
  let file = path.join(dir, `${base}.db`)
  for (let n = 2; fs.existsSync(file); n++) file = path.join(dir, `${base}-${n}.db`)
  writeVerifiedCopy(db, file)
  return file
}

export function listSnapshots(dataDir: string): string[] {
  const dir = path.join(dataDir, SNAPSHOT_DIR)
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir)
    .filter((f) => /^before-upgrade-.*\.db$/.test(f))
    .map((f) => ({ file: path.join(dir, f), at: fs.statSync(path.join(dir, f)).mtimeMs }))
    .sort((a, b) => b.at - a.at || b.file.localeCompare(a.file))
    .map((s) => s.file)
}

/** Removes all but the newest `keep` copies. Returns the files removed. */
export function pruneSnapshots(dataDir: string, keep: number): string[] {
  const extra = listSnapshots(dataDir).slice(Math.max(1, keep))
  for (const f of extra) fs.rmSync(f, { force: true })
  return extra
}
