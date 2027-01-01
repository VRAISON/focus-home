// The two small files that go with ownership of an installation.
//
//   <data>/setup-token   the one-time setup code in clear, readable by its owner only. It exists
//                        only while nobody owns the installation, and is removed at the claim.
//                        Read it with `focus-admin setup-token`. It is never put in a backup.
//   <data>/claimed       a marker written when the installation is claimed (or when an upgraded
//                        0.1.0 installation with a password first starts). While it exists the
//                        server never offers setup again, even if the database is lost or damaged.
import fs from 'node:fs'
import path from 'node:path'

export const SETUP_TOKEN_FILE = 'setup-token'
export const CLAIMED_FILE = 'claimed'
/** Written by `focus-admin reset-owner`; the running server reads it, forgets every sign-in
 *  lock and slow-down, and removes it. It holds a time and nothing else. */
export const LOCKOUT_RESET_FILE = 'lockout-reset'

const usable = (dataDir: string) => dataDir !== ':memory:'

export function isMarkedClaimed(dataDir: string): boolean {
  return usable(dataDir) && fs.existsSync(path.join(dataDir, CLAIMED_FILE))
}

export function writeClaimedMarker(dataDir: string, at: number, how: string) {
  if (!usable(dataDir) || isMarkedClaimed(dataDir)) return
  const text = `${JSON.stringify({ claimedAt: new Date(at).toISOString(), how })}\nThis installation has an owner. While this file exists FOCUS Home never offers first-time setup again.\n`
  fs.writeFileSync(path.join(dataDir, CLAIMED_FILE), text, { mode: 0o600 })
}

export function readSetupToken(dataDir: string): string | undefined {
  if (!usable(dataDir)) return undefined
  try {
    return fs.readFileSync(path.join(dataDir, SETUP_TOKEN_FILE), 'utf8').trim() || undefined
  } catch {
    return undefined
  }
}

export function writeSetupToken(dataDir: string, code: string) {
  if (!usable(dataDir)) return
  const file = path.join(dataDir, SETUP_TOKEN_FILE)
  const part = `${file}.${process.pid}.part`
  fs.writeFileSync(part, `${code}\n`, { mode: 0o600 })
  fs.chmodSync(part, 0o600)
  fs.renameSync(part, file)
}

export function removeSetupToken(dataDir: string) {
  if (usable(dataDir)) fs.rmSync(path.join(dataDir, SETUP_TOKEN_FILE), { force: true })
}

export type RecoveryReason = 'database-missing' | 'database-damaged' | 'no-owner'

const RECOVERY_TEXT: Record<RecoveryReason, { message: string; steps: string[] }> = {
  'database-missing': {
    message:
      'This FOCUS Home was set up before, but its database is missing. Nothing was reset, and first-time setup stays closed.',
    steps: [
      'On the machine that runs FOCUS Home, restore your latest backup into an empty directory: focus-admin restore <backup file> --into <empty directory>',
      'Start FOCUS Home with its data directory pointing at the restored directory.',
      'If you have no backup and want to start again from nothing, delete the file named "claimed" in the data directory and restart. Setup then opens with a new setup code.',
    ],
  },
  'database-damaged': {
    message:
      'This FOCUS Home was set up before, but its database cannot be read. Nothing was reset, and first-time setup stays closed.',
    steps: [
      'On the machine that runs FOCUS Home, restore your latest backup into an empty directory: focus-admin restore <backup file> --into <empty directory>',
      'Or use one of the copies in the "snapshots" folder of the data directory.',
      'Start FOCUS Home with its data directory pointing at the restored directory.',
    ],
  },
  'no-owner': {
    message:
      'This FOCUS Home was set up before, but its database holds no owner account. First-time setup stays closed.',
    steps: [
      'On the machine that runs FOCUS Home, set a new owner password: focus-admin reset-owner   (with Docker: docker exec -it <container> focus-admin reset-owner)',
      'Or restore your latest backup into an empty directory: focus-admin restore <backup file> --into <empty directory>',
      'Then restart FOCUS Home.',
    ],
  },
}

/** The installation was claimed once, and the database can no longer vouch for its owner. */
export class RecoveryNeededError extends Error {
  reason: RecoveryReason
  steps: string[]
  constructor(reason: RecoveryReason, detail?: string) {
    const text = RECOVERY_TEXT[reason]
    super(`${text.message}${detail ? ` (${detail})` : ''}`)
    this.name = 'RecoveryNeededError'
    this.reason = reason
    this.steps = text.steps
  }
  /** Safe to show to anyone: no paths and no details of the failure. */
  get publicInfo() {
    return { reason: this.reason, message: RECOVERY_TEXT[this.reason].message, steps: this.steps }
  }
}

/** Asks the running server to forget its sign-in locks (they live in its memory, which the
 *  command line cannot reach). */
export function writeLockoutReset(dataDir: string, at: number) {
  if (!usable(dataDir)) return
  fs.writeFileSync(path.join(dataDir, LOCKOUT_RESET_FILE), `${new Date(at).toISOString()} ${process.pid}\n`, {
    mode: 0o600,
  })
}

/** The request left by `writeLockoutReset`, if there is one. The file is removed when it can be;
 *  the text lets the caller ignore one it has already acted on when it cannot. */
export function takeLockoutReset(dataDir: string): string | undefined {
  if (!usable(dataDir)) return undefined
  const file = path.join(dataDir, LOCKOUT_RESET_FILE)
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8').trim()
  } catch {
    return undefined
  }
  try {
    fs.rmSync(file, { force: true })
  } catch {
    /* read-only data directory: the caller remembers the text instead */
  }
  return text || 'reset'
}
