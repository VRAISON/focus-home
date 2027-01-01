// What one credential may see: its layouts and the apps in them that are not hidden. Everything
// the assistant API answers is built from this, so anything outside it (a hidden app, another
// layout, an id that never existed) is simply not there, and all three are answered alike.

import { normalizeProfile } from '../../shared/defaults.ts'
import { validateLaunchLink } from '../../shared/launch.ts'
import type { AppEntry, Profile } from '../../shared/types.ts'
import type { Store } from '../db/index.ts'
import type { AssistantStore } from './store.ts'

export interface VisibleApp {
  /** The public ID. */
  id: string
  layout: VisibleLayout
  groupId: string | null
  groupName: string | null
  entry: AppEntry
}

export interface VisibleGroup {
  id: string
  categoryId: string
  name: string
}

export interface VisibleLayout {
  /** The public ID. */
  id: string
  internalId: string
  name: string
  revision: number
  updatedAt: string
  isDefault: boolean
  profile: Profile
  groups: VisibleGroup[]
  /** In display order: group by group, then as the owner arranged them. */
  apps: VisibleApp[]
}

export interface World {
  layouts: VisibleLayout[]
  layoutById: Map<string, VisibleLayout>
  appById: Map<string, VisibleApp>
  /** `layoutId:appId` (internal ids) of every visible app. */
  pairs: Map<string, VisibleApp>
}

export const pairKey = (layoutId: string, appId: string) => `${layoutId.length}:${layoutId}:${appId}`

/** The revision as the API shows it. */
export const revisionText = (revision: number) => `r${revision}`

interface Row {
  id: string
  name: string
  doc: string
  updated_at: string
  revision: number
}

export class Catalog {
  // One built layout per id, reused while its revision stays the same.
  private cache = new Map<string, { revision: number; isDefault: boolean; layout: VisibleLayout }>()

  constructor(
    private store: Store,
    private assistant: AssistantStore,
  ) {}

  private build(row: Row, isDefault: boolean): VisibleLayout {
    const hit = this.cache.get(row.id)
    if (hit && hit.revision === Number(row.revision) && hit.isDefault === isDefault) return hit.layout
    const profile = normalizeProfile(JSON.parse(row.doc), row.id)
    const layout: VisibleLayout = {
      id: this.assistant.publicId('lay', row.id),
      internalId: row.id,
      name: row.name,
      revision: Number(row.revision),
      updatedAt: new Date(row.updated_at).toISOString(),
      isDefault,
      profile,
      groups: profile.categories.map((c) => ({
        id: this.assistant.publicId('grp', row.id, c.id),
        categoryId: c.id,
        name: c.name,
      })),
      apps: [],
    }
    const groupOf = new Map(layout.groups.map((g) => [g.categoryId, g]))
    const order = new Map(layout.groups.map((g, index) => [g.categoryId, index]))
    const visible = profile.apps
      .map((entry, index) => ({ entry, index }))
      .filter(({ entry }) => !entry.hidden)
      .sort(
        (a, b) =>
          (order.get(a.entry.categoryId) ?? Number.MAX_SAFE_INTEGER) -
            (order.get(b.entry.categoryId) ?? Number.MAX_SAFE_INTEGER) || a.index - b.index,
      )
    layout.apps = visible.map(({ entry }) => {
      const group = groupOf.get(entry.categoryId)
      return {
        id: this.assistant.publicId('app', row.id, entry.id),
        layout,
        groupId: group?.id ?? null,
        groupName: group?.name ?? null,
        entry,
      }
    })
    this.cache.set(row.id, { revision: Number(row.revision), isDefault, layout })
    return layout
  }

  /** Everything the given layouts hold that an assistant may learn about. */
  world(layoutIds: readonly string[]): World {
    const world: World = { layouts: [], layoutById: new Map(), appById: new Map(), pairs: new Map() }
    if (layoutIds.length === 0) return world
    const wanted = new Set(layoutIds)
    const defaultId = this.store.defaultProfileId()
    const rows = this.store.db
      .prepare('SELECT id, name, doc, updated_at, revision FROM profiles ORDER BY name, id')
      .all() as unknown as Row[]
    for (const row of rows) {
      if (!wanted.has(row.id)) continue
      const layout = this.build(row, row.id === defaultId)
      world.layouts.push(layout)
      world.layoutById.set(layout.id, layout)
      for (const app of layout.apps) {
        world.appById.set(app.id, app)
        world.pairs.set(pairKey(layout.internalId, app.entry.id), app)
      }
    }
    return world
  }

  /** The current revision of one layout, or null when it does not exist. */
  revisionOf(layoutId: string): number | null {
    const row = this.store.db.prepare('SELECT revision FROM profiles WHERE id = ?').get(layoutId) as
      | { revision: number }
      | undefined
    return row ? Number(row.revision) : null
  }
}

/**
 * A launch link that is safe to hand out: http or https only, and without a user name, password,
 * query or fragment, any of which may carry a secret. Null when the address is not such a link.
 */
export function safeLink(raw: string): string | null {
  // One rule for what a launch link may be (shared/launch.ts): a link it refuses, such as one with
  // a user name or password in it, is not handed out at all. It is never repaired.
  const checked = validateLaunchLink(raw)
  if (!checked.ok || (checked.scheme !== 'http' && checked.scheme !== 'https')) return null
  const url = new URL(checked.url)
  url.search = ''
  url.hash = ''
  const text = url.href
  return text.length <= 2048 && !text.includes('?') && !text.includes('#') ? text : null
}
