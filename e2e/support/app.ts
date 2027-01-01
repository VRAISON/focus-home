// THE ADAPTER: everything the browser tests know about FOCUS Home itself lives in this one file.
//
// How the server is started, how ownership is claimed, how someone signs in, how a layout is seeded,
// which words and selectors the interface uses. Tests, fixtures and capture scripts only call what is
// exported here. When the server or the interface changes, this is the only file to edit.
//
// Written against the release candidate: an owner-only server that is claimed with a one-time setup
// code, signs people in with a session cookie, and shows setup or sign-in screens before the dashboard.
// (The v0.1.0 tag needs the adapter from that time: `git show 344b49b:e2e/support/app.ts`.)
//
// What test authors should know about access:
//   - The server runs with FOCUS_INSECURE_LOCAL=1, because the tests use plain http on 127.0.0.1.
//   - `claimOwner` reads the setup code from `<data>/setup-token`, the way an operator would.
//   - `signIn(context, owner)` gives a browser context an owner session. It signs in once per worker
//     and copies that cookie into later contexts, because the server allows only a limited number of
//     sign-ins per minute. A test that ends the session (sign out, sign out everywhere) is fine: the
//     next test notices and signs in again. A test must NOT change the shared owner's password; start
//     a server of its own for that (`startFreshServer` in tests/access-support.ts).
//   - Seeding calls made with `ownerApi` sign in again by themselves if their session was ended.
//   - Every changing request carries `x-focus: 1`; sign-in and setup also send the page's Origin.
import fs from 'node:fs'
import path from 'node:path'
import type { APIRequestContext, BrowserContext, Locator, Page, Route } from '@playwright/test'
import type { FixtureLayout, FixtureOptions } from '../fixtures/layouts.ts'

// ------------------------------------------------------------------------------------------------
// Server
// ------------------------------------------------------------------------------------------------

/** One running server under test. Created by `e2e/support/server.ts`. */
export interface ServerHandle {
  /** The checkout the server was started from (must already be built). */
  root: string
  /** Its private, disposable data directory. */
  dataDir: string
  port: number
  /** `http://127.0.0.1:<port>` */
  baseURL: string
}

/** How to start the server. `env` is the complete environment: nothing is inherited except PATH and HOME. */
export interface LaunchSpec {
  command: string
  args: string[]
  env: Record<string, string>
  cwd: string
  /** A path that answers 200 once the server is ready. */
  readyPath: string
}

/** Whatever is needed to sign in as the owner. Tests treat it as opaque. */
export interface OwnerCredentials {
  password: string
  /** The address of the server these credentials belong to, sent as Origin when signing in. */
  origin: string
}

/** The header every changing request must carry. */
const CHANGE_HEADERS = { 'x-focus': '1' }
/** What a page on the server itself would send with a changing request. */
const pageHeaders = (origin: string) => ({ ...CHANGE_HEADERS, origin })

/** The name of the file, inside the data directory, that holds the one-time setup code until the claim. */
export const SETUP_CODE_FILE = 'setup-token'
/** The name of the marker file that keeps first-time setup closed once an installation has an owner. */
export const CLAIMED_FILE = 'claimed'

/** Throws a plain explanation when the checkout has not been built. */
export function assertBuilt(root: string): void {
  for (const file of ['dist/server/main.js', 'dist/web/index.html']) {
    if (!fs.existsSync(path.join(root, file))) {
      throw new Error(`${path.join(root, file)} is missing. Build the checkout first: (cd ${root} && npm run build).`)
    }
  }
}

/** Seeds the data directory before the first start. With no layouts the server creates its own first-run content. */
export function prepareDataDir(server: ServerHandle, layouts: FixtureLayout[] = []): void {
  if (!layouts.length) return
  fs.writeFileSync(path.join(server.dataDir, 'focus.yaml'), layoutDocument(layouts), { mode: 0o600 })
}

export function launchSpec(server: ServerHandle): LaunchSpec {
  return {
    command: process.execPath,
    args: [path.join(server.root, 'dist/server/main.js')],
    // The working directory is the disposable data directory, so even a relative default path cannot
    // land in the repository's own data folder.
    cwd: server.dataDir,
    env: {
      PORT: String(server.port),
      HOST: '127.0.0.1',
      FOCUS_DATA_DIR: server.dataDir,
      FOCUS_CONFIG_FILE: path.join(server.dataDir, 'focus.yaml'),
      FOCUS_WEB_DIR: path.join(server.root, 'dist/web'),
      // The server may only ever check or fetch from this machine (where the fixture services listen).
      FOCUS_ALLOWED_HOSTS: '127.0.0.1',
      // The tests talk plain http to 127.0.0.1; without this the server refuses every sign-in.
      FOCUS_INSECURE_LOCAL: '1',
      NODE_ENV: 'production',
    },
    readyPath: '/api/session',
  }
}

