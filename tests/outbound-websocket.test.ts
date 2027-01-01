// WebSocket and JSON-RPC through the outbound client, against fixture servers on 127.0.0.1
// (ports 18128-18131). Nothing here leaves this machine.
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import type net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  createOutboundClient,
  type OutboundClientConfig,
  outboundWebSocket,
  setDefaultOutboundClient,
} from '../server/outbound/client.ts'
import { OutboundError } from '../server/outbound/errors.ts'
import { JsonRpcError, jsonRpcSession } from '../server/outbound/jsonrpc.ts'
import { type Approval, createApproval, MemoryApprovalStore } from '../server/outbound/policy.ts'
import {
  type FixtureSocket,
  type Issued,
  issueCertificate,
  serveWebSocket,
  tableResolver,
} from './outbound.fixtures.ts'

const PORT_PLAIN = 18128
const PORT_TLS = 18129
const PORT_SELF = 18130
const PORT_CLOSED = 18131

const servers: http.Server[] = []
const sockets = new Set<net.Socket>()
let upgrades: { port: number; headers: http.IncomingHttpHeaders; url: string }[] = []
let open = 0
let ca: Issued
let leaf: Issued
let selfSigned: Issued
let caDir: string

/** What the fixture does with each JSON-RPC request. */
const rpc = (socket: FixtureSocket, text: string) => {
  const req = JSON.parse(text)
  const answer = (body: object) => socket.sendText(JSON.stringify({ jsonrpc: '2.0', id: req.id, ...body }))
  switch (req.method) {
    case 'system.info':
      return answer({ result: { version: 'Fixture-27.04', hostname: 'nas.home.example' } })
    case 'echo':
      return answer({ result: req.params })
    case 'slow':
      return setTimeout(() => answer({ result: 'late' }), 250)
    case 'silent':
      return
    case 'fail':
      return answer({ error: { code: -32601, message: 'Method does not exist', data: { trace: 'x' } } })
    case 'huge':
      return answer({ result: 'x'.repeat(req.params.bytes) })
    case 'batch':
      return socket.sendText(JSON.stringify([{ jsonrpc: '2.0', id: req.id, result: 1 }]))
    case 'garbage':
      return socket.sendText('<html>not json</html>')
    case 'binary':
      return socket.sendBinary(Buffer.from([1, 2, 3]))
    case 'notify-then-answer':
      socket.sendText(JSON.stringify({ jsonrpc: '2.0', method: 'collection_update', params: { a: 1 } }))
      socket.sendText(JSON.stringify({ jsonrpc: '2.0', id: 999_999, result: 'for nobody' }))
      return answer({ result: 'after noise' })
    case 'hang-up':
      return socket.drop()
    case 'goodbye':
      return socket.close()
    default:
      return answer({ error: { code: -32601, message: 'unknown' } })
  }
}

const start = async (server: http.Server, port: number, websocket = true) => {
  server.on('connection', (s: net.Socket) => {
    sockets.add(s)
    s.on('close', () => sockets.delete(s))
  })
  if (websocket) {
    serveWebSocket(server, (socket, onText, req) => {
      upgrades.push({ port, headers: req.headers, url: req.url })
      open++
      req.socket.on('close', () => open--)
      onText((text) => rpc(socket, text))
    })
  }
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => resolve())
  })
  servers.push(server)
}

const approve = (scheme: 'http' | 'https', host: string, port: number, extra: Partial<Approval> = {}): Approval =>
  createApproval({ scheme, host, port, allowPrivate: false, allowLoopback: true, approvedBy: 'test-owner', ...extra })

const NAMES: Record<string, string[] | string[][]> = {
  'nas.home.example': ['127.0.0.1'],
  'secure.home.example': ['127.0.0.1'],
  'wrong-name.home.example': ['127.0.0.1'],
  'lan.home.example': ['192.168.50.30'],
  'rebind.home.example': [['127.0.0.1'], ['169.254.169.254']],
}

const devClient = (config: OutboundClientConfig = {}) => {
  const table = tableResolver(NAMES)
  return {
    client: createOutboundClient({ allowLoopback: true, resolver: table.resolver, caDir, ...config }),
    calls: table.calls,
  }
}

