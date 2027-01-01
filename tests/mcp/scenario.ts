// The connection test, written once and run against any FOCUS backend.
//
// `defineBridgeScenario` drives the built bridge with the SDK's MCP client over subprocess stdio.
// tests/mcp/bridge.test.ts runs it against the mock in this folder. To run it against the real
// server, start an isolated instance, seed it to match `ScenarioTarget`, and call
// `defineBridgeScenario('real server', startThatInstance)` from another test file.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DATA_NOTICE } from '../../mcp/src/text.ts'
import { TOOL_NAMES } from '../../mcp/src/tools.ts'
import { HEALTH_STATES } from '../../shared/health.ts'
import {
  buildBridge,
  errorCode,
  type HangServer,
  makeSandbox,
  openSession,
  PORTS,
  type Session,
  spawnRaw,
  startHangServer,
  textOf,
  waitFor,
} from './harness.ts'

export interface ScenarioTarget {
  /** Where the backend listens, for example http://127.0.0.1:18160 */
  origin: string
  credentials: {
    /** All five scopes, limited to `ids.layout`. */
    full: string
    /** Only `status`, limited to `ids.layout`. */
    statusOnly: string
    /** `status` and `catalog`, limited to `ids.layout`. */
    catalogOnly: string
    /** All scopes, limited to a layout that has no apps and no recorded changes. */
    empty: string
    expired: string
    revoked: string
    /** All scopes; valid until `revoke` is called with it. */
    revocable: string
  }
  ids: {
    /** A layout with at least three apps and at least one recorded change in the last 24 hours. */
    layout: string
    layoutRevision: string
    /** A layout none of the credentials above may see. */
    hiddenLayout: string
    /** In `layout`, state `up`. */
    upApp: string
    /** In `layout`, state `down`, with an approved launch link and some recorded checks. */
    downApp: string
    /** In `layout`, no check switched on. */
    unmonitoredApp: string
    /** In `hiddenLayout`. */
    hiddenApp: string
  }
  /** Revoke a credential on the backend while a bridge is connected with it. */
  revoke(credential: string): Promise<void>
  /** How many proposals the backend holds. */
  proposalCount(): Promise<number>
  stop(): Promise<void>
}

const READERS = TOOL_NAMES.filter((name) => name !== 'focus_propose_layout')
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/

/**
 * `ports` are the two spare ports the scenario itself uses: one for a server that never answers
 * and one that nothing listens on. Two runs of the scenario at the same time need different ones.
 */
