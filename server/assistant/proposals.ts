// Proposals: a draft layout an assistant made, and what the owner can do with one.
//
// A draft changes nothing. It names apps that already exist in one layout (the base) and says how
// to group them; it cannot carry a link, a check, a credential or markup, because it has no field
// for any of them. Only a signed-in owner can approve one, and approving does one of two things:
//
//   copy     (the default) makes a new layout from the draft. The base layout is not touched. The
//            new layout is private: no household account and no credential can see it until the
//            owner shares it.
//   replace  rearranges the base layout itself, and only while it is still at the revision the
//            draft was made from.
//
// Either can be undone, which puts things back exactly as they were.
import crypto from 'node:crypto'
import * as z from 'zod'
import {
  PROPOSAL_MAX_APPS,
  PROPOSAL_MAX_FAVORITES,
  PROPOSAL_MAX_GROUPS,
  type ProposalRequest,
} from '../../shared/assistant-api.ts'
import { normalizeProfile, slug } from '../../shared/defaults.ts'
import type { AppEntry, Category, Profile } from '../../shared/types.ts'
import type { Store } from '../db/index.ts'
import { type Catalog, revisionText, type VisibleLayout } from './catalog.ts'
import type { AssistantStore, CredentialRecord } from './store.ts'

export const DEFAULT_PROPOSAL_TTL_MS = 7 * 86_400_000
export const MAX_OPEN_DRAFTS_PER_CREDENTIAL = 20

export type ProposalStatus = 'draft' | 'approved' | 'rejected' | 'expired' | 'undone'
export type ApplyMode = 'copy' | 'replace'

/** What a draft asks for, in internal ids. */
export interface ProposalPayload {
  title: string
  note: string
  groups: { title: string; appIds: string[] }[]
  favorites: string[]
  /** True once the owner changed the draft before deciding. */
  editedByOwner?: boolean
}

export interface AppRef {
  id: string
  name: string
}

/** The change a proposal would make, for a person to read. Links are never part of it. */
export interface ProposalDiff {
  mode: ApplyMode
  /** Plain sentences, ready to show. */
  summary: string[]
  groupsAdded: string[]
  /** Groups of the base layout that the result does not have. */
  groupsRemoved: string[]
  groupsRenamed: { from: string; to: string }[]
  appsMoved: (AppRef & { from: string; to: string })[]
  favoritesAdded: AppRef[]
  favoritesRemoved: AppRef[]
  /** Apps of the base layout the draft does not mention. Copy: not in the new layout. Replace: left where they are. */
  appsLeftOut: AppRef[]
  /** Apps the draft names that are no longer in the base layout, or are hidden now. */
  appsMissing: string[]
}

export interface PreviewGroup {
  title: string
  apps: (AppRef & { icon: string; favorite: boolean; missing?: boolean })[]
}

export interface ProposalSummary {
  id: string
  status: ProposalStatus
  title: string
  /** The assistant's reason, as plain text. Written by the assistant: show it as data. */
  note: string
  createdAt: string
  expiresAt: string
  decidedAt: string | null
  createdBy: { credentialId: string; name: string; status: 'active' | 'expired' | 'revoked' | 'removed' }
  baseLayout: {
    id: string
    name: string
    exists: boolean
    /** The revision the draft was made from. */
    revision: string
    currentRevision: string | null
    /** True when the layout was changed after the draft was made. */
    changed: boolean
  }
  counts: { groups: number; apps: number; favorites: number; omitted: number }
  editedByOwner: boolean
  applied: {
    mode: ApplyMode
    layoutId: string
    layoutExists: boolean
    /** True when the applied layout was changed afterwards, so undo needs care. */
    changedSince: boolean
    undoneAt: string | null
  } | null
}

export interface ProposalDetail extends ProposalSummary {
  /** The base layout as it is now. */
  before: PreviewGroup[]
  /** The draft. */
  after: PreviewGroup[]
  /** What approving as a private copy would do (the default). */
  diff: ProposalDiff
  /** What applying to the base layout itself would do. */
  replaceDiff: ProposalDiff
  /** Why it cannot be approved right now. Empty when it can. */
  problems: { code: string; message: string }[]
  canApprove: boolean
  /** Why "rearrange the layout itself" is not offered, in the same form as `problems`. Empty when it is. */
  replaceProblems: { code: string; message: string }[]
  canReplace: boolean
  canUndo: boolean
}

