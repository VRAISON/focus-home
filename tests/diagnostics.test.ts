// The report an owner can read or attach to a request for help: what it contains, that it names
// no host, link, address or path unless asked to, and that it never holds a secret.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { runCli } from '../server/cli.ts'
import { ENV_VARS, type EnvShows } from '../server/config.ts'
import { collectDiagnostics, formatDiagnostics, settingValue } from '../server/diagnostics.ts'
import { RecentErrors, RequestLog, redactText } from '../server/monitoring/recent.ts'
import { OutboundError } from '../server/outbound/index.ts'
import { addViewer, tmpDir } from './access-helpers.ts'
import { appEntry, claim, MINUTE, monitored, saveLayout } from './monitoring-helpers.ts'

const checked = { health: { enabled: true } }
const PRIVATE = ['home.example', 'films', 'nas.', '192.168.', 'synthetic-api-key', 'correct horse']

async function installation() {
  const m = await monitored({
    env: {
      FOCUS_ALLOWED_HOSTS: '*.home.example,192.168.50.0/24',
      FOCUS_ADMIN_PASSWORD: 'set',
      FOCUS_OBSERVER_NAME: 'FOCUS on test-box',
      PORT: '18321',
    },
  })
  const owner = await claim(m.app, m.dataDir)
  const o = m.as(owner)
  await saveLayout(m.app, owner, 'home', 'Home', [
    appEntry('films', 'https://films.home.example/library?token=abc', checked),
    appEntry('nas', 'https://192.168.50.4:8443/', checked),
    appEntry('notes', 'https://notes.home.example/'),
  ])
  await o.post('/api/targets', { destinations: ['https://films.home.example:443'] })
  await o.put('/api/integrations/nas', {
    id: 'nas',
    type: 'truenas',
    name: 'Storage at nas.home.example',
    enabled: true,
    config: { url: 'https://nas.home.example', apiKey: 'synthetic-api-key' },
  })
  m.health.start()
  // The name leads nowhere in the tests, so the approved check fails with "not found".
  await m.step(3 * MINUTE)
  await m.runner.tick()
  return { ...m, owner, o }
}

