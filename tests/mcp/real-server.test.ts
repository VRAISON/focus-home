// The bridge against the REAL server: the built mcp/dist/focus-mcp.js as a subprocess, talking
// http to an isolated FOCUS Home that listens on a port of its own, with its data in a temporary
// folder. Nothing here is mocked except the world being watched: health checks run on a clock
// moved by hand and a scripted probe (see tests/assistant-helpers.ts).
//
// First the shared connection scenario (the same one tests/mcp/bridge.test.ts runs against the
// mock), then the whole workflow the assistant access exists for, with the owner's side done over
// http as the interface would do it.
//
// To refresh tests/mcp/transcript.real-server.example.json:
//   FOCUS_MCP_WRITE_TRANSCRIPT=1 npx vitest run tests/mcp/real-server.test.ts

import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ALL_SCOPES, PRIVATE_WORDS, type Seeded, seeded } from '../assistant-helpers.ts'
import { buildBridge, errorCode, openSession, REPO_ROOT, type Session, textOf } from './harness.ts'
import { defineBridgeScenario, type ScenarioTarget } from './scenario.ts'

/** Ports given to this area (see .release/PLAN.md). */
const REAL_PORTS = { scenario: 18340, hang: 18341, closed: 18342, workflow: 18343 } as const

async function listening(port: number): Promise<Seeded & { origin: string }> {
  // The shared scenario makes a few hundred calls within one frozen minute of the server's clock.
  // The request limit has its own test (tests/assistant-api.test.ts) and is set aside here.
  const s = await seeded({ assistant: { requestsPerMinute: 100_000 } })
  await s.app.listen({ port, host: '127.0.0.1' })
  return { ...s, origin: `http://127.0.0.1:${port}` }
}

async function startRealTarget(): Promise<ScenarioTarget> {
  const s = await listening(REAL_PORTS.scenario)
  const idOf = new Map(Object.values(s.credentials).map((c) => [c.secret, c.id]))
  const secrets = Object.fromEntries(Object.entries(s.credentials).map(([k, c]) => [k, c.secret]))
  return {
    origin: s.origin,
    credentials: secrets as ScenarioTarget['credentials'],
    ids: s.ids,
    revoke: async (credential) => {
      await s.must('POST', `/api/assistant/credentials/${idOf.get(credential)}/revoke`, {})
    },
    proposalCount: async () => s.ctx.assistant.proposals.count(),
    stop: () => s.stop(),
  }
}

defineBridgeScenario('real server', startRealTarget, { hang: REAL_PORTS.hang, closed: REAL_PORTS.closed })

