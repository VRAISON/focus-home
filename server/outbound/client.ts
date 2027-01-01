// The outbound client: the only code in the server that opens a connection to another machine.
//
// What it guarantees for every request:
//   - the address is parsed once and judged by ./policy.ts;
//   - the host name is resolved here, every answer is judged, and the socket is then opened to
//     exactly those judged addresses (no second lookup, so a changed DNS answer cannot redirect it);
//   - after the socket is open, the address it actually reached is checked once more;
//   - TLS certificates are always verified against the host name, using the system authorities
//     plus the owner's own authorities, or against one pinned certificate the owner approved;
//   - redirects are not followed unless asked, and every followed step is judged like a new request;
//   - total time, time to first byte, response size (before and after decompression), the number
//     of requests at once and retries all have limits.
import crypto from 'node:crypto'
import dns from 'node:dns'
import fs from 'node:fs'
import type net from 'node:net'
import path from 'node:path'
import { pipeline, type Readable } from 'node:stream'
import tls from 'node:tls'
import zlib from 'node:zlib'
import { Agent, buildConnector, request as undiciRequest, WebSocket } from 'undici'
import { OutboundError } from './errors.ts'
import {
  type Approval,
  type ApprovalStore,
  type CheckedTarget,
  type ClassifiedAddress,
  canonicalAddress,
  classifyAddress,
  createPolicy,
  normalizePin,
  type OutboundPolicy,
  type OutboundPurpose,
  parseOutboundUrl,
} from './policy.ts'

// ---------- Options ----------

export type Resolver = (hostname: string) => Promise<{ address: string; family?: number }[]>

export interface OutboundClientConfig {
  /** FOCUS_ALLOWED_HOSTS. Empty means no extra restriction. */
  allowedHosts?: string | string[] | null
  /** Explicit local development mode: approvals with allowLoopback are honoured. Default false. */
  allowLoopback?: boolean
  /** Where approvals are looked up when a request does not carry one. */
  approvals?: ApprovalStore
  /** Directory of extra certificate authorities (*.pem, *.crt), normally <data>/ca. */
  caDir?: string
  /** Name resolution. Defaults to the operating system resolver. Tests inject their own. */
  resolver?: Resolver
  /** Requests in flight at once, in total. Default 16. */
  maxConcurrent?: number
  /** Requests in flight at once to one host and port. Default 4. */
  maxPerHost?: number
  /** Requests allowed to wait for a free slot. Default 64. */
  maxQueue?: number
  userAgent?: string
}

export type RedirectMode =
  /** Default. A redirect answer is returned to the caller as it is. */
  | 'manual'
  /** Follow redirects that stay on the same scheme, host and port. Anything else is an error. */
  | 'same-origin'
  /** Follow redirects anywhere the policy allows. Each step needs its own approval where one is
   *  required, and Authorization, Cookie and similar headers are dropped when the origin changes. */
  | 'validated'

export interface OutboundRequestOptions {
  purpose: OutboundPurpose
  /** The approval for this destination. When left out, the client's approval store is asked. */
  approval?: Approval | null
  method?: string
  headers?: Record<string, string>
  body?: string | Uint8Array
  /** Limit for the whole request including waiting for a slot, DNS, redirects and the body. */
  timeoutMs?: number
  /** Limit for the answer to start. Defaults to the total limit. */
  headersTimeoutMs?: number
  /** Largest response body kept, counted before and after decompression. */
  maxBytes?: number
  /** False skips the body (the default for health checks). */
  readBody?: boolean
  redirect?: RedirectMode
  /** Most redirect steps followed. Default 3, never more than 5. */
  maxRedirects?: number
  /** Extra attempts after a failed connection, for GET and HEAD only. Default 0, at most 2. */
  retries?: number
  signal?: AbortSignal
}

export interface OutboundResponse {
  status: number
  ok: boolean
  /** Final address without credentials. */
  url: string
  headers: Headers
  /** Empty when the body was not read. */
  body: Buffer
  /** Number of redirect steps followed. */
  redirects: number
  /** The address the connection actually reached. */
  remoteAddress: string
  elapsedMs: number
  text(): string
  json<T = unknown>(): T
}

export interface CertificateInfo {
  /** SHA-256 of the certificate, lower-case hex. Store it as the approval's tlsPinSha256. */
  sha256: string
  subject: string
  issuer: string
  validFrom: string
  validTo: string
  names: string[]
  /** True when the certificate already verifies without a pin (system or private authority). */
  trusted: boolean
  trustProblem?: string
}

export interface ResolvedDestination {
  destination: string
  approval: Approval | null
  addresses: ClassifiedAddress[]
}

export interface OutboundWebSocketOptions {
  /** WebSockets are for integrations only. */
  purpose: 'integration'
  /** The approval for this destination (scheme https for wss, http for ws). When left out, the
   *  client's approval store is asked. */
  approval?: Approval | null
  headers?: Record<string, string>
  protocols?: string[]
  /** Limit for resolving, connecting and the opening handshake. Default 10 seconds. */
  timeoutMs?: number
  /** Largest message accepted or sent, after decompression. Default 1 MB, at most 16 MB. */
  maxMessageBytes?: number
  /** Cancelling closes the socket. */
  signal?: AbortSignal
}

export interface OutboundWebSocket {
  /** scheme://host:port of the destination, safe to show. */
  readonly destination: string
  /** The address the connection actually reached. */
  readonly remoteAddress: string
  readonly closed: boolean
  /** Sends one text message. Throws when the socket is closed or the message is over the limit. */
  send(text: string): void
  /** Text messages from the far end. Returns a function that removes the listener. */
  onMessage(listener: (text: string) => void): () => void
  /** Called once when the socket ends: with null after a clean close, otherwise with the reason.
   *  A listener added after the end is called straight away. */
  onClose(listener: (reason: OutboundError | null) => void): () => void
  close(): Promise<void>
}

