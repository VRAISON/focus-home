// Settings, Assistant access: what the signed-in owner does about assistants. Owner only (the
// default for every route), with the usual session cookie and request header.
//
//   GET    /api/assistant                          the switch, what each permission means, the credentials
//   PUT    /api/assistant                          { enabled }
//   GET    /api/assistant/credentials
//   POST   /api/assistant/credentials              { name, layouts, scopes?, expiresInDays? } -> the secret, once
//   PATCH  /api/assistant/credentials/:id          { name?, scopes?, layouts? }
//   POST   /api/assistant/credentials/:id/revoke
//   POST   /api/assistant/credentials/:id/rotate   { expiresInDays? } -> a new secret, once
//   DELETE /api/assistant/credentials/:id          only once revoked or expired
//   GET    /api/assistant/links?layout=            which launch links an assistant may be given
//   PUT    /api/assistant/links                    { layoutId, approve?: [appId], revoke?: [appId] }
//   GET    /api/assistant/proposals?status=
//   GET    /api/assistant/proposals/:id            with the before/after preview and the diff
//   PATCH  /api/assistant/proposals/:id            { title?, groups?, favorites? } the owner edits a draft
//   POST   /api/assistant/proposals/:id/approve    { mode?: 'copy' | 'replace', name? }
//   POST   /api/assistant/proposals/:id/reject
//   POST   /api/assistant/proposals/:id/undo       { force? }
//
// No assistant credential can reach any of these: they need the owner's session.
import type { FastifyReply, FastifyRequest } from 'fastify'
import { ASSISTANT_API_PREFIX, ASSISTANT_SCOPES, SCOPE_DESCRIPTIONS } from '../../shared/assistant-api.ts'
import { ProposalError } from '../assistant/proposals.ts'
import { AssistantInputError, DEFAULT_EXPIRY_DAYS, MAX_EXPIRY_DAYS } from '../assistant/store.ts'
import type { RoutePlugin } from '../context.ts'

/** What the owner is told before switching assistant access on. */
export const ASSISTANT_DATA_NOTICE = [
  'An assistant you connect can read what its credential allows and nothing else.',
  'What it reads leaves this server and may be processed by the assistant’s provider.',
  'An assistant can only draft a layout. Nothing changes until you approve the draft here.',
]

