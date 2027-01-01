// The outbound client against fixture servers on 127.0.0.1 (ports 18120-18127). Nothing here
// leaves this machine: names are answered by a table, and loopback is reachable only because
// these clients are created in explicit development mode with approvals that say so.
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import type net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  createOutboundClient,
  type OutboundClientConfig,
  type OutboundRequestOptions,
  outboundFetch,
  setDefaultOutboundClient,
} from '../server/outbound/client.ts'
import { OutboundError } from '../server/outbound/errors.ts'
import { type Approval, createApproval, MemoryApprovalStore } from '../server/outbound/policy.ts'
import { type Issued, issueCertificate, tableResolver } from './outbound.fixtures.ts'

const PORT_A = 18120
const PORT_B = 18121
const PORT_TLS = 18122
const PORT_SELF = 18123
const PORT_FLAKY = 18124
const PORT_CLOSED = 18127

interface Seen {
  port: number
  method: string
  url: string
  headers: http.IncomingHttpHeaders
}
const seen: Seen[] = []
const servers: (http.Server | net.Server)[] = []
const sockets = new Set<net.Socket>()
let inFlight = 0
let peak = 0
let flakyConnections = 0
let ca: Issued
let otherCa: Issued
let leaf: Issued
let selfSigned: Issued
let caDir: string

const handler = (port: number) => (req: http.IncomingMessage, res: http.ServerResponse) => {
  const url = new URL(req.url ?? '/', 'http://fixture')
  seen.push({ port, method: req.method ?? '', url: req.url ?? '', headers: req.headers })
  const route = url.pathname
  if (route === '/ok') return res.end('hello from the fixture')
  if (route === '/echo') {
    res.setHeader('content-type', 'application/json')
    return res.end(JSON.stringify({ port, method: req.method, headers: req.headers }))
  }
  if (route === '/status') {
    res.statusCode = Number(url.searchParams.get('code') ?? 200)
    return res.end('status page')
  }
  if (route === '/big') {
    // 3 MB with a declared length.
    const chunk = Buffer.alloc(64 * 1024, 0x61)
    res.setHeader('content-length', String(chunk.length * 48))
    for (let i = 0; i < 48; i++) res.write(chunk)
    return res.end()
  }
  if (route === '/big-stream') {
    // No declared length: the client has to count as it reads.
    const chunk = Buffer.alloc(64 * 1024, 0x62)
    let sent = 0
    const more = () => {
      while (sent < 200 && !res.destroyed) {
        sent++
        if (!res.write(chunk)) return res.once('drain', more)
      }
      res.end()
    }
    return more()
  }
  if (route === '/slow') {
    res.write('first bytes')
    const timer = setInterval(() => res.write('.'), 50)
    res.on('close', () => clearInterval(timer))
    return
  }
  if (route === '/never') return
  if (route === '/gzip') {
    res.setHeader('content-encoding', 'gzip')
    return res.end(zlib.gzipSync('compressed hello'))
  }
  if (route === '/brotli') {
    res.setHeader('content-encoding', 'br')
    return res.end(zlib.brotliCompressSync('brotli hello'))
  }
  if (route === '/gzip-bomb') {
    // 64 MB of zeros is about 62 KB on the wire.
    res.setHeader('content-encoding', 'gzip')
    return res.end(zlib.gzipSync(Buffer.alloc(64 * 1024 * 1024)))
  }
  if (route === '/gzip-empty-members') {
    // Many empty gzip members: a lot on the wire that expands to nothing.
    res.setHeader('content-encoding', 'gzip')
    const member = zlib.gzipSync(Buffer.alloc(0))
    return res.end(Buffer.concat(Array.from({ length: 20_000 }, () => member)))
  }
  if (route === '/double-gzip') {
    res.setHeader('content-encoding', 'gzip, gzip')
    return res.end(zlib.gzipSync(zlib.gzipSync('twice')))
  }
  if (route === '/redirect') {
    res.statusCode = Number(url.searchParams.get('code') ?? 302)
    res.setHeader('location', url.searchParams.get('to') ?? '/ok')
    return res.end('moved')
  }
  if (route === '/loop') {
    res.statusCode = 302
    res.setHeader('location', '/loop')
    return res.end()
  }
  if (route === '/hold') {
    inFlight++
    peak = Math.max(peak, inFlight)
    setTimeout(() => {
      inFlight--
      res.end('held')
    }, 120)
    return
  }
  res.statusCode = 404
  res.end('not found')
}

const listen = (server: http.Server | net.Server, port: number) =>
  new Promise<void>((resolve, reject) => {
    server.on('connection', (s: net.Socket) => {
      sockets.add(s)
      s.on('close', () => sockets.delete(s))
    })
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => resolve())
    servers.push(server)
  })

const approve = (scheme: 'http' | 'https', host: string, port: number, extra: Partial<Approval> = {}): Approval =>
  createApproval({ scheme, host, port, allowPrivate: false, allowLoopback: true, approvedBy: 'test-owner', ...extra })

