// Shared by the health and layout tests. Not a test file.
//
// These tests run real health checks against the pretend home services on this machine, so their
// server is started with loopback addresses allowed (FOCUS_ALLOW_LOOPBACK=1). Nothing else differs
// from the shared harness: a destination is still contacted only after it is approved through the API
// or the interface, which is exactly what the tests check.
//
// Run with this area's ports: FOCUS_E2E_PORT_FIRST=18440 (servers 18440-18447, services 18448-18455).
import fs from 'node:fs'
import path from 'node:path'
import type { APIRequestContext, Locator, Page, TestInfo } from '@playwright/test'
import type { FixtureLayout } from '../fixtures/layouts.ts'
import type { FixtureServices } from '../fixtures/service-server.ts'
import * as app from '../support/app.ts'
import { test as base, expect } from '../support/fixtures.ts'
import { claimPort, RANGES } from '../support/ports.ts'
import { REPO_ROOT, startServer } from '../support/server.ts'
import { settle } from '../support/shots.ts'

export { fitsWidth, lowContrast, seriousFindings, smallTargets } from './access-support.ts'

export const test = base.extend({
  server: [
    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires an object pattern here, even an empty one
    async ({}, use, workerInfo) => {
      const port = await claimPort(RANGES.app, workerInfo.parallelIndex)
      const server = await startServer({
        port,
        env: {
          FOCUS_ALLOW_LOOPBACK: '1',
          FOCUS_OBSERVER_NAME: 'the test server',
          // Adds the test-only route that pauses the checker (POST /api/test/scheduler).
          FOCUS_TEST_RELAXED_LIMITS: '1',
        },
      })
      await use(server)
      await server.stop()
    },
    { scope: 'worker', timeout: 60_000 },
  ],
})

export { app, expect }

const CHANGE = { 'x-focus': '1' }

/** A layout whose applications live on the pretend services of this machine. Nothing is monitored yet. */
export function serviceLayout(services: FixtureServices, names: string[], id = 'health'): FixtureLayout {
  return {
    id,
    name: id === 'health' ? 'Health' : id,
    groups: [{ id: `${id}-g`, name: 'Services', icon: 'server' }],
    apps: names.map((name) => ({
      id: `${id}-${name.toLowerCase()}`,
      name,
      url: services.url(name.toLowerCase()),
      group: `${id}-g`,
      favourite: true,
    })),
    options: { ownerName: 'Robin', exampleData: false },
  }
}

async function ok<R extends { ok(): boolean; status(): number; text(): Promise<string>; url(): string }>(
  res: R,
): Promise<R> {
  if (!res.ok()) throw new Error(`${res.url()} answered ${res.status()}: ${await res.text()}`)
  return res
}

/** What the owner does through the API, with the same requests the interface sends. */
export const health = {
  /** Switches an application's check on or off. Approves nothing. */
  async monitor(
    api: APIRequestContext,
    layout: string,
    appId: string,
    change: Record<string, unknown> = { enabled: true },
  ) {
    await ok(await api.put(`/api/apps/${appId}/check?profile=${layout}`, { headers: CHANGE, data: change }))
  },
  async pending(api: APIRequestContext): Promise<string[]> {
    const r = (await (await ok(await api.get('/api/targets'))).json()) as { pending: { destination: string }[] }
    return r.pending.map((p) => p.destination)
  },
  async approve(api: APIRequestContext, destinations: string[]) {
    await ok(await api.post('/api/targets', { headers: CHANGE, data: { destinations } }))
  },
  /** Revokes every approved destination, so one test's approvals never reach the next. */
  async revokeAll(api: APIRequestContext) {
    const r = (await (await ok(await api.get('/api/targets'))).json()) as { targets: { destination: string }[] }
    for (const t of r.targets)
      await ok(await api.post('/api/targets/revoke', { headers: CHANGE, data: { destination: t.destination } }))
  },
  /** One check now. Answers when the check has finished. */
  async checkNow(api: APIRequestContext, layout: string, appId: string) {
    await ok(await api.post(`/api/apps/${appId}/check?profile=${layout}`, { headers: CHANGE, data: {} }))
  },
  async state(api: APIRequestContext, layout: string, appId: string): Promise<string> {
    const r = (await (await ok(await api.get(`/api/status?profile=${layout}`))).json()) as {
      apps: Record<string, { state: string }>
    }
    return r.apps[appId]?.state ?? 'missing'
  },
  /** Test-only: stops the checker, optionally answering as if `aheadMs` had passed, or starts it again. */
  async scheduler(api: APIRequestContext, body: { action: 'pause' | 'resume'; aheadMs?: number }) {
    await ok(await api.post('/api/test/scheduler', { headers: CHANGE, data: body }))
  },
  /** Marks everything as seen for the signed-in person, so a test starts with nothing unread. */
  async markSeen(api: APIRequestContext) {
    const c = (await (await ok(await api.get('/api/health/changes'))).json()) as { ackCursor: number }
    await ok(await api.post('/api/health/ack', { headers: CHANGE, data: { cursor: c.ackCursor } }))
  },
}