// ------------------------------------------------------------------------------------------------
// Ownership and sign-in
// ------------------------------------------------------------------------------------------------

/** Reads the one-time setup code the way an operator would: from the protected file in the data directory. */
export function readSetupCode(server: ServerHandle): string {
  const file = path.join(server.dataDir, SETUP_CODE_FILE)
  try {
    return fs.readFileSync(file, 'utf8').trim()
  } catch {
    throw new Error(`There is no setup code in ${server.dataDir}. The server already has an owner, or did not start.`)
  }
}

/** A throwaway password: it protects nothing and never leaves this machine. */
export const throwawayPassword = (): string => `e2e-${crypto.randomUUID()}`

/** The newest owner credentials per server, so seeding can sign in again after a test ended every session. */
const owners = new Map<string, OwnerCredentials>()
/** One owner session cookie per server, copied into browser contexts instead of signing in for every test. */
const sharedSessions = new Map<string, { name: string; value: string }>()

/** Claims a fresh server for its owner. Runs once per server, before any test. */
export async function claimOwner(api: APIRequestContext, server: ServerHandle): Promise<OwnerCredentials> {
  const owner: OwnerCredentials = { password: throwawayPassword(), origin: server.baseURL }
  const res = await api.post('/api/setup', {
    headers: pageHeaders(owner.origin),
    data: { code: readSetupCode(server), password: owner.password },
  })
  if (!res.ok()) throw new Error(`Could not claim the test server: ${res.status()} ${await res.text()}`)
  // The claim itself signs this request context in; nothing else is kept from it.
  await api.post('/api/logout', { headers: CHANGE_HEADERS, data: {} })
  owners.set(owner.origin, owner)
  return owner
}

/** Signs a request context in as the owner. */
export async function signInApi(api: APIRequestContext, owner: OwnerCredentials): Promise<void> {
  const res = await api.post('/api/login', { headers: pageHeaders(owner.origin), data: { password: owner.password } })
  if (!res.ok()) throw new Error(`Could not sign in to the test server: ${res.status()} ${await res.text()}`)
  owners.set(owner.origin, owner)
}

async function roleOf(api: APIRequestContext, origin: string): Promise<string | null> {
  const res = await api.get(`${origin}/api/session`)
  return res.ok() ? ((await res.json()) as { role: string | null }).role : null
}

/**
 * Gives a browser context an owner session. One sign-in per worker is shared: its cookie is copied
 * into the context and checked; only if an earlier test ended that session is a new sign-in made.
 */
export async function signIn(context: BrowserContext, owner: OwnerCredentials): Promise<void> {
  const shared = sharedSessions.get(owner.origin)
  if (shared) {
    await context.addCookies([{ ...shared, url: owner.origin, httpOnly: true, sameSite: 'Strict' }])
    if ((await roleOf(context.request, owner.origin)) === 'owner') return
    await context.clearCookies()
  }
  await signInApi(context.request, owner)
  const cookie = (await context.cookies(owner.origin)).find((c) => c.name.endsWith('focus_session'))
  if (cookie) sharedSessions.set(owner.origin, { name: cookie.name, value: cookie.value })
}

/** Ends the context's session on the server and forgets its cookie. */
export async function signOut(context: BrowserContext): Promise<void> {
  await context.request.post('/api/logout', { headers: CHANGE_HEADERS, data: {} })
  await context.clearCookies()
}

/** A changing request as the owner. If the owner's session was ended by an earlier test, signs in again and retries once. */
async function asOwner(
  ownerApi: APIRequestContext,
  send: () => Promise<Awaited<ReturnType<APIRequestContext['get']>>>,
): Promise<Awaited<ReturnType<APIRequestContext['get']>>> {
  const res = await send()
  if (res.status() !== 401) return res
  const origin = new URL(res.url()).origin
  const owner = owners.get(origin)
  if (!owner) return res
  await signInApi(ownerApi, owner)
  return send()
}

