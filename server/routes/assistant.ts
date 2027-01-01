// The assistant API, `/api/assistant/v1`: what the `focus-mcp` bridge calls. The contract is
// `shared/assistant-api.ts`; every answer is checked against it before it is sent.
//
// These routes are `access: 'custom'`: the session hook does nothing for them. No cookie is read
// and no browser header is needed or trusted. Each request is authenticated here, from its
// `Authorization: Bearer` header alone, in this order:
//
//   1. the credential is known (constant-time check), not revoked, not expired
//   2. the owner's switch is on
//   3. the credential has not used up its requests for this minute
//   4. the credential has the permission the route needs
//   5. the request matches the contract
//
// Only then is anything read, and only from what the credential may see (`Catalog.world`): its
// layouts, and in them the apps that are not hidden. Counts, searches, events and history are all
// computed from that set, never cut down afterwards.
import type { FastifyReply, FastifyRequest } from 'fastify'
import type * as z from 'zod'
import {
  AppResponseSchema,
  AppsQuerySchema,
  AppsResponseSchema,
  ASSISTANT_API_PREFIX,
  ASSISTANT_API_VERSION,
  ASSISTANT_ROUTES,
  type AssistantErrorBody,
  type AssistantErrorCode,
  type AssistantRouteName,
  type AssistantScope,
  CHANGES_DEFAULT_LOOKBACK_HOURS,
  CHANGES_MAX_LOOKBACK_DAYS,
  ChangesQuerySchema,
  ChangesResponseSchema,
  ERROR_HTTP_STATUS,
  ErrorBodySchema,
  HISTORY_DEFAULT_WINDOW_HOURS,
  HISTORY_MAX_GAPS,
  HISTORY_MAX_SAMPLES,
  HISTORY_MAX_WINDOW_DAYS,
  HistoryQuerySchema,
  HistoryResponseSchema,
  IdSchema,
  LayoutsQuerySchema,
  LayoutsResponseSchema,
  ProposalRequestSchema,
  ProposalResponseSchema,
  SummaryQuerySchema,
  SummaryResponseSchema,
  WhoamiResponseSchema,
} from '../../shared/assistant-api.ts'
import type { CheckState, HealthEvent } from '../../shared/health.ts'
import { pairKey, revisionText, type VisibleApp, type VisibleLayout, type World } from '../assistant/catalog.ts'
import { ProposalRefused } from '../assistant/proposals.ts'
import type { AssistantServices } from '../assistant/services.ts'
import type { CredentialRecord } from '../assistant/store.ts'
import type { RoutePlugin } from '../context.ts'
import { newCheckState, withStaleness } from '../health/engine.ts'
import { EVERYTHING, history, listChanges, scopeOf, summarize } from '../health/summary.ts'
import { VERSION } from '../version.ts'

const MESSAGES: Record<AssistantErrorCode, string> = {
  unauthorized: 'A valid credential is required.',
  expired: 'This credential has expired.',
  revoked: 'This credential was revoked.',
  disabled: 'Assistant access is switched off.',
  forbidden_scope: 'This credential is not allowed to do that.',
  not_found: 'Not found.',
  invalid_request: 'The request is not valid.',
  conflict: 'The request conflicts with the current state.',
  rate_limited: 'Too many requests.',
  unavailable: 'The server cannot answer right now.',
}

class ApiError extends Error {
  constructor(
    readonly code: AssistantErrorCode,
    readonly extra: Partial<AssistantErrorBody['error']> = {},
  ) {
    super(code)
  }
}

const iso = (ms: number) => new Date(ms).toISOString()
const clip = (text: string, max: number) => (text.length > max ? text.slice(0, max) : text)

/** The credential in the `Authorization` header, or undefined. Nothing else is looked at. */
function bearer(req: FastifyRequest): string | undefined {
  const header = req.headers.authorization
  if (typeof header !== 'string') return undefined
  return /^Bearer ([^\s]+)$/.exec(header)?.[1]
}

interface Call {
  credential: CredentialRecord
  world: World
  now: number
  has(scope: AssistantScope): boolean
}

