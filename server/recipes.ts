// The shareable file: a layout someone can hand to a stranger.
//
// It is NOT a backup. A private backup (`focus-admin backup`) holds everything, including check
// destinations and encrypted secrets, and is for the owner alone. A share file holds only what is
// safe to publish, and is built by copying named fields out of a layout, never by removing
// fields from one, so a new private field cannot slip into it by accident.
//
//   kind "layout"   groups, their order, the look, and for each app its name, bundled icon, tags
//                   and description. A launch link only when the owner asks for addresses, and then
//                   without sign-in details, query or fragment.
//   kind "recipe"   the same arrangement with named slots ("Media server") in place of apps. The
//                   person who receives it maps each slot to one of their own apps.
//
// Never in the file: check destinations and settings, certificate pins, metrics and integration
// settings, uploaded images, the wallpaper, the location used for weather, internal ids, hidden
// apps, household accounts, assistant credentials, or anything about who made it.
//
// Importing never overwrites: it shows what would be created, then creates a NEW layout. Imported
// apps have checks off, and nothing is contacted.
import * as z from 'zod'
import { DEFAULT_SETTINGS, slug } from '../shared/defaults.ts'
import type { AppEntry, Category, Profile, Settings } from '../shared/types.ts'
import { safeLink } from './assistant/catalog.ts'

export const SHARE_FORMAT = 'focus-home-share'
/** The major version. A file with another major version is refused, not guessed at. */
export const SHARE_VERSION = 1
export const SHARE_MAX_BYTES = 512 * 1024
export const SHARE_MAX_APPS = 500
export const SHARE_MAX_GROUPS = 60

const Key = z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/, 'not a valid key')
/** Only icons that ship with FOCUS Home. An uploaded image is never named in a share file. */
const Icon = z.string().regex(/^(di|si|lucide):[a-z0-9][a-z0-9-]{0,63}$/, 'not a bundled icon')
const Text = (max: number) =>
  z
    .string()
    .max(max)
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is removed
    .transform((s) => s.replace(/[\u0000-\u001f\u007f]/g, ' ').trim())

const Style = z
  .object({
    theme: z.enum(['graphite', 'midnight', 'obsidian', 'arctic', 'forest']),
    mode: z.enum(['dark', 'light', 'auto']),
    accent: z.string().regex(/^(#[0-9a-fA-F]{3,8})?$/),
    displayMode: z.enum(['compact', 'standard', 'detailed']),
    cardSize: z.enum(['small', 'medium', 'large']),
    density: z.enum(['cozy', 'comfortable', 'spacious']),
    showFavorites: z.boolean(),
    showInfrastructure: z.boolean(),
  })
  .partial()

const Group = z.object({ key: Key, name: Text(60).pipe(z.string().min(1)), icon: Icon.optional() })

const SharedApp = z.object({
  name: Text(120).pipe(z.string().min(1)),
  group: Key,
  icon: Icon.optional(),
  tags: z
    .array(Text(40).pipe(z.string().min(1)))
    .max(20)
    .optional(),
  description: Text(300).optional(),
  favorite: z.boolean().optional(),
  /** Only present when the person who exported chose to include addresses. */
  link: z.string().max(2048).optional(),
})

const Slot = z.object({
  key: Key,
  /** What belongs here, in general words: "Media server", not the name of someone's machine. */
  label: Text(60).pipe(z.string().min(1)),
  group: Key,
  icon: Icon.optional(),
  favorite: z.boolean().optional(),
  hint: Text(160).optional(),
})

export const ShareDocumentSchema = z
  .object({
    format: z.literal(SHARE_FORMAT),
    version: z.literal(SHARE_VERSION),
    kind: z.enum(['layout', 'recipe']),
    name: Text(80).pipe(z.string().min(1)),
    description: Text(300).optional(),
    style: Style.optional(),
    groups: z.array(Group).min(1).max(SHARE_MAX_GROUPS),
    apps: z.array(SharedApp).max(SHARE_MAX_APPS).optional(),
    slots: z.array(Slot).max(SHARE_MAX_APPS).optional(),
  })
  .superRefine((doc, ctx) => {
    const keys = new Set<string>()
    for (const g of doc.groups) {
      if (keys.has(g.key)) ctx.addIssue({ code: 'custom', message: 'two groups share a key', path: ['groups'] })
      keys.add(g.key)
    }
    const items = doc.kind === 'layout' ? (doc.apps ?? []) : (doc.slots ?? [])
    if (items.some((item) => !keys.has(item.group)))
      ctx.addIssue({ code: 'custom', message: 'an entry names a group that is not in the file', path: [doc.kind] })
    if (doc.kind === 'recipe') {
      const slots = new Set((doc.slots ?? []).map((s) => s.key))
      if (slots.size !== (doc.slots ?? []).length)
        ctx.addIssue({ code: 'custom', message: 'two slots share a key', path: ['slots'] })
      if (slots.size === 0)
        ctx.addIssue({ code: 'custom', message: 'a recipe needs at least one slot', path: ['slots'] })
    }
  })
export type ShareDocument = z.output<typeof ShareDocumentSchema>

/** A refusal with a plain message and a stable code. */
export class ShareError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 400,
  ) {
    super(message)
  }
}

