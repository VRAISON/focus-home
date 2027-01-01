// Schema 3: what the health model remembers, and which destinations the owner approved.
//
//   health_check            the current standing of each check (one row per layout and application)
//   health_event            the append-only change log; `id` only grows and is the read cursor
//   health_sample           stored check results (bounded by the retention rules)
//   health_incident         confirmed outages
//   health_cursor           the last event each reader acknowledged ("since your last visit")
//   health_meta             small named values, such as the scheduler heartbeat
//   approved_targets        destinations (scheme, host, port) the owner allowed the server to contact
//   health_check_settings   per-check settings that are not part of the layout document
//
// Checks that were switched on before this upgrade keep their settings and are marked `legacy`:
// they keep treating a sign-in answer (401, 403) as healthy, which is what 0.1.0 did, while a
// new check expects 200 to 399. No destination is approved by the upgrade, so none of them runs
// until the owner approves what it contacts.
import { normalizeProfile } from '../../../shared/defaults.ts'
import type { Migration } from '../migrate.ts'

/** What 0.1.0 counted as "online": any answer below 500. */
export const LEGACY_EXPECTED_STATUSES: [number, number][] = [[200, 499]]
/** `health_meta` key: ids of the integrations that existed when this upgrade ran (a JSON list). */
export const UPGRADE_INTEGRATIONS_KEY = 'upgrade.integrations'

export const monitoring: Migration = {
  version: 3,
  name: 'monitoring',
  up(db) {
    db.exec(`
      CREATE TABLE health_check (
        layout_id TEXT NOT NULL,
        app_id TEXT NOT NULL,
        state TEXT NOT NULL,
        doc TEXT NOT NULL,
        PRIMARY KEY (layout_id, app_id)
      );
      CREATE TABLE health_event (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        layout_id TEXT NOT NULL,
        app_id TEXT NOT NULL,
        type TEXT NOT NULL,
        from_state TEXT,
        to_state TEXT NOT NULL,
        reason TEXT,
        incident_id TEXT,
        latency_ms INTEGER
      );
      CREATE INDEX health_event_layout ON health_event (layout_id, id);
      CREATE INDEX health_event_at ON health_event (at);
      CREATE TABLE health_sample (
        id INTEGER PRIMARY KEY,
        layout_id TEXT NOT NULL,
        app_id TEXT NOT NULL,
        at TEXT NOT NULL,
        ok INTEGER NOT NULL,
        latency_ms INTEGER,
        status_code INTEGER,
        reason TEXT
      );
      CREATE INDEX health_sample_check ON health_sample (layout_id, app_id, at);
      CREATE INDEX health_sample_at ON health_sample (at);
      CREATE TABLE health_incident (
        id TEXT PRIMARY KEY,
        layout_id TEXT NOT NULL,
        app_id TEXT NOT NULL,
        started_at TEXT NOT NULL,
        confirmed_at TEXT NOT NULL,
        recovered_at TEXT,
        closed_at TEXT,
        downtime_ms INTEGER,
        reason TEXT
      );
      CREATE INDEX health_incident_layout ON health_incident (layout_id, started_at);
      CREATE INDEX health_incident_closed ON health_incident (closed_at);
      CREATE TABLE health_cursor (
        reader_id TEXT PRIMARY KEY,
        event_id INTEGER NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE health_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE approved_targets (
        scheme TEXT NOT NULL CHECK (scheme IN ('http', 'https')),
        host TEXT NOT NULL,
        port INTEGER NOT NULL,
        allow_private INTEGER NOT NULL DEFAULT 0,
        tls_pin_sha256 TEXT,
        needs_pin INTEGER NOT NULL DEFAULT 0,
        approved_at TEXT NOT NULL,
        approved_by TEXT NOT NULL,
        PRIMARY KEY (scheme, host, port)
      );
      CREATE TABLE health_check_settings (
        layout_id TEXT NOT NULL,
        app_id TEXT NOT NULL,
        doc TEXT NOT NULL,
        legacy INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (layout_id, app_id)
      );
    `)

    const now = new Date().toISOString()
    const has = (table: string) =>
      !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)
    if (has('profiles')) {
      const insert = db.prepare(
        'INSERT OR IGNORE INTO health_check_settings (layout_id, app_id, doc, legacy, updated_at) VALUES (?, ?, ?, 1, ?)',
      )
      const doc = JSON.stringify({ expected: { statuses: LEGACY_EXPECTED_STATUSES } })
      for (const row of db.prepare('SELECT id, doc FROM profiles').all() as { id: string; doc: string }[]) {
        let apps: ReturnType<typeof normalizeProfile>['apps']
        try {
          apps = normalizeProfile(JSON.parse(row.doc), row.id).apps
        } catch {
          // A layout that cannot be read has no checks to carry over.
          continue
        }
        for (const app of apps) if (app.health?.enabled && !app.demo) insert.run(row.id, app.id, doc, now)
      }
    }
    if (has('integrations')) {
      const ids = (db.prepare('SELECT id FROM integrations').all() as { id: string }[]).map((r) => r.id)
      db.prepare('INSERT INTO health_meta (key, value) VALUES (?, ?)').run(
        UPGRADE_INTEGRATIONS_KEY,
        JSON.stringify(ids),
      )
    }
  },
}