// ------------------------------------------------------------------------------------------------
// Household members                                       (called `viewer` inside the product)
// ------------------------------------------------------------------------------------------------

export interface HouseholdMember {
  id: string
  name: string
  /** The one-time sign-in code, when no temporary password was given. */
  code?: string
  /** The temporary password, when one was given. */
  password?: string
  origin: string
}

/** Creates a household member who may see the given layouts. Without `password` the server makes a one-time code. */
export async function addHouseholdMember(
  ownerApi: APIRequestContext,
  member: { name: string; layouts: string[]; showMetrics?: boolean; password?: string },
): Promise<HouseholdMember> {
  const res = await asOwner(ownerApi, () => ownerApi.post('/api/viewers', { headers: CHANGE_HEADERS, data: member }))
  if (!res.ok()) throw new Error(`Could not add ${member.name}: ${res.status()} ${await res.text()}`)
  const made = (await res.json()) as { viewer: { id: string; name: string }; code?: string }
  return {
    id: made.viewer.id,
    name: made.viewer.name,
    code: made.code,
    password: member.password,
    origin: new URL(res.url()).origin,
  }
}

/** Removes every household member, so one test's people never show up in the next. */
export async function removeHouseholdMembers(ownerApi: APIRequestContext): Promise<void> {
  const res = await asOwner(ownerApi, () => ownerApi.get('/api/viewers'))
  if (!res.ok()) throw new Error(`Could not list household members: ${res.status()}`)
  for (const v of ((await res.json()) as { viewers: { id: string }[] }).viewers)
    await ownerApi.delete(`/api/viewers/${encodeURIComponent(v.id)}`, { headers: CHANGE_HEADERS, data: {} })
}

/**
 * Signs a browser context in as a household member and, when the server demands it (first sign-in),
 * chooses a password of their own. Returns the password that works from now on.
 */
export async function signInMember(context: BrowserContext, member: HouseholdMember): Promise<string> {
  const headers = pageHeaders(member.origin)
  const first = await context.request.post('/api/login', {
    headers,
    data: member.password ? { name: member.name, password: member.password } : { name: member.name, code: member.code },
  })
  if (!first.ok()) throw new Error(`Could not sign ${member.name} in: ${first.status()} ${await first.text()}`)
  if (!((await first.json()) as { mustChangePassword?: boolean }).mustChangePassword) return member.password ?? ''
  const own = throwawayPassword()
  const changed = await context.request.post('/api/password', {
    headers,
    data: { currentPassword: '', newPassword: own },
  })
  if (!changed.ok())
    throw new Error(`Could not set ${member.name}'s password: ${changed.status()} ${await changed.text()}`)
  return own
}

// ------------------------------------------------------------------------------------------------
// Layouts                                                      (called `profile` inside the product)
// ------------------------------------------------------------------------------------------------

function settingsFrom(o: FixtureOptions = {}): Record<string, unknown> {
  const s: Record<string, unknown> = {}
  if (o.ownerName !== undefined) s.ownerName = o.ownerName
  if (o.exampleData !== undefined) s.demo = o.exampleData
  if (o.theme !== undefined) s.theme = o.theme
  if (o.mode !== undefined) s.mode = o.mode
  if (o.cards !== undefined) s.displayMode = o.cards
  if (o.openIn !== undefined) s.launch = o.openIn
  // A web search is offered only when the owner switched it on (`optedIn`); `web` alone was the old default.
  if (o.webSearch !== undefined) s.search = { web: o.webSearch, optedIn: o.webSearch }
  return s
}

function toProfile(l: FixtureLayout) {
  return {
    id: l.id,
    name: l.name,
    settings: settingsFrom(l.options),
    categories: l.groups.map((g) => ({ id: g.id, name: g.name, icon: g.icon ? `lucide:${g.icon}` : undefined })),
    apps: l.apps.map((a) => ({
      id: a.id,
      name: a.name,
      url: a.url,
      categoryId: a.group,
      description: a.description,
      tags: a.tags,
      icon: a.icon ? `lucide:${a.icon}` : undefined,
      favorite: a.favourite,
      hidden: a.hidden,
      // Example statuses are only drawn for entries marked as examples.
      demo: l.options?.exampleData || undefined,
    })),
    widgets: [],
  }
}

/** The file format the server reads (JSON is valid YAML). The first layout becomes the default. */
function layoutDocument(layouts: FixtureLayout[]): string {
  return JSON.stringify({ version: 1, default: layouts[0]?.id, profiles: layouts.map(toProfile) }, null, 2)
}

