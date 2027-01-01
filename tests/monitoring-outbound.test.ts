// One way out. Every request the server makes goes through server/outbound, which applies the
// owner's approvals, verifies certificates and refuses redirects. The first test reads the server's
// source and fails if any other file could open a connection; the rest check the callers:
// integrations, weather and launch links.
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { FIXTURE_KEY, startFixtureServer } from './fixtures/integrations/server.ts'
import { appEntry, claim, monitored, onFreePort, practiceService, saveLayout } from './monitoring-helpers.ts'

const SERVER = path.resolve(import.meta.dirname, '../server')

/** The source without comments and without the text of strings, so that words in prose do not count. */
function code(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/([^:'"`\\])\/\/.*$/gm, '$1')
}
function* sourceFiles(dir: string): Generator<string> {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) yield* sourceFiles(file)
    else if (/\.(ts|mts|js|mjs)$/.test(entry.name)) yield file
  }
}

/** A module being loaded in any of the three ways: `from 'x'`, `import('x')`, `require('x')`. */
const loads = (names: string) => new RegExp(`(from|import\\s*\\(|require\\s*\\()\\s*['"](node:)?(${names})['"]`)
const FORBIDDEN: [string, RegExp][] = [
  ['imports undici', loads('undici|ws|node-fetch|axios|got')],
  ['imports node:http, node:https or node:http2', loads('http|https|http2')],
  ['imports node:tls', loads('tls')],
  ['imports node:dgram or node:dns', loads('dgram|dns|dns/promises')],
  ['opens a socket', /\bnet\.(connect|createConnection|Socket|createServer)\b|\bcreateConnection\(/],
  ['calls fetch', /(^|[^.\w$])fetch\s*\(/m],
  ['uses WebSocket', /\bWebSocket\b/],
  ['uses XMLHttpRequest or EventSource', /\b(XMLHttpRequest|EventSource)\b/],
  ['starts another program', loads('child_process')],
]

describe('the only way out', () => {
  it('no server file outside server/outbound can open a connection', () => {
    const found: string[] = []
    let scanned = 0
    for (const file of sourceFiles(SERVER)) {
      const rel = path.relative(SERVER, file).split(path.sep).join('/')
      if (rel.startsWith('outbound/')) continue
      scanned++
      const text = code(fs.readFileSync(file, 'utf8'))
      for (const [what, pattern] of FORBIDDEN) if (pattern.test(text)) found.push(`server/${rel} ${what}`)
    }
    expect(scanned).toBeGreaterThan(30)
    expect(found).toEqual([])
  })

  it('the check itself notices each kind of call', () => {
    const samples: Record<string, string> = {
      'imports undici': "import { request } from 'undici'",
      'imports node:http, node:https or node:http2': "import https from 'node:https'",
      'imports node:tls': "const tls = await import('node:tls')",
      'opens a socket': 'const s = net.connect(443, host)',
      'calls fetch': 'const res = await fetch(url)',
      'uses WebSocket': 'const ws = new WebSocket(url)',
    }
    for (const [what, sample] of Object.entries(samples)) {
      const rule = FORBIDDEN.find(([name]) => name === what)!
      expect(rule[1].test(code(sample)), what).toBe(true)
    }
    // Going through the outbound layer, and words in comments, are fine.
    const fine = code(
      "// fetch(url) would be wrong\nconst res = await client.fetch(url, { purpose: 'icon' })\n/* WebSocket */",
    )
    for (const [what, pattern] of FORBIDDEN) expect(pattern.test(fine), what).toBe(false)
  })

  it('the old request helpers are gone', () => {
    expect(fs.existsSync(path.join(SERVER, 'net.ts'))).toBe(false)
    expect(fs.existsSync(path.join(SERVER, 'health.ts'))).toBe(false)
    for (const file of sourceFiles(SERVER)) {
      const text = code(fs.readFileSync(file, 'utf8'))
      expect(
        /rejectUnauthorized\s*:\s*false/.test(text) && !file.includes(`${path.sep}outbound${path.sep}`),
        file,
      ).toBe(false)
    }
  })
})

describe('integrations', () => {
  const truenas = (url: string) => ({
    id: 'nas',
    type: 'truenas',
    name: 'Storage',
    enabled: true,
    config: { url, apiKey: FIXTURE_KEY },
  })

  it('saving one contacts nothing and waits; it runs only after the owner approved what it contacts', async () => {
    const { port, value: device } = await onFreePort((p) => startFixtureServer(p))
    const m = await monitored()
    try {
      const owner = await claim(m.app, m.dataDir)
      const o = m.as(owner)
      const url = `http://127.0.0.1:${port}`

      const preview = (await o.post('/api/integrations/preview', truenas(url))).json()
      expect(preview.contacts).toEqual([expect.objectContaining({ destination: url, approved: false })])

      const saved = await o.put('/api/integrations/nas', truenas(url))
      expect(saved.statusCode, saved.body).toBe(200)
      expect(saved.json().instances.find((i: any) => i.id === 'nas').contacts[0]).toMatchObject({ approved: false })
      await m.runner.tick()
      await m.runner.tick()
      const waiting = (await o.get('/api/metrics')).json().integrations.find((i: any) => i.id === 'nas')
      expect(waiting.state).not.toBe('live')
      expect(waiting.error).toContain('Waiting for your approval')
      expect((await o.get('/api/targets')).json().pending[0]).toMatchObject({
        destination: url,
        usedBy: [{ kind: 'integration', id: 'nas', name: 'Storage', type: 'truenas' }],
      })
      // "Test" contacts nothing either until it is approved.
      const test = await o.post('/api/integrations/test', truenas(url))
      expect(test.statusCode).toBe(409)
      expect(test.json()).toMatchObject({ code: 'not_approved', contacts: [{ destination: url, approved: false }] })
      expect(device.seen).toEqual([])

      // Saving with the approval the owner was shown.
      const approved = await o.put('/api/integrations/nas', { ...truenas(url), approve: true })
      expect(approved.json().instances.find((i: any) => i.id === 'nas').contacts[0]).toMatchObject({ approved: true })
      expect((await o.get('/api/targets')).json().targets[0]).toMatchObject({ destination: url, approvedBy: 'Owner' })
      await m.runner.tick()
      const live = (await o.get('/api/metrics')).json().integrations.find((i: any) => i.id === 'nas')
      expect(live).toMatchObject({ state: 'live' })
      expect(live.metrics.find((x: any) => x.key === 'pools.count').value).toBeGreaterThan(0)
      expect(device.seen.length).toBeGreaterThan(0)
      expect(m.health.client.outboundStats().byPurpose.integration.ok).toBeGreaterThan(0)

      // Revoking the destination stops it at the next poll.
      await o.post('/api/targets/revoke', { destination: url })
      const before = device.seen.length
      m.runner.wake()
      await o.put('/api/integrations/nas', { ...truenas(url), name: 'Storage box' })
      await m.runner.tick()
      expect(device.seen).toHaveLength(before)
      expect((await o.get('/api/metrics')).json().integrations.find((i: any) => i.id === 'nas').state).not.toBe('live')
    } finally {
      await m.app.close()
      await device.close()
    }
  })
})

describe('weather', () => {
  it('is off until the owner switches it on, and then asks only the weather service', async () => {
    const m = await monitored()
    const owner = await claim(m.app, m.dataDir)
    const o = m.as(owner)
    expect((await o.get('/api/state')).json().profile.settings.weather.enabled).toBe(false)
    expect((await o.get('/api/weather')).statusCode).toBe(204)
    // A position alone is not a switch.
    await saveLayout(m.app, owner, 'home', 'Home', [], (p) => {
      p.settings.weather = { enabled: false, label: 'Home', latitude: 51.4779, longitude: -0.0015, unit: 'C' }
    })
    expect((await o.get('/api/weather?profile=home')).statusCode).toBe(204)
    expect(m.lookups).toEqual([])

    await saveLayout(m.app, owner, 'home', 'Home', [], (p) => {
      p.settings.weather = { enabled: true, label: 'Home', latitude: 51.4779, longitude: -0.0015, unit: 'C' }
    })
    // Here the name leads nowhere, so there is no forecast; what matters is who was asked.
    expect((await o.get('/api/weather?profile=home')).statusCode).toBe(204)
    expect(m.lookups).toEqual(['api.open-meteo.com'])
    expect(m.health.client.outboundStats().byPurpose.weather).toBeTruthy()
    await m.app.close()
  })
})

describe('launch links', () => {
  it('a link that could run code is refused as written, and saving contacts nothing', async () => {
    const svc = await practiceService()
    const m = await monitored()
    const owner = await claim(m.app, m.dataDir)
    const o = m.as(owner)
    const state = (await o.get('/api/state?profile=home')).json().profile
    for (const url of [
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'file:///etc/passwd',
      'https://sam:hunter2@files.home.example/',
    ]) {
      const res = await o.put('/api/profiles/home', { ...state, apps: [appEntry('bad', url)] })
      expect(res.statusCode, url).toBe(400)
      expect(res.json().code).toBe('invalid_link')
      expect(res.json().links[0]).toMatchObject({ appId: 'bad' })
      expect(res.body).not.toContain('hunter2')
    }
    const ok = await o.put('/api/profiles/home', {
      ...state,
      apps: [appEntry('films', `${svc.origin}/`), appEntry('empty', ''), appEntry('router', 'http://192.168.1.1/')],
    })
    expect(ok.statusCode, ok.body).toBe(200)
    expect(svc.seen).toEqual([])
    expect(m.lookups).toEqual([])
    await m.app.close()
  })

  it('an unsafe link stored by an older version is withheld, explained, and not lost on the next save', async () => {
    const m = await monitored()
    const owner = await claim(m.app, m.dataDir)
    const o = m.as(owner)
    const old = 'javascript:alert(document.cookie)'
    const p = m.store.getProfile('home')!
    m.store.saveProfile({ ...p, apps: [appEntry('old', old), appEntry('films', 'https://films.home.example/')] })

    const seen = (await o.get('/api/state?profile=home')).json().profile
    const entry = seen.apps.find((a: any) => a.id === 'old')
    expect(entry.url).toBe('')
    expect(entry.linkProblem).toBeTruthy()
    expect(entry.withheldLink).toBe(old)
    expect(seen.apps.find((a: any) => a.id === 'films')).not.toHaveProperty('linkProblem')

    // The interface saves the layout back after an unrelated change.
    const saved = await o.put('/api/profiles/home', { ...seen, name: 'Home again' })
    expect(saved.statusCode, saved.body).toBe(200)
    const stored = m.store.getProfile('home')!.apps.find((a) => a.id === 'old')!
    expect(stored.url).toBe(old)
    expect(stored).not.toHaveProperty('linkProblem')
    expect(stored).not.toHaveProperty('withheldLink')
    // Correcting it works, and so does clearing it on purpose.
    const fixed = {
      ...seen,
      apps: seen.apps.map((a: any) =>
        a.id === 'old' ? { ...a, url: 'https://old.home.example/', linkProblem: undefined } : a,
      ),
    }
    expect((await o.put('/api/profiles/home', fixed)).statusCode).toBe(200)
    expect(m.store.getProfile('home')!.apps.find((a) => a.id === 'old')!.url).toBe('https://old.home.example/')
    await m.app.close()
  })
})