export const ui = {
  ...app.ui,
  pill: (page: Page): Locator => page.locator('header .health-pill'),
  drawer: (page: Page): Locator => page.getByRole('dialog', { name: 'Health', exact: true }),
  /** A card's line of state words. */
  cardState: (page: Page, name: string): Locator => app.ui.card(page, name).locator('.status-label').first(),
}

/** Opens the dashboard and waits for the first health answer to be drawn. */
export async function openDashboard(page: Page): Promise<void> {
  await page.goto('/')
  await app.ui.searchInput(page).waitFor({ state: 'visible' })
  await expect(ui.pill(page)).not.toHaveAttribute('data-overall', 'loading')
}

export async function openSettings(page: Page, tab: string): Promise<Locator> {
  await app.ui.settingsButton(page).click()
  const panel = app.ui.settingsPanel(page)
  await panel.waitFor({ state: 'visible' })
  await app.ui.settingsTab(page, tab).click()
  return panel
}

/** Saves e2e/screenshots/after/health/<viewport>/<name>.png (Chromium) or .../<engine>-<viewport>/ for the others. */
export async function healthShot(page: Page, testInfo: TestInfo, name: string, fullPage = false): Promise<void> {
  const { engine, viewport } = testInfo.project.metadata as { engine: string; viewport: string }
  const dir = path.join(
    REPO_ROOT,
    'e2e/screenshots/after/health',
    engine === 'chromium' ? viewport : `${engine}-${viewport}`,
  )
  fs.mkdirSync(dir, { recursive: true })
  await settle(page)
  await page.screenshot({
    path: path.join(dir, `${name}.png`),
    animations: 'disabled',
    caret: 'hide',
    scale: 'css',
    fullPage,
  })
}

/** Labels inside `scope` whose text is wider or taller than the box it is drawn in. */
export async function clipped(scope: Locator, selector: string): Promise<string[]> {
  return scope.evaluate((root, sel) => {
    const out: string[] = []
    for (const el of root.querySelectorAll<HTMLElement>(sel)) {
      if (el.getClientRects().length === 0) continue
      if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)
        out.push(`"${(el.textContent ?? '').trim().slice(0, 40)}" ${el.scrollWidth}/${el.clientWidth}`)
    }
    return out
  }, selector)
}

/** How many tiles sit in each row of a grid, top to bottom, with each row's right edge. */
export async function rowsOf(tiles: Locator): Promise<{ count: number; right: number; left: number }[]> {
  return tiles.evaluateAll((els) => {
    const rows = new Map<number, { count: number; right: number; left: number }>()
    for (const el of els) {
      const r = el.getBoundingClientRect()
      if (r.width === 0) continue
      const key = Math.round(r.top)
      const row = rows.get(key) ?? { count: 0, right: 0, left: Number.POSITIVE_INFINITY }
      row.count++
      row.right = Math.max(row.right, r.right)
      row.left = Math.min(row.left, r.left)
      rows.set(key, row)
    }
    return [...rows.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v)
  })
}
