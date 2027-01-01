// The seven pictures the documentation shows (README.md and docs/), saved to docs/images/.
//
//   npm run build
//   FOCUS_E2E_CAPTURE=docs npx playwright test
//   node scripts/privacy-scan.mjs && node scripts/check-doc-links.mjs
//
// One engine (Chromium), one window (1440×900), the dark theme, the logo pack the build was made
// with (build with the default, FOCUS_LOGO_PACK unset). Everything shown is made up: the product's own
// example layout, the fixtures in e2e/fixtures/layouts.ts (owner "Robin", addresses under
// home.example) and pretend services on this machine. No picture shows a whole credential: the setup
// code is never typed in, and one-time codes and assistant credentials are blanked before the shot.
//
// Look at every picture after a run. This file only makes them; it does not judge them.
import fs from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { layouts } from '../fixtures/layouts.ts'
import { test as base } from '../support/fixtures.ts'
import { claimPort, RANGES } from '../support/ports.ts'
import { REPO_ROOT, startServer } from '../support/server.ts'
import { settle } from '../support/shots.ts'
import { test as access, app, expect } from '../tests/access-support.ts'
import { test as assistant, TROUBLESHOOTING } from '../tests/assistant-support.ts'
import { health, ui as healthUi, openDashboard as openHealthDashboard } from '../tests/health-support.ts'

const OUT = path.join(REPO_ROOT, 'docs/images')
const WIDTH = 1440

/** Saves docs/images/<name>.png, exactly the window, after blanking anything that looks like a credential. */
async function picture(page: Page, name: string): Promise<void> {
  expect(page.viewportSize()?.width, 'documentation pictures are 1440 wide').toBe(WIDTH)
  // A passing message would cover a corner of the picture.
  await expect(app.ui.toast(page).locator(':scope > *')).toHaveCount(0, { timeout: 15_000 })
  await page.evaluate(() => {
    const secret = /fha_[A-Za-z0-9_-]{8,}|\b[A-Z0-9]{4}(?:-[A-Z0-9]{4}){2,}\b/g
    for (const el of document.querySelectorAll<HTMLElement>('code, input, textarea, [data-code], [data-secret]')) {
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        if (el.type !== 'password') el.value = el.value.replace(secret, '••••-••••-••••')
      } else if (secret.test(el.textContent ?? '')) el.textContent = '••••-••••-••••'
      secret.lastIndex = 0
    }
  })
  await settle(page)
  fs.mkdirSync(OUT, { recursive: true })
  const file = path.join(OUT, `${name}.png`)
  await page.screenshot({ path: file, animations: 'disabled', caret: 'hide', scale: 'css' })
  // A 256-colour palette keeps each picture small enough to live in the repository.
  const { default: sharp } = await import('sharp')
  const small = await sharp(file).png({ palette: true, effort: 9 }).toBuffer()
  if (small.length < fs.statSync(file).size) fs.writeFileSync(file, small)
}

// ---------------------------------------------------------------------------------------------------
// dashboard.png: the product's own example layout, as the owner sees it on a Friday morning.
// ---------------------------------------------------------------------------------------------------
base.describe('the dashboard', () => {
  base.use({ layout: 'built-in' })
  base('dashboard', async ({ page, ownerApi }) => {
    await app.setLayoutOptions(ownerApi, app.BUILT_IN.example, { ownerName: 'Robin', mode: 'dark' })
    await app.openDashboard(page)
    await expect(page.locator('[data-example-banner]')).toBeVisible()
    await picture(page, 'dashboard')
  })
})

// ---------------------------------------------------------------------------------------------------
// setup.png and welcome.png: an installation nobody owns yet.
// ---------------------------------------------------------------------------------------------------
access.describe('first run', () => {
  access.use({ role: 'visitor', clockMode: 'real' })
  access('setup and welcome', async ({ page, startFreshServer }) => {
    const fresh = await startFreshServer()
    await page.goto(fresh.baseURL)
    const setup = app.ui.screen(page, 'setup')
    await expect(setup).toBeVisible()
    // The code field is left empty on purpose: a picture must not show a code, even a spent one.
    await setup.getByLabel(app.TEXT.setupCodeField, { exact: true }).focus()
    await picture(page, 'setup')

    const welcome = await app.actions.completeSetup(page, app.readSetupCode(fresh), app.throwawayPassword())
    await expect(welcome.getByRole('button', { name: app.TEXT.startEmpty })).toBeVisible()
    await picture(page, 'welcome')
  })
})

