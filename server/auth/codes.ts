// One-time codes: the setup code that claims a fresh installation, and the sign-in code an owner
// can hand to a household member. Codes are random, shown in groups for typing, and only a hash of
// them is ever stored in the database.
import crypto from 'node:crypto'

// Crockford's alphabet: no I, L, O or U, so a code read aloud or copied by hand is unambiguous.
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

/** A new code of `groups` groups of four characters (5 bits each). Five groups carry 100 bits. */
export function generateCode(groups: number): string {
  const bytes = crypto.randomBytes(groups * 4)
  let out = ''
  for (let i = 0; i < bytes.length; i++) {
    if (i && i % 4 === 0) out += '-'
    out += ALPHABET[bytes[i] & 31]
  }
  return out
}

/** What was typed, reduced to the characters that count: case, spaces and dashes do not matter. */
export function normalizeCode(input: unknown): string {
  return String(input ?? '')
    .toUpperCase()
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1')
    .replace(/[^0-9A-Z]/g, '')
}

export function hashCode(code: string): string {
  return crypto
    .createHash('sha256')
    .update(`focus-home-code:${normalizeCode(code)}`)
    .digest('hex')
}

/** Constant-time comparison of two hex digests. */
export function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex')
  const y = Buffer.from(b, 'hex')
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y)
}

/** A session token: 256 random bits. Only `hashToken(token)` is stored. */
export function newToken(): string {
  return crypto.randomBytes(32).toString('base64url')
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex')
}
