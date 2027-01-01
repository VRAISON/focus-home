// Test helpers for the outbound tests: a throwaway certificate authority made with node:crypto
// (a very small X.509 writer, enough for a CA and a server certificate) and a resolver that
// answers from a table so no test ever asks a real DNS server.
import crypto from 'node:crypto'

const len = (n: number): Buffer => {
  if (n < 0x80) return Buffer.from([n])
  const bytes: number[] = []
  for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff)
  return Buffer.from([0x80 | bytes.length, ...bytes])
}
const der = (tag: number, ...parts: Buffer[]): Buffer => {
  const body = Buffer.concat(parts)
  return Buffer.concat([Buffer.from([tag]), len(body.length), body])
}
const seq = (...p: Buffer[]) => der(0x30, ...p)
const set = (...p: Buffer[]) => der(0x31, ...p)
const int = (b: Buffer) => der(0x02, b[0] & 0x80 ? Buffer.concat([Buffer.from([0]), b]) : b)
const bool = (v: boolean) => der(0x01, Buffer.from([v ? 0xff : 0]))
const octets = (b: Buffer) => der(0x04, b)
const bits = (b: Buffer, unused = 0) => der(0x03, Buffer.from([unused]), b)
const utf8 = (s: string) => der(0x0c, Buffer.from(s, 'utf8'))
const time = (d: Date) => der(0x17, Buffer.from(`${d.toISOString().replace(/[-:T]/g, '').slice(2, 14)}Z`, 'ascii'))
const oid = (dotted: string): Buffer => {
  const n = dotted.split('.').map(Number)
  const out: number[] = [n[0] * 40 + n[1]]
  for (const v of n.slice(2)) {
    const chunk = [v & 0x7f]
    for (let r = v >> 7; r > 0; r >>= 7) chunk.unshift((r & 0x7f) | 0x80)
    out.push(...chunk)
  }
  return der(0x06, Buffer.from(out))
}
const name = (cn: string) => seq(set(seq(oid('2.5.4.3'), utf8(cn))))
const extension = (id: string, critical: boolean, value: Buffer) =>
  seq(oid(id), ...(critical ? [bool(true)] : []), octets(value))
const ECDSA_SHA256 = seq(oid('1.2.840.10045.4.3.2'))

const ipBytes = (ip: string): Buffer => {
  if (ip.includes(':')) {
    const [head, tail = ''] = ip.split('::')
    const h = head ? head.split(':') : []
    const t = tail ? tail.split(':') : []
    const groups = [...h, ...Array(8 - h.length - t.length).fill('0'), ...t]
    return Buffer.concat(groups.map((g) => Buffer.from(Number.parseInt(g, 16).toString(16).padStart(4, '0'), 'hex')))
  }
  return Buffer.from(ip.split('.').map(Number))
}

export interface Issued {
  certPem: string
  keyPem: string
  der: Buffer
  /** SHA-256 of the certificate, lower-case hex. */
  sha256: string
  key: crypto.KeyObject
  subject: string
}

interface IssueOptions {
  subject: string
  issuer?: Issued
  ca?: boolean
  dns?: string[]
  ips?: string[]
  notBefore?: Date
  notAfter?: Date
}

/** Makes a certificate. Without an issuer it signs itself. */
export function issueCertificate(o: IssueOptions): Issued {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const spki = publicKey.export({ type: 'spki', format: 'der' })
  const now = Date.now()
  const extensions: Buffer[] = [
    extension('2.5.29.19', true, o.ca ? seq(bool(true)) : seq()),
    // keyUsage: certificate signing for an authority, digital signature for a server.
    extension('2.5.29.15', true, o.ca ? bits(Buffer.from([0x06]), 1) : bits(Buffer.from([0x80]), 7)),
  ]
  if (!o.ca) extensions.push(extension('2.5.29.37', false, seq(oid('1.3.6.1.5.5.7.3.1'))))
  const alt = [
    ...(o.dns ?? []).map((d) => der(0x82, Buffer.from(d, 'ascii'))),
    ...(o.ips ?? []).map((ip) => der(0x87, ipBytes(ip))),
  ]
  if (alt.length) extensions.push(extension('2.5.29.17', false, seq(...alt)))
  const tbs = seq(
    der(0xa0, int(Buffer.from([2]))),
    int(Buffer.concat([Buffer.from([0x01]), crypto.randomBytes(8)])),
    ECDSA_SHA256,
    name(o.issuer?.subject ?? o.subject),
    seq(time(o.notBefore ?? new Date(now - 3600_000)), time(o.notAfter ?? new Date(now + 24 * 3600_000))),
    name(o.subject),
    spki,
    der(0xa3, seq(...extensions)),
  )
  const signature = crypto.sign('sha256', tbs, o.issuer?.key ?? privateKey)
  const cert = seq(tbs, ECDSA_SHA256, bits(signature))
  return {
    der: cert,
    // Lines of 64 characters. (Adding a line break after every 64 left an empty line whenever the
    // length was an exact multiple, which made about one certificate in twenty unreadable.)
    certPem: `-----BEGIN CERTIFICATE-----\n${(cert.toString('base64').match(/.{1,64}/g) ?? []).join('\n')}\n-----END CERTIFICATE-----\n`,
    keyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
    sha256: crypto.createHash('sha256').update(cert).digest('hex'),
    key: privateKey,
    subject: o.subject,
  }
}