describe('GET /api/diagnostics', () => {
  it('is for the owner only', async () => {
    const s = await installation()
    const sam = await addViewer(s.app, s.owner, 'Sam', ['home'])
    expect((await s.as(sam.headers).get('/api/diagnostics')).statusCode).toBe(403)
    expect((await s.app.inject({ url: '/api/diagnostics' })).statusCode).toBe(401)
    expect((await s.app.inject({ url: '/api/diagnostics?reveal=1' })).statusCode).toBe(401)
    await s.app.close()
  })

  it('reports versions, schema, ownership, integrations, the scheduler and outbound traffic', async () => {
    const s = await installation()
    const res = await s.o.get('/api/diagnostics')
    expect(res.statusCode).toBe(200)
    const d = res.json()
    expect(d.version).toMatch(/^\d+\.\d+\.\d+/)
    expect(d.node).toMatch(/^v\d+/)
    expect(d.database).toMatchObject({ state: 'ok', integrity: 'ok' })
    expect(d.database.schemaVersion).toBe(d.database.supportedSchema)
    expect(d.ownership).toMatchObject({ state: 'owned', ownerExists: true, claimedMarker: true, viewers: 0 })
    expect(d.integrationState).toMatchObject({ total: 2, byType: { host: 1, truenas: 1 }, withStoredSecrets: 1 })
    expect(d.monitoring).toMatchObject({ approvedTargets: 1, openIncidents: 1 })
    expect(d.monitoring.lastTickAt).toBeTruthy()
    expect(d.privateAuthorities).toEqual({ files: 0 })
    const r = d.runtime
    expect(r.scheduler).toMatchObject({ running: true, healthy: true, inFlight: 0, persistenceFailures: 0 })
    expect(r.scheduler.lastTickAt).toBe('2027-03-01T08:03:00.000Z')
    expect(r.checks).toMatchObject({ byState: { down: 1 }, pendingApproval: 1 })
    expect(r.queues).toMatchObject({ active: 0, queued: 0, openIncidents: 1 })
    expect(r.queues.samples).toBeGreaterThan(1)
    expect(r.approvedTargets).toBe(1)
    expect(r.pendingDestinations).toBe(2)
    expect(r.latency).toMatchObject({ samples: 0, medianMs: null })
    expect(r.ca).toEqual({ files: 0, certificatesLoaded: 0 })
    expect(r.outbound.byPurpose.probe.failed).toBeGreaterThan(1)
    expect(r.outbound.failures.dns).toBeGreaterThan(1)
    expect(r.integrations.find((i: any) => i.type === 'truenas')).toMatchObject({
      state: expect.not.stringMatching('live'),
    })
    expect(r.recentErrors.length).toBeGreaterThan(0)
    expect(r.recentErrors.length).toBeLessThanOrEqual(50)
    expect(r.recentErrors[0]).toMatchObject({ code: 'dns' })
    expect(r.requests.total).toBeGreaterThanOrEqual(4)
    expect(r.requests.recent.length).toBeLessThanOrEqual(50)
    await s.app.close()
  })

  it('names no host, link, address, path or secret unless the owner asks, and never a secret', async () => {
    const s = await installation()
    const res = await s.o.get('/api/diagnostics')
    for (const word of [...PRIVATE, s.dataDir, 'test-box', 'token=abc', '/library'])
      expect(res.body, word).not.toContain(word)
    expect(res.json().dataDir.path).toBe('(hidden)')
    expect(res.json().runtime).not.toHaveProperty('destinations')
    // Requests are remembered by route, not by the address as typed.
    await s.o.get('/api/apps/films/history?profile=home&hours=2')
    const again = (await s.o.get('/api/diagnostics')).json()
    const line = again.runtime.requests.recent.find((x: any) => x.route === '/api/apps/:id/history')
    expect(Object.keys(line).sort()).toEqual(['at', 'method', 'ms', 'route', 'status'])
    expect(JSON.stringify(again.runtime.requests)).not.toMatch(/\?|cookie|profile=|films/)

    const shown = await s.o.get('/api/diagnostics?reveal=1')
    const d = shown.json()
    expect(d.dataDir.path).toBe(s.dataDir)
    expect(d.runtime.observer).toBe('FOCUS on test-box')
    expect(d.runtime.destinations.approved).toEqual(['https://films.home.example:443'])
    expect(d.runtime.destinations.pending.sort()).toEqual(['https://192.168.50.4:8443', 'https://nas.home.example:443'])
    expect(d.runtime.recentErrors.find((e: any) => e.destination)).toMatchObject({
      destination: 'https://films.home.example:443',
    })
    expect(d.settings.find((x: any) => x.name === 'FOCUS_ALLOWED_HOSTS').value).toContain('home.example')
    // Even then: no secret, no path or query of a link.
    for (const word of ['synthetic-api-key', 'correct horse', 'token=abc', '/library'])
      expect(shown.body).not.toContain(word)
    expect(d.settings.find((x: any) => x.name === 'FOCUS_ADMIN_PASSWORD').value).not.toBe('set')
    await s.app.close()
  })

  it('can be downloaded as a file, or read as the text the command line prints', async () => {
    const s = await installation()
    const file = await s.o.get('/api/diagnostics?download=1')
    expect(file.headers['content-disposition']).toBe('attachment; filename="focus-home-diagnostics.json"')
    expect(file.headers['content-type']).toContain('application/json')
    expect(JSON.parse(file.body).runtime.scheduler.running).toBe(true)
    expect((await s.o.get('/api/diagnostics?download=1&reveal=1')).headers['content-disposition']).toContain(
      'focus-home-diagnostics-private.json',
    )
    const text = await s.o.get('/api/diagnostics?format=text')
    expect(text.headers['content-type']).toContain('text/plain')
    expect(text.body).toMatch(/Ownership\s+owned/)
    expect(text.body).toMatch(/Integrations\s+2 switched on of 2/)
    expect(text.body).toMatch(/approved targets\s+1/)
    expect(text.body).toMatch(/scheduler\s+healthy/)
    for (const word of PRIVATE) expect(text.body, word).not.toContain(word)
    await s.app.close()
  })
})

