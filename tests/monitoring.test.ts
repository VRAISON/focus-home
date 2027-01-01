// Health checks from end to end, through the real HTTP API: what is contacted and when, the
// states a check goes through, and what survives a restart. The clock only moves when the test
// moves it; the requests are real ones to a practice service on this machine.
import { describe, expect, it } from 'vitest'
import { addViewer, H } from './access-helpers.ts'
import { appEntry, claim, MINUTE, monitored, practiceService, saveLayout } from './monitoring-helpers.ts'

const checked = { health: { enabled: true } }

describe('what is contacted', () => {
  it('saving or importing a link contacts nothing, and a check that is not approved is never run', async () => {
    const svc = await practiceService()
    const m = await monitored()
    const owner = await claim(m.app, m.dataDir)
    const o = m.as(owner)
    m.health.start()

    // A plain link, a link with a check switched on, and a name that would need a lookup.
    await saveLayout(m.app, owner, 'home', 'Home', [
      appEntry('plain', `${svc.origin}/plain`),
      appEntry('films', `${svc.origin}/films`, checked),
      appEntry('named', 'https://films.home.example/', checked),
    ])
    const parsed = await o.post('/api/import/parse', {
      kind: 'auto',
      filename: 'bookmarks.html',
      content: `<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><DT><A HREF="${svc.origin}/imported">Imported</A></DL>`,
    })
    expect(parsed.statusCode).toBe(200)
    const config = await o.post('/api/import/config', {
      content: `version: 1\nprofiles:\n  - id: extra\n    name: Extra\n    apps:\n      - id: wiki\n        name: Wiki\n        url: ${svc.origin}/wiki\n        categoryId: media\n        health:\n          enabled: true\n`,
    })
    expect(config.statusCode, config.body).toBe(200)

    // Time passes, the scheduler runs, the page is read: still nothing leaves.
    for (let i = 0; i < 10; i++) await m.step(MINUTE)
    const status = (await o.get('/api/status?profile=home')).json()
    expect(status.apps.films).toMatchObject({ state: 'unmonitored', reason: 'not_approved', needs: 'approval' })
    expect(status.apps.named).toMatchObject({ state: 'unmonitored', reason: 'not_approved', needs: 'approval' })
    expect(status.apps.plain).toMatchObject({ state: 'unmonitored', reason: null, needs: null })
    expect(status.summary).toMatchObject({ overall: 'unknown', total: 3, monitored: 0, unmonitored: 3 })
    expect((await o.get('/api/state?profile=home')).statusCode).toBe(200)

    expect(svc.seen).toEqual([])
    expect(m.lookups).toEqual([])
    expect(m.health.client.outboundStats()).toMatchObject({ total: 0, byPurpose: {} })

    // "Check now" on a check that is not approved contacts nothing either, and says so.
    const now = await o.post('/api/apps/films/check?profile=home')
    expect(now.statusCode).toBe(409)
    expect(now.json()).toMatchObject({ code: 'not_monitored', needs: 'approval' })
    expect(svc.seen).toEqual([])
    await m.app.close()
  })

  it('shows exactly what approving would contact, and approving itself contacts nothing', async () => {
    const svc = await practiceService()
    const m = await monitored()
    const owner = await claim(m.app, m.dataDir)
    const o = m.as(owner)
    await saveLayout(m.app, owner, 'home', 'Home', [
      appEntry('films', `${svc.origin}/films`, checked),
      appEntry('music', `${svc.origin}/music`, checked),
      appEntry('cloud', 'http://169.254.169.254/latest', checked),
    ])
    const list = (await o.get('/api/targets')).json()
    expect(list.targets).toEqual([])
    expect(list.pending.map((p: any) => [p.destination, p.canBeApproved, p.usedBy.map((u: any) => u.appName)])).toEqual(
      [
        [`http://127.0.0.1:${svc.port}`, true, ['Films', 'Music']],
        ['http://169.254.169.254:80', false, ['Cloud']],
      ],
    )
    const preview = (await o.post('/api/targets/preview', { url: `${svc.origin}/films?token=abc` })).json()
    expect(preview.destinations).toHaveLength(1)
    expect(preview.destinations[0]).toMatchObject({
      destination: `http://127.0.0.1:${svc.port}`,
      approved: false,
      canBeApproved: true,
    })
    expect(preview.destinations[0].says).toContain(`FOCUS on test-box will contact http://127.0.0.1:${svc.port}`)
    expect(JSON.stringify(preview)).not.toContain('token')

    // An address that is never contacted cannot be approved, and the check says why.
    const refused = await o.post('/api/targets', { destinations: ['http://169.254.169.254:80'] })
    expect(refused.statusCode).toBe(400)
    expect(refused.json().code).toBe('denied_address')
    expect((await o.get('/api/status?profile=home')).json().apps.cloud).toMatchObject({
      state: 'unmonitored',
      reason: 'blocked',
      needs: null,
    })

    const approved = await o.post('/api/targets', { destinations: [`http://127.0.0.1:${svc.port}`] })
    expect(approved.statusCode, approved.body).toBe(200)
    expect(approved.json().approved[0]).toMatchObject({ host: '127.0.0.1', port: svc.port, approvedBy: 'Owner' })
    expect(approved.json().pending.map((p: any) => p.destination)).toEqual(['http://169.254.169.254:80'])
    expect(svc.seen).toEqual([])

    // From the next pass on, both checks on that destination run; nothing else does.
    await m.step(1000)
    expect(svc.seen.sort()).toEqual(['GET /films', 'GET /music'])
    const status = (await o.get('/api/status?profile=home')).json()
    expect(status.apps.films).toMatchObject({
      state: 'up',
      statusCode: 200,
      observer: 'FOCUS on test-box',
    })
    expect(status.summary).toMatchObject({ total: 3, monitored: 2, up: 2, unmonitored: 1 })

    // Revoking stops them at once.
    const revoked = await o.post('/api/targets/revoke', { destination: `http://127.0.0.1:${svc.port}` })
    expect(revoked.statusCode).toBe(200)
    const before = svc.seen.length
    for (let i = 0; i < 5; i++) await m.step(MINUTE)
    expect(svc.seen).toHaveLength(before)
    expect((await o.get('/api/status?profile=home')).json().apps.films).toMatchObject({
      state: 'unmonitored',
      reason: 'not_approved',
    })
    await m.app.close()
  })
})

