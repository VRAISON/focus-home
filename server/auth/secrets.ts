// Integration secrets at rest. They are encrypted with AES-256-GCM using a random key kept in
// `<data>/secrets.key` (readable by its owner only). The key is created the first time there is a
// secret to protect. A private backup leaves the key out unless asked, so the archive alone cannot
// reveal the secrets.
//
// Stored form:  v1.<key id>.<nonce>.<ciphertext>.<tag>   (base64url; the key id is the first 8 hex
// characters of the key's SHA-256, so "the key is missing" can be told from "this is another key").
// The integration's id is bound in as associated data, so a value cannot be moved to another row.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export const SECRETS_KEY_FILE = 'secrets.key'

export type SecretsProblem = 'key-missing' | 'wrong-key' | 'damaged'

/** The key file is there but cannot be used. It is never overwritten. */
export class SecretsKeyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SecretsKeyError'
  }
}

const keyId = (key: Buffer) => crypto.createHash('sha256').update(key).digest('hex').slice(0, 8)

export class SecretBox {
  private file: string | null
  private memoryKey?: Buffer

  /** `dataDir` null keeps the key in memory only (for a throwaway database). */
  constructor(dataDir: string | null) {
    this.file = dataDir ? path.join(dataDir, SECRETS_KEY_FILE) : null
  }

  /**
   * The key, or undefined when there is none yet. Throws SecretsKeyError when the file is unusable.
   * The file is read every time (it is 65 bytes), so a key that is put back is used at once.
   */
  private load(): Buffer | undefined {
    if (!this.file) return this.memoryKey
    let text: string
    try {
      text = fs.readFileSync(this.file, 'utf8').trim()
    } catch (err: any) {
      if (err?.code === 'ENOENT') return undefined
      throw new SecretsKeyError(`The secrets key file (${SECRETS_KEY_FILE}) in the data directory cannot be read.`)
    }
    if (!/^[a-f0-9]{64}$/.test(text))
      throw new SecretsKeyError(
        `The secrets key file (${SECRETS_KEY_FILE}) in the data directory is not a valid key. It was left as it is. Put the right file back, or move this one away and enter the integration secrets again.`,
      )
    return Buffer.from(text, 'hex')
  }

  hasKey(): boolean {
    try {
      return !!this.load()
    } catch {
      return false
    }
  }

  private ensureKey(): Buffer {
    const have = this.load()
    if (have) return have
    const key = crypto.randomBytes(32)
    if (!this.file) {
      this.memoryKey = key
      return key
    }
    try {
      // "wx": never replaces a key that appeared in the meantime.
      fs.writeFileSync(this.file, `${key.toString('hex')}\n`, { flag: 'wx', mode: 0o600 })
    } catch (err: any) {
      if (err?.code !== 'EEXIST') throw err
    }
    return this.load() as Buffer
  }

  /** Encrypts `plain`, creating the key if this is the first secret. */
  seal(plain: string, aad: string): string {
    const key = this.ensureKey()
    const nonce = crypto.randomBytes(12)
    const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce)
    cipher.setAAD(Buffer.from(aad))
    const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
    return [
      'v1',
      keyId(key),
      nonce.toString('base64url'),
      body.toString('base64url'),
      cipher.getAuthTag().toString('base64url'),
    ].join('.')
  }

  open(sealed: string, aad: string): { ok: true; plain: string } | { ok: false; problem: SecretsProblem } {
    const [version, id, nonce, body, tag] = sealed.split('.')
    if (version !== 'v1' || !id || !nonce || body === undefined || !tag) return { ok: false, problem: 'damaged' }
    let key: Buffer | undefined
    try {
      key = this.load()
    } catch {
      return { ok: false, problem: 'wrong-key' }
    }
    if (!key) return { ok: false, problem: 'key-missing' }
    if (keyId(key) !== id) return { ok: false, problem: 'wrong-key' }
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(nonce, 'base64url'))
      decipher.setAAD(Buffer.from(aad))
      decipher.setAuthTag(Buffer.from(tag, 'base64url'))
      const plain = Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()])
      return { ok: true, plain: plain.toString('utf8') }
    } catch {
      return { ok: false, problem: 'damaged' }
    }
  }
}

export const SECRETS_PROBLEM_TEXT: Record<SecretsProblem, string> = {
  'key-missing': `The secrets key is missing. Put ${SECRETS_KEY_FILE} back in the data directory, or enter this integration's secrets again.`,
  'wrong-key': `The secrets key in the data directory is not the one these secrets were saved with. Put the right ${SECRETS_KEY_FILE} back, or enter this integration's secrets again.`,
  damaged: "The stored secrets for this integration cannot be read. Enter this integration's secrets again.",
}