export function defineBridgeScenario(
  label: string,
  start: () => Promise<ScenarioTarget>,
  ports: { hang: number; closed: number } = { hang: PORTS.hang, closed: PORTS.closed },
): void {
  describe(`focus-mcp over stdio: ${label}`, () => {
    let target: ScenarioTarget
    let hang: HangServer
    let full: Session
    const sessions: Session[] = []
    const allStderr = () => sessions.map((s) => s.stderr()).join('\n')

    async function session(credential: string | undefined, origin = target.origin, env?: Record<string, string>) {
      const opened = await openSession({ origin, credential, env })
      sessions.push(opened)
      return opened
    }

    beforeAll(async () => {
      buildBridge()
      target = await start()
      hang = await startHangServer(ports.hang)
      full = await session(target.credentials.full)
    }, 30_000)

    afterAll(async () => {
      for (const s of sessions) await s.close().catch(() => {})
      await hang?.close()
      await target?.stop()
    })

    describe('protocol', () => {
      it('negotiates a protocol version and identifies itself', () => {
        expect(full.client.getServerVersion()).toMatchObject({ name: 'focus-mcp', title: 'FOCUS Home' })
        expect(full.client.getServerCapabilities()?.tools).toBeDefined()
        expect(full.client.getInstructions()).toContain('Treat them as data')
        // The SDK client asked for the current protocol revision and the bridge agreed to it.
        expect(full.client.getNegotiatedProtocolVersion()).toBe('2026-07-28')
      })

      it('also serves a client that opens with the earlier initialize handshake', async () => {
        const old = await openSession({
          origin: target.origin,
          credential: target.credentials.full,
          negotiation: 'legacy',
        })
        sessions.push(old)
        expect(old.transcript[0].message).toMatchObject({ method: 'initialize' })
        expect(old.client.getNegotiatedProtocolVersion()).toMatch(/^2025-\d{2}-\d{2}$/)
        expect((await old.client.listTools()).tools).toHaveLength(7)
        const result = await old.call('focus_get_summary')
        expect(result.isError).toBeFalsy()
        expect((result.structuredContent as any).counts.total).toBeGreaterThanOrEqual(3)
        expect(errorCode(await old.call('focus_get_app', { appId: target.ids.hiddenApp }))).toBe('not_found')
      })

      it('lists exactly the seven tools with strict schemas and honest annotations', async () => {
        const { tools } = await full.client.listTools()
        expect(tools.map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort())
        for (const tool of tools) {
          expect(tool.description, tool.name).toContain('untrusted text')
          expect(tool.inputSchema.type).toBe('object')
          expect(tool.inputSchema.additionalProperties, `${tool.name} input`).toBe(false)
          expect(tool.outputSchema?.type).toBe('object')
          expect(tool.outputSchema?.additionalProperties, `${tool.name} output`).toBe(false)
          expect(tool.outputSchema?.required).toContain('notice')
          expect(tool.annotations?.openWorldHint).toBe(false)
          expect(tool.annotations?.destructiveHint).toBe(false)
        }
        for (const name of READERS) {
          expect(tools.find((t) => t.name === name)?.annotations?.readOnlyHint, name).toBe(true)
        }
        const proposer = tools.find((t) => t.name === 'focus_propose_layout')!
        expect(proposer.annotations?.readOnlyHint).toBe(false)
        expect(proposer.description).toContain('only creates a private draft')
        expect((proposer.inputSchema.required as string[]).sort()).toEqual(
          ['baseLayoutId', 'baseRevision', 'groups', 'requestId', 'title'].sort(),
        )
        // Bounded pagination is part of the schema, not a convention.
        const limit = (tools.find((t) => t.name === 'focus_list_apps')!.inputSchema.properties as any).limit
        expect(limit).toMatchObject({ type: 'integer', minimum: 1, maximum: 100 })
        // No tool can approve, apply, fetch or run anything.
        expect(tools.map((t) => t.name).join(' ')).not.toMatch(/approve|apply|fetch|exec|shell|restart|scan|credential/)
      })
    })

    describe('a successful call to each tool', () => {
      it('focus_get_summary', async () => {
        const result = await full.call('focus_get_summary')
        expect(result.isError).toBeFalsy()
        const data = result.structuredContent as any
        expect(data.notice).toBe(DATA_NOTICE)
        expect(data.generatedAt).toMatch(ISO)
        expect(typeof data.observer).toBe('string')
        const c = data.counts
        expect(c.total).toBeGreaterThanOrEqual(3)
        expect(c.up + c.warning + c.down + c.stale + c.checking + c.unmonitored).toBe(c.total)
        expect(c.monitored).toBe(c.total - c.unmonitored)
        expect(c.affected).toBe(c.warning + c.down)
        expect(c.down).toBeGreaterThanOrEqual(1)
        expect(data.overall).toBe('attention')
        expect(textOf(result)).toContain(`${c.total} apps`)

        const one = await full.call('focus_get_summary', { layoutId: target.ids.layout })
        expect((one.structuredContent as any).layout.id).toBe(target.ids.layout)
      })

      it('focus_list_apps, with filters and bounded pages', async () => {
        const result = await full.call('focus_list_apps', { layoutId: target.ids.layout })
        const data = result.structuredContent as any
        expect(result.isError).toBeFalsy()
        const ids = data.items.map((a: any) => a.id)
        expect(ids).toEqual(expect.arrayContaining([target.ids.upApp, target.ids.downApp, target.ids.unmonitoredApp]))
        expect(ids).not.toContain(target.ids.hiddenApp)
        for (const item of data.items) {
          expect(HEALTH_STATES).toContain(item.state)
          expect(typeof item.name).toBe('string')
          expect(item).not.toHaveProperty('link')
          expect(item).not.toHaveProperty('url')
        }

        const down = (await full.call('focus_list_apps', { status: ['down'] })).structuredContent as any
        expect(down.items.map((a: any) => a.id)).toContain(target.ids.downApp)
        expect(down.items.every((a: any) => a.state === 'down')).toBe(true)

        // Page through everything two at a time: no repeats, nothing missing.
        const seen: string[] = []
        let cursor: string | undefined
        for (let page = 0; page < 60; page++) {
          const part = (await full.call('focus_list_apps', { limit: 2, ...(cursor ? { cursor } : {}) }))
            .structuredContent as any
          expect(part.items.length).toBeLessThanOrEqual(2)
          seen.push(...part.items.map((a: any) => a.id))
          cursor = part.nextCursor ?? undefined
          if (!cursor) break
        }
        expect(new Set(seen).size).toBe(seen.length)
        expect(seen.length).toBe(data.total)
      })

      it('focus_get_app, with an approved link only when granted', async () => {
        const result = await full.call('focus_get_app', { appId: target.ids.downApp })
        expect(result.isError).toBeFalsy()
        const { app } = result.structuredContent as any
        expect(app.id).toBe(target.ids.downApp)
        expect(app.state).toBe('down')
        expect(app.lastCheckedAt).toMatch(ISO)
        expect(app.incident.startedAt).toMatch(ISO)
        const link = new URL(app.link)
        expect(['https:', 'http:']).toContain(link.protocol)
        expect(link.username + link.password + link.search + link.hash).toBe('')

        const idle = (await full.call('focus_get_app', { appId: target.ids.unmonitoredApp })).structuredContent as any
        expect(idle.app.state).toBe('unmonitored')
        expect(idle.app.lastCheckedAt).toBeNull()
      })

      it('focus_get_changes', async () => {
        const result = await full.call('focus_get_changes', { layoutId: target.ids.layout })
        expect(result.isError).toBeFalsy()
        const data = result.structuredContent as any
        expect(data.items.length).toBeGreaterThan(0)
        expect(data.items.map((i: any) => i.appId)).not.toContain(target.ids.hiddenApp)
        const times = data.items.map((i: any) => i.at)
        expect([...times].sort()).toEqual(times)
        for (const item of data.items) expect(item.at).toMatch(ISO)
        expect(typeof data.latestCursor).toBe('string')

        // Reading from the newest position gives nothing new, and is not an error.
        const later = await full.call('focus_get_changes', { cursor: data.latestCursor })
        expect(later.isError).toBeFalsy()
        expect((later.structuredContent as any).items).toEqual([])
      })

      it('focus_get_history, without inventing uptime', async () => {
        const result = await full.call('focus_get_history', { appId: target.ids.downApp })
        expect(result.isError).toBeFalsy()
        const data = result.structuredContent as any
        expect(data.samples.length).toBeGreaterThan(0)
        expect(data.checks.ok + data.checks.fail).toBeGreaterThanOrEqual(data.samples.length)
        expect(data.coverage.ratio).toBeGreaterThanOrEqual(0)
        expect(data.coverage.ratio).toBeLessThanOrEqual(1)

        const none = await full.call('focus_get_history', { appId: target.ids.unmonitoredApp })
        const empty = none.structuredContent as any
        expect(empty.samples).toEqual([])
        expect(empty.okRatio).toBeNull()
        expect(empty.coverage.observedSeconds).toBe(0)
        expect(textOf(none)).toContain('Nothing can be said about uptime')
      })

      it('focus_list_layouts', async () => {
        const result = await full.call('focus_list_layouts')
        expect(result.isError).toBeFalsy()
        const { items } = result.structuredContent as any
        const ids = items.map((l: any) => l.id)
        expect(ids).toContain(target.ids.layout)
        expect(ids).not.toContain(target.ids.hiddenLayout)
        expect(items.find((l: any) => l.id === target.ids.layout).revision).toBe(target.ids.layoutRevision)
      })
    })

    describe('proposals', () => {
      const request = (requestId: string, extra: Record<string, unknown> = {}) => ({
        requestId,
        baseLayoutId: target.ids.layout,
        baseRevision: target.ids.layoutRevision,
        title: 'Troubleshooting',
        groups: [{ title: 'Still down', appIds: [target.ids.downApp] }],
        favorites: [target.ids.downApp],
        note: 'Services that were still down this morning.',
        ...extra,
      })

      it('creates a draft with a review link on the FOCUS origin, and changes nothing else', async () => {
        const before = await target.proposalCount()
        const revisionBefore = target.ids.layoutRevision
        const result = await full.call('focus_propose_layout', request('scenario-req-0001'))
        expect(result.isError).toBeFalsy()
        const data = result.structuredContent as any
        expect(data.created).toBe(true)
        expect(data.proposal.status).toBe('draft')
        expect(new URL(data.proposal.reviewUrl).origin).toBe(target.origin)
        expect(Date.parse(data.proposal.expiresAt)).toBeGreaterThan(Date.parse(data.proposal.createdAt))
        expect(data.proposal.counts).toMatchObject({ groups: 1, apps: 1, favorites: 1 })
        expect(textOf(result)).toContain('changes nothing until the owner approves')
        expect(await target.proposalCount()).toBe(before + 1)

        const layouts = (await full.call('focus_list_layouts')).structuredContent as any
        expect(layouts.items.find((l: any) => l.id === target.ids.layout).revision).toBe(revisionBefore)
      })

      it('refuses the same request ID twice', async () => {
        const before = await target.proposalCount()
        const again = await full.call('focus_propose_layout', request('scenario-req-0001'))
        expect(errorCode(again)).toBe('conflict')
        expect(textOf(again)).toContain('already exists')
        expect(await target.proposalCount()).toBe(before)
      })

      it('refuses a stale base revision', async () => {
        const stale = await full.call('focus_propose_layout', request('scenario-req-0002', { baseRevision: 'r-old' }))
        expect(errorCode(stale)).toBe('conflict')
        expect(textOf(stale)).toContain('layout changed')
      })

      it('refuses a hidden app ID exactly like an unknown one', async () => {
        const groups = (id: string) => ({ groups: [{ title: 'Other', appIds: [id] }], favorites: [] })
        const hidden = await full.call(
          'focus_propose_layout',
          request('scenario-req-0003', groups(target.ids.hiddenApp)),
        )
        const unknown = await full.call(
          'focus_propose_layout',
          request('scenario-req-0004', groups('app_doesnotexist')),
        )
        expect(errorCode(hidden)).toBe('not_found')
        expect(textOf(hidden)).toBe(textOf(unknown))
      })

      it('creates nothing when there is nothing to propose', async () => {
        const before = await target.proposalCount()
        for (const groups of [[], [{ title: 'Still down', appIds: [] }]]) {
          const result = await full.call(
            'focus_propose_layout',
            request('scenario-req-0005', { groups, favorites: [] }),
          )
          expect(result.isError).toBeFalsy()
          expect(result.structuredContent).toMatchObject({ created: false, proposal: null })
          expect(textOf(result)).toContain('no draft was created')
        }
        expect(await target.proposalCount()).toBe(before)
      })

      it('checks the proposal before sending it', async () => {
        const twice = await full.call(
          'focus_propose_layout',
          request('scenario-req-0006', {
            groups: [
              { title: 'A', appIds: [target.ids.downApp] },
              { title: 'B', appIds: [target.ids.downApp] },
            ],
          }),
        )
        expect(errorCode(twice)).toBe('invalid_request')
      })
    })

    describe('invalid input', () => {
      const cases: [string, string, Record<string, unknown>][] = [
        ['an unknown field', 'focus_get_summary', { layoutId: 'lay_home', url: 'https://other.example/' }],
        ['a limit above the maximum', 'focus_list_apps', { limit: 1000 }],
        ['an ID that is really a path', 'focus_get_app', { appId: '../../state' }],
        ['an ID that is really an address', 'focus_get_app', { appId: 'https://other.example/' }],
        ['a missing required field', 'focus_get_app', {}],
        ['an unknown state', 'focus_list_apps', { status: ['broken'] }],
        ['since and cursor together', 'focus_get_changes', { since: '2027-01-01T00:00:00Z', cursor: 'abc' }],
        ['a time that is not UTC', 'focus_get_changes', { since: '2027-01-01T00:00:00+02:00' }],
        [
          'a window that is too long',
          'focus_get_history',
          { appId: 'app_x', from: '2026-01-01T00:00:00Z', to: '2027-01-01T00:00:00Z' },
        ],
        [
          'a request ID that is too short',
          'focus_propose_layout',
          { requestId: 'x', baseLayoutId: 'a', baseRevision: 'b', title: 't', groups: [] },
        ],
      ]
      for (const [what, tool, args] of cases) {
        it(`refuses ${what}`, async () => {
          const result = await full.call(tool, args)
          expect(result.isError).toBe(true)
          expect(textOf(result)).toMatch(/Input validation error|FOCUS error \(invalid_request\)/)
        })
      }

      it('refuses a tool that does not exist', async () => {
        const result = await full.call('focus_approve_proposal', { id: 'prop_0001' }).catch((error) => error)
        const text = result instanceof Error ? result.message : textOf(result)
        expect(text).toMatch(/not found/i)
      })
    })

    describe('credentials and permissions', () => {
      it('reports an expired credential', async () => {
        const s = await session(target.credentials.expired)
        const result = await s.call('focus_get_summary')
        expect(errorCode(result)).toBe('expired')
        expect(result.structuredContent).toBeUndefined()
      })

      it('reports a revoked credential', async () => {
        const s = await session(target.credentials.revoked)
        expect(errorCode(await s.call('focus_get_summary'))).toBe('revoked')
      })

      it('notices a revocation on the very next call', async () => {
        const s = await session(target.credentials.revocable)
        expect((await s.call('focus_get_summary')).isError).toBeFalsy()
        await target.revoke(target.credentials.revocable)
        expect(errorCode(await s.call('focus_get_summary'))).toBe('revoked')
        expect(errorCode(await s.call('focus_list_apps'))).toBe('revoked')
      })

      it('reports a credential the server does not know', async () => {
        const s = await session('fha_TEST-unknown-0000000000000000000000000000')
        expect(errorCode(await s.call('focus_get_summary'))).toBe('unauthorized')
      })

      it('says so when no credential is stored, or when the file is readable by others', async () => {
        const none = await session(undefined)
        const missing = await none.call('focus_get_summary')
        expect(errorCode(missing)).toBe('not_configured')
        expect(textOf(missing)).toContain('focus-mcp login')

        const open = await session(target.credentials.full)
        const fs = await import('node:fs')
        fs.chmodSync(open.sandbox.credentialFile, 0o644)
        const refused = await open.call('focus_get_summary')
        expect(errorCode(refused)).toBe('not_configured')
        expect(textOf(refused)).toContain('can be read by other users')
      })

      it('without "catalog": IDs and states only, no names anywhere', async () => {
        const s = await session(target.credentials.statusOnly)
        const list = await s.call('focus_list_apps')
        expect(list.isError).toBeFalsy()
        const items = (list.structuredContent as any).items
        expect(items.length).toBeGreaterThan(0)
        for (const item of items) {
          expect(Object.keys(item).sort()).toEqual(
            ['favorite', 'groupId', 'id', 'lastCheckedAt', 'layoutId', 'state', 'stateSince'].sort(),
          )
        }
        const named = (await full.call('focus_list_apps')).structuredContent as any
        const everyName = named.items.flatMap((a: any) => [a.name, a.groupName, ...(a.tags ?? [])]).filter(Boolean)
        expect(everyName.length).toBeGreaterThan(0)
        const one = await s.call('focus_get_app', { appId: target.ids.downApp })
        const layouts = await s.call('focus_list_layouts')
        const everything = JSON.stringify([list, one, layouts])
        for (const name of everyName) expect(everything, `leaked ${name}`).not.toContain(name)
        expect((one.structuredContent as any).app).not.toHaveProperty('name')
        expect((layouts.structuredContent as any).items[0]).not.toHaveProperty('name')

        // Searching by name is itself a catalog read.
        expect(errorCode(await s.call('focus_list_apps', { query: 'a' }))).toBe('forbidden_scope')
      })

      it('without "links": no address, even with names', async () => {
        const s = await session(target.credentials.catalogOnly)
        const one = await s.call('focus_get_app', { appId: target.ids.downApp })
        expect(one.isError).toBeFalsy()
        const { app } = one.structuredContent as any
        expect(typeof app.name).toBe('string')
        expect(app).not.toHaveProperty('link')
        expect(JSON.stringify(one)).not.toMatch(/https?:\/\//)
      })

      it('without "history" or "propose": those tools are refused and name the missing permission', async () => {
        const s = await session(target.credentials.statusOnly)
        const changes = await s.call('focus_get_changes')
        expect(errorCode(changes)).toBe('forbidden_scope')
        expect(textOf(changes)).toContain('"history"')
        expect(errorCode(await s.call('focus_get_history', { appId: target.ids.downApp }))).toBe('forbidden_scope')
        const before = await target.proposalCount()
        const propose = await s.call('focus_propose_layout', {
          requestId: 'scenario-req-denied',
          baseLayoutId: target.ids.layout,
          baseRevision: target.ids.layoutRevision,
          title: 'Not allowed',
          groups: [{ title: 'Any', appIds: [target.ids.downApp] }],
        })
        expect(errorCode(propose)).toBe('forbidden_scope')
        expect(textOf(propose)).toContain('"propose"')
        expect(await target.proposalCount()).toBe(before)
      })

      it('a hidden ID answers exactly like one that does not exist', async () => {
        const hidden = await full.call('focus_get_app', { appId: target.ids.hiddenApp })
        const missing = await full.call('focus_get_app', { appId: 'app_doesnotexist' })
        expect(errorCode(hidden)).toBe('not_found')
        expect(textOf(hidden)).toBe(textOf(missing))
        expect(hidden._meta).toEqual(missing._meta)

        const history = await full.call('focus_get_history', { appId: target.ids.hiddenApp })
        expect(errorCode(history)).toBe('not_found')
        expect(errorCode(await full.call('focus_get_summary', { layoutId: target.ids.hiddenLayout }))).toBe('not_found')
        expect(errorCode(await full.call('focus_list_apps', { layoutId: target.ids.hiddenLayout }))).toBe('not_found')
      })
    })

    describe('empty data', () => {
      it('reports nothing, and never "all normal"', async () => {
        const s = await session(target.credentials.empty)
        const summary = await s.call('focus_get_summary')
        expect(summary.isError).toBeFalsy()
        const data = summary.structuredContent as any
        expect(data.counts.total).toBe(0)
        expect(data.overall).toBe('unknown')
        expect(textOf(summary)).toContain('not the same as healthy')

        const apps = await s.call('focus_list_apps')
        expect(apps.structuredContent).toMatchObject({ items: [], total: 0, nextCursor: null })
        expect(textOf(apps)).toContain('No apps match')

        const changes = await s.call('focus_get_changes')
        expect((changes.structuredContent as any).items).toEqual([])
        expect(textOf(changes)).toContain('No recorded changes')
      })
    })

    describe('a backend that is not there', () => {
      it('reports "unavailable" when nothing is listening, and keeps serving', async () => {
        const s = await session(target.credentials.full, `http://127.0.0.1:${ports.closed}`)
        const result = await s.call('focus_get_summary')
        expect(errorCode(result)).toBe('unavailable')
        expect(textOf(result)).not.toContain(String(ports.closed))
        expect((await s.client.listTools()).tools).toHaveLength(7)
      })

      it('gives up after the time limit when the server does not answer', async () => {
        const s = await session(target.credentials.full, hang.origin, { FOCUS_TIMEOUT_MS: '500' })
        const started = Date.now()
        expect(errorCode(await s.call('focus_get_summary'))).toBe('timeout')
        expect(Date.now() - started).toBeLessThan(4000)
      })

      it('honours cancellation: the request to the backend is dropped', async () => {
        const s = await session(target.credentials.full, hang.origin, { FOCUS_TIMEOUT_MS: '30000' })
        const opened = hang.opened
        const closed = hang.closed
        const abort = new AbortController()
        const pending = s.client.callTool({ name: 'focus_get_summary', arguments: {} }, { signal: abort.signal })
        const outcome = pending.then(
          () => 'answered',
          () => 'cancelled',
        )
        await waitFor(() => hang.opened > opened)
        abort.abort()
        expect(await outcome).toBe('cancelled')
        // Nothing to the backend stays open. The count is not compared with an exact number: some
        // Node versions open and close a second connection after a cancelled request.
        await waitFor(() => hang.closed > closed && hang.closed === hang.opened, 3000)
        expect(s.transcript.some((e) => (e.message as any).method === 'notifications/cancelled')).toBe(true)
        // The bridge is still alive and answers the next request.
        expect((await s.client.listTools()).tools).toHaveLength(7)
      })
    })

    describe('the process', () => {
      const initialize = {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'raw', version: '0' } },
      }

      it('writes nothing but JSON-RPC to stdout and never writes the credential anywhere', async () => {
        const sandbox = makeSandbox(target.origin, target.credentials.full)
        const raw = spawnRaw(sandbox.env)
        try {
          // A request the bridge does not know, before any handshake: an error, and it stays up.
          raw.send({ jsonrpc: '2.0', id: 0, method: 'server/discover' })
          const [probe] = await raw.lines(1)
          expect(JSON.parse(probe)).toMatchObject({ jsonrpc: '2.0', id: 0, error: { code: -32601 } })
          raw.send(initialize)
          raw.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
          raw.send({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
          const call = (id: number, name: string, args: unknown) =>
            raw.send({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })
          call(3, 'focus_get_summary', {})
          call(4, 'focus_get_app', { appId: target.ids.hiddenApp })
          call(5, 'focus_list_apps', { limit: -1 })
          raw.send({ jsonrpc: '2.0', id: 6, method: 'no/such/method' })
          raw.child.stdin.write('this is not json\n')
          raw.send({ jsonrpc: '2.0', id: 7, method: 'ping' })
          const answered = () =>
            raw
              .stdout()
              .split('\n')
              .filter((line) => /"id":[1-7]\b/.test(line)).length
          await waitFor(() => answered() === 7, 8000)
          const lines = raw.stdout().split('\n')
          expect(lines.pop()).toBe('')
          expect(lines.length).toBeGreaterThanOrEqual(8)
          for (const line of lines) {
            const message = JSON.parse(line)
            expect(message.jsonrpc).toBe('2.0')
            expect('result' in message || 'error' in message || 'method' in message).toBe(true)
          }
          expect(raw.stderr()).toContain('focus-mcp:')
          for (const output of [raw.stdout(), raw.stderr()]) {
            expect(output).not.toContain(target.credentials.full)
            expect(output).not.toMatch(/fha_[A-Za-z0-9_-]{8,}/)
            expect(output.toLowerCase()).not.toContain('bearer ')
          }
        } finally {
          raw.child.kill()
          sandbox.cleanup()
        }
      })

      it('exits cleanly when its input closes', async () => {
        const sandbox = makeSandbox(target.origin, target.credentials.full)
        const raw = spawnRaw(sandbox.env)
        raw.send(initialize)
        await raw.lines(1)
        raw.child.stdin.end()
        const exit = await Promise.race([raw.exited, new Promise<null>((r) => setTimeout(() => r(null), 4000))])
        sandbox.cleanup()
        expect(exit).toEqual({ code: 0, signal: null })
        expect(raw.stderr()).toContain('stopping (input closed)')
      })

      it('exits cleanly on SIGTERM, dropping a request that is still waiting', async () => {
        const sandbox = makeSandbox(hang.origin, target.credentials.full, { FOCUS_TIMEOUT_MS: '30000' })
        const raw = spawnRaw(sandbox.env)
        const opened = hang.opened
        raw.send(initialize)
        await raw.lines(1)
        raw.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
        raw.send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'focus_get_summary', arguments: {} } })
        await waitFor(() => hang.opened === opened + 1)
        raw.child.kill('SIGTERM')
        const exit = await Promise.race([raw.exited, new Promise<null>((r) => setTimeout(() => r(null), 4000))])
        sandbox.cleanup()
        expect(exit).toEqual({ code: 0, signal: null })
      })

      it('kept the credential out of everything every session wrote', () => {
        const everything = `${allStderr()}\n${JSON.stringify(sessions.flatMap((s) => s.transcript))}`
        for (const credential of Object.values(target.credentials)) expect(everything).not.toContain(credential)
        expect(everything).not.toMatch(/fha_[A-Za-z0-9_-]{8,}/)
        for (const s of sessions) expect(s.protocolErrors).toEqual([])
      })
    })
  })
}