describe('the states of a check', () => {
  it('goes up, warning, down, stays down through one good answer, recovers, and reports each step', async () => {
    const svc = await practiceService()
    const m = await monitored()
    const owner = await claim(m.app, m.dataDir)
    const o = m.as(owner)
    m.health.start()
    await saveLayout(m.app, owner, 'home', 'Home', [appEntry('films', `${svc.origin}/health`, checked)])
    const films = async () => (await o.get('/api/status?profile=home')).json().apps.films
    const summary = async () => (await o.get('/api/status?profile=home')).json().summary

    expect(await films()).toMatchObject({ state: 'unmonitored', needs: 'approval' })
    await o.post('/api/targets', { destinations: [svc.origin] })
    expect(await films()).toMatchObject({ state: 'checking', lastCheckedAt: null })
    expect(svc.seen).toEqual([])

    await m.step(1000)
    expect(await films()).toMatchObject({ state: 'up', reason: null, lastOkAt: '2027-03-01T08:00:01.000Z' })
    expect(await summary()).toMatchObject({ overall: 'ok', up: 1, schedulerHealthy: true })

    // One failure is a warning, not an outage.
    svc.state.status = 503
    await m.step(MINUTE)
    expect(await films()).toMatchObject({ state: 'warning', reason: 'unexpected_status', statusCode: 503 })
    expect(await summary()).toMatchObject({ overall: 'attention', warning: 1, affected: 1 })
    expect((await o.get('/api/health/changes')).json().currentIncidents).toEqual([])

    // The second in a row is an outage, which began at the first failure.
    await m.step(MINUTE)
    const down = await films()
    expect(down).toMatchObject({ state: 'down', incidentStartedAt: '2027-03-01T08:01:01.000Z' })
    expect(await summary()).toMatchObject({ overall: 'attention', down: 1 })
    let changes = (await o.get('/api/health/changes')).json()
    expect(changes.currentIncidents).toHaveLength(1)
    expect(changes.currentIncidents[0]).toMatchObject({ appId: 'films', recoveredAt: null })
    expect(changes.names['home:films'] ?? Object.values(changes.names)[0]).toEqual({ app: 'Films', layout: 'Home' })

    // One good answer is not yet a recovery.
    svc.state.status = 200
    await o.post('/api/apps/films/check?profile=home')
    expect(await films()).toMatchObject({ state: 'down' })
    expect((await o.get('/api/health/changes')).json().recoveries).toEqual([])

    // The second is.
    m.clock.advance(30_000)
    const again = await o.post('/api/apps/films/check?profile=home')
    expect(again.statusCode).toBe(200)
    expect(again.json().check.state).toMatchObject({ state: 'up' })
    expect(await films()).toMatchObject({ state: 'up', incidentStartedAt: null })
    changes = (await o.get('/api/health/changes')).json()
    expect(changes.currentIncidents).toEqual([])
    expect(changes.recoveries).toHaveLength(1)
    expect(changes.recoveries[0].downtimeMs).toBeGreaterThan(0)
    expect(changes.events.map((e: any) => e.type)).toEqual(expect.arrayContaining(['warning', 'down', 'recovered']))
    expect(changes.unread).toBe(changes.events.length)

    const history = (await o.get('/api/apps/films/history?profile=home')).json()
    expect(history.history.samples.map((s: any) => s.ok)).toEqual([true, false, false, true, true])
    expect(history.incidents).toHaveLength(1)
    expect(history.events[0].type).toBe('recovered')
    expect(history.state.state).toBe('up')
    // Only the five requests above ever reached the service.
    expect(svc.seen).toHaveLength(5)
    await m.app.close()
  })

  it('treats a sign-in answer as a failure for a new check, and honours the expected answers set for it', async () => {
    const svc = await practiceService(401)
    const m = await monitored()
    const owner = await claim(m.app, m.dataDir)
    const o = m.as(owner)
    await saveLayout(m.app, owner, 'home', 'Home', [appEntry('films', `${svc.origin}/`, checked)])
    await o.post('/api/targets', { destinations: [svc.origin] })
    await m.step(1000)
    expect((await o.get('/api/status?profile=home')).json().apps.films).toMatchObject({
      state: 'warning',
      statusCode: 401,
    })

    const bad = await o.put('/api/apps/films/check?profile=home', { expected: { statuses: [99] } })
    expect(bad.statusCode).toBe(400)
    const set = await o.put('/api/apps/films/check?profile=home', {
      intervalSec: 30,
      expected: { statuses: [[200, 299], 401] },
      thresholds: { failuresToDown: 3 },
    })
    expect(set.statusCode, set.body).toBe(200)
    expect(set.json().check.config).toMatchObject({
      intervalSec: 30,
      expected: { statuses: [[200, 299], 401] },
      thresholds: { failuresToWarn: 1, failuresToDown: 3, successesToRecover: 2 },
    })
    expect(svc.seen).toHaveLength(1) // saving settings contacted nothing
    await m.step(MINUTE)
    expect((await o.get('/api/status?profile=home')).json().apps.films).toMatchObject({ state: 'up', statusCode: 401 })
    // The interval is kept with the layout, where the interface already edits it.
    expect((await o.get('/api/state?profile=home')).json().profile.apps[0].health).toMatchObject({
      enabled: true,
      intervalSec: 30,
    })
    await m.app.close()
  })

  it('approves the destination with the check only when it is named exactly', async () => {
    const svc = await practiceService()
    const m = await monitored()
    const owner = await claim(m.app, m.dataDir)
    const o = m.as(owner)
    await saveLayout(m.app, owner, 'home', 'Home', [appEntry('films', 'https://films.home.example/')])
    const wrong = await o.put('/api/apps/films/check?profile=home', {
      enabled: true,
      url: `${svc.origin}/health`,
      approveDestination: 'https://films.home.example:443',
    })
    expect(wrong.statusCode).toBe(409)
    expect(wrong.json()).toMatchObject({ code: 'destination_changed', destination: svc.origin })
    expect((await o.get('/api/targets')).json().targets).toEqual([])
    const right = await o.put('/api/apps/films/check?profile=home', {
      enabled: true,
      url: `${svc.origin}/health`,
      approveDestination: svc.origin,
    })
    expect(right.statusCode, right.body).toBe(200)
    expect(right.json().check).toMatchObject({ enabled: true, approved: true, needs: null, usesLaunchLink: false })
    expect(svc.seen).toEqual([])
    await m.step(1000)
    expect(svc.seen).toEqual(['GET /health'])
    await m.app.close()
  })

  it('reads an overdue result as stale, and a scheduler that stopped as a monitoring problem', async () => {
    const svc = await practiceService()
    const m = await monitored()
    const owner = await claim(m.app, m.dataDir)
    const o = m.as(owner)
    m.health.start()
    await saveLayout(m.app, owner, 'home', 'Home', [appEntry('films', `${svc.origin}/`, checked)])
    await o.post('/api/targets', { destinations: [svc.origin] })
    await m.step(1000)
    expect((await o.get('/api/status?profile=home')).json().summary).toMatchObject({
      overall: 'ok',
      schedulerHealthy: true,
    })

    // The scheduler dies without a word: no more passes, nothing written.
    m.health.stop()
    m.clock.jump(10 * MINUTE)
    const status = (await o.get('/api/status?profile=home')).json()
    expect(status.apps.films).toMatchObject({ state: 'stale', lastKnownState: 'up' })
    expect(status.summary).toMatchObject({ overall: 'monitoring_problem', stale: 1, up: 0, schedulerHealthy: false })
    const changes = (await o.get('/api/health/changes')).json()
    expect(changes.summary.overall).toBe('monitoring_problem')
    expect((await o.get('/api/diagnostics')).json().runtime.scheduler).toMatchObject({ running: false, healthy: false })
    expect(svc.seen).toHaveLength(1)
    await m.app.close()
  })
})