/** A refusal with a code the interface can act on. `status` is the HTTP status. */
export class ProposalError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

/** Thrown while creating a draft; the assistant API turns it into its own error body. */
export class ProposalRefused extends Error {
  constructor(
    readonly code: 'not_found' | 'conflict' | 'invalid_request',
    readonly reason?: 'stale_revision' | 'duplicate_request',
  ) {
    super(code)
  }
}

const EditSchema = z.object({
  title: z.string().trim().min(1).max(80).optional(),
  groups: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(60),
        appIds: z.array(z.string().min(1).max(200)).min(1).max(PROPOSAL_MAX_APPS),
      }),
    )
    .min(1)
    .max(PROPOSAL_MAX_GROUPS)
    .optional(),
  favorites: z.array(z.string().min(1).max(200)).max(PROPOSAL_MAX_FAVORITES).optional(),
})

const iso = (ms: number) => new Date(ms).toISOString()
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
const quote = (text: string) => `"${text}"`
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

function listNames(names: string[], max = 6): string {
  if (names.length <= max) return names.map(quote).join(', ')
  return `${names.slice(0, max).map(quote).join(', ')} and ${names.length - max} more`
}

/** The groups of a layout that hold at least one app that is not hidden, with those apps. */
function shownGroups(profile: Profile): { category: Category; apps: AppEntry[] }[] {
  return profile.categories
    .map((category) => ({
      category,
      apps: profile.apps.filter((a) => a.categoryId === category.id && !a.hidden),
    }))
    .filter((g) => g.apps.length > 0)
}