/** Names the fixtures answer to. All of them are this machine. */
const NAMES: Record<string, string[]> = {
  'app.home.example': ['127.0.0.1'],
  'other.home.example': ['127.0.0.1'],
  'secure.home.example': ['127.0.0.1'],
  'wrong-name.home.example': ['127.0.0.1'],
  'nas.home.example': ['127.0.0.1'],
}

const devClient = (config: OutboundClientConfig = {}, names: Record<string, string[] | string[][]> = NAMES) => {
  const table = tableResolver(names)
  const client = createOutboundClient({ allowLoopback: true, resolver: table.resolver, ...config })
  return { client, calls: table.calls }
}

const failure = async (p: Promise<unknown>): Promise<OutboundError> => {
  try {
    await p
  } catch (err) {
    if (err instanceof OutboundError) return err
    throw new Error(`expected an OutboundError, got ${String(err)}`)
  }
  throw new Error('expected the request to be refused')
}

const probe = (approval: Approval, extra: Partial<OutboundRequestOptions> = {}): OutboundRequestOptions => ({
  purpose: 'probe',
  approval,
  ...extra,
})

beforeAll(async () => {
  ca = issueCertificate({ subject: 'FOCUS test authority', ca: true })
  otherCa = issueCertificate({ subject: 'Some other authority', ca: true })
  leaf = issueCertificate({
    subject: 'secure.home.example',
    issuer: ca,
    dns: ['secure.home.example'],
    ips: ['127.0.0.1'],
  })
  selfSigned = issueCertificate({ subject: 'nas-factory-default', dns: ['not-the-name-you-use.test'] })
  caDir = fs.mkdtempSync(path.join(os.tmpdir(), 'focus-outbound-ca-'))
  fs.writeFileSync(path.join(caDir, 'home-ca.pem'), ca.certPem)
  fs.writeFileSync(
    path.join(caDir, 'broken.pem'),
    '-----BEGIN CERTIFICATE-----\nnot a certificate\n-----END CERTIFICATE-----\n',
  )
  fs.writeFileSync(path.join(caDir, 'notes.txt'), 'ignored')

  await listen(http.createServer(handler(PORT_A)), PORT_A)
  await listen(http.createServer(handler(PORT_B)), PORT_B)
  await listen(https.createServer({ key: leaf.keyPem, cert: leaf.certPem }, handler(PORT_TLS)), PORT_TLS)
  await listen(https.createServer({ key: selfSigned.keyPem, cert: selfSigned.certPem }, handler(PORT_SELF)), PORT_SELF)
  // Drops the first connection it gets, then answers.
  const flaky = http.createServer((_req, res) => res.end('second time lucky'))
  const realEmit = flaky.emit.bind(flaky)
  flaky.emit = ((event: string, ...args: any[]) => {
    if (event === 'connection') {
      flakyConnections++
      if (flakyConnections === 1) {
        ;(args[0] as net.Socket).destroy()
        return true
      }
    }
    return realEmit(event, ...args)
  }) as any
  await listen(flaky, PORT_FLAKY)
})

afterAll(async () => {
  setDefaultOutboundClient(null)
  for (const s of sockets) s.destroy()
  await Promise.all(servers.map((s) => new Promise((r) => s.close(() => r(null)))))
  fs.rmSync(caDir, { recursive: true, force: true })
})

beforeEach(() => {
  seen.length = 0
  inFlight = 0
  peak = 0
})

