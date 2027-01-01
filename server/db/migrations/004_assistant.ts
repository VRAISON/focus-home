// Schema 4: assistant access.
//
//   - Every layout gets a `revision`: a whole number that only grows and is never reused, even
//     when a layout is deleted and another is made with the same id. Two triggers keep it, so every
//     way of saving a layout (the interface, the YAML file, an import) counts, and saving a layout
//     without changing it does not.
//   - Credentials for the assistant API. Only a verifier (a hash) of each credential is stored.
//   - Proposals: drafts an assistant made, which only a signed-in owner can approve.
//   - Which launch links the owner has agreed to share with an assistant.
//   - Settings. Assistant access is off until the owner switches it on.
import type { Migration } from '../migrate.ts'

const BUMP = `
  UPDATE layout_revision_seq SET value = value + 1 WHERE id = 1;
  UPDATE profiles SET revision = (SELECT value FROM layout_revision_seq WHERE id = 1) WHERE id = NEW.id;
`

export const assistant: Migration = {
  version: 4,
  name: 'assistant',
  up(db) {
    db.exec(`
      ALTER TABLE profiles ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
      CREATE TABLE layout_revision_seq (id INTEGER PRIMARY KEY CHECK (id = 1), value INTEGER NOT NULL);
    `)
    const rows = db.prepare('SELECT id FROM profiles ORDER BY id').all() as { id: string }[]
    const set = db.prepare('UPDATE profiles SET revision = ? WHERE id = ?')
    rows.forEach((row, index) => void set.run(index + 1, row.id))
    db.prepare('INSERT INTO layout_revision_seq (id, value) VALUES (1, ?)').run(rows.length)
    db.exec(`
      CREATE TRIGGER profiles_revision_insert AFTER INSERT ON profiles BEGIN ${BUMP} END;
      CREATE TRIGGER profiles_revision_update AFTER UPDATE OF name, doc ON profiles
        WHEN NEW.name IS NOT OLD.name OR NEW.doc IS NOT OLD.doc BEGIN ${BUMP} END;

      CREATE TABLE assistant_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO assistant_settings (key, value) VALUES ('enabled', '0');

      CREATE TABLE assistant_credentials (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        -- Finds the row. Derived from the credential with a different hash than the verifier.
        lookup TEXT NOT NULL,
        -- SHA-256 of the credential. The credential itself is never stored.
        verifier TEXT NOT NULL,
        scopes TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        revoked_at INTEGER,
        rotated_at INTEGER,
        last_used_at INTEGER,
        last_used_route TEXT,
        last_whoami_at INTEGER,
        use_count INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX assistant_credentials_lookup ON assistant_credentials (lookup);
      CREATE TABLE assistant_credential_layouts (
        credential_id TEXT NOT NULL REFERENCES assistant_credentials (id) ON DELETE CASCADE,
        layout_id TEXT NOT NULL,
        PRIMARY KEY (credential_id, layout_id)
      );

      CREATE TABLE assistant_links (
        layout_id TEXT NOT NULL,
        app_id TEXT NOT NULL,
        -- SHA-256 of the exact link the owner agreed to. A changed address needs a new agreement.
        link_hash TEXT NOT NULL,
        approved_at INTEGER NOT NULL,
        PRIMARY KEY (layout_id, app_id)
      );

      CREATE TABLE assistant_proposals (
        id TEXT PRIMARY KEY,
        credential_id TEXT NOT NULL,
        credential_name TEXT NOT NULL,
        request_id TEXT NOT NULL,
        base_layout_id TEXT NOT NULL,
        base_layout_name TEXT NOT NULL,
        base_revision INTEGER NOT NULL,
        title TEXT NOT NULL,
        rationale TEXT NOT NULL DEFAULT '',
        payload TEXT NOT NULL,
        diff TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('draft', 'approved', 'rejected', 'expired', 'undone')),
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        decided_at INTEGER,
        mode TEXT CHECK (mode IS NULL OR mode IN ('copy', 'replace')),
        applied_layout_id TEXT,
        applied_revision INTEGER,
        undo_snapshot TEXT,
        undone_at INTEGER,
        UNIQUE (credential_id, request_id)
      );
      CREATE INDEX assistant_proposals_status ON assistant_proposals (status, created_at);

      -- A deleted layout takes its grants and link agreements with it, so a later layout that
      -- happens to get the same id starts with none.
      CREATE TRIGGER profiles_assistant_cleanup AFTER DELETE ON profiles BEGIN
        DELETE FROM assistant_credential_layouts WHERE layout_id = OLD.id;
        DELETE FROM assistant_links WHERE layout_id = OLD.id;
      END;
    `)
  },
}