export interface OutboundClient {
  /** Opens a WebSocket under the same rules as fetch. wss only; ws is accepted solely for an
   *  approved loopback destination in development mode. The socket keeps one of the client's
   *  concurrency slots until it is closed. */
  webSocket(url: string | URL, options: OutboundWebSocketOptions): Promise<OutboundWebSocket>
  fetch(url: string | URL, options: OutboundRequestOptions): Promise<OutboundResponse>
  /** Resolves and judges a destination without connecting to it. Throws the same errors as fetch. */
  resolve(
    url: string | URL,
    options: Pick<OutboundRequestOptions, 'purpose' | 'approval'>,
  ): Promise<ResolvedDestination>
  /** Reads the certificate an approved https destination presents, so the owner can pin it.
   *  Opens a TLS connection under the same address rules and sends no request. */
  inspectCertificate(
    url: string | URL,
    options: Pick<OutboundRequestOptions, 'purpose' | 'approval' | 'timeoutMs' | 'signal'>,
  ): Promise<CertificateInfo>
  /** Reads the private authority directory again. Returns how many certificates were loaded. */
  reloadCa(): number
  stats(): { active: number; queued: number }
  readonly policy: OutboundPolicy
}

const PURPOSE_DEFAULTS: Record<OutboundPurpose, { timeoutMs: number; maxBytes: number; readBody: boolean }> = {
  probe: { timeoutMs: 5_000, maxBytes: 64 * 1024, readBody: false },
  icon: { timeoutMs: 8_000, maxBytes: 512 * 1024, readBody: true },
  integration: { timeoutMs: 10_000, maxBytes: 2 * 1024 * 1024, readBody: true },
  weather: { timeoutMs: 8_000, maxBytes: 256 * 1024, readBody: true },
}
const MAX_TIMEOUT_MS = 60_000
const MAX_BYTES = 16 * 1024 * 1024
const MAX_REDIRECTS = 5
const MAX_RETRIES = 2
const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'])
/** Set by the client or by the connection itself; a caller cannot override them. */
const FORBIDDEN_HEADERS = new Set([
  'host',
  'connection',
  'content-length',
  'transfer-encoding',
  'upgrade',
  'expect',
  'te',
  'trailer',
  'keep-alive',
  'proxy-authorization',
  'proxy-connection',
])
/** Dropped when a redirect leaves the origin the caller addressed. */
const CREDENTIAL_HEADERS = new Set(['authorization', 'cookie', 'cookie2', 'x-api-key', 'x-auth-token', 'x-csrf-token'])
const REDIRECT_CODES = new Set([301, 302, 303, 307, 308])

// ---------- Concurrency ----------

type Release = () => void

class Limiter {
  private active = 0
  private perHost = new Map<string, number>()
  private queue: { host: string; grant: (r: Release) => void }[] = []

  // Written out as fields (no parameter properties) so that Node can load this file as it is,
  // which scripts/smoke-integrations.mjs relies on.
  private maxTotal: number
  private maxPerHost: number
  private maxQueue: number

  constructor(maxTotal: number, maxPerHost: number, maxQueue: number) {
    this.maxTotal = maxTotal
    this.maxPerHost = maxPerHost
    this.maxQueue = maxQueue
  }

  get stats() {
    return { active: this.active, queued: this.queue.length }
  }

  private free(host: string) {
    return this.active < this.maxTotal && (this.perHost.get(host) ?? 0) < this.maxPerHost
  }

  private take(host: string): Release {
    this.active++
    this.perHost.set(host, (this.perHost.get(host) ?? 0) + 1)
    let released = false
    return () => {
      if (released) return
      released = true
      this.active--
      const n = (this.perHost.get(host) ?? 1) - 1
      if (n <= 0) this.perHost.delete(host)
      else this.perHost.set(host, n)
      this.drain()
    }
  }

  private drain() {
    for (let i = 0; i < this.queue.length; ) {
      const w = this.queue[i]
      if (this.free(w.host)) {
        this.queue.splice(i, 1)
        w.grant(this.take(w.host))
      } else i++
    }
  }

  acquire(host: string, signal: AbortSignal, destination: string): Promise<Release> {
    if (signal.aborted) return Promise.reject(signal.reason)
    if (this.free(host)) return Promise.resolve(this.take(host))
    if (this.queue.length >= this.maxQueue) {
      return Promise.reject(
        new OutboundError('busy', 'Too many outbound requests are already waiting. Try again shortly.', {
          destination,
        }),
      )
    }
    return new Promise<Release>((resolve, reject) => {
      const waiter = {
        host,
        grant: (r: Release) => {
          signal.removeEventListener('abort', onAbort)
          resolve(r)
        },
      }
      const onAbort = () => {
        const i = this.queue.indexOf(waiter)
        if (i !== -1) this.queue.splice(i, 1)
        reject(signal.reason)
      }
      signal.addEventListener('abort', onAbort, { once: true })
      this.queue.push(waiter)
    })
  }
}

// ---------- Helpers ----------

const systemResolver: Resolver = (hostname) => dns.promises.lookup(hostname, { all: true, verbatim: true })

const TLS_PROBLEMS: Record<string, string> = {
  CERT_HAS_EXPIRED: 'its certificate has expired',
  CERT_NOT_YET_VALID: 'its certificate is not valid yet',
  DEPTH_ZERO_SELF_SIGNED_CERT: 'its certificate is self-signed',
  SELF_SIGNED_CERT_IN_CHAIN: 'its certificate comes from an authority this server does not know',
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'its certificate comes from an authority this server does not know',
  UNABLE_TO_GET_ISSUER_CERT: 'its certificate comes from an authority this server does not know',
  UNABLE_TO_GET_ISSUER_CERT_LOCALLY: 'its certificate comes from an authority this server does not know',
  ERR_TLS_CERT_ALTNAME_INVALID: 'its certificate is for a different host name',
  HOSTNAME_MISMATCH: 'its certificate is for a different host name',
  CERT_REVOKED: 'its certificate was revoked',
  CERT_UNTRUSTED: 'its certificate is not trusted',
  INVALID_CA: 'its certificate authority is not valid',
}
const CONNECT_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EHOSTDOWN',
  'ENETDOWN',
  'EPIPE',
  'EADDRNOTAVAIL',
  'ECONNABORTED',
  'UND_ERR_SOCKET',
  'UND_ERR_CLOSED',
  'UND_ERR_DESTROYED',
])
const TIMEOUT_CODES = new Set([
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'ESOCKETTIMEDOUT',
])
const DNS_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ENODATA', 'ESERVFAIL', 'EAI_NODATA', 'EAI_NONAME', 'EREFUSED'])