const failure = async (p: Promise<unknown>): Promise<OutboundError> => {
  try {
    await p
  } catch (err) {
    if (err instanceof OutboundError) return err
    throw new Error(`expected an OutboundError, got ${String(err)}`)
  }
  throw new Error('expected a refusal')
}

const secureUrl = `wss://secure.home.example:${PORT_TLS}/api/current`
const secure = () => approve('https', 'secure.home.example', PORT_TLS)
const settle = () => new Promise((r) => setTimeout(r, 60))

beforeAll(async () => {
  ca = issueCertificate({ subject: 'FOCUS test authority', ca: true })
  leaf = issueCertificate({ subject: 'secure.home.example', issuer: ca, dns: ['secure.home.example'] })
  selfSigned = issueCertificate({ subject: 'nas-factory-default', dns: ['not-the-name-you-use.test'] })
  caDir = fs.mkdtempSync(path.join(os.tmpdir(), 'focus-outbound-ws-ca-'))
  fs.writeFileSync(path.join(caDir, 'home-ca.pem'), ca.certPem)
  await start(
    http.createServer((_q, s) => s.end('plain page')),
    PORT_PLAIN,
  )
  await start(
    https.createServer({ key: leaf.keyPem, cert: leaf.certPem }, (_q, s) => s.end('secure page')),
    PORT_TLS,
  )
  await start(
    https.createServer({ key: selfSigned.keyPem, cert: selfSigned.certPem }, (_q, s) => s.end('nas page')),
    PORT_SELF,
  )
})

afterAll(async () => {
  setDefaultOutboundClient(null)
  for (const s of sockets) s.destroy()
  await Promise.all(servers.map((s) => new Promise((r) => s.close(() => r(null)))))
  fs.rmSync(caDir, { recursive: true, force: true })
})

beforeEach(() => {
  upgrades = []
})

