// Approved destinations: the owner's decision that the server may contact one scheme, host and
// port. This is the third of three separate records:
//
//   launch link             `app.url` in the layout. Opened by the browser; the server never contacts it.
//   probe target            a row here. A health check runs only when its destination has one.
//   integration credential  the encrypted secrets of an integration (its destination needs a row here too).
//
// Nothing in this file opens a connection.
import net from 'node:net'
import type { DatabaseSync } from 'node:sqlite'
import {
  type AddressClass,
  type Approval,
  type ApprovalStore,
  classifyAddress,
  createApproval,
  normalizeHost,
  normalizePin,
  OutboundError,
  type OutboundScheme,
  parseOutboundUrl,
} from '../outbound/index.ts'

export interface Destination {
  scheme: OutboundScheme
  host: string
  port: number
  /** scheme://host:port with the port always written out. */
  destination: string
  /** `name` for a host name (what it resolves to is judged when it is contacted), otherwise the
   *  kind of address that was written. */
  addressKind: 'name' | AddressClass
}

export interface ApprovedTarget extends Destination {
  allowPrivate: boolean
  tlsPinSha256: string | null
  /** The checks that use this destination used to accept any certificate. Nothing is sent to it
   *  until the owner has looked at its certificate and pinned it, or chosen normal verification. */
  needsPin: boolean
  approvedAt: string
  approvedBy: string
}

export type DestinationResult = ({ ok: true } & Destination) | { ok: false; code: string; reason: string }

const written = (scheme: string, host: string, port: number) =>
  `${scheme}://${net.isIPv6(host) ? `[${host}]` : host}:${port}`

/** Reads the destination out of an address with the one parser every outbound request uses.
 *  `wss://` and `ws://` are read as https and http: approvals use those schemes. */
export function destinationOf(url: string): DestinationResult {
  try {
    const raw = /^wss?:\/\//i.test(url) ? `http${url.slice(2)}` : url
    const t = parseOutboundUrl(raw)
    return {
      ok: true,
      scheme: t.scheme,
      host: t.host,
      port: t.port,
      destination: t.destination,
      addressKind: t.isAddress ? classifyAddress(t.host).class : 'name',
    }
  } catch (err) {
    if (err instanceof OutboundError) return { ok: false, code: err.code, reason: err.message }
    return { ok: false, code: 'invalid_url', reason: 'That is not a valid address.' }
  }
}

/** Reads "https://host:port" (as shown in a list of destinations) or separate parts. */
export function destinationFrom(input: unknown): DestinationResult {
  if (typeof input === 'string') return destinationOf(input)
  const o = (input ?? {}) as { url?: unknown; scheme?: unknown; host?: unknown; port?: unknown }
  if (typeof o.url === 'string') return destinationOf(o.url)
  if ((o.scheme !== 'http' && o.scheme !== 'https') || typeof o.host !== 'string')
    return { ok: false, code: 'invalid_request', reason: 'Give the destination as scheme, host and port.' }
  const port = o.port === undefined || o.port === null ? (o.scheme === 'https' ? 443 : 80) : Number(o.port)
  if (!Number.isInteger(port)) return { ok: false, code: 'denied_port', reason: 'The port must be a number.' }
  const host = o.host.trim()
  return destinationOf(`${o.scheme}://${net.isIPv6(host) ? `[${host}]` : host}:${port}/`)
}

export class TargetStore implements ApprovalStore {
  constructor(
    private db: DatabaseSync,
    /** Explicit local development mode (FOCUS_ALLOW_LOOPBACK=1): an approved destination may be this machine. */
    private allowLoopback = false,
  ) {}

  private view(r: any): ApprovedTarget {
    const host = String(r.host)
    return {
      scheme: r.scheme,
      host,
      port: Number(r.port),
      destination: written(r.scheme, host, Number(r.port)),
      addressKind: net.isIP(host) ? classifyAddress(host).class : 'name',
      allowPrivate: !!r.allow_private,
      tlsPinSha256: r.tls_pin_sha256 ?? null,
      needsPin: !!r.needs_pin && !r.tls_pin_sha256,
      approvedAt: r.approved_at,
      approvedBy: r.approved_by,
    }
  }

