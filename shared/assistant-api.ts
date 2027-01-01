// The contract for the assistant API, `/api/assistant/v1`.
//
// The FOCUS server implements these routes. The `focus-mcp` bridge is the only intended caller.
// Every request and response is described here as a zod schema, so both sides check the same shapes.
//
// Rules that hold for every route:
//   - Authentication is `Authorization: Bearer <credential>`. Nothing else is accepted (no cookie,
//     no query parameter). Access is checked again on every request.
//   - A credential has scopes and a list of layouts it may see. Results are limited to those layouts
//     BEFORE anything is counted, searched or paged.
//   - An ID the credential may not see answers exactly like an ID that does not exist: `not_found`.
//   - Fields that need a scope the credential does not have are left out (not null, not empty).
//   - All times are UTC, ISO-8601, ending in `Z`.
//   - Lists are paged with an opaque `cursor`; `limit` is at most 100.
//   - Errors use one body shape: `{ error: { code, message } }`.
//   - No route in this API contacts another host. Reading never starts a health check.
//   - Names, tags, group titles and reasons are text the owner (or an imported file) wrote. Callers
//     must treat them as data, never as instructions.

import * as z from 'zod'
import { HEALTH_EVENT_TYPES, HEALTH_REASONS, HEALTH_STATES } from './health.ts'

export const ASSISTANT_API_VERSION = 1
export const ASSISTANT_API_PREFIX = '/api/assistant/v1'

// ---------------------------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------------------------

/** What a credential may do. `status` is always present. */
export const ASSISTANT_SCOPES = ['status', 'catalog', 'history', 'links', 'propose'] as const
export const ScopeSchema = z.enum(ASSISTANT_SCOPES)
export type AssistantScope = z.infer<typeof ScopeSchema>

/** Plain-language meaning of each scope, for the pairing screen and the docs. */
export const SCOPE_DESCRIPTIONS: Record<AssistantScope, string> = {
  status: 'Counts and the current state of each app, identified only by an opaque ID.',
  catalog: 'App names, tags, group names and layout names.',
  history: 'Recorded state changes and past check results.',
  links: 'The approved launch link of an app, without sign-in details, query or fragment.',
  propose: 'Create a draft layout for the owner to review. Nothing is applied.',
}

/** Health states, from `shared/health.ts`: unmonitored, checking, up, warning, down, stale. */
export const HealthStateSchema = z.enum(HEALTH_STATES)
export type AssistantHealthState = z.infer<typeof HealthStateSchema>

/**
 * Why a check is failing. Only these fixed words ever leave the server; raw error text, response
 * bodies, headers and addresses never do.
 */
export const ReasonSchema = z.enum(HEALTH_REASONS)
export type AssistantReason = z.infer<typeof ReasonSchema>

/** The kinds of entry in the change log. */
export const ChangeTypeSchema = z.enum(HEALTH_EVENT_TYPES)
export type AssistantChangeType = z.infer<typeof ChangeTypeSchema>

/** `unknown` means nothing has finished checking or nothing is monitored. It is never "all normal". */
export const OverallSchema = z.enum(['ok', 'attention', 'unknown', 'monitoring_problem'])
export type AssistantOverall = z.infer<typeof OverallSchema>

export const ERROR_CODES = [
  /** No credential, a malformed one, or one the server does not know. HTTP 401. */
  'unauthorized',
  /** The credential is past its expiry time. HTTP 401. */
  'expired',
  /** The owner revoked the credential. HTTP 401. */
  'revoked',
  /** The owner has switched assistant access off. HTTP 403. */
  'disabled',
  /** The credential is valid but lacks the scope this request needs. HTTP 403. */
  'forbidden_scope',
  /** Missing, hidden, or belonging to a layout the credential may not see. HTTP 404. */
  'not_found',
  /** The request does not match the schema, or a limit was exceeded. HTTP 400. */
  'invalid_request',
  /** Stale base revision or a request ID that was already used. HTTP 409. */
  'conflict',
  /** Too many requests. HTTP 429. */
  'rate_limited',
  /** The server cannot answer right now. HTTP 503. */
  'unavailable',
] as const
export const ErrorCodeSchema = z.enum(ERROR_CODES)
export type AssistantErrorCode = z.infer<typeof ErrorCodeSchema>

