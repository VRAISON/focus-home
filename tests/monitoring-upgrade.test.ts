// Upgrading from 0.1.0, where a health check ran as soon as it was switched on and could be told
// to accept any certificate. After the upgrade nothing is contacted until the owner approves
// where the checks go, and a check that accepted any certificate waits for the owner to confirm one.
//
// The data directory is the one written by the real 0.1.0 server (tests/fixtures/v0.1.0). That
// owner had no check switched on, so the second half switches some on in a copy of the old
// database, in the form 0.1.0 stored them, before this version opens it for the first time.
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import YAML from 'yaml'
import { signIn } from './access-helpers.ts'
import { DB, PASSWORD, realV010 } from './helpers-db.ts'
import { MINUTE, monitored } from './monitoring-helpers.ts'

/** Changes the 0.1.0 database, and the layout file 0.1.0 wrote beside it, the way saving in the
 *  0.1.0 interface would have. */
function asItWasIn010(dir: string) {
  const db = new DatabaseSync(path.join(dir, DB))
  const row = db.prepare("SELECT doc FROM profiles WHERE id = 'home'").get() as { doc: string }
  const doc = JSON.parse(row.doc)
  const file = path.join(dir, 'focus.yaml')
  const yaml = YAML.parse(fs.readFileSync(file, 'utf8'))
  const inFile = yaml.profiles.find((p: any) => p.id === 'home')
  const set = (id: string, health: object) => {
    doc.apps.find((a: any) => a.id === id).health = health
    inFile.apps.find((a: any) => a.id === id).health = health
  }
  set('films', { enabled: true, insecureTls: true }) // https://films.home.example, any certificate
  set('music', { enabled: true }) // https://music.home.example
  set('notes', { enabled: true, url: 'https://notes.home.example/ping', intervalSec: 120 })
  set('files', { enabled: true }) // http://192.0.2.10:8080
  set('router', { enabled: true }) // hidden
  db.prepare("UPDATE profiles SET doc = ? WHERE id = 'home'").run(JSON.stringify(doc))
  const metrics = db.prepare("SELECT config FROM integrations WHERE id = 'metrics'").get() as { config: string }
  db.prepare("UPDATE integrations SET enabled = 1, config = ? WHERE id = 'metrics'").run(
    JSON.stringify({ ...JSON.parse(metrics.config), queries: 'cpu = avg(rate(node_cpu_seconds_total[1m]))' }),
  )
  db.close()
  fs.writeFileSync(file, YAML.stringify(yaml))
}

