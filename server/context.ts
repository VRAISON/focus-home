// What every group of routes is given. To add routes: write `server/routes/<area>.ts` exporting a
// `RoutePlugin`, and register it in `server/app.ts` with `await app.register(<area>Routes, { ctx })`.
//
// Access. Every `/api` route is owner-only unless it says otherwise in its route options:
//
//   app.get('/api/thing', { config: { access: 'session' } }, handler)   // viewers too
//
// See `server/auth/access.ts` for the levels. A route open to viewers must limit what they get with
// the helpers on this context, which come from `Access`:
//
//   ctx.principal(req)            who is signed in (role, allowed layouts), or null
//   ctx.isOwner(req)
//   ctx.canSeeLayout(req, id)     never answer about a layout without this
//   ctx.allowedLayouts(req)       'all' for the owner, a Set of ids for a viewer
//   ctx.visibleLayouts(req)       the layout list for this person
//   ctx.resolveLayout(req, id?)   the layout to show, already reduced for a viewer
//   ctx.visibleAppIds(req, id)    which applications of a layout this person may learn about
//   ctx.canSeeMetrics(req)        integration metrics: the owner, or a viewer the owner allowed
//   ctx.canSeeUpload(req, name)   an uploaded image: only when one of the person's layouts uses it
//   ctx.requireOwner / ctx.requireSession   `preHandler`s, for saying it twice where it matters
//
// An id the person may not see must behave exactly like an id that does not exist.
import type { FastifyPluginAsync } from 'fastify'
import type { AssistantOptions, AssistantServices } from './assistant/services.ts'
import type { Access } from './auth/access.ts'
import type { Auth } from './auth/index.ts'
import type { Store } from './db/index.ts'
import type { Clock } from './health/clock.ts'
import type { HealthSchedulerOptions, Probe } from './health/scheduler.ts'
import type { IntegrationRunner } from './integrations/index.ts'
import type { LayoutFile } from './layout-file.ts'
import type { Monitoring } from './monitoring/index.ts'
import type { Resolver } from './outbound/index.ts'

export interface AppOptions {
  dataDir: string
  webDir?: string
  /** Path of the YAML file kept in step with the database. Empty disables it. */
  configFile?: string
  allowedHosts?: string[]
  /**
   * Let an approved destination be this machine itself (FOCUS_ALLOW_LOOPBACK=1). Off by default:
   * loopback addresses are refused whatever is approved. For development and for tests.
   */
  allowLoopback?: boolean
  /** The environment the server was started with, for the settings list in diagnostics. Values
   *  marked secret are never shown; private ones only when the owner asks. */
  env?: Record<string, string | undefined>
  /** Extra link schemes a tile may open besides http and https, for example "ssh" (FOCUS_LINK_SCHEMES). */
  linkSchemes?: string[]
  /** The named place health checks run from, shown beside every result (FOCUS_OBSERVER_NAME). */
  observerName?: string
  /** The clock the health checks run on. For tests, which move time by hand. */
  clock?: Clock
  /** Replaces the network probe of the health checks. For tests. */
  probe?: Probe
  /** Replaces name resolution for outbound requests. For tests, so none asks a real DNS server. */
  resolver?: Resolver
  /** Overrides for the health scheduler (intervals, spread, randomness). For tests. */
  health?: Partial<Omit<HealthSchedulerOptions, 'probe' | 'repository' | 'observer' | 'clock'>>
  /**
   * Allow sign-in over plain http and do not mark the cookie Secure (FOCUS_INSECURE_LOCAL=1).
   * Off by default: sign-in then only works over https.
   */
  insecureLocal?: boolean
  /** Extra origins allowed to make changes, for example "https://home.example" (FOCUS_TRUSTED_ORIGINS). */
  trustedOrigins?: string[]
  /** Addresses or ranges of reverse proxies whose X-Forwarded-* headers are believed (FOCUS_TRUSTED_PROXIES). */
  trustedProxies?: string[]
  /** A session ends after this long without a request. */
  sessionIdleMs?: number
  /** A session ends this long after sign-in. */
  sessionMaxMs?: number
  /** How long a setup code can be used. */
  setupCodeMs?: number
  /** Requests per minute allowed from one address on setup, sign-in and password change. For tests. */
  rateLimitMax?: number
  /** Tests and development only (FOCUS_TEST_RELAXED_LIMITS): no sign-in lock, slow-down or
   *  per-address request limit. */
  relaxedLimits?: boolean
  /** How the sign-in slow-down waits. For tests, which record the wait instead of waiting. */
  authSleep?: (ms: number) => Promise<void>
  /** The clock used for sessions, codes and lockouts. For tests. */
  now?: () => number
  /** `true` logs requests at level "info"; an object chooses the level. Off when left out. */
  logger?: boolean | { level: string; requests?: boolean; stream?: { write(line: string): void } }
  /** How many pre-upgrade copies of the database to keep. */
  snapshotKeep?: number
  /** Limits of assistant access (requests per minute, how long a draft waits). For tests. */
  assistant?: AssistantOptions
}

export interface AppContext extends Access {
  options: AppOptions
  store: Store
  auth: Auth
  /**
   * Health checks and everything outbound:
   *   ctx.health.repository   the HealthRepository (SQLite): events, samples, incidents, cursors
   *   ctx.health.scheduler    the HealthScheduler: `states()`, `state(layout, app)`, `status()`
   *   ctx.health.states()     every CheckState as stored; pass them through server/health/summary.ts
   *                           (`visibleStates`, `summarize`, ...) with a scope BEFORE showing them
   *   ctx.health.status()     MonitorStatus (schedulerHealthy, lastTickAt, observer)
   *   ctx.health.now()        the health clock, in milliseconds
   *   ctx.health.configFor(layoutId, appId)   the check's settings (for `history`'s intervalSec)
   *   ctx.health.sync()       call after any change to layouts or approvals; contacts nothing
   *   ctx.health.client       the one outbound client; nothing else may open a connection
   *   ctx.health.targets      approved destinations
   */
  health: Monitoring
  runner: IntegrationRunner
  /**
   * Assistant access: the owner's switch, credentials, proposals and the read model of the
   * assistant API. See `server/assistant/services.ts`.
   */
  assistant: AssistantServices
  layoutFile: LayoutFile
  /** Hands the current layouts and integrations to the health checks and the integration runner. Contacts nothing. */
  refresh(): void
  /** @deprecated Use `isOwner`. */
  isAdmin: Access['isOwner']
  /** @deprecated Use `requireOwner` (or nothing: owner-only is the default). */
  adminOnly: Access['requireOwner']
}

export type RoutePlugin = FastifyPluginAsync<{ ctx: AppContext }>
