// Small fuzzy matcher for the launcher: fast, no dependencies, and tuned so that
// prefixes and word starts beat scattered letters.

export interface Scored<T> {
  item: T
  score: number
}

/** Scores `text` against `query`; 0 means no match. Higher is better. */
export function fuzzyScore(query: string, text: string): number {
  const q = query.trim().toLowerCase(),
    t = text.toLowerCase()
  if (!q || !t) return 0
  if (t === q) return 1000
  if (t.startsWith(q)) return 800 - Math.min(100, t.length - q.length)
  const at = t.indexOf(q)
  if (at >= 0) return (isBoundary(t, at) ? 600 : 400) - Math.min(100, at)
  // Letters in order, with a bonus for word starts and runs.
  let score = 0,
    ti = 0,
    run = 0
  for (const ch of q) {
    if (ch === ' ') continue
    const found = t.indexOf(ch, ti)
    if (found < 0) return 0
    run = found === ti ? run + 1 : 0
    score += 10 + run * 6 + (isBoundary(t, found) ? 14 : 0) - Math.min(8, found - ti)
    ti = found + 1
  }
  return Math.max(1, Math.min(350, score))
}

function isBoundary(t: string, i: number) {
  return i === 0 || /[\s\-_.:/]/.test(t[i - 1])
}

export interface Searchable {
  name: string
  description?: string
  host?: string
  category?: string
  tags?: string[]
}

/** Best score across an entry's fields, weighted: name first, then tags and host, then the rest. */
export function scoreEntry(query: string, e: Searchable): number {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return 0
  let total = 0
  for (const w of words) {
    const best = Math.max(
      fuzzyScore(w, e.name) * 1.0,
      ...(e.tags ?? []).map((t) => fuzzyScore(w, t) * 0.8),
      fuzzyScore(w, e.host ?? '') * 0.7,
      fuzzyScore(w, e.category ?? '') * 0.5,
      substring(w, e.description ?? '') * 0.45,
    )
    if (best <= 0) return 0 // every word must match something
    total += best
  }
  return total / words.length
}

// Descriptions only match on real substrings, so long text does not match everything.
function substring(q: string, t: string) {
  const s = fuzzyScore(q, t)
  return s >= 400 ? s : 0
}

export function search<T>(query: string, items: T[], view: (item: T) => Searchable, limit = 12): Scored<T>[] {
  const out: Scored<T>[] = []
  for (const item of items) {
    const score = scoreEntry(query, view(item))
    if (score > 0) out.push({ item, score })
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit)
}