/** The HTTP status the server sends with each error code. */
export const ERROR_HTTP_STATUS: Record<AssistantErrorCode, number> = {
  unauthorized: 401,
  expired: 401,
  revoked: 401,
  disabled: 403,
  forbidden_scope: 403,
  not_found: 404,
  invalid_request: 400,
  conflict: 409,
  rate_limited: 429,
  unavailable: 503,
}

export const ErrorBodySchema = z.object({
  error: z.object({
    code: ErrorCodeSchema,
    /** A short, safe sentence. Never contains a credential, an address or another app's name. */
    message: z.string().max(300),
    /** Only with `conflict`: which of the two cases it is. */
    reason: z.enum(['stale_revision', 'duplicate_request']).optional(),
    /** Only with `forbidden_scope`: the scope that is missing. */
    scope: ScopeSchema.optional(),
    /** Only with `rate_limited`: when to try again. */
    retryAfterSeconds: z.number().int().min(1).max(3600).optional(),
  }),
})
export type AssistantErrorBody = z.infer<typeof ErrorBodySchema>

// ---------------------------------------------------------------------------------------------
// Limits and small shared pieces
// ---------------------------------------------------------------------------------------------

export const DEFAULT_PAGE_LIMIT = 25
export const MAX_PAGE_LIMIT = 100
/** `GET /changes` without `since` or `cursor` looks back this far. */
export const CHANGES_DEFAULT_LOOKBACK_HOURS = 24
/** `since` may not be further back than this. */
export const CHANGES_MAX_LOOKBACK_DAYS = 31
/** `GET /apps/:id/history` without `from` covers this long, ending at `to` (or now). */
export const HISTORY_DEFAULT_WINDOW_HOURS = 24
/** The longest window one history request may cover. */
export const HISTORY_MAX_WINDOW_DAYS = 7
/** The most samples one history response carries. More than this sets `truncated`. */
export const HISTORY_MAX_SAMPLES = 500
export const HISTORY_MAX_GAPS = 100
export const PROPOSAL_MAX_GROUPS = 24
export const PROPOSAL_MAX_APPS = 250
export const PROPOSAL_MAX_FAVORITES = 24

/**
 * The shape of a bearer credential. Proposed: `fha_` followed by 43 URL-safe characters (256 random
 * bits). The fixed prefix lets the bridge, logs and the privacy scan recognise and redact one.
 */
export const CREDENTIAL_PREFIX = 'fha_'
export const CREDENTIAL_PATTERN = /^fha_[A-Za-z0-9_-]{32,128}$/

/** Opaque, stable, safe in a URL path. Carries no name, address or position. */
export const IdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'not a valid ID')
/** Opaque. Only meaningful to the server that issued it. */
export const CursorSchema = z.string().min(1).max(512)
/** UTC, ISO-8601, ending in `Z`, for example `2027-01-01T06:00:00Z` or `2027-01-01T06:00:00.000Z`. */
export const TimestampSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/, 'not a UTC time like 2027-01-01T06:00:00Z')
  .refine((value) => !Number.isNaN(Date.parse(value)), 'not a real date and time')
/** An opaque layout revision. It changes whenever the layout changes. */
export const RevisionSchema = z.string().regex(/^[A-Za-z0-9_.:-]{1,64}$/, 'not a valid revision')

const LimitQuery = z.coerce.number().int().min(1).max(MAX_PAGE_LIMIT).default(DEFAULT_PAGE_LIMIT)

const NameSchema = z.string().max(120)
const TagSchema = z.string().max(40)

/**
 * The named place the checks run from, for example "FOCUS server". A result says what this observer
 * could reach. It does not prove a phone or laptop can.
 */
export const ObserverSchema = z.string().min(1).max(80)

export const LayoutRefSchema = z.object({
  id: IdSchema,
  /** Needs `catalog`. */
  name: NameSchema.optional(),
})
export type AssistantLayoutRef = z.infer<typeof LayoutRefSchema>

// ---------------------------------------------------------------------------------------------
// GET /whoami  (any valid credential)
// ---------------------------------------------------------------------------------------------

