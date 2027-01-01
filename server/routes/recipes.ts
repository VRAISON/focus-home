// Sharing a layout with someone else, and taking one in. Owner only (the default for every route).
//
//   GET  /api/share/recipes   the example recipes that ship with FOCUS Home
//   POST /api/share/export    { layoutId, kind?: 'layout' | 'recipe', includeAddresses?, name?, description?,
//                               slotLabels?, useAppNames? } -> the exact file text, and what was left out
//   POST /api/share/preview   { content, name?, sourceLayoutId? } -> what applying would create
//   POST /api/share/apply     { content, name?, sourceLayoutId?, slots?, placeholders? } -> a NEW layout
//
// `content` is the text of a share file, or the parsed file. The private YAML/JSON copy of every
// layout (`GET /api/export`, `POST /api/import/config`) is a different thing and is kept as it
// was: it holds check settings and addresses and is for the owner's own use.
import mediaEvening from '../../config/examples/recipes/media-evening.focus-recipe.json' with { type: 'json' }
import starterHome from '../../config/examples/recipes/starter-home.focus-layout.json' with { type: 'json' }
import troubleshooting from '../../config/examples/recipes/troubleshooting.focus-recipe.json' with { type: 'json' }
import type { RoutePlugin } from '../context.ts'
import {
  buildImportedLayout,
  exportLayout,
  previewImport,
  readShareFile,
  SHARE_MAX_BYTES,
  type ShareDocument,
  ShareError,
} from '../recipes.ts'

/** The examples, by id. Each is a complete, valid share file with made-up content. */
export const BUILT_IN_RECIPES: Record<string, unknown> = {
  troubleshooting,
  'media-evening': mediaEvening,
  'starter-home': starterHome,
}

export const recipeRoutes: RoutePlugin = async (app, { ctx }) => {
  const { store } = ctx
  const body = (req: { body?: unknown }) =>
    (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>
  const refuse = (reply: import('fastify').FastifyReply, err: unknown) => {
    if (!(err instanceof ShareError)) throw err
    return reply.code(err.status).send({ error: err.message, code: err.code })
  }
  /** The file a request carries: its own text, or the id of a built-in example. */
  const fileOf = (b: Record<string, unknown>): ShareDocument => {
    if (typeof b.recipe === 'string') {
      const found = BUILT_IN_RECIPES[b.recipe]
      if (!found) throw new ShareError('no_such_recipe', 'No such example.', 404)
      return readShareFile(found)
    }
    return readShareFile(b.content)
  }
  const sourceOf = (b: Record<string, unknown>) => {
    if (b.sourceLayoutId === undefined || b.sourceLayoutId === null || b.sourceLayoutId === '') return undefined
    const source = store.getProfile(String(b.sourceLayoutId))
    if (!source) throw new ShareError('no_such_layout', 'No such layout.', 404)
    return source
  }
  const limit = { bodyLimit: SHARE_MAX_BYTES * 2 }

  app.get('/api/share/recipes', async () => ({
    recipes: Object.entries(BUILT_IN_RECIPES).map(([id, raw]) => {
      const doc = readShareFile(raw)
      return {
        id,
        kind: doc.kind,
        name: doc.name,
        description: doc.description ?? '',
        groups: doc.groups.map((g) => g.name),
        entries: (doc.kind === 'recipe' ? doc.slots : doc.apps)?.length ?? 0,
      }
    }),
  }))

  app.post('/api/share/export', limit, async (req, reply) => {
    try {
      const b = body(req)
      const profile = store.getProfile(String(b.layoutId ?? ''))
      if (!profile) throw new ShareError('no_such_layout', 'No such layout.', 404)
      const labels =
        b.slotLabels && typeof b.slotLabels === 'object'
          ? Object.fromEntries(Object.entries(b.slotLabels as Record<string, unknown>).map(([k, v]) => [k, String(v)]))
          : undefined
      return exportLayout(profile, {
        kind: b.kind === 'recipe' ? 'recipe' : 'layout',
        includeAddresses: b.includeAddresses === true,
        name: typeof b.name === 'string' ? b.name : undefined,
        description: typeof b.description === 'string' ? b.description : undefined,
        slotLabels: labels,
        useAppNames: b.useAppNames === true,
      })
    } catch (err) {
      return refuse(reply, err)
    }
  })

  app.post('/api/share/preview', limit, async (req, reply) => {
    try {
      const b = body(req)
      const doc = fileOf(b)
      return {
        preview: previewImport(doc, store.listProfiles(), sourceOf(b), typeof b.name === 'string' ? b.name : undefined),
        document: doc,
      }
    } catch (err) {
      return refuse(reply, err)
    }
  })

  app.post('/api/share/apply', limit, async (req, reply) => {
    try {
      const b = body(req)
      const doc = fileOf(b)
      // Read, build and save in one transaction: either the whole new layout exists, or nothing changed.
      const saved = store.transaction(() =>
        store.saveProfile(
          buildImportedLayout(doc, store.listProfiles(), {
            name: typeof b.name === 'string' ? b.name : undefined,
            source: sourceOf(b),
            slots: b.slots && typeof b.slots === 'object' ? (b.slots as Record<string, string | null>) : undefined,
            placeholders: b.placeholders === true,
          }),
        ),
      )
      ctx.layoutFile.write()
      ctx.refresh()
      const p = ctx.principal(req)
      ctx.auth.audit.record('layout.imported', {
        accountId: p?.accountId ?? null,
        accountName: p?.name ?? null,
        ip: req.ip,
        detail: { layout: saved.id, kind: doc.kind, apps: saved.apps.length },
      })
      return reply.code(201).send({ profile: saved, profiles: store.listProfiles() })
    } catch (err) {
      return refuse(reply, err)
    }
  })
}