export const assistantRoutes: RoutePlugin = async (app, { ctx }) => {
  const services = ctx.assistant as AssistantServices
  const { store: assistant, catalog, proposals, limiter, failures } = services
  const audit = ctx.auth.audit
  const health = () => services.health()

  function sendError(reply: FastifyReply, error: ApiError) {
    const body = ErrorBodySchema.parse({ error: { code: error.code, message: MESSAGES[error.code], ...error.extra } })
    if (error.extra.retryAfterSeconds) reply.header('Retry-After', String(error.extra.retryAfterSeconds))
    return reply.code(ERROR_HTTP_STATUS[error.code]).send(body)
  }

  function parse<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
    const result = schema.safeParse(value ?? {})
    if (!result.success) throw new ApiError('invalid_request')
    return result.data
  }

  /** Steps 1 to 4. Returns what the handler may work with. */
  function admit(req: FastifyRequest, route: string, scope: AssistantScope | null): Call {
    const ip = req.ip
    const verified = assistant.verify(bearer(req))
    if (!verified.ok) {
      // Wrong guesses from one address are slowed down and written as one counted line.
      const wait = failures.take(ip)
      audit.record(`assistant.refused.${verified.code}`, { ip, repeat: true })
      if (wait) throw new ApiError('rate_limited', { retryAfterSeconds: wait })
      throw new ApiError(verified.code)
    }
    const credential = verified.credential
    if (!assistant.enabled) throw new ApiError('disabled')
    const wait = limiter.take(credential.id)
    if (wait) throw new ApiError('rate_limited', { retryAfterSeconds: wait })
    if (scope && !credential.scopes.includes(scope)) {
      audit.record(`assistant.refused.scope.${route}`, {
        accountId: credential.id,
        accountName: credential.name,
        ip,
        repeat: true,
      })
      throw new ApiError('forbidden_scope', { scope })
    }
    return {
      credential,
      world: catalog.world(credential.layouts),
      now: health().now?.() ?? assistant.now(),
      has: (s) => credential.scopes.includes(s),
    }
  }

  // The admitted caller of each request, set before the body is even read.
  const admitted = new WeakMap<FastifyRequest, Call>()

  /** Registers one route of the contract: admit, handle, check the answer, note the use. */
  function define<S extends z.ZodType>(
    name: AssistantRouteName,
    schema: S,
    handler: (call: Call, req: FastifyRequest) => z.input<S>,
  ) {
    const spec = ASSISTANT_ROUTES[name]
    app.route({
      method: spec.method,
      url: ASSISTANT_API_PREFIX + spec.path,
      config: { access: 'custom' },
      bodyLimit: 256 * 1024,
      onRequest: async (req, reply) => {
        try {
          admitted.set(req, admit(req, name, spec.scope))
        } catch (error) {
          return sendError(reply, error instanceof ApiError ? error : new ApiError('unavailable'))
        }
      },
      handler: async (req, reply) => {
        try {
          const call = admitted.get(req)
          if (!call) throw new ApiError('unauthorized')
          const checked = schema.safeParse(handler(call, req))
          if (!checked.success) {
            // Our own answer is not in the agreed format. Say so rather than send it.
            req.log.error(
              { route: name, issues: checked.error.issues.length },
              'assistant answer did not match the contract',
            )
            throw new ApiError('unavailable')
          }
          assistant.touch(call.credential.id, name, name === 'whoami')
          audit.record(`assistant.${name}`, {
            accountId: call.credential.id,
            accountName: call.credential.name,
            ip: req.ip,
            repeat: name !== 'propose',
          })
          return reply.code(spec.ok).send(checked.data)
        } catch (error) {
          if (error instanceof ApiError) return sendError(reply, error)
          if (error instanceof ProposalRefused)
            return sendError(reply, new ApiError(error.code, error.reason ? { reason: error.reason } : {}))
          req.log.error({ route: name }, 'assistant request failed')
          return sendError(reply, new ApiError('unavailable'))
        }
      },
    })
  }

  // A body that is not JSON, or is too large, is answered in the contract's error shape too.
  app.setErrorHandler((error: { statusCode?: number }, _req, reply) =>
    sendError(reply, new ApiError(error.statusCode && error.statusCode < 500 ? 'invalid_request' : 'unavailable')),
  )

  // ---------- Reading the health model, limited to what the credential may see ----------

  /** The layout a request names, or every visible layout. A layout that may not be seen is `not_found`. */
  function layoutsFor(world: World, wanted: string | undefined): VisibleLayout[] {
    if (wanted === undefined) return world.layouts
    const layout = world.layoutById.get(wanted)
    if (!layout) throw new ApiError('not_found')
    return [layout]
  }

  /** One state per visible app. An app the health model has never heard of reads as unmonitored. */
  function statesOf(layouts: VisibleLayout[], now: number): Map<VisibleApp, CheckState | null> {
    const stored = new Map<string, CheckState>()
    for (const s of health().states()) stored.set(pairKey(s.layoutId, s.appId), s)
    const out = new Map<VisibleApp, CheckState | null>()
    for (const layout of layouts)
      for (const a of layout.apps) {
        const state = stored.get(pairKey(layout.internalId, a.entry.id))
        out.set(a, state ? withStaleness(state, now) : null)
      }
    return out
  }

  const stateOf = (s: CheckState | null) => s?.state ?? 'unmonitored'

  function record(call: Call, a: VisibleApp, s: CheckState | null) {
    return {
      id: a.id,
      layoutId: a.layout.id,
      groupId: a.groupId,
      state: stateOf(s),
      stateSince: s && (s.state !== 'unmonitored' || s.lastCheckedAt !== null) ? s.since : null,
      lastCheckedAt: s?.lastCheckedAt ?? null,
      favorite: !!a.entry.favorite,
      ...(call.has('catalog')
        ? {
            name: clip(a.entry.name, 120),
            ...(a.groupName !== null ? { groupName: clip(a.groupName, 120) } : {}),
            tags: (a.entry.tags ?? []).slice(0, 20).map((tag) => clip(tag, 40)),
          }
        : {}),
    }
  }

  const layoutRef = (call: Call, layout: VisibleLayout) =>
    call.has('catalog') ? { id: layout.id, name: clip(layout.name, 120) } : { id: layout.id }

  /** Changes after a position, oldest first, only for visible apps. Never touches a reader's cursor. */
  function readChanges(
    world: World,
    layouts: VisibleLayout[],
    afterId: number,
    since: string | undefined,
    limit: number,
  ) {
    const scope = scopeOf(layouts.map((l) => l.internalId))
    const events: HealthEvent[] = []
    let cursor = afterId
    for (let round = 0; round < 50; round++) {
      const batch = listChanges({ repo: health().repository, scope, afterId: cursor, since, limit: 500 })
      for (const e of batch.events) {
        if (!world.pairs.has(pairKey(e.layoutId, e.appId))) continue
        if (events.length === limit) return { events, more: true }
        events.push(e)
      }
      if (!batch.truncated || batch.events.length === 0) return { events, more: false }
      cursor = batch.events[batch.events.length - 1].id
    }
    return { events, more: true }
  }

  const changesCursor = (afterId: number) => assistant.sealCursor({ k: 'changes', a: afterId })
  const latestCursor = () => changesCursor(health().repository.latestEventId())

  function offsetOf(cursor: string | undefined, kind: string, fingerprint: string): number {
    if (cursor === undefined) return 0
    const opened = assistant.openCursor(cursor, kind)
    if (!opened || opened.f !== fingerprint || typeof opened.o !== 'number' || opened.o < 0)
      throw new ApiError('invalid_request')
    return opened.o
  }

  // ---------- Routes ----------

  define('whoami', WhoamiResponseSchema, (call) => ({
    apiVersion: ASSISTANT_API_VERSION as typeof ASSISTANT_API_VERSION,
    server: { name: 'FOCUS Home', version: clip(VERSION, 40) },
    credential: {
      name: clip(call.credential.name, 80),
      scopes: call.credential.scopes,
      layouts: call.world.layouts.slice(0, 200).map((l) => layoutRef(call, l)),
      createdAt: iso(call.credential.createdAt),
      expiresAt: iso(call.credential.expiresAt),
    },
    observer: clip(health().status().observer || 'FOCUS server', 80),
    generatedAt: iso(call.now),
  }))

  define('summary', SummaryResponseSchema, (call, req) => {
    const q = parse(SummaryQuerySchema, req.query)
    const layouts = layoutsFor(call.world, q.layout)
    const states = statesOf(layouts, call.now)
    const monitor = health().status()
    // Only the visible apps are handed over, so every count is made from them alone.
    const summary = summarize({
      states: [...states.entries()].map(
        ([a, s]) =>
          s ?? newCheckState({ layoutId: a.layout.internalId, appId: a.entry.id }, monitor.observer, call.now),
      ),
      scope: EVERYTHING,
      monitor: { ...monitor, observer: monitor.observer || 'FOCUS server' },
      nowMs: call.now,
    })
    const open = health()
      .repository.listIncidents({ open: true, layoutIds: layouts.map((l) => l.internalId) })
      .filter((i) => call.world.pairs.has(pairKey(i.layoutId, i.appId))).length
    return {
      generatedAt: iso(call.now),
      observer: clip(summary.observer, 80),
      layout: q.layout ? layoutRef(call, layouts[0]) : null,
      overall: summary.overall,
      counts: {
        total: summary.total,
        monitored: summary.monitored,
        unmonitored: summary.unmonitored,
        checking: summary.checking,
        up: summary.up,
        warning: summary.warning,
        down: summary.down,
        stale: summary.stale,
        affected: summary.affected,
      },
      freshness: {
        lastCheckedAt: summary.lastCheckedAt,
        schedulerHealthy: summary.schedulerHealthy,
        lastTickAt: summary.lastTickAt,
      },
      openIncidents: open,
      changesCursor: latestCursor(),
    }
  })

  define('apps', AppsResponseSchema, (call, req) => {
    const q = parse(AppsQuerySchema, req.query)
    // Searching by name is itself reading the catalog.
    if (q.q !== undefined && !call.has('catalog')) throw new ApiError('forbidden_scope', { scope: 'catalog' })
    const layouts = layoutsFor(call.world, q.layout)
    const states = statesOf(layouts, call.now)
    const needle = q.q?.toLowerCase()
    const matches = [...states.entries()].filter(
      ([a, s]) =>
        (q.group === undefined || a.groupId === q.group) &&
        (q.status === undefined || q.status.includes(stateOf(s))) &&
        (needle === undefined ||
          a.entry.name.toLowerCase().includes(needle) ||
          (a.entry.tags ?? []).some((tag) => tag.toLowerCase().includes(needle))),
    )
    const fingerprint = [q.layout ?? '', q.q ?? '', q.group ?? '', (q.status ?? []).join(',')].join('|')
    const offset = offsetOf(q.cursor, 'apps', fingerprint)
    const page = matches.slice(offset, offset + q.limit)
    return {
      generatedAt: iso(call.now),
      items: page.map(([a, s]) => record(call, a, s)),
      nextCursor:
        offset + q.limit < matches.length
          ? assistant.sealCursor({ k: 'apps', o: offset + q.limit, f: fingerprint })
          : null,
      total: matches.length,
    }
  })

  /** The app a request names. Hidden, in another layout, or never existed: the same `not_found`. */
  function appOf(call: Call, req: FastifyRequest): VisibleApp {
    const id = (req.params as { id?: string }).id ?? ''
    const found = IdSchema.safeParse(id).success ? call.world.appById.get(id) : undefined
    if (!found) throw new ApiError('not_found')
    return found
  }

  define('app', AppResponseSchema, (call, req) => {
    const a = appOf(call, req)
    const s = statesOf([a.layout], call.now).get(a) ?? null
    const description = a.entry.description
    const link = call.has('links') ? services.approvedLink(a.layout.internalId, a.entry) : null
    return {
      generatedAt: iso(call.now),
      observer: clip(s?.observer || health().status().observer || 'FOCUS server', 80),
      app: {
        ...record(call, a, s),
        monitored: !!s && (s.state === 'stale' ? s.lastKnownState !== 'unmonitored' : s.state !== 'unmonitored'),
        reason: s?.reason ?? null,
        lastKnownState: s?.state === 'stale' ? s.lastKnownState : null,
        lastOkAt: s?.lastOkAt ?? null,
        latencyMs: s?.lastLatencyMs == null ? null : Math.max(0, Math.round(s.lastLatencyMs)),
        slow: s?.latencyNote === 'slow',
        consecutiveFailures: s?.consecutiveFailures ?? 0,
        incident: s?.openIncidentId && s.incidentStartedAt ? { startedAt: s.incidentStartedAt } : null,
        ...(call.has('catalog') && description ? { description: clip(description, 300) } : {}),
        ...(link ? { link } : {}),
      },
    }
  })

  define('changes', ChangesResponseSchema, (call, req) => {
    const q = parse(ChangesQuerySchema, req.query)
    const layouts = layoutsFor(call.world, q.layout)
    let afterId = 0
    let from: string | null = null
    if (q.cursor !== undefined) {
      const opened = assistant.openCursor(q.cursor, 'changes')
      if (!opened || typeof opened.a !== 'number' || opened.a < 0) throw new ApiError('invalid_request')
      afterId = opened.a
    } else {
      const earliest = call.now - CHANGES_MAX_LOOKBACK_DAYS * 86_400_000
      const asked = q.since ? Date.parse(q.since) : call.now - CHANGES_DEFAULT_LOOKBACK_HOURS * 3_600_000
      if (asked < earliest) throw new ApiError('invalid_request')
      from = iso(asked)
    }
    const { events, more } = readChanges(call.world, layouts, afterId, from ?? undefined, q.limit)
    const repo = health().repository
    return {
      generatedAt: iso(call.now),
      window: { from, to: iso(call.now) },
      items: events.map((e) => {
        const a = call.world.pairs.get(pairKey(e.layoutId, e.appId))!
        const incident = e.type === 'recovered' && e.incidentId ? repo.getIncident(e.incidentId) : null
        return {
          at: e.at,
          appId: a.id,
          layoutId: a.layout.id,
          type: e.type,
          from: e.from,
          to: e.to,
          downtimeSeconds:
            incident && incident.downtimeMs !== null ? Math.max(0, Math.round(incident.downtimeMs / 1000)) : null,
          reason: e.reason,
          ...(call.has('catalog') ? { name: clip(a.entry.name, 120) } : {}),
        }
      }),
      nextCursor: more && events.length > 0 ? changesCursor(events[events.length - 1].id) : null,
      latestCursor: latestCursor(),
    }
  })

  define('history', HistoryResponseSchema, (call, req) => {
    const q = parse(HistoryQuerySchema, req.query)
    const a = appOf(call, req)
    const toMs = q.to ? Date.parse(q.to) : call.now
    const fromMs = q.from ? Date.parse(q.from) : toMs - HISTORY_DEFAULT_WINDOW_HOURS * 3_600_000
    if (fromMs >= toMs || toMs - fromMs > HISTORY_MAX_WINDOW_DAYS * 86_400_000) throw new ApiError('invalid_request')
    const source = health()
    const window = history({
      repo: source.repository,
      scope: scopeOf([a.layout.internalId], [a.entry.id]),
      layoutId: a.layout.internalId,
      appId: a.entry.id,
      fromMs,
      toMs,
      intervalSec: source.intervalSec?.(a.layout.internalId, a.entry.id) ?? 60,
      maxSamples: HISTORY_MAX_SAMPLES,
    })
    if (!window) throw new ApiError('not_found')
    const windowSeconds = Math.max(0, Math.round((Date.parse(window.to) - Date.parse(window.from)) / 1000))
    const ratio = Math.min(1, Math.max(0, window.coverage))
    return {
      generatedAt: iso(call.now),
      observer: clip(source.status().observer || 'FOCUS server', 80),
      appId: a.id,
      from: window.from,
      to: window.to,
      samples: window.samples.map((s) => ({
        at: s.at,
        ok: s.ok,
        latencyMs: s.latencyMs === null ? null : Math.max(0, Math.round(s.latencyMs)),
        reason: s.ok ? null : s.reason,
      })),
      // The newest gaps are kept when there are more than fit; that is said with `truncated`.
      truncated: window.truncated || window.gaps.length > HISTORY_MAX_GAPS,
      coverage: { windowSeconds, observedSeconds: Math.round(windowSeconds * ratio), ratio },
      gaps: window.gaps.slice(-HISTORY_MAX_GAPS),
      okRatio: window.okRatio,
      checks: { ok: window.ok, fail: window.failed },
    }
  })

  define('layouts', LayoutsResponseSchema, (call, req) => {
    const q = parse(LayoutsQuerySchema, req.query)
    const offset = offsetOf(q.cursor, 'layouts', '')
    const all = call.world.layouts
    return {
      generatedAt: iso(call.now),
      items: all.slice(offset, offset + q.limit).map((l) => ({
        id: l.id,
        revision: revisionText(l.revision),
        appCount: l.apps.length,
        updatedAt: l.updatedAt,
        isDefault: l.isDefault,
        ...(call.has('catalog') ? { name: clip(l.name, 120) } : {}),
      })),
      nextCursor:
        offset + q.limit < all.length ? assistant.sealCursor({ k: 'layouts', o: offset + q.limit, f: '' }) : null,
    }
  })

  define('propose', ProposalResponseSchema, (call, req) => {
    const request = parse(ProposalRequestSchema, req.body)
    const base = call.world.layoutById.get(request.baseLayoutId)
    // Only apps of the base layout can be named; an app of another visible layout is `not_found` too.
    const ids = new Map<string, string | undefined>()
    for (const a of base?.apps ?? []) ids.set(a.id, a.entry.id)
    const proposal = proposals.create(call.credential, base, request, ids)
    audit.record('assistant.proposal.created', {
      accountId: call.credential.id,
      accountName: call.credential.name,
      ip: req.ip,
      detail: { proposal: proposal.id, layout: base?.internalId },
    })
    return { generatedAt: iso(call.now), proposal }
  })

  // Anything else under the prefix: authenticated first, then "not found" in the contract's shape.
  app.route({
    method: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    url: `${ASSISTANT_API_PREFIX}/*`,
    config: { access: 'custom' },
    // Before the body is read, like every other route here.
    onRequest: async (req, reply) => {
      try {
        admit(req, 'unknown', null)
      } catch (error) {
        return sendError(reply, error instanceof ApiError ? error : new ApiError('unavailable'))
      }
    },
    handler: async (_req, reply) => sendError(reply, new ApiError('not_found')),
  })
}
