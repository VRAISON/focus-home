// Private backups: one `.tar.gz` holding everything needed to rebuild a data directory.
//
// Inside the archive:
//   focus-home.db   a consistent copy of the database, made with SQLite's `VACUUM INTO`
//   focus.yaml      the layout file kept beside the database, when there is one
//   icons/…         uploaded icons and backgrounds
//   ca/…            private certificate authorities (public certificates only), when present
//   claimed         the marker that says this installation has an owner, so a restored copy
//                   never offers first-time setup either
//   secrets.key     only with `includeKey` (see below)
//   manifest.json   written last: app version, schema version, time, and the size and SHA-256 of each file
//
// A backup is private. It holds the owner's password hash and integration settings, so it is
// created readable by its owner only. It is not the shareable, secret-free layout export.
//
// The secrets key. Integration secrets are encrypted with a key file in the data directory
// (KEY_FILES below; added by migration 005_secrets). The key is left out of a backup unless
// `includeKey` is set, so that an archive copied somewhere less safe cannot be decrypted on its own.
// The manifest records whether the key is inside (`includesKey`) and whether the installation had
// one at all (`keyExists`), so restore can say plainly what is missing. Keep the key somewhere else.
//
// Restore only ever writes into an empty directory. The archive is unpacked into a hidden staging
// folder inside the target, every file is checked against the manifest, the database is opened and
// checked, and only then are the files moved into place. If anything fails the staging folder is
// removed and the target is left as it was found.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { SECRETS_KEY_FILE } from '../auth/secrets.ts'
import { CLAIMED_FILE, SETUP_TOKEN_FILE } from '../auth/setup.ts'
import { VERSION } from '../version.ts'
import { inspectSchema, latestVersion, type Migration, SchemaTooNewError } from './migrate.ts'
import { MIGRATIONS } from './migrations/index.ts'
import { integrityProblems, writeVerifiedCopy } from './snapshot.ts'
import { DB_FILE, ICON_DIR, openDatabase } from './store.ts'
import { extractTarGz, safeName, type TarSource, writeTarGz } from './tar.ts'

export const MANIFEST_FILE = 'manifest.json'
export const LAYOUT_FILE = 'focus.yaml'
/** Directories copied whole (one level deep). Add a directory here when a later version stores files in one. */
export const BACKUP_DIRS = [ICON_DIR, 'ca']
/** Single files copied when present. Never list anything secret here. */
export const BACKUP_FILES: string[] = [CLAIMED_FILE]
/** Key files: copied only with `includeKey`. */
export const KEY_FILES = [SECRETS_KEY_FILE]
/** Never copied, whatever is asked: the setup code in clear. A restored copy makes a new one if it needs one. */
export const NEVER_BACKED_UP = [SETUP_TOKEN_FILE]

export interface BackupManifest {
  format: 'focus-home-backup'
  formatVersion: 1
  appVersion: string
  /** 0 means the database was made by 0.1.0 and has no recorded schema yet. */
  schemaVersion: number
  createdAt: string
  /** True when the secrets key is inside this archive. */
  includesKey: boolean
  /** True when the installation had a secrets key when the backup was made. */
  keyExists: boolean
  files: { path: string; size: number; sha256: string }[]
}

export interface BackupOptions {
  dataDir: string
  /** Where to write the archive. Must not exist. */
  file: string
  includeKey?: boolean
  /** The layout file, if it is kept outside the data directory. Undefined: `<dataDir>/focus.yaml`. Empty: none. */
  configFile?: string
}

export class BackupError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BackupError'
  }
}

const filesIn = (dir: string) =>
  fs.existsSync(dir)
    ? fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => e.name)
        .sort()
    : []

