// Outbound policy: which destinations this server may contact.
//
// Everything here is pure (no sockets, no DNS). The client in ./client.ts asks three questions:
//   1. parseOutboundUrl  : is this text one well-formed http(s) address without credentials?
//   2. policy.checkUrl   : may this purpose contact this scheme, host and port at all?
//   3. policy.checkAddresses : is every address the name resolved to one we are willing to reach?
//
// Rules:
//   - loopback, link-local, cloud metadata, unspecified, multicast, broadcast and reserved
//     addresses are refused. No approval changes that, except loopback in explicit development mode.
//   - private LAN addresses (RFC 1918, unique-local IPv6, carrier-grade NAT such as a mesh VPN)
//     are reached only for a destination the owner approved with "allowPrivate".
//   - health checks and integrations always need an approval for the exact scheme, host and port.
//   - FOCUS_ALLOWED_HOSTS, when set, is a further restriction on top of all of the above.
import net from 'node:net'
import ipaddr from 'ipaddr.js'
import { OutboundError } from './errors.ts'

export type OutboundPurpose = 'probe' | 'icon' | 'integration' | 'weather'
export type OutboundScheme = 'http' | 'https'

/** Purposes that may only ever contact a destination the owner approved. */
const APPROVAL_REQUIRED: Record<OutboundPurpose, boolean> = {
  probe: true,
  integration: true,
  icon: false,
  weather: false,
}
/** Ports an unapproved (public) destination may use. Any other port needs an approval. */
const UNAPPROVED_PORTS = new Set([80, 443])
const MAX_URL_LENGTH = 2048

// ---------- Approvals ----------

/** The owner's decision that one destination may be contacted. */
export interface Approval {
  scheme: OutboundScheme
  /** Host name or address exactly as it appears in the address bar, lower case, no brackets. */
  host: string
  port: number
  /** The destination may resolve to a private LAN address. */
  allowPrivate: boolean
  /** The destination may be this machine. Honoured only when the server runs in explicit
   *  local development mode. */
  allowLoopback?: boolean
  /** SHA-256 of the server's own certificate (hex). When set, that exact certificate is required
   *  and stands in for a certificate authority. */
  tlsPinSha256?: string
  /** ISO timestamp. */
  approvedAt: string
  approvedBy: string
}

export interface ApprovalStore {
  lookup(
    scheme: OutboundScheme,
    host: string,
    port: number,
  ): Approval | undefined | null | Promise<Approval | undefined | null>
}

export type ApprovalInput = Omit<Approval, 'approvedAt' | 'host' | 'port'> & {
  host: string
  /** Defaults to 80 for http and 443 for https. */
  port?: number
  approvedAt?: string
}

/** Lower case, no brackets, no trailing dot; addresses in their canonical form. */
export function normalizeHost(host: string): string {
  let h = host.trim().toLowerCase()
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1)
  if (h.endsWith('.') && !net.isIP(h)) h = h.slice(0, -1)
  if (net.isIP(h)) return canonicalAddress(h)
  return h
}

export function approvalKey(scheme: string, host: string, port: number): string {
  return `${scheme}://${normalizeHost(host)}:${port}`
}

/** A 64-character lower-case hex SHA-256. Colons and upper case are accepted on input. */
export function normalizePin(pin: string): string {
  const p = pin.replace(/[:\s]/g, '').toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(p)) {
    throw new OutboundError('invalid_request', 'The certificate fingerprint must be a SHA-256 value (64 hex digits).')
  }
  return p
}