describe('approved destinations', () => {
  it('reaches an approved destination by name and reports where it connected', async () => {
    const { client, calls } = devClient()
    const res = await client.fetch(`http://app.home.example:${PORT_A}/ok`, {
      purpose: 'integration',
      approval: approve('http', 'app.home.example', PORT_A),
    })
    expect(res.status).toBe(200)
    expect(res.ok).toBe(true)
    expect(res.text()).toBe('hello from the fixture')
    expect(res.remoteAddress).toBe('127.0.0.1')
    expect(res.redirects).toBe(0)
    expect(calls).toEqual(['app.home.example'])
    expect(seen[0].headers.host).toBe(`app.home.example:${PORT_A}`)
    expect(seen[0].headers['user-agent']).toBe('FOCUS-Home')
    expect(seen[0].headers['accept-encoding']).toBe('identity')
  })

  it('takes the approval from the store when the request does not carry one', async () => {
    const approvals = new MemoryApprovalStore([approve('http', 'app.home.example', PORT_A)])
    const { client } = devClient({ approvals })
    expect((await client.fetch(`http://app.home.example:${PORT_A}/ok`, { purpose: 'probe' })).status).toBe(200)
    const err = await failure(client.fetch(`http://app.home.example:${PORT_B}/ok`, { purpose: 'probe' }))
    expect(err.code).toBe('not_approved')
    // An explicit "no approval" is not replaced by a lookup.
    const explicit = await failure(
      client.fetch(`http://app.home.example:${PORT_A}/ok`, { purpose: 'probe', approval: null }),
    )
    expect(explicit.code).toBe('not_approved')
    expect(seen).toHaveLength(1)
  })

  it('skips the body for a health check and still reports the answer', async () => {
    const { client } = devClient()
    const a = approve('http', '127.0.0.1', PORT_A)
    const res = await client.fetch(`http://127.0.0.1:${PORT_A}/big`, probe(a))
    expect(res.status).toBe(200)
    expect(res.body.length).toBe(0)
    expect((await client.fetch(`http://127.0.0.1:${PORT_A}/status?code=503`, probe(a))).status).toBe(503)
    expect((await client.fetch(`http://127.0.0.1:${PORT_A}/status?code=401`, probe(a))).ok).toBe(false)
  })

  it('sends a request body and JSON round-trips', async () => {
    const { client } = devClient()
    const res = await client.fetch(`http://127.0.0.1:${PORT_A}/echo`, {
      purpose: 'integration',
      approval: approve('http', '127.0.0.1', PORT_A),
      method: 'post',
      headers: { 'Content-Type': 'application/json', Host: 'evil.test', Connection: 'upgrade' },
      body: JSON.stringify({ hello: 'there' }),
    })
    const echoed = res.json<{ method: string; headers: Record<string, string> }>()
    expect(echoed.method).toBe('POST')
    expect(echoed.headers.host).toBe(`127.0.0.1:${PORT_A}`)
    expect(echoed.headers['content-type']).toBe('application/json')
    expect(echoed.headers['content-length']).toBe('17')
  })

  it('works through the module-level outboundFetch', async () => {
    const { client } = devClient()
    setDefaultOutboundClient(client)
    const res = await outboundFetch(`http://127.0.0.1:${PORT_A}/ok`, probe(approve('http', '127.0.0.1', PORT_A)))
    expect(res.status).toBe(200)
    setDefaultOutboundClient(null)
    // The built-in default client is not in development mode.
    const err = await failure(
      outboundFetch(`http://127.0.0.1:${PORT_A}/ok`, probe(approve('http', '127.0.0.1', PORT_A))),
    )
    expect(err.code).toBe('denied_address')
  })
})

describe('refused destinations', () => {
  it('never connects to loopback outside development mode, whatever the approval says', async () => {
    const table = tableResolver(NAMES)
    const client = createOutboundClient({ resolver: table.resolver })
    const byAddress = await failure(
      client.fetch(`http://127.0.0.1:${PORT_A}/ok`, probe(approve('http', '127.0.0.1', PORT_A))),
    )
    expect(byAddress.code).toBe('denied_address')
    const byName = await failure(
      client.fetch(`http://app.home.example:${PORT_A}/ok`, probe(approve('http', 'app.home.example', PORT_A))),
    )
    expect(byName.code).toBe('denied_address')
    expect(seen).toHaveLength(0)
  })

  it('refuses an unapproved private address without connecting or resolving', async () => {
    const { client, calls } = devClient()
    const noApproval = await failure(client.fetch('http://192.168.50.10/', { purpose: 'probe' }))
    expect(noApproval.code).toBe('not_approved')
    const icon = await failure(client.fetch('http://192.168.50.10/favicon.ico', { purpose: 'icon' }))
    expect(icon.code).toBe('not_approved')
    const publicOnly = approve('http', '192.168.50.10', 80, { allowLoopback: false })
    expect((await failure(client.fetch('http://192.168.50.10/', probe(publicOnly)))).code).toBe('denied_address')
    expect(calls).toHaveLength(0)
  })

  it('refuses a name that resolves to a private address it was not approved for', async () => {
    const { client, calls } = devClient({}, { 'printer.home.example': ['192.168.50.20'] })
    const icon = await failure(client.fetch('http://printer.home.example/favicon.ico', { purpose: 'icon' }))
    expect(icon.code).toBe('not_approved')
    const a = approve('http', 'printer.home.example', 80, { allowPrivate: false, allowLoopback: false })
    expect((await failure(client.fetch('http://printer.home.example/', probe(a)))).code).toBe('denied_address')
    expect(calls).toEqual(['printer.home.example', 'printer.home.example'])
  })

  it('accepts an approved private destination (judged here; not dialled, no such machine exists)', async () => {
    const { client } = devClient({}, { 'printer.home.example': ['192.168.50.20', 'fd12:3456::20'] })
    const a = approve('https', 'printer.home.example', 8443, { allowPrivate: true, allowLoopback: false })
    const resolved = await client.resolve('https://printer.home.example:8443/status', { purpose: 'probe', approval: a })
    expect(resolved.destination).toBe('https://printer.home.example:8443')
    expect(resolved.addresses.map((x) => [x.address, x.class])).toEqual([
      ['192.168.50.20', 'private'],
      ['fd12:3456::20', 'unique_local'],
    ])
    const byAddress = approve('http', '192.168.50.20', 80, { allowPrivate: true, allowLoopback: false })
    expect(
      (await client.resolve('http://192.168.50.20/', { purpose: 'probe', approval: byAddress })).addresses[0].class,
    ).toBe('private')
  })

  it.each([
    ['cloud metadata', ['169.254.169.254']],
    ['cloud metadata over IPv6', ['fd00:ec2::254']],
    ['metadata inside an IPv4-mapped address', ['::ffff:169.254.169.254']],
    ['metadata behind NAT64', ['64:ff9b::a9fe:a9fe']],
    ['link-local', ['169.254.7.7']],
    ['link-local IPv6', ['fe80::1']],
    ['unspecified', ['0.0.0.0']],
    ['unspecified IPv6', ['::']],
    ['multicast', ['224.0.0.251']],
    ['multicast IPv6', ['ff02::1']],
    ['broadcast', ['255.255.255.255']],
    ['a good address mixed with a bad one', ['127.0.0.1', '169.254.169.254']],
    ['something that is not an address', ['not-an-address']],
  ])('refuses a name that resolves to %s', async (_label, answers) => {
    const { client } = devClient({}, { 'trick.home.example': answers })
    const a = approve('http', 'trick.home.example', PORT_A, { allowPrivate: true })
    const err = await failure(client.fetch(`http://trick.home.example:${PORT_A}/ok`, probe(a)))
    expect(['denied_address', 'invalid_url']).toContain(err.code)
    expect(seen).toHaveLength(0)
  })

  it('refuses a name that resolves to loopback when the approval does not allow it', async () => {
    const { client } = devClient({}, { 'trick.home.example': ['127.0.0.1'] })
    const a = approve('http', 'trick.home.example', PORT_A, { allowPrivate: true, allowLoopback: false })
    expect((await failure(client.fetch(`http://trick.home.example:${PORT_A}/ok`, probe(a)))).code).toBe(
      'denied_address',
    )
    expect(seen).toHaveLength(0)
  })

  it('reports a name that does not exist as a DNS problem', async () => {
    const { client } = devClient()
    const a = approve('http', 'missing.home.example', PORT_A)
    const err = await failure(client.fetch(`http://missing.home.example:${PORT_A}/ok`, probe(a)))
    expect(err.code).toBe('dns')
    expect(err.detail).toBe('ENOTFOUND')
  })

  it('applies FOCUS_ALLOWED_HOSTS on top of approvals', async () => {
    const { client } = devClient({ allowedHosts: 'app.home.example' })
    expect(
      (await client.fetch(`http://app.home.example:${PORT_A}/ok`, probe(approve('http', 'app.home.example', PORT_A))))
        .status,
    ).toBe(200)
    const err = await failure(
      client.fetch(`http://other.home.example:${PORT_A}/ok`, probe(approve('http', 'other.home.example', PORT_A))),
    )
    expect(err.code).toBe('denied_host')
    expect(seen).toHaveLength(1)
  })
})

