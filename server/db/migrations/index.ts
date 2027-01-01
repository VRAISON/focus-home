// The list of database upgrades, oldest first.
//
// How to add one:
//   1. Create `NNN_name.ts` in this directory exporting a `Migration`
//      (`{ version: NNN, name: 'name', up(db) { db.exec('...') } }`). Copy `001_baseline.ts`.
//   2. Import it here and add it to MIGRATIONS. That is the whole change: the next start takes a
//      verified copy of the database, applies the new step and records it.
//
// Rules:
//   - Forward only. Never edit or renumber a step that has shipped; add a new one.
//   - `up` runs inside one transaction together with every other pending step. Do not begin or commit
//     a transaction in it, and do not run VACUUM or change `PRAGMA foreign_keys` or `journal_mode`.
//     If it throws, everything is rolled back and the database stays exactly as it was.
//   - Keep steps quick and free of network or file access, so a failure can always be undone.
//
// Reserved number: 004_assistant. A database that already has 005 takes 004 when it arrives:
// steps are applied by number, whichever are missing.
import type { Migration } from '../migrate.ts'
import { baseline } from './001_baseline.ts'
import { accounts } from './002_accounts.ts'
import { monitoring } from './003_monitoring.ts'
import { assistant } from './004_assistant.ts'
import { secrets } from './005_secrets.ts'
import { oldVersionGuard } from './006_old_version_guard.ts'

export const MIGRATIONS: Migration[] = [baseline, accounts, monitoring, assistant, secrets, oldVersionGuard]