describe('focus-mcp over stdio: the whole workflow against the real server', () => {
  let s: Seeded & { origin: string }
  let full: Session
  const sessions: Session[] = []

  const session = async (credential: string) => {
    const opened = await openSession({ origin: s.origin, credential })
    sessions.push(opened)
    return opened
  }
  /** The owner, over http on the real port, the way the interface talks to the server. */
  const owner = async (method: string, url: string, body?: unknown) => {
    const res = await fetch(s.origin + url, {
      method,
      headers: {
        cookie: s.owner.cookie,
        'x-focus': '1',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
    })
    return { status: res.status, json: (await res.json().catch(() => null)) as any }
  }
  const request = (requestId: string, extra: Record<string, unknown> = {}) => ({
    requestId,
    baseLayoutId: s.ids.layout,
    baseRevision: s.ids.layoutRevision,
    title: 'Troubleshooting',
    groups: [{ title: 'Still down', appIds: [s.ids.downApp] }],
    favorites: [s.ids.downApp],
    note: 'What was still down this morning. Home is left alone.',
    ...extra,
  })

  beforeAll(async () => {
    buildBridge()
    s = await listening(REAL_PORTS.workflow)
    full = await session(s.credentials.full.secret)
  }, 120_000)

  afterAll(async () => {
    for (const opened of sessions) await opened.close().catch(() => {})
    await s?.stop()
  })

  it('summary, changes, history, a proposal, the owner’s review, approval as a copy, and undo', async () => {
    // 1. "Is anything wrong at home?"
    const summary = await full.call('focus_get_summary')
    expect(summary.isError).toBeFalsy()
    expect(summary.structuredContent).toMatchObject({
      overall: 'attention',
      counts: { total: 5, down: 1, warning: 1, up: 2, unmonitored: 1 },
      openIncidents: 1,
      observer: 'FOCUS on test-box',
    })

    // 2. "What changed since yesterday?"
    const changes = (await full.call('focus_get_changes', { since: '2026-12-31T04:00:00Z' })).structuredContent as any
    const story = changes.items.map((i: any) => `${i.name}: ${i.type}`)
    expect(story).toEqual(expect.arrayContaining(['Media Player: down', 'Media Player: recovered', 'File Share: down']))
    const down = (await full.call('focus_list_apps', { status: ['down'] })).structuredContent as any
    expect(down.items.map((a: any) => a.name)).toEqual(['File Share'])

    // 3. "Since when, and how bad?"
    const app = (await full.call('focus_get_app', { appId: s.ids.downApp })).structuredContent as any
    expect(app.app).toMatchObject({ state: 'down', reason: 'timeout', link: 'https://files.home.example/browse' })
    const history = await full.call('focus_get_history', {
      appId: s.ids.downApp,
      from: '2027-01-01T01:00:00Z',
      to: '2027-01-01T04:00:00Z',
    })
    const past = history.structuredContent as any
    expect(past.checks.ok).toBeGreaterThan(0)
    expect(past.checks.fail).toBeGreaterThan(0)
    expect(past.okRatio).toBeLessThan(1)
    expect(past.coverage.ratio).toBeGreaterThan(0.9)

    // 4. "Make me a troubleshooting view."
    const layoutsBefore = (await owner('GET', '/api/state')).json.profiles.map((p: any) => p.id)
    const proposed = await full.call('focus_propose_layout', request('workflow-req-0001'))
    expect(proposed.isError).toBeFalsy()
    const { proposal } = proposed.structuredContent as any
    expect(proposal.status).toBe('draft')
    expect(proposal.reviewUrl).toBe(`${s.origin}/?proposal=${proposal.id}`)
    expect(textOf(proposed)).toContain('changes nothing until the owner approves')
    // Nothing exists yet, and the assistant has no tool that could change that.
    expect((await owner('GET', '/api/state')).json.profiles.map((p: any) => p.id)).toEqual(layoutsBefore)
    const tools = (await full.client.listTools()).tools.map((t) => t.name)
    expect(tools.join(' ')).not.toMatch(/approve|apply|undo|reject/)
    // The credential cannot approve over http either.
    const byCredential = await fetch(`${s.origin}/api/assistant/proposals/${proposal.id}/approve`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${s.credentials.full.secret}`,
        'x-focus': '1',
        'content-type': 'application/json',
      },
      body: '{}',
    })
    expect(byCredential.status).toBe(401)

    // 5. The owner opens the review link and reads what would change.
    const review = (await owner('GET', `/api/assistant/proposals/${proposal.id}`)).json.proposal
    expect(review).toMatchObject({
      title: 'Troubleshooting',
      status: 'draft',
      canApprove: true,
      createdBy: { name: 'Test laptop (full)' },
      baseLayout: { id: 'home', name: 'Home', changed: false },
    })
    expect(review.diff.summary[0]).toBe(
      'Creates a new private layout "Troubleshooting" with 1 app in 1 group. "Home" is not changed.',
    )
    expect(review.after).toEqual([
      expect.objectContaining({
        title: 'Still down',
        apps: [expect.objectContaining({ name: 'File Share', favorite: true })],
      }),
    ])

    // 6. The owner approves. By default that makes a private copy.
    const homeBefore = (await owner('GET', '/api/state?profile=home')).json.profile
    const approved = await owner('POST', `/api/assistant/proposals/${proposal.id}/approve`, {})
    expect(approved.status).toBe(200)
    expect(approved.json.proposal.applied).toMatchObject({ mode: 'copy', layoutId: 'troubleshooting' })
    const made = (await owner('GET', '/api/state?profile=troubleshooting')).json.profile
    expect(made).toMatchObject({ id: 'troubleshooting', name: 'Troubleshooting' })
    expect(made.apps.map((a: any) => a.name)).toEqual(['File Share'])
    expect((await owner('GET', '/api/state?profile=home')).json.profile).toEqual(homeBefore)
    // The copy is the owner's. The assistant's view has not grown.
    const visible = (await full.call('focus_list_layouts')).structuredContent as any
    expect(visible.items.map((l: any) => l.id)).toEqual([s.ids.layout])
    expect(visible.items[0].revision).toBe(s.ids.layoutRevision)
    expect(((await full.call('focus_get_summary')).structuredContent as any).counts.total).toBe(5)

    // 7. The owner changes their mind. Everything is as it was.
    const undone = await owner('POST', `/api/assistant/proposals/${proposal.id}/undo`, {})
    expect(undone.status).toBe(200)
    expect(undone.json.proposal.status).toBe('undone')
    const after = (await owner('GET', '/api/state?profile=troubleshooting')).json
    expect(after.profiles.map((p: any) => p.id)).toEqual(layoutsBefore)
    expect(after.profile.id).not.toBe('troubleshooting')
    expect((await owner('GET', '/api/state?profile=home')).json.profile).toEqual(homeBefore)
  })

  it('a request ID cannot be used twice, and a draft against an older revision is refused', async () => {
    const again = await full.call('focus_propose_layout', request('workflow-req-0001'))
    expect(errorCode(again)).toBe('conflict')
    expect(textOf(again)).toContain('already exists')

    // The owner rearranges Home. The assistant's revision is now out of date.
    const home = (await owner('GET', '/api/state?profile=home')).json.profile
    const renamed = {
      ...home,
      apps: home.apps.map((a: any) => (a.id === 'printer' ? { ...a, name: 'Office Printer' } : a)),
    }
    expect((await owner('PUT', '/api/profiles/home', renamed)).status).toBe(200)
    const count = s.ctx.assistant.proposals.count()
    const stale = await full.call('focus_propose_layout', request('workflow-req-0002'))
    expect(errorCode(stale)).toBe('conflict')
    expect(textOf(stale)).toContain('layout changed')
    expect(s.ctx.assistant.proposals.count()).toBe(count)
    // Reading the layouts again gives the new revision, and with it the draft is accepted.
    const layouts = (await full.call('focus_list_layouts')).structuredContent as any
    const revision = layouts.items[0].revision
    expect(revision).not.toBe(s.ids.layoutRevision)
    const fresh = await full.call('focus_propose_layout', request('workflow-req-0002', { baseRevision: revision }))
    expect(fresh.isError).toBeFalsy()
    expect(s.ctx.assistant.proposals.count()).toBe(count + 1)
  })

  it('each credential sees its own layouts and nothing of any other', async () => {
    const lab = await s.credential('Lab tablet', ALL_SCOPES, ['lab'])
    const onLab = await session(lab.secret)
    const summary = (await onLab.call('focus_get_summary')).structuredContent as any
    expect(summary.counts).toMatchObject({ total: 1, down: 1 })
    const apps = (await onLab.call('focus_list_apps')).structuredContent as any
    expect(apps.items.map((a: any) => a.name)).toEqual(['Private Lab Console'])
    expect(((await onLab.call('focus_list_layouts')).structuredContent as any).items.map((l: any) => l.id)).toEqual([
      s.ids.hiddenLayout,
    ])
    // What the other credential works with does not exist for this one, and the other way round.
    for (const id of [s.ids.downApp, s.ids.upApp])
      expect(errorCode(await onLab.call('focus_get_app', { appId: id }))).toBe('not_found')
    expect(errorCode(await onLab.call('focus_get_summary', { layoutId: s.ids.layout }))).toBe('not_found')
    expect(errorCode(await onLab.call('focus_propose_layout', request('workflow-lab-0001')))).toBe('not_found')
    expect(errorCode(await full.call('focus_get_app', { appId: s.ids.hiddenApp }))).toBe('not_found')
    expect(errorCode(await full.call('focus_get_app', { appId: s.ids.cupboardApp }))).toBe('not_found')

    // Everything the "Home" credential was ever told, in this whole file: no private word in it.
    const reads = [
      await full.call('focus_get_summary'),
      await full.call('focus_list_apps', { limit: 100 }),
      await full.call('focus_list_apps', { query: 'lab' }),
      await full.call('focus_list_apps', { query: 'cupboard' }),
      await full.call('focus_get_changes', { limit: 100 }),
      await full.call('focus_list_layouts'),
    ]
    const told = JSON.stringify([reads, full.transcript])
    for (const word of PRIVATE_WORDS) expect(told, word).not.toContain(word)

    // With status only: states and IDs, nothing else, and the other tools are refused.
    const plain = await session(s.credentials.statusOnly.secret)
    const list = await plain.call('focus_list_apps')
    expect(JSON.stringify(list)).not.toMatch(/File Share|Media|Storage|https?:/)
    expect(errorCode(await plain.call('focus_get_changes'))).toBe('forbidden_scope')
    expect(errorCode(await plain.call('focus_propose_layout', request('workflow-plain-0001')))).toBe('forbidden_scope')
  })

  it('expired, revoked, and switched off by the owner: each is said plainly, each takes effect at once', async () => {
    expect(errorCode(await (await session(s.credentials.expired.secret)).call('focus_get_summary'))).toBe('expired')
    expect(errorCode(await (await session(s.credentials.revoked.secret)).call('focus_get_summary'))).toBe('revoked')

    const tablet = await session(s.credentials.revocable.secret)
    expect((await tablet.call('focus_get_summary')).isError).toBeFalsy()

    // The owner switches assistant access off: every credential is refused, none is deleted.
    expect((await owner('PUT', '/api/assistant', { enabled: false })).status).toBe(200)
    for (const opened of [full, tablet]) {
      const off = await opened.call('focus_get_summary')
      expect(errorCode(off)).toBe('disabled')
      expect(textOf(off)).toContain('switched off')
    }
    expect(errorCode(await full.call('focus_propose_layout', request('workflow-off-0001')))).toBe('disabled')
    expect((await owner('PUT', '/api/assistant', { enabled: true })).status).toBe(200)
    expect((await full.call('focus_get_summary')).isError).toBeFalsy()

    // The owner revokes one credential: the next call with it fails, the other carries on.
    expect((await owner('POST', `/api/assistant/credentials/${s.credentials.revocable.id}/revoke`, {})).status).toBe(
      200,
    )
    expect(errorCode(await tablet.call('focus_get_summary'))).toBe('revoked')
    expect((await full.call('focus_get_summary')).isError).toBeFalsy()

    // The owner can see that the connection was tested, and when each credential was last used.
    const listed = (await owner('GET', '/api/assistant/credentials')).json.credentials
    const mine = listed.find((c: any) => c.id === s.credentials.full.id)
    expect(mine).toMatchObject({ status: 'active', lastUsedRoute: 'summary' })
    expect(JSON.stringify(listed)).not.toContain('fha_')
  })

  it('kept every credential out of everything the bridge wrote', () => {
    const everything = JSON.stringify(sessions.map((opened) => [opened.stderr(), opened.transcript]))
    for (const credential of Object.values(s.credentials)) expect(everything).not.toContain(credential.secret)
    expect(everything).not.toMatch(/fha_[A-Za-z0-9_-]{8,}/)
    for (const opened of sessions) expect(opened.protocolErrors).toEqual([])
  })

  it('records an example transcript of the workflow, with made-up values only', async () => {
    const own = await listening(REAL_PORTS.workflow + 1)
    const session = await openSession({ origin: own.origin, credential: own.credentials.full.secret })
    const denied = await openSession({ origin: own.origin, credential: own.credentials.statusOnly.secret })
    try {
      await session.client.listTools()
      await session.call('focus_get_summary')
      await session.call('focus_get_changes', { since: '2026-12-31T04:00:00Z' })
      await session.call('focus_list_apps', { status: ['down'] })
      await session.call('focus_get_app', { appId: own.ids.downApp })
      await session.call('focus_get_history', {
        appId: own.ids.downApp,
        from: '2027-01-01T03:50:00Z',
        to: '2027-01-01T04:00:00Z',
      })
      await session.call('focus_list_layouts')
      const proposed = await session.call('focus_propose_layout', {
        requestId: 'example-request-0001',
        baseLayoutId: own.ids.layout,
        baseRevision: own.ids.layoutRevision,
        title: 'Troubleshooting',
        groups: [{ title: 'Still down', appIds: [own.ids.downApp] }],
        favorites: [own.ids.downApp],
        note: 'What was still down this morning. Home is left alone.',
      })
      const id = (proposed.structuredContent as any).proposal.id
      const review = (await own.must('GET', `/api/assistant/proposals/${id}`)).proposal
      const approved = (await own.must('POST', `/api/assistant/proposals/${id}/approve`, {})).proposal
      await session.call('focus_list_layouts')
      const undone = (await own.must('POST', `/api/assistant/proposals/${id}/undo`, {})).proposal
      await session.call('focus_get_app', { appId: own.ids.hiddenApp })
      await denied.call('focus_list_apps', { status: ['down'] })
      await denied.call('focus_get_changes')
      await own.must('PUT', '/api/assistant', { enabled: false })
      await session.call('focus_get_summary')

      const sanitize = (value: unknown) =>
        JSON.parse(JSON.stringify(value).split(own.origin).join('https://focus.home.example'))
      const transcript = {
        about:
          'One run of the SDK MCP client against focus-mcp over stdio, with a real FOCUS Home server on a temporary data folder. All names, hosts and times are made up; the IDs are the opaque ones that installation gave out. tools/list is shortened to names and annotations. "owner" holds what the owner saw and did in between, over the owner-only API.',
        bridge: session.client.getServerVersion(),
        sessions: [
          { credential: 'all permissions, layout "Home" only', messages: sanitize(shorten(session)) },
          { credential: 'status only (the default grant)', messages: sanitize(shorten(denied)) },
        ],
        owner: sanitize({
          review: {
            title: review.title,
            createdBy: review.createdBy.name,
            diff: review.diff,
            before: review.before,
            after: review.after,
          },
          afterApproval: { status: approved.status, applied: approved.applied },
          afterUndo: { status: undone.status, applied: undone.applied },
        }),
      }
      const text = `${JSON.stringify(transcript, null, 2)}\n`
      for (const credential of Object.values(own.credentials)) expect(text).not.toContain(credential.secret)
      expect(text).not.toMatch(/fha_|127\.0\.0\.1|localhost|Bearer|hunter2|token=/i)
      for (const word of PRIVATE_WORDS) expect(text, word).not.toContain(word)
      expect(text).toContain('https://focus.home.example/?proposal=')
      expect(text).toContain('"code": "disabled"')
      if (process.env.FOCUS_MCP_WRITE_TRANSCRIPT === '1')
        fs.writeFileSync(path.join(REPO_ROOT, 'tests', 'mcp', 'transcript.real-server.example.json'), text)
    } finally {
      await session.close()
      await denied.close()
      await own.stop()
    }
  }, 60_000)
})

/** Keep the transcript readable: tools/list becomes names and annotations, without the long schemas. */
function shorten(session: Session) {
  return session.transcript.map(({ from, message }) => {
    const tools = (message as any).result?.tools as any[] | undefined
    if (!tools) return { from, message }
    return {
      from,
      message: {
        ...message,
        result: {
          tools: tools.map((t) => ({
            name: t.name,
            annotations: t.annotations,
            inputSchema: `(left out: ${Object.keys(t.inputSchema.properties ?? {}).join(', ') || 'no fields'})`,
            outputSchema: '(left out)',
          })),
        },
      },
    }
  })
}