describe('DNS rebinding', () => {
  it('connects to the address it checked, and asks only once per request', async () => {
    // First answer is the fixture; every later answer is a metadata address. If the client looked
    // the name up again to connect, it would be handed the second answer.
    const { client, calls } = devClient({}, { 'rebind.home.example': [['127.0.0.1'], ['169.254.169.254']] })
    const a = approve('http', 'rebind.home.example', PORT_A)
    const res = await client.fetch(`http://rebind.home.example:${PORT_A}/ok`, probe(a))
    expect(res.status).toBe(200)
    expect(res.remoteAddress).toBe('127.0.0.1')
    expect(calls).toEqual(['rebind.home.example'])
    // The next request resolves again, sees the changed answer and refuses before connecting.
    const err = await failure(client.fetch(`http://rebind.home.example:${PORT_A}/ok`, probe(a)))
    expect(err.code).toBe('denied_address')
    expect(calls).toHaveLength(2)
    expect(seen).toHaveLength(1)
  })

  it('never falls back to the system resolver for the connection', async () => {
    // This name exists only in the table. Reaching the fixture proves the socket used the checked answer.
    const { client } = devClient({}, { 'only-in-the-table.test': ['127.0.0.1'] })
    const res = await client.fetch(
      `http://only-in-the-table.test:${PORT_A}/ok`,
      probe(approve('http', 'only-in-the-table.test', PORT_A)),
    )
    expect(res.status).toBe(200)
  })
})

