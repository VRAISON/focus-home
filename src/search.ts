// Search over the applications of one layout: reading what was typed, filtering and ranking.
// Pure, and everything happens in the browser: nothing typed here is sent anywhere.
//
// What can be typed:
//   words               matched against names first, then hosts, tags, descriptions and group names
//   group:media         only that group (also category:, in:); quote a name with spaces: group:"my projects"
//   tag:backup          only applications with that tag
//   is:down             by state: down, warning, up, stale, unmonitored; also is:favorite
import { fuzzyScore } from '../shared/fuzzy.ts'
import type { AppEntry, Category } from '../shared/types.ts'

export type HealthWord = 'up' | 'warning' | 'down' | 'stale' | 'checking' | 'unmonitored'
export type IsFilter = HealthWord | 'favorite' | 'problem'

export interface Query {
  /** The plain words, lower case. Every one of them has to match. */
  words: string[]
  groups: string[]
  tags: string[]
  is: IsFilter[]
  /** Filters that were typed but mean nothing ("is:blue"), to say so instead of silently ignoring them. */
  unknown: string[]
}

const IS_WORDS: Record<string, IsFilter> = {
  down: 'down',
  offline: 'down',
  failed: 'down',
  warning: 'warning',
  degraded: 'warning',
  slow: 'warning',
  up: 'up',
  online: 'up',
  ok: 'up',
  stale: 'stale',
  checking: 'checking',
  unmonitored: 'unmonitored',
  unchecked: 'unmonitored',
  favorite: 'favorite',
  favourite: 'favorite',
  fav: 'favorite',
  problem: 'problem',
  attention: 'problem',
}

const FILTER = /(^|\s)(group|category|in|tag|is):(?:"([^"]*)"?|(\S+))/gi

export function parseQuery(raw: string): Query {
  const q: Query = { words: [], groups: [], tags: [], is: [], unknown: [] }
  const rest = raw.replace(FILTER, (_all, lead: string, key: string, quoted?: string, bare?: string) => {
    const value = (quoted ?? bare ?? '').trim().toLowerCase()
    if (!value) return lead
    const k = key.toLowerCase()
    if (k === 'tag') q.tags.push(value)
    else if (k === 'is') {
      const known = IS_WORDS[value]
      if (known) q.is.push(known)
      else q.unknown.push(`is:${value}`)
    } else q.groups.push(value)
    return lead
  })
  q.words = rest.toLowerCase().split(/\s+/).filter(Boolean)
  return q
}

/** True when the query holds nothing to search or filter by. */
export const isEmpty = (q: Query) => !q.words.length && !q.groups.length && !q.tags.length && !q.is.length

/** Writes a filter the way `parseQuery` reads it. */
export function filterToken(key: 'group' | 'tag' | 'is', value: string): string {
  const v = value.trim().toLowerCase()
  return `${key}:${/\s/.test(v) ? `"${v}"` : v}`
}

/** Adds the filter to what is typed, or takes it out when it is already there. */
export function toggleFilter(raw: string, key: 'group' | 'tag' | 'is', value: string): string {
  const token = filterToken(key, value)
  const parts = raw.match(/(?:[a-z]+:"[^"]*"?|\S+)/gi) ?? []
  const has = parts.some((p) => p.toLowerCase() === token)
  const next = has ? parts.filter((p) => p.toLowerCase() !== token) : [...parts, token]
  return next.join(' ') + (has || !next.length ? '' : ' ')
}

/** The state of an application in one of six words. Anything else counts as not monitored. */
export function healthWord(status: { state?: string } | undefined): HealthWord {
  const state = status?.state
  return state === 'up' || state === 'warning' || state === 'down' || state === 'stale' || state === 'checking'
    ? state
    : 'unmonitored'
}

export interface Entry {
  app: AppEntry
  name: string
  nameWords: string[]
  host: string
  hostParts: string[]
  tags: string[]
  description: string
  group: string
  groupSlug: string
}

const slugOf = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')

function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, '').toLowerCase()
  } catch {
    return ''
  }
}

/** Prepared once per layout, so that each keystroke only compares strings. */
export function buildIndex(apps: AppEntry[], categories: Category[]): Entry[] {
  const names = new Map(categories.map((c) => [c.id, c.name]))
  return apps
    .filter((a) => !a.hidden)
    .map((app) => {
      const name = app.name.toLowerCase()
      const host = hostOf(app.url)
      const group = (names.get(app.categoryId) ?? '').toLowerCase()
      return {
        app,
        name,
        nameWords: name.split(/[\s\-_./:()]+/).filter(Boolean),
        host,
        hostParts: host.split(/[.:]/).filter(Boolean),
        tags: (app.tags ?? []).map((t) => t.toLowerCase()),
        description: (app.description ?? '').toLowerCase(),
        group,
        groupSlug: slugOf(group),
      }
    })
}

