// Who may call what. This is the one place that decides, for every `/api` request.
//
// The rule is "owner only unless the route says otherwise". A route states its level in its options:
//
//   app.get('/api/thing', { config: { access: 'session' } }, handler)
//
//   (nothing)   owner only. This is what a route gets when its author says nothing.
//   'session'   any signed-in person, so viewers too. The handler MUST limit what a viewer gets
//               with the helpers below (`canSeeLayout`, `resolveLayout`, `visibleLayouts`,
//               `canSeeMetrics`, `canSeeUpload`). A viewer is read-only: a route that changes
//               something and is meant for viewers (signing out, their own password) must also set
//               `viewerWrites: true`.
//   'public'    no sign-in. Only liveness, the session state, setup and sign-in are public; a test
//               lists them and fails if another route joins them.
//   'custom'    the route checks a credential of its own that a browser never sends by itself (the
//               assistant API's bearer credential). This file then does nothing for it: no session
//               is needed and no cookie is looked at, so the handler must authenticate every request.
//
// Requests that change something (anything but GET and HEAD) must also carry the `x-focus: 1`
// header and come from this site: see `originProblem`.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { allowedLaunchSchemes } from '../../shared/launch.ts'
import type { Profile, ProfileSummary, Session } from '../../shared/types.ts'
import type { Store } from '../db/index.ts'
import { VERSION } from '../version.ts'
import type { Auth, Principal, RequestMeta } from './index.ts'
import { MIN_PASSWORD } from './passwords.ts'

export type AccessLevel = 'public' | 'session' | 'owner' | 'custom'

declare module 'fastify' {
  interface FastifyContextConfig {
    /** Who may call this route. Left out: the owner only. */
    access?: AccessLevel
    /** Lets a viewer call this route although it changes something (their own sign-out, their own password). */
    viewerWrites?: boolean
    /** Lets someone who must first choose a new password call this route. */
    beforePasswordChange?: boolean
  }
  interface FastifyRequest {
    /** Set by the access hook. Use `ctx.principal(req)` to read it. */
    principal: Principal | null
  }
}

/** The routes that answer without a sign-in. Nothing else may be public. */
export const PUBLIC_ROUTES = ['GET /api/health', 'GET /api/session', 'POST /api/setup', 'POST /api/login'] as const

export const COOKIE_SECURE = '__Host-focus_session'
export const COOKIE_INSECURE = 'focus_session'

export interface AccessOptions {
  auth: Auth
  store: Store
  /** Plain http is allowed and the cookie is not marked Secure (FOCUS_INSECURE_LOCAL=1). */
  insecureLocal: boolean
  /** Extra origins allowed to make changes, for example "https://home.example". */
  trustedOrigins: string[]
  /** Extra kinds of link a tile may open (FOCUS_LINK_SCHEMES). */
  linkSchemes?: string[]
}

