// Passwords. Hashing is scrypt from Node's own crypto (OpenSSL), so nothing native is added and
// nothing slow runs in JavaScript.
//
// Parameters: N = 65536 (2^16), r = 8, p = 2, a 16-byte random salt and a 32-byte result. This is
// one of the settings OWASP lists as equivalent for scrypt; each check uses about 64 MiB for a
// fraction of a second. Argon2id was considered: the only copy available without a native module
// (@noble/hashes) runs in JavaScript, where the same wait buys far less work than OpenSSL's scrypt.
//
// Stored form:  scrypt$N=65536,r=8,p=2$<salt>$<hash>   (base64url)
// FOCUS Home 0.1.0 stored  scrypt$<salt hex>$<hash hex>  with Node's defaults (N = 16384, r = 8,
// p = 1). Those still verify, and are replaced with the current form at the next sign-in.
import crypto from 'node:crypto'

export const MIN_PASSWORD = 10
export const MAX_PASSWORD = 256
const KEY_BYTES = 32
let dummy: Promise<string> | undefined

interface Params {
  N: number
  r: number
  p: number
}

/** The cost every installation uses. Nothing read from the environment or a setting changes it. */
export const PRODUCTION_COST: Readonly<Params> = Object.freeze({ N: 65536, r: 8, p: 2 })
let CURRENT: Readonly<Params> = PRODUCTION_COST

/**
 * For the test suite only: hash with a small cost so that tests which sign in many times do not
 * spend their time (and, on a busy machine, their time limit) on scrypt. It works only inside the
 * test runner, which sets VITEST; anywhere else it throws and the cost stays as it is. Pass null to
 * go back to the production cost. Hashes made at a small cost count as outdated under the
 * production cost, like any other older setting.
 */
export function setPasswordCostForTests(cost: Params | null): void {
  if (!process.env.VITEST) throw new Error('The password cost can only be changed by the test suite.')
  CURRENT = cost ? Object.freeze({ ...cost }) : PRODUCTION_COST
  dummy = undefined
}

/** Why a new password cannot be used, or null when it can. Length only: no composition rules. */
export function passwordProblem(password: unknown): string | null {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`
  if (password.length > MAX_PASSWORD) return `Use at most ${MAX_PASSWORD} characters.`
  return null
}

// At most two hashes run at once, so a burst of sign-ins cannot use memory without limit.
let running = 0
const waiting: (() => void)[] = []
async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= 2) await new Promise<void>((resolve) => waiting.push(resolve))
  running++
  try {
    return await fn()
  } finally {
    running--
    waiting.shift()?.()
  }
}

function derive(password: string, salt: Buffer, params: Params, bytes: number): Promise<Buffer> {
  return slot(
    () =>
      new Promise<Buffer>((resolve, reject) =>
        crypto.scrypt(password, salt, bytes, { ...params, maxmem: 256 * params.N * params.r }, (err, key) =>
          err ? reject(err) : resolve(key),
        ),
      ),
  )
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16)
  const key = await derive(password.normalize('NFKC'), salt, CURRENT, KEY_BYTES)
  return `scrypt$N=${CURRENT.N},r=${CURRENT.r},p=${CURRENT.p}$${salt.toString('base64url')}$${key.toString('base64url')}`
}

function parse(stored: string): { params: Params; salt: Buffer; hash: Buffer; legacy: boolean } | null {
  const parts = stored.split('$')
  if (parts[0] !== 'scrypt') return null
  if (parts.length === 3 && parts[1] && parts[2])
    return {
      params: { N: 16384, r: 8, p: 1 },
      salt: Buffer.from(parts[1], 'hex'),
      hash: Buffer.from(parts[2], 'hex'),
      legacy: true,
    }
  if (parts.length !== 4) return null
  const m = /^N=(\d+),r=(\d+),p=(\d+)$/.exec(parts[1])
  if (!m) return null
  const params = { N: Number(m[1]), r: Number(m[2]), p: Number(m[3]) }
  // Refuse absurd settings rather than spend memory on them.
  if (params.N < 1024 || params.N > 1 << 20 || (params.N & (params.N - 1)) !== 0) return null
  if (params.r < 1 || params.r > 16 || params.p < 1 || params.p > 16) return null
  return {
    params,
    salt: Buffer.from(parts[2], 'base64url'),
    hash: Buffer.from(parts[3], 'base64url'),
    legacy: false,
  }
}

/** Compares in constant time. A stored value that cannot be read never matches. */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const p = parse(stored)
  if (!p || p.hash.length < 16 || typeof password !== 'string' || password.length > MAX_PASSWORD) return false
  // 0.1.0 hashed the password exactly as typed.
  const got = await derive(p.legacy ? password : password.normalize('NFKC'), p.salt, p.params, p.hash.length)
  return crypto.timingSafeEqual(got, p.hash)
}

/** True when the stored hash was made with older settings and should be replaced after a sign-in. */
export function needsRehash(stored: string): boolean {
  const p = parse(stored)
  return !p || p.legacy || p.params.N !== CURRENT.N || p.params.r !== CURRENT.r || p.params.p !== CURRENT.p
}

/** Spends the same time as a real check, so an unknown name cannot be told from a wrong password. */
export async function verifyAgainstNothing(password: string): Promise<false> {
  dummy ??= hashPassword(crypto.randomBytes(16).toString('hex'))
  await verifyPassword(password, await dummy)
  return false
}

/** The form FOCUS Home 0.1.0 wrote. Only for building upgrade fixtures in tests. */
export function legacyHashPassword(password: string): string {
  const salt = crypto.randomBytes(16)
  return `scrypt$${salt.toString('hex')}$${crypto.scryptSync(password, salt, 32).toString('hex')}`
}
