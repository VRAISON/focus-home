// Everything assistant access needs, made once when the server starts and shared by the assistant
// API (`routes/assistant.ts`) and the owner's settings (`routes/assistant-owner.ts`).
import crypto from 'node:crypto'
import type { AppEntry } from '../../shared/types.ts'
import type { Store } from '../db/index.ts'
import { Catalog, safeLink } from './catalog.ts'
import { type AssistantHealthSource, emptyHealthSource } from './health-source.ts'
import { DEFAULT_PROPOSAL_TTL_MS, type ProposalHooks, Proposals } from './proposals.ts'
import { AssistantInputError, AssistantStore, RateLimiter } from './store.ts'

export const DEFAULT_REQUESTS_PER_MINUTE = 120
export const DEFAULT_FAILURES_PER_MINUTE = 30

export interface AssistantOptions {
  /** Where health is read from. The server passes its own health model. */
  health?: AssistantHealthSource
  /** Requests one credential may make per minute. */
  requestsPerMinute?: number
  /** Refused sign-ins one address may make per minute before it is told to wait. */
  failuresPerMinute?: number
  /** How long a draft waits for review, in milliseconds. Seven days when left out (FOCUS_PROPOSAL_DAYS). */
  proposalTtlMs?: number
}

/** One app's launch link as the owner sees it when choosing what an assistant may be given. */
export interface LinkChoice {
  appId: string
  name: string
  /** The link an assistant would get: no sign-in details, query or fragment. Null when there is none to give. */
  link: string | null
  approved: boolean
  /** True when the owner agreed to an earlier address and the address has changed since. */
  addressChanged: boolean
}

export interface AssistantServices {
  store: AssistantStore
  catalog: Catalog
  proposals: Proposals
  limiter: RateLimiter
  failures: RateLimiter
  health(): AssistantHealthSource
  /** The link to hand out for an app, or null: only with the owner's agreement to this exact link. */
  approvedLink(layoutId: string, entry: AppEntry): string | null
  listLinks(layoutId: string): LinkChoice[]
  setLinks(layoutId: string, change: { approve?: unknown; revoke?: unknown }): LinkChoice[]
}

const linkHash = (link: string) => crypto.createHash('sha256').update(link).digest('hex')

export function createAssistantServices(deps: {
  store: Store
  now: () => number
  options?: AssistantOptions
  hooks: ProposalHooks
}): AssistantServices {
  const { store, now, options = {} } = deps
  const assistant = new AssistantStore(store, now)
  const catalog = new Catalog(store, assistant)
  const source = options.health ?? emptyHealthSource()
  const db = store.db

  const stored = (layoutId: string) =>
    new Map(
      (
        db.prepare('SELECT app_id, link_hash FROM assistant_links WHERE layout_id = ?').all(layoutId) as {
          app_id: string
          link_hash: string
        }[]
      ).map((r) => [r.app_id, r.link_hash]),
    )

  const listLinks = (layoutId: string): LinkChoice[] => {
    const profile = store.getProfile(layoutId)
    if (!profile) throw new AssistantInputError('no_such_layout', 'No such layout.', 404)
    const approvals = stored(layoutId)
    return profile.apps
      .filter((a) => !a.hidden)
      .map((a) => {
        const link = safeLink(a.url)
        const hash = approvals.get(a.id)
        const approved = !!link && hash === linkHash(link)
        return { appId: a.id, name: a.name, link, approved, addressChanged: !!hash && !approved }
      })
  }

  return {
    store: assistant,
    catalog,
    proposals: new Proposals(store, assistant, catalog, deps.hooks, options.proposalTtlMs ?? DEFAULT_PROPOSAL_TTL_MS),
    limiter: new RateLimiter(options.requestsPerMinute ?? DEFAULT_REQUESTS_PER_MINUTE, now),
    failures: new RateLimiter(options.failuresPerMinute ?? DEFAULT_FAILURES_PER_MINUTE, now),
    health: () => source,
    approvedLink(layoutId, entry) {
      const link = safeLink(entry.url)
      if (!link) return null
      const row = db
        .prepare('SELECT link_hash FROM assistant_links WHERE layout_id = ? AND app_id = ?')
        .get(layoutId, entry.id) as { link_hash: string } | undefined
      return row && row.link_hash === linkHash(link) ? link : null
    },
    listLinks,
    setLinks(layoutId, change) {
      const choices = new Map(listLinks(layoutId).map((c) => [c.appId, c]))
      const ids = (value: unknown) => (Array.isArray(value) ? value.map(String) : [])
      store.transaction(() => {
        for (const appId of ids(change.revoke))
          db.prepare('DELETE FROM assistant_links WHERE layout_id = ? AND app_id = ?').run(layoutId, appId)
        for (const appId of ids(change.approve)) {
          const choice = choices.get(appId)
          if (!choice) throw new AssistantInputError('no_such_app', 'No such app in this layout.', 404)
          if (!choice.link)
            throw new AssistantInputError('no_link', `"${choice.name}" has no web address that can be shared.`)
          db.prepare(
            'INSERT INTO assistant_links (layout_id, app_id, link_hash, approved_at) VALUES (?, ?, ?, ?) ON CONFLICT(layout_id, app_id) DO UPDATE SET link_hash = excluded.link_hash, approved_at = excluded.approved_at',
          ).run(layoutId, appId, linkHash(choice.link), now())
        }
      })
      return listLinks(layoutId)
    },
  }
}