/** Builds a well-formed approval record from what the owner chose. Throws when it is not valid. */
export function createApproval(input: ApprovalInput): Approval {
  if (input.scheme !== 'http' && input.scheme !== 'https') {
    throw new OutboundError('denied_scheme', 'Only http and https destinations can be approved.')
  }
  const port = input.port ?? (input.scheme === 'https' ? 443 : 80)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new OutboundError('denied_port', 'The port must be a number from 1 to 65535.')
  }
  const host = normalizeHost(input.host)
  // The host must survive the same parser every request goes through, unchanged.
  const literal = net.isIPv6(host) ? `[${host}]` : host
  const parsed = parseOutboundUrl(`${input.scheme}://${literal}:${port}/`)
  if (parsed.host !== host) {
    throw new OutboundError('invalid_url', 'That host name is not written in a form that can be approved.')
  }
  if (!input.approvedBy) throw new OutboundError('invalid_request', 'An approval needs to record who approved it.')
  return {
    scheme: input.scheme,
    host,
    port,
    allowPrivate: input.allowPrivate === true,
    ...(input.allowLoopback === true ? { allowLoopback: true } : {}),
    ...(input.tlsPinSha256 ? { tlsPinSha256: normalizePin(input.tlsPinSha256) } : {}),
    approvedAt: input.approvedAt ?? new Date().toISOString(),
    approvedBy: input.approvedBy,
  }
}

/** Approvals kept in memory. The persistent store added later implements the same interface. */
export class MemoryApprovalStore implements ApprovalStore {
  private items = new Map<string, Approval>()

  constructor(initial: Approval[] = []) {
    for (const a of initial) this.items.set(approvalKey(a.scheme, a.host, a.port), a)
  }

  lookup(scheme: OutboundScheme, host: string, port: number): Approval | undefined {
    return this.items.get(approvalKey(scheme, host, port))
  }

  approve(input: ApprovalInput): Approval {
    const a = createApproval(input)
    this.items.set(approvalKey(a.scheme, a.host, a.port), a)
    return a
  }

  revoke(scheme: OutboundScheme, host: string, port: number): boolean {
    return this.items.delete(approvalKey(scheme, host, port))
  }

  list(): Approval[] {
    return [...this.items.values()]
  }
}

// ---------- URL parsing ----------

export interface ParsedTarget {
  url: URL
  scheme: OutboundScheme
  /** Normalised host: lower case, no brackets, no trailing dot. */
  host: string
  port: number
  /** scheme://host:port with the port always written out. Safe to show. */
  destination: string
  /** True when the host is an address, not a name. */
  isAddress: boolean
}

/** The one place an outbound address is parsed. Uses the WHATWG parser. Anything the parser would
 *  quietly repair or reinterpret (backslashes, odd spellings of an address, encoded hosts) is
 *  refused instead, so no two readers of the same text can disagree about where it points. */