describe('redirects', () => {
  const a = () => approve('http', '127.0.0.1', PORT_A)
  const to = (target: string, code = 302) =>
    `http://127.0.0.1:${PORT_A}/redirect?code=${code}&to=${encodeURIComponent(target)}`

  it('does not follow redirects unless asked', async () => {
    const { client } = devClient()
    const res = await client.fetch(to('/ok'), { purpose: 'integration', approval: a() })
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe('/ok')
    expect(res.redirects).toBe(0)
    expect(seen).toHaveLength(1)
  })

  it('follows a same-origin redirect when asked, keeping credentials', async () => {
    const { client } = devClient()
    const res = await client.fetch(to('/echo', 307), {
      purpose: 'integration',
      approval: a(),
      redirect: 'same-origin',
      headers: { authorization: 'Bearer fixture-token' },
    })
    expect(res.status).toBe(200)
    expect(res.redirects).toBe(1)
    expect(res.url).toBe(`http://127.0.0.1:${PORT_A}/echo`)
    expect(res.json<any>().headers.authorization).toBe('Bearer fixture-token')
  })

  it('stops a same-origin follow at a different origin', async () => {
    const approvals = new MemoryApprovalStore([a(), approve('http', '127.0.0.1', PORT_B)])
    const { client } = devClient({ approvals })
    const err = await failure(
      client.fetch(to(`http://127.0.0.1:${PORT_B}/echo`), { purpose: 'integration', redirect: 'same-origin' }),
    )
    expect(err.code).toBe('redirect')
    expect(seen.filter((s) => s.port === PORT_B)).toHaveLength(0)
  })

  it.each([
    ['a metadata address', 'http://169.254.169.254/latest/meta-data/', 'denied_address'],
    ['a metadata address over IPv6', 'http://[fd00:ec2::254]/latest/', 'denied_address'],
    ['an unapproved private address', 'http://192.168.50.10/admin', 'not_approved'],
    ['a destination that was never approved', `http://127.0.0.1:${PORT_B}/echo`, 'not_approved'],
    ['a file', 'file:///etc/passwd', 'denied_scheme'],
    ['an address with credentials', `http://owner:hunter2@127.0.0.1:${PORT_A}/ok`, 'credentials_in_url'],
  ])('refuses a redirect to %s', async (_label, target, expected) => {
    const { client } = devClient()
    for (const purpose of ['integration', 'icon'] as const) {
      const err = await failure(client.fetch(to(target), { purpose, approval: a(), redirect: 'validated' }))
      if (purpose === 'integration') expect(err.code).toBe(expected)
      expect(err.message).not.toContain('hunter2')
      expect(err.destination).toBe(`http://127.0.0.1:${PORT_A}`)
    }
    expect(seen.every((s) => s.url.startsWith('/redirect'))).toBe(true)
  })

  it('drops credentials when a validated redirect changes origin', async () => {
    const approvals = new MemoryApprovalStore([a(), approve('http', '127.0.0.1', PORT_B)])
    const { client } = devClient({ approvals })
    const res = await client.fetch(to(`http://127.0.0.1:${PORT_B}/echo`), {
      purpose: 'integration',
      redirect: 'validated',
      headers: {
        Authorization: 'Bearer fixture-token',
        Cookie: 'session=fixture-cookie',
        'X-Api-Key': 'fixture-key',
        Accept: 'application/json',
      },
    })
    expect(res.status).toBe(200)
    expect(res.redirects).toBe(1)
    const first = seen.find((s) => s.port === PORT_A)!
    expect(first.headers.authorization).toBe('Bearer fixture-token')
    expect(first.headers.cookie).toBe('session=fixture-cookie')
    const second = res.json<{ port: number; headers: Record<string, string> }>()
    expect(second.port).toBe(PORT_B)
    expect(second.headers.authorization).toBeUndefined()
    expect(second.headers.cookie).toBeUndefined()
    expect(second.headers['x-api-key']).toBeUndefined()
    expect(second.headers.accept).toBe('application/json')
    expect(JSON.stringify(second)).not.toContain('fixture-token')
  })

  it('does not hand credentials back after bouncing through another origin', async () => {
    const approvals = new MemoryApprovalStore([a(), approve('http', '127.0.0.1', PORT_B)])
    const { client } = devClient({ approvals })
    const back = `http://127.0.0.1:${PORT_A}/echo`
    const via = `http://127.0.0.1:${PORT_B}/redirect?to=${encodeURIComponent(back)}`
    const res = await client.fetch(to(via), {
      purpose: 'integration',
      redirect: 'validated',
      headers: { authorization: 'Bearer fixture-token' },
    })
    expect(res.redirects).toBe(2)
    expect(res.json<any>().headers.authorization).toBeUndefined()
  })

  it('gives up on a redirect loop', async () => {
    const { client } = devClient()
    const err = await failure(
      client.fetch(`http://127.0.0.1:${PORT_A}/loop`, {
        purpose: 'integration',
        approval: a(),
        redirect: 'same-origin',
      }),
    )
    expect(err.code).toBe('redirect')
    expect(seen).toHaveLength(4)
  })

  it('does not replay a write request through a redirect', async () => {
    const { client } = devClient()
    const err = await failure(
      client.fetch(to('/echo', 307), {
        purpose: 'integration',
        approval: a(),
        redirect: 'same-origin',
        method: 'POST',
        body: 'secret=fixture',
      }),
    )
    expect(err.code).toBe('redirect')
    expect(seen).toHaveLength(1)
  })
})