/** Writes a private backup of `dataDir` to `file`. Safe to run while the server is running. */
export async function createBackup(opts: BackupOptions): Promise<BackupManifest> {
  const dataDir = path.resolve(opts.dataDir)
  const file = path.resolve(opts.file)
  const dbPath = path.join(dataDir, DB_FILE)
  if (!fs.existsSync(dbPath)) throw new BackupError(`There is no database in ${dataDir}. Is this the data directory?`)
  if (fs.existsSync(file))
    throw new BackupError(`${file} already exists. Choose another name; a backup is never overwritten.`)
  if (!fs.existsSync(path.dirname(file))) throw new BackupError(`The folder ${path.dirname(file)} does not exist.`)

  const tag = crypto.randomBytes(4).toString('hex')
  const dbCopy = `${file}.${tag}.db-tmp`
  const partial = `${file}.${tag}.partial`
  try {
    const db = new DatabaseSync(dbPath, { readOnly: true })
    let schemaVersion: number
    try {
      db.exec('PRAGMA busy_timeout = 5000')
      const state = inspectSchema(db)
      if (state.kind === 'foreign' || state.kind === 'empty')
        throw new BackupError(`The database in ${dataDir} is empty or is not a FOCUS Home database.`)
      schemaVersion = state.version
      writeVerifiedCopy(db, dbCopy)
    } finally {
      db.close()
    }

    const layout = opts.configFile === undefined ? path.join(dataDir, LAYOUT_FILE) : opts.configFile
    const keysPresent = KEY_FILES.filter((k) => fs.existsSync(path.join(dataDir, k)))
    // Small files are read whole, so what is hashed is exactly what is stored.
    const sources: TarSource[] = [{ name: DB_FILE, data: { file: dbCopy } }]
    if (layout && fs.existsSync(layout)) sources.push({ name: LAYOUT_FILE, data: fs.readFileSync(layout) })
    const unsafe: string[] = []
    const add = (name: string) => {
      if (NEVER_BACKED_UP.includes(name)) return
      if (!safeName(name)) unsafe.push(name)
      else if (fs.existsSync(path.join(dataDir, name)))
        sources.push({ name, data: fs.readFileSync(path.join(dataDir, name)) })
    }
    for (const f of BACKUP_FILES) add(f)
    for (const dir of BACKUP_DIRS) for (const f of filesIn(path.join(dataDir, dir))) add(`${dir}/${f}`)
    if (opts.includeKey) for (const k of keysPresent) add(k)
    if (unsafe.length)
      throw new BackupError(`These files have names a backup cannot hold; rename or remove them: ${unsafe.join(', ')}`)

    let manifest: BackupManifest | undefined
    await writeTarGz(partial, [
      ...sources,
      // The manifest goes last, so it can list the size and hash of everything written before it.
      (written) => {
        manifest = {
          format: 'focus-home-backup',
          formatVersion: 1,
          appVersion: VERSION,
          schemaVersion,
          createdAt: new Date().toISOString(),
          includesKey: !!opts.includeKey && keysPresent.length > 0,
          keyExists: keysPresent.length > 0,
          files: written.map((e) => ({ path: e.name, size: e.size, sha256: e.sha256 })),
        }
        return { name: MANIFEST_FILE, data: Buffer.from(JSON.stringify(manifest, null, 2)) }
      },
    ])
    fs.renameSync(partial, file)
    return manifest!
  } finally {
    fs.rmSync(dbCopy, { force: true })
    fs.rmSync(partial, { force: true })
  }
}

export interface RestoreOptions {
  file: string
  /** The directory to restore into. It must be empty or not exist yet. */
  into: string
  /** Replaces the built-in list of upgrade steps. For tests. */
  migrations?: Migration[]
}

/** Files a freshly made volume may already hold; they do not make a directory "not empty". */
const IGNORED_IN_EMPTY = new Set(['lost+found'])

function parseManifest(text: string): BackupManifest {
  let m: any
  try {
    m = JSON.parse(text)
  } catch {
    throw new BackupError('The backup list (manifest.json) cannot be read.')
  }
  const ok =
    m?.format === 'focus-home-backup' &&
    Number.isInteger(m.schemaVersion) &&
    Array.isArray(m.files) &&
    m.files.every(
      (f: any) => typeof f?.path === 'string' && Number.isInteger(f.size) && /^[a-f0-9]{64}$/.test(f.sha256 ?? ''),
    )
  if (!ok) throw new BackupError('This file is not a FOCUS Home backup.')
  if (m.formatVersion !== 1)
    throw new BackupError('This backup was made by a newer FOCUS Home than this one. Restore it with that version.')
  return m as BackupManifest
}

/**
 * Restores a backup into an empty directory. Checks everything first and leaves nothing behind on
 * failure. A database from an older version is upgraded as part of the restore, with a copy of it
 * as it was in the backup kept in `snapshots/`.
 */