export interface Access {
  /** The signed-in person, or null. */
  principal(req: FastifyRequest): Principal | null
  /** A `preHandler` that refuses anyone who is not signed in. (The default hook already does this; use it to be explicit.) */
  requireSession(req: FastifyRequest, reply: FastifyReply): Promise<unknown>
  /** A `preHandler` that refuses anyone but the owner. */
  requireOwner(req: FastifyRequest, reply: FastifyReply): Promise<unknown>
  isOwner(req: FastifyRequest): boolean
  /** Layout ids the person may see: `'all'` for the owner, a set for a viewer, an empty set for nobody. */
  allowedLayouts(req: FastifyRequest): Set<string> | 'all'
  canSeeLayout(req: FastifyRequest, layoutId: string): boolean
  /** The layouts the person may see, with counts that only cover what they may see. */
  visibleLayouts(req: FastifyRequest): ProfileSummary[]
  /**
   * The layout to show: the wanted one if the person may see it, otherwise their default. A viewer
   * gets a copy without hidden entries, check settings or (unless allowed) metric tiles. Undefined
   * when there is nothing they may see; an id they may not see behaves exactly like one that does not exist.
   */
  resolveLayout(req: FastifyRequest, wantedId?: string): Profile | undefined
  /** Ids of the applications the person may see in a layout (empty when they may not see the layout). */
  visibleAppIds(req: FastifyRequest, layoutId: string): Set<string>
  /** May the person see integration metrics? The owner always; a viewer when the owner allowed it for them. */
  canSeeMetrics(req: FastifyRequest): boolean
  /** May the person see this uploaded image? A viewer only when one of their layouts uses it. */
  canSeeUpload(req: FastifyRequest, fileName: string): boolean
  /** Address and browser of the request, for the security log and for rate limits. */
  meta(req: FastifyRequest): RequestMeta
  session(req: FastifyRequest): Session
  setSessionCookie(reply: FastifyReply, token: string, expiresAt: number): void
  clearSessionCookie(reply: FastifyReply): void
  sessionToken(req: FastifyRequest): string | undefined
  /**
   * Why a sign-in cookie cannot be set on this request, or null when it can. In the default (secure)
   * mode the cookie only works over https, so sign-in over plain http is refused with an explanation
   * instead of appearing to work and then forgetting the person.
   */
  transportProblem(req: FastifyRequest): { code: string; error: string } | null
  cookieName: string
}

const normalizeOrigin = (value: string): string | null => {
  try {
    const u = new URL(value)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null
  } catch {
    return null
  }
}

/**
 * Checks that a changing request comes from this site. Returns a reason when it does not.
 *
 * A browser sends `Origin` with every such request. It is accepted when it is on the
 * FOCUS_TRUSTED_ORIGINS list, or when it names the very host this request was sent to, over the
 * same scheme or over https (a reverse proxy that adds https in front is the usual case).
 * `Sec-Fetch-Site`, when the browser sends it, must agree. A request with neither header does not
 * come from a web page (a command-line tool); it still needs the `x-focus` header and a session.
 */
export function originProblem(req: FastifyRequest, trusted: Set<string>): string | null {
  const raw = req.headers.origin
  const site = req.headers['sec-fetch-site']
  if (raw !== undefined) {
    const origin = normalizeOrigin(String(raw))
    if (!origin) return 'the Origin header is not a web address'
    if (trusted.has(origin)) return null
    const u = new URL(origin)
    const sameHost = u.host.toLowerCase() === String(req.headers.host ?? '').toLowerCase() && u.host !== ''
    if (!sameHost) return 'the request came from another site'
    if (u.protocol !== 'https:' && u.protocol !== `${req.protocol}:`) return 'the request came from another site'
    if (site !== undefined && site !== 'same-origin') return 'the request came from another site'
    return null
  }
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return 'the request came from another site'
  return null
}

const FILE_REF = /file:([A-Za-z0-9._-]+)/g

