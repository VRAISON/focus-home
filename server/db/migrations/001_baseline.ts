// Schema 1: the tables FOCUS Home 0.1.0 created on first start, before versions were recorded.
// The statements match 0.1.0 exactly, so a database made by 0.1.0 passes through unchanged.
import type { Migration } from '../migrate.ts'

export const baseline: Migration = {
  version: 1,
  name: 'baseline',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS profiles (id TEXT PRIMARY KEY, name TEXT NOT NULL, doc TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS integrations (id TEXT PRIMARY KEY, type TEXT NOT NULL, name TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, config TEXT NOT NULL);
    `)
  },
}
