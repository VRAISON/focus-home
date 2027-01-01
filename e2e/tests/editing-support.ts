// Shared by the editing, search and import tests. Not a test file.
//
// Run with this area's ports: FOCUS_E2E_PORT_FIRST=18460 (servers 18460-18467, services 18468-18475).
import type { APIRequestContext, Locator, Page } from '@playwright/test'
import * as app from '../support/app.ts'
import { expect } from '../support/fixtures.ts'

export { fitsWidth, seriousFindings, smallTargets } from './access-support.ts'

export interface StoredApp {
  id: string
  name: string
  url: string
  categoryId: string
  favorite?: boolean
  hidden?: boolean
  tags?: string[]
  health?: { enabled: boolean; url?: string }
}
export interface StoredLayout {
  id: string
  name: string
  apps: StoredApp[]
  categories: { id: string; name: string; collapsed?: boolean }[]
  settings: { search: { web: boolean; engine: string; optedIn?: boolean } } & Record<string, unknown>
}

/** The layout as the server holds it now. */
export async function stored(api: APIRequestContext, layoutId: string): Promise<StoredLayout> {
  const res = await api.get(`/api/state?profile=${encodeURIComponent(layoutId)}`)
  if (!res.ok()) throw new Error(`Could not read layout "${layoutId}": ${res.status()}`)
  return ((await res.json()) as { profile: StoredLayout }).profile
}

/** Every layout the server holds: id, name and how many applications. */
export async function storedLayouts(api: APIRequestContext): Promise<{ id: string; name: string; apps: number }[]> {
  const res = await api.get('/api/state')
  return ((await res.json()) as { profiles: { id: string; name: string; apps: number }[] }).profiles
}

/** What editing rearranges, in a form two moments can be compared by: groups in order, applications in order. */
export function shapeOf(l: StoredLayout): string[] {
  return [
    ...l.categories.map((c) => `group ${c.id} "${c.name}"`),
    ...l.apps.map((a) => `${a.categoryId} / ${a.name}${a.favorite ? ' *' : ''}${a.hidden ? ' (hidden)' : ''}`),
  ]
}

/** The names of the applications in one group, in stored order. */
export function namesIn(l: StoredLayout, groupName: string): string[] {
  const g = l.categories.find((c) => c.name === groupName)
  return g ? l.apps.filter((a) => a.categoryId === g.id && !a.hidden).map((a) => a.name) : []
}

/** Saves a layout straight to the server, as another window or device would. */
export async function saveElsewhere(api: APIRequestContext, layout: StoredLayout): Promise<void> {
  const res = await api.put(`/api/profiles/${encodeURIComponent(layout.id)}`, {
    headers: { 'x-focus': '1' },
    data: layout,
  })
  if (!res.ok()) throw new Error(`Could not save layout "${layout.id}": ${res.status()} ${await res.text()}`)
}

export const edit = {
  bar: (page: Page): Locator => page.getByRole('group', { name: 'Editing tools' }),
  saveState: (page: Page): Locator => page.locator('[data-save-state]'),
  handle: (page: Page, name: string): Locator => page.getByRole('button', { name: `Move ${name}`, exact: true }),
  more: (page: Page, name: string): Locator =>
    page.locator('.groups').getByRole('button', { name: `More actions for ${name}`, exact: true }),
  card: (page: Page, name: string): Locator => page.getByRole('button', { name: `Edit ${name}`, exact: true }),
  groupName: (page: Page, name: string): Locator => page.getByRole('textbox', { name: `Name of the group ${name}` }),
  conflict: (page: Page): Locator => page.getByRole('alertdialog', { name: 'This layout was changed somewhere else' }),

  /** Waits until the strip says the last change is stored. */
  async saved(page: Page): Promise<void> {
    await expect(edit.saveState(page)).toHaveAttribute('data-save-state', /^(saved|idle)$/)
  },

  /** Chooses one action from a card's menu in edit mode. */
  async choose(page: Page, name: string, ...items: string[]): Promise<void> {
    await edit.more(page, name).click()
    const menu = app.ui.contextMenu(page)
    for (const item of items) await menu.getByRole('menuitem', { name: item, exact: true }).click()
    await expect(menu).toBeHidden()
  },
}

/** Presses Tab until the focused element has this accessible name (or text). Fails after `limit` presses. */
export async function tabTo(page: Page, name: string | RegExp, limit = 80): Promise<void> {
  const matches = async () =>
    page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null
      return el ? (el.getAttribute('aria-label') ?? el.textContent ?? '').trim() : ''
    })
  // Safari stops Tab only on fields unless the person chose "Tab moves to every control"; Option with
  // Tab always visits buttons and links too, so that is what the WebKit run presses.
  const key = page.context().browser()?.browserType().name() === 'webkit' ? 'Alt+Tab' : 'Tab'
  for (let i = 0; i < limit; i++) {
    const now = await matches()
    if (typeof name === 'string' ? now === name : name.test(now)) return
    await page.keyboard.press(key)
  }
  throw new Error(`Tab never reached "${name}" in ${limit} presses; it stopped on "${await matches()}".`)
}

/** Controls inside `scope` that stick out of the window to the left or right. */
export async function outsideWindow(scope: Locator): Promise<string[]> {
  return scope.evaluate((root) => {
    const out: string[] = []
    const all = root.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [role="switch"]')
    for (const el of all) {
      if (el.getClientRects().length === 0 || el.closest('.sr-only')) continue
      const style = getComputedStyle(el)
      if (style.visibility === 'hidden' || style.opacity === '0' || el.hidden) continue
      const r = el.getBoundingClientRect()
      if (r.width === 0 || r.height === 0) continue
      if (r.left < -1 || r.right > window.innerWidth + 1)
        out.push(
          `${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 40)}" ${Math.round(r.left)}..${Math.round(r.right)}`,
        )
    }
    return out
  })
}

/** Elements inside `scope` whose content is wider than the box they scroll in (a sideways scrollbar). */
export async function sidewaysScroll(scope: Locator): Promise<string[]> {
  return scope.evaluate((root) => {
    const out: string[] = []
    for (const el of [root as HTMLElement, ...root.querySelectorAll<HTMLElement>('*')]) {
      if (el.getClientRects().length === 0) continue
      const o = getComputedStyle(el).overflowX
      if ((o === 'auto' || o === 'scroll') && el.scrollWidth > el.clientWidth + 1)
        out.push(`${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)} ${el.scrollWidth}/${el.clientWidth}`)
    }
    return out
  })
}