export function parseOutboundUrl(input: string | URL): ParsedTarget {
  const raw = typeof input === 'string' ? input : input.href
  if (typeof raw !== 'string' || raw.length === 0) {
    throw new OutboundError('invalid_url', 'No address was given.')
  }
  if (raw.length > MAX_URL_LENGTH) throw new OutboundError('invalid_url', 'The address is too long.')
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are exactly what is refused here
  if (/[\u0000-\u0020\u007f\\]/.test(raw)) {
    throw new OutboundError('invalid_url', 'The address contains spaces, control characters or backslashes.')
  }
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new OutboundError('invalid_url', 'That is not a valid address.')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new OutboundError('denied_scheme', 'Only http and https addresses are contacted.')
  }
  const scheme: OutboundScheme = url.protocol === 'https:' ? 'https' : 'http'
  // "http:example.test" and "http:/example.test" parse, but nobody means them.
  if (!/^https?:\/\/[^/]/i.test(raw)) {
    throw new OutboundError('invalid_url', 'That is not a valid address.')
  }
  // An "@" anywhere before the first slash is refused, even where this parser would call it a
  // query or fragment: older parsers take what follows it as the host.
  if (url.username !== '' || url.password !== '' || /^[a-z]+:\/\/[^/]*@/i.test(raw)) {
    throw new OutboundError(
      'credentials_in_url',
      'The address contains a user name or password. Remove them; credentials are never sent inside an address.',
      { destination: `${url.protocol}//${url.host}` },
    )
  }
  if (!url.hostname) throw new OutboundError('invalid_url', 'The address has no host name.')
  if (url.port === '0') throw new OutboundError('denied_port', 'Port 0 cannot be contacted.')
  const port = url.port ? Number(url.port) : scheme === 'https' ? 443 : 80
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new OutboundError('denied_port', 'The port must be a number from 1 to 65535.')
  }
  const host = normalizeHost(url.hostname)
  if (!host) throw new OutboundError('invalid_url', 'The address has no host name.')
  const isAddress = net.isIP(host) !== 0
  // The parser reads hex, octal, single-number and short spellings as IPv4 ("0x7f.1", "2130706433"),
  // and decodes percent signs in a host. Other software reads those differently, so only the plain
  // spelling is accepted: the host as written must already be what the parser made of it.
  const written = (/^[a-z]+:\/\/([^/?#]*)/i.exec(raw)?.[1] ?? '').toLowerCase()
  if (written.includes('%')) {
    throw new OutboundError('invalid_url', 'The host name contains encoded characters. Write it plainly.')
  }
  if (net.isIPv4(host)) {
    const literal = written.replace(/:\d*$/, '')
    if (literal !== host) {
      throw new OutboundError('invalid_url', 'Write the address as four plain numbers, for example 192.168.1.20.')
    }
  }
  return {
    url,
    scheme,
    host,
    port,
    destination: `${scheme}://${net.isIPv6(host) ? `[${host}]` : host}:${port}`,
    isAddress,
  }
}

// ---------- Address classification ----------

export type AddressClass =
  | 'public'
  | 'private'
  | 'unique_local'
  | 'cgnat'
  | 'loopback'
  | 'link_local'
  | 'metadata'
  | 'unspecified'
  | 'multicast'
  | 'broadcast'
  | 'reserved'

export interface ClassifiedAddress {
  /** Canonical text form. */
  address: string
  family: 4 | 6
  class: AddressClass
  /** Set when an IPv6 address carries an IPv4 address inside it and was judged by that. */
  embedded?: { kind: 'ipv4_mapped' | 'nat64'; address: string }
}

/** Addresses where cloud providers serve instance credentials. Refused always, even when the
 *  surrounding range (private, unique-local, carrier-grade NAT, public) would be allowed. */
const METADATA_V4 = new Set([
  '169.254.169.254', // AWS, GCP, Azure, DigitalOcean, OpenStack and others
  '169.254.170.2', // AWS container credentials
  '169.254.170.23', // AWS EKS pod identity
  '169.254.169.123', // AWS time service
  '100.100.100.200', // Alibaba Cloud
  '192.0.0.192', // Oracle Cloud
  '168.63.129.16', // Azure platform address
])
const METADATA_V6 = new Set(['fd00:ec2::254', 'fd00:ec2::23', 'fe80::a9fe:a9fe', 'fd20:ce::254'])
/** Names that always mean a metadata service. Their answers are checked as well. */
const METADATA_NAMES = new Set([
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
  'instance-data.ec2.internal',
])

function stripZone(address: string): string {
  const i = address.indexOf('%')
  return i === -1 ? address : address.slice(0, i)
}

/** Canonical text for an address. Throws on anything that is not a plain IPv4 or IPv6 address. */
export function canonicalAddress(address: string): string {
  let a = address.trim().toLowerCase()
  if (a.startsWith('[') && a.endsWith(']')) a = a.slice(1, -1)
  a = stripZone(a)
  const family = net.isIP(a)
  if (family === 4) return ipaddr.IPv4.parse(a).toString()
  if (family === 6) return (ipaddr.IPv6.parse(a) as any).toRFC5952String()
  throw new OutboundError('invalid_url', 'That is not a valid network address.')
}

function classifyV4(v4: ipaddr.IPv4): AddressClass {
  if (METADATA_V4.has(v4.toString())) return 'metadata'
  switch (v4.range() as string) {
    case 'unicast':
      return 'public'
    case 'private':
      return 'private'
    case 'carrierGradeNat':
      return 'cgnat'
    case 'loopback':
      return 'loopback'
    case 'linkLocal':
      return 'link_local'
    case 'unspecified':
      return 'unspecified'
    case 'multicast':
      return 'multicast'
    case 'broadcast':
      return 'broadcast'
    default:
      return 'reserved'
  }
}

/** Says what kind of address this is. Only plain dotted IPv4 and standard IPv6 text is accepted;
 *  the decision is made on the parsed bytes, never on the text. */
export function classifyAddress(address: string): ClassifiedAddress {
  const canonical = canonicalAddress(address)
  if (net.isIP(canonical) === 4) {
    return { address: canonical, family: 4, class: classifyV4(ipaddr.IPv4.parse(canonical)) }
  }
  const v6 = ipaddr.IPv6.parse(canonical)
  const base = { address: canonical, family: 6 as const }
  if (METADATA_V6.has(canonical)) return { ...base, class: 'metadata' }
  const parts = v6.parts
  const embeddedV4 = () => new ipaddr.IPv4([parts[6] >> 8, parts[6] & 0xff, parts[7] >> 8, parts[7] & 0xff])
  switch (v6.range() as string) {
    case 'unspecified':
      return { ...base, class: 'unspecified' }
    case 'loopback':
      return { ...base, class: 'loopback' }
    case 'linkLocal':
      return { ...base, class: 'link_local' }
    case 'multicast':
      return { ...base, class: 'multicast' }
    case 'uniqueLocal':
      return { ...base, class: 'unique_local' }
    case 'ipv4Mapped': {
      const v4 = embeddedV4()
      return { ...base, class: classifyV4(v4), embedded: { kind: 'ipv4_mapped', address: v4.toString() } }
    }
    case 'rfc6052': {
      // Only the well-known NAT64 prefix 64:ff9b::/96 carries a recoverable IPv4 address.
      if (parts[0] === 0x64 && parts[1] === 0xff9b && parts.slice(2, 6).every((p) => p === 0)) {
        const v4 = embeddedV4()
        return { ...base, class: classifyV4(v4), embedded: { kind: 'nat64', address: v4.toString() } }
      }
      return { ...base, class: 'reserved' }
    }
    case 'unicast': {
      // Global unicast is 2000::/3. Everything else that has no name of its own is not routable:
      // that includes the old "IPv4-compatible" form ::a.b.c.d.
      if ((parts[0] & 0xe000) === 0x2000) return { ...base, class: 'public' }
      return { ...base, class: 'reserved' }
    }
    default:
      // 6to4, Teredo, translated, site-local, discard, documentation, benchmarking and the rest.
      return { ...base, class: 'reserved' }
  }
}

/** Kinds of address that can be reached at all: freely, or with the right approval. */
const APPROVABLE = new Set<AddressClass>(['public', 'private', 'unique_local', 'cgnat', 'loopback'])

const CLASS_WORDS: Record<AddressClass, string> = {
  public: 'a public address',
  private: 'a private network address',
  unique_local: 'a private network address',
  cgnat: 'a shared or VPN address',
  loopback: 'this machine itself',
  link_local: 'a link-local address',
  metadata: 'a cloud metadata address',
  unspecified: 'an unspecified address',
  multicast: 'a multicast address',
  broadcast: 'a broadcast address',
  reserved: 'a reserved address',
}

export type AddressDecision = { ok: true } | { ok: false; code: 'denied_address' | 'not_approved'; reason: string }

/** May an address of this kind be contacted, given the approval (if any) for the destination? */
export function decideAddress(
  kind: AddressClass,
  approval: Approval | null | undefined,
  developmentLoopback: boolean,
): AddressDecision {
  switch (kind) {
    case 'public':
      return { ok: true }
    case 'private':
    case 'unique_local':
    case 'cgnat':
      if (approval?.allowPrivate) return { ok: true }
      return {
        ok: false,
        code: approval ? 'denied_address' : 'not_approved',
        reason: approval
          ? `The destination is ${CLASS_WORDS[kind]}, and its approval does not include private addresses.`
          : `The destination is ${CLASS_WORDS[kind]}. The owner has to approve it first.`,
      }
    case 'loopback':
      if (approval?.allowLoopback && developmentLoopback) return { ok: true }
      return { ok: false, code: 'denied_address', reason: 'The destination is this machine itself, which is refused.' }
    default:
      return {
        ok: false,
        code: 'denied_address',
        reason: `The destination is ${CLASS_WORDS[kind]}, which is never contacted.`,
      }
  }
}

// ---------- Operator allow-list (FOCUS_ALLOWED_HOSTS) ----------

export interface AllowList {
  /** Exact host names and addresses. */
  names: Set<string>
  /** Suffixes from "*.domain" entries, stored as ".domain". */
  suffixes: string[]
  /** Address ranges. */
  ranges: { base: ipaddr.IPv4 | ipaddr.IPv6; bits: number }[]
  /** True when nothing was configured: no extra restriction. */
  empty: boolean
}

/** Reads FOCUS_ALLOWED_HOSTS: comma-separated exact names or addresses, "*.domain" patterns and
 *  CIDR ranges ("192.168.1.0/24", "fd12::/48"). The older prefix form "10.0." is still understood. */
export function parseAllowList(value: string | string[] | undefined | null): AllowList {
  const list: AllowList = { names: new Set(), suffixes: [], ranges: [], empty: true }
  const entries = (Array.isArray(value) ? value : (value ?? '').split(',')).map((e) => e.trim().toLowerCase())
  for (const entry of entries) {
    if (!entry) continue
    list.empty = false
    if (entry.startsWith('*.')) {
      list.suffixes.push(entry.slice(1))
    } else if (entry.includes('/')) {
      if (!ipaddr.isValidCIDR(entry)) {
        throw new OutboundError('invalid_request', `FOCUS_ALLOWED_HOSTS has a range that is not valid: ${entry}`)
      }
      const [base, bits] = ipaddr.parseCIDR(entry)
      list.ranges.push({ base, bits })
    } else if (/^(\d{1,3}\.){1,3}$/.test(entry)) {
      // Older form: "10.", "10.0." or "192.168.1." mean the matching /8, /16 or /24.
      const octets = entry.split('.').filter(Boolean).map(Number)
      if (octets.some((o) => o > 255)) {
        throw new OutboundError('invalid_request', `FOCUS_ALLOWED_HOSTS has a prefix that is not valid: ${entry}`)
      }
      const bits = octets.length * 8
      while (octets.length < 4) octets.push(0)
      list.ranges.push({ base: new ipaddr.IPv4(octets), bits })
    } else {
      list.names.add(normalizeHost(entry))
    }
  }
  return list
}

function inRanges(list: AllowList, address: string): boolean {
  let a: ipaddr.IPv4 | ipaddr.IPv6 = ipaddr.parse(address)
  if (a.kind() === 'ipv6' && (a as ipaddr.IPv6).isIPv4MappedAddress()) a = (a as ipaddr.IPv6).toIPv4Address()
  return list.ranges.some((r) => r.base.kind() === a.kind() && (a as any).match(r.base, r.bits))
}

/** Does the operator's list allow this host? A name passes when it is listed (exactly or by
 *  "*.domain"), or when every address it resolved to is inside a listed range. */
export function allowListPermits(list: AllowList, host: string, addresses?: string[]): boolean {
  if (list.empty) return true
  const h = normalizeHost(host)
  if (list.names.has(h)) return true
  if (list.suffixes.some((s) => h === s.slice(1) || h.endsWith(s))) return true
  if (net.isIP(h)) return inRanges(list, h)
  if (addresses?.length) return addresses.every((a) => inRanges(list, a))
  return false
}

function nameMatchesAllowList(list: AllowList, host: string): boolean {
  return list.names.has(host) || list.suffixes.some((s) => host === s.slice(1) || host.endsWith(s))
}

// ---------- The policy ----------

export interface PolicyConfig {
  /** FOCUS_ALLOWED_HOSTS, as text or already split. Empty means no extra restriction. */
  allowedHosts?: string | string[] | null
  /** Explicit local development mode: approvals with allowLoopback are honoured. Default false. */
  allowLoopback?: boolean
}

export interface CheckedTarget extends ParsedTarget {
  purpose: OutboundPurpose
  /** The approval that covers this destination, when there is one. */
  approval: Approval | null
}

export interface OutboundPolicy {
  readonly allowList: AllowList
  readonly allowLoopback: boolean
  /** Everything that can be decided before DNS: form, scheme, port, approval and known names. */
  checkUrl(input: string | URL, purpose: OutboundPurpose, approval?: Approval | null): CheckedTarget
  /** Decides on the addresses a name resolved to. Every one must be acceptable; one bad address
   *  refuses the whole destination. Returns them classified, ready to connect to. */
  checkAddresses(target: CheckedTarget, addresses: string[]): ClassifiedAddress[]
}

export function approvalCovers(approval: Approval, target: ParsedTarget): boolean {
  return (
    approval.scheme === target.scheme && normalizeHost(approval.host) === target.host && approval.port === target.port
  )
}

export function createPolicy(config: PolicyConfig = {}): OutboundPolicy {
  const allowList = parseAllowList(config.allowedHosts)
  const allowLoopback = config.allowLoopback === true

  const refuse = (code: 'denied_address' | 'not_approved' | 'denied_host', reason: string, t: ParsedTarget): never => {
    throw new OutboundError(code, reason, { destination: t.destination })
  }

  const judge = (target: CheckedTarget, addresses: string[]): ClassifiedAddress[] => {
    if (addresses.length === 0) {
      throw new OutboundError('dns', 'The host name did not resolve to any address.', {
        destination: target.destination,
      })
    }
    const classified = addresses.map((a) => classifyAddress(a))
    for (const c of classified) {
      const d = decideAddress(c.class, target.approval, allowLoopback)
      if (!d.ok) refuse(d.code, d.reason, target)
    }
    if (
      !allowListPermits(
        allowList,
        target.host,
        classified.map((c) => c.address),
      )
    ) {
      refuse('denied_host', 'This host is not in FOCUS_ALLOWED_HOSTS.', target)
    }
    return classified
  }

  return {
    allowList,
    allowLoopback,

    checkUrl(input, purpose, approval) {
      const parsed = parseOutboundUrl(input)
      if (!(purpose in APPROVAL_REQUIRED)) {
        throw new OutboundError('invalid_request', 'An outbound request needs a known purpose.')
      }
      const covering = approval && approvalCovers(approval, parsed) ? approval : null
      const target: CheckedTarget = { ...parsed, purpose, approval: covering }
      // Destinations no approval could ever allow are refused first, so the reason given is the real one.
      if (METADATA_NAMES.has(parsed.host)) {
        refuse('denied_address', 'The destination is a cloud metadata service, which is never contacted.', target)
      }
      if (parsed.isAddress) {
        const kind = classifyAddress(parsed.host).class
        if (!APPROVABLE.has(kind)) {
          const d = decideAddress(kind, null, false)
          if (!d.ok) refuse('denied_address', d.reason, target)
        }
      }
      if (approval && !covering) {
        refuse('not_approved', 'The approval given is for a different scheme, host or port.', target)
      }
      if (!covering && APPROVAL_REQUIRED[purpose]) {
        refuse('not_approved', 'The owner has not approved this destination (scheme, host and port).', target)
      }
      if (!covering && !UNAPPROVED_PORTS.has(parsed.port)) {
        refuse('not_approved', 'Only ports 80 and 443 are contacted without an approval for the destination.', target)
      }
      if (parsed.host === 'localhost' || parsed.host.endsWith('.localhost')) {
        const d = decideAddress('loopback', covering, allowLoopback)
        if (!d.ok) refuse(d.code, d.reason, target)
      }
      if (parsed.isAddress) {
        judge(target, [parsed.host])
      } else if (!allowList.empty && allowList.ranges.length === 0 && !nameMatchesAllowList(allowList, parsed.host)) {
        // Only names are listed, and this is not one of them: no need to resolve it to know.
        refuse('denied_host', 'This host is not in FOCUS_ALLOWED_HOSTS.', target)
      }
      return target
    },

    checkAddresses(target, addresses) {
      return judge(target, addresses)
    },
  }
}
