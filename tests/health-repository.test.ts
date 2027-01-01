import { DatabaseSync } from 'node:sqlite'
import { monitoring } from '../server/db/migrations/003_monitoring.ts'
import { MemoryHealthRepository } from '../server/health/repository.ts'
import { SqliteHealthRepository } from '../server/health/sqlite-repository.ts'
import { repositoryContract } from './health-repository.contract.ts'

repositoryContract('in memory', () => new MemoryHealthRepository())

repositoryContract('SQLite', () => {
  const db = new DatabaseSync(':memory:')
  monitoring.up(db)
  return new SqliteHealthRepository(db)
})
