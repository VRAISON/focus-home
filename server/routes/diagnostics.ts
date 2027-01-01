// A report about the installation for the owner, or to attach to a support request.
// Owner only (the default for every route). It only reads, and it sends nothing anywhere.
//
// Host names, links, addresses and local paths are left out unless the owner asks for them with
// `?reveal=1`. Secrets are never included either way.
import type { RoutePlugin } from '../context.ts'
import { collectDiagnostics, type Diagnostics, formatDiagnostics, type RuntimeDiagnostics } from '../diagnostics.ts'

export const diagnosticsRoutes: RoutePlugin = async (app, { ctx }) => {
  const { health, runner } = ctx
  const startedAt = Date.now()

  const collect = (reveal: boolean): Diagnostics => {
    const d = collectDiagnostics(
      { dataDir: ctx.options.dataDir, configFile: ctx.options.configFile },
      ctx.options.env ?? {},
      { showPrivate: reveal },
    )
    const live = health.diagnostics()
    const runtime: RuntimeDiagnostics = {
      startedAt: new Date(startedAt).toISOString(),
      uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      ...live,
      observer: reveal ? live.observer : '(hidden)',
      integrations: runner.reports().map((r) => ({ type: r.type, state: r.state, at: r.at ?? null })),
      recentErrors: health.errors.list(reveal),
      requests: {
        total: health.requests.total,
        serverErrors: health.requests.errors,
        recent: health.requests.list(50),
      },
      ...(reveal
        ? {
            destinations: {
              approved: health.targets.list().map((t) => t.destination),
              pending: health.pending().map((p) => p.destination),
            },
          }
        : {}),
    }
    return { ...d, runtime }
  }

  // Query: reveal=1 includes host names, destinations and paths; download=1 sends it as a file;
  // format=text gives the same words the command line prints.
  app.get('/api/diagnostics', async (req, reply) => {
    const q = (req.query ?? {}) as { reveal?: string; download?: string; format?: string }
    const reveal = q.reveal === '1'
    const d = collect(reveal)
    if (q.download === '1')
      reply.header(
        'Content-Disposition',
        `attachment; filename="focus-home-diagnostics${reveal ? '-private' : ''}.json"`,
      )
    if (q.format === 'text') {
      reply.type('text/plain; charset=utf-8')
      return formatDiagnostics(d)
    }
    if (q.download === '1') {
      reply.type('application/json; charset=utf-8')
      return JSON.stringify(d, null, 2)
    }
    return d
  })
}