describe('focus-admin diagnostics', () => {
  it('reads the same facts from the data directory while the server is stopped, without contacting anything', async () => {
    const s = await installation()
    const dir = s.dataDir
    await s.app.close()
    const d = collectDiagnostics({ dataDir: dir, configFile: path.join(dir, 'focus.yaml') }, {})
    expect(d.ownership).toMatchObject({ state: 'owned', ownerExists: true })
    expect(d.integrationState).toMatchObject({ total: 2, enabled: 2 })
    expect(d.monitoring).toMatchObject({ approvedTargets: 1, targetsWaitingForCertificate: 0, openIncidents: 1 })
    expect(d.monitoring?.checksByState.down).toBe(1)
    expect(d.runtime).toBeUndefined()
    const text = formatDiagnostics(d)
    expect(text).toMatch(/Health checks\s+\d+ applications/)
    expect(text).toMatch(/last tick\s+2027-03-01T08:03:00.000Z/)
    for (const word of PRIVATE) expect(JSON.stringify(d) + text, word).not.toContain(word)

    // And through the command itself.
    const cli = path.resolve(import.meta.dirname, '../server/cli.ts')
    const out = await new Promise<string>((resolve) => {
      const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('FOCUS_')))
      const child = spawn(process.execPath, ['--import', 'tsx', cli, 'diagnostics'], {
        env: { ...clean, FOCUS_DATA_DIR: dir },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let text = ''
      child.stdout.on('data', (c) => (text += c))
      child.stderr.on('data', (c) => (text += c))
      child.on('close', () => resolve(text))
    })
    expect(out).toMatch(/Ownership\s+owned/)
    expect(out).toMatch(/approved targets\s+1/)
    for (const word of PRIVATE) expect(out, word).not.toContain(word)
  }, 30_000)

  it('says plainly when the database has not had its upgrade yet', () => {
    const d = collectDiagnostics(
      { dataDir: path.join(import.meta.dirname, 'no-such-directory'), configFile: undefined },
      {},
    )
    expect(d.monitoring).toBeNull()
    expect(d.ownership.state).toBe('waiting-for-setup')
    expect(formatDiagnostics(d)).toContain('Health checks       not set up yet')
  })
})

