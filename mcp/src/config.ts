// Every setting the bridge reads, parsed once at start-up.
// The credential itself is never a setting: see credential.ts.

import os from 'node:os'
import path from 'node:path'

export class ConfigError extends Error {}

export interface BridgeConfig {
  /** Scheme, host and port of the FOCUS server. Fixed for the life of the process. */
  origin: string
  store: 'file' | 'keychain'
  credentialFile: string
  timeoutMs: number
}

type Env = Record<string, string | undefined>

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])

/** Check `FOCUS_URL` and reduce it to an origin. Refuses anything that is not a plain server address. */
export function parseOrigin(raw: string | undefined, allowLoopbackHttp: boolean): string {
  if (!raw?.trim()) {
    throw new ConfigError(
      'FOCUS_URL is not set. Set it to the address of your FOCUS server, for example https://focus.home.example',
    )
  }
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new ConfigError('FOCUS_URL is not a valid address.')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new ConfigError('FOCUS_URL must start with https://')
  if (url.username || url.password) throw new ConfigError('FOCUS_URL must not contain a user name or password.')
  if (url.search || url.hash) throw new ConfigError('FOCUS_URL must not contain a query or fragment.')
  if (url.pathname !== '/' && url.pathname !== '') {
    throw new ConfigError('FOCUS_URL must be the server address only, without a path.')
  }
  if (url.protocol === 'http:') {
    if (!LOOPBACK_HOSTS.has(url.hostname)) {
      throw new ConfigError('FOCUS_URL must use https. Plain http is only possible for 127.0.0.1 or localhost.')
    }
    if (!allowLoopbackHttp) {
      throw new ConfigError(
        'FOCUS_URL uses plain http. For development on this machine only, set FOCUS_ALLOW_LOOPBACK_HTTP=1.',
      )
    }
  }
  return url.origin
}

export function defaultCredentialFile(env: Env = process.env): string {
  const base = env.XDG_CONFIG_HOME?.trim() || path.join(os.homedir(), '.config')
  return path.join(base, 'focus-home', 'credential')
}

function parseStore(env: Env): 'file' | 'keychain' {
  const raw = (env.FOCUS_CREDENTIAL_STORE ?? 'file').trim().toLowerCase()
  if (raw === 'file' || raw === '') return 'file'
  if (raw === 'keychain') {
    if (process.platform !== 'darwin') throw new ConfigError('FOCUS_CREDENTIAL_STORE=keychain works on macOS only.')
    return 'keychain'
  }
  throw new ConfigError('FOCUS_CREDENTIAL_STORE must be "file" or "keychain".')
}

function parseCredentialFile(env: Env): string {
  const raw = env.FOCUS_CREDENTIAL_FILE?.trim()
  if (!raw) return defaultCredentialFile(env)
  if (!path.isAbsolute(raw)) throw new ConfigError('FOCUS_CREDENTIAL_FILE must be an absolute path.')
  return raw
}

function parseTimeout(env: Env): number {
  const raw = env.FOCUS_TIMEOUT_MS?.trim()
  if (!raw) return 10_000
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 500 || value > 60_000) {
    throw new ConfigError('FOCUS_TIMEOUT_MS must be a whole number from 500 to 60000.')
  }
  return value
}

/** Settings that do not need the server address (used by `login` and `logout` with the file store). */
export function loadStoreConfig(env: Env = process.env): Pick<BridgeConfig, 'store' | 'credentialFile'> {
  return { store: parseStore(env), credentialFile: parseCredentialFile(env) }
}

export function loadConfig(env: Env = process.env): BridgeConfig {
  return {
    origin: parseOrigin(env.FOCUS_URL, env.FOCUS_ALLOW_LOOPBACK_HTTP === '1'),
    ...loadStoreConfig(env),
    timeoutMs: parseTimeout(env),
  }
}
