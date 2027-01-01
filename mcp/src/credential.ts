// Where the bridge keeps its credential: a file only the current user can read, or the macOS Keychain.
// The credential never comes from command-line arguments and is never printed.

import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { BridgeConfig } from './config.ts'
import { protect } from './log.ts'

export class CredentialError extends Error {}

export const KEYCHAIN_SERVICE = 'focus-home-mcp'
const SECURITY_TOOL = '/usr/bin/security'
const MAX_FILE_BYTES = 4096

/** Accepts any single-line printable token of a sensible length; the server decides if it is valid. */
export function normalizeCredential(raw: string): string {
  const value = raw.replace(/^\uFEFF/, '').trim()
  if (value === '') throw new CredentialError('The credential is empty.')
  if (!/^[\x21-\x7e]{20,512}$/.test(value)) {
    throw new CredentialError(
      'That does not look like a FOCUS credential. Copy it again from Settings, Assistant access.',
    )
  }
  return value
}

/** Read the credential file, refusing one that other users of this computer could read. */
export function readCredentialFile(file: string): string {
  let fd: number
  try {
    fd = fs.openSync(file, 'r')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new CredentialError('No credential is stored yet. Run "focus-mcp login" first.')
    }
    throw new CredentialError('The credential file cannot be opened.')
  }
  try {
    const stat = fs.fstatSync(fd)
    if (!stat.isFile()) throw new CredentialError('The credential path is not a regular file.')
    if (process.platform !== 'win32') {
      if ((stat.mode & 0o077) !== 0) {
        throw new CredentialError(
          'The credential file can be read by other users. Run "chmod 600" on it, or run "focus-mcp login" again.',
        )
      }
      if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) {
        throw new CredentialError('The credential file belongs to another user.')
      }
    }
    if (stat.size > MAX_FILE_BYTES) throw new CredentialError('The credential file is too large.')
    const buffer = Buffer.alloc(MAX_FILE_BYTES)
    const length = fs.readSync(fd, buffer, 0, MAX_FILE_BYTES, 0)
    return normalizeCredential(buffer.subarray(0, length).toString('utf8'))
  } finally {
    fs.closeSync(fd)
  }
}

/** Write the credential so that only the current user can read it (file 0600, folder 0700). */
export function writeCredentialFile(file: string, credential: string): void {
  const value = normalizeCredential(credential)
  const dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const temp = path.join(dir, `.credential-${process.pid}-${Date.now()}.tmp`)
  try {
    fs.writeFileSync(temp, `${value}\n`, { mode: 0o600, flag: 'wx' })
    fs.chmodSync(temp, 0o600)
    fs.renameSync(temp, file)
  } catch {
    fs.rmSync(temp, { force: true })
    throw new CredentialError('The credential could not be saved.')
  }
}

export function deleteCredentialFile(file: string): boolean {
  try {
    fs.unlinkSync(file)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw new CredentialError('The credential file could not be removed.')
  }
}

type Runner = (file: string, args: string[]) => Promise<{ code: number; stdout: string }>

const runSecurity: Runner = (file, args) =>
  new Promise((resolve) => {
    execFile(file, args, { timeout: 15_000, maxBuffer: 64 * 1024, windowsHide: true }, (error, stdout) => {
      const code = error ? (typeof (error as any).code === 'number' ? (error as any).code : 1) : 0
      resolve({ code, stdout: String(stdout) })
    })
  })

/** The Keychain item is named after the server address, so two servers never share a credential. */
export function keychainReadArgs(origin: string): string[] {
  return ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', origin, '-w']
}

export async function readKeychain(origin: string, run: Runner = runSecurity): Promise<string> {
  const { code, stdout } = await run(SECURITY_TOOL, keychainReadArgs(origin))
  if (code !== 0) {
    throw new CredentialError(
      'No credential for this server is in the Keychain. Run "focus-mcp login" with FOCUS_CREDENTIAL_STORE=keychain.',
    )
  }
  return normalizeCredential(stdout)
}

/**
 * Store in the Keychain. The `security` tool asks for the value itself on the terminal, so the
 * credential is never passed as an argument (arguments are visible to other programs).
 */
export function storeKeychainInteractive(origin: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(
      SECURITY_TOOL,
      [
        'add-generic-password',
        '-U',
        '-s',
        KEYCHAIN_SERVICE,
        '-a',
        origin,
        '-l',
        'FOCUS Home assistant credential',
        '-w',
      ],
      { stdio: 'inherit' },
    )
    child.on('error', () => resolve(false))
    child.on('exit', (code) => resolve(code === 0))
  })
}

export async function deleteKeychain(origin: string, run: Runner = runSecurity): Promise<boolean> {
  const { code } = await run(SECURITY_TOOL, ['delete-generic-password', '-s', KEYCHAIN_SERVICE, '-a', origin])
  return code === 0
}

/** Gives the current credential on demand. Reading again each time means a new login takes effect at once. */
export interface CredentialSource {
  get(): Promise<string>
  /** Forget anything cached, after the server refused the credential. */
  forget(): void
}

export function credentialSource(config: BridgeConfig): CredentialSource {
  let cached: string | null = null
  return {
    async get() {
      if (config.store === 'keychain') {
        cached ??= await readKeychain(config.origin)
        protect(cached)
        return cached
      }
      const value = readCredentialFile(config.credentialFile)
      protect(value)
      return value
    },
    forget() {
      cached = null
    },
  }
}

/** Read one line from the terminal without showing it. */
export function promptHidden(question: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const input = process.stdin
    process.stderr.write(question)
    input.setRawMode(true)
    input.resume()
    input.setEncoding('utf8')
    let value = ''
    const finish = (error?: Error) => {
      input.setRawMode(false)
      input.pause()
      input.off('data', onData)
      process.stderr.write('\n')
      if (error) reject(error)
      else resolve(value)
    }
    const onData = (chunk: string) => {
      for (const char of chunk) {
        if (char === '\r' || char === '\n' || char === '\u0004') return finish()
        if (char === '\u0003') return finish(new CredentialError('Cancelled.'))
        if (char === '\u007f' || char === '\b') value = value.slice(0, -1)
        else if (char >= ' ') value += char
      }
    }
    input.on('data', onData)
  })
}

/** Read the credential from piped input: the first line, at most a few kilobytes. */
export function readPiped(): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = ''
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', (chunk: string) => {
      data += chunk
      if (data.length > MAX_FILE_BYTES) reject(new CredentialError('The input is too long.'))
    })
    process.stdin.on('end', () => resolve(data.split(/\r?\n/)[0] ?? ''))
    process.stdin.on('error', () => reject(new CredentialError('The input could not be read.')))
  })
}
