// A short health report about the installation itself, for the owner or for a support request.
// It only reads: it never upgrades, repairs or contacts anything. Host names, links and settings
// that could identify the network are left out unless asked for; secrets are never shown.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { SecretBox } from './auth/secrets.ts'
import { CLAIMED_FILE, SETUP_TOKEN_FILE } from './auth/setup.ts'
import { type Config, ENV_VARS, type EnvShows } from './config.ts'
import { KEY_FILES } from './db/backup.ts'
import { DB_FILE, ICON_DIR, inspectSchema, LOCK_FILE, latestVersion, listSnapshots, MIGRATIONS } from './db/index.ts'
import { integrityProblems } from './db/snapshot.ts'
import { VERSION } from './version.ts'

export interface Diagnostics {
  version: string
  node: string
  platform: string
  dataDir: { path: string; exists: boolean; writable: boolean }
  database: {
    /** ok, needs-upgrade, newer-than-this-version, missing, not-focus-home, damaged or unreadable. */
    state: string
    schemaVersion: number | null
    supportedSchema: number
    integrity: string
    sizeBytes: number
    layouts: number | null
    integrations: number | null
  }
  upgradeLock: boolean
  snapshots: { count: number; newest: string | null }
  uploads: { files: number; bytes: number }
  layoutFile: { enabled: boolean; present: boolean }
  /** Whether the key file is there. Kept for older readers; `secrets.key` says the same. */
  secretsKey: boolean
  /** The key that protects saved secrets (integration keys and passwords): whether the key file is
   *  there, how many secrets are stored, and how many of those the present key cannot open
   *  (0 when there is no key: then none of the stored ones can be read). */
  secrets: { key: boolean; stored: number; unreadable: number }
  /** Who owns the installation. No names: only whether there is an owner and how many viewers. */
  ownership: {
    /** `owned`, `waiting-for-setup` (a fresh installation), `recovery-needed` or `unknown`. */
    state: string
    ownerExists: boolean | null
    claimedMarker: boolean
    setupCodeWaiting: boolean
    viewers: number | null
    sessions: number | null
  }
  /** Integrations by type. No names, addresses or settings. */
  integrationState: { total: number; enabled: number; byType: Record<string, number>; withStoredSecrets: number } | null
  /** What the health checks have stored. Null before the database has the monitoring tables. */
  monitoring: {
    approvedTargets: number
    targetsWaitingForCertificate: number
    /** Real applications only. */
    checks: number
    checksByState: Record<string, number>
    /** Entries of the example layout. They are never contacted and are not in `checks`. */
    exampleChecks: number
    checksFromBeforeUpgrade: number
    lastTickAt: string | null
    events: number
    samples: number
    openIncidents: number
  } | null
  /** The owner's own certificate authorities in `<data>/ca`. */
  privateAuthorities: { files: number }
  settings: { name: string; value: string }[]
  /** Only from the running server (`GET /api/diagnostics`): what it is doing right now. */
  runtime?: RuntimeDiagnostics
}

/** Filled in by the running server. Host names and links appear only when the owner asks (`reveal`). */
export interface RuntimeDiagnostics {
  startedAt: string
  uptimeSec: number
  observer: string
  scheduler: {
    running: boolean
    healthy: boolean
    lastTickAt: string | null
    inFlight: number
    persistenceFailures: number
    lastSync: unknown
  }
  /** Real applications only; `example` counts the example layout's entries, which are never contacted. */
  checks: { total: number; byState: Record<string, number>; pendingApproval: number; example: number }
  queues: Record<string, number>
  approvedTargets: number
  pendingDestinations: number
  latency: { samples: number; medianMs: number | null; p95Ms: number | null; maxMs: number | null }
  ca: { files: number; certificatesLoaded: number }
  outbound: unknown
  integrations: { type: string; state: string; at: string | null }[]
  /** Newest first, at most 50. Messages have links, addresses and host names taken out. */
  recentErrors: unknown[]
  requests: { total: number; serverErrors: number; recent: unknown[] }
  /** Only with `reveal`: the approved destinations and those waiting, as scheme://host:port. */
  destinations?: { approved: string[]; pending: string[] }
}

function writable(dir: string): boolean {
  const probe = path.join(dir, `.write-test-${crypto.randomBytes(4).toString('hex')}`)
  try {
    fs.writeFileSync(probe, '')
    fs.rmSync(probe)
    return true
  } catch {
    return false
  }
}

