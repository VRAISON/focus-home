// Setup, sign-in, sign-out, the person's own account, password and sessions, and the security log.
import { allowedLaunchSchemes } from '../../shared/launch.ts'
import type { Account } from '../../shared/types.ts'
import { AuthError } from '../auth/index.ts'
import type { RoutePlugin } from '../context.ts'

/** Turns a refusal from the sign-in code into an HTTP answer; anything else is a real error. */
export function sendAuthError(reply: import('fastify').FastifyReply, err: unknown) {
  if (!(err instanceof AuthError)) throw err
  if (err.retryAfter) reply.header('Retry-After', String(err.retryAfter))
  return reply.code(err.status).send({ error: err.message, code: err.code, retryAfter: err.retryAfter })
}

export const sessionRoutes: RoutePlugin = async (app, { ctx }) => {
  const { auth } = ctx
  // FOCUS_TEST_RELAXED_LIMITS (tests and development only) takes the per-address limit away.
  const perMinute = (max: number) => ({
    max: ctx.options.relaxedLimits ? 1_000_000 : (ctx.options.rateLimitMax ?? max),
    timeWindow: 60_000,
  })
  const body = (req: { body?: unknown }) =>
    (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>

  // Says only whether the installation has an owner, who (by role) is signed in here, and the version.
  app.get('/api/session', { config: { access: 'public' } }, async (req) => ctx.session(req))

  // Claims a fresh installation. Body: { code, password }.
  app.post('/api/setup', { config: { access: 'public', rateLimit: perMinute(10) } }, async (req, reply) => {
    const insecure = ctx.transportProblem(req)
    if (insecure) return reply.code(400).send(insecure)
    try {
      const b = body(req)
      const s = await auth.claim(b.code, b.password, ctx.meta(req))
      ctx.setSessionCookie(reply, s.token, s.expiresAt)
      return {
        ...ctx.session(req),
        state: 'ready',
        claimed: true,
        configured: true,
        role: 'owner',
        admin: true,
        linkSchemes: allowedLaunchSchemes(ctx.options.linkSchemes),
      }
    } catch (err) {
      return sendAuthError(reply, err)
    }
  })

  // Body: { password } for the owner, { name, password } for a viewer, or { name, code } with a one-time code.
  app.post('/api/login', { config: { access: 'public', rateLimit: perMinute(30) } }, async (req, reply) => {
    const insecure = ctx.transportProblem(req)
    if (insecure) return reply.code(400).send(insecure)
    try {
      const b = body(req)
      const s = await auth.signIn(
        { name: b.name, password: b.password, code: b.code },
        ctx.meta(req),
        ctx.sessionToken(req),
      )
      ctx.setSessionCookie(reply, s.token, s.expiresAt)
      return {
        ...ctx.session(req),
        role: s.role,
        admin: s.role === 'owner',
        ...(s.role === 'owner' ? { linkSchemes: allowedLaunchSchemes(ctx.options.linkSchemes) } : {}),
        ...(s.mustChangePassword ? { mustChangePassword: true } : {}),
      }
    } catch (err) {
      return sendAuthError(reply, err)
    }
  })

  app.post(
    '/api/logout',
    { config: { access: 'session', viewerWrites: true, beforePasswordChange: true } },
    async (req, reply) => {
      auth.signOut(ctx.sessionToken(req), ctx.meta(req))
      ctx.clearSessionCookie(reply)
      return { ok: true }
    },
  )

  // Sign out everywhere: ends every session of this account, this one included.
  app.post(
    '/api/logout/all',
    { config: { access: 'session', viewerWrites: true, beforePasswordChange: true } },
    async (req, reply) => {
      const p = ctx.principal(req)!
      const revoked = auth.revokeAll(p.accountId, 'signed out everywhere', ctx.meta(req))
      ctx.clearSessionCookie(reply)
      return { ok: true, revoked }
    },
  )

  app.get('/api/account', { config: { access: 'session', beforePasswordChange: true } }, async (req) => {
    const p = ctx.principal(req)!
    const account: Account = {
      id: p.accountId,
      role: p.role,
      name: p.name,
      layouts: p.layouts,
      showMetrics: p.showMetrics,
      mustChangePassword: p.mustChangePassword,
    }
    return { account }
  })

  // Body: { currentPassword, newPassword }. Ends every session of the account and starts a new one here.
  app.post(
    '/api/password',
    { config: { access: 'session', viewerWrites: true, beforePasswordChange: true, rateLimit: perMinute(10) } },
    async (req, reply) => {
      try {
        const b = body(req)
        const s = await auth.changePassword(ctx.principal(req)!, b.currentPassword, b.newPassword, ctx.meta(req))
        ctx.setSessionCookie(reply, s.token, s.expiresAt)
        return { ok: true }
      } catch (err) {
        return sendAuthError(reply, err)
      }
    },
  )

  app.get('/api/sessions', { config: { access: 'session' } }, async (req) => ({
    sessions: auth.listSessions(ctx.principal(req)!),
  }))

  app.delete('/api/sessions/:id', { config: { access: 'session', viewerWrites: true } }, async (req, reply) => {
    const p = ctx.principal(req)!
    const id = String((req.params as { id: string }).id)
    if (!auth.revokeSession(p, id, ctx.meta(req)))
      return reply.code(404).send({ error: 'No such session.', code: 'no_such_session' })
    if (id === p.sessionId) ctx.clearSessionCookie(reply)
    return { sessions: id === p.sessionId ? [] : auth.listSessions(p) }
  })

  // The security log, newest first. Query: limit (1 to 200, default 50), before (id of the last line shown).
  app.get('/api/audit', async (req) => {
    const q = req.query as { limit?: string; before?: string }
    return auth.audit.list({ limit: Number(q.limit) || undefined, before: Number(q.before) || undefined })
  })
}
