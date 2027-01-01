// The test fixtures every spec imports:  import { test, expect } from '../support/fixtures.ts'
//
// Each parallel worker gets its own FOCUS Home server with its own throwaway data directory and port.
// Each test gets a browser context that cannot reach anything but that server, a fixed clock, and
// (by default) an owner who is already signed in.
import { type APIRequestContext, type BrowserContext, test as base, expect } from '@playwright/test'
import { type FixtureLayout, type LayoutName, layouts } from '../fixtures/layouts.ts'
import { FixtureServices } from '../fixtures/service-server.ts'
import * as app from './app.ts'
import { NetworkGuard } from './network.ts'
import { claimPort, RANGES } from './ports.ts'
import { type RunningServer, startServer } from './server.ts'

/** The moment every test runs at: a Friday morning (browsers run in UTC), so the greeting reads "Good morning". */
export const FIXED_NOW = new Date('2027-01-15T09:41:00Z')

export interface ConsoleProblem {
  kind: 'console' | 'page-error'
  text: string
}

interface WorkerFixtures {
  /** This worker's server. */
  server: RunningServer
  owner: app.OwnerCredentials
  /** A request context signed in as the owner, for seeding. Not tied to any page. */
  ownerApi: APIRequestContext
  /** This worker's pretend home services (started the first time a test asks for them). */
  services: FixtureServices
}

interface TestOptions {
  /** Who is using the browser. "owner" is signed in before the test starts; "visitor" is not. */
  role: 'owner' | 'visitor'
  /** The layout shown when the test starts: a fixture name, a layout object, or "built-in" for the server's own first-run content. */
  layout: LayoutName | FixtureLayout | 'built-in'
  /**
   * "fixed" (the default) pins the date and time the page sees; timers and animations run normally.
   * "controlled" installs Playwright's clock at the same moment, for tests that move time forward
   * with `page.clock.fastForward()` and friends. "real" leaves the clock alone.
   */
  clockMode: 'fixed' | 'controlled' | 'real'
  /** Replace numbers that come from the machine running the tests with fixed ones. */
  frozenLiveData: boolean
}

interface TestFixtures {
  app: typeof app
  network: NetworkGuard
  /** Errors the page logged or threw during the test. */
  consoleProblems: ConsoleProblem[]
  /** Replaces the layouts on the server. The first one given is the one shown. */
  useLayouts: (...list: (LayoutName | FixtureLayout)[]) => Promise<void>
  _egressCheck: undefined
}

/**
 * Makes `new Date()` and `Date.now()` in the page return one fixed moment, and touches nothing else.
 *
 * Playwright's own `clock.setFixedTime` is not used for this: it also takes over the page's
 * animation clock, and from the second page load on the product's closing animations never finish
 * (a closed dialog stays on screen). Measured against v0.1.0 in Chromium; see e2e/README.md.
 */
async function pinDate(context: BrowserContext, moment: Date): Promise<void> {
  await context.addInitScript((fixed: number) => {
    const RealDate = Date
    class PinnedDate extends RealDate {
      constructor(...args: unknown[]) {
        if (args.length === 0) super(fixed)
        else super(...(args as [number]))
      }
      static now(): number {
        return fixed
      }
    }
    ;(globalThis as { Date: DateConstructor }).Date = PinnedDate as unknown as DateConstructor
  }, moment.getTime())
}

const resolveLayout = (l: LayoutName | FixtureLayout): FixtureLayout => (typeof l === 'string' ? layouts[l]() : l)

export const test = base.extend<TestOptions & TestFixtures, WorkerFixtures>({
  role: ['owner', { option: true }],
  layout: ['small', { option: true }],
  clockMode: ['fixed', { option: true }],
  frozenLiveData: [true, { option: true }],

  server: [
    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires an object pattern here, even an empty one
    async ({}, use, workerInfo) => {
      const port = await claimPort(RANGES.app, workerInfo.parallelIndex)
      const server = await startServer({ port })
      await use(server)
      await server.stop()
    },
    { scope: 'worker', timeout: 60_000 },
  ],

  owner: [
    async ({ server, playwright }, use) => {
      const api = await playwright.request.newContext({ baseURL: server.baseURL })
      const owner = await app.claimOwner(api, server)
      await api.dispose()
      await use(owner)
    },
    { scope: 'worker' },
  ],

  ownerApi: [
    async ({ server, owner, playwright }, use) => {
      const api = await playwright.request.newContext({ baseURL: server.baseURL })
      await app.signInApi(api, owner)
      await use(api)
      await api.dispose()
    },
    { scope: 'worker' },
  ],

  services: [
    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires an object pattern here, even an empty one
    async ({}, use, workerInfo) => {
      const services = await new FixtureServices().start(await claimPort(RANGES.services, workerInfo.parallelIndex))
      await use(services)
      await services.stop()
    },
    { scope: 'worker' },
  ],

  // biome-ignore lint/correctness/noEmptyPattern: Playwright requires an object pattern here, even an empty one
  app: async ({}, use) => use(app),

  baseURL: async ({ server }, use) => use(server.baseURL),

  network: async ({ server }, use, testInfo) => {
    const guard = new NetworkGuard(server.baseURL)
    await use(guard)
    if (guard.blocked.length)
      await testInfo.attach('blocked-requests.json', {
        body: JSON.stringify(guard.blocked, null, 2),
        contentType: 'application/json',
      })
    const unexpected = guard.unexpected()
    expect(
      unexpected,
      `The page tried to reach ${unexpected.length} address(es) outside the test server. All were blocked.`,
    ).toEqual([])
  },

  // The server itself must not try to reach another machine either.
  _egressCheck: [
    async ({ server }, use, testInfo) => {
      const before = server.egress().length
      await use(undefined)
      const attempts = server.egress().slice(before)
      if (attempts.length)
        await testInfo.attach('server-egress.json', {
          body: JSON.stringify(attempts, null, 2),
          contentType: 'application/json',
        })
      expect(attempts, 'The server under test tried to reach another machine. The attempt was refused.').toEqual([])
    },
    { auto: true },
  ],

  useLayouts: async ({ ownerApi }, use) => {
    await use(async (...list) => app.replaceLayouts(ownerApi, list.map(resolveLayout)))
  },

  // biome-ignore lint/correctness/noEmptyPattern: Playwright requires an object pattern here, even an empty one
  consoleProblems: async ({}, use) => use([]),

  context: async (
    { context, network, consoleProblems, role, owner, ownerApi, layout, clockMode, frozenLiveData },
    use,
  ) => {
    await network.attach(context)
    if (frozenLiveData) await app.freezeLiveData(context)
    if (clockMode === 'fixed') await pinDate(context, FIXED_NOW)
    else if (clockMode === 'controlled') await context.clock.install({ time: FIXED_NOW })
    context.on('console', (msg) => {
      if (msg.type() === 'error') consoleProblems.push({ kind: 'console', text: msg.text() })
    })
    context.on('weberror', (err) => consoleProblems.push({ kind: 'page-error', text: String(err.error()) }))

    if (layout === 'built-in') await app.showBuiltInExample(ownerApi)
    else await app.replaceLayouts(ownerApi, [resolveLayout(layout)])
    if (role === 'owner') await app.signIn(context, owner)
    await use(context)
  },
})

export type { FixtureLayout, LayoutName }
export { expect }