/** How many single-letter slips (a wrong, missing, extra or swapped letter) turn `a` into `b`, up to `max`. */
export function slips(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1
  let prev2: number[] = []
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    let best = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      let v = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1)
      row.push(v)
      if (v < best) best = v
    }
    if (best > max) return max + 1
    prev2 = prev
    prev = row
  }
  return prev[b.length]
}

/**
 * How well one typed word matches one application; 0 means not at all. The bands never overlap:
 * a name that is exactly the word, a name that starts with it, a word of the name that starts with
 * it, a name that contains it; then the host; then tags; then the description; then the group;
 * last, a near miss (letters in order, or one or two slips).
 */
export function scoreWord(w: string, e: Entry): number {
  if (e.name === w) return 10000
  if (e.name.startsWith(w)) return 9000 - Math.min(200, e.name.length - w.length)
  const wordAt = e.nameWords.findIndex((n) => n.startsWith(w))
  if (wordAt >= 0) return 8000 - Math.min(200, wordAt * 20)
  if (e.name.includes(w)) return 7000
  if (e.host) {
    if (e.host === w || e.hostParts[0] === w) return 6000
    if (e.host.startsWith(w)) return 5600
    if (e.hostParts.some((p) => p.startsWith(w))) return 5300
    if (e.host.includes(w)) return 5000
  }
  if (e.tags.includes(w)) return 4500
  if (e.tags.some((t) => t.startsWith(w))) return 4200
  if (e.tags.some((t) => t.includes(w))) return 4000
  if (e.description) {
    if (new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(e.description)) return 3000
    if (e.description.includes(w)) return 2800
  }
  if (e.group.startsWith(w)) return 2200
  if (e.group.includes(w)) return 2000
  // Near misses, names only: letters in the right order ("grfna"), or a slip or two ("jelyfin", "garfana").
  // The first letter typed has to start a word of the name, or short queries would match half the layout.
  const loose = w.length >= 3 && e.nameWords.some((n) => n[0] === w[0]) ? fuzzyScore(w, e.name) : 0
  if (loose > 0) return 1000 + Math.min(350, loose)
  const allowed = w.length >= 8 ? 2 : w.length >= 4 ? 1 : 0
  if (allowed) {
    // Fewer slips come first; among equals the whole name, then a word of the name, then a tag.
    let best = 0
    const near = (n: string, lift: number) => {
      const d = slips(w, n.length > w.length + allowed ? n.slice(0, w.length) : n, allowed)
      if (d <= allowed) best = Math.max(best, 900 - d * 200 + lift)
    }
    near(e.name, 60)
    e.nameWords.forEach((n, i) => {
      near(n, Math.max(10, 40 - i * 10))
    })
    for (const t of e.tags) near(t, 0)
    if (best) return best
  }
  return 0
}

export interface Usage {
  /** Times opened on this device. */
  n: number
  /** When it was last opened, in milliseconds. */
  at: number
}

export interface Ranked {
  app: AppEntry
  score: number
}

const DAY = 86_400_000

/**
 * The applications that match, best first. A favourite and one opened lately or often get a small
 * lift that reorders neighbours but never lifts a weaker kind of match over a stronger one.
 */
export function rank(
  q: Query,
  index: Entry[],
  opts: { usage?: Record<string, Usage>; health?: (app: AppEntry) => HealthWord; now?: number; limit?: number } = {},
): Ranked[] {
  const now = opts.now ?? Date.now()
  const out: Ranked[] = []
  for (const e of index) {
    if (q.groups.length && !q.groups.every((g) => e.group.includes(g) || e.groupSlug.startsWith(slugOf(g)))) continue
    if (q.tags.length && !q.tags.every((t) => e.tags.some((x) => x === t || x.startsWith(t)))) continue
    if (q.is.length) {
      const h = opts.health?.(e.app) ?? 'unmonitored'
      const ok = q.is.every((f) =>
        f === 'favorite'
          ? !!e.app.favorite
          : f === 'problem'
            ? h === 'down' || h === 'warning' || h === 'stale'
            : h === f,
      )
      if (!ok) continue
    }
    let score = 0
    let matched = true
    for (const w of q.words) {
      const s = scoreWord(w, e)
      if (s <= 0) {
        matched = false
        break
      }
      score += s
    }
    if (!matched) continue
    if (q.words.length) {
      score /= q.words.length
      const used = opts.usage?.[e.app.id]
      const recent = used ? Math.max(0, 1 - (now - used.at) / (14 * DAY)) * 110 : 0
      const often = used ? Math.min(60, used.n * 6) : 0
      score += Math.min(250, (e.app.favorite ? 80 : 0) + recent + often)
    }
    out.push({ app: e.app, score })
  }
  // With words, best match first and names as the tie-break; with filters alone, the order of the layout.
  if (q.words.length) out.sort((a, b) => b.score - a.score || a.app.name.localeCompare(b.app.name))
  return opts.limit ? out.slice(0, opts.limit) : out
}