// ---------------------------------------------------------------------------------------------------
// household-access.png: Settings, Household access, with three people in different states.
// ---------------------------------------------------------------------------------------------------
access.describe('household access', () => {
  access.use({ clockMode: 'real' })
  access('household-access', async ({ page, ownerApi, useLayouts }) => {
    const family = { ...layouts.small(), id: 'family', name: 'Family' }
    const guests = { ...layouts.small(), id: 'guests', name: 'Guests' }
    await useLayouts(family, guests)
    await app.removeHouseholdMembers(ownerApi)
    await app.addHouseholdMember(ownerApi, {
      name: 'Grandma Ines',
      layouts: ['family', 'guests'],
      showMetrics: true,
      password: app.throwawayPassword(),
    })
    const tablet = await app.addHouseholdMember(ownerApi, { name: 'Kitchen tablet', layouts: ['family'] })
    await ownerApi.patch(`/api/viewers/${tablet.id}`, { headers: { 'x-focus': '1' }, data: { disabled: true } })
    await app.addHouseholdMember(ownerApi, { name: 'Sam', layouts: ['family'] })

    await app.openDashboard(page)
    const panel = await app.actions.openSettings(page, 'Household access')
    await expect(panel.getByRole('list', { name: 'People with household access' })).toBeVisible()
    await picture(page, 'household-access')
    await app.removeHouseholdMembers(ownerApi)
  })
})

// ---------------------------------------------------------------------------------------------------
// health-warning.png and health-since-last-visit.png: real checks against pretend services.
// The tiles keep their made-up home.example links; only the check of each is pointed at this machine.
// ---------------------------------------------------------------------------------------------------
const monitored = base.extend({
  server: [
    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires an object pattern here, even an empty one
    async ({}, use, workerInfo) => {
      const server = await startServer({
        port: await claimPort(RANGES.app, workerInfo.parallelIndex),
        env: { FOCUS_ALLOW_LOOPBACK: '1', FOCUS_OBSERVER_NAME: 'the home server' },
      })
      await use(server)
      await server.stop()
    },
    { scope: 'worker', timeout: 60_000 },
  ],
})

monitored.describe('health', () => {
  monitored.use({ clockMode: 'real', layout: 'small' })
  monitored('health-warning and health-since-last-visit', async ({ page, ownerApi, services }) => {
    monitored.setTimeout(120_000)
    await health.revokeAll(ownerApi)
    services.reset()
    const checked = ['router', 'name-server', 'storage-box', 'film-library', 'music-room', 'photo-album', 'recipe-box']
    for (const id of checked) await health.monitor(ownerApi, 'small', id, { enabled: true, url: services.url(id) })
    await health.approve(ownerApi, await health.pending(ownerApi))
    for (const id of checked)
      await expect.poll(() => health.state(ownerApi, 'small', id), { timeout: 30_000 }).toBe('up')
    // Everything so far has been seen; what follows is "since your last visit".
    await health.markSeen(ownerApi)

    // The photo album went down and came back; the film library answers with an error once.
    services.set('photo-album', 'down')
    await health.checkNow(ownerApi, 'small', 'photo-album')
    await health.checkNow(ownerApi, 'small', 'photo-album')
    await expect.poll(() => health.state(ownerApi, 'small', 'photo-album')).toBe('down')
    // A few seconds of outage, so the picture does not say "back up after 0 s".
    await page.waitForTimeout(8_000)
    services.set('photo-album', 'up')
    await health.checkNow(ownerApi, 'small', 'photo-album')
    await health.checkNow(ownerApi, 'small', 'photo-album')
    await expect.poll(() => health.state(ownerApi, 'small', 'photo-album')).toBe('up')
    services.set('film-library', 'failing')
    await health.checkNow(ownerApi, 'small', 'film-library')
    await expect.poll(() => health.state(ownerApi, 'small', 'film-library')).toBe('warning')

    await openHealthDashboard(page)
    await expect(healthUi.cardState(page, 'Film Library')).toHaveText('Warning')
    await healthUi.pill(page).click()
    const drawer = healthUi.drawer(page)
    await expect(drawer).toContainText('Since your last visit')
    await expect(drawer).toContainText('Photo Album')
    await picture(page, 'health-since-last-visit')

    await drawer
      .getByRole('button', { name: /Film Library/ })
      .first()
      .click()
    const detail = healthUi.dialog(page, 'Film Library')
    await expect(detail).toContainText('Warning')
    await expect(detail.getByRole('img', { name: /Timeline/ })).toBeVisible()
    await picture(page, 'health-warning')

    services.reset()
    await health.revokeAll(ownerApi)
  })
})

// ---------------------------------------------------------------------------------------------------
// assistant-proposal.png: a draft layout from an assistant, waiting for the owner.
// ---------------------------------------------------------------------------------------------------
assistant.describe('a draft from an assistant', () => {
  // The layout is called "Home" here, as a first layout usually is.
  assistant.use({ homeLayouts: [{ ...layouts.small(), name: 'Home' }] })
  assistant('assistant-proposal', async ({ page, home }) => {
    await home.enable()
    const laptop = await home.connect('Laptop, Claude Code', ['status', 'catalog', 'history', 'links', 'propose'])
    const draft = await home.propose(laptop, { ...TROUBLESHOOTING, layout: 'Home' })
    await page.goto(home.url + draft.reviewPath)
    const dialog = app.ui.dialog(page, 'Review a draft layout')
    await expect(dialog.locator('[data-review="draft"]')).toBeVisible()
    await picture(page, 'assistant-proposal')
  })
})