/** Compares a draft with its base layout. */
export function computeDiff(base: Profile, payload: ProposalPayload, mode: ApplyMode): ProposalDiff {
  const visible = new Map(base.apps.filter((a) => !a.hidden).map((a) => [a.id, a]))
  const groupNameOf = new Map(base.categories.map((c) => [c.id, c.name]))
  const baseGroups = shownGroups(base)
  const listed = new Set<string>()
  const appsMissing: string[] = []
  for (const group of payload.groups)
    for (const id of group.appIds) {
      if (visible.has(id)) listed.add(id)
      else appsMissing.push(id)
    }
  const ref = (id: string): AppRef => ({ id, name: visible.get(id)?.name ?? id })

  const groupsRenamed: { from: string; to: string }[] = []
  for (const group of payload.groups) {
    if (baseGroups.some((g) => same(g.category.name, group.title))) continue
    const ids = new Set(group.appIds)
    const old = baseGroups.find(
      (g) =>
        g.apps.length === ids.size &&
        g.apps.every((a) => ids.has(a.id)) &&
        !payload.groups.some((p) => same(p.title, g.category.name)) &&
        !groupsRenamed.some((r) => r.from === g.category.name),
    )
    if (old) groupsRenamed.push({ from: old.category.name, to: group.title })
  }
  const renamedTo = new Set(groupsRenamed.map((r) => r.to))
  const renamedFrom = new Set(groupsRenamed.map((r) => r.from))

  const groupsAdded = payload.groups
    .filter((g) => !renamedTo.has(g.title) && !baseGroups.some((b) => same(b.category.name, g.title)))
    .map((g) => g.title)
  const groupsRemoved = baseGroups
    .filter((g) => !renamedFrom.has(g.category.name) && !payload.groups.some((p) => same(p.title, g.category.name)))
    // Replacing keeps a group that still holds apps the draft does not mention.
    .filter((g) => mode === 'copy' || g.apps.every((a) => listed.has(a.id)))
    .map((g) => g.category.name)

  const appsMoved: ProposalDiff['appsMoved'] = []
  for (const group of payload.groups)
    for (const id of group.appIds) {
      const app = visible.get(id)
      if (!app) continue
      const from = groupNameOf.get(app.categoryId) ?? ''
      if (same(from, group.title)) continue
      if (groupsRenamed.some((r) => r.from === from && r.to === group.title)) continue
      appsMoved.push({ ...ref(id), from, to: group.title })
    }

  const favorites = new Set(payload.favorites)
  const favoritesAdded = [...listed].filter((id) => favorites.has(id) && !visible.get(id)?.favorite).map(ref)
  const favoritesRemoved = [...listed].filter((id) => !favorites.has(id) && !!visible.get(id)?.favorite).map(ref)
  const appsLeftOut = [...visible.values()].filter((a) => !listed.has(a.id)).map((a) => ref(a.id))

  const summary: string[] = []
  if (mode === 'copy')
    summary.push(
      `Creates a new private layout ${quote(payload.title)} with ${plural(listed.size, 'app')} in ${plural(payload.groups.length, 'group')}. ${quote(base.name)} is not changed.`,
    )
  else
    summary.push(
      `Rearranges ${quote(base.name)} itself: ${plural(listed.size, 'app')} in ${plural(payload.groups.length, 'group')}.`,
    )
  if (groupsAdded.length)
    summary.push(`New ${groupsAdded.length === 1 ? 'group' : 'groups'}: ${listNames(groupsAdded)}.`)
  for (const r of groupsRenamed.slice(0, 6)) summary.push(`Group ${quote(r.from)} is renamed to ${quote(r.to)}.`)
  if (groupsRemoved.length)
    summary.push(
      mode === 'copy'
        ? `Not carried over from ${quote(base.name)}: ${groupsRemoved.length === 1 ? 'group' : 'groups'} ${listNames(groupsRemoved)}.`
        : `${groupsRemoved.length === 1 ? 'Group' : 'Groups'} ${listNames(groupsRemoved)} would be empty and ${groupsRemoved.length === 1 ? 'is' : 'are'} removed.`,
    )
  for (const group of payload.groups) {
    const moved = appsMoved.filter((m) => m.to === group.title)
    if (moved.length) summary.push(`Moved into ${quote(group.title)}: ${listNames(moved.map((m) => m.name))}.`)
  }
  if (favoritesAdded.length) summary.push(`Added to favourites: ${listNames(favoritesAdded.map((a) => a.name))}.`)
  if (favoritesRemoved.length)
    summary.push(
      mode === 'copy'
        ? `Not a favourite in the new layout: ${listNames(favoritesRemoved.map((a) => a.name))}.`
        : `Removed from favourites: ${listNames(favoritesRemoved.map((a) => a.name))}.`,
    )
  if (appsLeftOut.length)
    summary.push(
      mode === 'copy'
        ? `${plural(appsLeftOut.length, 'app')} from ${quote(base.name)} ${appsLeftOut.length === 1 ? 'is' : 'are'} not in the new layout.`
        : `${plural(appsLeftOut.length, 'app')} the draft does not mention ${appsLeftOut.length === 1 ? 'stays where it is' : 'stay where they are'}.`,
    )
  if (appsMissing.length)
    summary.push(
      `${plural(appsMissing.length, 'app')} named by the draft ${appsMissing.length === 1 ? 'is' : 'are'} no longer in ${quote(base.name)}.`,
    )
  summary.push('No link, check or sign-in detail is added or changed.')

  return {
    mode,
    summary,
    groupsAdded,
    groupsRemoved,
    groupsRenamed,
    appsMoved,
    favoritesAdded,
    favoritesRemoved,
    appsLeftOut,
    appsMissing,
  }
}

function uniqueId(wanted: string, taken: Set<string>, fallback: string): string {
  let id = wanted || fallback
  for (let n = 2; taken.has(id); n++) id = `${wanted || fallback}-${n}`
  taken.add(id)
  return id
}

/** The layout a draft turns into. Apps are copies of the base layout's own entries, so nothing new
 *  (no address, no check) can come from the draft. Apps the base no longer shows are skipped. */