describe('limits', () => {
  const a = () => approve('http', '127.0.0.1', PORT_A)
  const get = (extra: Partial<OutboundRequestOptions> = {}): OutboundRequestOptions => ({
    purpose: 'integration',
    approval: a(),
    ...extra,
  })

  it('refuses a body larger than the limit, declared or not', async () => {
    const { client } = devClient()
    const declared = await failure(client.fetch(`http://127.0.0.1:${PORT_A}/big`, get({ maxBytes: 100_000 })))
    expect(declared.code).toBe('too_large')
    const streamed = await failure(client.fetch(`http://127.0.0.1:${PORT_A}/big-stream`, get({ maxBytes: 100_000 })))
    expect(streamed.code).toBe('too_large')
    const icon = await failure(
      client.fetch(`http://127.0.0.1:${PORT_A}/big-stream`, { purpose: 'icon', approval: a() }),
    )
    expect(icon.code).toBe('too_large')
  })

  it('stops a slow body at the time limit', async () => {
    const { client } = devClient()
    const started = Date.now()
    const err = await failure(client.fetch(`http://127.0.0.1:${PORT_A}/slow`, get({ timeoutMs: 300 })))
    expect(err.code).toBe('timeout')
    expect(Date.now() - started).toBeLessThan(1500)
  })

  it('stops waiting for an answer that never starts', async () => {
    const { client } = devClient()
    const started = Date.now()
    const total = await failure(client.fetch(`http://127.0.0.1:${PORT_A}/never`, get({ timeoutMs: 300 })))
    expect(total.code).toBe('timeout')
    const header = await failure(
      client.fetch(`http://127.0.0.1:${PORT_A}/never`, get({ timeoutMs: 5000, headersTimeoutMs: 300 })),
    )
    expect(header.code).toBe('timeout')
    expect(Date.now() - started).toBeLessThan(4000)
  })

  it('stops when the caller cancels', async () => {
    const { client } = devClient()
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 100)
    const err = await failure(client.fetch(`http://127.0.0.1:${PORT_A}/never`, get({ signal: controller.signal })))
    expect(err.code).toBe('aborted')
    const already = await failure(client.fetch(`http://127.0.0.1:${PORT_A}/ok`, get({ signal: AbortSignal.abort() })))
    expect(already.code).toBe('aborted')
  })

  it('reads a compressed answer and caps what it expands to', async () => {
    const { client } = devClient()
    expect((await client.fetch(`http://127.0.0.1:${PORT_A}/gzip`, get())).text()).toBe('compressed hello')
    expect((await client.fetch(`http://127.0.0.1:${PORT_A}/brotli`, get())).text()).toBe('brotli hello')
    const bomb = await failure(client.fetch(`http://127.0.0.1:${PORT_A}/gzip-bomb`, get()))
    expect(bomb.code).toBe('too_large')
    const empty = await failure(
      client.fetch(`http://127.0.0.1:${PORT_A}/gzip-empty-members`, get({ maxBytes: 50_000 })),
    )
    expect(empty.code).toBe('too_large')
    const twice = await failure(client.fetch(`http://127.0.0.1:${PORT_A}/double-gzip`, get()))
    expect(twice.code).toBe('protocol')
  })

  it('keeps to the per-host limit', async () => {
    const { client } = devClient({ maxPerHost: 2, maxConcurrent: 10 })
    const results = await Promise.all(
      Array.from({ length: 7 }, () => client.fetch(`http://127.0.0.1:${PORT_A}/hold`, get())),
    )
    expect(results.every((r) => r.status === 200)).toBe(true)
    expect(peak).toBe(2)
    expect(client.stats()).toEqual({ active: 0, queued: 0 })
  })

  it('keeps to the overall limit across hosts', async () => {
    const { client } = devClient({ maxPerHost: 4, maxConcurrent: 3 })
    const hosts = ['app.home.example', 'other.home.example', 'nas.home.example']
    const results = await Promise.all(
      Array.from({ length: 9 }, (_, i) => {
        const host = hosts[i % 3]
        return client.fetch(`http://${host}:${PORT_A}/hold`, {
          purpose: 'integration',
          approval: approve('http', host, PORT_A),
        })
      }),
    )
    expect(results).toHaveLength(9)
    expect(peak).toBe(3)
  })

  it('turns requests away when the queue is full, and frees queued requests on timeout', async () => {
    const { client } = devClient({ maxPerHost: 1, maxConcurrent: 1, maxQueue: 1 })
    const first = client.fetch(`http://127.0.0.1:${PORT_A}/hold`, get())
    const second = client.fetch(`http://127.0.0.1:${PORT_A}/hold`, get({ timeoutMs: 40 }))
    const third = await failure(client.fetch(`http://127.0.0.1:${PORT_A}/hold`, get()))
    expect(third.code).toBe('busy')
    expect((await failure(second)).code).toBe('timeout')
    expect((await first).status).toBe(200)
    expect(client.stats()).toEqual({ active: 0, queued: 0 })
  })

  it('does not retry unless asked, and then only a failed connection', async () => {
    const { client } = devClient()
    const flaky = approve('http', '127.0.0.1', PORT_FLAKY)
    flakyConnections = 0
    const once = await failure(
      client.fetch(`http://127.0.0.1:${PORT_FLAKY}/`, { purpose: 'integration', approval: flaky }),
    )
    expect(once.code).toBe('connect')
    expect(flakyConnections).toBe(1)
    flakyConnections = 0
    const res = await client.fetch(`http://127.0.0.1:${PORT_FLAKY}/`, {
      purpose: 'integration',
      approval: flaky,
      retries: 1,
    })
    expect(res.text()).toBe('second time lucky')
    expect(flakyConnections).toBe(2)
    flakyConnections = 0
    const post = await failure(
      client.fetch(`http://127.0.0.1:${PORT_FLAKY}/`, {
        purpose: 'integration',
        approval: flaky,
        retries: 2,
        method: 'POST',
        body: 'x',
      }),
    )
    expect(post.code).toBe('connect')
    expect(flakyConnections).toBe(1)
  })

  it('refuses request methods and headers it does not send', async () => {
    const { client } = devClient()
    expect((await failure(client.fetch(`http://127.0.0.1:${PORT_A}/ok`, get({ method: 'CONNECT' })))).code).toBe(
      'invalid_request',
    )
    expect((await failure(client.fetch(`http://127.0.0.1:${PORT_A}/ok`, get({ method: 'TRACE' })))).code).toBe(
      'invalid_request',
    )
    const injected = await failure(
      client.fetch(`http://127.0.0.1:${PORT_A}/ok`, get({ headers: { 'x-test': 'a\r\nx-injected: 1' } })),
    )
    expect(injected.code).toBe('invalid_request')
    expect((await failure(client.fetch(`http://127.0.0.1:${PORT_A}/ok`, { purpose: 'nonsense' as any }))).code).toBe(
      'invalid_request',
    )
    expect(seen).toHaveLength(0)
  })
})

