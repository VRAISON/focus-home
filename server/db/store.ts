// Persistent storage: one SQLite file (Node's built-in driver, so there is nothing native to compile).
// Opening the store brings the database up to date first; see `migrate.ts`.

import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { normalizeProfile } from '../../shared/defaults.ts'
import type { IntegrationInstance, Profile, ProfileSummary } from '../../shared/types.ts'
import { SecretBox } from '../auth/secrets.ts'
import { findIntegration } from '../integrations/index.ts'
import { DamagedDatabaseError, inspectSchema, type MigrateOptions, type MigrateResult, migrate } from './migrate.ts'
import { META_TABLE } from './migrations/006_old_version_guard.ts'

export const DB_FILE = 'focus-home.db'
export const ICON_DIR = 'icons'

/**
 * Opens the database in `dataDir` (or a throwaway one for ':memory:') and upgrades it if needed.
 * Throws SchemaTooNewError, MigrationError, LockedError or UnknownDatabaseError, each with a plain
 * message; in every one of those cases the database file has not been changed.
 */
export function openDatabase(
  dataDir: string,
  opts: MigrateOptions = {},
): { db: DatabaseSync; migration: MigrateResult } {
  const memory = dataDir === ':memory:'
  if (!memory && !opts.readOnly) fs.mkdirSync(path.join(dataDir, ICON_DIR), { recursive: true })
  const db = new DatabaseSync(memory ? ':memory:' : path.join(dataDir, DB_FILE), { readOnly: !!opts.readOnly })
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    if (opts.readOnly) return { db, migration: migrate(db, undefined, opts) }
    // A database this build must not touch is refused before anything is written to it.
    migrate(db, undefined, { ...opts, readOnly: true })
    // secure_delete: a value that is replaced or removed is overwritten in the file, not just unlinked.
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON')
    return { db, migration: migrate(db, memory ? undefined : dataDir, opts) }
  } catch (err: any) {
    db.close()
    // SQLite's own "not a database" (26) and "malformed" (11) become a message the owner can act on.
    if (err?.code === 'ERR_SQLITE_ERROR' && (err.errcode === 26 || err.errcode === 11))
      throw new DamagedDatabaseError(path.join(dataDir, DB_FILE), err.message)
    throw err
  }
}

export class Store {
  db: DatabaseSync
  dataDir: string
  /** What the upgrade check did when this store was opened. */
  migration: MigrateResult
  /** Encrypts and decrypts integration secrets with the key file in the data directory. */
  secrets: SecretBox
  private closed = false
  /** Name of the settings table: `app_meta`, or `meta` before schema 6. */
  private metaTable: string
  /** False for a database that has not reached schema 5 (only in tests with a shortened step list). */
  private sealed: boolean
  /** Set when plain-text secrets from an older version could not be encrypted at start. */
  sealProblem?: string

  constructor(dataDir: string, opts: MigrateOptions = {}) {
    this.dataDir = dataDir
    const opened = openDatabase(dataDir, opts)
    this.db = opened.db
    this.migration = opened.migration
    // Schema 6 renamed the settings table (see 006_old_version_guard); older test databases keep `meta`.
    this.metaTable = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(META_TABLE)
      ? META_TABLE
      : 'meta'
    this.secrets = new SecretBox(dataDir === ':memory:' ? null : dataDir)
    this.sealed = (this.db.prepare('PRAGMA table_info(integrations)').all() as { name: string }[]).some(
      (c) => c.name === 'secrets',
    )
    if (this.sealed && !opts.readOnly) {
      try {
        this.sealPlainSecrets()
      } catch (err: any) {
        // An unusable key file must not stop the server; the owner is told instead.
        this.sealProblem = String(err?.message ?? err)
      }
    }
  }

  get schemaVersion(): number {
    return inspectSchema(this.db).version
  }