export function installAccess(app: FastifyInstance, opts: AccessOptions): Access {
  const { auth, store } = opts
  const cookieName = opts.insecureLocal ? COOKIE_INSECURE : COOKIE_SECURE
  const trusted = new Set(opts.trustedOrigins.map((o) => normalizeOrigin(o)).filter((o): o is string => !!o))

  app.decorateRequest('principal', null)

  const sessionToken = (req: FastifyRequest) => req.cookies?.[cookieName]
  const cookieBase = { path: '/', httpOnly: true, sameSite: 'strict' as const, secure: !opts.insecureLocal }
  const clearSessionCookie = (reply: FastifyReply) => void reply.clearCookie(cookieName, cookieBase)
  const principal = (req: FastifyRequest) => req.principal
  const meta = (req: FastifyRequest): RequestMeta => ({
    ip: req.ip,
    userAgent: String(req.headers['user-agent'] ?? ''),
  })

  app.addHook('onRequest', async (req, reply) => {
    const path = req.url.split('?')[0]
    const routePath = req.routeOptions?.url ?? ''
    if (!path.startsWith('/api/') && !routePath.startsWith('/api/') && path !== '/api') return
    const config = req.routeOptions?.config ?? {}
    const level: AccessLevel = config.access ?? 'owner'
    if (level === 'custom') return
    const changes = req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS'
    if (changes) {
      // A plain cross-site form cannot add a header, and a cross-site script needs permission to.
      if (req.headers['x-focus'] !== '1')
        return reply.code(400).send({ error: 'Missing request header.', code: 'missing_header' })
      const problem = originProblem(req, trusted)
      if (problem)
        return reply.code(403).send({
          error: `This request was refused because ${problem}. If FOCUS Home is reached through another address, add that address to FOCUS_TRUSTED_ORIGINS.`,
          code: 'bad_origin',
        })
    }
    const token = sessionToken(req)
    const who = auth.authenticate(token)
    req.principal = who
    if (level === 'public') return
    if (!who) {
      if (token) clearSessionCookie(reply)
      return reply.code(401).send({ error: 'Sign in to continue.', code: 'not_signed_in' })
    }
    if (who.mustChangePassword && !config.beforePasswordChange)
      return reply
        .code(403)
        .send({ error: 'Choose a new password before continuing.', code: 'password_change_required' })
    if (level === 'owner' && who.role !== 'owner')
      return reply.code(403).send({ error: 'Only the owner can do that.', code: 'owner_only' })
    if (changes && who.role !== 'owner' && !config.viewerWrites)
      return reply.code(403).send({ error: 'Viewers cannot make changes.', code: 'read_only' })
  })

  // Nothing under /api may be kept by a shared cache or by the offline copy of the page.
  app.addHook('onSend', async (req, reply) => {
    if (req.url.startsWith('/api/') && !reply.hasHeader('Cache-Control')) reply.header('Cache-Control', 'no-store')
  })

  const allowedLayouts = (req: FastifyRequest): Set<string> | 'all' => {
    const p = req.principal
    if (!p) return new Set()
    return p.layouts === 'all' ? 'all' : new Set(p.layouts)
  }
  const canSeeLayout = (req: FastifyRequest, id: string) => {
    const allowed = allowedLayouts(req)
    return allowed === 'all' || allowed.has(id)
  }
  const isOwner = (req: FastifyRequest) => req.principal?.role === 'owner'
  const canSeeMetrics = (req: FastifyRequest) => !!req.principal?.showMetrics

  const forViewer = (profile: Profile, metrics: boolean): Profile => ({
    ...profile,
    apps: profile.apps
      .filter((a) => !a.hidden)
      .map((a) => {
        const { health, metric, ...rest } = a
        return {
          ...rest,
          // A viewer learns that an application is checked, not what is contacted or how.
          ...(health ? { health: { enabled: !!health.enabled } } : {}),
          ...(metrics && metric ? { metric } : {}),
        }
      }),
    widgets: metrics ? profile.widgets : [],
  })

  const visibleLayouts = (req: FastifyRequest): ProfileSummary[] => {
    const all = store.listProfiles()
    if (isOwner(req)) return all
    const mine = all.filter((p) => canSeeLayout(req, p.id))
    const hasDefault = mine.some((p) => p.isDefault)
    return mine.map((p, i) => ({
      ...p,
      isDefault: hasDefault ? p.isDefault : i === 0,
      apps: (store.getProfile(p.id)?.apps ?? []).filter((a) => !a.hidden).length,
    }))
  }

  const resolveLayout = (req: FastifyRequest, wantedId?: string): Profile | undefined => {
    if (!req.principal) return undefined
    let id: string | undefined
    if (wantedId && canSeeLayout(req, wantedId) && store.getProfile(wantedId)) id = wantedId
    else {
      const list = visibleLayouts(req)
      id = (list.find((p) => p.isDefault) ?? list[0])?.id
    }
    const profile = id ? store.getProfile(id) : undefined
    if (!profile) return undefined
    return isOwner(req) ? profile : forViewer(profile, canSeeMetrics(req))
  }

  const visibleAppIds = (req: FastifyRequest, layoutId: string): Set<string> => {
    if (!req.principal || !canSeeLayout(req, layoutId)) return new Set()
    const profile = store.getProfile(layoutId)
    if (!profile) return new Set()
    return new Set((isOwner(req) ? profile.apps : profile.apps.filter((a) => !a.hidden)).map((a) => a.id))
  }

  // Which uploaded files each layout shows, remembered until the layout is saved again.
  const uploadsOf = new Map<string, { stamp: string; files: Set<string> }>()
  const layoutUploads = (id: string): Set<string> => {
    const row = store.db.prepare('SELECT doc, updated_at FROM profiles WHERE id = ?').get(id) as
      | { doc: string; updated_at: string }
      | undefined
    if (!row) return new Set()
    const hit = uploadsOf.get(id)
    if (hit?.stamp === row.updated_at) return hit.files
    const profile = store.getProfile(id)
    const files = new Set<string>()
    if (profile) {
      // What a viewer is sent is searched, so an image used only by a hidden entry stays private.
      for (const m of JSON.stringify(forViewer(profile, true)).matchAll(FILE_REF)) files.add(m[1])
    }
    uploadsOf.set(id, { stamp: row.updated_at, files })
    return files
  }
  const canSeeUpload = (req: FastifyRequest, fileName: string): boolean => {
    const p = req.principal
    if (!p) return false
    if (p.layouts === 'all') return true
    return p.layouts.some((id) => layoutUploads(id).has(fileName))
  }

  const session = (req: FastifyRequest): Session => {
    const claimed = auth.ownerExists()
    const role = req.principal?.role ?? null
    return {
      state: claimed ? 'ready' : 'setup',
      claimed,
      role,
      version: VERSION,
      cookieMode: opts.insecureLocal ? 'insecure-local' : 'secure',
      passwordMinLength: MIN_PASSWORD,
      ...(req.principal?.mustChangePassword ? { mustChangePassword: true } : {}),
      ...(role === 'owner' ? { linkSchemes: allowedLaunchSchemes(opts.linkSchemes) } : {}),
      configured: claimed,
      admin: role === 'owner',
    }
  }

  const transportProblem = (req: FastifyRequest) => {
    if (opts.insecureLocal) return null
    // The browser's own view of the page address is the best evidence: it is right even when a
    // reverse proxy in front adds https and is not listed in FOCUS_TRUSTED_PROXIES.
    const origin = req.headers.origin ? normalizeOrigin(String(req.headers.origin)) : null
    if (origin ? origin.startsWith('https://') : req.protocol === 'https') return null
    return {
      code: 'insecure_connection',
      error:
        'This page was opened over plain http, so a safe sign-in cookie cannot be set. Open FOCUS Home over https (see the reverse proxy guide). ' +
        'If you only use it on your home network without https, set FOCUS_INSECURE_LOCAL=1 on the server and restart it.',
    }
  }

  return {
    principal,
    requireSession: async (req, reply) => {
      if (!req.principal) return reply.code(401).send({ error: 'Sign in to continue.', code: 'not_signed_in' })
    },
    requireOwner: async (req, reply) => {
      if (!req.principal) return reply.code(401).send({ error: 'Sign in to continue.', code: 'not_signed_in' })
      if (req.principal.role !== 'owner')
        return reply.code(403).send({ error: 'Only the owner can do that.', code: 'owner_only' })
    },
    isOwner,
    allowedLayouts,
    canSeeLayout,
    visibleLayouts,
    resolveLayout,
    visibleAppIds,
    canSeeMetrics,
    canSeeUpload,
    meta,
    session,
    setSessionCookie: (reply, token, expiresAt) =>
      void reply.setCookie(cookieName, token, {
        ...cookieBase,
        maxAge: Math.max(1, Math.floor((expiresAt - auth.now()) / 1000)),
      }),
    clearSessionCookie,
    sessionToken,
    transportProblem,
    cookieName,
  }
}
