// Test helper, run as a separate process: takes the upgrade lock in the given data directory and
// holds it until the process is killed.
import { acquireLock } from '../../server/db/lock.ts'

acquireLock(process.argv[2])
console.log('locked')
setInterval(() => {}, 1000)
