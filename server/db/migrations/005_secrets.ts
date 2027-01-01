// Schema 5: a place for encrypted integration secrets.
//
// Until now a secret (an API key, a token) sat in plain text inside the integration's `config`.
// This step only adds the column. The values are moved and encrypted the first time the database
// is opened for writing afterwards (see `Store.sealPlainSecrets`), because that needs the key file
// in the data directory and an upgrade step must not touch files.
import type { Migration } from '../migrate.ts'

export const secrets: Migration = {
  version: 5,
  name: 'secrets',
  up(db) {
    db.exec("ALTER TABLE integrations ADD COLUMN secrets TEXT NOT NULL DEFAULT ''")
  },
}