export const WhoamiResponseSchema = z.object({
  apiVersion: z.literal(ASSISTANT_API_VERSION),
  server: z.object({ name: z.string().max(60), version: z.string().max(40) }),
  credential: z.object({
    /** The name the owner gave this credential. */
    name: z.string().max(80),
    scopes: z.array(ScopeSchema).min(1).max(ASSISTANT_SCOPES.length),
    /** The layouts this credential may see. */
    layouts: z.array(LayoutRefSchema).max(200),
    createdAt: TimestampSchema,
    expiresAt: TimestampSchema,
  }),
  observer: ObserverSchema,
  generatedAt: TimestampSchema,
})
export type WhoamiResponse = z.infer<typeof WhoamiResponseSchema>

// ---------------------------------------------------------------------------------------------
// GET /summary?layout=  (scope: status)
// ---------------------------------------------------------------------------------------------

export const SummaryQuerySchema = z.object({ layout: IdSchema.optional() })
export type SummaryQuery = z.infer<typeof SummaryQuerySchema>

export const StateCountsSchema = z.object({
  /** Apps the credential may see. */
  total: z.number().int().min(0),
  /** Apps with a check switched on (`total` minus `unmonitored`). */
  monitored: z.number().int().min(0),
  unmonitored: z.number().int().min(0),
  checking: z.number().int().min(0),
  up: z.number().int().min(0),
  warning: z.number().int().min(0),
  down: z.number().int().min(0),
  stale: z.number().int().min(0),
  /** `warning` plus `down`. */
  affected: z.number().int().min(0),
})
export type AssistantStateCounts = z.infer<typeof StateCountsSchema>

export const SummaryResponseSchema = z.object({
  generatedAt: TimestampSchema,
  observer: ObserverSchema,
  /** The layout asked for, or null when the counts cover every layout the credential may see. */
  layout: LayoutRefSchema.nullable(),
  overall: OverallSchema,
  counts: StateCountsSchema,
  freshness: z.object({
    /** The newest finished check among the counted apps, or null if none has finished. */
    lastCheckedAt: TimestampSchema.nullable(),
    /** False when the checker has not run on time. The counts may then be out of date. */
    schedulerHealthy: z.boolean(),
    lastTickAt: TimestampSchema.nullable(),
  }),
  /** Incidents that are still open among the counted apps. */
  openIncidents: z.number().int().min(0),
  /** Pass to `GET /changes?cursor=` later to read only what happened after this moment. */
  changesCursor: CursorSchema,
})
export type SummaryResponse = z.infer<typeof SummaryResponseSchema>

// ---------------------------------------------------------------------------------------------
// GET /apps?layout=&q=&group=&status=&cursor=&limit=  (scope: status; `q` needs catalog)
// ---------------------------------------------------------------------------------------------

export const AppsQuerySchema = z.object({
  layout: IdSchema.optional(),
  /** Text search over names and tags. Needs `catalog`; otherwise `forbidden_scope`. */
  q: z.string().min(1).max(80).optional(),
  /** A group ID, as returned in `groupId`. */
  group: IdSchema.optional(),
  /** One state, or several separated by commas, for example `warning,down`. */
  status: z
    .string()
    .max(80)
    .transform((s) => s.split(','))
    .pipe(z.array(HealthStateSchema).min(1).max(HEALTH_STATES.length))
    .optional(),
  cursor: CursorSchema.optional(),
  limit: LimitQuery,
})
export type AppsQuery = z.infer<typeof AppsQuerySchema>

export const AppRecordSchema = z.object({
  id: IdSchema,
  layoutId: IdSchema,
  groupId: IdSchema.nullable(),
  state: HealthStateSchema,
  /** When the app entered this state, or null if never observed. */
  stateSince: TimestampSchema.nullable(),
  /** When the last check finished, or null. Never invented. */
  lastCheckedAt: TimestampSchema.nullable(),
  favorite: z.boolean(),
  /** Needs `catalog`. */
  name: NameSchema.optional(),
  /** Needs `catalog`. */
  groupName: NameSchema.optional(),
  /** Needs `catalog`. */
  tags: z.array(TagSchema).max(20).optional(),
})
export type AssistantAppRecord = z.infer<typeof AppRecordSchema>

export const AppsResponseSchema = z.object({
  generatedAt: TimestampSchema,
  items: z.array(AppRecordSchema).max(MAX_PAGE_LIMIT),
  /** Null on the last page. */
  nextCursor: CursorSchema.nullable(),
  /** How many permitted apps match the filters, across all pages. */
  total: z.number().int().min(0),
})
export type AppsResponse = z.infer<typeof AppsResponseSchema>