/** Replaces every layout on the server with the given ones. The first becomes the one visitors see. */
export async function replaceLayouts(ownerApi: APIRequestContext, layouts: FixtureLayout[]): Promise<void> {
  const res = await asOwner(ownerApi, () =>
    ownerApi.post('/api/import/config', {
      headers: CHANGE_HEADERS,
      data: { content: layoutDocument(layouts), replace: true },
    }),
  )
  if (!res.ok()) throw new Error(`Could not seed layouts: ${res.status()} ${await res.text()}`)
  const made = await ownerApi.post(`/api/profiles/${encodeURIComponent(layouts[0].id)}/default`, {
    headers: CHANGE_HEADERS,
    data: {},
  })
  if (!made.ok()) throw new Error(`Could not choose the default layout: ${made.status()} ${await made.text()}`)
}

/** Ids of the layouts the server creates by itself on a fresh data directory. */
export const BUILT_IN = { example: 'demo', empty: 'home' } as const

async function layoutIds(ownerApi: APIRequestContext): Promise<string[]> {
  const res = await asOwner(ownerApi, () => ownerApi.get('/api/state'))
  if (!res.ok()) throw new Error(`Could not list layouts: ${res.status()}`)
  return ((await res.json()) as { profiles: { id: string }[] }).profiles.map((p) => p.id)
}

/** Makes an existing layout the one visitors see. */
export async function showLayout(ownerApi: APIRequestContext, layoutId: string): Promise<void> {
  const res = await asOwner(ownerApi, () =>
    ownerApi.post(`/api/profiles/${encodeURIComponent(layoutId)}/default`, { headers: CHANGE_HEADERS, data: {} }),
  )
  if (!res.ok()) throw new Error(`Could not show layout "${layoutId}": ${res.status()} ${await res.text()}`)
}

/**
 * Puts the server back to what a fresh installation shows: the product's own example layout (shown)
 * and its empty "Home" layout, and nothing else. Both are recreated from the product's own templates,
 * so changes an earlier test made to them are gone.
 */
export async function showBuiltInExample(ownerApi: APIRequestContext): Promise<void> {
  // Makes sure the owner session is alive before the run of changes below.
  await layoutIds(ownerApi)
  const create = async (name: string, from?: string): Promise<string> => {
    const res = await ownerApi.post('/api/profiles', { headers: CHANGE_HEADERS, data: { name, from } })
    if (!res.ok()) throw new Error(`Could not create the "${name}" layout: ${res.status()} ${await res.text()}`)
    return ((await res.json()) as { profile: { id: string } }).profile.id
  }
  const remove = async (id: string) => {
    const res = await ownerApi.delete(`/api/profiles/${encodeURIComponent(id)}`, { headers: CHANGE_HEADERS, data: {} })
    if (!res.ok()) throw new Error(`Could not delete the "${id}" layout: ${res.status()} ${await res.text()}`)
  }
  // Park on a temporary layout so the two built-in ones can be dropped and made again.
  const parking = await create(`Parking ${crypto.randomUUID().slice(0, 8)}`)
  await showLayout(ownerApi, parking)
  for (const id of await layoutIds(ownerApi)) if (id !== parking) await remove(id)
  // The layout's id is made from the name it is created with; a fresh installation calls the layout
  // with this id "Example", so it is renamed to match once it exists.
  const example = await create('Demo', 'demo')
  const empty = await create('Home')
  if (example !== BUILT_IN.example || empty !== BUILT_IN.empty)
    throw new Error(`The built-in layouts came back as "${example}" and "${empty}".`)
  const state = await ownerApi.get(`/api/state?profile=${BUILT_IN.example}`)
  const { profile, revision } = (await state.json()) as { profile: Record<string, unknown>; revision?: string }
  const renamed = await ownerApi.put(`/api/profiles/${BUILT_IN.example}`, {
    headers: CHANGE_HEADERS,
    data: { ...profile, name: 'Example', baseRevision: revision },
  })
  if (!renamed.ok()) throw new Error(`Could not name the example layout: ${renamed.status()} ${await renamed.text()}`)
  await showLayout(ownerApi, BUILT_IN.example)
  await remove(parking)
}