describe('the same application in several layouts', () => {
  it('asks the destination once per interval, and every layout gets the answer', async () => {
    const svc = await practiceService()
    const m = await monitored()
    const owner = await claim(m.app, m.dataDir)
    const o = m.as(owner)
    m.health.start()
    const apps = () => [
      appEntry('films', `${svc.origin}/health`, checked),
      appEntry('music', `${svc.origin}/music`, checked),
    ]
    await saveLayout(m.app, owner, 'home', 'Home', apps())
    await o.post('/api/targets', { destinations: [svc.origin] })
    await m.step(1000)
    expect(svc.seen.sort()).toEqual(['GET /health', 'GET /music'])

    // A copy of the layout (as approving a proposal "as a copy" makes one), and a third for good measure.
    await saveLayout(m.app, owner, 'home-copy', 'Home copy', apps())
    await saveLayout(m.app, owner, 'upstairs', 'Upstairs', [appEntry('cinema', `${svc.origin}/health`, checked)])
    // The destination was approved once; the copies need no second approval.
    expect((await o.get('/api/targets')).json()).toMatchObject({ pending: [] })
    expect((await o.get('/api/targets')).json().targets).toHaveLength(1)

    // A new check has no result yet, so it asks once straight away: one request for each address,
    // not one for each copy.
    const fresh = svc.seen.length
    await m.step(1000)
    expect(svc.seen.slice(fresh).sort()).toEqual(['GET /health', 'GET /music'])

    const before = svc.seen.length
    await m.step(10 * MINUTE)
    const extra = svc.seen.slice(before)
    // Three checks share /health and two share /music: still one request each per interval.
    expect(extra.filter((s) => s === 'GET /health')).toHaveLength(10)
    expect(extra.filter((s) => s === 'GET /music')).toHaveLength(10)
    for (const [layout, id] of [
      ['home', 'films'],
      ['home-copy', 'films'],
      ['upstairs', 'cinema'],
      ['home-copy', 'music'],
    ]) {
      const state = (await o.get(`/api/status?profile=${layout}`)).json().apps[id]
      expect(state, `${layout}/${id}`).toMatchObject({ state: 'up', statusCode: 200 })
      expect(Date.parse(state.lastCheckedAt)).toBeGreaterThan(m.clock.now() - 2 * MINUTE)
    }

    // An outage is seen by all of them from the same two requests, each with its own record.
    svc.state.status = 500
    const failing = svc.seen.length
    await m.step(2 * MINUTE)
    expect(svc.seen.slice(failing).filter((s) => s === 'GET /health')).toHaveLength(2)
    const changes = (await o.get('/api/health/changes')).json()
    expect(changes.currentIncidents.map((i: any) => `${i.layoutId}/${i.appId}`).sort()).toEqual([
      'home-copy/films',
      'home-copy/music',
      'home/films',
      'home/music',
      'upstairs/cinema',
    ])
    await m.app.close()
  })

  it('does not count example applications in any summary', async () => {
    const m = await monitored({ probe: async () => ({ kind: 'response', statusCode: 200, latencyMs: 10 }) })
    const owner = await claim(m.app, m.dataDir)
    const o = m.as(owner)
    await saveLayout(m.app, owner, 'home', 'Home', [
      appEntry('films', 'https://films.home.example/', checked),
      appEntry('notes', 'https://notes.home.example/'),
    ])
    await o.post('/api/targets', { destinations: ['https://films.home.example:443'] })
    m.health.start()
    await m.step(1000)
    // The example layout is there, with its example applications...
    const demo = (await o.get('/api/status?profile=demo')).json()
    expect(Object.keys(demo.apps).length).toBeGreaterThan(10)
    expect(Object.values(demo.apps).every((a: any) => a.state === 'unmonitored')).toBe(true)
    // ...and none of them is counted: not in its own layout, not over all layouts.
    expect(demo.summary).toMatchObject({ total: 0, monitored: 0, unmonitored: 0, overall: 'unknown' })
    expect((await o.get('/api/health/changes')).json().summary).toMatchObject({
      total: 2,
      monitored: 1,
      up: 1,
      unmonitored: 1,
      overall: 'ok',
    })
    expect((await o.get('/api/status?profile=home')).json().summary).toMatchObject({ total: 2, up: 1, unmonitored: 1 })
    await m.app.close()
  })
})