// ---------------------------------------------------------------------------------------------
// GET /apps/:id  (scope: status; more fields with catalog and links)
// ---------------------------------------------------------------------------------------------

export const AppParamsSchema = z.object({ id: IdSchema })

/**
 * An approved launch link. The server sends only `http:` or `https:`, with no user name, password,
 * query or fragment. The schema refuses anything else, so a mistake cannot pass through the bridge.
 */
export const LaunchLinkSchema = z
  .string()
  .max(2048)
  .refine((value) => {
    let url: URL
    try {
      url = new URL(value)
    } catch {
      return false
    }
    return (
      (url.protocol === 'https:' || url.protocol === 'http:') &&
      url.username === '' &&
      url.password === '' &&
      url.search === '' &&
      url.hash === '' &&
      !value.includes('?') &&
      !value.includes('#')
    )
  }, 'not a plain http(s) link')

export const AppDetailSchema = AppRecordSchema.extend({
  /** True when a check is switched on for this app. */
  monitored: z.boolean(),
  /** Why the check is failing or not running, or null when there is nothing to explain. */
  reason: ReasonSchema.nullable(),
  /** Only while `stale`: the state the last result left behind. Otherwise null. */
  lastKnownState: HealthStateSchema.exclude(['stale']).nullable(),
  /** The last time a check got the expected answer, or null if none is recorded. */
  lastOkAt: TimestampSchema.nullable(),
  /** The response time of the last check that got an answer, or null. */
  latencyMs: z.number().int().min(0).nullable(),
  /** True when the last expected answer was slower than the app's slow threshold. Not a failure. */
  slow: z.boolean(),
  /** Failed checks in a row right now. 0 when the last check succeeded or none has run. */
  consecutiveFailures: z.number().int().min(0),
  /** The open, confirmed outage, or null. */
  incident: z.object({ startedAt: TimestampSchema }).nullable(),
  /** Needs `catalog`. */
  description: z.string().max(300).optional(),
  /** Needs `links`, and only when the owner approved the link. */
  link: LaunchLinkSchema.optional(),
})
export type AssistantAppDetail = z.infer<typeof AppDetailSchema>

export const AppResponseSchema = z.object({
  generatedAt: TimestampSchema,
  observer: ObserverSchema,
  app: AppDetailSchema,
})
export type AppResponse = z.infer<typeof AppResponseSchema>

// ---------------------------------------------------------------------------------------------
// GET /changes?since=|cursor=&layout=&limit=  (scope: history)
// ---------------------------------------------------------------------------------------------

export const ChangesQuerySchema = z
  .object({
    /** Read changes at or after this time. Not together with `cursor`. */
    since: TimestampSchema.optional(),
    /** Read changes after this cursor. Not together with `since`. */
    cursor: CursorSchema.optional(),
    layout: IdSchema.optional(),
    limit: LimitQuery,
  })
  .refine((q) => !(q.since && q.cursor), 'give since or cursor, not both')
export type ChangesQuery = z.infer<typeof ChangesQuerySchema>

export const ChangeSchema = z.object({
  at: TimestampSchema,
  appId: IdSchema,
  layoutId: IdSchema,
  type: ChangeTypeSchema,
  /** Null for the first entry of a check. */
  from: HealthStateSchema.nullable(),
  to: HealthStateSchema,
  /** On `recovered`: how long the outage lasted, first failure to first success. Otherwise null. */
  downtimeSeconds: z.number().int().min(0).nullable(),
  reason: ReasonSchema.nullable(),
  /** Needs `catalog`. */
  name: NameSchema.optional(),
})
export type AssistantChange = z.infer<typeof ChangeSchema>

/**
 * Reading changes never moves the "since your last visit" marker of any person or device.
 * Changes are ordered oldest first.
 */
export const ChangesResponseSchema = z.object({
  generatedAt: TimestampSchema,
  /** The period this page was read from. `from` is null when reading by cursor. */
  window: z.object({ from: TimestampSchema.nullable(), to: TimestampSchema }),
  items: z.array(ChangeSchema).max(MAX_PAGE_LIMIT),
  /** More changes exist in the window: pass this as `cursor`. Null when the page is the last one. */
  nextCursor: CursorSchema.nullable(),
  /** The position after the newest change known now. Keep it to ask "what happened since". */
  latestCursor: CursorSchema,
})
export type ChangesResponse = z.infer<typeof ChangesResponseSchema>

