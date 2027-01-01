// Shared by the assistant and share tests. Not a test file.
//
// Each test gets a FOCUS Home server of its own (`home`), on the ports set aside for it (`RANGES.assistantFresh`: 18420 to 18435 unless FOCUS_E2E_PORT_FIRST moves them), with
// an owner already signed in to the browser. Connections and drafts made by one test therefore never
// show up in another. The assistant's side is played by plain `fetch` calls from the test to the
// real `/api/assistant/v1`, with a credential made the way an owner makes one.
//
// What this cannot do over HTTP alone: record health history (that needs the server's own clock and
// probe, see tests/assistant-helpers.ts) or make a draft expire (drafts last 7 days and there is no
// setting for it). The tests that need those say so.
import type { APIRequestContext, BrowserContext, Page } from '@playwright/test'
import { type FixtureLayout, layouts } from '../fixtures/layouts.ts'
import * as app from '../support/app.ts'
import { test as base, expect } from '../support/fixtures.ts'
import { isFree, RANGES } from '../support/ports.ts'
import { type RunningServer, startServer } from '../support/server.ts'
import { settle } from '../support/shots.ts'
import { fitsWidth, lowContrast, seriousFindings } from './access-support.ts'

const FIRST_PORT = RANGES.assistantFresh.first
const PORTS_PER_WORKER = 2
const CHANGE = { 'x-focus': '1' }

export interface MadeConnection {
  id: string
  name: string
  /** The credential, as shown once. */
  secret: string
}

export interface Draft {
  id: string
  reviewPath: string
}

export interface Home {
  server: RunningServer
  /** `http://127.0.0.1:<port>` */
  url: string
  /** A request context signed in as the owner of this server. */
  api: APIRequestContext
  owner: app.OwnerCredentials
  /** Opens the dashboard of this server in the test's page. */
  open(page: Page): Promise<void>
  /** Opens Settings on the given tab. */
  settings(page: Page, tab: string): Promise<import('@playwright/test').Locator>
  /** Switches assistant access on, as the owner. */
  enable(): Promise<void>
  /** Makes a connection the way the owner does, over the owner API. */
  connect(name: string, scopes: string[], layoutIds?: string[]): Promise<MadeConnection>
  /** A request as the assistant: a credential in the Authorization header and nothing else. */
  assistant(secret: string, path: string, body?: unknown): Promise<{ status: number; json: any }>
  /** Has the assistant draft a layout from apps named here. Needs "catalog" and "propose". */
  propose(
    connection: MadeConnection,
    draft: {
      layout: string
      title: string
      note?: string
      groups: { title: string; apps: string[] }[]
      favorites?: string[]
    },
  ): Promise<Draft>
  /** An owner request that must succeed. */
  must(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, data?: unknown): Promise<any>
}

interface Fixtures {
  /** The layouts the server starts with. The first is the one shown. */
  homeLayouts: FixtureLayout[]
  home: Home
}

/**
 * A new default for an option the shared harness already defines. Playwright wants the `option` flag
 * repeated; its types only allow that flag where an option is first declared, hence the cast.
 */
const optionDefault = <T>(value: T): T => [value, { option: true }] as unknown as T

