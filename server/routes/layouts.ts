// Layouts (called profiles in the code): reading the dashboard and saving changes to it.
import { demoProfile, emptyProfile, slug } from '../../shared/defaults.ts'
import type { Profile } from '../../shared/types.ts'
import { revisionText } from '../assistant/catalog.ts'
import type { RoutePlugin } from '../context.ts'
import { incomingLinks, withSafeLinks } from '../monitoring/links.ts'

/** Thrown inside the save transaction when the layout is no longer the one the editor started from. */
class LayoutChanged extends Error {}

export const layoutRoutes: RoutePlugin = async (app, { ctx }) => {
  const { store, layoutFile, auth } = ctx
  // Saving a layout contacts nothing: a check in it runs only once its destination is approved.
  const changed = () => {
    layoutFile.write()
    ctx.health.sync()
  }
  /** The revision of a layout as text ("r12"). It changes whenever the layout's content changes. */
  const revisionOf = (id: string) => {
    const n = ctx.assistant.catalog.revisionOf(id)
    return n === null ? undefined : revisionText(n)
  }

  // Any signed-in person. A viewer gets only their own layouts; one they may not see is treated
  // exactly like one that does not exist (they get their default instead).
  app.get('/api/state', { config: { access: 'session' } }, async (req, reply) => {
    const wanted = (req.query as any)?.profile as string | undefined
    const profile = ctx.resolveLayout(req, wanted)
    if (!profile)
      return reply.code(404).send({
        error: ctx.isOwner(req) ? 'No dashboard exists yet.' : 'No layout has been shared with you yet.',
        code: 'no_layout',
      })
    return {
      session: ctx.session(req),
      profiles: ctx.visibleLayouts(req),
      profile: withSafeLinks(profile, ctx.options.linkSchemes, ctx.isOwner(req)),
      // For the editor, which only the owner has: what to send back as `baseRevision` when saving.
      ...(ctx.isOwner(req) ? { revision: revisionOf(profile.id) } : {}),
    }
  })
  app.put('/api/profiles/:id', async (req, reply) => {
    const id = (req.params as any).id as string
    if (!store.getProfile(id)) return reply.code(404).send({ error: 'No such layout.' })
    // A launch link is only ever opened by a browser. A new or changed one is checked for being
    // safe to show, and refused as written when it is not. Saving contacts nothing.
    // `baseRevision` travels beside the layout's own fields and is not part of the layout.
    const { baseRevision, ...sent } = (req.body ?? {}) as Profile & { baseRevision?: unknown }
    const stale = () =>
      reply.code(409).send({
        error: 'This layout was changed somewhere else after you opened it. Nothing was saved.',
        code: 'layout_changed',
        revision: revisionOf(id),
        profile: withSafeLinks(store.getProfile(id)!, ctx.options.linkSchemes, true),
      })
    if (baseRevision !== undefined && baseRevision !== null && baseRevision !== revisionOf(id)) return stale()
    const { profile: incoming, problems: bad } = incomingLinks(
      { ...(sent as Profile), id },
      store.getProfile(id),
      ctx.options.linkSchemes,
    )
    if (bad.length)
      return reply.code(400).send({
        error: `The link of "${bad[0].name}" cannot be saved. ${bad[0].reason}`,
        code: 'invalid_link',
        links: bad,
      })
    let saved: Profile
    try {
      // Checked again and saved in one step, so two saves that arrive together cannot both pass.
      saved = store.transaction(() => {
        if (baseRevision !== undefined && baseRevision !== null && baseRevision !== revisionOf(id))
          throw new LayoutChanged()
        return store.saveProfile(incoming)
      })
    } catch (err) {
      if (err instanceof LayoutChanged) return stale()
      throw err
    }
    changed()
    return {
      profile: withSafeLinks(saved, ctx.options.linkSchemes, true),
      profiles: store.listProfiles(),
      revision: revisionOf(id),
    }
  })
  app.post('/api/profiles', async (req, reply) => {
    const b = (req.body ?? {}) as { name?: string; from?: string }
    const name = String(b.name ?? '').trim()
    if (!name) return reply.code(400).send({ error: 'Give the layout a name.' })
    let id = slug(name) || 'layout'
    while (store.getProfile(id)) id += '-2'
    const source =
      b.from === 'demo'
        ? demoProfile()
        : b.from && store.getProfile(b.from)
          ? store.getProfile(b.from)!
          : emptyProfile(id, name)
    const saved = store.saveProfile({ ...structuredClone(source), id, name })
    changed()
    return { profile: saved, profiles: store.listProfiles(), revision: revisionOf(id) }
  })
  app.delete('/api/profiles/:id', async (req, reply) => {
    const id = (req.params as any).id as string
    if (store.listProfiles().length <= 1) return reply.code(400).send({ error: 'The last layout cannot be deleted.' })
    store.deleteProfile(id)
    auth.pruneLayouts()
    changed()
    return { profiles: store.listProfiles() }
  })
  app.post('/api/profiles/:id/default', async (req, reply) => {
    const id = (req.params as any).id as string
    if (!store.getProfile(id)) return reply.code(404).send({ error: 'No such layout.' })
    store.setMeta('default_profile', id)
    layoutFile.write()
    return { profiles: store.listProfiles() }
  })
}
