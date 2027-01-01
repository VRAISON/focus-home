// Every setting FOCUS Home reads from the environment, parsed and checked in one place.
// Nothing else in the server reads `process.env`.
import os from 'node:os'
import path from 'node:path'
import ipaddr from 'ipaddr.js'
import { DEFAULT_SNAPSHOT_KEEP } from './db/snapshot.ts'

export type LogLevel = 'silent' | 'error' | 'warn' | 'info' | 'debug'

export interface Config {
  /** The one directory that holds everything FOCUS Home stores. */
  dataDir: string
  /** The YAML layout file kept in step with the database. Undefined when switched off. */
  configFile?: string
  /** The built web interface. */
  webDir: string
  /**
   * True when FOCUS_ADMIN_PASSWORD is set. The variable is no longer used (its value is never read):
   * the server warns and carries on. The owner's password is changed with `focus-admin reset-owner`.
   */
  legacyAdminPassword: boolean
  /** When not empty, the only hosts the server may contact for health checks and integrations. */
  allowedHosts: string[]
  /** Let an approved health check or integration reach this machine itself. Off by default. */
  allowLoopback: boolean
  /** The named place health checks run from. Shown beside every result. */
  observerName: string
  /** Extra link schemes a tile may open besides http and https. */
  linkSchemes: string[]
  /** How long a layout draft made by an assistant waits for the owner before it expires. */
  proposalTtlMs: number
  /** Tests and development only: no sign-in lock, slow-down or per-address request limit. */
  relaxedLimits: boolean
  /** Allow sign-in over plain http, for a home network without https or for development. Off by default. */
  insecureLocal: boolean
  /** Extra origins (scheme, host and port) allowed to make changes. The address the page is served from always is. */
  trustedOrigins: string[]
  /** Reverse proxies whose X-Forwarded-For / -Proto / -Host headers are believed. Empty: none are. */
  trustedProxies: string[]
  /** A session ends after this long without a request. */
  sessionIdleMs: number
  /** A session ends this long after sign-in, whatever happens. */
  sessionMaxMs: number
  /** How long a setup code can be used. */
  setupCodeMs: number
  port: number
  host: string
  log: { level: LogLevel; requests: boolean }
  /** How many pre-upgrade copies of the database to keep. */
  snapshotKeep: number
}

/** The variables, for the configuration reference and for diagnostics. Values are never listed here. */
/**
 * Every variable the server reads. `shows` says what the diagnostics report may print for it, and
 * every entry must say so:
 *   'value'   the value itself: a switch, a number or a word that says nothing about the household;
 *   'private' only whether it is set, unless the owner asks for private details: a folder, a host
 *             name, an address or a list of them, or a name the owner chose;
 *   'secret'  only whether it is set, always.
 * When in doubt use 'private'. tests/diagnostics.test.ts holds the same list and fails on a
 * variable it does not know.
 */
