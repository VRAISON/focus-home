// The first five minutes: the three ways to start, from the place they can always be found again
// (Settings, Layouts, "Show the choices"). The very first run after setup is covered in access.spec.ts;
// these are the same choices for an owner who is already signed in.
import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures.ts'
import { settle } from '../support/shots.ts'
import { fitsWidth, seriousFindings, stored, storedLayouts } from './editing-support.ts'

async function waysToStart(page: Page, app: typeof import('../support/app.ts')) {
  await app.openDashboard(page)
  const panel = await app.actions.openSettings(page, 'Layouts')
  await panel.getByRole('button', { name: 'Show the choices' }).click()
  const welcome = app.ui.screen(page, 'welcome')
  await expect(welcome.getByRole('heading', { level: 1 })).toHaveText('Ways to start')
  return welcome
}

test('the choices say what each one does, and leaving them changes nothing', async ({ page, app, ownerApi }) => {
  const before = await storedLayouts(ownerApi)
  const welcome = await waysToStart(page, app)
  await expect(welcome).toContainText('Nothing you already have is changed or removed.')
  await expect(welcome.getByRole('button', { name: /^Start empty/ })).toContainText('Adding one contacts nothing.')
  await expect(welcome.getByRole('button', { name: /^Explore the example/ })).toContainText(
    'a “Remove the example” button stays at its top',
  )
  await expect(welcome.getByRole('button', { name: /^Import/ })).toContainText(
    'You review everything before it is added, and none of it is contacted.',
  )
  await settle(page)
  expect(await seriousFindings(page)).toEqual([])
  expect(await fitsWidth(page)).toBe(true)

  await welcome.getByRole('button', { name: 'Back to the dashboard' }).click()
  await expect(app.ui.card(page, 'Router')).toBeVisible()
  expect(await storedLayouts(ownerApi)).toEqual(before)
})

test('Start empty: a blank layout that asks for the first application, and the form opens from it', async ({
  page,
  app,
  ownerApi,
}) => {
  const welcome = await waysToStart(page, app)
  await welcome.getByRole('button', { name: /^Start empty/ }).click()

  await expect(app.ui.emptyLayoutNotice(page)).toBeVisible()
  await expect(page.getByText('Adding one contacts nothing; it only keeps the link.')).toBeVisible()
  // The layout the owner already had is still there, untouched.
  const layouts = await storedLayouts(ownerApi)
  expect(layouts.map((l) => `${l.name}: ${l.apps}`).sort()).toEqual(['Home: 0', 'Small: 12'])

  await page.getByRole('button', { name: 'Add an application' }).click()
  const dialog = app.ui.dialog(page, 'Add application')
  await app.ui.field(dialog, 'Address').fill('https://wiki.home.example')
  await app.ui.field(dialog, 'Name').fill('Workshop Wiki')
  await page.keyboard.press('Enter')
  await expect(dialog).toBeHidden()
  // The first application makes its own first group, and the empty notice is gone.
  await expect(app.ui.card(page, 'Workshop Wiki')).toBeVisible()
  await expect(app.ui.emptyLayoutNotice(page)).toHaveCount(0)
  const home = layouts.find((l) => l.name === 'Home')!
  await expect.poll(async () => (await stored(ownerApi, home.id)).apps.map((a) => a.name)).toEqual(['Workshop Wiki'])
})

test('Explore the example: marked as an example everywhere, and removed in one place', async ({
  page,
  app,
  ownerApi,
}) => {
  const welcome = await waysToStart(page, app)
  await welcome.getByRole('button', { name: /^Explore the example/ }).click()

  const banner = page.locator('[data-example-banner]')
  // Making the example layout is the slowest thing the server does here.
  await expect(banner).toContainText('This is the example.', { timeout: 20_000 })
  await expect(banner).toContainText('Every application, status and number here is made up, and nothing is contacted.')
  expect((await storedLayouts(ownerApi)).length).toBe(2)
  await settle(page)
  expect(await seriousFindings(page)).toEqual([])
  expect(await fitsWidth(page)).toBe(true)

  // Removing asks once more, in the same place.
  await banner.getByRole('button', { name: 'Remove the example' }).click()
  await banner.getByRole('button', { name: 'Remove it for good' }).click()
  // Removing deletes a layout and everything recorded for it; allow for a busy machine.
  await expect(app.ui.toast(page)).toContainText('The example was removed.', { timeout: 15_000 })
  await expect(banner).toHaveCount(0)
  // Back on the owner's own layout, which was never touched.
  await expect(app.ui.card(page, 'Router')).toBeVisible()
  expect((await storedLayouts(ownerApi)).map((l) => `${l.name}: ${l.apps}`)).toEqual(['Small: 12'])
})

test('Import: opens the wizard on an empty layout, and what is added lands there', async ({
  page,
  app,
  ownerApi,
  network,
}) => {
  const welcome = await waysToStart(page, app)
  await welcome.getByRole('button', { name: /^Import/ }).click()
  const dialog = app.ui.dialog(page, 'Import services')
  await expect(dialog).toBeVisible()
  await dialog
    .getByLabel('Content to import')
    .fill('Seed Catalog, https://seeds.home.example\nRain Gauge, http://192.168.1.61:8080')
  await dialog.getByRole('button', { name: 'Review' }).click()
  await expect(dialog.locator('[data-nothing-contacted]')).toBeVisible()
  await dialog.getByRole('button', { name: 'Add 2 to Home' }).click()
  await expect(dialog).toBeHidden()
  await expect(app.ui.card(page, 'Seed Catalog')).toBeVisible()
  await expect(app.ui.card(page, 'Rain Gauge')).toContainText('Not monitored')
  await expect
    .poll(async () => (await storedLayouts(ownerApi)).map((l) => `${l.name}: ${l.apps}`).sort())
    .toEqual(['Home: 2', 'Small: 12'])
  expect(network.unexpected()).toEqual([])
})

test('a group with nothing in it says so while editing, and is not shown otherwise', async ({ page, app }) => {
  await app.openDashboard(page)
  await app.actions.enterEditMode(page)
  await page.getByRole('button', { name: 'Add group' }).click()
  const section = page.locator('section[aria-label="New group"]')
  await expect(section).toContainText('Nothing in this group yet. Move an application here, or add one.')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Done' }).first().click()
  await expect(page.locator('section[aria-label="New group"]')).toHaveCount(0)
})
