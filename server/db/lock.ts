// The upgrade lock: a small file in the data directory that stops two processes from upgrading the
// database at the same time. A lock left behind by a process that has died is taken over.
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const LOCK_FILE = 'upgrade.lock'
/** How long a lock from another machine or container is trusted when its owner cannot be checked. */
export const STALE_LOCK_MS = 2 * 60_000

export class LockedError extends Error {
  lockFile: string
  constructor(lockFile: string, owner: string) {
    super(
      `Another FOCUS Home process is upgrading the database (${owner}). Wait for it to finish and start again. ` +
        `If nothing else is running, delete ${lockFile} and start again.`,
    )
    this.name = 'LockedError'
    this.lockFile = lockFile
  }
}

interface LockInfo {
  pid: number
  host: string
  at: number
  token: string
}

const heldHere = new Set<string>()

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err: any) {
    // EPERM means the process exists but belongs to someone else.
    return err?.code === 'EPERM'
  }
}

/** Decides whether an existing lock file still belongs to a running upgrade. */
function isStale(file: string, staleMs: number, now: number): { stale: boolean; owner: string } {
  let info: LockInfo | undefined
  let age = Number.POSITIVE_INFINITY
  try {
    age = now - fs.statSync(file).mtimeMs
    info = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    // Unreadable or half-written: give its writer a moment, then treat it as abandoned.
    return { stale: age > 2000, owner: 'unknown owner' }
  }
  if (!info || typeof info.pid !== 'number') return { stale: age > 2000, owner: 'unknown owner' }
  const owner = `process ${info.pid} on ${info.host}`
  if (info.host !== os.hostname()) return { stale: now - info.at > staleMs, owner }
  // The same process number on this machine, but not a lock this process took: a restarted container.
  if (info.pid === process.pid) return { stale: !heldHere.has(path.resolve(file)), owner: 'this process' }
  return { stale: !processIsAlive(info.pid), owner }
}

/** Takes the upgrade lock or throws LockedError. Returns the function that releases it. */
export function acquireLock(dataDir: string, opts: { staleMs?: number; now?: () => number } = {}): () => void {
  const file = path.resolve(dataDir, LOCK_FILE)
  const now = opts.now ?? Date.now
  const info: LockInfo = {
    pid: process.pid,
    host: os.hostname(),
    at: now(),
    token: crypto.randomBytes(8).toString('hex'),
  }
  for (let attempt = 0; ; attempt++) {
    try {
      fs.writeFileSync(file, JSON.stringify(info), { flag: 'wx', mode: 0o600 })
      break
    } catch (err: any) {
      if (err?.code !== 'EEXIST') throw err
      const { stale, owner } = isStale(file, opts.staleMs ?? STALE_LOCK_MS, now())
      if (!stale || attempt >= 3) throw new LockedError(file, owner)
      fs.rmSync(file, { force: true })
    }
  }
  heldHere.add(file)
  let released = false
  return () => {
    if (released) return
    released = true
    heldHere.delete(file)
    try {
      // Only remove the file if it is still ours.
      if ((JSON.parse(fs.readFileSync(file, 'utf8')) as LockInfo).token === info.token) fs.rmSync(file, { force: true })
    } catch {
      // Already gone.
    }
  }
}
