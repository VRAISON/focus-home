// Runs scripts/smoke-integrations.mjs as an operator would, but only ever against the practice
// device in tests/fixtures/integrations/server.ts on 127.0.0.1 (ports 18180 to 18199). This also
// exercises both providers over real HTTP: real status codes, real broken bodies, a real refused
// connection and a real timeout.
import { spawn } from 'node:child_process'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  FIXTURE_HOSTNAME,
  FIXTURE_KEY,
  FIXTURE_USER,
  type Mode,
  startFixtureServer,
} from './fixtures/integrations/server.ts'

const SCRIPT = path.resolve(import.meta.dirname, '../scripts/smoke-integrations.mjs')
const CONSENT = '--i-understand-this-contacts-my-device'
// Each test starts one or more Node processes. On a busy machine a start can take seconds, so the
// default 5 second limit per test measured the machine, not the script. Nothing asserted depends on time
// except the one deliberate time-out test, which sets its own request limit.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 30_000 })

let nextPort = 18180
const open: { close: () => Promise<void> }[] = []
afterEach(async () => {
  for (const s of open.splice(0)) await s.close()
})

async function device(mode: Mode = 'ok') {
  // Take a free port in this area's range (18180 to 18198; 18199 stays closed for the "nothing is
  // listening" test). Ports are given back after each test and used again, and a port another run of
  // this file holds at the moment is passed over, so two runs side by side cannot fail each other.
  for (let attempt = 0; attempt < 19 * 200; attempt++) {
    const port = 18180 + ((nextPort++ - 18180) % 19)
    try {
      const server = await startFixtureServer(port, mode)
      open.push(server)
      return { url: `http://127.0.0.1:${port}`, port, seen: server.seen }
    } catch (err: any) {
      if (err?.code !== 'EADDRINUSE') throw err
      // Every port taken for the moment: wait for one to be given back.
      if (attempt % 19 === 18) await new Promise((r) => setTimeout(r, 100))
    }
  }
  throw new Error('No free port in 18180 to 18198')
}

function run(args: string[], env: Record<string, string> = {}) {
  return new Promise<{ code: number | null; stdout: string; stderr: string; all: string }>((resolve) => {
    const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('FOCUS_')))
    const child = spawn(process.execPath, [SCRIPT, ...args], {
      env: { ...clean, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => (stdout += d))
    child.stderr.on('data', (d) => (stderr += d))
    child.on('close', (code) => resolve({ code, stdout, stderr, all: stdout + stderr }))
  })
}
const env = (url: string, extra: Record<string, string> = {}) => ({
  FOCUS_SMOKE_URL: url,
  FOCUS_SMOKE_API_KEY: FIXTURE_KEY,
  ...extra,
})

describe('smoke test: safeguards', () => {
  it('contacts nothing without the explicit flag', async () => {
    const d = await device()
    const r = await run(['--provider', 'truenas'], env(d.url))
    expect(r.code).toBe(2)
    expect(r.stderr).toContain('Nothing was contacted')
    expect(r.stderr).toContain(CONSENT)
    expect(d.seen).toEqual([])
  })

  it('refuses an address or key given as an argument, without repeating it', async () => {
    const d = await device()
    const r = await run(['--provider', 'truenas', CONSENT, d.url, 'typed-secret-key'], env(d.url))
    expect(r.code).toBe(2)
    expect(r.all).not.toContain('typed-secret-key')
    expect(r.all).not.toContain(d.url)
    expect(r.all).toContain('never given as arguments')
    expect(d.seen).toEqual([])
  })

  it('needs a known provider, and says so when there is no terminal to ask on', async () => {
    expect((await run([CONSENT])).code).toBe(2)
    expect((await run(['--provider', 'portainer', CONSENT])).code).toBe(2)
    const r = await run(['--provider', 'unifi', CONSENT])
    expect(r.code).toBe(2)
    expect(r.stderr).toContain('no terminal to ask on')
  })

  it('refuses an address with a user name or password in it', async () => {
    const r = await run(['--provider', 'truenas', CONSENT], env('https://admin:hunter2@nas.home.example'))
    expect(r.code).toBe(2)
    expect(r.all).not.toContain('hunter2')
  })
})