describe('the test-only switch for the scheduler', () => {
  const ROUTE = '/api/test/scheduler'

  it('does not exist on an ordinary installation, for anyone', async () => {
    const m = await monitored()
    const owner = await claim(m.app, m.dataDir)
    expect(m.apiRoutes.some((r) => r.url.startsWith('/api/test'))).toBe(false)
    // Signed in, the address is simply not there; not signed in, nothing is said about any address.
    for (const [headers, code] of [
      [owner, 404],
      [H, 401],
    ] as const) {
      expect((await m.app.inject({ url: ROUTE, headers })).statusCode).toBe(code)
      const res = await m.app.inject({ method: 'POST', url: ROUTE, headers, payload: { action: 'pause' } })
      expect(res.statusCode).toBe(code)
    }
    m.health.start()
    expect(m.health.status().running).toBe(true)
    await m.app.close()
  })

  it('with the test setting, lets the owner alone stop and start the checking and make results overdue', async () => {
    const svc = await practiceService()
    const m = await monitored({ relaxedLimits: true })
    const owner = await claim(m.app, m.dataDir)
    const o = m.as(owner)
    // It is in the list the access tests walk, as an owner-only route.
    expect(
      m.apiRoutes
        .filter((r) => r.url === ROUTE)
        .map((r) => `${r.method} ${r.access}`)
        .sort(),
    ).toEqual(['GET owner', 'HEAD owner', 'POST owner'])
    await saveLayout(m.app, owner, 'home', 'Home', [appEntry('films', `${svc.origin}/health`, checked)])
    const viewer = await addViewer(m.app, owner, 'Sam', ['home'])
    for (const [headers, code] of [
      [H, 401],
      [viewer.headers, 403],
    ] as const) {
      expect((await m.app.inject({ url: ROUTE, headers })).statusCode).toBe(code)
      const res = await m.app.inject({ method: 'POST', url: ROUTE, headers, payload: { action: 'pause' } })
      expect(res.statusCode).toBe(code)
    }
    expect(m.health.testPause()).toEqual({ paused: false, aheadMs: 0 })

    m.health.start()
    await o.post('/api/targets', { destinations: [svc.origin] })
    await m.step(1000)
    const status = async () => (await o.get('/api/status?profile=home')).json()
    expect(await status()).toMatchObject({ apps: { films: { state: 'up' } }, summary: { overall: 'ok' } })

    // Stopped: nothing is asked any more, and the status says the checking has stopped.
    expect((await o.post(ROUTE, { action: 'pause' })).json()).toMatchObject({
      paused: true,
      aheadMs: 0,
      running: false,
      schedulerHealthy: false,
    })
    const asked = svc.seen.length
    // (Only the clock moves here: the scheduler's own timer is what has been stopped.)
    for (let i = 0; i < 300; i++) m.clock.advance(1000)
    await m.health.scheduler.whenIdle()
    expect(svc.seen.length).toBe(asked)
    expect(await status()).toMatchObject({ summary: { overall: 'monitoring_problem' } })

    // Stopped and a day on: the last result is overdue, which reads as stale, never as up.
    await o.post(ROUTE, { action: 'pause', aheadMs: 24 * 60 * MINUTE })
    const late = await status()
    expect(late.apps.films).toMatchObject({ state: 'stale', lastKnownState: 'up' })
    expect(late.summary).toMatchObject({ stale: 1, up: 0 })
    expect((await o.get(ROUTE)).json()).toMatchObject({ paused: true, aheadMs: 24 * 60 * MINUTE })

    // Started again: the time is the real time and the next result is a fresh one.
    expect((await o.post(ROUTE, { action: 'resume' })).json()).toMatchObject({
      paused: false,
      aheadMs: 0,
      running: true,
    })
    await m.step(2 * MINUTE)
    expect(svc.seen.length).toBeGreaterThan(asked)
    expect(await status()).toMatchObject({
      apps: { films: { state: 'up' } },
      summary: { overall: 'ok' },
    })

    expect((await o.post(ROUTE, { action: 'sideways' })).statusCode).toBe(400)
    expect((await o.post(ROUTE, { action: 'pause', aheadMs: -5 })).statusCode).toBe(400)
    await m.app.close()
  })
})