// ---------------------------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------------------------

export interface ExportOptions {
  kind?: 'layout' | 'recipe'
  /** Put launch links in the file (layout only). Off unless the owner ticks it. */
  includeAddresses?: boolean
  name?: string
  description?: string
  /** Recipe: a label for a slot, by app id. Slots without one get a general label ("Media 1"). */
  slotLabels?: Record<string, string>
  /** Recipe: use the app names as slot labels. Off by default, because a name can be private. */
  useAppNames?: boolean
}

export interface ExportResult {
  document: ShareDocument
  /** The exact text of the file. What is previewed is what is downloaded. */
  text: string
  filename: string
  /** What the layout has that the file does not, in numbers, so the owner can see it was left out. */
  leftOut: {
    addresses: number
    uploadedIcons: number
    hiddenApps: number
    checks: number
    metrics: number
    widgets: number
    wallpaper: boolean
    weatherLocation: boolean
  }
}

const bundled = (icon: string | undefined) => (icon && Icon.safeParse(icon).success ? icon : undefined)

function styleOf(s: Settings): ShareDocument['style'] {
  return {
    theme: s.theme,
    mode: s.mode,
    ...(Style.shape.accent.safeParse(s.accent).success && s.accent ? { accent: s.accent } : {}),
    displayMode: s.displayMode,
    cardSize: s.cardSize,
    density: s.density,
    showFavorites: s.showFavorites,
    showInfrastructure: s.showInfrastructure,
  }
}

function uniqueKey(wanted: string, taken: Set<string>, fallback: string): string {
  const base = (wanted || fallback).replace(/^-+/, '').slice(0, 40) || fallback
  let key = base
  for (let n = 2; taken.has(key); n++) key = `${base}-${n}`
  taken.add(key)
  return key
}