describe('what the report counts', () => {
  const cli = async (args: string[], env: Record<string, string>) => {
    const out: string[] = []
    await runCli(args, { out: (l) => out.push(l), err: (l) => out.push(l), env })
    return out.join('\n')
  }

  it('does not count the example layout as checks: it is never contacted and gets a line of its own', async () => {
    const m = await monitored()
    const owner = await claim(m.app, m.dataDir)
    const o = m.as(owner)
    m.health.start()
    await m.step(1000)
    // A new installation: only the example layout.
    const fresh = (await o.get('/api/diagnostics')).json()
    expect(fresh.runtime.checks).toMatchObject({ total: 0, byState: {}, pendingApproval: 0 })
    expect(fresh.runtime.checks.example).toBeGreaterThan(10)
    expect(fresh.monitoring).toMatchObject({
      checks: 0,
      checksByState: {},
      exampleChecks: fresh.runtime.checks.example,
    })
    const words = (await o.get('/api/diagnostics?format=text')).body
    expect(words).toMatch(/Health checks\s+0 applications\n/)
    expect(words).toContain(`example entries   ${fresh.runtime.checks.example} (never contacted)`)

    // With a layout of real applications beside it, those are what is counted.
    await saveLayout(m.app, owner, 'home', 'Home', [
      appEntry('films', 'https://films.home.example/', checked),
      appEntry('notes', 'https://notes.home.example/'),
    ])
    await m.step(1000)
    const real = (await o.get('/api/diagnostics')).json()
    expect(real.runtime.checks).toMatchObject({ total: 2, pendingApproval: 1, example: fresh.runtime.checks.example })
    expect(Object.values(real.runtime.checks.byState as Record<string, number>).reduce((a, b) => a + b, 0)).toBe(2)
    expect(real.monitoring).toMatchObject({ checks: 2, exampleChecks: fresh.runtime.checks.example })
    await m.app.close()

    // The command line reads the same from the data directory.
    const printed = await cli(['diagnostics'], { FOCUS_DATA_DIR: m.dataDir })
    expect(printed).toMatch(/Health checks\s+2 applications/)
    expect(printed).toContain(`example entries   ${fresh.runtime.checks.example} (never contacted)`)
  })

  it('says whether saved secrets can be read with the key that is there, without showing any', async () => {
    const m = await monitored()
    const o = m.as(await claim(m.app, m.dataDir))
    const keyFile = path.join(m.dataDir, 'secrets.key')
    const report = async () => (await o.get('/api/diagnostics')).json()
    const line = async () => /Key for saved secrets: (.*)/.exec((await o.get('/api/diagnostics?format=text')).body)?.[1]

    expect((await report()).secrets).toEqual({ key: false, stored: 0, unreadable: 0 })
    expect(await line()).toBe('not made yet (it is made the first time you save a key)')

    for (const id of ['nas', 'attic'])
      await o.put(`/api/integrations/${id}`, {
        id,
        type: 'truenas',
        name: id,
        enabled: false,
        config: { url: 'https://nas.home.example', apiKey: `synthetic-api-key-${id}` },
      })
    expect(await report()).toMatchObject({ secretsKey: true, secrets: { key: true, stored: 2, unreadable: 0 } })
    expect(await line()).toBe('present')

    // The key file is gone (a copy of the data folder made without it, for example).
    const key = fs.readFileSync(keyFile, 'utf8')
    fs.renameSync(keyFile, `${keyFile}.away`)
    expect(await report()).toMatchObject({ secretsKey: false, secrets: { key: false, stored: 2, unreadable: 0 } })
    const advice =
      'Put the key file back from a copy of the data folder, or enter those keys again in Settings, Monitoring'
    expect(await line()).toBe(`missing: 2 saved keys cannot be read. ${advice}`)

    // Another key in its place: it is there, and it opens nothing.
    fs.writeFileSync(keyFile, `${'ab'.repeat(32)}\n`, { mode: 0o600 })
    expect((await report()).secrets).toEqual({ key: true, stored: 2, unreadable: 2 })
    expect(await line()).toBe(`does not match: 2 saved keys cannot be read. ${advice}`)
    expect(await cli(['diagnostics'], { FOCUS_DATA_DIR: m.dataDir })).toContain(
      `Key for saved secrets: does not match: 2 saved keys cannot be read. ${advice}`,
    )
    // A file that is not a key at all reads the same way.
    fs.writeFileSync(keyFile, 'not a key\n')
    expect((await report()).secrets).toEqual({ key: true, stored: 2, unreadable: 2 })

    // The right key back: everything reads again. No form of the report ever held a secret.
    fs.writeFileSync(keyFile, key, { mode: 0o600 })
    expect((await report()).secrets).toEqual({ key: true, stored: 2, unreadable: 0 })
    for (const url of ['/api/diagnostics', '/api/diagnostics?reveal=1', '/api/diagnostics?format=text'])
      expect((await o.get(url)).body).not.toContain('synthetic-api-key')
    expect(fs.readFileSync(keyFile, 'utf8')).toBe(key)
    await m.app.close()
  })
})