describe('smoke test: TrueNAS against the practice device', () => {
  it('prints keys, presence and version, with address, key and values left out', async () => {
    const d = await device()
    const r = await run(['--provider', 'truenas', CONSENT], env(d.url))
    expect(r.stderr).toBe('')
    expect(r.code).toBe(0)
    expect(r.stdout).toContain('Result: OK (7 of 7 figures present)')
    expect(r.stdout).toContain('Detected version: 25.10.1')
    for (const key of ['storage', 'storage.free', 'pools.count', 'pools.unhealthy', 'load', 'uptime', 'apps.running']) {
      expect(r.stdout).toMatch(new RegExp(`^  ${key.replace('.', '\\.')}\\s+present$`, 'm'))
    }
    expect(r.all).not.toContain(FIXTURE_KEY)
    expect(r.all).not.toContain('127.0.0.1')
    expect(r.all).not.toContain(String(d.port))
    expect(r.all).not.toContain(FIXTURE_HOSTNAME)
    expect(r.stdout).not.toContain('1047846') // the uptime value
    // It asks first, without the key, whether the system has the WebSocket API. This one does not.
    expect(d.seen.sort()).toEqual([
      'GET /api/v2.0/app',
      'GET /api/v2.0/pool',
      'GET /api/v2.0/system/info',
      'GET /api/versions',
    ])
  })

  it('shows values and the address only with --show-values, and still never the key', async () => {
    const d = await device()
    const r = await run(['--provider=truenas', CONSENT, '--show-values'], env(d.url))
    expect(r.code).toBe(0)
    expect(r.stdout).toContain(`Address: ${d.url}`)
    expect(r.stdout).toMatch(/storage\s+present {2}75 %/)
    expect(r.stdout).toMatch(/uptime\s+present {2}1047846 s/)
    expect(r.all).not.toContain(FIXTURE_KEY)
  })

  it('marks missing figures as MISSING instead of printing a number', async () => {
    const d = await device('sparse')
    const r = await run(['--provider', 'truenas', CONSENT, '--show-values'], env(d.url))
    expect(r.code).toBe(0)
    expect(r.stdout).toContain('Result: OK (1 of 7 figures present)')
    expect(r.stdout).toMatch(/^ {2}storage\s+MISSING$/m)
    expect(r.stdout).toMatch(/^ {2}apps\.running\s+MISSING$/m)
  })

  it('reports a key that is not accepted', async () => {
    const d = await device()
    const r = await run(['--provider', 'truenas', CONSENT], { ...env(d.url), FOCUS_SMOKE_API_KEY: 'wrong-key-value' })
    expect(r.code).toBe(1)
    expect(r.stdout).toContain('Result: FAILED')
    expect(r.stdout).toContain('Kind: auth')
    expect(r.stdout).toContain('TrueNAS did not accept the key')
    expect(r.all).not.toContain('wrong-key-value')
  })

  it('reports a device that is not there, a body that is not JSON, a redirect and an unsupported version', async () => {
    const off = await run(['--provider', 'truenas', CONSENT], env('http://127.0.0.1:18199'))
    expect(off.stdout).toContain('Kind: offline')
    expect(off.all).not.toContain('18199')

    const html = await run(['--provider', 'truenas', CONSENT], env((await device('html')).url))
    expect(html.stdout).toContain('Kind: shape')

    const moved = await device('redirect')
    const redirect = await run(['--provider', 'truenas', CONSENT], env(moved.url))
    expect(redirect.stdout).toContain('redirect')
    // The redirect was not followed: nothing was asked after it.
    expect(moved.seen).toEqual(['GET /api/versions', 'GET /api/v2.0/system/info'])

    const gone = await run(['--provider', 'truenas', CONSENT], env((await device('gone')).url))
    expect(gone.code).toBe(1)
    expect(gone.stdout).toContain('Kind: version')
    expect(gone.stdout).toContain('Detected version: not detected')
  })

  it('reports a device that does not answer in time', async () => {
    const d = await device('slow')
    const r = await run(['--provider', 'truenas', CONSENT], env(d.url, { FOCUS_SMOKE_TIMEOUT_MS: '300' }))
    expect(r.code).toBe(1)
    expect(r.stdout).toContain('Kind: timeout')
  })

  it('refuses plain http to anything but this machine, before sending the key', async () => {
    const r = await run(['--provider', 'truenas', CONSENT], env('http://nas.home.example'))
    expect(r.code).toBe(1)
    expect(r.stdout).toContain('Kind: setup')
    expect(r.stdout).toContain('Requests made: 0')
    expect(r.all).not.toContain('nas.home.example')
  })
})

