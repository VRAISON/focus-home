// The assistant API against the real server: who gets in, what each permission shows, and that
// nothing outside a credential's layouts can be seen, counted, searched or guessed.
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type * as z from 'zod'
import {
  AppResponseSchema,
  AppsResponseSchema,
  ASSISTANT_ROUTES,
  type AssistantRouteName,
  type AssistantScope,
  ChangesResponseSchema,
  CREDENTIAL_PATTERN,
  ERROR_HTTP_STATUS,
  ErrorBodySchema,
  HistoryResponseSchema,
  LayoutsResponseSchema,
  ProposalResponseSchema,
  SummaryResponseSchema,
  WhoamiResponseSchema,
} from '../shared/assistant-api.ts'
import {
  ALL_SCOPES,
  LINK_SECRETS,
  PRIVATE_WORDS,
  SEEDED_NOW,
  type Seeded,
  seeded,
  troubleshootingRequest,
} from './assistant-helpers.ts'

const SCHEMAS: Record<AssistantRouteName, z.ZodType> = {
  whoami: WhoamiResponseSchema,
  summary: SummaryResponseSchema,
  apps: AppsResponseSchema,
  app: AppResponseSchema,
  changes: ChangesResponseSchema,
  history: HistoryResponseSchema,
  layouts: LayoutsResponseSchema,
  propose: ProposalResponseSchema,
}

let s: Seeded
let requestNumber = 0

/** Calls one route of the contract by name, with IDs the seeded credentials may see. */
function call(name: AssistantRouteName, secret: string | undefined) {
  const spec = ASSISTANT_ROUTES[name]
  const url = spec.path.replace(':id', name === 'history' ? s.ids.downApp : s.ids.upApp)
  const body =
    name === 'propose' ? troubleshootingRequest(s, `matrix-req-${String(++requestNumber).padStart(4, '0')}`) : undefined
  return s.api(secret, url, body)
}

function expectError(res: { status: number; json(): any }, code: keyof typeof ERROR_HTTP_STATUS) {
  const body = ErrorBodySchema.parse(res.json())
  expect(body.error.code).toBe(code)
  expect(res.status).toBe(ERROR_HTTP_STATUS[code])
  return body.error
}

beforeAll(async () => {
  s = await seeded()
}, 120_000)
afterAll(async () => {
  await s?.stop()
})