/** Changes display options of one layout, leaving its applications alone. */
export async function setLayoutOptions(
  ownerApi: APIRequestContext,
  layoutId: string,
  options: FixtureOptions,
): Promise<void> {
  const state = await asOwner(ownerApi, () => ownerApi.get(`/api/state?profile=${encodeURIComponent(layoutId)}`))
  if (!state.ok()) throw new Error(`Could not read layout "${layoutId}": ${state.status()}`)
  const { profile } = (await state.json()) as { profile: { id: string; settings: Record<string, unknown> } }
  if (profile.id !== layoutId) throw new Error(`There is no layout called "${layoutId}" on the test server.`)
  const patch = settingsFrom(options)
  const search = { ...(profile.settings.search as object), ...((patch.search as object) ?? {}) }
  const res = await ownerApi.put(`/api/profiles/${encodeURIComponent(layoutId)}`, {
    headers: CHANGE_HEADERS,
    data: { ...profile, settings: { ...profile.settings, ...patch, search } },
  })
  if (!res.ok()) throw new Error(`Could not change layout "${layoutId}": ${res.status()} ${await res.text()}`)
}

// ------------------------------------------------------------------------------------------------
// Pages
// ------------------------------------------------------------------------------------------------

/** Browser storage keys the interface uses. Cleared between captures so one screen cannot colour the next. */
const STORAGE_KEYS = ['focus.profile', 'focus.launches', 'focus.collapsed', 'focus.state', 'focus.person']

/** Opens the dashboard and waits until launchers can be used. */
export async function openDashboard(page: Page, opts: { waitForApps?: boolean } = {}): Promise<void> {
  await page.goto('/')
  await ui.searchInput(page).waitFor({ state: 'visible' })
  if (opts.waitForApps !== false) await ui.launchers(page).first().waitFor({ state: 'visible' })
}

/** Forgets what this browser remembers about the dashboard (chosen layout, launch history, collapsed groups). */
export async function forgetDevice(page: Page): Promise<void> {
  await page.evaluate((keys) => {
    for (const k of keys) localStorage.removeItem(k)
    for (const k of Object.keys(localStorage)) if (k.startsWith('focus')) localStorage.removeItem(k)
  }, STORAGE_KEYS)
}

/**
 * Replaces the numbers that come from the machine running the tests (processor load, uptime) with fixed
 * ones, so screenshots are repeatable and show nothing about this machine. Status checks answer "nothing checked".
 */
export async function freezeLiveData(context: BrowserContext): Promise<void> {
  const at = '2027-01-15T09:41:00.000Z'
  await context.route('**/api/metrics', (route: Route) =>
    route.fulfill({
      json: {
        at,
        integrations: [
          {
            id: 'host',
            type: 'host',
            name: 'This server',
            state: 'live',
            at,
            metrics: [
              { key: 'cpu', label: 'CPU', value: 12.5, unit: '%', max: 100 },
              { key: 'memory', label: 'Memory', value: 48.2, unit: '%', max: 100 },
              { key: 'uptime', label: 'Uptime', value: 1_036_800, unit: 's' },
              { key: 'load', label: 'Load (1 min)', value: 0.42 },
            ],
          },
        ],
      },
    }),
  )
}

/** Plain CSS for the few places that run inside the page (the performance probe), where locators are not available. */
export const CSS = {
  /** A link that launches an application from a group. */
  launcher: '.groups .card > a[href]',
} as const

/** Where the built interface lives inside a checkout, for measuring its size on disk. */
export const WEB_DIR = 'dist/web'

