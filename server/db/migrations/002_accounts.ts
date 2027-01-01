// Schema 2: accounts, sessions, one-time codes and the security log.
//
// There is one owner (the index below makes a second one impossible) and any number of viewers.
// The administrator password FOCUS Home 0.1.0 kept in `meta` becomes the owner account, with the
// same hash, so the same password keeps signing in. The 0.1.0 cookie-signing secret is removed:
// sessions are now rows in `sessions`, so everyone signs in once more after the upgrade.
import type { Migration } from '../migrate.ts'

export const accounts: Migration = {
  version: 2,
  name: 'accounts',
  up(db) {
    db.exec(`
      CREATE TABLE accounts (
        id TEXT PRIMARY KEY,
        role TEXT NOT NULL CHECK (role IN ('owner', 'viewer')),
        name TEXT NOT NULL,
        name_key TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL DEFAULT '',
        must_change INTEGER NOT NULL DEFAULT 0,
        layouts TEXT NOT NULL DEFAULT '[]',
        show_metrics INTEGER NOT NULL DEFAULT 0,
        disabled INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        last_seen_at INTEGER,
        password_changed_at INTEGER
      );
      CREATE UNIQUE INDEX accounts_single_owner ON accounts (role) WHERE role = 'owner';
      CREATE TABLE sessions (
        token_hash TEXT PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        ip TEXT NOT NULL DEFAULT '',
        user_agent TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX sessions_account ON sessions (account_id);
      CREATE TABLE one_time_codes (
        purpose TEXT NOT NULL,
        account_id TEXT NOT NULL DEFAULT '',
        code_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        PRIMARY KEY (purpose, account_id)
      );
      CREATE TABLE audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL,
        event TEXT NOT NULL,
        account_id TEXT,
        account_name TEXT,
        ip TEXT,
        detail TEXT,
        count INTEGER NOT NULL DEFAULT 1
      );
    `)
    const old = db.prepare("SELECT value FROM meta WHERE key = 'admin_hash'").get() as { value?: string } | undefined
    if (old?.value) {
      const now = Date.now()
      db.prepare(
        "INSERT INTO accounts (id, role, name, name_key, password_hash, created_at, password_changed_at) VALUES ('owner', 'owner', 'Owner', 'owner', ?, ?, ?)",
      ).run(old.value, now, now)
      db.prepare(
        "INSERT INTO audit_log (at, event, account_id, account_name, detail) VALUES (?, 'owner.upgraded', 'owner', 'Owner', ?)",
      ).run(now, JSON.stringify({ from: '0.1.0' }))
    }
    db.exec("DELETE FROM meta WHERE key IN ('admin_hash', 'session_secret')")
  },
}