export const test = base.extend<Fixtures>({
  homeLayouts: [[layouts.small()], { option: true }],
  // The shared worker server is not used here: nobody is signed in to it, and the clock is the real one,
  // because the pages compare times with ones the server recorded.
  role: optionDefault<'owner' | 'visitor'>('visitor'),
  clockMode: optionDefault<'fixed' | 'controlled' | 'real'>('real'),

  home: async ({ playwright, network, context, homeLayouts }, use, testInfo) => {
    const from = FIRST_PORT + (testInfo.parallelIndex % 8) * PORTS_PER_WORKER
    let port = 0
    for (let p = from; p < from + PORTS_PER_WORKER; p++)
      if (await isFree(p)) {
        port = p
        break
      }
    if (!port) throw new Error(`No free port for this test's server (${from} to ${from + PORTS_PER_WORKER - 1}).`)
    const server = await startServer({ port, layouts: homeLayouts })
    network.allowOrigin(server.baseURL)
    const api = await playwright.request.newContext({ baseURL: server.baseURL })
    const owner = await app.claimOwner(api, server)
    await app.signInApi(api, owner)
    await signInBrowser(context, api)

    const must: Home['must'] = async (method, path, data) => {
      const res = await api.fetch(path, { method, headers: method === 'GET' ? {} : CHANGE, data: data ?? {} })
      if (!res.ok()) throw new Error(`${method} ${path} answered ${res.status()}: ${await res.text()}`)
      return res.json()
    }
    const assistant: Home['assistant'] = async (secret, path, body) => {
      const res = await fetch(`${server.baseURL}/api/assistant/v1${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          authorization: `Bearer ${secret}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      return { status: res.status, json: await res.json().catch(() => null) }
    }

    const home: Home = {
      server,
      url: server.baseURL,
      api,
      owner,
      must,
      assistant,
      async open(page) {
        await page.goto(server.baseURL)
        await app.ui.searchInput(page).waitFor({ state: 'visible' })
      },
      async settings(page, tab) {
        return app.actions.openSettings(page, tab)
      },
      async enable() {
        await must('PUT', '/api/assistant', { enabled: true })
      },
      async connect(name, scopes, layoutIds = [homeLayouts[0].id]) {
        const made = await must('POST', '/api/assistant/credentials', { name, scopes, layouts: layoutIds })
        return { id: made.credential.id, name, secret: made.secret }
      },
      async propose(connection, draft) {
        const found = await assistant(connection.secret, '/layouts')
        const layout = found.json.items.find((l: { name?: string }) => l.name === draft.layout)
        if (!layout) throw new Error(`The connection cannot see a layout called "${draft.layout}".`)
        const listed = await assistant(connection.secret, `/apps?layout=${layout.id}&limit=100`)
        const idOf = (name: string): string => {
          const hit = listed.json.items.find((a: { name?: string }) => a.name === name)
          if (!hit) throw new Error(`The connection cannot see an app called "${name}".`)
          return hit.id
        }
        const res = await assistant(connection.secret, '/proposals', {
          requestId: `e2e-${crypto.randomUUID()}`,
          baseLayoutId: layout.id,
          baseRevision: layout.revision,
          title: draft.title,
          note: draft.note,
          groups: draft.groups.map((g) => ({ title: g.title, appIds: g.apps.map(idOf) })),
          favorites: (draft.favorites ?? []).map(idOf),
        })
        if (res.status !== 201) throw new Error(`The draft was refused: ${res.status} ${JSON.stringify(res.json)}`)
        return { id: res.json.proposal.id, reviewPath: res.json.proposal.reviewPath }
      },
    }
    await use(home)
    await api.dispose()
    await server.stop()
  },
})

/** Copies the owner's session from a request context into the browser. */
export async function signInBrowser(context: BrowserContext, api: APIRequestContext): Promise<void> {
  await context.addCookies((await api.storageState()).cookies)
}

/** The draft most tests review: two apps move into a new group, the rest of Network stays together. */
export const TROUBLESHOOTING = {
  layout: 'Small',
  title: 'Troubleshooting',
  note: 'Services that were still down this morning, with the router beside them.',
  groups: [
    { title: 'Still down', apps: ['Film Library', 'Storage Box'] },
    { title: 'Network', apps: ['Router', 'Name Server'] },
  ],
  favorites: ['Film Library'],
}

/**
 * Buttons, links and fields inside `scope` whose target is smaller than `min` pixels either way.
 * A tick box or a radio button counts with the whole row it sits in (the row is what is pressed), and
 * a switch counts with the invisible area around it that the stylesheet adds on touch screens.
 */
export async function smallTargets(scope: import('@playwright/test').Locator, min: number): Promise<string[]> {
  return scope.evaluate((root, least) => {
    const out: string[] = []
    const all = root.querySelectorAll<HTMLElement>('button, a[href], input:not(.sr-only), select, textarea, summary')
    for (const el of all) {
      const r = el.getBoundingClientRect()
      if (r.width === 0 && r.height === 0) continue
      const inRow = el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')
      const b = (inRow ? (el.closest('label') ?? el) : el).getBoundingClientRect()
      let { width, height } = b
      const halo = getComputedStyle(el, '::before')
      if (halo.content !== 'none' && halo.position === 'absolute') {
        width = Math.max(width, Number.parseFloat(halo.width) || 0)
        height = Math.max(height, Number.parseFloat(halo.height) || 0)
      }
      if (width < least - 0.5 || height < least - 0.5)
        out.push(
          `${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 40)}" ${Math.round(width)}x${Math.round(height)}`,
        )
    }
    return out
  }, min)
}

/** The usual checks of a new screen: nothing serious from axe, readable text, and no sideways scrolling. */
export async function expectSound(page: Page, scope: import('@playwright/test').Locator): Promise<void> {
  // A dialog that is still fading in would be measured half transparent.
  await settle(page)
  expect(await seriousFindings(page), 'axe: serious or critical findings').toEqual([])
  expect(await lowContrast(scope), 'text under 4.5:1').toEqual([])
  expect(await fitsWidth(page), 'the page scrolls sideways').toBe(true)
}

export { app, expect, fitsWidth, layouts, lowContrast, seriousFindings }