/** Locators. Prefer roles and names a person would recognise; fall back to attributes only where none exist. */
export const ui = {
  /** The greeting at the top ("Good morning, Robin"). */
  greeting: (page: Page): Locator => page.locator('header h1'),
  clock: (page: Page): Locator => page.locator('header .clock'),
  /** Every link that launches an application from a group (favourite tiles are separate). */
  launchers: (page: Page): Locator => page.locator(CSS.launcher),
  launcher: (page: Page, name: string): Locator =>
    page.locator('.groups').getByRole('link', { name: `Open ${name}`, exact: true }),
  /** The card around a launcher: the thing a person right-clicks. */
  card: (page: Page, name: string): Locator =>
    page.locator('.groups .card', { has: page.getByRole('link', { name: `Open ${name}`, exact: true }) }),
  favourites: (page: Page): Locator => page.getByRole('region', { name: 'Favorites' }),
  favouriteTiles: (page: Page): Locator => page.locator('section[aria-label="Favorites"] a'),
  infrastructure: (page: Page): Locator => page.locator('#infrastructure'),
  infrastructureTiles: (page: Page): Locator => page.locator('#infrastructure .rounded-\\[12px\\]'),
  /** All group sections on the dashboard. */
  groups: (page: Page): Locator => page.locator('.groups > section'),
  group: (page: Page, name: string): Locator => page.locator(`.groups > section[aria-label=${JSON.stringify(name)}]`),
  statusPill: (page: Page): Locator => page.locator('header button:has(.dot.pulse), header button:has(.text-bad)'),

  searchInput: (page: Page): Locator => page.getByRole('combobox', { name: 'Search' }),
  searchResults: (page: Page): Locator => page.locator('#search-results'),
  searchOptions: (page: Page): Locator => page.locator('#search-results [role="option"]'),
  searchActiveOption: (page: Page): Locator => page.locator('#search-results [role="option"][aria-selected="true"]'),

  /** A form field inside a dialog, found by the short label printed above it. */
  field: (dialog: Locator, label: string): Locator =>
    dialog
      .locator('label', { has: dialog.page().locator('.label', { hasText: new RegExp(`^${label}$`) }) })
      .locator('input, textarea, select')
      .first(),
  dialog: (page: Page, name?: string | RegExp): Locator =>
    name ? page.getByRole('dialog', { name }) : page.getByRole('dialog'),
  contextMenu: (page: Page): Locator => page.getByRole('menu'),
  toast: (page: Page): Locator => page.locator('[data-layer-allow][aria-live="polite"]'),

  /**
   * One of the screens shown in place of the dashboard: 'setup', 'sign-in', 'change-password',
   * 'recovery', 'unreachable', 'no-layout' or 'welcome' (the choices after setup).
   */
  screen: (page: Page, name: AccessScreen): Locator => page.locator(`main[data-screen="${name}"]`),
  /** The button that sends the sign-in form. */
  signInButton: (page: Page): Locator =>
    page.locator('main[data-screen="sign-in"]').getByRole('button', { name: 'Sign in', exact: true }),
  /** A message that something went wrong on an access screen or in a settings form. */
  problem: (scope: Page | Locator): Locator => scope.getByRole('alert'),
  editButton: (page: Page): Locator => page.locator('header button[title="Edit layout (E)"]'),
  settingsButton: (page: Page): Locator => page.getByRole('button', { name: 'Settings', exact: true }),
  focusModeButton: (page: Page): Locator => page.locator('header button[title^="Focus mode"]'),
  focusModeScreen: (page: Page): Locator => page.getByRole('button', { name: 'Leave focus mode' }),
  emptyLayoutNotice: (page: Page): Locator => page.getByRole('heading', { name: 'This layout is empty' }),
  settingsPanel: (page: Page): Locator => page.getByRole('dialog', { name: 'Settings', exact: true }),
  settingsTab: (page: Page, label: string): Locator =>
    page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: label, exact: true }),
}

/** Small or secondary text whose contrast is worth measuring, each with the ratio WCAG AA asks of it. */
export const CONTRAST_SAMPLES: { name: string; needs: number; find: (page: Page) => Locator }[] = [
  {
    name: 'address under an application name',
    needs: 4.5,
    find: (page) => page.locator('.groups .card .text-mute').first(),
  },
  {
    name: 'response time under a favourite',
    needs: 4.5,
    find: (page) => page.locator('section[aria-label="Favorites"] .text-faint').first(),
  },
  {
    name: 'count beside a group name',
    needs: 4.5,
    find: (page) => page.locator('.groups section .text-faint').first(),
  },
  {
    name: 'label of an infrastructure tile',
    needs: 4.5,
    find: (page) => page.locator('#infrastructure .text-mute.uppercase').first(),
  },
  { name: 'date under the greeting', needs: 4.5, find: (page) => page.locator('header p.text-mute').first() },
  { name: 'search placeholder', needs: 4.5, find: (page) => page.getByRole('combobox', { name: 'Search' }) },
  { name: 'footer', needs: 4.5, find: (page) => page.locator('footer span').first() },
]

/** The sections of Settings the owner sees, in the order they are shown. */
export const SETTINGS_TABS = [
  { id: 'appearance', label: 'Appearance' },
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'apps', label: 'Applications' },
  { id: 'monitoring', label: 'Monitoring' },
  { id: 'layouts', label: 'Layouts' },
  { id: 'household', label: 'Household access' },
  { id: 'assistant', label: 'Assistant access' },
  { id: 'diagnostics', label: 'Diagnostics' },
  { id: 'security', label: 'Security' },
] as const