export function collectDiagnostics(
  config: Pick<Config, 'dataDir' | 'configFile'>,
  env: Record<string, string | undefined> = process.env,
  opts: { showPrivate?: boolean } = {},
): Diagnostics {
  const dir = config.dataDir
  const exists = fs.existsSync(dir)
  const dbPath = path.join(dir, DB_FILE)
  const database: Diagnostics['database'] = {
    state: 'missing',
    schemaVersion: null,
    supportedSchema: latestVersion(),
    integrity: 'not checked',
    sizeBytes: 0,
    layouts: null,
    integrations: null,
  }
  const ownership: Diagnostics['ownership'] = {
    state: 'unknown',
    ownerExists: null,
    claimedMarker: exists && fs.existsSync(path.join(dir, CLAIMED_FILE)),
    setupCodeWaiting: exists && fs.existsSync(path.join(dir, SETUP_TOKEN_FILE)),
    viewers: null,
    sessions: null,
  }
  let integrationState: Diagnostics['integrationState'] = null
  let monitoring: Diagnostics['monitoring'] = null
  const secrets: Diagnostics['secrets'] = {
    key: KEY_FILES.some((k) => fs.existsSync(path.join(dir, k))),
    stored: 0,
    unreadable: 0,
  }
  if (fs.existsSync(dbPath)) {
    database.sizeBytes = fs.statSync(dbPath).size
    try {
      const db = new DatabaseSync(dbPath, { readOnly: true })
      try {
        db.exec('PRAGMA busy_timeout = 5000')
        const problems = integrityProblems(db)
        database.integrity = problems.length ? `${problems.length} problem(s): ${problems[0]}` : 'ok'
        const s = inspectSchema(db)
        database.schemaVersion = s.version
        const count = (t: string) =>
          s.tables.includes(t) ? Number((db.prepare(`SELECT count(*) AS n FROM ${t}`).get() as any).n) : null
        database.layouts = count('profiles')
        database.integrations = count('integrations')
        const has = (t: string) => s.tables.includes(t)
        const rows = (sql: string) => db.prepare(sql).all() as any[]
        if (has('accounts')) {
          ownership.ownerExists = rows("SELECT 1 FROM accounts WHERE role = 'owner'").length > 0
          ownership.viewers = rows("SELECT id FROM accounts WHERE role = 'viewer'").length
          ownership.sessions = has('sessions') ? count('sessions') : null
        } else if (has('meta')) {
          // A database from 0.1.0: the owner is the administrator password it kept.
          ownership.ownerExists = rows("SELECT 1 FROM meta WHERE key = 'admin_hash'").length > 0
        }
        if (has('integrations')) {
          const columns = rows('PRAGMA table_info(integrations)').map((c) => c.name)
          const list = rows(
            `SELECT id, type, enabled${columns.includes('secrets') ? ', secrets' : ''} FROM integrations`,
          )
          // Whether each saved secret can be opened with the key that is there now. The opened value
          // is not kept or shown; only the count of those that cannot be opened is.
          const box = new SecretBox(dir)
          const sealed = list.filter((i) => i.secrets)
          secrets.stored = sealed.length
          secrets.unreadable = secrets.key
            ? sealed.filter((i) => !box.open(String(i.secrets), String(i.id)).ok).length
            : 0
          const byType: Record<string, number> = {}
          for (const i of list) byType[String(i.type)] = (byType[String(i.type)] ?? 0) + 1
          integrationState = {
            total: list.length,
            enabled: list.filter((i) => i.enabled).length,
            byType,
            withStoredSecrets: list.filter((i) => i.secrets).length,
          }
        }
        if (has('health_check') && has('approved_targets')) {
          // Entries of the example layout are never contacted, so they are not counted as checks.
          const example = new Set<string>()
          if (has('profiles'))
            for (const p of rows('SELECT id, doc FROM profiles')) {
              try {
                for (const a of JSON.parse(String(p.doc)).apps ?? []) if (a?.demo) example.add(`${p.id}\n${a.id}`)
              } catch {
                // A layout that cannot be read has no example entries to leave out.
              }
            }
          const checksByState: Record<string, number> = {}
          let checks = 0
          let exampleChecks = 0
          for (const r of rows('SELECT layout_id, app_id, state FROM health_check')) {
            if (example.has(`${r.layout_id}\n${r.app_id}`)) {
              exampleChecks++
              continue
            }
            checks++
            checksByState[String(r.state)] = (checksByState[String(r.state)] ?? 0) + 1
          }
          monitoring = {
            approvedTargets: count('approved_targets') ?? 0,
            targetsWaitingForCertificate: rows(
              'SELECT 1 FROM approved_targets WHERE needs_pin = 1 AND tls_pin_sha256 IS NULL',
            ).length,
            checks,
            checksByState,
            exampleChecks,
            checksFromBeforeUpgrade: rows('SELECT 1 FROM health_check_settings WHERE legacy = 1').length,
            lastTickAt:
              (rows("SELECT value FROM health_meta WHERE key = 'health.lastTickAt'")[0]?.value as string) ?? null,
            events: count('health_event') ?? 0,
            samples: count('health_sample') ?? 0,
            openIncidents: rows('SELECT 1 FROM health_incident WHERE closed_at IS NULL').length,
          }
        }
        database.state = problems.length
          ? 'damaged'
          : s.kind === 'foreign'
            ? 'not-focus-home'
            : s.kind === 'empty'
              ? 'missing'
              : s.applied.some((v) => !MIGRATIONS.some((m) => m.version === v))
                ? 'newer-than-this-version'
                : s.version < database.supportedSchema
                  ? 'needs-upgrade'
                  : 'ok'
      } finally {
        db.close()
      }
    } catch (err: any) {
      database.state = 'unreadable'
      database.integrity = String(err?.message ?? err)
    }
  }

  ownership.state = ownership.ownerExists
    ? 'owned'
    : ownership.claimedMarker
      ? 'recovery-needed'
      : ownership.ownerExists === false || database.state === 'missing'
        ? 'waiting-for-setup'
        : 'unknown'
  const caDir = path.join(dir, 'ca')
  const caFiles = fs.existsSync(caDir) ? fs.readdirSync(caDir).filter((n) => /\.(pem|crt|cer)$/i.test(n)).length : 0

  const iconDir = path.join(dir, ICON_DIR)
  const icons = fs.existsSync(iconDir) ? fs.readdirSync(iconDir, { withFileTypes: true }).filter((e) => e.isFile()) : []
  const snapshots = exists ? listSnapshots(dir) : []
  return {
    version: VERSION,
    node: process.version,
    platform: `${process.platform}/${process.arch}`,
    dataDir: { path: opts.showPrivate ? dir : HIDDEN, exists, writable: exists && writable(dir) },
    database,
    upgradeLock: fs.existsSync(path.join(dir, LOCK_FILE)),
    snapshots: { count: snapshots.length, newest: snapshots[0] ? path.basename(snapshots[0]) : null },
    uploads: {
      files: icons.length,
      bytes: icons.reduce((n, e) => n + fs.statSync(path.join(iconDir, e.name)).size, 0),
    },
    layoutFile: { enabled: !!config.configFile, present: !!config.configFile && fs.existsSync(config.configFile) },
    secretsKey: secrets.key,
    secrets,
    ownership,
    integrationState,
    monitoring,
    privateAuthorities: { files: caFiles },
    settings: ENV_VARS.map((v) => ({ name: v.name, value: settingValue(v.shows, env[v.name], !!opts.showPrivate) })),
  }
}

