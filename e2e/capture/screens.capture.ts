// Captures every screen and state the interface can reach, for the before/after comparison.
// Not a test of behaviour: each entry walks to one screen and saves a picture of it.
//
//   FOCUS_E2E_CAPTURE=after npx playwright test            the release candidate (this file as it is)
//   FOCUS_E2E_CAPTURE=before FOCUS_E2E_ROOT=<built v0.1.0 checkout> npx playwright test
//       needs this file, audit.capture.ts and support/app.ts from that time:
//       git show 344b49b:e2e/capture/screens.capture.ts (v0.1.0 had no setup code, no sign-in screen,
//       no household access and no Diagnostics)
//
// Pictures land in e2e/screenshots/<before|after>/<engine>/<viewport>/<name>.png. Only made-up data
// is shown: the product's own example layout and the fixtures in e2e/fixtures/layouts.ts. The setup
// code is never on screen, and one-time codes are not photographed.
import { CARD_STYLES, SETTINGS_TABS, THEMES } from '../support/app.ts'
import { test } from '../support/fixtures.ts'
import { shot } from '../support/shots.ts'
import { test as access, expect, seedClaimedWithoutDatabase } from '../tests/access-support.ts'

test.describe('example layout', () => {
  test.use({ layout: 'built-in' })

  test('dashboard', async ({ page, app }, info) => {
    await app.openDashboard(page)
    await shot(page, info, 'dashboard')
    await shot(page, info, 'dashboard-full-page', { fullPage: true })
    // The strip that says the layout is made of example data, and how to remove it.
    await shot(page, info, 'example-banner', { of: page.locator('[data-example-banner]') })
    await shot(page, info, 'favourites-row', { of: app.ui.favourites(page) })
    await shot(page, info, 'infrastructure-strip', { of: app.ui.infrastructure(page) })
    await shot(page, info, 'group-first', { of: app.ui.groups(page).first() })
  })

  test('health drawer and the history of one application', async ({ page, app }, info) => {
    await app.openDashboard(page)
    await page.locator('header .health-pill').click()
    const drawer = app.ui.dialog(page, 'Health')
    await drawer.waitFor()
    await shot(page, info, 'health-drawer')
    await drawer.getByRole('button', { name: 'What the states mean' }).click()
    await shot(page, info, 'health-drawer-states-explained')
    await drawer.getByRole('button', { name: /Video Rendering/ }).click()
    await app.ui.dialog(page, 'Video Rendering').waitFor()
    await shot(page, info, 'health-application-example')
  })

  test('search', async ({ page, app }, info) => {
    await app.openDashboard(page)
    await app.actions.openSearch(page)
    await app.ui.searchOptions(page).first().waitFor()
    await shot(page, info, 'search-open-suggestions')
    await page.keyboard.type('net')
    await app.ui.searchOptions(page).first().waitFor()
    await page.keyboard.press('ArrowDown')
    await shot(page, info, 'search-results')
    await app.ui.searchInput(page).fill('zzzz nothing matches')
    await shot(page, info, 'search-no-match')
  })

  test('context menu', async ({ page, app }, info) => {
    await app.openDashboard(page)
    await app.actions.openContextMenu(page, 'Film Library')
    await shot(page, info, 'context-menu')
  })

  test('keyboard focus on a card', async ({ page, app }, info) => {
    await app.openDashboard(page)
    await app.ui.launcher(page, 'Film Library').focus()
    await shot(page, info, 'card-keyboard-focus', { of: app.ui.group(page, 'Media') })
  })

  test('edit mode', async ({ page, app }, info) => {
    await app.openDashboard(page)
    await app.actions.enterEditMode(page)
    await shot(page, info, 'edit-mode')
  })

  test('add application', async ({ page, app }, info) => {
    await app.openDashboard(page)
    const dialog = await app.actions.openAddApplication(page)
    await shot(page, info, 'add-application-empty')
    await app.ui.field(dialog, app.TEXT.addressField).fill('https://seeds.home.example')
    await app.ui.field(dialog, app.TEXT.nameField).fill('Seed Catalogue')
    await shot(page, info, 'add-application-filled')
    await dialog.getByRole('button', { name: 'More details' }).click()
    await app.ui.field(dialog, app.TEXT.descriptionField).fill('What to sow and when')
    await app.ui.field(dialog, app.TEXT.tagsField).fill('garden, planning')
    await shot(page, info, 'add-application-more-details')
    await dialog.getByRole('button', { name: 'More details' }).click()
    // Switching the check on contacts nothing: it shows what would be contacted once approved.
    await dialog.getByRole('switch', { name: 'Check that it is up' }).click()
    await dialog.locator('[data-destination]').waitFor()
    await dialog.locator('[data-check]').scrollIntoViewIfNeeded()
    await shot(page, info, 'add-application-check-on')
  })

  test('edit application', async ({ page, app }, info) => {
    await app.openDashboard(page)
    const menu = await app.actions.openContextMenu(page, 'Film Library')
    await menu.getByRole('menuitem', { name: 'Edit', exact: true }).click()
    await app.ui.dialog(page, 'Edit Film Library').waitFor()
    await shot(page, info, 'edit-application')
  })

  for (const tab of SETTINGS_TABS) {
    test(`settings: ${tab.label}`, async ({ page, app }, info) => {
      await app.openDashboard(page)
      await app.actions.openSettings(page, tab.label)
      await page.waitForLoadState('networkidle')
      await shot(page, info, `settings-${tab.id}`)
    })
  }

  test('import wizard', async ({ page, app }, info) => {
    await app.openDashboard(page)
    await app.actions.openImport(page)
    await shot(page, info, 'import-step-1')
    await app.actions.reviewImport(page, app.IMPORT_SAMPLE)
    await shot(page, info, 'import-step-2-review')
  })

  test('focus mode', async ({ page, app }, info) => {
    await app.openDashboard(page)
    await app.actions.enterFocusMode(page)
    await shot(page, info, 'focus-mode')
  })

  test('light mode', async ({ page, app, ownerApi }, info) => {
    await app.setLayoutOptions(ownerApi, app.BUILT_IN.example, { mode: 'light' })
    await app.openDashboard(page)
    await shot(page, info, 'mode-light')
    await app.actions.openSettings(page, 'Appearance')
    await shot(page, info, 'mode-light-settings')
  })

  for (const theme of THEMES) {
    test(`theme: ${theme}`, async ({ page, app, ownerApi }, info) => {
      await app.setLayoutOptions(ownerApi, app.BUILT_IN.example, { theme })
      await app.openDashboard(page)
      await shot(page, info, `theme-${theme}`)
    })
  }

  for (const cards of CARD_STYLES) {
    test(`cards: ${cards}`, async ({ page, app, ownerApi }, info) => {
      await app.setLayoutOptions(ownerApi, app.BUILT_IN.example, { cards })
      await app.openDashboard(page)
      await shot(page, info, `cards-${cards}`)
      // The standard style is the default, so its full page is already saved as dashboard-full-page.
      if (cards !== 'standard') await shot(page, info, `cards-${cards}-full-page`, { fullPage: true })
    })
  }
})