describe('TLS', () => {
  const secure = () => approve('https', 'secure.home.example', PORT_TLS)

  it('refuses a private authority it was not given', async () => {
    const { client } = devClient()
    const err = await failure(client.fetch(`https://secure.home.example:${PORT_TLS}/ok`, probe(secure())))
    expect(err.code).toBe('tls')
    expect(seen).toHaveLength(0)
  })

  it('accepts a private authority from the CA directory, by name and by address', async () => {
    const { client } = devClient({ caDir })
    expect(client.reloadCa()).toBe(1)
    const res = await client.fetch(`https://secure.home.example:${PORT_TLS}/ok`, {
      purpose: 'integration',
      approval: secure(),
    })
    expect(res.text()).toBe('hello from the fixture')
    const byAddress = await client.fetch(
      `https://127.0.0.1:${PORT_TLS}/ok`,
      probe(approve('https', '127.0.0.1', PORT_TLS)),
    )
    expect(byAddress.status).toBe(200)
  })

  it('still checks the host name when the authority is trusted', async () => {
    const { client } = devClient({ caDir })
    const a = approve('https', 'wrong-name.home.example', PORT_TLS)
    const err = await failure(client.fetch(`https://wrong-name.home.example:${PORT_TLS}/ok`, probe(a)))
    expect(err.code).toBe('tls')
    expect(err.detail).toBe('ERR_TLS_CERT_ALTNAME_INVALID')
    expect(err.message).toContain('different host name')
    expect(seen).toHaveLength(0)
  })

  it('does not trust a different private authority', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'focus-outbound-ca2-'))
    fs.writeFileSync(path.join(dir, 'other.pem'), otherCa.certPem)
    const { client } = devClient({ caDir: dir })
    const err = await failure(client.fetch(`https://secure.home.example:${PORT_TLS}/ok`, probe(secure())))
    expect(err.code).toBe('tls')
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('refuses a self-signed certificate that is not pinned', async () => {
    const { client } = devClient({ caDir })
    const err = await failure(
      client.fetch(`https://nas.home.example:${PORT_SELF}/ok`, probe(approve('https', 'nas.home.example', PORT_SELF))),
    )
    expect(err.code).toBe('tls')
    expect(err.message).toContain('self-signed')
    expect(seen).toHaveLength(0)
  })

  it('accepts exactly the pinned certificate', async () => {
    const { client } = devClient()
    const pinned = approve('https', 'nas.home.example', PORT_SELF, { tlsPinSha256: selfSigned.sha256.toUpperCase() })
    const res = await client.fetch(`https://nas.home.example:${PORT_SELF}/ok`, {
      purpose: 'integration',
      approval: pinned,
    })
    expect(res.text()).toBe('hello from the fixture')
  })

  it('refuses a certificate that does not match the pin, before sending anything', async () => {
    const { client } = devClient({ caDir })
    const wrongPin = approve('https', 'nas.home.example', PORT_SELF, { tlsPinSha256: leaf.sha256 })
    const err = await failure(
      client.fetch(`https://nas.home.example:${PORT_SELF}/echo`, {
        purpose: 'integration',
        approval: wrongPin,
        headers: { authorization: 'Bearer fixture-token' },
      }),
    )
    expect(err.code).toBe('tls')
    expect(err.detail).toBe('PIN_MISMATCH')
    // A pin also wins over a trusted authority: the certificate is valid, but not the approved one.
    const trustedButWrong = approve('https', 'secure.home.example', PORT_TLS, { tlsPinSha256: selfSigned.sha256 })
    const err2 = await failure(client.fetch(`https://secure.home.example:${PORT_TLS}/ok`, probe(trustedButWrong)))
    expect(err2.detail).toBe('PIN_MISMATCH')
    expect(seen).toHaveLength(0)
  })

  it('reads a certificate so the owner can pin it', async () => {
    const { client } = devClient({ caDir })
    const info = await client.inspectCertificate(`https://nas.home.example:${PORT_SELF}/`, {
      purpose: 'probe',
      approval: approve('https', 'nas.home.example', PORT_SELF),
    })
    expect(info.sha256).toBe(selfSigned.sha256)
    expect(info.sha256).toBe(crypto.createHash('sha256').update(selfSigned.der).digest('hex'))
    expect(info.subject).toBe('nas-factory-default')
    expect(info.trusted).toBe(false)
    expect(info.trustProblem).toContain('self-signed')
    expect(info.names).toEqual(['not-the-name-you-use.test'])
    const good = await client.inspectCertificate(`https://secure.home.example:${PORT_TLS}/`, {
      purpose: 'probe',
      approval: secure(),
    })
    expect(good.trusted).toBe(true)
    expect(good.sha256).toBe(leaf.sha256)
    const wrongName = await client.inspectCertificate(`https://wrong-name.home.example:${PORT_TLS}/`, {
      purpose: 'probe',
      approval: approve('https', 'wrong-name.home.example', PORT_TLS),
    })
    expect(wrongName.trusted).toBe(false)
    expect(seen).toHaveLength(0)
    const refused = await failure(client.inspectCertificate('https://169.254.169.254/', { purpose: 'icon' }))
    expect(refused.code).toBe('denied_address')
    const plain = await failure(
      client.inspectCertificate(`http://127.0.0.1:${PORT_A}/`, {
        purpose: 'probe',
        approval: approve('http', '127.0.0.1', PORT_A),
      }),
    )
    expect(plain.code).toBe('invalid_request')
  })
})