/** A resolver that answers from a table and records every question. Unknown names fail the way
 *  a real resolver does. An entry may be a list of answers to give in turn (the last one repeats). */
export function tableResolver(table: Record<string, string[] | string[][]>) {
  const calls: string[] = []
  const turn = new Map<string, number>()
  const resolver = async (hostname: string) => {
    calls.push(hostname)
    const entry = table[hostname]
    if (!entry) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' })
    let answers: string[]
    if (Array.isArray(entry[0])) {
      const i = turn.get(hostname) ?? 0
      turn.set(hostname, i + 1)
      answers = (entry as string[][])[Math.min(i, entry.length - 1)]
    } else answers = entry as string[]
    return answers.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }))
  }
  return { resolver, calls }
}

// ---------- A very small WebSocket server (RFC 6455), enough for the tests ----------

export interface FixtureSocket {
  sendText(text: string): void
  sendBinary(data: Buffer): void
  close(): void
  /** Ends the TCP connection without a closing handshake. */
  drop(): void
}

const frame = (opcode: number, payload: Buffer): Buffer => {
  let head: Buffer
  if (payload.length < 126) head = Buffer.from([0x80 | opcode, payload.length])
  else if (payload.length < 65536) {
    head = Buffer.alloc(4)
    head[0] = 0x80 | opcode
    head[1] = 126
    head.writeUInt16BE(payload.length, 2)
  } else {
    head = Buffer.alloc(10)
    head[0] = 0x80 | opcode
    head[1] = 127
    head.writeBigUInt64BE(BigInt(payload.length), 2)
  }
  return Buffer.concat([head, payload])
}

/** Answers WebSocket upgrades on a node http or https server. No extensions are offered. */
export function serveWebSocket(
  server: { on(event: 'upgrade', listener: (req: any, socket: any, head: Buffer) => void): unknown },
  onConnection: (socket: FixtureSocket, onText: (listener: (text: string) => void) => void, req: any) => void,
): void {
  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key']
    const accept = crypto.createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    )
    socket.on('error', () => {})
    const listeners: ((text: string) => void)[] = []
    let buffered = Buffer.alloc(0)
    socket.on('data', (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk])
      for (;;) {
        if (buffered.length < 2) return
        const opcode = buffered[0] & 0x0f
        let length = buffered[1] & 0x7f
        let at = 2
        if (length === 126) {
          if (buffered.length < 4) return
          length = buffered.readUInt16BE(2)
          at = 4
        } else if (length === 127) {
          if (buffered.length < 10) return
          length = Number(buffered.readBigUInt64BE(2))
          at = 10
        }
        if (buffered.length < at + 4 + length) return
        const mask = buffered.subarray(at, at + 4)
        const payload = Buffer.from(buffered.subarray(at + 4, at + 4 + length))
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3]
        buffered = buffered.subarray(at + 4 + length)
        if (opcode === 0x1) for (const l of listeners) l(payload.toString('utf8'))
        else if (opcode === 0x8) {
          socket.write(frame(0x8, payload.subarray(0, 2)))
          socket.end()
        } else if (opcode === 0x9) socket.write(frame(0xa, payload))
      }
    })
    onConnection(
      {
        sendText: (text) => socket.write(frame(0x1, Buffer.from(text, 'utf8'))),
        sendBinary: (data) => socket.write(frame(0x2, data)),
        close: () => {
          socket.write(frame(0x8, Buffer.from([0x03, 0xe8])))
          socket.end()
        },
        drop: () => socket.destroy(),
      },
      (listener) => listeners.push(listener),
      req,
    )
  })
}