export function buildLayout(
  base: Profile,
  payload: ProposalPayload,
  mode: ApplyMode,
  target: { id: string; name: string },
): Profile {
  const visible = new Map(base.apps.filter((a) => !a.hidden).map((a) => [a.id, a]))
  const favorites = new Set(payload.favorites)
  const listed = new Set(payload.groups.flatMap((g) => g.appIds).filter((id) => visible.has(id)))
  const taken = new Set<string>(mode === 'replace' ? base.categories.map((c) => c.id) : [])
  const categories: Category[] = []
  const apps: AppEntry[] = []
  for (const group of payload.groups) {
    const old = base.categories.find((c) => same(c.name, group.title))
    let category = categories.find((c) => same(c.name, group.title))
    if (!category) {
      category = {
        id: old && mode === 'replace' ? old.id : uniqueId(slug(group.title), taken, 'group'),
        name: group.title,
        icon: old?.icon,
        collapsed: false,
      }
      categories.push(category)
    }
    for (const id of group.appIds) {
      const app = visible.get(id)
      if (!app) continue
      apps.push({ ...structuredClone(app), categoryId: category.id, favorite: favorites.has(id) || undefined })
    }
  }
  if (mode === 'copy')
    return normalizeProfile({ ...structuredClone(base), id: target.id, name: target.name, categories, apps }, target.id)
  // Replace: apps the draft does not mention stay in their groups, after the proposed ones.
  const rest = base.apps.filter((a) => !listed.has(a.id))
  for (const category of base.categories)
    if (!categories.some((c) => c.id === category.id) && rest.some((a) => a.categoryId === category.id))
      categories.push(structuredClone(category))
  return normalizeProfile({ ...structuredClone(base), categories, apps: [...apps, ...structuredClone(rest)] }, base.id)
}

interface Row {
  id: string
  credential_id: string
  credential_name: string
  request_id: string
  base_layout_id: string
  base_layout_name: string
  base_revision: number
  title: string
  rationale: string
  payload: string
  diff: string
  status: ProposalStatus
  created_at: number
  expires_at: number
  decided_at: number | null
  mode: ApplyMode | null
  applied_layout_id: string | null
  applied_revision: number | null
  undo_snapshot: string | null
  undone_at: number | null
}

export interface ProposalHooks {
  /** Called after layouts changed: rewrite the YAML file, tell the monitor. */
  layoutsChanged(removed: boolean): void
}

export class Proposals {
  constructor(
    private store: Store,
    private assistant: AssistantStore,
    private catalog: Catalog,
    private hooks: ProposalHooks,
    readonly ttlMs = DEFAULT_PROPOSAL_TTL_MS,
  ) {}

  private get db() {
    return this.store.db
  }
  private now() {
    return this.assistant.now()
  }

  /** Drafts past their time become `expired`. Called before anything reads or decides. */
  expireDue() {
    this.db
      .prepare(
        "UPDATE assistant_proposals SET status = 'expired', decided_at = ? WHERE status = 'draft' AND expires_at <= ?",
      )
      .run(this.now(), this.now())
  }

  count(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM assistant_proposals').get() as { n: number }).n
  }

  // ---------- For the assistant API ----------