describe('smoke test: TrueNAS 27 and later over JSON-RPC, against the practice device', () => {
  it('signs in with the user name and reads everything over one WebSocket connection', async () => {
    const d = await device('rpc')
    const r = await run(['--provider', 'truenas', CONSENT], env(d.url, { FOCUS_SMOKE_USERNAME: FIXTURE_USER }))
    expect(r.stderr).toBe('')
    expect(r.code).toBe(0)
    expect(r.stdout).toContain('Result: OK (7 of 7 figures present)')
    expect(r.stdout).toContain('Detected version: 27.0.0')
    expect(r.stdout).toContain('JSON-RPC over WebSocket')
    expect(d.seen).toEqual([
      'GET /api/versions',
      'WS /api/current',
      'RPC auth.login_ex',
      'RPC system.info',
      'RPC pool.query',
      'RPC app.query',
    ])
    for (const word of [FIXTURE_KEY, FIXTURE_USER, '127.0.0.1', String(d.port), FIXTURE_HOSTNAME])
      expect(r.all).not.toContain(word)
  })

  it('works on 27 without a user name, through the older sign-in', async () => {
    const d = await device('rpc')
    const r = await run(['--provider', 'truenas', CONSENT, '--show-values'], env(d.url))
    expect(r.code).toBe(0)
    expect(r.stdout).toMatch(/storage\s+present {2}75 %/)
    expect(d.seen).toContain('RPC auth.login_with_api_key')
    expect(d.seen).not.toContain('RPC auth.login_ex')
  })

  it('says that a user name is needed where the older sign-in is gone, and reports a refused key', async () => {
    const newer = await device('rpc28')
    const needs = await run(['--provider', 'truenas', CONSENT], env(newer.url))
    expect(needs.code).toBe(1)
    expect(needs.stdout).toContain('Kind: setup')
    expect(needs.stdout).toContain('User name')

    const named = await run(['--provider', 'truenas', CONSENT], env(newer.url, { FOCUS_SMOKE_USERNAME: FIXTURE_USER }))
    expect(named.stdout).toContain('Result: OK (7 of 7 figures present)')

    const d = await device('rpc')
    const bad = await run(['--provider', 'truenas', CONSENT], {
      ...env(d.url, { FOCUS_SMOKE_USERNAME: FIXTURE_USER }),
      FOCUS_SMOKE_API_KEY: 'wrong-key-value',
    })
    expect(bad.code).toBe(1)
    expect(bad.stdout).toContain('Kind: auth')
    expect(bad.all).not.toContain('wrong-key-value')
  })
})

describe('smoke test: UniFi against the practice device', () => {
  it('prints keys, presence and version', async () => {
    const d = await device()
    const r = await run(['--provider', 'unifi', CONSENT], env(d.url))
    expect(r.stderr).toBe('')
    expect(r.code).toBe(0)
    expect(r.stdout).toContain('Result: OK (5 of 5 figures present)')
    expect(r.stdout).toContain('Detected version: 11.1.69')
    expect(r.all).not.toContain(FIXTURE_KEY)
    expect(r.stdout).not.toContain('48500000')
    expect(d.seen.every((s) => s.startsWith('GET /proxy/network/integration/v1/'))).toBe(true)
    expect(d.seen).toHaveLength(5)
  })

  it('shows values with --show-values and handles a site without a gateway', async () => {
    const full = await run(['--provider', 'unifi', CONSENT, '--show-values'], env((await device()).url))
    expect(full.stdout).toMatch(/uplink\.rx\s+present {2}48500000 bps/)
    const sparse = await run(['--provider', 'unifi', CONSENT, '--show-values'], env((await device('sparse')).url))
    expect(sparse.code).toBe(0)
    expect(sparse.stdout).toMatch(/^ {2}uplink\.rx\s+MISSING$/m)
    expect(sparse.stdout).toMatch(/^ {2}clients\.count\s+MISSING$/m)
    expect(sparse.stdout).toMatch(/devices\.online\s+present {2}2/)
  })

  it('reports a wrong site name, a refused key and a console without the official API', async () => {
    const d = await device()
    const wrongSite = await run(['--provider', 'unifi', CONSENT], env(d.url, { FOCUS_SMOKE_SITE: 'Attic' }))
    expect(wrongSite.stdout).toContain('Kind: setup')
    const badKey = await run(['--provider', 'unifi', CONSENT], {
      ...env(d.url),
      FOCUS_SMOKE_API_KEY: 'wrong-key-value',
    })
    expect(badKey.stdout).toContain('Kind: auth')
    const gone = await run(['--provider', 'unifi', CONSENT], env((await device('gone')).url))
    expect(gone.stdout).toContain('Kind: version')
  })
})