export const assistantOwnerRoutes: RoutePlugin = async (app, { ctx }) => {
  const { store: assistant, proposals } = ctx.assistant
  const audit = ctx.auth.audit
  const body = (req: { body?: unknown }) =>
    (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>
  const id = (req: { params: unknown }) => String((req.params as { id: string }).id)

  const who = (req: FastifyRequest) => {
    const p = ctx.principal(req)
    return { accountId: p?.accountId ?? null, accountName: p?.name ?? null, ip: req.ip }
  }
  const note = (req: FastifyRequest, event: string, detail?: Record<string, unknown>) =>
    audit.record(event, { ...who(req), detail })

  /** Turns a refusal into an answer with a plain message and a stable code; anything else is a real error. */
  const guarded =
    <T>(handler: (req: FastifyRequest, reply: FastifyReply) => T) =>
    async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        return handler(req, reply)
      } catch (err) {
        if (err instanceof AssistantInputError)
          return reply.code(err.status).send({ error: err.message, code: err.code })
        if (err instanceof ProposalError) return reply.code(err.status).send({ error: err.message, code: err.code })
        throw err
      }
    }

  const overview = () => {
    proposals.expireDue()
    return {
      enabled: assistant.enabled,
      apiPrefix: ASSISTANT_API_PREFIX,
      notice: ASSISTANT_DATA_NOTICE,
      scopes: ASSISTANT_SCOPES.map((scope) => ({
        id: scope,
        description: SCOPE_DESCRIPTIONS[scope],
        always: scope === 'status',
      })),
      defaults: {
        scopes: ['status'],
        expiresInDays: DEFAULT_EXPIRY_DAYS,
        maxExpiresInDays: MAX_EXPIRY_DAYS,
        /** How long a new draft waits for review (FOCUS_PROPOSAL_DAYS). */
        proposalHours: Math.round(proposals.ttlMs / 3_600_000),
      },
      credentials: assistant.list(),
      openProposals: proposals.list({ status: 'draft' }).length,
    }
  }

  // ---------- The switch ----------

  app.get('/api/assistant', async () => overview())

  app.put(
    '/api/assistant',
    guarded((req) => {
      const enabled = body(req).enabled
      if (typeof enabled !== 'boolean') throw new AssistantInputError('invalid', 'Say whether assistant access is on.')
      if (assistant.enabled !== enabled) {
        assistant.setEnabled(enabled)
        note(req, enabled ? 'assistant.access.on' : 'assistant.access.off')
      }
      return overview()
    }),
  )

  // ---------- Credentials ----------

  app.get('/api/assistant/credentials', async () => ({ credentials: assistant.list() }))

  app.post(
    '/api/assistant/credentials',
    guarded((req, reply) => {
      const made = assistant.create(body(req))
      note(req, 'assistant.credential.created', {
        credential: made.credential.id,
        name: made.credential.name,
        scopes: made.credential.scopes,
        layouts: made.credential.layouts,
      })
      // `secret` is shown this once. It is not stored and cannot be shown again.
      return reply.code(201).send(made)
    }),
  )

  app.patch(
    '/api/assistant/credentials/:id',
    guarded((req) => {
      const credential = assistant.update(id(req), body(req))
      note(req, 'assistant.credential.changed', {
        credential: credential.id,
        scopes: credential.scopes,
        layouts: credential.layouts,
      })
      return { credential }
    }),
  )

  app.post(
    '/api/assistant/credentials/:id/revoke',
    guarded((req) => {
      const credential = assistant.revoke(id(req))
      note(req, 'assistant.credential.revoked', { credential: credential.id, name: credential.name })
      return { credential }
    }),
  )

  app.post(
    '/api/assistant/credentials/:id/rotate',
    guarded((req) => {
      const made = assistant.rotate(id(req), body(req).expiresInDays)
      note(req, 'assistant.credential.rotated', { credential: made.credential.id, name: made.credential.name })
      return made
    }),
  )

  app.delete(
    '/api/assistant/credentials/:id',
    guarded((req) => {
      assistant.remove(id(req))
      note(req, 'assistant.credential.removed', { credential: id(req) })
      return { credentials: assistant.list() }
    }),
  )

  // ---------- Launch links an assistant may be given ----------

  app.get(
    '/api/assistant/links',
    guarded((req) => {
      const layoutId = String((req.query as { layout?: string })?.layout ?? ctx.store.defaultProfileId() ?? '')
      return { layoutId, apps: ctx.assistant.listLinks(layoutId) }
    }),
  )

  app.put(
    '/api/assistant/links',
    guarded((req) => {
      const b = body(req)
      const layoutId = String(b.layoutId ?? '')
      const apps = ctx.assistant.setLinks(layoutId, { approve: b.approve, revoke: b.revoke })
      note(req, 'assistant.links.changed', {
        layout: layoutId,
        approved: Array.isArray(b.approve) ? b.approve.length : 0,
        revoked: Array.isArray(b.revoke) ? b.revoke.length : 0,
      })
      return { layoutId, apps }
    }),
  )

  // ---------- Proposals ----------

  app.get('/api/assistant/proposals', async (req) => ({
    proposals: proposals.list({ status: (req.query as { status?: string })?.status || undefined }),
  }))

  app.get(
    '/api/assistant/proposals/:id',
    guarded((req) => ({ proposal: proposals.get(id(req)) })),
  )

  app.patch(
    '/api/assistant/proposals/:id',
    guarded((req) => {
      const proposal = proposals.edit(id(req), body(req))
      note(req, 'assistant.proposal.edited', { proposal: proposal.id })
      return { proposal }
    }),
  )

  app.post(
    '/api/assistant/proposals/:id/approve',
    guarded((req) => {
      const b = body(req)
      const proposal = proposals.approve(id(req), { mode: b.mode, name: b.name })
      note(req, 'assistant.proposal.approved', {
        proposal: proposal.id,
        mode: proposal.applied?.mode,
        layout: proposal.applied?.layoutId,
        credential: proposal.createdBy.credentialId,
      })
      return { proposal, profiles: ctx.store.listProfiles() }
    }),
  )

  app.post(
    '/api/assistant/proposals/:id/reject',
    guarded((req) => {
      const proposal = proposals.reject(id(req))
      note(req, 'assistant.proposal.rejected', { proposal: proposal.id })
      return { proposal }
    }),
  )

  app.post(
    '/api/assistant/proposals/:id/undo',
    guarded((req) => {
      const proposal = proposals.undo(id(req), { force: body(req).force })
      note(req, 'assistant.proposal.undone', { proposal: proposal.id, layout: proposal.applied?.layoutId })
      return { proposal, profiles: ctx.store.listProfiles() }
    }),
  )
}
