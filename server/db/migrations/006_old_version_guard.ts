// Schema 6: make FOCUS Home 0.1.0 refuse this database instead of misreading it.
//
// 0.1.0 has no idea of schema versions. Started on a database this version has upgraded, it would
// look for the administrator password in `meta`, not find it (it lives in `accounts` since schema
// 2), decide nobody owns the installation, and let the first visitor set a password.
//
// 0.1.0 cannot be changed, so the data is arranged so that it cannot get that far. The settings
// table is renamed to `app_meta`, and the name `meta` is given to a view without the columns 0.1.0
// asks for. The first thing 0.1.0 does at start is `SELECT value FROM meta WHERE key = ?`; that
// statement now fails ("no such column: value") and the old server stops before it listens.
//
// The copy taken before the upgrade is not touched, so going back to 0.1.0 still works the
// documented way: start 0.1.0 on a fresh folder made from that copy.
import type { Migration } from '../migrate.ts'

/** The settings table since schema 6. Before that it was called `meta`. */
export const META_TABLE = 'app_meta'

export const oldVersionGuard: Migration = {
  version: 6,
  name: 'old_version_guard',
  up(db) {
    db.exec(`
      ALTER TABLE meta RENAME TO ${META_TABLE};
      CREATE VIEW meta AS
        SELECT 'This data belongs to a newer FOCUS Home. Version 0.1.0 cannot open it: start the newer version, or start 0.1.0 on a fresh folder made from the copy in snapshots/.' AS notice;
    `)
  },
}
