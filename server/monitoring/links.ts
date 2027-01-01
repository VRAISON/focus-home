// Launch links: what a browser opens when someone clicks a tile. The server never contacts one.
// The only question here is whether a link is safe to put in a page (see server/outbound/launch.ts).
import type { AppEntry, Profile } from '../../shared/types.ts'
import { validateLaunchLink } from '../outbound/index.ts'

export interface LinkProblem {
  appId: string
  name: string
  code: string
  reason: string
}

/** Applications whose launch link would not be safe to show. An empty link is allowed: the tile
 *  then simply opens nothing. */
export function linkProblems(apps: readonly AppEntry[], extraSchemes: string[] = []): LinkProblem[] {
  const out: LinkProblem[] = []
  for (const a of apps) {
    if (!a.url) continue
    const r = validateLaunchLink(a.url, { extraSchemes })
    if (!r.ok) out.push({ appId: a.id, name: a.name, code: r.code, reason: r.reason })
  }
  return out
}

/** The layout as it may be sent to a browser: a link that is not safe is withheld (never repaired)
 *  and the entry says why, so the owner can correct it. This happens only for layouts stored by an
 *  older version or loaded from the layout file, which were saved before links were checked.
 *  The owner also gets the stored text (`withheldLink`) to read and correct; it is text, never
 *  something to open. */
export function withSafeLinks(profile: Profile, extraSchemes: string[] = [], owner = false): Profile {
  const problems = new Map(linkProblems(profile.apps, extraSchemes).map((p) => [p.appId, p]))
  if (problems.size === 0) return profile
  return {
    ...profile,
    apps: profile.apps.map((a) =>
      problems.has(a.id)
        ? { ...a, url: '', linkProblem: problems.get(a.id)!.reason, ...(owner ? { withheldLink: a.url } : {}) }
        : a,
    ),
  }
}

/**
 * A layout as the interface sent it back, made ready to store. The two fields the server adds
 * are dropped. A link that was withheld and comes back untouched keeps its stored text, so saving
 * an unrelated change never loses it. Every other link must be safe: `problems` lists those that
 * are not, and the layout must then not be saved.
 */
export function incomingLinks(
  incoming: Profile,
  stored: Profile | undefined,
  extraSchemes: string[] = [],
): { profile: Profile; problems: LinkProblem[] } {
  const before = new Map((stored?.apps ?? []).map((a) => [a.id, a.url]))
  const apps = (Array.isArray(incoming.apps) ? incoming.apps : []).map((raw) => {
    const { linkProblem, withheldLink: _withheld, ...a } = raw as AppEntry & { withheldLink?: string }
    const kept = before.get(a.id)
    return linkProblem && !a.url && kept ? { ...a, url: kept } : a
  })
  const changed = apps.filter((a) => a && typeof a.url === 'string' && a.url !== before.get(a.id))
  return { profile: { ...incoming, apps }, problems: linkProblems(changed, extraSchemes) }
}