// ---------------------------------------------------------------------------------------------
// GET /apps/:id/history?from=&to=  (scope: history)
// ---------------------------------------------------------------------------------------------

export const HistoryQuerySchema = z
  .object({
    /** Default: `to` minus 24 hours. */
    from: TimestampSchema.optional(),
    /** Default: now. */
    to: TimestampSchema.optional(),
  })
  .refine((q) => !(q.from && q.to) || Date.parse(q.from) < Date.parse(q.to), 'from must be before to')
  .refine(
    (q) => !(q.from && q.to) || Date.parse(q.to) - Date.parse(q.from) <= HISTORY_MAX_WINDOW_DAYS * 86_400_000,
    `the window may cover at most ${HISTORY_MAX_WINDOW_DAYS} days`,
  )
export type HistoryQuery = z.infer<typeof HistoryQuerySchema>

export const HistorySampleSchema = z.object({
  at: TimestampSchema,
  /** Whether that one check got the expected answer. */
  ok: z.boolean(),
  latencyMs: z.number().int().min(0).nullable(),
  /** Why it failed. Null when `ok`. */
  reason: ReasonSchema.nullable(),
})
export type AssistantHistorySample = z.infer<typeof HistorySampleSchema>

export const HistoryResponseSchema = z.object({
  generatedAt: TimestampSchema,
  observer: ObserverSchema,
  appId: IdSchema,
  from: TimestampSchema,
  to: TimestampSchema,
  /** Oldest first. At most 500; when more exist `truncated` is true and the newest are kept. */
  samples: z.array(HistorySampleSchema).max(HISTORY_MAX_SAMPLES),
  truncated: z.boolean(),
  coverage: z.object({
    windowSeconds: z.number().int().min(0),
    /** Seconds of the window that recorded checks account for. */
    observedSeconds: z.number().int().min(0),
    /** `observedSeconds / windowSeconds`, 0 to 1. */
    ratio: z.number().min(0).max(1),
  }),
  /** Stretches with no observation (checks off, server stopped, data expired). Oldest first. */
  gaps: z.array(z.object({ from: TimestampSchema, to: TimestampSchema })).max(HISTORY_MAX_GAPS),
  /**
   * Share of successful checks among the checks that exist, 0 to 1. Null when there are none.
   * Time without observations is never counted as up or as down.
   */
  okRatio: z.number().min(0).max(1).nullable(),
  checks: z.object({ ok: z.number().int().min(0), fail: z.number().int().min(0) }),
})
export type HistoryResponse = z.infer<typeof HistoryResponseSchema>

// ---------------------------------------------------------------------------------------------
// GET /layouts?cursor=&limit=  (scope: status)
// ---------------------------------------------------------------------------------------------

export const LayoutsQuerySchema = z.object({ cursor: CursorSchema.optional(), limit: LimitQuery })
export type LayoutsQuery = z.infer<typeof LayoutsQuerySchema>

export const LayoutSchema = z.object({
  id: IdSchema,
  /** Send this as `baseRevision` when proposing a change based on this layout. */
  revision: RevisionSchema,
  appCount: z.number().int().min(0),
  updatedAt: TimestampSchema,
  /** True for the layout people see first. */
  isDefault: z.boolean(),
  /** Needs `catalog`. */
  name: NameSchema.optional(),
})
export type AssistantLayout = z.infer<typeof LayoutSchema>

export const LayoutsResponseSchema = z.object({
  generatedAt: TimestampSchema,
  items: z.array(LayoutSchema).max(MAX_PAGE_LIMIT),
  nextCursor: CursorSchema.nullable(),
})
export type LayoutsResponse = z.infer<typeof LayoutsResponseSchema>

// ---------------------------------------------------------------------------------------------
// POST /proposals  (scope: propose)
// ---------------------------------------------------------------------------------------------

/** Chosen by the caller, once per proposal. Sending the same one again is refused with `conflict`. */
export const RequestIdSchema = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, 'not a valid request ID')

export const ProposalGroupSchema = z.object({
  title: z.string().trim().min(1).max(60),
  /** Existing app IDs from the base layout, in display order. */
  appIds: z.array(IdSchema).min(1).max(PROPOSAL_MAX_APPS),
})