  /**
   * Stores a draft. Touches no layout and contacts nothing. Every app must be one the credential
   * can see in the base layout; if any is not, the refusal does not say which.
   */
  create(
    credential: CredentialRecord,
    base: VisibleLayout | undefined,
    request: ProposalRequest,
    appIds: Map<string, string | undefined>,
  ) {
    if (!base) throw new ProposalRefused('not_found')
    const internal = (publicId: string) => appIds.get(publicId)
    const groups = request.groups.map((g) => ({ title: g.title, appIds: g.appIds.map(internal) }))
    const favorites = (request.favorites ?? []).map(internal)
    if (groups.some((g) => g.appIds.some((id) => id === undefined)) || favorites.some((id) => id === undefined))
      throw new ProposalRefused('not_found')
    const payload: ProposalPayload = {
      title: request.title,
      note: request.note ?? '',
      groups: groups as ProposalPayload['groups'],
      favorites: favorites as string[],
    }
    return this.store.transaction(() => {
      this.expireDue()
      const used = this.db
        .prepare('SELECT 1 FROM assistant_proposals WHERE credential_id = ? AND request_id = ?')
        .get(credential.id, request.requestId)
      if (used) throw new ProposalRefused('conflict', 'duplicate_request')
      const current = this.catalog.revisionOf(base.internalId)
      if (current === null) throw new ProposalRefused('not_found')
      if (request.baseRevision !== revisionText(current)) throw new ProposalRefused('conflict', 'stale_revision')
      const open = this.db
        .prepare("SELECT COUNT(*) AS n FROM assistant_proposals WHERE credential_id = ? AND status = 'draft'")
        .get(credential.id) as { n: number }
      if (open.n >= MAX_OPEN_DRAFTS_PER_CREDENTIAL) throw new ProposalRefused('invalid_request')

      const diff = computeDiff(base.profile, payload, 'copy')
      const named = credential.scopes.includes('catalog')
      const lines = named
        ? diff.summary
        : [
            `Creates a new private layout with ${plural(payload.groups.flatMap((g) => g.appIds).length, 'app')} in ${plural(payload.groups.length, 'group')}. The base layout is not changed.`,
            ...payload.groups.map((g) => `Group ${quote(g.title)}: ${plural(g.appIds.length, 'app')}.`),
            'No link, check or sign-in detail is added or changed.',
          ]
      const id = `prop_${crypto.randomBytes(12).toString('base64url')}`
      const createdAt = this.now()
      const expiresAt = createdAt + this.ttlMs
      this.db
        .prepare(
          "INSERT INTO assistant_proposals (id, credential_id, credential_name, request_id, base_layout_id, base_layout_name, base_revision, title, rationale, payload, diff, status, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)",
        )
        .run(
          id,
          credential.id,
          credential.name,
          request.requestId,
          base.internalId,
          base.name,
          current,
          payload.title,
          payload.note,
          JSON.stringify(payload),
          JSON.stringify(lines),
          createdAt,
          expiresAt,
        )
      const apps = payload.groups.flatMap((g) => g.appIds).length
      return {
        id,
        status: 'draft' as const,
        title: payload.title,
        baseLayoutId: base.id,
        baseRevision: revisionText(current),
        createdAt: iso(createdAt),
        expiresAt: iso(expiresAt),
        reviewPath: `/?proposal=${id}`,
        counts: {
          groups: payload.groups.length,
          apps,
          favorites: payload.favorites.length,
          omitted: Math.max(0, base.apps.length - apps),
        },
        diff: lines.slice(0, 40).map((line) => line.slice(0, 240)),
      }
    })
  }

  // ---------- For the owner ----------

  private row(id: string): Row {
    this.expireDue()
    const row = this.db.prepare('SELECT * FROM assistant_proposals WHERE id = ?').get(id) as unknown as Row | undefined
    if (!row) throw new ProposalError(404, 'no_such_proposal', 'No such proposal.')
    return row
  }

  private summarize(row: Row): ProposalSummary {
    const payload = JSON.parse(row.payload) as ProposalPayload
    const credential = this.assistant.get(row.credential_id)
    const currentRevision = this.catalog.revisionOf(row.base_layout_id)
    const base = currentRevision === null ? undefined : this.store.getProfile(row.base_layout_id)
    const apps = payload.groups.flatMap((g) => g.appIds).length
    const appliedRevision = row.applied_layout_id ? this.catalog.revisionOf(row.applied_layout_id) : null
    return {
      id: row.id,
      status: row.status,
      title: payload.title,
      note: payload.note,
      createdAt: iso(Number(row.created_at)),
      expiresAt: iso(Number(row.expires_at)),
      decidedAt: row.decided_at === null ? null : iso(Number(row.decided_at)),
      createdBy: {
        credentialId: row.credential_id,
        name: credential?.name ?? row.credential_name,
        status: credential ? this.assistant.info(credential).status : 'removed',
      },
      baseLayout: {
        id: row.base_layout_id,
        name: base?.name ?? row.base_layout_name,
        exists: !!base,
        revision: revisionText(Number(row.base_revision)),
        currentRevision: currentRevision === null ? null : revisionText(currentRevision),
        changed: currentRevision !== Number(row.base_revision),
      },
      counts: {
        groups: payload.groups.length,
        apps,
        favorites: payload.favorites.length,
        omitted: base ? Math.max(0, base.apps.filter((a) => !a.hidden).length - apps) : 0,
      },
      editedByOwner: !!payload.editedByOwner,
      applied:
        row.mode && row.applied_layout_id
          ? {
              mode: row.mode,
              layoutId: row.applied_layout_id,
              layoutExists: appliedRevision !== null,
              changedSince: appliedRevision !== null && appliedRevision !== Number(row.applied_revision),
              undoneAt: row.undone_at === null ? null : iso(Number(row.undone_at)),
            }
          : null,
    }
  }

