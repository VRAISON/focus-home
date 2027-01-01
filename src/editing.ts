// Rearranging a layout without a mouse: the same moves the drag does, as plain functions.
// Each is one named step, so it is announced, shows an Undo button and can be taken back.
import type { AppEntry, Profile } from '../shared/types.ts'
import { useStore } from './store.ts'

/** The applications of one group in the order they are shown. Hidden ones are not shown, so they do not count. */
export const shown = (p: Pick<Profile, 'apps'>, groupId: string): AppEntry[] =>
  p.apps.filter((a) => a.categoryId === groupId && !a.hidden)

/** Where an application sits, in words: "position 3 of 8 in Monitoring". */
export function placeOf(p: Pick<Profile, 'apps' | 'categories'>, appId: string): string {
  const app = p.apps.find((a) => a.id === appId)
  if (!app) return ''
  const list = shown(p, app.categoryId)
  const group = p.categories.find((c) => c.id === app.categoryId)?.name ?? 'its group'
  return `position ${list.findIndex((a) => a.id === appId) + 1} of ${list.length} in ${group}`
}

/** Whether an application can move one place up (-1) or down (1) inside its group. */
export function canMoveApp(p: Pick<Profile, 'apps'>, appId: string, by: -1 | 1): boolean {
  const app = p.apps.find((a) => a.id === appId)
  if (!app) return false
  const list = shown(p, app.categoryId)
  const i = list.findIndex((a) => a.id === appId) + by
  return i >= 0 && i < list.length
}

/** Moves an application one place up or down inside its group. */
export function moveApp(appId: string, by: -1 | 1) {
  const { profile, change } = useStore.getState()
  const app = profile?.apps.find((a) => a.id === appId)
  if (!profile || !app || !canMoveApp(profile, appId, by)) return
  const list = shown(profile, app.categoryId)
  const other = list[list.findIndex((a) => a.id === appId) + by]
  const after = structuredClone(profile)
  swap(after, appId, other.id)
  change((p) => swap(p, appId, other.id), `Moved ${app.name} to ${placeOf(after, appId)}`)
}
function swap(p: Profile, a: string, b: string) {
  const i = p.apps.findIndex((x) => x.id === a)
  const j = p.apps.findIndex((x) => x.id === b)
  if (i < 0 || j < 0) return
  ;[p.apps[i], p.apps[j]] = [p.apps[j], p.apps[i]]
}

/** Moves an application to the end of another group. */
export function moveAppToGroup(appId: string, groupId: string) {
  const { profile, change } = useStore.getState()
  const app = profile?.apps.find((a) => a.id === appId)
  const group = profile?.categories.find((c) => c.id === groupId)
  if (!profile || !app || !group || app.categoryId === groupId) return
  const apply = (p: Profile) => {
    const i = p.apps.findIndex((x) => x.id === appId)
    if (i < 0) return
    const [moved] = p.apps.splice(i, 1)
    moved.categoryId = groupId
    p.apps.push(moved)
  }
  const after = structuredClone(profile)
  apply(after)
  change(apply, `Moved ${app.name} to ${placeOf(after, appId)}`)
}

/** Moves a group one place earlier (-1) or later (1). */
export function moveGroup(groupId: string, by: -1 | 1) {
  const { profile, change } = useStore.getState()
  if (!profile) return
  const i = profile.categories.findIndex((c) => c.id === groupId)
  const j = i + by
  if (i < 0 || j < 0 || j >= profile.categories.length) return
  change(
    (p) => {
      ;[p.categories[i], p.categories[j]] = [p.categories[j], p.categories[i]]
    },
    `Moved the group ${profile.categories[i].name} to position ${j + 1} of ${profile.categories.length}`,
  )
}