describe('upgrade from 0.1.0: health checks', () => {
  it('contacts nothing when the upgraded server starts and runs', async () => {
    const dir = realV010()
    const m = await monitored({}, dir)
    m.health.start()
    const owner = await signIn(m.app, { password: PASSWORD })
    await m.step(10 * MINUTE)
    const o = m.as(owner)
    const status = (await o.get('/api/status?profile=home')).json()
    expect(status.summary).toMatchObject({ monitored: 0, overall: 'unknown' })
    expect((await o.get('/api/targets')).json()).toMatchObject({ targets: [], upgrade: { pending: 0 } })
    expect(m.lookups).toEqual([])
    expect(m.health.client.outboundStats().total).toBe(0)
    await m.app.close()
  })

  it('keeps every check that was on as "needs approval", lists exactly what would be contacted, and contacts nothing', async () => {
    const dir = realV010()
    asItWasIn010(dir)
    const m = await monitored({}, dir)
    m.health.start()
    const owner = await signIn(m.app, { password: PASSWORD })
    const o = m.as(owner)
    await m.step(10 * MINUTE)

    const status = (await o.get('/api/status?profile=home')).json()
    for (const id of ['films', 'music', 'notes'])
      expect(status.apps[id], id).toMatchObject({ state: 'unmonitored', reason: 'not_approved', needs: 'approval' })
    // 192.0.2.10 is a documentation address, which is never contacted; the hidden one is not checked.
    expect(status.apps.files).toMatchObject({ state: 'unmonitored', reason: 'blocked', needs: null })
    expect(status.summary).toMatchObject({ monitored: 0, overall: 'unknown' })
    // The layout itself is as the owner left it: the checks are still switched on.
    const layout = (await o.get('/api/state?profile=home')).json().profile
    expect(layout.apps.find((a: any) => a.id === 'films').health).toMatchObject({ enabled: true })

    const list = (await o.get('/api/targets')).json()
    expect(list.targets).toEqual([])
    expect(list.upgrade.pending).toBe(5)
    expect(
      list.pending.map((p: any) => [
        p.destination,
        p.fromUpgrade,
        p.wantsPin,
        p.canBeApproved,
        p.usedBy.map((u: any) => u.appName ?? u.name),
      ]),
    ).toEqual([
      ['http://192.0.2.10:8080', true, false, false, ['Files']],
      ['http://metrics.home.example:9090', true, false, true, ['Example metrics']],
      ['https://films.home.example:443', true, true, true, ['Films']],
      ['https://music.home.example:443', true, false, true, ['Music']],
      ['https://notes.home.example:443', true, false, true, ['Notes']],
    ])
    // The integration that was switched on waits too, and says so.
    await m.runner.tick()
    const metrics = (await o.get('/api/metrics')).json().integrations.find((i: any) => i.id === 'metrics')
    expect(metrics.state).not.toBe('live')
    expect(metrics.error).toMatch(/approv/i)

    expect(m.lookups).toEqual([])
    expect(m.health.client.outboundStats().total).toBe(0)

    // One step: approve all the existing destinations that can be approved, exactly as listed.
    const wanted = list.pending.filter((p: any) => p.canBeApproved).map((p: any) => p.destination)
    const approved = await o.post('/api/targets', { destinations: wanted })
    expect(approved.statusCode, approved.body).toBe(200)
    expect(approved.json().approved).toHaveLength(4)
    expect(approved.json().upgrade.pending).toBe(1)
    expect(m.lookups).toEqual([]) // approving contacted nothing

    await m.step(2 * MINUTE)
    const after = (await o.get('/api/status?profile=home')).json()
    // The check that accepted any certificate still does not run: the owner has to confirm one.
    expect(after.apps.films).toMatchObject({ state: 'unmonitored', reason: 'tls', needs: 'certificate' })
    expect(m.lookups).not.toContain('films.home.example')
    // The others started. (The names lead nowhere here, so they are reported as not found.)
    expect(m.lookups).toEqual(expect.arrayContaining(['music.home.example', 'notes.home.example']))
    expect(after.apps.music).toMatchObject({ state: 'down', reason: 'dns' })
    const films = (await o.get('/api/targets')).json().targets.find((t: any) => t.host === 'films.home.example')
    expect(films).toMatchObject({ needsPin: true, tlsPinSha256: null })

    // Choosing normal verification (no pin) releases it; so would pinning the certificate shown by "inspect".
    const unpinned = await o.post('/api/targets/pin', { destination: 'https://films.home.example:443', sha256: null })
    expect(unpinned.statusCode, unpinned.body).toBe(200)
    expect(unpinned.json().target).toMatchObject({ needsPin: false })
    await m.step(1000)
    expect(m.lookups).toContain('films.home.example')
    await m.app.close()
  })

  it('keeps accepting a sign-in answer for a check that existed before, and not for a new one', async () => {
    const dir = realV010()
    asItWasIn010(dir)
    const m = await monitored({ probe: async () => ({ kind: 'response', statusCode: 401, latencyMs: 15 }) }, dir)
    const owner = await signIn(m.app, { password: PASSWORD })
    const o = m.as(owner)
    const old = (await o.get('/api/apps/music/check?profile=home')).json().check
    expect(old).toMatchObject({ legacy: true, enabled: true, approved: false, needs: 'approval' })
    expect(old.config.expected.statuses).toEqual([[200, 499]])
    expect((await o.get('/api/apps/notes/check?profile=home')).json().check.config.intervalSec).toBe(120)

    // A check switched on after the upgrade uses today's rule.
    const fresh = await o.put('/api/apps/films/check?profile=workshop', {
      enabled: true,
      approveDestination: 'https://films.home.example:443',
    })
    expect(fresh.statusCode, fresh.body).toBe(200)
    expect(fresh.json().check).toMatchObject({ legacy: false })
    expect(fresh.json().check.config.expected.statuses).toEqual([[200, 399]])
    await o.post('/api/targets', { destinations: ['https://music.home.example:443'] })
    // (films in "home" accepted any certificate before: release it so that only the rule differs.)
    await o.post('/api/targets/pin', { destination: 'https://films.home.example:443', sha256: null })
    await m.step(5000)
    expect((await o.get('/api/status?profile=home')).json().apps.music).toMatchObject({ state: 'up', statusCode: 401 })
    expect((await o.get('/api/status?profile=home')).json().apps.films).toMatchObject({ state: 'up', statusCode: 401 })
    expect((await o.get('/api/status?profile=workshop')).json().apps.films).toMatchObject({
      state: 'warning',
      reason: 'unexpected_status',
    })
    await m.app.close()
  })
})