/** The sections of Settings a household member sees: their own look on this device, and their own sign-in. */
export const MEMBER_SETTINGS_TABS = [
  { id: 'device', label: 'Appearance' },
  { id: 'security', label: 'Security' },
] as const

export type AccessScreen =
  'setup' | 'sign-in' | 'change-password' | 'recovery' | 'unreachable' | 'no-layout' | 'welcome'

export const THEMES = ['graphite', 'midnight', 'obsidian', 'arctic', 'forest'] as const
export const CARD_STYLES = ['compact', 'standard', 'detailed'] as const

/** What the interface calls things, where a test needs the words. */
export const TEXT = {
  addApplicationDialog: 'Add application',
  importDialog: 'Import services',
  /** The heading of the sign-in screen (it is a screen of its own now, not a dialog). */
  signInDialog: 'Sign in',
  setupCodeField: 'Setup code',
  newPasswordField: 'New password',
  repeatPasswordField: 'Repeat the password',
  passwordField: 'Password',
  memberNameField: 'Your name',
  oneTimeCodeField: 'One-time code',
  finishSetupButton: 'Finish setup',
  ownerChoice: 'Owner',
  memberChoice: 'Household member',
  useCodeInstead: 'I have a one-time code instead',
  startEmpty: 'Start empty',
  exploreExample: 'Explore the example',
  importChoice: 'Import',
  nameField: 'Name',
  addressField: 'Address',
  descriptionField: 'Description',
  tagsField: 'Tags',
  importContentField: 'Content to import',
} as const

