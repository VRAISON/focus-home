// Shared by the storage tests: throwaway directories, a synthetic 0.1.0 database, and a way to
// read everything in a database so two can be compared.

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { afterEach } from 'vitest'
import { legacyHashPassword as hashPassword } from '../server/auth/index.ts'
import type { Migration } from '../server/db/index.ts'
import { baseline } from '../server/db/migrations/001_baseline.ts'

const here = path.dirname(fileURLToPath(import.meta.url))
export const REAL_V010 = path.join(here, 'fixtures', 'v0.1.0')
export const DB = 'focus-home.db'

const dirs: string[] = []
const children: ReturnType<typeof spawn>[] = []
export const tmp = (name = 'focus-w1-') => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), name))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const c of children.splice(0)) c.kill('SIGKILL')
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

/** Runs a helper from tests/fixtures as a separate process. */
export function runHelper(script: string, ...args: string[]) {
  // One process, not a wrapper around one: the test needs to kill exactly the process holding the lock.
  const child = spawn(process.execPath, ['--import', 'tsx', path.join(here, 'fixtures', script), ...args], {
    cwd: path.join(here, '..'),
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  children.push(child)
  return child
}

/** The statements FOCUS Home 0.1.0 ran when it opened its database. */
export const V010_SCHEMA = `
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS profiles (id TEXT PRIMARY KEY, name TEXT NOT NULL, doc TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS integrations (id TEXT PRIMARY KEY, type TEXT NOT NULL, name TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, config TEXT NOT NULL);
`
export const PASSWORD = 'correct horse battery'

/** Builds a data directory the way 0.1.0 would have left it, with a little synthetic content. */
export function syntheticV010(dir = tmp()): string {
  fs.mkdirSync(path.join(dir, 'icons'), { recursive: true })
  const db = new DatabaseSync(path.join(dir, DB))
  db.exec(V010_SCHEMA)
  const meta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)')
  meta.run('session_secret', 'ab'.repeat(32))
  meta.run('admin_hash', hashPassword(PASSWORD))
  meta.run('default_profile', 'home')
  meta.run('seeded_host', '1')
  const doc = {
    id: 'home',
    name: 'Home',
    settings: { ownerName: 'Robin', accent: '#7dd3fc', density: 'cozy' },
    categories: [
      { id: 'media', name: 'Media' },
      { id: 'tools', name: 'Tools' },
    ],
    apps: [
      { id: 'films', name: 'Films', url: 'https://films.home.example', categoryId: 'media', favorite: true },
      { id: 'notes', name: 'Notes', url: 'https://notes.home.example', categoryId: 'tools' },
      { id: 'files', name: 'Files', url: 'http://192.0.2.10:8080', categoryId: 'tools', favorite: true, hidden: true },
    ],
    widgets: [],
  }
  db.prepare('INSERT INTO profiles (id, name, doc, updated_at) VALUES (?, ?, ?, ?)').run(
    'home',
    'Home',
    JSON.stringify(doc),
    '2026-11-02T08:00:00.000Z',
  )
  db.prepare('INSERT INTO integrations (id, type, name, enabled, config) VALUES (?, ?, ?, ?, ?)').run(
    'metrics',
    'prometheus',
    'Example metrics',
    0,
    JSON.stringify({ url: 'http://metrics.home.example:9090', token: 'synthetic-token' }),
  )
  db.close()
  fs.writeFileSync(path.join(dir, 'icons', `${'0123456789abcdef0123'}.png`), Buffer.from([137, 80, 78, 71, 1, 2, 3]))
  return dir
}

/** A copy of the data directory written by the real 0.1.0 server (see fixtures/v0.1.0/generate.mjs). */
export function realV010(dir = tmp()): string {
  for (const f of ['focus-home.db', 'focus.yaml', 'icons'])
    fs.cpSync(path.join(REAL_V010, f), path.join(dir, f), { recursive: true })
  return dir
}

/** The settings table: `app_meta` since schema 6, `meta` before. */
const metaTable = (db: DatabaseSync) =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'app_meta'").get() ? 'app_meta' : 'meta'

/** Every row of the three original tables, in a fixed order. */
export function contents(file: string) {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    return {
      meta: db
        .prepare(`SELECT key, value FROM ${metaTable(db)} ORDER BY key`)
        .all()
        .map((r) => ({ ...r })),
      profiles: db
        .prepare('SELECT id, name, doc, updated_at FROM profiles ORDER BY id')
        .all()
        .map((r) => ({ ...r })),
      integrations: db
        .prepare('SELECT id, type, name, enabled, config FROM integrations ORDER BY id')
        .all()
        .map((r) => ({ ...r })),
    }
  } finally {
    db.close()
  }
}

export function tablesIn(file: string): string[] {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    return (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as any[]).map(
      (r) => r.name,
    )
  } finally {
    db.close()
  }
}

/** Name and bytes of every file in a directory. */
export function filesIn(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  if (fs.existsSync(dir))
    for (const f of fs.readdirSync(dir).sort()) out[f] = fs.readFileSync(path.join(dir, f)).toString('base64')
  return out
}

/** A second upgrade step for tests, so there is something newer than the baseline. */
export const stepTwo: Migration = {
  version: 2,
  name: 'test_notes',
  up(db) {
    db.exec(
      "CREATE TABLE test_notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL); INSERT INTO test_notes (body) VALUES ('hello')",
    )
  },
}
export { baseline }