export function exportLayout(profile: Profile, options: ExportOptions = {}): ExportResult {
  const kind = options.kind === 'recipe' ? 'recipe' : 'layout'
  const shown = profile.apps.filter((a) => !a.hidden)
  const groupKeys = new Map<string, string>()
  const taken = new Set<string>()
  const groups: ShareDocument['groups'] = []
  for (const c of profile.categories) {
    if (!shown.some((a) => a.categoryId === c.id)) continue
    const key = uniqueKey(slug(c.name), taken, 'group')
    groupKeys.set(c.id, key)
    groups.push({ key, name: c.name.slice(0, 60), ...(bundled(c.icon) ? { icon: bundled(c.icon) } : {}) })
  }
  if (groups.length === 0) throw new ShareError('nothing_to_share', 'This layout has no apps to share.')
  const ordered = profile.categories.flatMap((c) => shown.filter((a) => a.categoryId === c.id && groupKeys.has(c.id)))
  const includeAddresses = kind === 'layout' && options.includeAddresses === true

  const base = {
    format: SHARE_FORMAT,
    version: SHARE_VERSION,
    kind,
    name: (options.name ?? profile.name).trim().slice(0, 80) || 'Layout',
    ...(options.description?.trim() ? { description: options.description.trim().slice(0, 300) } : {}),
    style: styleOf(profile.settings),
    groups,
  }
  let raw: unknown
  if (kind === 'layout') {
    raw = {
      ...base,
      apps: ordered.map((a) => {
        const link = includeAddresses ? safeLink(a.url) : null
        return {
          name: a.name.slice(0, 120),
          group: groupKeys.get(a.categoryId),
          ...(bundled(a.icon) ? { icon: bundled(a.icon) } : {}),
          ...(a.tags?.length ? { tags: a.tags.slice(0, 20).map((t) => t.slice(0, 40)) } : {}),
          ...(a.description ? { description: a.description.slice(0, 300) } : {}),
          ...(a.favorite ? { favorite: true } : {}),
          ...(link ? { link } : {}),
        }
      }),
    }
  } else {
    const slotKeys = new Set<string>()
    const perGroup = new Map<string, number>()
    raw = {
      ...base,
      slots: ordered.map((a) => {
        const groupKey = groupKeys.get(a.categoryId) as string
        const n = (perGroup.get(groupKey) ?? 0) + 1
        perGroup.set(groupKey, n)
        const groupName = groups.find((g) => g.key === groupKey)?.name ?? 'App'
        const label = (options.slotLabels?.[a.id] ?? (options.useAppNames ? a.name : `${groupName} ${n}`)).slice(0, 60)
        return {
          key: uniqueKey(slug(label), slotKeys, 'slot'),
          label,
          group: groupKey,
          ...(bundled(a.icon) ? { icon: bundled(a.icon) } : {}),
          ...(a.favorite ? { favorite: true } : {}),
        }
      }),
    }
  }
  // The file is checked against its own format before it leaves, like anything that is imported.
  const document = ShareDocumentSchema.parse(raw)
  const text = `${JSON.stringify(document, null, 2)}\n`
  return {
    document,
    text,
    filename: `${slug(document.name) || 'layout'}.focus-${kind}.json`,
    leftOut: {
      addresses: includeAddresses ? shown.filter((a) => !safeLink(a.url)).length : shown.length,
      uploadedIcons:
        shown.filter((a) => a.icon?.startsWith('file:')).length +
        profile.categories.filter((c) => c.icon?.startsWith('file:')).length,
      hiddenApps: profile.apps.length - shown.length,
      checks: shown.filter((a) => a.health).length,
      metrics: shown.filter((a) => a.metric).length,
      widgets: profile.widgets.length,
      wallpaper: !!profile.settings.background.image,
      weatherLocation: profile.settings.weather.latitude !== null || !!profile.settings.weather.label,
    },
  }
}

// ---------------------------------------------------------------------------------------------
// Import: read, preview, apply
// ---------------------------------------------------------------------------------------------

/** Reads a share file. Throws ShareError with a message a person can act on. */
export function readShareFile(content: unknown): ShareDocument {
  let value: unknown = content
  if (typeof content === 'string') {
    if (Buffer.byteLength(content, 'utf8') > SHARE_MAX_BYTES)
      throw new ShareError('too_large', 'This file is too large to be a FOCUS Home share file.', 413)
    try {
      // JSON only: no tags, no includes, no variables to resolve.
      value = JSON.parse(content)
    } catch {
      throw new ShareError('not_json', 'This is not a FOCUS Home share file (it is not JSON).')
    }
  } else if (JSON.stringify(content ?? null).length > SHARE_MAX_BYTES) {
    throw new ShareError('too_large', 'This file is too large to be a FOCUS Home share file.', 413)
  }
  if (!value || typeof value !== 'object' || (value as { format?: unknown }).format !== SHARE_FORMAT)
    throw new ShareError('wrong_format', 'This is not a FOCUS Home share file.')
  const version = (value as { version?: unknown }).version
  if (version !== SHARE_VERSION)
    throw new ShareError(
      'unsupported_version',
      typeof version === 'number' && version > SHARE_VERSION
        ? 'This file was made by a newer FOCUS Home. Update this installation to import it.'
        : 'This file has a version this FOCUS Home does not read.',
    )
  const parsed = ShareDocumentSchema.safeParse(value)
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    const where = first?.path.filter((p) => typeof p === 'string').join('.') || 'the file'
    throw new ShareError(
      'invalid',
      `This share file is not valid (${where}: ${first?.message ?? 'unexpected content'}).`,
    )
  }
  return parsed.data
}