describe('JSON-RPC over wss', () => {
  it('calls a method over a connection verified by the private authority', async () => {
    const { client, calls } = devClient()
    const session = await jsonRpcSession(secureUrl, { purpose: 'integration', approval: secure() }, client)
    expect(session.destination).toBe(`https://secure.home.example:${PORT_TLS}`)
    expect(session.remoteAddress).toBe('127.0.0.1')
    expect(await session.call('system.info')).toEqual({ version: 'Fixture-27.04', hostname: 'nas.home.example' })
    expect(await session.call('echo', { a: [1, 2, 3] })).toEqual({ a: [1, 2, 3] })
    expect(await session.call('echo', ['x'])).toEqual(['x'])
    expect(await Promise.all([session.call('slow'), session.call('echo', [1])])).toEqual(['late', [1]])
    expect(calls).toEqual(['secure.home.example'])
    expect(upgrades).toHaveLength(1)
    expect(upgrades[0].url).toBe('/api/current')
    expect(upgrades[0].headers.host).toBe(`secure.home.example:${PORT_TLS}`)
    expect(client.stats().active).toBe(1)
    await session.close()
    expect(session.closed).toBe(true)
    expect(client.stats()).toEqual({ active: 0, queued: 0 })
    expect((await failure(session.call('echo', [1]))).code).toBe('connect')
  })

  it('sends the headers it is given, except the ones the protocol owns', async () => {
    const { client } = devClient()
    const socket = await client.webSocket(secureUrl, {
      purpose: 'integration',
      approval: secure(),
      headers: { Authorization: 'Bearer fixture-token', 'Sec-WebSocket-Key': 'forged', Host: 'evil.test' },
    })
    expect(upgrades[0].headers.authorization).toBe('Bearer fixture-token')
    expect(upgrades[0].headers['sec-websocket-key']).not.toBe('forged')
    expect(upgrades[0].headers.host).toBe(`secure.home.example:${PORT_TLS}`)
    await socket.close()
  })

  it('reports an error from the far end without closing the session', async () => {
    const { client } = devClient()
    const session = await jsonRpcSession(secureUrl, { purpose: 'integration', approval: secure() }, client)
    const err = await session.call('fail').catch((e) => e)
    expect(err).toBeInstanceOf(JsonRpcError)
    expect(err).toMatchObject({ code: -32601, message: 'Method does not exist', data: { trace: 'x' } })
    expect(await session.call('notify-then-answer')).toBe('after noise')
    await session.close()
  })

  it('gives each call a time limit and ignores the late answer', async () => {
    const { client } = devClient()
    const session = await jsonRpcSession(
      secureUrl,
      { purpose: 'integration', approval: secure(), callTimeoutMs: 80 },
      client,
    )
    const started = Date.now()
    expect((await failure(session.call('silent'))).code).toBe('timeout')
    expect((await failure(session.call('slow'))).code).toBe('timeout')
    expect(Date.now() - started).toBeLessThan(1000)
    expect(await session.call('slow', undefined, { timeoutMs: 2000 })).toBe('late')
    await new Promise((r) => setTimeout(r, 250))
    expect(await session.call('echo', [2])).toEqual([2])
    await session.close()
  })

  it('refuses messages over the size limit in both directions', async () => {
    const { client } = devClient()
    const options = { purpose: 'integration', approval: secure(), maxMessageBytes: 4096 } as const
    const session = await jsonRpcSession(secureUrl, options, client)
    expect(await session.call('huge', { bytes: 2000 })).toHaveLength(2000)
    expect((await failure(session.call('echo', ['y'.repeat(5000)]))).code).toBe('too_large')
    expect(session.closed).toBe(false)
    expect((await failure(session.call('huge', { bytes: 100_000 }))).code).toBe('too_large')
    await settle()
    expect(session.closed).toBe(true)
    expect(client.stats().active).toBe(0)
    const big = await jsonRpcSession(secureUrl, { ...options, maxMessageBytes: 300_000 }, client)
    expect(await big.call('huge', { bytes: 200_000 })).toHaveLength(200_000)
    await big.close()
  })

  it.each([
    ['a batch', 'batch', 'protocol'],
    ['something that is not JSON', 'garbage', 'protocol'],
    ['a binary message', 'binary', 'protocol'],
    ['a dropped connection', 'hang-up', 'connect'],
    ['a closed connection', 'goodbye', 'connect'],
  ])('ends the session on %s', async (_label, method, expected) => {
    const { client } = devClient()
    const session = await jsonRpcSession(secureUrl, { purpose: 'integration', approval: secure() }, client)
    const other = session.call<any>('silent').catch((e) => e)
    expect((await failure(session.call(method))).code).toBe(expected)
    expect((await other).code).toBe(expected)
    await settle()
    expect(session.closed).toBe(true)
    expect(client.stats()).toEqual({ active: 0, queued: 0 })
    expect(open).toBe(0)
  })

  it('refuses calls that are not well formed, and too many at once', async () => {
    const { client } = devClient()
    const session = await jsonRpcSession(
      secureUrl,
      { purpose: 'integration', approval: secure(), maxPending: 2 },
      client,
    )
    expect((await failure(session.call(''))).code).toBe('invalid_request')
    expect((await failure(session.call('echo', 'text' as any))).code).toBe('invalid_request')
    const waiting = [session.call<any>('silent').catch((e) => e), session.call<any>('silent').catch((e) => e)]
    expect((await failure(session.call('echo', [1]))).code).toBe('busy')
    await session.close()
    expect((await Promise.all(waiting)).map((e) => e.code)).toEqual(['connect', 'connect'])
  })
})