export type EnvShows = 'value' | 'private' | 'secret'
export const ENV_VARS = [
  {
    name: 'FOCUS_DATA_DIR',
    shows: 'private',
    default: 'data',
    about: 'Directory for the database, uploads, snapshots and the layout file.',
  },
  {
    name: 'FOCUS_CONFIG_FILE',
    shows: 'private',
    default: '<data>/focus.yaml',
    about: 'Layout file kept in step with the database. Set to empty to switch it off.',
  },
  { name: 'FOCUS_WEB_DIR', shows: 'private', default: 'dist/web', about: 'Directory holding the built web interface.' },
  {
    name: 'FOCUS_ADMIN_PASSWORD',
    shows: 'secret',
    default: '',
    about:
      'No longer used; remove it. The server warns when it is set and ignores it. Change the owner password with "focus-admin reset-owner".',
  },
  {
    name: 'FOCUS_ALLOWED_HOSTS',
    shows: 'private',
    default: '',
    about: 'Comma-separated hosts, wildcards or ranges the server may contact. Empty: only the built-in rules apply.',
  },
  {
    name: 'FOCUS_ALLOW_LOOPBACK',
    shows: 'value',
    default: '0',
    about:
      'Set to 1 to let an approved health check or integration reach this machine itself (localhost). By default those addresses are refused, whatever is approved. For development, or when FOCUS Home shares the network of the host it runs on.',
  },
  {
    name: 'FOCUS_OBSERVER_NAME',
    shows: 'private',
    default: 'FOCUS on <host name>',
    about:
      'The name of the place health checks run from, shown beside every result. A result says what this place could reach, not what another device can.',
  },
  {
    name: 'FOCUS_TEST_RELAXED_LIMITS',
    shows: 'value',
    default: '',
    about:
      'For automated tests and development only. Set to 1 to switch off the limits on wrong setup codes and passwords and on requests per address. Refused unless FOCUS_INSECURE_LOCAL=1 is also set. Never set it on an installation anyone else can reach.',
  },
  {
    name: 'FOCUS_PROPOSAL_DAYS',
    shows: 'value',
    default: '7',
    about:
      'Days a layout draft made by an assistant waits for your review before it expires (1 to 30). A draft changes nothing until you approve it.',
  },
  {
    name: 'FOCUS_LINK_SCHEMES',
    shows: 'value',
    default: '',
    about:
      'Comma-separated extra kinds of link a tile may open besides http and https, for example ssh,vnc,smb. Links that can run code or open local files (javascript, data, file) can never be added.',
  },
  {
    name: 'FOCUS_INSECURE_LOCAL',
    shows: 'value',
    default: '0',
    about:
      'Set to 1 to allow sign-in over plain http (a home network without https, or development). By default sign-in needs https.',
  },
  {
    name: 'FOCUS_TRUSTED_ORIGINS',
    shows: 'private',
    default: '',
    about:
      'Comma-separated extra addresses allowed to make changes, for example https://home.example. Needed when a reverse proxy does not pass the original Host header.',
  },
  {
    name: 'FOCUS_TRUSTED_PROXIES',
    shows: 'private',
    default: '',
    about:
      'Comma-separated addresses or ranges of your reverse proxy, for example 172.18.0.0/16. Only then are its X-Forwarded-* headers believed.',
  },
  {
    name: 'FOCUS_SESSION_IDLE_HOURS',
    shows: 'value',
    default: '168',
    about: 'A sign-in ends after this many hours without use (1 to 8760).',
  },
  {
    name: 'FOCUS_SESSION_MAX_DAYS',
    shows: 'value',
    default: '30',
    about: 'A sign-in ends this many days after it was made (1 to 365).',
  },
  {
    name: 'FOCUS_SETUP_CODE_HOURS',
    shows: 'value',
    default: '24',
    about: 'How long a first-time setup code can be used (1 to 168).',
  },
  {
    name: 'FOCUS_SECURE_COOKIE',
    shows: 'value',
    default: '',
    about: 'No longer used; remove it. The sign-in cookie is always secure unless FOCUS_INSECURE_LOCAL=1.',
  },
  { name: 'FOCUS_LOG', shows: 'value', default: '0', about: 'Set to 1 to log every request (level "info").' },
  { name: 'FOCUS_LOG_LEVEL', shows: 'value', default: 'warn', about: 'One of silent, error, warn, info, debug.' },
  {
    name: 'FOCUS_SNAPSHOT_KEEP',
    shows: 'value',
    default: String(DEFAULT_SNAPSHOT_KEEP),
    about: 'How many pre-upgrade copies of the database to keep (1 to 100).',
  },
  { name: 'PORT', shows: 'value', default: '8090', about: 'Port to listen on.' },
  { name: 'HOST', shows: 'private', default: '0.0.0.0', about: 'Address to listen on.' },
] as const satisfies readonly { name: string; shows: EnvShows; default: string; about: string }[]

/** "FOCUS on nas": where the checks run from, when the owner gave no name. */
export function defaultObserverName(hostname: string = os.hostname()): string {
  const short = hostname
    .split('.')[0]
    .replace(/[^A-Za-z0-9_-]/g, '')
    .slice(0, 40)
  return short ? `FOCUS on ${short}` : 'FOCUS'
}

export class ConfigError extends Error {
  problems: string[]
  constructor(problems: string[]) {
    super(`FOCUS Home cannot start because of its settings:\n${problems.map((p) => `  - ${p}`).join('\n')}`)
    this.name = 'ConfigError'
    this.problems = problems
  }
}

const TRUE = new Set(['1', 'true', 'yes', 'on'])
const FALSE = new Set(['', '0', 'false', 'no', 'off'])
const LEVELS: LogLevel[] = ['silent', 'error', 'warn', 'info', 'debug']

