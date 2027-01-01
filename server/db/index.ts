// The storage layer. Import from here rather than from the files beside it.

export { acquireLock, LOCK_FILE, LockedError } from './lock.ts'
export {
  DamagedDatabaseError,
  inspectSchema,
  latestVersion,
  type MigrateOptions,
  type MigrateResult,
  type Migration,
  MigrationError,
  migrate,
  type SchemaState,
  SchemaTooNewError,
  UnknownDatabaseError,
} from './migrate.ts'
export { MIGRATIONS } from './migrations/index.ts'
export { DEFAULT_SNAPSHOT_KEEP, listSnapshots, SNAPSHOT_DIR } from './snapshot.ts'
export { DB_FILE, ICON_DIR, openDatabase, Store } from './store.ts'