export interface ImportPreview {
  kind: 'layout' | 'recipe'
  name: string
  description: string
  /** What applying would create. Nothing existing is changed. */
  willCreate: {
    layoutName: string
    groups: { name: string; apps: number }[]
    apps: number
    withAddress: number
    withoutAddress: number
  }
  /** Things the owner should know before applying. None of them overwrites anything. */
  conflicts: { type: 'layout_name_taken' | 'duplicate_app' | 'address_changed'; message: string }[]
  /** Recipe only: each slot, with an app of the chosen layout that looks like a match. */
  slots: { key: string; label: string; group: string; icon: string; hint: string; suggestedAppId: string | null }[]
  notes: string[]
}

function freeName(wanted: string, existing: { name: string }[]): string {
  const taken = new Set(existing.map((p) => p.name.trim().toLowerCase()))
  if (!taken.has(wanted.trim().toLowerCase())) return wanted
  for (let n = 2; ; n++) {
    const next = `${wanted.slice(0, 74)} (${n})`
    if (!taken.has(next.toLowerCase())) return next
  }
}

function suggest(slot: { label: string; icon?: string }, apps: AppEntry[], used: Set<string>): string | null {
  const label = slot.label.toLowerCase()
  const free = apps.filter((a) => !a.hidden && !used.has(a.id))
  const hit =
    (slot.icon ? free.find((a) => a.icon === slot.icon) : undefined) ??
    free.find((a) => a.name.toLowerCase() === label) ??
    free.find((a) => a.name.toLowerCase().includes(label) || label.includes(a.name.toLowerCase()))
  if (!hit) return null
  used.add(hit.id)
  return hit.id
}

export function previewImport(
  doc: ShareDocument,
  existing: { id: string; name: string }[],
  source?: Profile,
  wantedName?: string,
): ImportPreview {
  const wanted = (wantedName ?? '').trim().slice(0, 80) || doc.name
  const layoutName = freeName(wanted, existing)
  const conflicts: ImportPreview['conflicts'] = []
  if (layoutName !== wanted)
    conflicts.push({
      type: 'layout_name_taken',
      message: `A layout called "${wanted}" already exists. The new one will be called "${layoutName}". Nothing is overwritten.`,
    })
  const notes: string[] = []
  const count = (groupKey: string, items: { group: string }[]) => items.filter((i) => i.group === groupKey).length
  if (doc.kind === 'layout') {
    const apps = doc.apps ?? []
    const seen = new Set<string>()
    for (const a of apps) {
      const key = a.name.toLowerCase()
      if (seen.has(key))
        conflicts.push({ type: 'duplicate_app', message: `"${a.name}" is in the file more than once. Both are kept.` })
      seen.add(key)
    }
    const links = apps.map((a) => (a.link ? safeLink(a.link) : null))
    const changed = apps.filter((a, i) => a.link && links[i] !== a.link).length
    if (changed)
      conflicts.push({
        type: 'address_changed',
        message: `${changed} ${changed === 1 ? 'address is' : 'addresses are'} not a plain web link and will be shortened or left out: sign-in details, queries and fragments are never imported.`,
      })
    const withAddress = links.filter(Boolean).length
    if (withAddress < apps.length)
      notes.push(
        `${apps.length - withAddress} ${apps.length - withAddress === 1 ? 'app has' : 'apps have'} no address. Add ${apps.length - withAddress === 1 ? 'it' : 'them'} after importing.`,
      )
    notes.push('Checks are off for every imported app. Nothing is contacted by importing.')
    return {
      kind: 'layout',
      name: doc.name,
      description: doc.description ?? '',
      willCreate: {
        layoutName,
        groups: doc.groups.map((g) => ({ name: g.name, apps: count(g.key, apps) })),
        apps: apps.length,
        withAddress,
        withoutAddress: apps.length - withAddress,
      },
      conflicts,
      slots: [],
      notes,
    }
  }
  const slots = doc.slots ?? []
  const used = new Set<string>()
  notes.push('Choose one of your own apps for each slot. A slot you leave empty is skipped.')
  return {
    kind: 'recipe',
    name: doc.name,
    description: doc.description ?? '',
    willCreate: {
      layoutName,
      groups: doc.groups.map((g) => ({ name: g.name, apps: count(g.key, slots) })),
      apps: slots.length,
      withAddress: 0,
      withoutAddress: 0,
    },
    conflicts,
    slots: slots.map((s) => ({
      key: s.key,
      label: s.label,
      group: doc.groups.find((g) => g.key === s.group)?.name ?? '',
      icon: s.icon ?? '',
      hint: s.hint ?? '',
      suggestedAppId: source ? suggest(s, source.apps, used) : null,
    })),
    notes,
  }
}