describe('the settings list in the report', () => {
  // Every variable the server reads, what the report may print for it, and a value for this test
  // that the server accepts and that can be recognised in the output. A variable added to
  // server/config.ts must be added here too, with its own decision: the first test fails until it is.
  const SETTINGS: Record<
    string,
    { shows: EnvShows; value: (dir: string) => string; marks?: (dir: string) => string[] }
  > = {
    FOCUS_DATA_DIR: { shows: 'private', value: (dir) => dir },
    FOCUS_CONFIG_FILE: { shows: 'private', value: (dir) => path.join(dir, 'layouts-marker-cfg.yaml') },
    FOCUS_WEB_DIR: { shows: 'private', value: (dir) => path.join(dir, 'marker-web-folder') },
    FOCUS_ADMIN_PASSWORD: { shows: 'secret', value: () => 'marker-old-password' },
    FOCUS_ALLOWED_HOSTS: {
      shows: 'private',
      value: () => '*.marker-hosts.home.example,192.168.77.0/24',
      marks: () => ['marker-hosts', '192.168.77'],
    },
    FOCUS_ALLOW_LOOPBACK: { shows: 'value', value: () => '1' },
    FOCUS_OBSERVER_NAME: { shows: 'private', value: () => 'Marker Cupboard Box' },
    FOCUS_TEST_RELAXED_LIMITS: { shows: 'value', value: () => '1' },
    FOCUS_PROPOSAL_DAYS: { shows: 'value', value: () => '9' },
    FOCUS_LINK_SCHEMES: { shows: 'value', value: () => 'ssh,vnc' },
    FOCUS_INSECURE_LOCAL: { shows: 'value', value: () => '1' },
    FOCUS_TRUSTED_ORIGINS: { shows: 'private', value: () => 'https://marker-origin.home.example' },
    FOCUS_TRUSTED_PROXIES: { shows: 'private', value: () => '192.168.88.0/24', marks: () => ['192.168.88'] },
    FOCUS_SESSION_IDLE_HOURS: { shows: 'value', value: () => '171' },
    FOCUS_SESSION_MAX_DAYS: { shows: 'value', value: () => '33' },
    FOCUS_SETUP_CODE_HOURS: { shows: 'value', value: () => '27' },
    FOCUS_SECURE_COOKIE: { shows: 'value', value: () => '1' },
    FOCUS_LOG: { shows: 'value', value: () => '1' },
    FOCUS_LOG_LEVEL: { shows: 'value', value: () => 'debug' },
    FOCUS_SNAPSHOT_KEEP: { shows: 'value', value: () => '13' },
    PORT: { shows: 'value', value: () => '18333' },
    HOST: { shows: 'private', value: () => '192.168.99.7' },
  }
  const envFor = (dir: string) => Object.fromEntries(Object.entries(SETTINGS).map(([name, s]) => [name, s.value(dir)]))
  /** The words that must not be in a report made without private details. */
  const sensitive = (dir: string) =>
    Object.entries(SETTINGS)
      .filter(([, s]) => s.shows !== 'value')
      .flatMap(([, s]) => s.marks?.(dir) ?? [s.value(dir)])
      .concat(dir, path.basename(dir), 'marker')
  const cli = async (args: string[], env: Record<string, string>) => {
    const out: string[] = []
    const code = await runCli(args, { out: (l) => out.push(l), err: (l) => out.push(l), env })
    return { code, out: out.join('\n') }
  }

  it('has an explicit decision for every variable the server reads, and the server agrees with it', () => {
    const known: string[] = ENV_VARS.map((v) => v.name)
    for (const v of ENV_VARS) {
      expect(
        SETTINGS[v.name],
        `${v.name} is new: decide what the report may show and add it to this test`,
      ).toBeDefined()
      expect(['value', 'private', 'secret'], v.name).toContain(v.shows)
      expect(v.shows, v.name).toBe(SETTINGS[v.name].shows)
    }
    expect(Object.keys(SETTINGS).filter((name) => !known.includes(name))).toEqual([])
    // A name that looks like a folder, a host, an address or a secret is never simply shown.
    for (const v of ENV_VARS)
      if (/DIR|FILE|PATH|HOST|ORIGIN|PROX|ADDR|URL|NAME|PASSWORD|SECRET|TOKEN|KEY/.test(v.name))
        expect(v.shows, v.name).not.toBe('value')
  })

  it('prints only "set" for folders, hosts, origins, address lists and names, in every form of the report', async () => {
    const dir = tmpDir()
    const env = envFor(dir)
    const words = sensitive(dir)
    const check = (form: string, text: string) => {
      for (const word of words) expect(text, `${form} shows "${word}"`).not.toContain(word)
      // The harmless ones are there to read.
      for (const shown of ['171', '18333', 'ssh,vnc', 'debug']) expect(text, `${form} lacks ${shown}`).toContain(shown)
    }

    const collected = collectDiagnostics({ dataDir: dir, configFile: env.FOCUS_CONFIG_FILE }, env)
    check('the collected report', JSON.stringify(collected))
    check('the text report', formatDiagnostics(collected))
    for (const [name, s] of Object.entries(SETTINGS)) {
      const line = collected.settings.find((x) => x.name === name)
      expect(line?.value, name).toBe(s.shows === 'value' ? s.value(dir) : '(set, hidden)')
    }

    const m = await monitored({ env }, dir)
    const o = m.as(await claim(m.app, m.dataDir))
    check('GET /api/diagnostics', (await o.get('/api/diagnostics')).body)
    check('the text format', (await o.get('/api/diagnostics?format=text')).body)
    check('the download', (await o.get('/api/diagnostics?download=1')).body)
    check('the text download', (await o.get('/api/diagnostics?download=1&format=text')).body)
    // Asked for, the private ones are there; the secret is not, in any case.
    const revealed = (await o.get('/api/diagnostics?reveal=1&format=text')).body
    for (const word of words.filter((w) => w !== 'marker' && w !== 'marker-old-password'))
      expect(revealed, word).toContain(word)
    expect(revealed).not.toContain('marker-old-password')
    await m.app.close()

    const printed = await cli(['diagnostics'], env)
    check('focus-admin diagnostics', printed.out)
    check('focus-admin diagnostics --json', (await cli(['diagnostics', '--json'], env)).out)
    const shown = (await cli(['diagnostics', '--show-private'], env)).out
    expect(shown).toContain(dir)
    expect(shown).toContain('marker-origin.home.example')
    expect(shown).not.toContain('marker-old-password')
  })

  it('does not print a value that is not what a harmless variable holds', () => {
    expect(settingValue('value', undefined, false)).toBe('(not set)')
    expect(settingValue('value', '168', false)).toBe('168')
    expect(settingValue('value', 'ssh,vnc', false)).toBe('ssh,vnc')
    // A folder or an address typed into the wrong variable stays in.
    for (const wrong of ['/volume1/household', 'nas.home.example', '192.168.50.4', 'https://x.test', 'Our House'])
      expect(settingValue('value', wrong, false), wrong).toBe('(set, hidden)')
    expect(settingValue('value', '/volume1/household', true)).toBe('/volume1/household')
    expect(settingValue('private', 'nas.home.example', false)).toBe('(set, hidden)')
    expect(settingValue('private', 'nas.home.example', true)).toBe('nas.home.example')
    expect(settingValue('secret', 'anything', true)).toBe('(set, hidden)')
  })
})