  /** Runs `fn` in a transaction: all of its changes are saved, or none are. */
  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const out = fn()
      this.db.exec('COMMIT')
      return out
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.db.close()
  }

  getMeta(key: string): string | undefined {
    return (this.db.prepare(`SELECT value FROM ${this.metaTable} WHERE key = ?`).get(key) as any)?.value
  }
  setMeta(key: string, value: string) {
    this.db
      .prepare(
        `INSERT INTO ${this.metaTable} (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(key, value)
  }

  listProfiles(): ProfileSummary[] {
    const def = this.defaultProfileId()
    return (this.db.prepare('SELECT id, name, doc, updated_at FROM profiles ORDER BY name').all() as any[]).map(
      (r) => ({
        id: r.id,
        name: r.name,
        isDefault: r.id === def,
        updatedAt: r.updated_at,
        apps: (JSON.parse(r.doc).apps ?? []).length,
      }),
    )
  }
  getProfile(id: string): Profile | undefined {
    const row = this.db.prepare('SELECT doc FROM profiles WHERE id = ?').get(id) as any
    return row ? normalizeProfile(JSON.parse(row.doc), id) : undefined
  }
  allProfiles(): Profile[] {
    return (this.db.prepare('SELECT id, doc FROM profiles ORDER BY name').all() as any[]).map((r) =>
      normalizeProfile(JSON.parse(r.doc), r.id),
    )
  }
  saveProfile(p: Profile) {
    const doc = normalizeProfile(p, p.id)
    this.db
      .prepare(
        'INSERT INTO profiles (id, name, doc, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, doc = excluded.doc, updated_at = excluded.updated_at',
      )
      .run(doc.id, doc.name, JSON.stringify(doc), new Date().toISOString())
    return doc
  }
  deleteProfile(id: string) {
    this.db.prepare('DELETE FROM profiles WHERE id = ?').run(id)
  }
  defaultProfileId(): string | undefined {
    const id = this.getMeta('default_profile')
    if (id && this.db.prepare('SELECT 1 FROM profiles WHERE id = ?').get(id)) return id
    return (this.db.prepare('SELECT id FROM profiles ORDER BY name LIMIT 1').get() as any)?.id
  }

  /**
   * Integrations as the rest of the server uses them: secrets decrypted and back inside `config`.
   * When they cannot be decrypted the instance is returned without them and `secretsProblem` says why.
   */
  listIntegrations(): IntegrationInstance[] {
    return (this.db.prepare('SELECT * FROM integrations ORDER BY name').all() as any[]).map((r) => {
      const out: IntegrationInstance = {
        id: r.id,
        type: r.type,
        name: r.name,
        enabled: !!r.enabled,
        config: JSON.parse(r.config),
      }
      if (this.sealed && r.secrets) {
        const opened = this.secrets.open(r.secrets, r.id)
        if (opened.ok) Object.assign(out.config, JSON.parse(opened.plain))
        else out.secretsProblem = opened.problem
      }
      return out
    })
  }
  /** Saves an integration. Fields its type marks as secret are encrypted and never stored in `config`. */
  saveIntegration(i: IntegrationInstance) {
    const { config, secrets } = splitSecrets(i.type, i.config)
    let sealed = ''
    if (this.sealed) {
      if (Object.keys(secrets).length) sealed = this.secrets.seal(JSON.stringify(secrets), i.id)
      else {
        // Nothing new was entered. Secrets that cannot be read right now (the key is missing) are
        // kept as they are, so putting the key back brings them back.
        const old = this.db.prepare('SELECT type, secrets FROM integrations WHERE id = ?').get(i.id) as any
        if (old?.secrets && old.type === i.type && !this.secrets.open(old.secrets, i.id).ok) sealed = old.secrets
      }
      this.db
        .prepare(
          'INSERT INTO integrations (id, type, name, enabled, config, secrets) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET type = excluded.type, name = excluded.name, enabled = excluded.enabled, config = excluded.config, secrets = excluded.secrets',
        )
        .run(i.id, i.type, i.name, i.enabled ? 1 : 0, JSON.stringify(config), sealed)
      return
    }
    this.db
      .prepare(
        'INSERT INTO integrations (id, type, name, enabled, config) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET type = excluded.type, name = excluded.name, enabled = excluded.enabled, config = excluded.config',
      )
      .run(i.id, i.type, i.name, i.enabled ? 1 : 0, JSON.stringify(i.config))
  }
  deleteIntegration(id: string) {
    this.db.prepare('DELETE FROM integrations WHERE id = ?').run(id)
  }

  /**
   * Moves secrets that are still in plain text (a database from 0.1.0) into the encrypted column.
   * Runs every time the store is opened for writing and does nothing once there are none. After
   * moving any, the file is rewritten so the old plain text is not left behind in unused pages.
   * Returns how many integrations were changed.
   */
  sealPlainSecrets(): number {
    const rows = this.db.prepare('SELECT id, type, config, secrets FROM integrations').all() as any[]
    let moved = 0
    for (const r of rows) {
      const { config, secrets } = splitSecrets(r.type, JSON.parse(r.config))
      if (!Object.keys(secrets).length) continue
      let all = secrets
      if (r.secrets) {
        const opened = this.secrets.open(r.secrets, r.id)
        if (opened.ok) all = { ...JSON.parse(opened.plain), ...secrets }
      }
      this.db
        .prepare('UPDATE integrations SET config = ?, secrets = ? WHERE id = ?')
        .run(JSON.stringify(config), this.secrets.seal(JSON.stringify(all), r.id), r.id)
      moved++
    }
    if (moved) this.setMeta('secrets_tidy', 'pending')
    if (this.dataDir !== ':memory:' && this.getMeta('secrets_tidy') === 'pending') {
      try {
        this.db.exec('PRAGMA wal_checkpoint(TRUNCATE); VACUUM; PRAGMA wal_checkpoint(TRUNCATE)')
        this.db.prepare(`DELETE FROM ${this.metaTable} WHERE key = 'secrets_tidy'`).run()
      } catch {
        // Another process has the database open. The values are encrypted either way; the tidy-up
        // of unused pages is tried again at the next start.
      }
    }
    return moved
  }
}

/** Splits an integration's settings into what is stored readable and what is encrypted. */
function splitSecrets(type: string, all: IntegrationInstance['config']) {
  const config = { ...all }
  const secrets: IntegrationInstance['config'] = {}
  for (const f of findIntegration(type)?.fields ?? [])
    if (f.type === 'secret' && config[f.key] !== undefined) {
      if (config[f.key] !== '') secrets[f.key] = config[f.key]
      delete config[f.key]
    }
  return { config, secrets }
}
