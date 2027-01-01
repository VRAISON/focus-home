// Runs before every test file. Password hashing uses a small cost here so that the many sign-ins in
// the suite take milliseconds instead of most of the run; tests/server.test.ts checks the real cost.
import { setPasswordCostForTests } from '../server/auth/passwords.ts'

export const TEST_PASSWORD_COST = { N: 1024, r: 8, p: 1 }
setPasswordCostForTests(TEST_PASSWORD_COST)