describe('what is remembered for diagnostics', () => {
  it('takes links, addresses, host names and paths out of messages', () => {
    const text = redactText(
      'connect ECONNREFUSED 192.168.50.4:8443 while reading https://nas.home.example/api/v2.0/pool?key=abc from /srv/focus/data (films.home.example:443, [fd00::1]:8443)',
    )
    for (const word of ['192.168', 'nas.home', 'films', 'key=abc', '/srv/focus', 'fd00'])
      expect(text, word).not.toContain(word)
    expect(text).toContain('ECONNREFUSED')
    expect(redactText('x'.repeat(5000)).length).toBeLessThanOrEqual(300)
  })

  it('keeps a bounded number of errors, folds repeats, and shows a destination only when asked', () => {
    const errors = new RecentErrors(5, () => Date.parse('2027-03-01T08:00:00Z'))
    for (let i = 0; i < 40; i++)
      errors.add(
        'probe',
        new OutboundError('connect', 'Could not connect to https://films.home.example:443.', {
          destination: 'https://films.home.example:443',
        }),
      )
    expect(errors.list()).toHaveLength(1)
    expect(errors.list()[0]).toMatchObject({ area: 'probe', code: 'connect', count: 40 })
    expect(JSON.stringify(errors.list())).not.toContain('films')
    expect(errors.list(true)[0].destination).toBe('https://films.home.example:443')
    for (let i = 0; i < 40; i++)
      errors.add('storage', Object.assign(new Error(`write ${i} failed`), { code: 'SQLITE_BUSY' }))
    expect(errors.list()).toHaveLength(5)
    expect(errors.list()[0].message).toBe('write 39 failed')
  })

  it('keeps a bounded number of request lines', () => {
    const log = new RequestLog(10)
    for (let i = 0; i < 500; i++)
      log.add({ at: 't', method: 'GET', route: '/api/status', status: i % 100 === 0 ? 500 : 200, ms: 1 })
    expect(log.list(1000)).toHaveLength(10)
    expect(log).toMatchObject({ total: 500, errors: 5 })
  })
})