function findOutboundError(err: unknown): OutboundError | null {
  const seen = new Set<unknown>()
  let e: any = err
  while (e && !seen.has(e)) {
    if (e instanceof OutboundError) return e
    seen.add(e)
    if (Array.isArray(e.errors)) {
      for (const inner of e.errors) {
        const found = findOutboundError(inner)
        if (found) return found
      }
    }
    e = e.cause
  }
  return null
}

function errorCodes(err: unknown): string[] {
  const codes: string[] = []
  const seen = new Set<unknown>()
  const walk = (e: any) => {
    if (!e || typeof e !== 'object' || seen.has(e)) return
    seen.add(e)
    if (typeof e.code === 'string') codes.push(e.code)
    if (Array.isArray(e.errors)) e.errors.forEach(walk)
    walk(e.cause)
  }
  walk(err)
  return codes
}

/** Turns whatever went wrong into an OutboundError whose text says nothing the far end, the
 *  address path or the query string could have put there. */
function toOutboundError(err: unknown, destination: string): OutboundError {
  const own = findOutboundError(err)
  if (own) return own
  const codes = errorCodes(err)
  const extra = (detail?: string) => ({ destination, detail })
  const tlsCode = codes.find((c) => c in TLS_PROBLEMS)
  if (tlsCode) {
    return new OutboundError(
      'tls',
      `The secure connection to ${destination} was refused: ${TLS_PROBLEMS[tlsCode]}.`,
      extra(tlsCode),
    )
  }
  const sslCode = codes.find((c) => c.startsWith('ERR_SSL') || c.startsWith('ERR_TLS') || c === 'EPROTO')
  if (sslCode) {
    return new OutboundError('tls', `A secure connection to ${destination} could not be set up.`, extra(sslCode))
  }
  const timeoutCode = codes.find((c) => TIMEOUT_CODES.has(c))
  if (timeoutCode) {
    return new OutboundError('timeout', `${destination} did not answer in time.`, extra(timeoutCode))
  }
  const dnsCode = codes.find((c) => DNS_CODES.has(c))
  if (dnsCode) return new OutboundError('dns', `The host name of ${destination} could not be found.`, extra(dnsCode))
  const connectCode = codes.find((c) => CONNECT_CODES.has(c))
  if (connectCode) {
    return new OutboundError('connect', `Could not connect to ${destination}.`, extra(connectCode))
  }
  if (codes.includes('UND_ERR_INVALID_ARG') || codes.includes('ERR_INVALID_CHAR')) {
    return new OutboundError('invalid_request', 'The request has a header or value that is not valid.', extra())
  }
  const protocolCode = codes.find((c) => c.startsWith('HPE_') || c.startsWith('UND_ERR_RES') || c.startsWith('Z_'))
  if (protocolCode || codes.includes('ERR_BROTLI_DECOMPRESSION_FAILED')) {
    return new OutboundError('protocol', `${destination} sent an answer that could not be read.`, extra(protocolCode))
  }
  return new OutboundError('failed', `The request to ${destination} failed.`, extra(codes[0]))
}

/** Canonical text, with an IPv4 address written inside IPv6 ("::ffff:a.b.c.d") reduced to plain IPv4,
 *  which is how the operating system may report the far end of a socket. */
function plainAddress(address: string): string {
  const c = classifyAddress(address)
  return c.embedded?.kind === 'ipv4_mapped' ? c.embedded.address : c.address
}

function clamp(value: number | undefined, fallback: number, min: number, max: number): number {
  const v = typeof value === 'number' && Number.isFinite(value) ? value : fallback
  return Math.min(max, Math.max(min, Math.floor(v)))
}

function readCaDirectory(dir: string | undefined): string[] {
  if (!dir) return []
  let names: string[]
  try {
    names = fs.readdirSync(dir)
  } catch {
    return []
  }
  const out: string[] = []
  for (const name of names.sort()) {
    if (!/\.(pem|crt|cer)$/i.test(name)) continue
    try {
      const text = fs.readFileSync(path.join(dir, name), 'utf8')
      const blocks = text.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? []
      for (const block of blocks) {
        try {
          // Parsing here means one damaged file cannot stop every secure connection later.
          new crypto.X509Certificate(block)
          out.push(block)
        } catch {
          /* skip a block that is not a certificate */
        }
      }
    } catch {
      /* skip a file that cannot be read */
    }
  }
  return out
}

function defaultAuthorities(): string[] {
  const get = (tls as any).getCACertificates as ((type: string) => string[]) | undefined
  try {
    if (typeof get === 'function') return get('default')
  } catch {
    /* fall through */
  }
  return [...tls.rootCertificates]
}

function buildHeaders(input: Record<string, string> | undefined, userAgent: string): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const [k, v] of Object.entries(input ?? {})) {
    const name = k.toLowerCase()
    if (FORBIDDEN_HEADERS.has(name)) continue
    if (typeof v !== 'string' || /[\r\n\0]/.test(v) || !/^[!#$%&'*+.^_`|~0-9a-z-]+$/.test(name)) {
      throw new OutboundError('invalid_request', 'The request has a header or value that is not valid.')
    }
    headers[name] = v
  }
  headers['user-agent'] ??= userAgent
  // Ask for an uncompressed answer. A compressed one is still accepted, with its expanded size capped.
  headers['accept-encoding'] ??= 'identity'
  return headers
}

