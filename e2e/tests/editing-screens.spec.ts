// Pictures of every screen the editing area changed, for looking at beside e2e/screenshots/before/.
// Not a test of behaviour, so it only runs when asked for:
//
//   FOCUS_EDITING_SHOTS=1 npx playwright test e2e/tests/editing-screens.spec.ts \
//     --project=chromium-mobile --project=chromium-tablet --project=chromium-desktop
//
// The files go to e2e/screenshots/after/editing/<width>/<name>.png (390, 820 and 1440 wide).
import fs from 'node:fs'
import path from 'node:path'
import type { Locator, Page, TestInfo } from '@playwright/test'
import { expect, test } from '../support/fixtures.ts'
import { REPO_ROOT } from '../support/server.ts'
import { settle } from '../support/shots.ts'

const OUT = path.join(REPO_ROOT, 'e2e/screenshots/after/editing')

async function snap(page: Page, testInfo: TestInfo, name: string, of?: Locator): Promise<void> {
  const width = page.viewportSize()?.width ?? 0
  const file = path.join(OUT, String(width), `${name}.png`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  await settle(page)
  const common = { path: file, animations: 'disabled', caret: 'hide', scale: 'css' } as const
  if (of) await of.screenshot(common)
  else await page.screenshot(common)
  await testInfo.attach(name, { path: file, contentType: 'image/png' })
}

test.describe('screens of the editing area', () => {
  test.skip(!process.env.FOCUS_EDITING_SHOTS, 'Set FOCUS_EDITING_SHOTS=1 to take the pictures.')
  test.describe.configure({ timeout: 120_000 })

  test('edit mode, the card menu and deleting a group', async ({ page, app }, testInfo) => {
    await app.openDashboard(page)
    await app.actions.enterEditMode(page)
    await snap(page, testInfo, 'edit-mode')

    await page.getByRole('button', { name: 'More actions for Film Library' }).click()
    await expect(app.ui.contextMenu(page)).toBeVisible()
    await snap(page, testInfo, 'card-menu')
    await app.ui.contextMenu(page).getByRole('menuitem', { name: 'Move to another group…' }).click()
    await snap(page, testInfo, 'card-menu-move-to-group')
    await page.keyboard.press('Escape')

    await page.getByRole('button', { name: 'Delete the group Media' }).click()
    await expect(page.getByRole('dialog', { name: 'Delete the group Media?' })).toBeVisible()
    await snap(page, testInfo, 'delete-group')
    await page.keyboard.press('Escape')

    // One move, so the strip shows Undo and the message that announces it.
    await page.getByRole('button', { name: 'More actions for Film Library' }).click()
    await app.ui.contextMenu(page).getByRole('menuitem', { name: 'Move down' }).click()
    await expect(app.ui.toast(page)).toContainText('Moved Film Library')
    await snap(page, testInfo, 'edit-mode-after-a-move')
  })

  test('adding an application', async ({ page, app }, testInfo) => {
    await app.openDashboard(page)
    const dialog = await app.actions.openAddApplication(page)
    await snap(page, testInfo, 'add-application-empty')

    await app.ui.field(dialog, 'Address').fill('films.home.example')
    await expect(dialog.locator('[data-duplicate]')).toBeVisible()
    await snap(page, testInfo, 'add-application-duplicate')

    await app.ui.field(dialog, 'Address').fill('javascript:alert(1)')
    await app.ui.field(dialog, 'Name').click()
    await expect(dialog.locator('[data-link-problem]')).toBeVisible()
    await snap(page, testInfo, 'add-application-unsafe-link')

    await app.ui.field(dialog, 'Address').fill('https://paperless.home.example')
    await dialog.getByRole('button', { name: 'More details' }).click()
    await snap(page, testInfo, 'add-application-details')
    await dialog.getByRole('button', { name: 'More details' }).click()

    await dialog.getByRole('switch', { name: 'Check that it is up' }).click()
    await expect(dialog.locator('[data-destination]')).toBeVisible()
    await dialog.locator('[data-check]').scrollIntoViewIfNeeded()
    await snap(page, testInfo, 'add-application-check-on')

    await page.keyboard.press('Escape')
    await expect(page.getByRole('alertdialog', { name: 'Discard your changes?' })).toBeVisible()
    await snap(page, testInfo, 'add-application-unsaved')
  })

  test('search', async ({ page, app }, testInfo) => {
    await app.openDashboard(page)
    await app.actions.openSearch(page)
    await snap(page, testInfo, 'search-open')
    await page.keyboard.type('film')
    await expect(app.ui.searchOptions(page).first()).toBeVisible()
    await snap(page, testInfo, 'search-results')
    await app.ui.searchInput(page).fill('zzzz')
    await expect(page.locator('[data-search-empty]')).toBeVisible()
    await snap(page, testInfo, 'search-no-match')
    await app.ui.searchInput(page).fill('group:media')
    await expect(app.ui.searchOptions(page).first()).toBeVisible()
    await snap(page, testInfo, 'search-filter')
  })

  test.describe('with a web search switched on', () => {
    test.use({ layout: 'small' })
    test('search offers the web, named and last', async ({ page, app, ownerApi }, testInfo) => {
      await app.setLayoutOptions(ownerApi, 'small', { webSearch: true })
      await app.openDashboard(page)
      await app.actions.search(page, 'film')
      await expect(page.locator('#search-results [data-kind="web"]')).toBeVisible()
      await snap(page, testInfo, 'search-web-offered')
    })
  })

  test('import', async ({ page, app }, testInfo) => {
    await app.openDashboard(page)
    await app.actions.openImport(page)
    await snap(page, testInfo, 'import-step-1')
    await app.actions.reviewImport(
      page,
      `${app.IMPORT_SAMPLE}\nBad One, javascript:alert(1)\nKeys, https://someone:secret@vault.home.example`,
    )
    await snap(page, testInfo, 'import-review')
  })

  for (const tab of ['Appearance', 'Dashboard', 'Applications', 'Layouts']) {
    test(`settings: ${tab}`, async ({ page, app }, testInfo) => {
      await app.openDashboard(page)
      await app.actions.openSettings(page, tab)
      await snap(page, testInfo, `settings-${tab.toLowerCase()}`)
    })
  }

  test.describe('an empty layout', () => {
    test.use({ layout: 'empty' })
    test('the first-application prompt', async ({ page, app }, testInfo) => {
      await app.openDashboard(page, { waitForApps: false })
      await expect(app.ui.emptyLayoutNotice(page)).toBeVisible()
      await snap(page, testInfo, 'empty-layout')
      await app.actions.enterEditMode(page)
      await snap(page, testInfo, 'empty-layout-edit-mode')
    })
  })

  test.describe('the example', () => {
    test.use({ layout: 'demo' })
    test('the banner', async ({ page, app }, testInfo) => {
      await app.openDashboard(page)
      await expect(page.locator('[data-example-banner]')).toBeVisible()
      await snap(page, testInfo, 'example-banner')
    })
  })
})
