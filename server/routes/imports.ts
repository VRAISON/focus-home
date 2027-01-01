// Import and export: reading other dashboards' files, and the YAML or JSON copy of every layout.
// Owner only (the default for every route): an export holds every layout.
import type { RoutePlugin } from '../context.ts'
import { type ImportKind, parseImport } from '../importers.ts'
import { type LinkProblem, linkProblems } from '../monitoring/links.ts'

/** Thrown inside the import transaction so that nothing of the file is kept. */
class UnsafeLinks extends Error {
  constructor(readonly links: LinkProblem[]) {
    super('unsafe links')
  }
}

export const importRoutes: RoutePlugin = async (app, { ctx }) => {
  const { store, layoutFile } = ctx

  app.post('/api/import/parse', async (req) => {
    const b = (req.body ?? {}) as {
      content?: string
      kind?: ImportKind
      filename?: string
      baseHost?: string
      profile?: string
    }
    const p = store.getProfile(b.profile || store.defaultProfileId() || '')
    return parseImport(
      String(b.content ?? ''),
      b.kind ?? 'auto',
      {
        baseHost: b.baseHost || undefined,
        existing: p?.apps ?? [],
        categories: p?.categories ?? [],
        linkSchemes: ctx.options.linkSchemes,
      },
      b.filename ?? '',
    )
  })
  app.get('/api/export', async (req, reply) => {
    const json = (req.query as any)?.format === 'json'
    reply.header('Content-Disposition', `attachment; filename="focus-home.${json ? 'json' : 'yaml'}"`)
    reply.type(json ? 'application/json' : 'text/yaml; charset=utf-8')
    return json ? JSON.stringify(layoutFile.toDocument(), null, 2) : layoutFile.toYaml()
  })
  app.post('/api/import/config', async (req, reply) => {
    const b = (req.body ?? {}) as { content?: string; replace?: boolean }
    try {
      // A link this installation already holds is kept as it is. A link the file brings in must be
      // safe to show: if any is not, nothing of the file is taken and the answer says which.
      const key = (layoutId: string, appId: string) => `${layoutId}\u0000${appId}`
      const held = new Map<string, string>()
      for (const { id } of store.listProfiles())
        for (const a of store.getProfile(id)?.apps ?? []) held.set(key(id, a.id), a.url)
      const n = store.transaction(() => {
        const count = layoutFile.load(String(b.content ?? ''), !!b.replace)
        const bad = store.listProfiles().flatMap(({ id }) =>
          linkProblems(
            (store.getProfile(id)?.apps ?? []).filter((a) => a.url !== held.get(key(id, a.id))),
            ctx.options.linkSchemes,
          ),
        )
        if (bad.length) throw new UnsafeLinks(bad)
        return count
      })
      layoutFile.write()
      ctx.auth.pruneLayouts()
      ctx.refresh()
      return { imported: n, profiles: store.listProfiles() }
    } catch (err: any) {
      if (err instanceof UnsafeLinks)
        return reply.code(400).send({
          error: `Nothing was imported. The link of "${err.links[0].name}" cannot be used. ${err.links[0].reason}`,
          code: 'invalid_link',
          links: err.links,
        })
      return reply.code(400).send({ error: err.message })
    }
  })
}
