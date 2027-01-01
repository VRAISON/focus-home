// Liveness: answers as long as the process can serve a request. It reads nothing and depends on
// no integration, health check or sign-in, so a container health check can rely on it.
import type { RoutePlugin } from '../context.ts'

export const healthRoutes: RoutePlugin = async (app) => {
  app.get('/api/health', { config: { access: 'public' } }, async (_req, reply) => {
    reply.header('Cache-Control', 'no-store')
    return { ok: true }
  })
}