test.describe('not signed in', () => {
  test.use({ layout: 'built-in', role: 'visitor' })

  test('sign-in and its refusal', async ({ page, app }, info) => {
    // Nothing of the dashboard is shown without a sign-in: the page is the sign-in screen.
    const screen = await app.actions.openSignIn(page)
    await shot(page, info, 'sign-in')
    await screen.getByRole('button', { name: app.TEXT.memberChoice, exact: true }).click()
    await shot(page, info, 'sign-in-household-member')
    await screen.getByRole('button', { name: app.TEXT.ownerChoice, exact: true }).click()
    await screen.getByLabel(app.TEXT.passwordField, { exact: true }).fill('not the password')
    await app.ui.signInButton(page).click()
    await app.ui.problem(screen).waitFor()
    await shot(page, info, 'sign-in-wrong-password')
  })
})

access.describe('an installation nobody owns yet', () => {
  access.use({ role: 'visitor', clockMode: 'real' })

  access('setup, a wrong code, the choices after it', async ({ page, app, startFreshServer }, info) => {
    const fresh = await startFreshServer()
    await page.goto(fresh.baseURL)
    const setup = app.ui.screen(page, 'setup')
    await expect(setup).toBeVisible()
    await shot(page, info, 'setup')
    // A made-up code in the right shape; the real one is never on screen.
    await setup.getByLabel(app.TEXT.setupCodeField, { exact: true }).fill('WRNG-C0DE-0000-0000-0000')
    await setup.getByLabel(app.TEXT.newPasswordField, { exact: true }).fill('correct horse battery')
    await setup.getByLabel(app.TEXT.repeatPasswordField, { exact: true }).fill('correct horse battery')
    await setup.getByRole('button', { name: app.TEXT.finishSetupButton }).click()
    await expect(app.ui.problem(setup)).toBeVisible()
    await shot(page, info, 'setup-wrong-code')
    await page.reload()
    await app.actions.completeSetup(page, app.readSetupCode(fresh), app.throwawayPassword())
    await shot(page, info, 'welcome-choices')
  })

  access('an installation that lost its database', async ({ page, app, startFreshServer }, info) => {
    const locked = await startFreshServer({ seed: seedClaimedWithoutDatabase })
    await page.goto(locked.baseURL)
    await expect(app.ui.screen(page, 'recovery')).toBeVisible()
    await shot(page, info, 'recovery')
  })
})

test.describe('empty layout', () => {
  test.use({ layout: 'empty' })

  test('owner', async ({ page, app }, info) => {
    await app.openDashboard(page, { waitForApps: false })
    await app.ui.emptyLayoutNotice(page).waitFor()
    await shot(page, info, 'empty-layout')
  })
})

test.describe('small fixture', () => {
  test.use({ layout: 'small' })

  test('dashboard without example data', async ({ page, app }, info) => {
    await app.openDashboard(page)
    await shot(page, info, 'small-fixture')
  })
})

test.describe('large fixture (250 applications)', () => {
  test.use({ layout: 'large' })

  test('dashboard', async ({ page, app }, info) => {
    await app.openDashboard(page)
    await shot(page, info, 'large-250')
    await shot(page, info, 'large-250-full-page', { fullPage: true })
    await shot(page, info, 'large-250-favourites-row', { of: app.ui.favourites(page) })
  })

  test('search', async ({ page, app }, info) => {
    await app.openDashboard(page)
    await app.actions.search(page, 'storage')
    await shot(page, info, 'large-250-search')
  })

  for (const cards of ['compact', 'detailed'] as const) {
    test(`cards: ${cards}`, async ({ page, app, ownerApi }, info) => {
      await app.setLayoutOptions(ownerApi, 'large', { cards })
      await app.openDashboard(page)
      await shot(page, info, `large-250-cards-${cards}`)
    })
  }
})