const HIDDEN = '(hidden)'
/** A value that is plainly a switch, a number or a short list of plain words. */
const PLAIN = /^[A-Za-z0-9][A-Za-z0-9,_+-]{0,63}$/

/**
 * What the report prints for one variable. A folder, host name, address, list of addresses or a
 * chosen name is printed only with private details on; a secret never. Even a variable whose value
 * may be shown is printed only when it looks like what such a variable holds, so a path or an
 * address typed into the wrong one does not get out either.
 */
export function settingValue(shows: EnvShows, raw: string | undefined, showPrivate: boolean): string {
  if (raw === undefined) return '(not set)'
  if (shows === 'secret') return '(set, hidden)'
  if (showPrivate) return raw
  if (shows === 'private') return '(set, hidden)'
  return raw === '' ? '' : PLAIN.test(raw) ? raw : '(set, hidden)'
}

/** The one line about the key that protects saved secrets, in the words the interface uses too. */
export function secretsKeyText(s: Diagnostics['secrets']): string {
  const keys = (n: number) => `${n} saved key${n === 1 ? '' : 's'} cannot be read`
  const advice =
    'Put the key file back from a copy of the data folder, or enter those keys again in Settings, Monitoring'
  if (!s.key)
    return s.stored
      ? `missing: ${keys(s.stored)}. ${advice}`
      : 'not made yet (it is made the first time you save a key)'
  return s.unreadable ? `does not match: ${keys(s.unreadable)}. ${advice}` : 'present'
}

