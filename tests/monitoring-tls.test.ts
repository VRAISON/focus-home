// Certificates. A check never accepts a certificate it cannot verify. What replaced the old
// "accept any certificate" switch: the owner's own authority in <data>/ca, or a pin on the exact
// certificate the owner was shown. The servers here are on this machine, with throwaway certificates.
import fs from 'node:fs'
import https from 'node:https'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { appEntry, claim, MINUTE, monitored, onFreePort, saveLayout } from './monitoring-helpers.ts'
import { type Issued, issueCertificate } from './outbound.fixtures.ts'

const open: https.Server[] = []
afterEach(async () => {
  for (const s of open.splice(0)) {
    s.closeAllConnections()
    await new Promise((done) => s.close(done))
  }
})
async function secureService(cert: Issued) {
  const state = { connections: 0, requests: 0 }
  const { port, value: server } = await onFreePort(
    (port) =>
      new Promise<https.Server>((resolve, reject) => {
        const server = https.createServer({ key: cert.keyPem, cert: cert.certPem }, (_req, res) => {
          state.requests++
          res.end('ok')
        })
        server.on('connection', () => state.connections++)
        server.once('error', reject)
        server.listen(port, '127.0.0.1', () => resolve(server))
      }),
  )
  open.push(server)
  return { port, origin: `https://127.0.0.1:${port}`, state }
}
const checked = { health: { enabled: true } }

describe('a device with a certificate of its own making', () => {
  it('fails the check, lets the owner look at the certificate and pin it, and then only accepts that one', async () => {
    const factory = issueCertificate({ subject: 'nas-factory-default', dns: ['not-the-name-you-use.test'] })
    const svc = await secureService(factory)
    const m = await monitored()
    const owner = await claim(m.app, m.dataDir)
    const o = m.as(owner)
    const films = async () => (await o.get('/api/status?profile=home')).json().apps.films
    await saveLayout(m.app, owner, 'home', 'Home', [appEntry('films', `${svc.origin}/`, checked)])

    // Looking at a certificate needs the destination approved first: nothing is contacted before.
    const early = await o.post('/api/targets/inspect', { destination: svc.origin })
    expect(early.statusCode).toBe(409)
    expect(early.json().code).toBe('not_approved')
    expect(svc.state.connections).toBe(0)

    await o.post('/api/targets', { destinations: [svc.origin] })
    await m.step(1000)
    expect(await films()).toMatchObject({ state: 'warning', reason: 'tls' })
    expect(svc.state.requests).toBe(0) // the request was never sent over a connection that was not trusted

    const seen = await o.post('/api/targets/inspect', { destination: svc.origin })
    expect(seen.statusCode, seen.body).toBe(200)
    expect(seen.json().certificate).toMatchObject({ sha256: factory.sha256, trusted: false })
    expect(seen.json().certificate.subject).toContain('nas-factory-default')
    expect(seen.json().matchesPin).toBeNull()
    expect(svc.state.requests).toBe(0)

    // A pin that is not this certificate keeps failing.
    expect((await o.post('/api/targets/pin', { destination: svc.origin, sha256: 'ab'.repeat(32) })).statusCode).toBe(
      200,
    )
    await m.step(MINUTE)
    expect(await films()).toMatchObject({ state: 'down', reason: 'tls' })
    expect(svc.state.requests).toBe(0)
    expect(
      (await o.post('/api/targets/pin', { destination: svc.origin, sha256: 'not a fingerprint' })).statusCode,
    ).toBe(400)

    // The owner confirms the one they were shown.
    const pinned = await o.post('/api/targets/pin', { destination: svc.origin, sha256: seen.json().certificate.sha256 })
    expect(pinned.json().target).toMatchObject({ tlsPinSha256: factory.sha256, needsPin: false })
    expect((await o.post('/api/targets/inspect', { destination: svc.origin })).json().matchesPin).toBe(true)
    await o.post('/api/apps/films/check?profile=home')
    m.clock.advance(1000)
    const now = await o.post('/api/apps/films/check?profile=home')
    expect(now.json().check.state).toMatchObject({ state: 'up' })
    expect(svc.state.requests).toBe(2)
    expect(now.json().check.destination).toMatchObject({ approved: true, pinned: true })
    await m.app.close()
  })

  it('a check that accepted any certificate before waits until the owner confirms one', async () => {
    const factory = issueCertificate({ subject: 'nas-factory-default', ips: ['127.0.0.1'] })
    const svc = await secureService(factory)
    const m = await monitored()
    const owner = await claim(m.app, m.dataDir)
    const o = m.as(owner)
    await saveLayout(m.app, owner, 'home', 'Home', [appEntry('films', `${svc.origin}/`, checked)])
    // As the upgrade leaves it: approved by the owner, still marked "confirm the certificate".
    m.health.targets.approve({
      scheme: 'https',
      host: '127.0.0.1',
      port: svc.port,
      allowPrivate: true,
      needsPin: true,
      approvedBy: 'Owner',
    })
    m.ctx.refresh()
    await m.step(5 * MINUTE)
    expect((await o.get('/api/status?profile=home')).json().apps.films).toMatchObject({
      state: 'unmonitored',
      reason: 'tls',
      needs: 'certificate',
    })
    expect(svc.state.connections).toBe(0)
    const now = await o.post('/api/apps/films/check?profile=home')
    expect(now.statusCode).toBe(409)
    expect(now.json().needs).toBe('certificate')
    expect(svc.state.connections).toBe(0)

    // Looking is the one thing allowed, and sends no request.
    const seen = await o.post('/api/targets/inspect', { destination: svc.origin })
    expect(seen.json().certificate).toMatchObject({ sha256: factory.sha256, trusted: false })
    expect(seen.json().target.needsPin).toBe(true)
    expect(svc.state.requests).toBe(0)
    await o.post('/api/targets/pin', { destination: svc.origin, sha256: factory.sha256 })
    await m.step(1000)
    expect((await o.get('/api/status?profile=home')).json().apps.films).toMatchObject({ state: 'up' })
    await m.app.close()
  })
})