describe('WebSocket policy', () => {
  it('accepts exactly the pinned certificate and refuses any other before upgrading', async () => {
    const { client } = devClient()
    const url = `wss://nas.home.example:${PORT_SELF}/api/current`
    const unpinned = await failure(
      jsonRpcSession(
        url,
        { purpose: 'integration', approval: approve('https', 'nas.home.example', PORT_SELF) },
        client,
      ),
    )
    expect(unpinned.code).toBe('tls')
    const wrong = approve('https', 'nas.home.example', PORT_SELF, { tlsPinSha256: leaf.sha256 })
    const mismatch = await failure(
      client.webSocket(url, {
        purpose: 'integration',
        approval: wrong,
        headers: { authorization: 'Bearer fixture-token' },
      }),
    )
    expect(mismatch).toMatchObject({ code: 'tls', detail: 'PIN_MISMATCH' })
    expect(upgrades).toHaveLength(0)
    const pinned = approve('https', 'nas.home.example', PORT_SELF, { tlsPinSha256: selfSigned.sha256 })
    const session = await jsonRpcSession(url, { purpose: 'integration', approval: pinned }, client)
    expect(await session.call('echo', [7])).toEqual([7])
    await session.close()
    expect(client.stats().active).toBe(0)
  })

  it('checks the certificate name and the authority', async () => {
    const { client } = devClient()
    const wrongName = await failure(
      client.webSocket(`wss://wrong-name.home.example:${PORT_TLS}/`, {
        purpose: 'integration',
        approval: approve('https', 'wrong-name.home.example', PORT_TLS),
      }),
    )
    expect(wrongName).toMatchObject({ code: 'tls', detail: 'ERR_TLS_CERT_ALTNAME_INVALID' })
    const noCa = devClient({ caDir: undefined }).client
    expect((await failure(noCa.webSocket(secureUrl, { purpose: 'integration', approval: secure() }))).code).toBe('tls')
    expect(upgrades).toHaveLength(0)
  })

  it('allows plain ws only for an approved loopback destination in development mode', async () => {
    const url = `ws://127.0.0.1:${PORT_PLAIN}/api/current`
    const local = approve('http', '127.0.0.1', PORT_PLAIN)
    const { client } = devClient()
    const session = await jsonRpcSession(url, { purpose: 'integration', approval: local }, client)
    expect(await session.call('echo', [1])).toEqual([1])
    await session.close()

    const notLoopbackApproved = approve('http', '127.0.0.1', PORT_PLAIN, { allowLoopback: false })
    expect((await failure(client.webSocket(url, { purpose: 'integration', approval: notLoopbackApproved }))).code).toBe(
      'denied_address',
    )
    const production = createOutboundClient({ resolver: tableResolver(NAMES).resolver })
    expect((await failure(production.webSocket(url, { purpose: 'integration', approval: local }))).code).toBe(
      'denied_address',
    )
    // A private LAN destination may be approved for wss, never for plain ws.
    const lan = approve('http', 'lan.home.example', 80, { allowPrivate: true, allowLoopback: false })
    expect(
      (await failure(client.webSocket('ws://lan.home.example/', { purpose: 'integration', approval: lan }))).code,
    ).toBe('denied_scheme')
    const lanDev = approve('http', 'lan.home.example', 80, { allowPrivate: true, allowLoopback: true })
    expect(
      (await failure(client.webSocket('ws://lan.home.example/', { purpose: 'integration', approval: lanDev }))).code,
    ).toBe('denied_scheme')
    expect(upgrades).toHaveLength(1)
  })

  it.each([
    ['no approval', secureUrl, null, 'not_approved'],
    ['an approval for another port', `wss://secure.home.example:${PORT_SELF}/`, 'secure', 'not_approved'],
    ['a metadata address', 'wss://169.254.169.254/', null, 'denied_address'],
    ['a metadata address over IPv6', 'wss://[fd00:ec2::254]/', null, 'denied_address'],
    ['an odd address spelling', 'wss://2130706433/', null, 'invalid_url'],
    [
      'credentials in the address',
      `wss://owner:hunter2@secure.home.example:${PORT_TLS}/`,
      'secure',
      'credentials_in_url',
    ],
    ['an http address', `https://secure.home.example:${PORT_TLS}/`, 'secure', 'denied_scheme'],
    ['a file address', 'file:///etc/passwd', null, 'denied_scheme'],
  ])('refuses %s', async (_label, url, approval, expected) => {
    const { client, calls } = devClient()
    const err = await failure(client.webSocket(url, { purpose: 'integration', approval: approval ? secure() : null }))
    expect(err.code).toBe(expected)
    expect(`${err.message} ${JSON.stringify(err)}`).not.toContain('hunter2')
    expect(calls).toHaveLength(0)
    expect(upgrades).toHaveLength(0)
  })

  it('is for integrations only', async () => {
    const { client } = devClient()
    for (const purpose of ['probe', 'icon', 'weather']) {
      const err = await failure(client.webSocket(secureUrl, { purpose: purpose as any, approval: secure() }))
      expect(err.code).toBe('invalid_request')
    }
  })

  it('connects to the address it checked and refuses a changed answer next time', async () => {
    const { client, calls } = devClient()
    const url = `ws://rebind.home.example:${PORT_PLAIN}/`
    const a = approve('http', 'rebind.home.example', PORT_PLAIN)
    const socket = await client.webSocket(url, { purpose: 'integration', approval: a })
    expect(socket.remoteAddress).toBe('127.0.0.1')
    expect(calls).toEqual(['rebind.home.example'])
    await socket.close()
    expect((await failure(client.webSocket(url, { purpose: 'integration', approval: a }))).code).toBe('denied_address')
    expect(upgrades).toHaveLength(1)
  })

  it('takes the approval from the store and works through the module-level helper', async () => {
    const approvals = new MemoryApprovalStore([secure()])
    const { client } = devClient({ approvals })
    setDefaultOutboundClient(client)
    const socket = await outboundWebSocket(secureUrl, { purpose: 'integration' })
    const got = new Promise<string>((resolve) => socket.onMessage(resolve))
    socket.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'echo', params: ['hi'] }))
    expect(JSON.parse(await got).result).toEqual(['hi'])
    await socket.close()
    expect(() => socket.send('late')).toThrow(OutboundError)
    const after = await new Promise((resolve) => socket.onClose(resolve))
    expect(after).toBeNull()
    setDefaultOutboundClient(null)
  })
})