/** True when nothing in the report needs attention. */
export function diagnosticsOk(d: Diagnostics): boolean {
  return d.dataDir.writable && (d.database.state === 'ok' || d.database.state === 'needs-upgrade') && !d.upgradeLock
}

export function formatDiagnostics(d: Diagnostics): string {
  const yes = (b: boolean) => (b ? 'yes' : 'no')
  const db = d.database
  const lines = [
    `FOCUS Home ${d.version} (Node ${d.node}, ${d.platform})`,
    '',
    `Data directory      ${d.dataDir.path}`,
    `  exists            ${yes(d.dataDir.exists)}`,
    `  can be written    ${yes(d.dataDir.writable)}`,
    `Database            ${db.state}`,
    `  schema            ${db.schemaVersion ?? 'unknown'} (this version uses ${db.supportedSchema})`,
    `  integrity check   ${db.integrity}`,
    `  size              ${db.sizeBytes} bytes`,
    `  layouts           ${db.layouts ?? 'unknown'}`,
    `  integrations      ${db.integrations ?? 'unknown'}`,
    `Upgrade in progress ${d.upgradeLock ? 'yes (a lock file is present)' : 'no'}`,
    `Pre-upgrade copies  ${d.snapshots.count}${d.snapshots.newest ? ` (newest: ${d.snapshots.newest})` : ''}`,
    `Uploaded images     ${d.uploads.files} (${d.uploads.bytes} bytes)`,
    `Layout file         ${d.layoutFile.enabled ? (d.layoutFile.present ? 'present' : 'not written yet') : 'switched off'}`,
    `Key for saved secrets: ${secretsKeyText(d.secrets)}`,
    `Ownership           ${d.ownership.state}${d.ownership.viewers ? ` (${d.ownership.viewers} viewer${d.ownership.viewers === 1 ? '' : 's'})` : ''}`,
    `Integrations        ${
      d.integrationState
        ? `${d.integrationState.enabled} switched on of ${d.integrationState.total}${
            d.integrationState.total
              ? ` (${Object.entries(d.integrationState.byType)
                  .map(([t, n]) => `${t}: ${n}`)
                  .join(', ')})`
              : ''
          }`
        : 'unknown'
    }`,
    ...(d.monitoring
      ? [
          `Health checks       ${d.monitoring.checks} application${d.monitoring.checks === 1 ? '' : 's'}${
            d.monitoring.checks
              ? ` (${Object.entries(d.monitoring.checksByState)
                  .map(([state, n]) => `${state}: ${n}`)
                  .join(', ')})`
              : ''
          }`,
          ...(d.monitoring.exampleChecks
            ? [`  example entries   ${d.monitoring.exampleChecks} (never contacted)`]
            : []),
          `  last tick         ${d.monitoring.lastTickAt ?? 'never'}`,
          `  approved targets  ${d.monitoring.approvedTargets}${
            d.monitoring.targetsWaitingForCertificate
              ? ` (${d.monitoring.targetsWaitingForCertificate} waiting for a certificate to be confirmed)`
              : ''
          }`,
          `  stored            ${d.monitoring.events} events, ${d.monitoring.samples} results, ${d.monitoring.openIncidents} open outage${d.monitoring.openIncidents === 1 ? '' : 's'}`,
        ]
      : ['Health checks       not set up yet (the database needs its upgrade)']),
    `Own authorities     ${d.privateAuthorities.files} file${d.privateAuthorities.files === 1 ? '' : 's'} in ca/`,
    ...(d.runtime
      ? [
          '',
          `Running since       ${d.runtime.startedAt} (${d.runtime.observer})`,
          `  scheduler         ${d.runtime.scheduler.healthy ? 'healthy' : d.runtime.scheduler.running ? 'NOT ticking on time' : 'stopped'}, last tick ${d.runtime.scheduler.lastTickAt ?? 'never'}`,
          `  recent errors     ${d.runtime.recentErrors.length}`,
        ]
      : []),
    '',
    'Settings',
    ...d.settings.map((s) => `  ${s.name.padEnd(22)}${s.value}`),
  ]
  return lines.join('\n')
}