describe('after a restart', () => {
  it('continues from what is stored: same states, one open outage, one check per interval', async () => {
    const svc = await practiceService()
    const first = await monitored()
    const owner = await claim(first.app, first.dataDir)
    let o = first.as(owner)
    first.health.start()
    await saveLayout(first.app, owner, 'home', 'Home', [
      appEntry('films', `${svc.origin}/films`, checked),
      appEntry('music', `${svc.origin}/music`, checked),
    ])
    await o.post('/api/targets', { destinations: [svc.origin] })
    await first.step(1000)
    svc.state.status = 500
    await first.step(MINUTE)
    await first.step(MINUTE)
    const before = (await o.get('/api/status?profile=home')).json()
    expect(before.apps.films.state).toBe('down')
    const incidents = (await o.get('/api/health/changes')).json().currentIncidents
    expect(incidents).toHaveLength(2)
    const seenBefore = svc.seen.length
    await first.app.close()

    // The same data directory, a little later.
    first.clock.advance(20_000)
    const second = await monitored({ clock: first.clock }, first.dataDir)
    o = second.as(owner)
    second.health.start()
    const after = (await o.get('/api/status?profile=home')).json()
    expect(after.apps.films).toMatchObject({
      state: 'down',
      since: before.apps.films.since,
      incidentStartedAt: before.apps.films.incidentStartedAt,
      lastCheckedAt: before.apps.films.lastCheckedAt,
    })
    // Nothing was contacted just because the server started.
    expect(svc.seen).toHaveLength(seenBefore)
    expect((await o.get('/api/targets')).json().targets).toHaveLength(1)

    // It recovers under the new process, and the outage that closes is the one that was open.
    svc.state.status = 200
    await second.step(30 * MINUTE)
    const recovered = (await o.get('/api/health/changes')).json()
    expect(recovered.currentIncidents).toEqual([])
    expect(recovered.recoveries.map((r: any) => r.id).sort()).toEqual(incidents.map((i: any) => i.id).sort())
    const history = (await o.get('/api/apps/films/history?profile=home&hours=48')).json()
    expect(history.incidents).toHaveLength(1)
    expect(history.events.filter((e: any) => e.type === 'down')).toHaveLength(1)

    // One worker per check: each further interval brings exactly one request for each.
    const settled = svc.seen.length
    for (let i = 0; i < 5; i++) await second.step(MINUTE)
    const extra = svc.seen.slice(settled)
    expect(extra.filter((s) => s === 'GET /films')).toHaveLength(5)
    expect(extra.filter((s) => s === 'GET /music')).toHaveLength(5)
    await second.app.close()
  })
})
