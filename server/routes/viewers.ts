// Household access: the owner creates viewers, chooses which layouts each may see, and can disable
// or remove them and end their sessions. Owner only (the default for every route).
import type { RoutePlugin } from '../context.ts'
import { sendAuthError } from './session.ts'

export const viewerRoutes: RoutePlugin = async (app, { ctx }) => {
  const { auth } = ctx
  const body = (req: { body?: unknown }) =>
    (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>
  const id = (req: { params: unknown }) => String((req.params as { id: string }).id)

  app.get('/api/viewers', async () => ({ viewers: auth.listViewers() }))

  // Body: { name, layouts: string[], showMetrics?, password? }.
  // With `password` the viewer gets that temporary password. Without, the answer carries a one-time
  // sign-in code (`code`, shown only now) to pass on to them.
  app.post('/api/viewers', async (req, reply) => {
    try {
      return reply.code(201).send(await auth.createViewer(body(req), ctx.meta(req)))
    } catch (err) {
      return sendAuthError(reply, err)
    }
  })

  // Body: any of { name, layouts, showMetrics, disabled }. Disabling ends the viewer's sessions.
  app.patch('/api/viewers/:id', async (req, reply) => {
    try {
      return { viewer: auth.updateViewer(id(req), body(req), ctx.meta(req)) }
    } catch (err) {
      return sendAuthError(reply, err)
    }
  })

  app.delete('/api/viewers/:id', async (req, reply) => {
    try {
      auth.removeViewer(id(req), ctx.meta(req))
      return { viewers: auth.listViewers() }
    } catch (err) {
      return sendAuthError(reply, err)
    }
  })

  // Body: { password }. Sets a temporary password and ends the viewer's sessions.
  app.post('/api/viewers/:id/password', async (req, reply) => {
    try {
      return { viewer: await auth.setViewerPassword(id(req), body(req).password, ctx.meta(req)) }
    } catch (err) {
      return sendAuthError(reply, err)
    }
  })

  // Makes a new one-time sign-in code, shown only in this answer.
  app.post('/api/viewers/:id/code', async (req, reply) => {
    try {
      return auth.newSigninCode(id(req), ctx.meta(req))
    } catch (err) {
      return sendAuthError(reply, err)
    }
  })

  // Ends every session of the viewer.
  app.post('/api/viewers/:id/revoke', async (req, reply) => {
    try {
      return { revoked: auth.revokeViewerSessions(id(req), ctx.meta(req)) }
    } catch (err) {
      return sendAuthError(reply, err)
    }
  })
}
