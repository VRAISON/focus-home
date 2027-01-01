// Routes that exist only for automated tests of the interface. They are registered only when the
// server was started with FOCUS_TEST_RELAXED_LIMITS=1, which is refused unless FOCUS_INSECURE_LOCAL=1
// is also set and is announced loudly at start. On any other installation these addresses do not
// exist (404). They are for the owner only, like every route that does not say otherwise.
import type { RoutePlugin } from '../context.ts'

export const TEST_SCHEDULER_ROUTE = '/api/test/scheduler'

export const testHookRoutes: RoutePlugin = async (app, { ctx }) => {
  const { health } = ctx
  const answer = () => {
    const status = health.status()
    return {
      ...health.testPause(),
      running: status.running,
      schedulerHealthy: status.schedulerHealthy,
      lastTickAt: status.lastTickAt,
    }
  }

  app.get(TEST_SCHEDULER_ROUTE, async () => answer())

  // Body: { "action": "pause", "aheadMs": 3600000 } or { "action": "resume" }.
  // pause   stops the checking; the status then reports that it has stopped. With aheadMs, answers
  //         are also given as if that much time had passed, so results read as overdue (stale).
  // resume  puts the time back and starts the checking again.
  app.post(TEST_SCHEDULER_ROUTE, async (req, reply) => {
    const body = (req.body ?? {}) as { action?: unknown; aheadMs?: unknown }
    if (body.action === 'pause') {
      const aheadMs = body.aheadMs === undefined ? 0 : Number(body.aheadMs)
      if (!Number.isFinite(aheadMs) || aheadMs < 0)
        return reply
          .code(400)
          .send({ error: 'aheadMs must be a number of milliseconds, zero or more.', code: 'bad_request' })
      health.pauseForTests(aheadMs)
    } else if (body.action === 'resume') health.resumeForTests()
    else return reply.code(400).send({ error: 'action must be "pause" or "resume".', code: 'bad_request' })
    return answer()
  })
}
