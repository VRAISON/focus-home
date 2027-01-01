// Plain, typed failures for monitoring providers, and one place that turns whatever the network
// layer throws into them. Providers never import the network layer: they only see what
// PollContext.getJson / getText throw, so errors are recognised by shape, not by class.
import type { z } from 'zod'

export type FailureKind =
  /** The system answered 401 or 403: the key was not accepted. */
  | 'auth'
  /** No connection could be made. */
  | 'offline'
  /** A connection was made but no answer came in time. */
  | 'timeout'
  /** The certificate was not trusted. */
  | 'tls'
  /** The answer was not JSON, or not the document the vendor documents. */
  | 'shape'
  /** The product version does not offer the API this provider reads. */
  | 'version'
  /** The settings cannot work as entered. Nothing was contacted. */
  | 'setup'
  /** The server's own outbound rules refused the address. */
  | 'refused'
  /** Any other error answer. */
  | 'error'

export class IntegrationFailure extends Error {
  readonly kind: FailureKind
  /** HTTP status, when the system answered with one. */
  readonly status?: number

  constructor(kind: FailureKind, message: string, status?: number) {
    super(message)
    this.name = 'IntegrationFailure'
    this.kind = kind
    this.status = status
  }
}

const TIMEOUT_CODES = new Set([
  'timeout',
  'ETIMEDOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_CONNECT_TIMEOUT',
])
const OFFLINE_CODES = new Set([
  'dns',
  'connect',
  'aborted',
  'failed',
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'EHOSTDOWN',
  'ENETUNREACH',
  'EPIPE',
  'UND_ERR_SOCKET',
])
const TLS_CODES = new Set([
  'tls',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_HAS_EXPIRED',
  'ERR_TLS_CERT_ALTNAME_INVALID',
])
const SHAPE_CODES = new Set(['protocol', 'too_large'])
const REFUSED_CODES = new Set([
  'invalid_url',
  'denied_scheme',
  'credentials_in_url',
  'denied_port',
  'denied_address',
  'denied_host',
  'not_approved',
  'invalid_request',
  'redirect',
  'busy',
])

/** The HTTP status carried by an error: a numeric `status` / `statusCode`, or "HTTP 401" in its text. */
export function httpStatus(err: any): number | undefined {
  for (const v of [err?.status, err?.statusCode]) if (Number.isInteger(v) && v >= 100 && v <= 599) return v
  const m = /\bHTTP (\d{3})\b/.exec(String(err?.message ?? ''))
  return m ? Number(m[1]) : undefined
}

/** Turns anything thrown while reading from `product` into an IntegrationFailure with a plain message.
 *  The message never contains the address, the key or text sent by the far end. */
export function classify(err: any, product: string): IntegrationFailure {
  if (err instanceof IntegrationFailure) return err
  const status = httpStatus(err)
  if (status === 401 || status === 403) {
    return new IntegrationFailure(
      'auth',
      `${product} did not accept the key. Check that it is current and may read.`,
      status,
    )
  }
  if (status !== undefined && status >= 300 && status < 400) {
    return new IntegrationFailure(
      'error',
      `${product} answered with a redirect (HTTP ${status}). Check the address, including https://.`,
      status,
    )
  }
  if (status !== undefined) {
    return new IntegrationFailure('error', `${product} answered with an error (HTTP ${status}).`, status)
  }
  const codes = [err?.code, err?.cause?.code, err?.cause?.cause?.code].filter((c) => typeof c === 'string')
  const names = [err?.name, err?.cause?.name]
  if (names.includes('TimeoutError') || codes.some((c) => TIMEOUT_CODES.has(c))) {
    return new IntegrationFailure('timeout', `${product} did not answer in time.`)
  }
  if (codes.some((c) => TLS_CODES.has(c))) {
    return new IntegrationFailure('tls', `The certificate ${product} presented was not trusted.`)
  }
  if (err instanceof SyntaxError || codes.some((c) => SHAPE_CODES.has(c))) {
    return new IntegrationFailure('shape', `${product} sent an answer that could not be read as JSON.`)
  }
  if (codes.some((c) => REFUSED_CODES.has(c))) {
    return new IntegrationFailure('refused', String(err?.message || 'This address is not contacted.'))
  }
  if (
    names.includes('AbortError') ||
    codes.some((c) => OFFLINE_CODES.has(c)) ||
    /fetch failed/i.test(String(err?.message))
  ) {
    return new IntegrationFailure('offline', `${product} could not be reached.`)
  }
  return new IntegrationFailure('error', String(err?.message || `Reading from ${product} failed.`))
}

/** Runs one read, turns a thrown error into an IntegrationFailure, and checks the answer against `schema`. */
export async function read<S extends z.ZodType>(
  product: string,
  what: string,
  schema: S,
  get: () => Promise<unknown>,
): Promise<z.infer<S>> {
  let raw: unknown
  try {
    raw = await get()
  } catch (err) {
    throw classify(err, product)
  }
  const parsed = schema.safeParse(raw)
  if (!parsed.success) {
    throw new IntegrationFailure('shape', `${product} sent an answer in a form that is not understood (${what}).`)
  }
  return parsed.data
}

/** Refuses an address that would send a key in the clear. Plain http is accepted only for this machine
 *  itself, which is how the fixture tests and the smoke test's practice server are reached. */
export function requireHttps(address: string, product: string, why: string): void {
  let u: URL
  try {
    u = new URL(address)
  } catch {
    throw new IntegrationFailure(
      'setup',
      `The ${product} address is not a complete address. It should start with https://`,
    )
  }
  if (u.protocol === 'https:') return
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)
  if (u.protocol === 'http:' && local) return
  throw new IntegrationFailure('setup', `Use an https:// address for ${product}. ${why}`)
}

/** Major and minor number from a version text such as "TrueNAS-SCALE-24.10.2" or "11.1.69". */
export function parseVersion(text: string | null | undefined): { major: number; minor: number } | null {
  const m = /(\d+)\.(\d+)/.exec(String(text ?? ''))
  return m ? { major: Number(m[1]), minor: Number(m[2]) } : null
}