/** Reads the settings. Throws one ConfigError that lists every problem found. */
export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const problems: string[] = []
  const flag = (name: string): boolean => {
    const v = (env[name] ?? '').trim().toLowerCase()
    if (TRUE.has(v)) return true
    if (!FALSE.has(v)) problems.push(`${name} must be 1 or 0.`)
    return false
  }
  const whole = (name: string, fallback: number, min: number, max: number): number => {
    const raw = (env[name] ?? '').trim()
    if (!raw) return fallback
    const n = Number(raw)
    if (!Number.isInteger(n) || n < min || n > max) {
      problems.push(`${name} must be a whole number from ${min} to ${max}.`)
      return fallback
    }
    return n
  }

  const dataDir = path.resolve(env.FOCUS_DATA_DIR?.trim() || 'data')
  // An empty value switches the layout file off; leaving the variable out uses the default place.
  const configFile =
    env.FOCUS_CONFIG_FILE === '' ? undefined : path.resolve(env.FOCUS_CONFIG_FILE ?? path.join(dataDir, 'focus.yaml'))
  const allowedHosts = (env.FOCUS_ALLOWED_HOSTS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  for (const h of allowedHosts)
    if (/[\s/]/.test(h.replace(/\/\d{1,3}$/, '')))
      problems.push(
        'FOCUS_ALLOWED_HOSTS must be host names, addresses or ranges separated by commas, without "http://".',
      )

  const list = (name: string) =>
    (env[name] ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  const trustedOrigins: string[] = []
  for (const raw of list('FOCUS_TRUSTED_ORIGINS')) {
    let origin: string | undefined
    try {
      const u = new URL(raw)
      if ((u.protocol === 'http:' || u.protocol === 'https:') && u.pathname === '/' && !u.search && !u.username)
        origin = u.origin
    } catch {
      // Reported below.
    }
    if (origin) trustedOrigins.push(origin)
    else
      problems.push(
        'FOCUS_TRUSTED_ORIGINS must be addresses such as https://home.example (scheme and host, no path), separated by commas.',
      )
  }
  const trustedProxies = list('FOCUS_TRUSTED_PROXIES')
  for (const p of trustedProxies) {
    const ok = p.includes('/') ? ipaddr.isValidCIDR(p) : ipaddr.isValid(p)
    if (!ok)
      problems.push('FOCUS_TRUSTED_PROXIES must be addresses or ranges such as 172.18.0.0/16, separated by commas.')
  }
  // The old switch is accepted and ignored, so an existing container keeps starting.
  flag('FOCUS_SECURE_COOKIE')

  let observerName = (env.FOCUS_OBSERVER_NAME ?? '').trim()
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are exactly what is refused here
  if (observerName.length > 60 || /[\u0000-\u001f\u007f<>]/.test(observerName)) {
    problems.push('FOCUS_OBSERVER_NAME must be a short plain name (at most 60 characters).')
    observerName = ''
  }
  observerName ||= defaultObserverName()

  const linkSchemes = (env.FOCUS_LINK_SCHEMES ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase().replace(/:$/, ''))
    .filter(Boolean)
  if (linkSchemes.some((s) => !/^[a-z][a-z0-9+.-]*$/.test(s)))
    problems.push('FOCUS_LINK_SCHEMES must be scheme names such as ssh or vnc, separated by commas.')

  const relaxedLimits = flag('FOCUS_TEST_RELAXED_LIMITS')
  if (relaxedLimits && !flag('FOCUS_INSECURE_LOCAL'))
    problems.push(
      'FOCUS_TEST_RELAXED_LIMITS=1 switches off the protection against password guessing. It is only accepted together with FOCUS_INSECURE_LOCAL=1, for tests and development on this machine. Remove it.',
    )

  const requests = flag('FOCUS_LOG')
  const rawLevel = (env.FOCUS_LOG_LEVEL ?? '').trim().toLowerCase()
  if (rawLevel && !LEVELS.includes(rawLevel as LogLevel))
    problems.push(`FOCUS_LOG_LEVEL must be one of ${LEVELS.join(', ')}.`)
  const level = (LEVELS.includes(rawLevel as LogLevel) ? rawLevel : requests ? 'info' : 'warn') as LogLevel

  const config: Config = {
    dataDir,
    configFile,
    webDir: path.resolve(env.FOCUS_WEB_DIR?.trim() || 'dist/web'),
    legacyAdminPassword: !!env.FOCUS_ADMIN_PASSWORD,
    allowedHosts,
    allowLoopback: flag('FOCUS_ALLOW_LOOPBACK'),
    observerName,
    linkSchemes,
    proposalTtlMs: whole('FOCUS_PROPOSAL_DAYS', 7, 1, 30) * 86_400_000,
    relaxedLimits,
    insecureLocal: flag('FOCUS_INSECURE_LOCAL'),
    trustedOrigins,
    trustedProxies,
    sessionIdleMs: whole('FOCUS_SESSION_IDLE_HOURS', 168, 1, 8760) * 3_600_000,
    sessionMaxMs: whole('FOCUS_SESSION_MAX_DAYS', 30, 1, 365) * 86_400_000,
    setupCodeMs: whole('FOCUS_SETUP_CODE_HOURS', 24, 1, 168) * 3_600_000,
    port: whole('PORT', 8090, 1, 65535),
    host: env.HOST?.trim() || '0.0.0.0',
    log: { level, requests },
    snapshotKeep: whole('FOCUS_SNAPSHOT_KEEP', DEFAULT_SNAPSHOT_KEEP, 1, 100),
  }
  if (problems.length) throw new ConfigError([...new Set(problems)])
  return config
}