export interface ApplyOptions {
  name?: string
  /** Recipe: the layout whose apps fill the slots. */
  source?: Profile
  /** Recipe: slot key to the id of an app in `source`. */
  slots?: Record<string, string | null | undefined>
  /** Recipe: make an empty entry, named after the slot, for each slot left unmapped. */
  placeholders?: boolean
}

/** Builds the NEW layout a share file turns into. The caller saves it; nothing else is touched. */
export function buildImportedLayout(
  doc: ShareDocument,
  existing: { id: string; name: string }[],
  options: ApplyOptions = {},
): Profile {
  const name = freeName((options.name ?? '').trim().slice(0, 80) || doc.name, existing)
  const ids = new Set(existing.map((p) => p.id))
  const id = uniqueKey(slug(name), ids, 'layout')
  const categories: Category[] = doc.groups.map((g) => ({ id: g.key, name: g.name, icon: g.icon, collapsed: false }))
  const appIds = new Set<string>()
  const apps: AppEntry[] = []
  if (doc.kind === 'layout') {
    for (const a of doc.apps ?? [])
      apps.push({
        id: uniqueKey(slug(a.name), appIds, 'app'),
        name: a.name,
        // Checked again on the way in: a file from a stranger is not trusted to be clean.
        url: (a.link ? safeLink(a.link) : null) ?? '',
        categoryId: a.group,
        icon: a.icon,
        tags: a.tags?.length ? a.tags : undefined,
        description: a.description || undefined,
        favorite: a.favorite || undefined,
      })
  } else {
    const own = new Map((options.source?.apps ?? []).filter((a) => !a.hidden).map((a) => [a.id, a]))
    const usedApps = new Set<string>()
    for (const s of doc.slots ?? []) {
      const chosen = options.slots?.[s.key]
      const app = chosen ? own.get(chosen) : undefined
      if (chosen && !app) throw new ShareError('no_such_app', `The app chosen for "${s.label}" is not in that layout.`)
      if (app) {
        if (usedApps.has(app.id))
          throw new ShareError('app_used_twice', `"${app.name}" is chosen for more than one slot.`)
        usedApps.add(app.id)
        appIds.add(app.id)
        apps.push({ ...structuredClone(app), categoryId: s.group, favorite: s.favorite || app.favorite || undefined })
      } else if (options.placeholders) {
        apps.push({
          id: uniqueKey(slug(s.label), appIds, 'app'),
          name: s.label,
          url: '',
          categoryId: s.group,
          icon: s.icon,
          favorite: s.favorite || undefined,
        })
      }
    }
    if (apps.length === 0)
      throw new ShareError('nothing_to_create', 'Choose an app for at least one slot, or there is nothing to create.')
  }
  const settings: Settings = {
    ...structuredClone(options.source?.settings ?? DEFAULT_SETTINGS),
    ...(doc.style ?? {}),
  }
  if (!options.source) settings.demo = false
  return {
    id,
    name,
    settings,
    // Groups that ended up empty are left out, so the new layout shows no empty headings.
    categories: categories.filter((c) => apps.some((a) => a.categoryId === c.id)),
    apps,
    widgets: [],
  }
}