function toHeaders(raw: Record<string, string | string[] | undefined>): Headers {
  const h = new Headers()
  for (const [k, v] of Object.entries(raw)) {
    if (v === undefined) continue
    try {
      if (Array.isArray(v)) for (const item of v) h.append(k, item)
      else h.append(k, v)
    } catch {
      /* a header the platform refuses to represent is left out */
    }
  }
  return h
}

function decoderFor(encoding: string, destination: string): zlib.Gunzip | zlib.Inflate | zlib.BrotliDecompress | null {
  const e = encoding.trim().toLowerCase()
  if (e === '' || e === 'identity') return null
  if (e === 'gzip' || e === 'x-gzip') return zlib.createGunzip()
  if (e === 'deflate') return zlib.createInflate()
  if (e === 'br') return zlib.createBrotliDecompress()
  throw new OutboundError('protocol', `${destination} sent an answer in a compression this server does not read.`, {
    destination,
  })
}

// ---------- The client ----------

interface Attempt {
  target: CheckedTarget
  method: string
  headers: Record<string, string>
  body: string | Uint8Array | undefined
  signal: AbortSignal
  headersTimeoutMs: number
  maxBytes: number
  readBody: boolean
}

interface RawResult {
  status: number
  headers: Headers
  body: Buffer
  remoteAddress: string
}