  list(filter: { status?: string } = {}): ProposalSummary[] {
    this.expireDue()
    const rows = this.db
      .prepare('SELECT * FROM assistant_proposals ORDER BY created_at DESC, id LIMIT 200')
      .all() as unknown as Row[]
    return rows.filter((r) => !filter.status || r.status === filter.status).map((r) => this.summarize(r))
  }

  /** Why a draft cannot be approved as it stands. Checked when shown and again when deciding. */
  private problems(row: Row, base: Profile | undefined, payload: ProposalPayload, mode: ApplyMode) {
    const out: { code: string; message: string }[] = []
    if (row.status !== 'draft') {
      out.push({
        code: row.status === 'expired' ? 'expired' : 'already_decided',
        message:
          row.status === 'expired'
            ? 'This draft has expired. Ask the assistant for a new one.'
            : 'This proposal was already decided.',
      })
      return out
    }
    const credential = this.assistant.get(row.credential_id)
    const status = credential ? this.assistant.info(credential).status : 'removed'
    if (!credential || status !== 'active')
      out.push({
        code: 'credential_invalid',
        message: `The credential that made this draft is ${status === 'removed' ? 'gone' : status}. The draft can be rejected, not approved.`,
      })
    else if (!credential.scopes.includes('propose') || !credential.layouts.includes(row.base_layout_id))
      out.push({
        code: 'credential_invalid',
        message: 'The credential that made this draft is no longer allowed to propose changes to this layout.',
      })
    if (!base) {
      out.push({ code: 'layout_gone', message: 'The layout this draft was made from no longer exists.' })
      return out
    }
    const visible = new Set(base.apps.filter((a) => !a.hidden).map((a) => a.id))
    const missing = payload.groups.flatMap((g) => g.appIds).filter((id) => !visible.has(id))
    if (missing.length)
      out.push({
        code: 'apps_changed',
        message: `${plural(missing.length, 'app')} in this draft ${missing.length === 1 ? 'is' : 'are'} no longer in ${quote(base.name)} (removed or hidden). Take ${missing.length === 1 ? 'it' : 'them'} out of the draft to approve it.`,
      })
    if (mode === 'replace' && this.catalog.revisionOf(row.base_layout_id) !== Number(row.base_revision))
      out.push({
        code: 'stale_revision',
        message: `${quote(base.name)} was changed after this draft was made, so the draft cannot be applied to it. It can still be approved as a separate copy.`,
      })
    return out
  }

  private preview(base: Profile | undefined, payload: ProposalPayload) {
    const toRef = (a: AppEntry, favorite: boolean) => ({ id: a.id, name: a.name, icon: a.icon ?? '', favorite })
    const before: PreviewGroup[] = base
      ? shownGroups(base).map((g) => ({ title: g.category.name, apps: g.apps.map((a) => toRef(a, !!a.favorite)) }))
      : []
    const visible = new Map((base?.apps ?? []).filter((a) => !a.hidden).map((a) => [a.id, a]))
    const favorites = new Set(payload.favorites)
    const after: PreviewGroup[] = payload.groups.map((g) => ({
      title: g.title,
      apps: g.appIds.map((id) => {
        const app = visible.get(id)
        return app
          ? toRef(app, favorites.has(id))
          : { id, name: 'No longer available', icon: '', favorite: false, missing: true }
      }),
    }))
    return { before, after }
  }