  get(scheme: string, host: string, port: number): ApprovedTarget | undefined {
    const row = this.db
      .prepare('SELECT * FROM approved_targets WHERE scheme = ? AND host = ? AND port = ?')
      .get(scheme, normalizeHost(host), port)
    return row ? this.view(row) : undefined
  }

  list(): ApprovedTarget[] {
    return (this.db.prepare('SELECT * FROM approved_targets ORDER BY host, port, scheme').all() as any[]).map((r) =>
      this.view(r),
    )
  }

  count(): number {
    return Number((this.db.prepare('SELECT count(*) AS n FROM approved_targets').get() as { n: number }).n)
  }

  /** The approval as the outbound client wants it. */
  approvalOf(t: ApprovedTarget): Approval {
    return {
      scheme: t.scheme,
      host: t.host,
      port: t.port,
      allowPrivate: t.allowPrivate,
      ...(this.allowLoopback ? { allowLoopback: true } : {}),
      ...(t.tlsPinSha256 ? { tlsPinSha256: t.tlsPinSha256 } : {}),
      approvedAt: t.approvedAt,
      approvedBy: t.approvedBy,
    }
  }

  /** What the outbound client asks before every request. A destination that still waits for its
   *  certificate to be confirmed is not handed out, so nothing can be sent to it by accident. */
  lookup(scheme: OutboundScheme, host: string, port: number): Approval | undefined {
    const t = this.get(scheme, host, port)
    return t && !t.needsPin ? this.approvalOf(t) : undefined
  }

  /** Records the owner's approval. Approving again keeps an existing pin unless a new one is given. */
  approve(input: {
    scheme: OutboundScheme
    host: string
    port: number
    allowPrivate: boolean
    tlsPinSha256?: string | null
    needsPin?: boolean
    approvedBy: string
    approvedAt?: string
  }): ApprovedTarget {
    const a = createApproval({
      scheme: input.scheme,
      host: input.host,
      port: input.port,
      allowPrivate: input.allowPrivate,
      tlsPinSha256: input.tlsPinSha256 || undefined,
      approvedBy: input.approvedBy,
      approvedAt: input.approvedAt,
    })
    if (a.tlsPinSha256 && a.scheme !== 'https')
      throw new OutboundError('invalid_request', 'A certificate can only be pinned for an https destination.')
    const old = this.get(a.scheme, a.host, a.port)
    const pin = a.tlsPinSha256 ?? old?.tlsPinSha256 ?? null
    const needsPin = !pin && a.scheme === 'https' && (input.needsPin ?? old?.needsPin ?? false)
    this.db
      .prepare(
        `INSERT INTO approved_targets (scheme, host, port, allow_private, tls_pin_sha256, needs_pin, approved_at, approved_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (scheme, host, port) DO UPDATE SET allow_private = excluded.allow_private,
           tls_pin_sha256 = excluded.tls_pin_sha256, needs_pin = excluded.needs_pin,
           approved_at = excluded.approved_at, approved_by = excluded.approved_by`,
      )
      .run(a.scheme, a.host, a.port, a.allowPrivate ? 1 : 0, pin, needsPin ? 1 : 0, a.approvedAt, a.approvedBy)
    return this.get(a.scheme, a.host, a.port)!
  }

  revoke(scheme: string, host: string, port: number): boolean {
    return (
      Number(
        this.db
          .prepare('DELETE FROM approved_targets WHERE scheme = ? AND host = ? AND port = ?')
          .run(scheme, normalizeHost(host), port).changes,
      ) > 0
    )
  }

  /** Pins one certificate (its SHA-256), or with `null` removes the pin and goes back to normal
   *  verification against the system authorities and the owner's own (`<data>/ca`). Either way the
   *  destination no longer waits for a decision. */
  setPin(scheme: string, host: string, port: number, pin: string | null): ApprovedTarget | undefined {
    if (pin !== null && scheme !== 'https')
      throw new OutboundError('invalid_request', 'A certificate can only be pinned for an https destination.')
    const done = this.db
      .prepare(
        'UPDATE approved_targets SET tls_pin_sha256 = ?, needs_pin = 0 WHERE scheme = ? AND host = ? AND port = ?',
      )
      .run(pin === null ? null : normalizePin(pin), scheme, normalizeHost(host), port)
    return Number(done.changes) > 0 ? this.get(scheme, host, port) : undefined
  }
}
