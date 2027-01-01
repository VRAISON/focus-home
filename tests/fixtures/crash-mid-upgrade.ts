// Test helper, run as a separate process: starts an upgrade of the database in the given data
// directory and dies, without any clean-up, halfway through the second step.
import { Store } from '../../server/db/index.ts'
import { baseline } from '../../server/db/migrations/001_baseline.ts'

new Store(process.argv[2], {
  migrations: [
    baseline,
    {
      version: 2,
      name: 'half_done',
      up(db) {
        db.exec(
          "CREATE TABLE half_done (id INTEGER PRIMARY KEY); INSERT INTO half_done VALUES (1); DELETE FROM profiles; UPDATE meta SET value = 'changed'",
        )
        process.kill(process.pid, 'SIGKILL')
      },
    },
  ],
})