  get(id: string): ProposalDetail {
    const row = this.row(id)
    const payload = JSON.parse(row.payload) as ProposalPayload
    const base = this.store.getProfile(row.base_layout_id)
    const summary = this.summarize(row)
    const empty = (mode: ApplyMode): ProposalDiff => ({
      mode,
      summary: ['The layout this draft was made from no longer exists.'],
      groupsAdded: [],
      groupsRemoved: [],
      groupsRenamed: [],
      appsMoved: [],
      favoritesAdded: [],
      favoritesRemoved: [],
      appsLeftOut: [],
      appsMissing: [],
    })
    const problems = this.problems(row, base, payload, 'copy')
    // With the codes an approval would answer with: a changed layout is `conflict`.
    const replaceProblems = this.problems(row, base, payload, 'replace').map((p) => ({
      ...p,
      code: p.code === 'stale_revision' ? 'conflict' : p.code,
    }))
    return {
      ...summary,
      ...this.preview(base, payload),
      diff: base ? computeDiff(base, payload, 'copy') : empty('copy'),
      replaceDiff: base ? computeDiff(base, payload, 'replace') : empty('replace'),
      problems,
      canApprove: problems.length === 0,
      replaceProblems,
      canReplace: replaceProblems.length === 0,
      canUndo: row.status === 'approved',
    }
  }

  /** The owner changes a draft before deciding: its title, its groups, its favourites. */
  edit(id: string, input: unknown): ProposalDetail {
    const parsed = EditSchema.safeParse(input)
    if (!parsed.success) throw new ProposalError(400, 'invalid', 'That change to the draft is not valid.')
    this.store.transaction(() => {
      const row = this.row(id)
      if (row.status !== 'draft') throw new ProposalError(409, 'already_decided', 'Only a draft can be changed.')
      const base = this.store.getProfile(row.base_layout_id)
      if (!base) throw new ProposalError(409, 'layout_gone', 'The layout this draft was made from no longer exists.')
      const payload = JSON.parse(row.payload) as ProposalPayload
      const next: ProposalPayload = {
        ...payload,
        title: parsed.data.title ?? payload.title,
        groups: parsed.data.groups ?? payload.groups,
        favorites: parsed.data.favorites ?? payload.favorites,
        editedByOwner: true,
      }
      const ids = next.groups.flatMap((g) => g.appIds)
      const inBase = new Set(base.apps.filter((a) => !a.hidden).map((a) => a.id))
      if (new Set(ids).size !== ids.length) throw new ProposalError(400, 'invalid', 'An app can be in one group only.')
      if (ids.some((appId) => !inBase.has(appId)))
        throw new ProposalError(400, 'invalid', `A draft can only hold apps that are in ${quote(base.name)}.`)
      next.favorites = [...new Set(next.favorites)].filter((appId) => ids.includes(appId))
      this.db
        .prepare('UPDATE assistant_proposals SET title = ?, payload = ? WHERE id = ?')
        .run(next.title, JSON.stringify(next), id)
    })
    return this.get(id)
  }