export async function restoreBackup(opts: RestoreOptions): Promise<BackupManifest> {
  const file = path.resolve(opts.file)
  const into = path.resolve(opts.into)
  const migrations = opts.migrations ?? MIGRATIONS
  if (!fs.existsSync(file)) throw new BackupError(`${file} does not exist.`)
  const existed = fs.existsSync(into)
  if (existed) {
    if (!fs.statSync(into).isDirectory()) throw new BackupError(`${into} is not a directory.`)
    const found = fs.readdirSync(into).filter((f) => !IGNORED_IN_EMPTY.has(f))
    if (found.length)
      throw new BackupError(
        `${into} is not empty (it holds ${found.slice(0, 3).join(', ')}${found.length > 3 ? ', …' : ''}). ` +
          'A backup is only restored into an empty directory, so nothing is ever overwritten.',
      )
  }
  if (!existed) {
    if (!fs.existsSync(path.dirname(into))) throw new BackupError(`The folder ${path.dirname(into)} does not exist.`)
    fs.mkdirSync(into)
  }
  const staging = path.join(into, `.restore-${crypto.randomBytes(4).toString('hex')}`)
  const moved: string[] = []
  try {
    fs.mkdirSync(staging, { mode: 0o700 })
    let entries: Awaited<ReturnType<typeof extractTarGz>>
    try {
      entries = await extractTarGz(file, staging)
    } catch (err: any) {
      throw new BackupError(err.message)
    }

    const listed = entries.find((e) => e.name === MANIFEST_FILE)
    if (!listed) throw new BackupError('The backup has no list of its files (manifest.json); it is incomplete.')
    const manifest = parseManifest(fs.readFileSync(path.join(staging, MANIFEST_FILE), 'utf8'))
    if (manifest.schemaVersion > latestVersion(migrations))
      throw new BackupError(new SchemaTooNewError(manifest.schemaVersion, latestVersion(migrations)).message)

    const got = new Map(entries.filter((e) => e.name !== MANIFEST_FILE).map((e) => [e.name, e]))
    for (const f of manifest.files) {
      const e = got.get(f.path)
      if (!e) throw new BackupError(`The backup is missing ${f.path}.`)
      if (e.size !== f.size || e.sha256 !== f.sha256)
        throw new BackupError(`${f.path} in the backup does not match its recorded checksum; the backup is damaged.`)
      got.delete(f.path)
    }
    if (got.size)
      throw new BackupError(`The backup holds files that are not on its list: ${[...got.keys()].join(', ')}`)
    if (!manifest.files.some((f) => f.path === DB_FILE)) throw new BackupError('The backup holds no database.')
    const hasKey = manifest.files.some((f) => KEY_FILES.includes(f.path))
    if (hasKey !== manifest.includesKey)
      throw new BackupError('The backup list disagrees with its contents about the secrets key.')

    const db = new DatabaseSync(path.join(staging, DB_FILE), { readOnly: true })
    try {
      const problems = integrityProblems(db)
      if (problems.length) throw new BackupError(`The database in the backup is damaged (${problems[0]}).`)
      const state = inspectSchema(db)
      const known = new Set(migrations.map((m) => m.version))
      const unknown = state.applied.filter((v) => !known.has(v))
      if (unknown.length)
        throw new BackupError(new SchemaTooNewError(Math.max(...unknown), latestVersion(migrations)).message)
      if (state.kind === 'foreign' || state.kind === 'empty' || state.version !== manifest.schemaVersion)
        throw new BackupError('The database in the backup is not the one its list describes.')
    } finally {
      db.close()
    }

    // Bring the database up to date before it is put in place (a copy as it was in the backup goes
    // to snapshots/). A restored folder must never be one that FOCUS Home 0.1.0 would open and
    // misread as having no owner; see migrations/006_old_version_guard.ts.
    fs.rmSync(path.join(staging, MANIFEST_FILE))
    try {
      openDatabase(staging, { migrations }).db.close()
    } catch (err: any) {
      throw new BackupError(`The database in the backup could not be brought up to date. ${err?.message ?? err}`)
    }

    // Everything checks out. Move the files into place; a rename within one folder cannot half-finish.
    for (const name of fs.readdirSync(staging)) {
      fs.renameSync(path.join(staging, name), path.join(into, name))
      moved.push(name)
    }
    fs.rmdirSync(staging)
    // The key must stay readable by its owner only, whatever the archive recorded.
    for (const k of KEY_FILES) if (fs.existsSync(path.join(into, k))) fs.chmodSync(path.join(into, k), 0o600)
    return manifest
  } catch (err) {
    for (const name of moved) fs.rmSync(path.join(into, name), { recursive: true, force: true })
    fs.rmSync(staging, { recursive: true, force: true })
    if (!existed) fs.rmSync(into, { recursive: true, force: true })
    throw err
  }
}