describe('WebSocket limits', () => {
  it('reports a server that does not speak WebSocket, a closed port and a slow start', async () => {
    const { client } = devClient()
    const page = http.createServer((_q, s) => s.end('just a page'))
    await start(page, PORT_CLOSED, false)
    const a = approve('http', '127.0.0.1', PORT_CLOSED)
    const notWs = await failure(
      client.webSocket(`ws://127.0.0.1:${PORT_CLOSED}/`, { purpose: 'integration', approval: a }),
    )
    expect(notWs.code).toBe('protocol')
    // Accepts the connection and then says nothing.
    page.removeAllListeners('request')
    page.on('upgrade', () => {})
    const started = Date.now()
    const slow = await failure(
      client.webSocket(`ws://127.0.0.1:${PORT_CLOSED}/`, { purpose: 'integration', approval: a, timeoutMs: 200 }),
    )
    expect(slow.code).toBe('timeout')
    expect(Date.now() - started).toBeLessThan(1500)
    for (const s of sockets) if (s.localPort === PORT_CLOSED) s.destroy()
    await new Promise((r) => page.close(() => r(null)))
    servers.splice(servers.indexOf(page), 1)
    const closed = await failure(
      client.webSocket(`ws://127.0.0.1:${PORT_CLOSED}/?token=tok_fixture_123`, { purpose: 'integration', approval: a }),
    )
    expect(closed.code).toBe('connect')
    expect(closed.message).toBe(`Could not connect to http://127.0.0.1:${PORT_CLOSED}.`)
    expect(client.stats()).toEqual({ active: 0, queued: 0 })
  })

  it('counts an open socket against the per-host limit until it is closed', async () => {
    const { client } = devClient({ maxPerHost: 1 })
    const first = await client.webSocket(secureUrl, { purpose: 'integration', approval: secure() })
    const second = await failure(
      client.webSocket(secureUrl, { purpose: 'integration', approval: secure(), timeoutMs: 150 }),
    )
    expect(second.code).toBe('timeout')
    const third = client.webSocket(secureUrl, { purpose: 'integration', approval: secure(), timeoutMs: 2000 })
    await first.close()
    const opened = await third
    expect(opened.closed).toBe(false)
    await opened.close()
    expect(client.stats()).toEqual({ active: 0, queued: 0 })
  })

  it('closes when the caller cancels, before or after opening', async () => {
    const { client } = devClient()
    const before = await failure(
      client.webSocket(secureUrl, { purpose: 'integration', approval: secure(), signal: AbortSignal.abort() }),
    )
    expect(before.code).toBe('aborted')
    const controller = new AbortController()
    const session = await jsonRpcSession(
      secureUrl,
      { purpose: 'integration', approval: secure(), signal: controller.signal },
      client,
    )
    const waiting = session.call<any>('silent').catch((e) => e)
    controller.abort()
    expect((await waiting).code).toBe('aborted')
    expect(session.closed).toBe(true)
    expect(client.stats()).toEqual({ active: 0, queued: 0 })
  })
})