  /**
   * Approves a draft. Everything is checked again and applied in one transaction: the draft is
   * still a draft, its credential is still valid and still allowed, the layout and every app are
   * still there, and (for `replace`) the layout is still at the revision the draft was made from.
   */
  approve(id: string, options: { mode?: unknown; name?: unknown } = {}): ProposalDetail {
    const mode: ApplyMode = options.mode === 'replace' ? 'replace' : 'copy'
    if (options.mode !== undefined && options.mode !== 'copy' && options.mode !== 'replace')
      throw new ProposalError(400, 'invalid', 'Choose "copy" or "replace".')
    this.store.transaction(() => {
      const row = this.row(id)
      const payload = JSON.parse(row.payload) as ProposalPayload
      const base = this.store.getProfile(row.base_layout_id)
      const problem = this.problems(row, base, payload, mode)[0]
      if (problem)
        throw new ProposalError(409, problem.code === 'stale_revision' ? 'conflict' : problem.code, problem.message)
      const raw = this.db
        .prepare('SELECT name, doc, updated_at FROM profiles WHERE id = ?')
        .get(row.base_layout_id) as { name: string; doc: string; updated_at: string }
      let appliedId: string
      let snapshot: string | null = null
      if (mode === 'copy') {
        const name =
          String(options.name ?? '')
            .trim()
            .slice(0, 80) || payload.title
        const ids = new Set(this.store.listProfiles().map((p) => p.id))
        appliedId = uniqueId(slug(name), ids, 'layout')
        this.store.saveProfile(buildLayout(base!, payload, 'copy', { id: appliedId, name }))
      } else {
        appliedId = row.base_layout_id
        snapshot = JSON.stringify(raw)
        this.store.saveProfile(buildLayout(base!, payload, 'replace', { id: appliedId, name: base!.name }))
      }
      this.db
        .prepare(
          "UPDATE assistant_proposals SET status = 'approved', decided_at = ?, mode = ?, applied_layout_id = ?, applied_revision = ?, undo_snapshot = ? WHERE id = ? AND status = 'draft'",
        )
        .run(this.now(), mode, appliedId, this.catalog.revisionOf(appliedId), snapshot, id)
    })
    this.hooks.layoutsChanged(false)
    return this.get(id)
  }

  reject(id: string): ProposalDetail {
    this.store.transaction(() => {
      const row = this.row(id)
      if (row.status !== 'draft') throw new ProposalError(409, 'already_decided', 'Only a draft can be rejected.')
      this.db
        .prepare("UPDATE assistant_proposals SET status = 'rejected', decided_at = ? WHERE id = ?")
        .run(this.now(), id)
    })
    return this.get(id)
  }

  /**
   * Puts things back as they were before the approval. A copy is deleted; a rearranged layout gets
   * its earlier content back, byte for byte. When the layout was changed after the approval, undo
   * would throw those changes away, so it is refused (a copy can still be removed with `force`).
   */
  undo(id: string, options: { force?: unknown } = {}): ProposalDetail {
    let removed = false
    this.store.transaction(() => {
      const row = this.row(id)
      if (row.status !== 'approved' || !row.applied_layout_id || !row.mode)
        throw new ProposalError(409, 'not_applied', 'Only an approved proposal can be undone.')
      const current = this.catalog.revisionOf(row.applied_layout_id)
      const untouched = current === Number(row.applied_revision)
      if (row.mode === 'copy') {
        if (current !== null) {
          if (!untouched && options.force !== true)
            throw new ProposalError(
              409,
              'changed_since',
              'The new layout was changed after it was created. Undo would delete it with those changes. Delete it anyway, or keep it.',
            )
          if (this.store.listProfiles().length <= 1)
            throw new ProposalError(409, 'last_layout', 'The last layout cannot be deleted.')
          this.store.deleteProfile(row.applied_layout_id)
          removed = true
        }
      } else {
        if (current === null)
          throw new ProposalError(409, 'layout_gone', 'The layout this proposal changed no longer exists.')
        if (!untouched)
          throw new ProposalError(
            409,
            'changed_since',
            'The layout was changed after this proposal was applied. Undo would discard those changes, so nothing was done.',
          )
        const before = JSON.parse(row.undo_snapshot ?? 'null') as {
          name: string
          doc: string
          updated_at: string
        } | null
        if (!before) throw new ProposalError(409, 'no_snapshot', 'The earlier version of the layout was not kept.')
        this.db
          .prepare('UPDATE profiles SET name = ?, doc = ?, updated_at = ? WHERE id = ?')
          .run(before.name, before.doc, before.updated_at, row.applied_layout_id)
      }
      this.db
        .prepare("UPDATE assistant_proposals SET status = 'undone', undone_at = ?, undo_snapshot = NULL WHERE id = ?")
        .run(this.now(), id)
    })
    this.hooks.layoutsChanged(removed)
    return this.get(id)
  }
}