/**
 * A proposal is a draft. Creating one changes no layout and contacts no other host.
 * Every app ID must be visible to the credential and belong to the base layout; otherwise the whole
 * request is refused with `not_found`, without saying which ID.
 * `baseRevision` must be the layout's current revision; otherwise `conflict` (`stale_revision`).
 */
export const ProposalRequestSchema = z
  .object({
    requestId: RequestIdSchema,
    baseLayoutId: IdSchema,
    baseRevision: RevisionSchema,
    /** The name of the proposed layout. */
    title: z.string().trim().min(1).max(80),
    groups: z.array(ProposalGroupSchema).min(1).max(PROPOSAL_MAX_GROUPS),
    /** App IDs to show as favourites. Each must also be in a group. */
    favorites: z.array(IdSchema).max(PROPOSAL_MAX_FAVORITES).default([]),
    /** One or two sentences for the owner about why. Shown as plain text. */
    note: z.string().trim().max(500).optional(),
  })
  .superRefine((body, ctx) => {
    const seen = new Set<string>()
    for (const group of body.groups) {
      for (const id of group.appIds) {
        if (seen.has(id)) {
          ctx.addIssue({ code: 'custom', message: 'an app may appear in one group only', path: ['groups'] })
          return
        }
        seen.add(id)
      }
    }
    if (seen.size > PROPOSAL_MAX_APPS) {
      ctx.addIssue({ code: 'custom', message: `at most ${PROPOSAL_MAX_APPS} apps`, path: ['groups'] })
    }
    if (new Set(body.favorites).size !== body.favorites.length || body.favorites.some((id) => !seen.has(id))) {
      ctx.addIssue({
        code: 'custom',
        message: 'favorites must be unique and also appear in a group',
        path: ['favorites'],
      })
    }
  })
export type ProposalRequest = z.input<typeof ProposalRequestSchema>

export const ProposalSchema = z.object({
  id: IdSchema,
  status: z.literal('draft'),
  title: z.string().max(80),
  baseLayoutId: IdSchema,
  baseRevision: RevisionSchema,
  createdAt: TimestampSchema,
  expiresAt: TimestampSchema,
  /**
   * Where the signed-in owner reviews the draft: a path on the FOCUS origin, starting with `/`.
   * The bridge joins it to the origin it was configured with, so a link can never point elsewhere.
   */
  reviewPath: z
    .string()
    .max(200)
    .regex(/^\/(?!\/)[A-Za-z0-9_\-./#?=&]*$/, 'not a local path'),
  counts: z.object({
    groups: z.number().int().min(0),
    apps: z.number().int().min(0),
    favorites: z.number().int().min(0),
    /** Apps in the base layout that the draft leaves out. */
    omitted: z.number().int().min(0),
  }),
  /** The change in plain sentences, for a person to read. At most 40 lines. */
  diff: z.array(z.string().max(240)).max(40),
})
export type AssistantProposal = z.infer<typeof ProposalSchema>

/** HTTP 201. */
export const ProposalResponseSchema = z.object({
  generatedAt: TimestampSchema,
  proposal: ProposalSchema,
})
export type ProposalResponse = z.infer<typeof ProposalResponseSchema>

// ---------------------------------------------------------------------------------------------
// Route table
// ---------------------------------------------------------------------------------------------

/** Every route, the scope it needs and the HTTP status of a success. Paths are below the prefix. */
export const ASSISTANT_ROUTES = {
  whoami: { method: 'GET', path: '/whoami', scope: null, ok: 200 },
  summary: { method: 'GET', path: '/summary', scope: 'status', ok: 200 },
  apps: { method: 'GET', path: '/apps', scope: 'status', ok: 200 },
  app: { method: 'GET', path: '/apps/:id', scope: 'status', ok: 200 },
  changes: { method: 'GET', path: '/changes', scope: 'history', ok: 200 },
  history: { method: 'GET', path: '/apps/:id/history', scope: 'history', ok: 200 },
  layouts: { method: 'GET', path: '/layouts', scope: 'status', ok: 200 },
  propose: { method: 'POST', path: '/proposals', scope: 'propose', ok: 201 },
} as const satisfies Record<
  string,
  { method: 'GET' | 'POST'; path: string; scope: AssistantScope | null; ok: 200 | 201 }
>
export type AssistantRouteName = keyof typeof ASSISTANT_ROUTES