describe('every route, with every permission', () => {
  const grants: AssistantScope[][] = [
    ['status'],
    ['status', 'catalog'],
    ['status', 'history'],
    ['status', 'links'],
    ['status', 'propose'],
    ALL_SCOPES,
  ]
  for (const scopes of grants) {
    it(`a credential with ${scopes.join(' + ')}`, async () => {
      const credential = await s.credential(`Matrix ${scopes.join('-')}`, scopes, ['home'])
      for (const name of Object.keys(ASSISTANT_ROUTES) as AssistantRouteName[]) {
        const spec = ASSISTANT_ROUTES[name]
        const res = await call(name, credential.secret)
        if (spec.scope === null || scopes.includes(spec.scope)) {
          expect(res.status, `${name}: ${res.body}`).toBe(spec.ok)
          // The answer is exactly what the contract describes: parsing it changes nothing.
          expect(SCHEMAS[name].parse(res.json()), name).toEqual(res.json())
        } else {
          expect(expectError(res, 'forbidden_scope').scope, name).toBe(spec.scope)
        }
        expect(res.headers['cache-control']).toBe('no-store')
        expect(res.headers['set-cookie']).toBeUndefined()
      }
    })
  }

  it('fields that need a permission are left out, not set to null', async () => {
    const { statusOnly, catalogOnly, full } = s.credentials
    const catalogKeys = ['name', 'groupName', 'tags', 'description']
    const plain = (await s.api(statusOnly.secret, `/apps/${s.ids.downApp}`)).json().app
    for (const key of [...catalogKeys, 'link']) expect(plain, key).not.toHaveProperty(key)
    const named = (await s.api(catalogOnly.secret, `/apps/${s.ids.downApp}`)).json().app
    expect(named).toMatchObject({
      name: 'File Share',
      groupName: 'Storage',
      tags: ['documents'],
      description: 'Shared folders for the household',
    })
    expect(named).not.toHaveProperty('link')
    const linked = (await s.api(full.secret, `/apps/${s.ids.downApp}`)).json().app
    expect(linked.link).toBe('https://files.home.example/browse')

    const list = (await s.api(statusOnly.secret, '/apps')).json()
    for (const item of list.items)
      expect(Object.keys(item).sort()).toEqual(
        ['favorite', 'groupId', 'id', 'lastCheckedAt', 'layoutId', 'state', 'stateSince'].sort(),
      )
    const layouts = (await s.api(statusOnly.secret, '/layouts')).json()
    expect(Object.keys(layouts.items[0]).sort()).toEqual(['appCount', 'id', 'isDefault', 'revision', 'updatedAt'])
    const who = (await s.api(statusOnly.secret, '/whoami')).json()
    expect(who.credential.layouts).toEqual([{ id: s.ids.layout }])
    const summary = (await s.api(statusOnly.secret, `/summary?layout=${s.ids.layout}`)).json()
    expect(summary.layout).toEqual({ id: s.ids.layout })

    // A credential with history but without names gets changes without names.
    const historyOnly = await s.credential('History only', ['status', 'history'], ['home'])
    const changes = (await s.api(historyOnly.secret, '/changes')).json()
    expect(changes.items.length).toBeGreaterThan(0)
    for (const item of changes.items) expect(item).not.toHaveProperty('name')
    // Searching by name is reading names.
    expectError(await s.api(statusOnly.secret, '/apps?q=media'), 'forbidden_scope')

    // Without names, no name, tag, group title or internal id appears anywhere in any answer.
    const everything = [
      plain,
      list,
      layouts,
      who,
      summary,
      changes,
      (await s.api(historyOnly.secret, `/apps/${s.ids.downApp}/history`)).json(),
    ]
    const text = JSON.stringify(everything)
    for (const word of [
      'Media',
      'File Share',
      'Storage',
      'Network',
      'documents',
      'video',
      'Printer',
      '"Home"',
      'file-share',
    ])
      expect(text, word).not.toContain(word)
    expect(text).not.toMatch(/https?:\/\//)
  })
})

describe('what a credential can see', () => {
  it('counts only its own layouts and never a hidden app', async () => {
    const { full, empty } = s.credentials
    const summary = SummaryResponseSchema.parse((await s.api(full.secret, '/summary')).json())
    // Five apps are visible in "home". The hidden cupboard and the lab console are not counted.
    expect(summary.counts).toMatchObject({ total: 5, monitored: 4, unmonitored: 1, down: 1 })
    const c = summary.counts
    expect(c.up + c.warning + c.down + c.stale + c.checking + c.unmonitored).toBe(c.total)
    expect(c.affected).toBe(c.warning + c.down)
    expect(summary.overall).toBe('attention')
    expect(summary.openIncidents).toBe(1)
    expect(summary.observer).toBe('FOCUS on test-box')
    expect(summary.freshness.schedulerHealthy).toBe(true)
    expect(summary.generatedAt).toBe(new Date(SEEDED_NOW).toISOString())

    const none = SummaryResponseSchema.parse((await s.api(empty.secret, '/summary')).json())
    expect(none.counts.total).toBe(0)
    expect(none.overall).toBe('unknown')
    expect(none.openIncidents).toBe(0)
    expect(none.freshness.lastCheckedAt).toBeNull()

    // The owner really does have more: two apps are down across the installation.
    const everything = s.health.states().filter((st) => st.state === 'down')
    expect(everything.map((st) => st.appId).sort()).toEqual(['file-share', 'lab-console'])
  })

  it('lists, filters, searches and pages only what it may see', async () => {
    const { full } = s.credentials
    const all = AppsResponseSchema.parse((await s.api(full.secret, '/apps')).json())
    expect(all.total).toBe(5)
    expect(all.items.map((a) => a.name)).toEqual([
      'Media Player',
      'Photo Library',
      'File Share',
      'DNS Filter',
      'Printer',
    ])
    expect(all.items.map((a) => a.id)).not.toContain(s.ids.cupboardApp)
    expect(all.items.map((a) => a.id)).not.toContain(s.ids.hiddenApp)
    expect(all.items.find((a) => a.id === s.ids.upApp)).toMatchObject({
      state: 'up',
      favorite: true,
      groupName: 'Media',
    })
    expect(all.items.find((a) => a.id === s.ids.unmonitoredApp)).toMatchObject({
      state: 'unmonitored',
      lastCheckedAt: null,
    })

    const down = (await s.api(full.secret, '/apps?status=down,warning')).json()
    expect(down.items.every((a: any) => ['down', 'warning'].includes(a.state))).toBe(true)
    expect(down.items.map((a: any) => a.id)).toContain(s.ids.downApp)

    const group = (await s.api(full.secret, `/apps?group=${s.ids.storageGroup}`)).json()
    expect(group.items.map((a: any) => a.name)).toEqual(['File Share'])
    // A search cannot find what is hidden, by name or by tag.
    expect((await s.api(full.secret, '/apps?q=cupboard')).json()).toMatchObject({ items: [], total: 0 })
    expect((await s.api(full.secret, '/apps?q=lab')).json()).toMatchObject({ items: [], total: 0 })
    expect((await s.api(full.secret, '/apps?q=LIVING')).json().items.map((a: any) => a.name)).toEqual(['Media Player'])

    const seen: string[] = []
    let cursor: string | null = null
    do {
      const page: any = (await s.api(full.secret, `/apps?limit=2${cursor ? `&cursor=${cursor}` : ''}`)).json()
      expect(page.items.length).toBeLessThanOrEqual(2)
      expect(page.total).toBe(5)
      seen.push(...page.items.map((a: any) => a.id))
      cursor = page.nextCursor
    } while (cursor)
    expect(seen).toEqual(all.items.map((a) => a.id))
  })

  it('answers a hidden app, an app of another layout and an ID that never existed in exactly the same way', async () => {
    const { full } = s.credentials
    const missing = await s.api(full.secret, '/apps/app_doesnotexist0000000000')
    expectError(missing, 'not_found')
    for (const id of [s.ids.cupboardApp, s.ids.hiddenApp, 'lab-console', 'cupboard', '..%2F..%2Fstate']) {
      const res = await s.api(full.secret, `/apps/${id}`)
      expect(res.status, id).toBe(404)
      expect(res.body, id).toBe(missing.body)
      const past = await s.api(full.secret, `/apps/${id}/history`)
      expect(past.status, id).toBe(404)
      expect(past.body, id).toBe(missing.body)
    }
    for (const path of [
      `/summary?layout=${s.ids.hiddenLayout}`,
      `/apps?layout=${s.ids.hiddenLayout}`,
      `/changes?layout=${s.ids.hiddenLayout}`,
      '/summary?layout=lab',
      '/summary?layout=lay_doesnotexist',
    ])
      expect((await s.api(full.secret, path)).body, path).toBe(missing.body)
    // A group of another layout matches nothing; it is a filter, not a lookup.
    const otherGroup = s.ctx.assistant.store.publicId('grp', 'lab', 'network')
    expect((await s.api(full.secret, `/apps?group=${otherGroup}`)).json().total).toBe(0)
  })

  it('never lets a private word into any answer, whatever the permission', async () => {
    const paths = [
      '/whoami',
      '/summary',
      '/apps?limit=100',
      `/apps/${s.ids.downApp}`,
      '/changes?limit=100',
      `/apps/${s.ids.downApp}/history`,
      '/layouts',
      `/apps/${s.ids.hiddenApp}`,
    ]
    for (const credential of [s.credentials.full, s.credentials.statusOnly, s.credentials.empty])
      for (const path of paths) {
        const res = await s.api(credential.secret, path)
        for (const word of [...PRIVATE_WORDS, ...LINK_SECRETS]) expect(res.body, `${path}: ${word}`).not.toContain(word)
      }
  })

  it('hands out a launch link only with the permission, only when the owner agreed, and always stripped', async () => {
    const { full } = s.credentials
    const approved = (await s.api(full.secret, `/apps/${s.ids.downApp}`)).json().app
    expect(approved.link).toBe('https://files.home.example/browse')
    // The owner agreed to File Share only. Media Player has a perfectly good link and still gives none.
    expect((await s.api(full.secret, `/apps/${s.ids.upApp}`)).json().app).not.toHaveProperty('link')
    // The printer's stored link holds a user name and password. The owner cannot approve it, and
    // it is never handed out, not even with those parts removed.
    const choice = (await s.must('GET', '/api/assistant/links?layout=home')).apps.find(
      (a: any) => a.appId === 'printer',
    )
    expect(choice).toMatchObject({ link: null, approved: false })
    const refused = await s.send('PUT', '/api/assistant/links', { layoutId: 'home', approve: ['printer'] })
    expect(refused.status).toBeGreaterThanOrEqual(400)
    expect((await s.api(full.secret, `/apps/${s.ids.unmonitoredApp}`)).json().app).not.toHaveProperty('link')
    // No list ever carries a link.
    expect((await s.api(full.secret, '/apps')).body).not.toMatch(/https?:\/\//)
  })

  it('reports changes oldest first, within its layouts, without moving anybody’s "since your last visit"', async () => {
    const { full, empty } = s.credentials
    const repo = s.health.repository
    repo.setCursor('owner', 3)
    const before = repo.getCursor('owner')
    const changes = ChangesResponseSchema.parse((await s.api(full.secret, '/changes?limit=100')).json())
    const kinds = changes.items.filter((i) => i.appId === s.ids.upApp).map((i) => i.type)
    expect(kinds).toEqual(expect.arrayContaining(['warning', 'down', 'recovered']))
    const recovered = changes.items.find((i) => i.type === 'recovered')!
    expect(recovered.downtimeSeconds).toBeGreaterThanOrEqual(600)
    expect(recovered.downtimeSeconds).toBeLessThan(900)
    expect(recovered.name).toBe('Media Player')
    expect(changes.items.map((i) => i.at)).toEqual([...changes.items.map((i) => i.at)].sort())
    expect(new Set(changes.items.map((i) => i.layoutId))).toEqual(new Set([s.ids.layout]))
    expect(changes.items.map((i) => i.appId)).not.toContain(s.ids.hiddenApp)
    expect(changes.items.map((i) => i.appId)).not.toContain(s.ids.cupboardApp)
    // The lab console went down too; the log holds it, the answer does not.
    expect(repo.listEvents({ layoutIds: ['lab'], limit: 100 }).some((e) => e.type === 'down')).toBe(true)
    expect(changes.window.from).toBe(new Date(SEEDED_NOW - 24 * 3_600_000).toISOString())
    expect(changes.nextCursor).toBeNull()

    // Page by page gives the same list, and the newest position gives nothing.
    const paged: string[] = []
    let next: string | null = null
    do {
      const page: any = (await s.api(full.secret, `/changes?limit=2${next ? `&cursor=${next}` : ''}`)).json()
      paged.push(...page.items.map((i: any) => `${i.at} ${i.appId} ${i.type}`))
      next = page.nextCursor
    } while (next)
    expect(paged).toEqual(changes.items.map((i) => `${i.at} ${i.appId} ${i.type}`))
    const later = (await s.api(full.secret, `/changes?cursor=${changes.latestCursor}`)).json()
    expect(later.items).toEqual([])
    expect(later.window.from).toBeNull()

    // A time filter, and the limits on it.
    const since = new Date(SEEDED_NOW - 90 * 60_000).toISOString()
    const recent = (await s.api(full.secret, `/changes?since=${since}`)).json()
    expect(recent.items.length).toBeGreaterThan(0)
    expect(recent.items.every((i: any) => i.at >= since)).toBe(true)
    expect(recent.items.map((i: any) => i.appId)).not.toContain(s.ids.upApp)
    expectError(await s.api(full.secret, '/changes?since=2026-01-01T00:00:00Z'), 'invalid_request')
    expectError(await s.api(full.secret, `/changes?since=${since}&cursor=${changes.latestCursor}`), 'invalid_request')
    expectError(await s.api(full.secret, '/changes?cursor=bm90LWEtY3Vyc29y'), 'invalid_request')
    // A cursor of another kind is not accepted either.
    const appsCursor = (await s.api(full.secret, '/apps?limit=1')).json().nextCursor
    expectError(await s.api(full.secret, `/changes?cursor=${appsCursor}`), 'invalid_request')
    // Cursors are opaque: the same position never reads the same twice, and holds no readable number.
    const again = (await s.api(full.secret, '/changes?limit=100')).json()
    expect(again.latestCursor).not.toBe(changes.latestCursor)

    expect((await s.api(empty.secret, '/changes')).json().items).toEqual([])
    expect(repo.getCursor('owner')).toBe(before)
    expect(repo.getCursor(full.id)).toBe(0)
  })

  it('gives history with gaps and coverage, and claims nothing for time without checks', async () => {
    const { full } = s.credentials
    const past = HistoryResponseSchema.parse((await s.api(full.secret, `/apps/${s.ids.downApp}/history`)).json())
    expect(past.appId).toBe(s.ids.downApp)
    expect(past.samples.length).toBeGreaterThan(100)
    expect(past.checks.ok).toBeGreaterThan(0)
    expect(past.checks.fail).toBeGreaterThan(0)
    expect(past.checks.ok + past.checks.fail).toBe(past.samples.length)
    expect(past.okRatio).toBeCloseTo(past.checks.ok / past.samples.length, 5)
    expect(past.samples.filter((x) => !x.ok).every((x) => x.reason === 'timeout' && x.latencyMs === null)).toBe(true)
    // Checks started four hours ago; the twenty hours before that are a gap, not uptime.
    expect(past.coverage.windowSeconds).toBe(86_400)
    expect(past.coverage.ratio).toBeLessThan(0.25)
    expect(past.gaps[0].from).toBe(past.from)
    expect(past.truncated).toBe(false)

    const none = HistoryResponseSchema.parse((await s.api(full.secret, `/apps/${s.ids.unmonitoredApp}/history`)).json())
    expect(none).toMatchObject({ samples: [], okRatio: null, checks: { ok: 0, fail: 0 } })
    expect(none.coverage).toEqual({ windowSeconds: 86_400, observedSeconds: 0, ratio: 0 })

    const to = new Date(SEEDED_NOW - 3_600_000).toISOString()
    const from = new Date(SEEDED_NOW - 2 * 3_600_000).toISOString()
    const hour = (await s.api(full.secret, `/apps/${s.ids.downApp}/history?from=${from}&to=${to}`)).json()
    expect(hour.samples.every((x: any) => x.at >= from && x.at < to)).toBe(true)
    expect(hour.coverage.ratio).toBeGreaterThan(0.9)
    expectError(await s.api(full.secret, `/apps/${s.ids.downApp}/history?from=${to}&to=${from}`), 'invalid_request')
    expectError(await s.api(full.secret, `/apps/${s.ids.downApp}/history?from=2026-12-01T00:00:00Z`), 'invalid_request')
  })

  it('describes one app in full: state, reason in fixed words, open incident', async () => {
    const { full } = s.credentials
    const down = AppResponseSchema.parse((await s.api(full.secret, `/apps/${s.ids.downApp}`)).json())
    expect(down.app).toMatchObject({
      state: 'down',
      monitored: true,
      reason: 'timeout',
      lastKnownState: null,
      slow: false,
    })
    expect(down.app.consecutiveFailures).toBeGreaterThan(2)
    expect(down.app.incident?.startedAt).toBe(new Date(SEEDED_NOW - 2 * 3_600_000).toISOString())
    expect(down.app.lastOkAt! < down.app.incident!.startedAt).toBe(true)
    const up = AppResponseSchema.parse((await s.api(full.secret, `/apps/${s.ids.upApp}`)).json())
    expect(up.app).toMatchObject({ state: 'up', reason: null, incident: null, latencyMs: 42, consecutiveFailures: 0 })
    const idle = AppResponseSchema.parse((await s.api(full.secret, `/apps/${s.ids.unmonitoredApp}`)).json())
    expect(idle.app).toMatchObject({
      state: 'unmonitored',
      monitored: false,
      lastCheckedAt: null,
      lastOkAt: null,
      latencyMs: null,
    })
  })

  it('lists layouts with a revision that changes when the layout changes, and only then', async () => {
    const { full, empty } = s.credentials
    const layouts = LayoutsResponseSchema.parse((await s.api(full.secret, '/layouts')).json())
    expect(layouts.items).toEqual([
      expect.objectContaining({
        id: s.ids.layout,
        name: 'Home',
        revision: s.ids.layoutRevision,
        appCount: 5,
        isDefault: true,
      }),
    ])
    expect((await s.api(empty.secret, '/layouts')).json().items).toEqual([
      expect.objectContaining({ id: s.ids.emptyLayout, appCount: 0, isDefault: false }),
    ])
  })
})

describe('who gets in', () => {
  it('refuses no credential, a malformed one, an unknown one, an expired one and a revoked one', async () => {
    for (const secret of [
      undefined,
      '',
      'not-a-credential',
      'fha_short',
      `fha_${'A'.repeat(43)}`,
      `${s.credentials.full.secret}x`,
    ])
      expectError(await call('summary', secret), 'unauthorized')
    expectError(await call('summary', s.credentials.expired.secret), 'expired')
    expectError(await call('summary', s.credentials.revoked.secret), 'revoked')
    // The same for every route, including ones that do not exist.
    for (const name of Object.keys(ASSISTANT_ROUTES) as AssistantRouteName[]) {
      expectError(await call(name, undefined), 'unauthorized')
      expectError(await call(name, s.credentials.revoked.secret), 'revoked')
    }
    expectError(await s.api(undefined, '/no/such/route'), 'unauthorized')
    expectError(await s.api(s.credentials.full.secret, '/no/such/route'), 'not_found')
    // The credential is only read from the Authorization header.
    const inQuery = await s.app.inject({ url: `/api/assistant/v1/summary?credential=${s.credentials.full.secret}` })
    expect(inQuery.statusCode).toBe(401)
    const basic = await s.app.inject({
      url: '/api/assistant/v1/summary',
      headers: { authorization: `Basic ${Buffer.from(`x:${s.credentials.full.secret}`).toString('base64')}` },
    })
    expect(basic.statusCode).toBe(401)
  })

  it('a signed-in owner or viewer is not a credential: a session cookie alone is refused', async () => {
    const withCookie = await s.app.inject({ url: '/api/assistant/v1/summary', headers: s.owner })
    expect(withCookie.statusCode).toBe(401)
    expect(ErrorBodySchema.parse(withCookie.json()).error.code).toBe('unauthorized')
    const post = await s.app.inject({
      method: 'POST',
      url: '/api/assistant/v1/proposals',
      headers: s.owner,
      payload: troubleshootingRequest(s, 'cookie-req-0001'),
    })
    expect(post.statusCode).toBe(401)
    // And the other way round: a credential opens nothing outside the assistant API.
    for (const url of ['/api/state', '/api/assistant', '/api/assistant/proposals', '/api/export', '/api/viewers']) {
      const res = await s.app.inject({ url, headers: { authorization: `Bearer ${s.credentials.full.secret}` } })
      expect(res.statusCode, url).toBe(401)
      expect(res.json().code, url).toBe('not_signed_in')
    }
  })

  it('notices a revocation, a narrowed grant and a removed layout on the very next request', async () => {
    const c = await s.credential('Soon narrowed', ALL_SCOPES, ['home', 'spare'])
    expect((await s.api(c.secret, '/layouts')).json().items).toHaveLength(2)
    await s.must('PATCH', `/api/assistant/credentials/${c.id}`, { layouts: ['spare'], scopes: ['status'] })
    expect((await s.api(c.secret, '/layouts')).json().items.map((l: any) => l.id)).toEqual([s.ids.emptyLayout])
    expectError(await s.api(c.secret, `/apps/${s.ids.upApp}`), 'not_found')
    expectError(await s.api(c.secret, '/changes'), 'forbidden_scope')
    await s.must('POST', `/api/assistant/credentials/${c.id}/revoke`, {})
    expectError(await s.api(c.secret, '/layouts'), 'revoked')
  })

  it('keeps answering in the contract’s error shape for a bad request', async () => {
    const { full } = s.credentials
    for (const path of [
      '/apps?limit=0',
      '/apps?limit=101',
      '/apps?status=broken',
      '/summary?layout=..%2Fstate',
      '/apps?cursor=abc',
    ])
      expectError(await s.api(full.secret, path), 'invalid_request')
    const notJson = await s.app.inject({
      method: 'POST',
      url: '/api/assistant/v1/proposals',
      headers: { authorization: `Bearer ${full.secret}`, 'content-type': 'application/json' },
      payload: '{not json',
    })
    expectError({ status: notJson.statusCode, json: () => notJson.json() }, 'invalid_request')
    // Someone without a credential learns nothing from sending a broken body.
    const anonymous = await s.app.inject({
      method: 'POST',
      url: '/api/assistant/v1/proposals',
      headers: { 'content-type': 'application/json' },
      payload: '{not json',
    })
    expect(anonymous.statusCode).toBe(401)
  })
})

describe('the owner’s switch, the request limit and what is kept', () => {
  it('answers "disabled" to a valid credential while the switch is off, and "unauthorized" to anyone else', async () => {
    const own = await seeded({ assistant: { requestsPerMinute: 5 } })
    try {
      const { full } = own.credentials
      await own.must('PUT', '/api/assistant', { enabled: false })
      for (const path of ['/whoami', '/summary', '/apps', '/layouts', '/changes']) {
        const res = await own.api(full.secret, path)
        expect(ErrorBodySchema.parse(res.json()).error.code, path).toBe('disabled')
        expect(res.status).toBe(403)
      }
      expect((await own.api(undefined, '/summary')).status).toBe(401)
      expect((await own.api(own.credentials.revoked.secret, '/summary')).json().error.code).toBe('revoked')
      await own.must('PUT', '/api/assistant', { enabled: true })

      // Five requests a minute for this credential; the sixth is told how long to wait.
      for (let i = 0; i < 5; i++) expect((await own.api(full.secret, '/summary')).status).toBe(200)
      const limited = await own.api(full.secret, '/summary')
      const error = ErrorBodySchema.parse(limited.json()).error
      expect(limited.status).toBe(429)
      expect(error.code).toBe('rate_limited')
      expect(error.retryAfterSeconds).toBeGreaterThanOrEqual(1)
      expect(limited.headers['retry-after']).toBe(String(error.retryAfterSeconds))
      // Another credential is not held back by it, and a minute later neither is this one.
      expect((await own.api(own.credentials.statusOnly.secret, '/summary')).status).toBe(200)
      own.clock.jump(61_000)
      expect((await own.api(full.secret, '/whoami')).status).toBe(200)
    } finally {
      await own.stop()
    }
  }, 120_000)

  it('a fresh installation has assistant access off', async () => {
    const { start, claim } = await import('./access-helpers.ts')
    const built = await start()
    const owner = await claim(built.app, built.dataDir)
    const state = (await built.app.inject({ url: '/api/assistant', headers: owner })).json()
    expect(state.enabled).toBe(false)
    expect(state.credentials).toEqual([])
    expect(state.defaults.scopes).toEqual(['status'])
    await built.app.close()
  })

  it('never stores or logs a credential in the clear', async () => {
    const lines: string[] = []
    const own = await seeded({
      logger: { level: 'trace', requests: true, stream: { write: (line) => void lines.push(line) } },
    })
    try {
      const secrets = Object.values(own.credentials).map((c) => c.secret)
      for (const secret of secrets) expect(secret).toMatch(CREDENTIAL_PATTERN)
      const { full } = own.credentials
      for (const path of ['/whoami', '/summary', '/apps', `/apps/${own.ids.downApp}`, '/changes', '/layouts', '/nope'])
        await own.api(full.secret, path)
      await own.api(full.secret, '/proposals', troubleshootingRequest(own, 'stored-req-0001'))
      await own.api(own.credentials.revoked.secret, '/summary')
      await own.api(`${full.secret}x`, '/summary')
      const rotated = (await own.must('POST', `/api/assistant/credentials/${full.id}/rotate`, {})).secret as string
      secrets.push(rotated)
      expect((await own.api(rotated, '/whoami')).status).toBe(200)

      // The log: requests were written, and no line holds a credential or the word "Bearer".
      const log = lines.join('')
      expect(log).toContain('/api/assistant/v1/summary')
      expect(log).not.toMatch(/fha_[A-Za-z0-9_-]{8,}/)
      expect(log.toLowerCase()).not.toContain('bearer')
      for (const secret of secrets) expect(log).not.toContain(secret.slice(4, 24))

      // The database, read as raw bytes after everything has been written to it.
      own.store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      const files = fs.readdirSync(own.dataDir, { recursive: true }) as string[]
      let scanned = 0
      for (const name of files) {
        const file = path.join(own.dataDir, name)
        if (!fs.statSync(file).isFile()) continue
        const bytes = fs.readFileSync(file).toString('latin1')
        scanned++
        for (const secret of secrets) {
          expect(bytes.includes(secret), `${name} holds a credential`).toBe(false)
          expect(bytes.includes(secret.slice(4)), `${name} holds a credential without its prefix`).toBe(false)
        }
      }
      expect(scanned).toBeGreaterThan(0)
      // What is kept: a verifier, and for the record which credential asked for which route. Nothing of the request.
      const rows = own.store.db.prepare('SELECT * FROM assistant_credentials').all() as any[]
      expect(rows.every((r) => /^[0-9a-f]{64}$/.test(r.verifier) && /^[0-9a-f]{12}$/.test(r.lookup))).toBe(true)
      const audit = own.store.db
        .prepare("SELECT event, account_id, detail FROM audit_log WHERE event LIKE 'assistant.%'")
        .all() as any[]
      expect(audit.map((a) => a.event)).toEqual(
        expect.arrayContaining([
          'assistant.summary',
          'assistant.whoami',
          'assistant.propose',
          'assistant.proposal.created',
          'assistant.refused.revoked',
          'assistant.refused.unauthorized',
        ]),
      )
      expect(audit.filter((a) => a.event === 'assistant.summary')[0].account_id).toBe(full.id)
      expect(JSON.stringify(audit)).not.toMatch(/Troubleshooting|Still down|limit=|fha_/)
      const listed = (await own.must('GET', '/api/assistant/credentials')).credentials.find(
        (c: any) => c.id === full.id,
      )
      expect(listed).toMatchObject({ lastUsedRoute: 'whoami', status: 'active' })
      expect(listed.useCount).toBeGreaterThanOrEqual(8)
      expect(listed.lastConnectionTestAt).not.toBeNull()
      expect(JSON.stringify(listed)).not.toContain('fha_')
    } finally {
      await own.stop()
    }
  }, 120_000)
})