describe("the owner's own certificate authority", () => {
  it('is read from <data>/ca, and a certificate it signed needs no pin', async () => {
    const authority = issueCertificate({ subject: 'FOCUS test authority', ca: true })
    const leaf = issueCertificate({
      subject: 'films.home.example',
      issuer: authority,
      dns: ['films.home.example'],
      ips: ['127.0.0.1'],
    })
    const svc = await secureService(leaf)
    const m = await monitored()
    const owner = await claim(m.app, m.dataDir)
    const o = m.as(owner)
    await saveLayout(m.app, owner, 'home', 'Home', [appEntry('films', `${svc.origin}/`, checked)])
    m.health.targets.approve({
      scheme: 'https',
      host: '127.0.0.1',
      port: svc.port,
      allowPrivate: true,
      needsPin: true,
      approvedBy: 'Owner',
    })
    m.ctx.refresh()
    expect((await o.post('/api/targets/inspect', { destination: svc.origin })).json().certificate.trusted).toBe(false)

    fs.mkdirSync(path.join(m.dataDir, 'ca'), { recursive: true })
    fs.writeFileSync(path.join(m.dataDir, 'ca', 'home.pem'), authority.certPem)
    expect((await o.post('/api/targets/reload-ca')).json()).toEqual({ files: 1, certificatesLoaded: 1 })
    expect((await o.get('/api/targets')).json().privateAuthorities).toBe(1)

    // Now it verifies: looking at it says so and releases the check without a pin.
    const seen = (await o.post('/api/targets/inspect', { destination: svc.origin })).json()
    expect(seen.certificate).toMatchObject({ trusted: true, sha256: leaf.sha256 })
    expect(seen.target).toMatchObject({ needsPin: false, tlsPinSha256: null })
    await m.step(1000)
    expect((await o.get('/api/status?profile=home')).json().apps.films).toMatchObject({ state: 'up', statusCode: 200 })
    expect((await o.get('/api/diagnostics')).json()).toMatchObject({
      privateAuthorities: { files: 1 },
      runtime: { ca: { files: 1, certificatesLoaded: 1 } },
    })
    await m.app.close()
  })
})
