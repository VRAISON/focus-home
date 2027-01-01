// Errors raised by the outbound layer. Messages are written for the owner to read and never
// contain credentials, paths or query strings: only the scheme, host and port of the destination.

export type OutboundErrorCode =
  | 'invalid_url'
  | 'denied_scheme'
  | 'credentials_in_url'
  | 'denied_port'
  | 'denied_address'
  | 'denied_host'
  | 'not_approved'
  | 'invalid_request'
  | 'dns'
  | 'connect'
  | 'tls'
  | 'timeout'
  | 'too_large'
  | 'redirect'
  | 'busy'
  | 'aborted'
  | 'protocol'
  | 'failed'

export class OutboundError extends Error {
  readonly code: OutboundErrorCode
  /** Scheme, host and port of the destination, when one was parsed. Never a path or query. */
  readonly destination?: string
  /** A short machine detail such as a TLS or socket error code. Never free text from the far end. */
  readonly detail?: string

  constructor(code: OutboundErrorCode, message: string, extra: { destination?: string; detail?: string } = {}) {
    super(message)
    this.name = 'OutboundError'
    this.code = code
    this.destination = extra.destination
    this.detail = extra.detail
  }

  toJSON() {
    return { code: this.code, message: this.message, destination: this.destination, detail: this.detail }
  }
}

/** The part of an address that is safe to show or log: scheme, host and port. Credentials, path,
 *  query and fragment are dropped. Text that is not an address gives a fixed placeholder. */
export function redactUrl(input: string | URL): string {
  try {
    const u = typeof input === 'string' ? new URL(input) : input
    return `${u.protocol}//${u.host}`
  } catch {
    return '(address not shown)'
  }
}