describe('error text', () => {
  const SECRETS = ['hunter2', 'tok_fixture_123', 'owner:', '/private/path', 'fixture-token']

  it('never repeats credentials, paths or query strings', async () => {
    const { client } = devClient({ caDir })
    const a = approve('http', '127.0.0.1', PORT_A)
    const closed = approve('http', '127.0.0.1', PORT_CLOSED)
    const attempts: (() => Promise<unknown>)[] = [
      () => client.fetch(`http://owner:hunter2@127.0.0.1:${PORT_A}/private/path?token=tok_fixture_123`, probe(a)),
      () => client.fetch(`http://127.0.0.1:${PORT_CLOSED}/private/path?token=tok_fixture_123`, probe(closed)),
      () =>
        client.fetch(
          `http://127.0.0.1:${PORT_A}/never?token=tok_fixture_123#/private/path`,
          probe(a, { timeoutMs: 100 }),
        ),
      () =>
        client.fetch(`http://127.0.0.1:${PORT_A}/big?token=tok_fixture_123`, {
          purpose: 'integration',
          approval: a,
          maxBytes: 10,
        }),
      () => client.fetch(`http://127.0.0.1:${PORT_B}/private/path?token=tok_fixture_123`, probe(a)),
      () => client.fetch('http://169.254.169.254/private/path?token=tok_fixture_123', { purpose: 'icon' }),
      () =>
        client.fetch(`https://nas.home.example:${PORT_SELF}/private/path?token=tok_fixture_123`, {
          purpose: 'integration',
          approval: approve('https', 'nas.home.example', PORT_SELF),
          headers: { authorization: 'Bearer fixture-token' },
        }),
      () =>
        client.fetch(
          `http://missing.home.example:${PORT_A}/private/path?token=tok_fixture_123`,
          probe(approve('http', 'missing.home.example', PORT_A)),
        ),
      () => client.fetch('ftp://owner:hunter2@files.home.example/private/path', { purpose: 'icon' }),
      () => client.fetch('http://exa mple.test/private/path?token=tok_fixture_123', { purpose: 'icon' }),
    ]
    const codes: string[] = []
    for (const attempt of attempts) {
      const err = await failure(attempt())
      codes.push(err.code)
      const everything = `${err.message} | ${err.destination} | ${err.detail} | ${JSON.stringify(err)} | ${String(err)}`
      for (const secret of SECRETS) expect(everything).not.toContain(secret)
      expect(err.cause).toBeUndefined()
      expect(err.stack ?? '').not.toContain('tok_fixture_123')
    }
    expect(codes).toEqual([
      'credentials_in_url',
      'connect',
      'timeout',
      'too_large',
      'not_approved',
      'denied_address',
      'tls',
      'dns',
      'denied_scheme',
      'invalid_url',
    ])
  })

  it('names the destination by scheme, host and port only', async () => {
    const { client } = devClient()
    const err = await failure(
      client.fetch(`http://127.0.0.1:${PORT_CLOSED}/a/b?c=d`, probe(approve('http', '127.0.0.1', PORT_CLOSED))),
    )
    expect(err.destination).toBe(`http://127.0.0.1:${PORT_CLOSED}`)
    expect(err.message).toBe(`Could not connect to http://127.0.0.1:${PORT_CLOSED}.`)
    expect(err.detail).toBe('ECONNREFUSED')
  })
})
