// The helper commands: login, test, logout, and the start-up checks.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildBridge, makeSandbox, PORTS, runCli } from './harness.ts'
import { MOCK_CREDENTIALS, type MockBackend, startMockBackend } from './mock-backend.ts'

describe('focus-mcp commands', () => {
  let mock: MockBackend
  const sandboxes: ReturnType<typeof makeSandbox>[] = []
  const sandbox = (credential?: string, env?: Record<string, string>, origin = mock.origin) => {
    const made = makeSandbox(origin, credential, env)
    sandboxes.push(made)
    return made
  }

  beforeAll(async () => {
    buildBridge()
    mock = await startMockBackend(PORTS.cliMock)
  }, 30_000)

  afterAll(async () => {
    for (const s of sandboxes) s.cleanup()
    await mock?.close()
  })

  it('login stores a piped credential in a file only the user can read, and does not echo it', async () => {
    const s = sandbox()
    const result = await runCli(s.env, ['login'], `${MOCK_CREDENTIALS.full}\n`)
    expect(result.code).toBe(0)
    expect(result.stdout + result.stderr).not.toContain(MOCK_CREDENTIALS.full)
    expect(result.stdout).toContain('Stored in')
    const stat = fs.statSync(s.credentialFile)
    expect(stat.mode & 0o777).toBe(0o600)
    expect(fs.statSync(path.dirname(s.credentialFile)).mode & 0o077).toBe(0)
    expect(fs.readFileSync(s.credentialFile, 'utf8').trim()).toBe(MOCK_CREDENTIALS.full)
    expect(fs.readdirSync(path.dirname(s.credentialFile))).toEqual(['credential'])

    // A second login replaces the first, and keeps the file private.
    expect((await runCli(s.env, ['login'], MOCK_CREDENTIALS.statusOnly)).code).toBe(0)
    expect(fs.readFileSync(s.credentialFile, 'utf8').trim()).toBe(MOCK_CREDENTIALS.statusOnly)
    expect(fs.statSync(s.credentialFile).mode & 0o777).toBe(0o600)
  })

  it('login refuses empty or malformed input and stores nothing', async () => {
    const s = sandbox()
    for (const input of ['', '\n', 'short', 'two words that are long enough to pass a length check\n']) {
      const result = await runCli(s.env, ['login'], input)
      expect(result.code).toBe(1)
      expect(fs.existsSync(s.credentialFile)).toBe(false)
    }
  })

  it('never accepts the credential as an argument', async () => {
    const s = sandbox()
    for (const args of [
      ['login', MOCK_CREDENTIALS.full],
      ['login', '--credential', MOCK_CREDENTIALS.full],
      ['serve', '--token', MOCK_CREDENTIALS.full],
    ]) {
      const result = await runCli(s.env, args)
      expect(result.code).toBe(2)
      expect(result.stdout + result.stderr).not.toContain(MOCK_CREDENTIALS.full)
      expect(fs.existsSync(s.credentialFile)).toBe(false)
    }
  })

  it('test shows the name, permissions and expiry, and no secret', async () => {
    const s = sandbox(MOCK_CREDENTIALS.catalogOnly)
    const result = await runCli(s.env, ['test'])
    expect(result.code).toBe(0)
    expect(result.stdout).toContain('Connected to FOCUS Home')
    expect(result.stdout).toContain('"Test laptop (names)"')
    expect(result.stdout).toContain('status, catalog')
    expect(result.stdout).toContain('2027-03-01T00:00:00.000Z')
    expect(result.stdout + result.stderr).not.toContain(MOCK_CREDENTIALS.catalogOnly)
    expect(result.stdout + result.stderr).not.toMatch(/fha_/)
  })

  it('test fails plainly for an expired, revoked or missing credential and an absent server', async () => {
    const expired = await runCli(sandbox(MOCK_CREDENTIALS.expired).env, ['test'])
    expect(expired.code).toBe(1)
    expect(expired.stderr).toContain('Not connected (expired)')

    const revoked = await runCli(sandbox(MOCK_CREDENTIALS.revoked).env, ['test'])
    expect(revoked.stderr).toContain('Not connected (revoked)')

    const missing = await runCli(sandbox().env, ['test'])
    expect(missing.code).toBe(1)
    expect(missing.stderr).toContain('Not connected (not_configured)')
    expect(missing.stderr).toContain('focus-mcp login')

    const absent = await runCli(sandbox(MOCK_CREDENTIALS.full, {}, `http://127.0.0.1:${PORTS.closed}`).env, ['test'])
    expect(absent.code).toBe(1)
    expect(absent.stderr).toContain('Not connected (unavailable)')
    for (const r of [expired, revoked, missing, absent]) expect(r.stdout + r.stderr).not.toMatch(/fha_/)
  })

  it('refuses a credential file that others can read, or that is a folder', async () => {
    const s = sandbox(MOCK_CREDENTIALS.full)
    for (const mode of [0o644, 0o640, 0o604]) {
      fs.chmodSync(s.credentialFile, mode)
      const result = await runCli(s.env, ['test'])
      expect(result.code).toBe(1)
      expect(result.stderr).toContain('can be read by other users')
    }
    const folder = sandbox()
    fs.mkdirSync(folder.credentialFile, { recursive: true })
    expect((await runCli(folder.env, ['test'])).code).toBe(1)
  })

  it('logout removes the stored credential and says it is not a revocation', async () => {
    const s = sandbox(MOCK_CREDENTIALS.full)
    const result = await runCli(s.env, ['logout'])
    expect(result.code).toBe(0)
    expect(fs.existsSync(s.credentialFile)).toBe(false)
    expect(result.stdout).toContain('does not revoke')
    const again = await runCli(s.env, ['logout'])
    expect(again.code).toBe(0)
    expect(again.stdout).toContain('No stored credential')
  })

  it('talks HTTPS and keeps checking the certificate', async (context) => {
    // A throwaway certificate authority of our own, made for this test only.
    const s = sandbox(MOCK_CREDENTIALS.full)
    const key = path.join(s.dir, 'key.pem')
    const cert = path.join(s.dir, 'cert.pem')
    try {
      execFileSync(
        'openssl',
        [
          'req',
          '-x509',
          '-newkey',
          'rsa:2048',
          '-nodes',
          '-days',
          '2',
          '-subj',
          '/CN=localhost',
          '-addext',
          'subjectAltName=DNS:localhost',
          '-keyout',
          key,
          '-out',
          cert,
        ],
        { stdio: 'pipe' },
      )
    } catch {
      return context.skip()
    }
    const secure = await startMockBackend(PORTS.tlsMock, {
      key: fs.readFileSync(key, 'utf8'),
      cert: fs.readFileSync(cert, 'utf8'),
    })
    try {
      expect(secure.origin).toBe(`https://localhost:${PORTS.tlsMock}`)
      const env = { ...s.env, FOCUS_URL: secure.origin, FOCUS_ALLOW_LOOPBACK_HTTP: '0' }

      // Unknown certificate: refused, and no request reaches the server.
      const untrusted = await runCli(env, ['test'])
      expect(untrusted.code).toBe(1)
      expect(untrusted.stderr).toContain('Not connected (unavailable)')
      expect(secure.requests).toHaveLength(0)

      // The same certificate, named as a trusted authority: accepted.
      const trusted = await runCli({ ...env, NODE_EXTRA_CA_CERTS: cert }, ['test'])
      expect(trusted.stderr).toBe('')
      expect(trusted.code).toBe(0)
      expect(trusted.stdout).toContain('Connected to FOCUS Home')
      expect(secure.requests).toEqual([{ method: 'GET', path: '/api/assistant/v1/whoami' }])
    } finally {
      await secure.close()
    }
  })

  it('refuses to start without a safe server address', async () => {
    const cases: [Record<string, string>, RegExp][] = [
      [{ FOCUS_URL: '' }, /FOCUS_URL is not set/],
      [{ FOCUS_URL: 'http://focus.home.example' }, /must use https/],
      [{ FOCUS_URL: 'http://192.168.1.20:8080' }, /must use https/],
      [{ FOCUS_URL: 'http://127.0.0.1:18160', FOCUS_ALLOW_LOOPBACK_HTTP: '0' }, /FOCUS_ALLOW_LOOPBACK_HTTP=1/],
      [{ FOCUS_URL: 'https://user:pw@focus.home.example' }, /user name or password/],
      [{ FOCUS_URL: 'https://focus.home.example/some/path' }, /without a path/],
      [{ FOCUS_URL: 'https://focus.home.example/?x=1' }, /query or fragment/],
      [{ FOCUS_URL: 'file:///etc/passwd' }, /must start with https/],
      [{ FOCUS_CREDENTIAL_FILE: 'relative/credential' }, /absolute path/],
      [{ FOCUS_CREDENTIAL_STORE: 'environment' }, /"file" or "keychain"/],
      [{ FOCUS_TIMEOUT_MS: '5' }, /FOCUS_TIMEOUT_MS/],
    ]
    for (const [env, message] of cases) {
      const result = await runCli({ ...sandbox(MOCK_CREDENTIALS.full).env, ...env }, [])
      expect(result.code, JSON.stringify(env)).toBe(1)
      expect(result.stderr).toMatch(message)
      expect(result.stdout).toBe('')
    }
  })

  it('prints help and version without needing any settings', async () => {
    const env = { PATH: process.env.PATH ?? '' }
    const help = await runCli(env, ['--help'])
    expect(help.code).toBe(0)
    expect(help.stdout).toContain('focus-mcp login')
    const version = await runCli(env, ['--version'])
    expect(version.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/)
  })
})