export function createOutboundClient(config: OutboundClientConfig = {}): OutboundClient {
  const policy = createPolicy({ allowedHosts: config.allowedHosts, allowLoopback: config.allowLoopback })
  const resolver = config.resolver ?? systemResolver
  const userAgent = config.userAgent ?? 'FOCUS-Home'
  const limiter = new Limiter(
    clamp(config.maxConcurrent, 16, 1, 256),
    clamp(config.maxPerHost, 4, 1, 64),
    clamp(config.maxQueue, 64, 0, 10_000),
  )

  let secureContext: tls.SecureContext | undefined
  const reloadCa = (): number => {
    const extra = readCaDirectory(config.caDir)
    // Giving "ca" replaces the built-in list, so the private authorities are added to it.
    secureContext = extra.length ? tls.createSecureContext({ ca: [...defaultAuthorities(), ...extra] }) : undefined
    return extra.length
  }
  reloadCa()

  const findApproval = async (input: string | URL, given: Approval | null | undefined): Promise<Approval | null> => {
    if (given) return given
    if (given === null || !config.approvals) return null
    const parsed = parseOutboundUrl(input)
    return (await config.approvals.lookup(parsed.scheme, parsed.host, parsed.port)) ?? null
  }

  const raceAbort = <T>(promise: Promise<T>, signal: AbortSignal): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      if (signal.aborted) return reject(signal.reason)
      const onAbort = () => reject(signal.reason)
      signal.addEventListener('abort', onAbort, { once: true })
      promise.then(
        (v) => {
          signal.removeEventListener('abort', onAbort)
          resolve(v)
        },
        (e) => {
          signal.removeEventListener('abort', onAbort)
          reject(e)
        },
      )
    })

  /** Resolves the host (unless it is already an address) and judges every answer. */
  const resolveAddresses = async (target: CheckedTarget, signal: AbortSignal): Promise<ClassifiedAddress[]> => {
    if (target.isAddress) return policy.checkAddresses(target, [target.host])
    let answers: { address: string }[]
    try {
      answers = await raceAbort(resolver(target.host), signal)
    } catch (err) {
      if (signal.aborted) throw err
      throw new OutboundError('dns', `The host name of ${target.destination} could not be found.`, {
        destination: target.destination,
        detail: errorCodes(err)[0],
      })
    }
    return policy.checkAddresses(
      target,
      (answers ?? []).map((a) => a.address),
    )
  }

  /** Socket options that pin the connection to the judged addresses. */
  const pinnedLookup = (addresses: ClassifiedAddress[]) => (_hostname: string, options: any, callback: any) => {
    const opts = typeof options === 'object' && options !== null ? options : { family: options }
    const wanted = opts.family === 4 || opts.family === 6 ? addresses.filter((a) => a.family === opts.family) : []
    const list = (wanted.length ? wanted : addresses).map((a) => ({ address: a.address, family: a.family }))
    if (opts.all) callback(null, list)
    else callback(null, list[0].address, list[0].family)
  }

  const checkSocket = (
    socket: net.Socket,
    target: CheckedTarget,
    addresses: ClassifiedAddress[],
    pin: string | undefined,
  ): OutboundError | null => {
    let remote: string
    try {
      remote = plainAddress(socket.remoteAddress ?? '')
    } catch {
      return new OutboundError('denied_address', 'The connection did not reach a judged address.', {
        destination: target.destination,
      })
    }
    const reached = addresses.some((a) => plainAddress(a.address) === remote)
    if (!reached) {
      return new OutboundError('denied_address', 'The connection reached an address that was not checked.', {
        destination: target.destination,
      })
    }
    if (target.scheme === 'https' && pin) {
      const cert = (socket as tls.TLSSocket).getPeerCertificate?.()
      const actual = cert?.raw ? crypto.createHash('sha256').update(cert.raw).digest() : null
      const expected = Buffer.from(pin, 'hex')
      if (!actual || actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
        return new OutboundError(
          'tls',
          `The certificate of ${target.destination} is not the one that was approved. If it was renewed, approve the new one.`,
          { destination: target.destination, detail: 'PIN_MISMATCH' },
        )
      }
    }
    return null
  }

  const tlsOptions = (pin: string | undefined) =>
    pin
      ? // A pinned certificate is the whole identity: the exact certificate the owner approved is
        // required in checkSocket before any request is written, so the authority chain and the
        // names inside the certificate are not consulted. Nothing else ever turns this off.
        { rejectUnauthorized: false }
      : { rejectUnauthorized: true, ...(secureContext ? { secureContext } : {}) }

  const pinFor = (target: CheckedTarget) =>
    target.scheme === 'https' && target.approval?.tlsPinSha256 ? normalizePin(target.approval.tlsPinSha256) : undefined

  /** A one-connection agent whose socket can only go to the judged addresses, and is checked
   *  (address reached, pinned certificate) before anything is written to it. Shared by plain
   *  requests and WebSockets, so both are held to exactly the same rules. */
  const dial = (
    target: CheckedTarget,
    addresses: ClassifiedAddress[],
    pin: string | undefined,
    connectTimeoutMs: number,
    agentOptions: Record<string, unknown> = {},
    onSocket?: (socket: net.Socket) => void,
  ) => {
    let remoteAddress = ''
    let connectError: unknown = null
    const base = buildConnector({
      allowH2: false,
      maxCachedSessions: 0,
      timeout: connectTimeoutMs,
      lookup: pinnedLookup(addresses),
      ...tlsOptions(pin),
    } as any)
    const agent = new Agent({
      connections: 1,
      pipelining: 0,
      keepAliveTimeout: 1,
      ...agentOptions,
      connect: (options: any, callback: any) =>
        base(options, (err: Error | null, socket: any) => {
          if (err || !socket) {
            connectError = err ?? new Error('no socket')
            return callback(connectError, null)
          }
          const problem = checkSocket(socket, target, addresses, pin)
          if (problem) {
            connectError = problem
            socket.destroy()
            return callback(problem, null)
          }
          remoteAddress = canonicalAddress(socket.remoteAddress)
          onSocket?.(socket)
          callback(null, socket)
        }),
    } as any)
    return { agent, remote: () => remoteAddress, connectError: () => connectError }
  }

  const exchange = async (a: Attempt): Promise<RawResult> => {
    const { target } = a
    const addresses = await resolveAddresses(target, a.signal)
    const pin = pinFor(target)
    const { agent, remote } = dial(target, addresses, pin, a.headersTimeoutMs)
    try {
      const res = await undiciRequest(target.url, {
        dispatcher: agent,
        method: a.method as any,
        headers: a.headers,
        body: a.body === undefined ? undefined : typeof a.body === 'string' ? a.body : Buffer.from(a.body),
        signal: a.signal,
        headersTimeout: a.headersTimeoutMs,
        bodyTimeout: a.headersTimeoutMs,
      })
      const headers = toHeaders(res.headers as Record<string, string | string[] | undefined>)
      const wantBody = a.readBody && a.method !== 'HEAD' && !REDIRECT_CODES.has(res.statusCode)
      if (!wantBody) {
        res.body.on('error', () => {})
        res.body.destroy()
        return { status: res.statusCode, headers, body: Buffer.alloc(0), remoteAddress: remote() }
      }
      const body = await readBody(res.body, headers, a, target.destination)
      return { status: res.statusCode, headers, body, remoteAddress: remote() }
    } finally {
      agent.destroy().catch(() => {})
    }
  }

  const readBody = async (source: Readable, headers: Headers, a: Attempt, destination: string): Promise<Buffer> => {
    const tooLarge = () =>
      new OutboundError('too_large', `${destination} sent more than this server accepts for this kind of request.`, {
        destination,
      })
    const fail = (err: Error) => {
      source.on('error', () => {})
      source.destroy()
      return err
    }
    const declared = Number(headers.get('content-length'))
    if (Number.isFinite(declared) && declared > a.maxBytes) throw fail(tooLarge())
    const encodings = (headers.get('content-encoding') ?? '')
      .split(',')
      .map((e) => e.trim())
      .filter((e) => e && e.toLowerCase() !== 'identity')
    if (encodings.length > 1) {
      throw fail(
        new OutboundError('protocol', `${destination} sent an answer compressed more than once.`, { destination }),
      )
    }
    let decoder: ReturnType<typeof decoderFor>
    try {
      decoder = encodings.length ? decoderFor(encodings[0], destination) : null
    } catch (err) {
      throw fail(err as Error)
    }
    const stream: Readable = decoder ? (pipeline(source, decoder, () => {}) as unknown as Readable) : source
    let compressed = 0
    if (decoder) {
      // Counts what arrives on the wire as well, so a stream that expands to nothing is still bounded.
      source.on('data', (chunk: Buffer) => {
        compressed += chunk.length
        if (compressed > a.maxBytes) stream.destroy(tooLarge())
      })
    }
    const onAbort = () => stream.destroy(a.signal.reason instanceof Error ? a.signal.reason : new Error('aborted'))
    a.signal.addEventListener('abort', onAbort, { once: true })
    const chunks: Buffer[] = []
    let total = 0
    try {
      for await (const chunk of stream) {
        total += chunk.length
        if (total > a.maxBytes) throw tooLarge()
        chunks.push(chunk as Buffer)
      }
    } catch (err) {
      source.on('error', () => {})
      source.destroy()
      stream.destroy()
      throw err
    } finally {
      a.signal.removeEventListener('abort', onAbort)
    }
    return Buffer.concat(chunks, total)
  }

  const fetchOnce = async (
    input: string | URL,
    o: OutboundRequestOptions,
    signal: AbortSignal,
    limits: { headersTimeoutMs: number; maxBytes: number; readBody: boolean },
    onDestination: (d: string) => void,
  ): Promise<Omit<OutboundResponse, 'elapsedMs'>> => {
    const method = (o.method ?? 'GET').toUpperCase()
    if (!METHODS.has(method)) throw new OutboundError('invalid_request', 'That request method is not supported.')
    const mode: RedirectMode = o.redirect ?? 'manual'
    const maxRedirects = clamp(o.maxRedirects, 3, 0, MAX_REDIRECTS)
    let headers = buildHeaders(o.headers, userAgent)
    let target = policy.checkUrl(input, o.purpose, await findApproval(input, o.approval))
    onDestination(target.destination)
    const first = target
    const release = await limiter.acquire(`${target.host}:${target.port}`, signal, target.destination)
    try {
      for (let redirects = 0; ; redirects++) {
        const result = await exchange({ target, method, headers, body: o.body, signal, ...limits })
        const location = result.headers.get('location')
        if (mode === 'manual' || !REDIRECT_CODES.has(result.status) || !location) {
          const clean = new URL(target.url.href)
          clean.username = ''
          clean.password = ''
          return {
            status: result.status,
            ok: result.status >= 200 && result.status < 300,
            url: clean.href,
            headers: result.headers,
            body: result.body,
            redirects,
            remoteAddress: result.remoteAddress,
            text: () => result.body.toString('utf8'),
            json: <T>() => JSON.parse(result.body.toString('utf8')) as T,
          }
        }
        const blocked = (why: string) => new OutboundError('redirect', why, { destination: first.destination })
        if (redirects >= maxRedirects) throw blocked(`${first.destination} redirected too many times.`)
        if (method !== 'GET' && method !== 'HEAD') {
          throw blocked(`${first.destination} answered with a redirect, which is only followed for read requests.`)
        }
        let nextUrl: URL
        try {
          nextUrl = new URL(location, target.url)
        } catch {
          throw blocked(`${first.destination} redirected to something that is not an address.`)
        }
        nextUrl.hash = ''
        let parsedNext: ReturnType<typeof parseOutboundUrl>
        try {
          parsedNext = parseOutboundUrl(nextUrl)
        } catch (err) {
          const e = err as OutboundError
          throw new OutboundError(
            e.code,
            `${first.destination} redirected to an address that is refused. ${e.message}`,
            {
              destination: first.destination,
            },
          )
        }
        const sameOrigin = parsedNext.destination === target.destination
        if (!sameOrigin && mode === 'same-origin') {
          throw blocked(`${first.destination} redirected to a different site, which is not followed.`)
        }
        if (!sameOrigin && parsedNext.scheme === 'http' && target.scheme === 'https') {
          throw blocked(`${first.destination} redirected from a secure address to one that is not secure.`)
        }
        try {
          // A new origin never inherits the caller's approval: it needs its own from the store.
          const approval = sameOrigin ? target.approval : await findApproval(nextUrl, undefined)
          target = policy.checkUrl(nextUrl, o.purpose, approval)
        } catch (err) {
          const e = err as OutboundError
          if (!(e instanceof OutboundError)) throw err
          throw new OutboundError(
            e.code,
            `${first.destination} redirected to a destination that is refused. ${e.message}`,
            {
              destination: first.destination,
            },
          )
        }
        if (target.destination !== first.destination) {
          headers = Object.fromEntries(Object.entries(headers).filter(([k]) => !CREDENTIAL_HEADERS.has(k)))
        }
      }
    } finally {
      release()
    }
  }

  const withDeadline = async <T>(
    timeoutMs: number,
    outer: AbortSignal | undefined,
    destination: () => string,
    run: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> => {
    const controller = new AbortController()
    let why: 'timeout' | 'aborted' | null = null
    const timer = setTimeout(() => {
      why ??= 'timeout'
      controller.abort(new Error('deadline'))
    }, timeoutMs)
    const onOuter = () => {
      why ??= 'aborted'
      controller.abort(new Error('aborted'))
    }
    if (outer?.aborted) onOuter()
    else outer?.addEventListener('abort', onOuter, { once: true })
    try {
      return await run(controller.signal)
    } catch (err) {
      const d = destination()
      const own = findOutboundError(err)
      // A policy refusal or size limit found just before the deadline is still the better answer.
      if (own && own.code !== 'failed') throw own
      if (why === 'timeout') {
        throw new OutboundError('timeout', `${d} did not answer within ${Math.round(timeoutMs / 100) / 10} seconds.`, {
          destination: d,
        })
      }
      if (why === 'aborted') throw new OutboundError('aborted', 'The request was cancelled.', { destination: d })
      throw toOutboundError(err, d)
    } finally {
      clearTimeout(timer)
      outer?.removeEventListener('abort', onOuter)
    }
  }

  const safeDestination = (input: string | URL): string => {
    try {
      return parseOutboundUrl(input).destination
    } catch {
      return 'the destination'
    }
  }

  const client: OutboundClient = {
    policy,
    reloadCa,
    stats: () => limiter.stats,

    async fetch(input, o) {
      const defaults = PURPOSE_DEFAULTS[o?.purpose]
      if (!defaults) throw new OutboundError('invalid_request', 'An outbound request needs a known purpose.')
      const started = performance.now()
      const timeoutMs = clamp(o.timeoutMs, defaults.timeoutMs, 1, MAX_TIMEOUT_MS)
      const limits = {
        headersTimeoutMs: clamp(o.headersTimeoutMs, timeoutMs, 1, timeoutMs),
        maxBytes: clamp(o.maxBytes, defaults.maxBytes, 0, MAX_BYTES),
        readBody: o.readBody ?? defaults.readBody,
      }
      const retries = clamp(o.retries, 0, 0, MAX_RETRIES)
      const method = (o.method ?? 'GET').toUpperCase()
      let destination = safeDestination(input)
      return withDeadline(
        timeoutMs,
        o.signal,
        () => destination,
        async (signal) => {
          for (let attempt = 0; ; attempt++) {
            try {
              const res = await fetchOnce(input, o, signal, limits, (d) => {
                destination = d
              })
              return { ...res, elapsedMs: Math.round(performance.now() - started) }
            } catch (err) {
              if (signal.aborted) throw err
              const mapped = toOutboundError(err, destination)
              const again =
                attempt < retries &&
                (method === 'GET' || method === 'HEAD') &&
                (mapped.code === 'connect' || mapped.code === 'dns')
              if (!again) throw mapped
              await raceAbort(new Promise((r) => setTimeout(r, 150 * 2 ** attempt)), signal)
            }
          }
        },
      )
    },

    async webSocket(input, o) {
      if (o?.purpose !== 'integration') {
        throw new OutboundError('invalid_request', 'WebSocket connections are only made for integrations.')
      }
      const raw = typeof input === 'string' ? input : input.href
      const scheme = /^wss:\/\//i.test(raw) ? 'wss' : /^ws:\/\//i.test(raw) ? 'ws' : null
      if (!scheme) throw new OutboundError('denied_scheme', 'A WebSocket address has to start with wss://')
      // Judged as the matching web address: wss as https, ws as http. Approvals use those schemes.
      const asHttp = `http${raw.slice(2)}`
      const target = policy.checkUrl(asHttp, 'integration', await findApproval(asHttp, o.approval))
      const plainAllowed = target.approval?.allowLoopback === true && policy.allowLoopback
      if (scheme === 'ws' && !plainAllowed) {
        throw new OutboundError('denied_scheme', 'Only secure WebSocket addresses (wss://) are contacted.', {
          destination: target.destination,
        })
      }
      const destination = target.destination
      const maxMessageBytes = clamp(o.maxMessageBytes, 1024 * 1024, 1, MAX_BYTES)
      const timeoutMs = clamp(o.timeoutMs, 10_000, 1, MAX_TIMEOUT_MS)
      const headers = buildHeaders(o.headers, userAgent)
      delete headers['accept-encoding']
      for (const name of Object.keys(headers)) if (name.startsWith('sec-websocket-')) delete headers[name]
      const protocols = o.protocols ?? []
      if (protocols.some((p) => typeof p !== 'string' || !/^[!#$%&'*+.^_`|~0-9a-zA-Z-]+$/.test(p))) {
        throw new OutboundError('invalid_request', 'The request has a header or value that is not valid.')
      }

      let release: Release | null = null
      let agent: Agent | null = null
      let socket: WebSocket | null = null
      let ended = false
      let endReason: OutboundError | null = null
      const messageListeners = new Set<(text: string) => void>()
      const closeListeners = new Set<(reason: OutboundError | null) => void>()
      const finish = (reason: OutboundError | null) => {
        if (ended) return
        ended = true
        endReason = reason
        o.signal?.removeEventListener('abort', onCallerAbort)
        try {
          if (socket && socket.readyState <= 1) socket.close()
        } catch {
          /* already closing */
        }
        agent?.destroy().catch(() => {})
        release?.()
        for (const l of [...closeListeners]) l(reason)
        closeListeners.clear()
        messageListeners.clear()
      }
      const onCallerAbort = () => finish(new OutboundError('aborted', 'The connection was cancelled.', { destination }))

      let remote = () => ''
      let lastConnectError: () => unknown = () => null
      let sentTooBig = false
      try {
        await withDeadline(
          timeoutMs,
          o.signal,
          () => destination,
          async (signal) => {
            const addresses = await resolveAddresses(target, signal)
            if (scheme === 'ws' && addresses.some((a) => a.class !== 'loopback')) {
              throw new OutboundError('denied_scheme', 'Only secure WebSocket addresses (wss://) are contacted.', {
                destination,
              })
            }
            release = await limiter.acquire(`${target.host}:${target.port}`, signal, destination)
            const dialled = dial(
              target,
              addresses,
              pinFor(target),
              timeoutMs,
              // Enforced by the protocol reader itself, including after decompression.
              { webSocket: { maxPayloadSize: maxMessageBytes } },
              (raw) => {
                // The protocol reader answers an oversized message by sending close code 1009 and
                // dropping the connection, but reports only "closed" to us. Watching for that one
                // outgoing close frame is how the reason is recovered.
                const write = raw.write.bind(raw) as (...args: any[]) => boolean
                raw.write = ((chunk: any, ...rest: any[]) => {
                  if (Buffer.isBuffer(chunk) && chunk.length >= 8 && chunk[0] === 0x88 && (chunk[1] & 0x80) !== 0) {
                    const code = ((chunk[6] ^ chunk[2]) << 8) | (chunk[7] ^ chunk[3])
                    if (code === 1009) sentTooBig = true
                  }
                  return write(chunk, ...rest)
                }) as any
              },
            )
            lastConnectError = dialled.connectError
            agent = dialled.agent
            remote = dialled.remote
            const ws = new WebSocket(raw, { dispatcher: dialled.agent, headers, protocols } as any)
            socket = ws
            ws.binaryType = 'arraybuffer'
            await new Promise<void>((resolve, reject) => {
              const onAbort = () => reject(signal.reason)
              signal.addEventListener('abort', onAbort, { once: true })
              ws.addEventListener('open', () => {
                signal.removeEventListener('abort', onAbort)
                resolve()
              })
              // The socket's own error event does not say why a connection failed; the dialler does.
              ws.addEventListener('error', (event: any) => {
                signal.removeEventListener('abort', onAbort)
                reject(dialled.connectError() ?? event?.error ?? new Error('websocket failed'))
              })
              ws.addEventListener('close', () => {
                signal.removeEventListener('abort', onAbort)
                reject(
                  dialled.connectError() ??
                    new OutboundError('protocol', `${destination} did not accept a WebSocket connection.`, {
                      destination,
                    }),
                )
              })
            })
          },
        )
      } catch (err) {
        let e = err as OutboundError
        // A deadline or cancellation wins; otherwise prefer the reason the dialler recorded.
        if (e.code === 'failed' && lastConnectError()) e = toOutboundError(lastConnectError(), destination)
        finish(e)
        if (e.code === 'failed') {
          throw new OutboundError('protocol', `${destination} did not accept a WebSocket connection.`, {
            destination,
            detail: e.detail,
          })
        }
        throw e
      }

      const ws = socket as unknown as WebSocket
      let failure: OutboundError | null = null
      ws.addEventListener('message', (event: any) => {
        if (ended) return
        if (typeof event.data !== 'string') {
          return finish(
            new OutboundError('protocol', `${destination} sent a kind of message this server does not read.`, {
              destination,
            }),
          )
        }
        for (const l of [...messageListeners]) l(event.data)
      })
      const tooBig = () =>
        new OutboundError('too_large', `${destination} sent a message larger than this server accepts.`, {
          destination,
        })
      ws.addEventListener('error', (event: any) => {
        failure ??= sentTooBig
          ? tooBig()
          : new OutboundError('connect', `The connection to ${destination} was lost.`, {
              destination,
              detail: errorCodes(event?.error)[0],
            })
      })
      ws.addEventListener('close', (event: any) => {
        if (sentTooBig || event?.code === 1009) failure = tooBig()
        else if (!failure && event?.wasClean === false) {
          failure = new OutboundError('connect', `The connection to ${destination} was lost.`, { destination })
        }
        finish(failure)
      })
      if (o.signal?.aborted) onCallerAbort()
      else o.signal?.addEventListener('abort', onCallerAbort, { once: true })

      return {
        destination,
        get remoteAddress() {
          return remote()
        },
        get closed() {
          return ended
        },
        send(text) {
          if (typeof text !== 'string') {
            throw new OutboundError('invalid_request', 'Only text messages are sent.', { destination })
          }
          if (ended || ws.readyState !== 1) {
            throw (
              endReason ?? new OutboundError('connect', `The connection to ${destination} is closed.`, { destination })
            )
          }
          if (Buffer.byteLength(text) > maxMessageBytes) {
            throw new OutboundError('too_large', 'The message is larger than this connection allows.', {
              destination,
            })
          }
          ws.send(text)
        },
        onMessage(listener) {
          messageListeners.add(listener)
          return () => messageListeners.delete(listener)
        },
        onClose(listener) {
          if (ended) {
            listener(endReason)
            return () => {}
          }
          closeListeners.add(listener)
          return () => closeListeners.delete(listener)
        },
        async close() {
          finish(null)
        },
      }
    },

    async resolve(input, o) {
      const target = policy.checkUrl(input, o.purpose, await findApproval(input, o.approval))
      return withDeadline(
        5_000,
        undefined,
        () => target.destination,
        async (signal) => ({
          destination: target.destination,
          approval: target.approval,
          addresses: await resolveAddresses(target, signal),
        }),
      )
    },

    async inspectCertificate(input, o) {
      const target = policy.checkUrl(input, o.purpose, await findApproval(input, o.approval))
      if (target.scheme !== 'https') {
        throw new OutboundError('invalid_request', 'Only https destinations have a certificate to read.', {
          destination: target.destination,
        })
      }
      return withDeadline(
        clamp(o.timeoutMs, 5_000, 1, MAX_TIMEOUT_MS),
        o.signal,
        () => target.destination,
        async (signal) => {
          const addresses = await resolveAddresses(target, signal)
          const release = await limiter.acquire(`${target.host}:${target.port}`, signal, target.destination)
          try {
            return await new Promise<CertificateInfo>((resolve, reject) => {
              // Reading a certificate the server cannot verify yet is the point of this call. The
              // connection carries no request and is closed as soon as the handshake is done.
              const socket = tls.connect({
                host: target.host,
                port: target.port,
                servername: target.isAddress ? undefined : target.host,
                lookup: pinnedLookup(addresses) as any,
                rejectUnauthorized: false,
                ALPNProtocols: ['http/1.1'],
                ...(secureContext ? { secureContext } : {}),
              })
              const done = (err: unknown, info?: CertificateInfo) => {
                signal.removeEventListener('abort', onAbort)
                socket.destroy()
                if (info) resolve(info)
                else reject(err)
              }
              const onAbort = () => done(signal.reason)
              signal.addEventListener('abort', onAbort, { once: true })
              socket.once('error', (err) => done(err))
              socket.once('secureConnect', () => {
                const problem = checkSocket(socket, target, addresses, undefined)
                if (problem) return done(problem)
                const cert = socket.getPeerCertificate()
                if (!cert?.raw) return done(new OutboundError('tls', `${target.destination} showed no certificate.`))
                const x509 = new crypto.X509Certificate(cert.raw)
                const nameOk = target.isAddress ? x509.checkIP(target.host) : x509.checkHost(target.host)
                const trusted = socket.authorized && nameOk !== undefined
                const problemCode = socket.authorized
                  ? 'ERR_TLS_CERT_ALTNAME_INVALID'
                  : String((socket.authorizationError as any)?.code ?? socket.authorizationError ?? '')
                done(null, {
                  sha256: crypto.createHash('sha256').update(cert.raw).digest('hex'),
                  subject: String(cert.subject?.CN ?? ''),
                  issuer: String(cert.issuer?.CN ?? ''),
                  validFrom: new Date(cert.valid_from).toISOString(),
                  validTo: new Date(cert.valid_to).toISOString(),
                  names: (cert.subjectaltname ?? '')
                    .split(',')
                    .map((s) => s.trim().replace(/^(DNS|IP Address):/, ''))
                    .filter(Boolean),
                  trusted,
                  ...(trusted
                    ? {}
                    : { trustProblem: TLS_PROBLEMS[problemCode] ?? 'its certificate could not be verified' }),
                })
              })
            })
          } finally {
            release()
          }
        },
      )
    },
  }
  return client
}

// ---------- Module-level convenience ----------

let defaultClient: OutboundClient | null = null

/** Sets the client that outboundFetch uses. Call once at start-up with the server's configuration. */
export function setDefaultOutboundClient(client: OutboundClient | null): void {
  defaultClient = client
}

export function getDefaultOutboundClient(): OutboundClient {
  defaultClient ??= createOutboundClient()
  return defaultClient
}

/** One WebSocket through the default client (or the one given). */
export function outboundWebSocket(
  url: string | URL,
  options: OutboundWebSocketOptions,
  client: OutboundClient = getDefaultOutboundClient(),
): Promise<OutboundWebSocket> {
  return client.webSocket(url, options)
}

/** One outbound request through the default client (or the one given). */
export function outboundFetch(
  url: string | URL,
  options: OutboundRequestOptions,
  client: OutboundClient = getDefaultOutboundClient(),
): Promise<OutboundResponse> {
  return client.fetch(url, options)
}