/** Things a person does. Each waits until the result is on screen. */
export const actions = {
  /** Opens search with the keyboard shortcut (Cmd+K on macOS, Ctrl+K elsewhere). */
  async openSearch(page: Page): Promise<void> {
    await page.keyboard.press('ControlOrMeta+k')
    await ui.searchInput(page).and(page.locator(':focus')).waitFor()
  },

  async search(page: Page, text: string): Promise<void> {
    await actions.openSearch(page)
    await page.keyboard.type(text)
    await ui.searchOptions(page).first().waitFor({ state: 'visible' })
  },

  /** Opens the page as someone who is not signed in and returns the sign-in screen. */
  async openSignIn(page: Page): Promise<Locator> {
    await page.goto('/')
    const screen = ui.screen(page, 'sign-in')
    await screen.waitFor({ state: 'visible' })
    return screen
  },

  /** Fills in first-run setup the way a person does and waits for the choices that follow. */
  async completeSetup(page: Page, code: string, password: string): Promise<Locator> {
    const setup = ui.screen(page, 'setup')
    await setup.getByLabel(TEXT.setupCodeField, { exact: true }).fill(code)
    await setup.getByLabel(TEXT.newPasswordField, { exact: true }).fill(password)
    await setup.getByLabel(TEXT.repeatPasswordField, { exact: true }).fill(password)
    await setup.getByRole('button', { name: TEXT.finishSetupButton }).click()
    const welcome = ui.screen(page, 'welcome')
    await welcome.waitFor({ state: 'visible' })
    return welcome
  },

  /** Signs in as the owner through the sign-in screen, which must be showing. */
  async signInAsOwner(page: Page, password: string): Promise<void> {
    const screen = ui.screen(page, 'sign-in')
    await screen.getByRole('button', { name: TEXT.ownerChoice, exact: true }).click()
    await screen.getByLabel(TEXT.passwordField, { exact: true }).fill(password)
    await ui.signInButton(page).click()
  },

  /** Signs in as a household member through the sign-in screen, with a password or a one-time code. */
  async signInAsMember(page: Page, name: string, secret: { password: string } | { code: string }): Promise<void> {
    const screen = ui.screen(page, 'sign-in')
    await screen.getByRole('button', { name: TEXT.memberChoice, exact: true }).click()
    await screen.getByLabel(TEXT.memberNameField, { exact: true }).fill(name)
    if ('code' in secret) {
      await screen.getByRole('button', { name: TEXT.useCodeInstead }).click()
      await screen.getByLabel(TEXT.oneTimeCodeField, { exact: true }).fill(secret.code)
    } else await screen.getByLabel(TEXT.passwordField, { exact: true }).fill(secret.password)
    await ui.signInButton(page).click()
  },

  /** Chooses a new password on the screen that demands one after a first sign-in. */
  async chooseOwnPassword(page: Page, password: string): Promise<void> {
    const screen = ui.screen(page, 'change-password')
    await screen.getByLabel(TEXT.newPasswordField, { exact: true }).fill(password)
    await screen.getByLabel(TEXT.repeatPasswordField, { exact: true }).fill(password)
    await screen.getByRole('button', { name: 'Save and continue' }).click()
  },

  /** Signs out from Settings, Security and waits for the sign-in screen. */
  async signOutFromSettings(page: Page): Promise<void> {
    const panel = await actions.openSettings(page, 'Security')
    await panel.getByRole('button', { name: 'Sign out', exact: true }).click()
    await ui.screen(page, 'sign-in').waitFor({ state: 'visible' })
  },

  async openSettings(page: Page, tabLabel = 'Appearance'): Promise<Locator> {
    if (!(await ui.settingsPanel(page).isVisible())) await ui.settingsButton(page).click()
    const panel = ui.settingsPanel(page)
    await panel.waitFor({ state: 'visible' })
    await ui.settingsTab(page, tabLabel).click()
    await panel.locator('nav button[aria-current="page"]', { hasText: tabLabel }).waitFor()
    return panel
  },

  async closeSettings(page: Page): Promise<void> {
    await page.keyboard.press('Escape')
    await ui.settingsPanel(page).waitFor({ state: 'hidden' })
  },

  async enterEditMode(page: Page): Promise<void> {
    await ui.editButton(page).click()
    await page.getByRole('button', { name: 'Add group' }).waitFor({ state: 'visible' })
  },

  async leaveEditMode(page: Page): Promise<void> {
    await ui.editButton(page).click()
    await page.getByRole('button', { name: 'Add group' }).waitFor({ state: 'hidden' })
  },

  /** Opens the add-application dialog from the first group. Enters edit mode if needed. */
  async openAddApplication(page: Page): Promise<Locator> {
    if (!(await page.getByRole('button', { name: 'Add group' }).isVisible())) await actions.enterEditMode(page)
    await page
      .locator('.groups')
      .getByRole('button', { name: /^Add( an application to .+)?$/ })
      .first()
      .click()
    const dialog = ui.dialog(page, TEXT.addApplicationDialog)
    await dialog.waitFor({ state: 'visible' })
    return dialog
  },

  /** Opens the menu of actions for one application, the way a mouse user does. */
  async openContextMenu(page: Page, name: string): Promise<Locator> {
    // The menu closes itself on any scroll, so bring the card into view and let scrolling finish first.
    const card = ui.card(page, name).first()
    await card.scrollIntoViewIfNeeded()
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
    await page.waitForTimeout(150)
    await card.click({ button: 'right' })
    const menu = ui.contextMenu(page)
    await menu.waitFor({ state: 'visible' })
    return menu
  },

  /** Opens the import wizard (Settings, Applications, Import). */
  async openImport(page: Page): Promise<Locator> {
    const panel = await actions.openSettings(page, 'Applications')
    await panel.getByRole('button', { name: 'Import', exact: true }).click()
    const dialog = ui.dialog(page, TEXT.importDialog)
    await dialog.waitFor({ state: 'visible' })
    return dialog
  },

  /** Pastes text into the import wizard and moves to the review step. */
  async reviewImport(page: Page, content: string): Promise<Locator> {
    const dialog = ui.dialog(page, TEXT.importDialog)
    await dialog.getByLabel(TEXT.importContentField).fill(content)
    await dialog
      .getByRole('button', { name: /^(Find|Read|Review|Continue|Next)/ })
      .first()
      .click()
    await dialog.getByRole('button', { name: 'Back' }).waitFor({ state: 'visible' })
    return dialog
  },

  async enterFocusMode(page: Page): Promise<void> {
    await ui.focusModeButton(page).click()
    await ui.focusModeScreen(page).waitFor({ state: 'visible' })
  },
}

/** Sample text for the import wizard: a plain list of addresses, all fictional. */
export const IMPORT_SAMPLE = [
  'Film Library, https://films.home.example',
  'Garden Log | https://garden.home.example',
  'Seed Catalogue, https://seeds.home.example',
  'https://newsletter.home.example/archive',
  'Tool Shed Inventory, https://tools.home.example:8443',
].join('\n')
