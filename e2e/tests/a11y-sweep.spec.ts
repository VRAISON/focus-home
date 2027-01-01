// The accessibility sweep: axe on every screen and dialog, in the dark and the light mode, at whatever
// window size the project has (390 and 1440 wide are the mobile and desktop projects).
//
// Every scan is written into the report as an annotation of type "axe" (screen, mode, every finding of
// any impact with its element count, and how many texts axe could not judge for contrast), so the
// numbers in the release evidence come straight from a run. A test fails on a serious or critical
// finding; moderate and minor ones are recorded, not failed.
//
// The other files test behaviour and scan the screens of their own area in one mode. This one is the
// same walk for everything, twice.
import { AxeBuilder } from '@axe-core/playwright'
import type { APIRequestContext, Page, TestInfo } from '@playwright/test'
import { layouts } from '../fixtures/layouts.ts'
import { test as base } from '../support/fixtures.ts'
import { settle } from '../support/shots.ts'
import { test as access, app, expect, seedClaimedWithoutDatabase } from './access-support.ts'
import { test as assistant, TROUBLESHOOTING } from './assistant-support.ts'
import { ui as healthUi, openDashboard as openHealthDashboard } from './health-support.ts'

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
const MODES = ['dark', 'light'] as const
type Mode = (typeof MODES)[number]

interface Finding {
  rule: string
  impact: string
  elements: number
  example: string
}

/** One sweep: scans as it goes, keeps what is serious, and says so at the end. */
class Sweep {
  private serious: string[] = []
  constructor(
    private page: Page,
    private info: TestInfo,
    private mode: Mode,
  ) {}

  /** Puts the page in this sweep's mode before anything is drawn (the screens shown before sign-in follow the device). */
  async prepare(): Promise<void> {
    await this.page.emulateMedia({ colorScheme: this.mode })
  }

  /**
   * Scans what is on screen now. `drawnIn` says so when a screen cannot be in this sweep's mode (the
   * choices after setup belong to a brand-new layout, and a new layout is always dark).
   */
  async scan(screen: string, drawnIn: Mode = this.mode): Promise<void> {
    await settle(this.page)
    expect(
      await this.page.evaluate(() => document.documentElement.dataset.mode),
      `${screen} is drawn in the ${drawnIn} mode`,
    ).toBe(drawnIn)
    const results = await new AxeBuilder({ page: this.page }).withTags(TAGS).analyze()
    const violations: Finding[] = results.violations.map((v) => ({
      rule: v.id,
      impact: String(v.impact),
      elements: v.nodes.length,
      example: v.nodes[0]?.target.join(' ').slice(0, 120) ?? '',
    }))
    // Text over a gradient or a see-through panel is "could not be judged", not a pass: keep the count.
    const unsure = results.incomplete.find((v) => v.id === 'color-contrast')?.nodes.length ?? 0
    this.info.annotations.push({
      type: 'axe',
      description: JSON.stringify({ screen, mode: drawnIn, rulesPassed: results.passes.length, violations, unsure }),
    })
    for (const v of violations)
      if (v.impact === 'serious' || v.impact === 'critical')
        this.serious.push(`${screen} (${drawnIn}): ${v.rule}, ${v.elements} element(s), e.g. ${v.example}`)
  }

  done(): void {
    expect(this.serious, 'serious or critical accessibility findings').toEqual([])
  }
}

/** Sets the mode of a layout the way Settings, Appearance does. */
const setMode = (api: APIRequestContext, layoutId: string, mode: Mode) => app.setLayoutOptions(api, layoutId, { mode })

for (const mode of MODES) {
  base.describe(`${mode} mode: the dashboard`, () => {
    base.use({ layout: 'demo' })
    base(
      'dashboard, search, menu, edit mode, focus mode, health drawer and history',
      async ({ page, ownerApi }, info) => {
        base.setTimeout(90_000)
        const sweep = new Sweep(page, info, mode)
        await sweep.prepare()
        await setMode(ownerApi, 'fixture-demo', mode)

        await openHealthDashboard(page)
        await expect(page.locator('[data-example-banner]')).toBeVisible()
        await sweep.scan('dashboard (example layout)')

        await app.actions.openSearch(page)
        await sweep.scan('search, suggestions')
        await page.keyboard.type('film')
        await expect(app.ui.searchOptions(page).first()).toBeVisible()
        await sweep.scan('search, results')
        await app.ui.searchInput(page).fill('zzzz')
        await expect(page.locator('[data-search-empty]')).toBeVisible()
        await sweep.scan('search, nothing found')
        await page.keyboard.press('Escape')
        await page.keyboard.press('Escape')

        await healthUi.pill(page).click()
        const drawer = healthUi.drawer(page)
        await expect(drawer).toContainText('Needs attention now')
        await drawer.getByRole('button', { name: 'What the states mean' }).click()
        await sweep.scan('health drawer')
        await drawer.getByRole('button', { name: /Video Rendering/ }).click()
        await expect(healthUi.dialog(page, 'Video Rendering')).toContainText('Example, not a real state')
        await sweep.scan('health and history of one application')
        await page.keyboard.press('Escape')
        await page.keyboard.press('Escape')
        await expect(drawer).toBeHidden()

        await app.actions.openContextMenu(page, 'Film Library')
        await sweep.scan('application menu')
        await page.keyboard.press('Escape')

        await app.actions.enterEditMode(page)
        await sweep.scan('edit mode')
        await app.actions.leaveEditMode(page)

        await app.actions.enterFocusMode(page)
        await sweep.scan('focus mode')
        sweep.done()
      },
    )
  })

  base.describe(`${mode} mode: dialogs`, () => {
    base.use({ layout: 'small' })
    base('add and edit an application, unsaved changes, delete a group, import', async ({ page, ownerApi }, info) => {
      base.setTimeout(90_000)
      const sweep = new Sweep(page, info, mode)
      await sweep.prepare()
      await setMode(ownerApi, 'small', mode)
      await app.openDashboard(page)
      await sweep.scan('dashboard (nothing monitored)')

      const add = await app.actions.openAddApplication(page)
      await sweep.scan('add application, empty')
      await app.ui.field(add, app.TEXT.addressField).fill('films.home.example')
      await expect(add.locator('[data-duplicate]')).toBeVisible()
      await sweep.scan('add application, duplicate warning')
      await app.ui.field(add, app.TEXT.addressField).fill('https://paperless.home.example')
      await add.getByRole('button', { name: 'More details' }).click()
      await add.getByRole('switch', { name: 'Check that it is up' }).click()
      await expect(add.locator('[data-destination]')).toBeVisible()
      await sweep.scan('add application, details and check')
      await page.keyboard.press('Escape')
      await expect(page.getByRole('alertdialog', { name: 'Discard your changes?' })).toBeVisible()
      await sweep.scan('discard your changes?')
      await page
        .getByRole('alertdialog', { name: 'Discard your changes?' })
        .getByRole('button', { name: /Discard/ })
        .click()
      await expect(add).toBeHidden()

      await page.getByRole('button', { name: 'Delete the group Media' }).click()
      await expect(page.getByRole('dialog', { name: 'Delete the group Media?' })).toBeVisible()
      await sweep.scan('delete a group')
      await page.keyboard.press('Escape')

      await page.getByRole('button', { name: 'More actions for Film Library' }).click()
      await app.ui.contextMenu(page).getByRole('menuitem', { name: 'Edit', exact: true }).click()
      await expect(app.ui.dialog(page, 'Edit Film Library')).toBeVisible()
      await sweep.scan('edit application')
      await page.keyboard.press('Escape')
      await expect(app.ui.dialog(page, 'Edit Film Library')).toBeHidden()
      await app.actions.leaveEditMode(page)

      await app.actions.openImport(page)
      await sweep.scan('import, paste')
      await app.actions.reviewImport(page, `${app.IMPORT_SAMPLE}\nBad One, javascript:alert(1)`)
      await sweep.scan('import, review')
      sweep.done()
    })
  })

  base.describe(`${mode} mode: settings`, () => {
    base.use({ layout: 'small' })
    base('every section of Settings', async ({ page, ownerApi }, info) => {
      base.setTimeout(90_000)
      const sweep = new Sweep(page, info, mode)
      await sweep.prepare()
      await setMode(ownerApi, 'small', mode)
      await app.openDashboard(page)
      for (const tab of app.SETTINGS_TABS) {
        await app.actions.openSettings(page, tab.label)
        await page.waitForLoadState('networkidle')
        await sweep.scan(`settings, ${tab.label}`)
      }
      sweep.done()
    })
  })

  access.describe(`${mode} mode: before the dashboard`, () => {
    access.use({ role: 'visitor', clockMode: 'real' })

    access(
      'setup, the choices after it, recovery, and the server out of reach',
      async ({ page, startFreshServer }, info) => {
        access.setTimeout(90_000)
        const sweep = new Sweep(page, info, mode)
        await sweep.prepare()
        const fresh = await startFreshServer()
        await page.goto(fresh.baseURL)
        const setup = app.ui.screen(page, 'setup')
        await expect(setup).toBeVisible()
        await sweep.scan('setup')
        await setup.getByLabel(app.TEXT.setupCodeField, { exact: true }).fill('WRNG-C0DE-0000-0000-0000')
        await setup.getByLabel(app.TEXT.newPasswordField, { exact: true }).fill('correct horse battery')
        await setup.getByLabel(app.TEXT.repeatPasswordField, { exact: true }).fill('correct horse battery')
        await setup.getByRole('button', { name: app.TEXT.finishSetupButton }).click()
        await expect(app.ui.problem(setup)).toBeVisible()
        await sweep.scan('setup, wrong code')
        await page.reload()
        await app.actions.completeSetup(page, app.readSetupCode(fresh), app.throwawayPassword())
        // A brand-new installation starts with a dark layout whatever the device prefers.
        await sweep.scan('the choices after setup', 'dark')

        const locked = await startFreshServer({ seed: seedClaimedWithoutDatabase })
        await page.goto(locked.baseURL)
        await expect(app.ui.screen(page, 'recovery')).toBeVisible()
        await sweep.scan('recovery needed')

        await page.route('**/api/session', (route) => route.abort('connectionrefused'))
        await page.reload()
        await expect(app.ui.screen(page, 'unreachable')).toBeVisible()
        await sweep.scan('server out of reach')
        sweep.done()
      },
    )

    access(
      'sign-in, a first sign-in, nothing shared, and what a household member sees',
      async ({ page, ownerApi, useLayouts }, info) => {
        access.setTimeout(90_000)
        const sweep = new Sweep(page, info, mode)
        await sweep.prepare()
        const family = { ...layouts.small(), id: 'family', name: 'Family' }
        await useLayouts(family)
        await setMode(ownerApi, 'family', mode)
        await app.removeHouseholdMembers(ownerApi)
        const sam = await app.addHouseholdMember(ownerApi, { name: 'Sam', layouts: [] })

        const screen = await app.actions.openSignIn(page)
        await sweep.scan('sign-in, owner')
        await screen.getByRole('button', { name: app.TEXT.memberChoice }).click()
        await screen.getByLabel(app.TEXT.memberNameField, { exact: true }).fill('Sam')
        await screen.getByLabel(app.TEXT.passwordField, { exact: true }).fill('not the password')
        await app.ui.signInButton(page).click()
        await expect(app.ui.problem(screen)).toBeVisible()
        await sweep.scan('sign-in, refused')
        await screen.getByRole('button', { name: app.TEXT.useCodeInstead }).click()
        await screen.getByLabel(app.TEXT.oneTimeCodeField, { exact: true }).fill(sam.code ?? '')
        await app.ui.signInButton(page).click()
        await expect(app.ui.screen(page, 'change-password')).toBeVisible()
        await sweep.scan('choose your own password')
        await app.actions.chooseOwnPassword(page, app.throwawayPassword())
        await expect(app.ui.screen(page, 'no-layout')).toBeVisible()
        await sweep.scan('nothing shared yet')

        await ownerApi.patch(`/api/viewers/${sam.id}`, { headers: { 'x-focus': '1' }, data: { layouts: ['family'] } })
        await page.getByRole('button', { name: 'Check again' }).click()
        await expect(app.ui.launchers(page).first()).toBeVisible()
        await sweep.scan('dashboard of a household member')
        for (const tab of app.MEMBER_SETTINGS_TABS) {
          await app.actions.openSettings(page, tab.label)
          await page.waitForLoadState('networkidle')
          await sweep.scan(`settings of a household member, ${tab.label}`)
        }
        await app.removeHouseholdMembers(ownerApi)
        sweep.done()
      },
    )
  })

  assistant.describe(`${mode} mode: assistants and sharing`, () => {
    assistant('assistant access, connecting, the credential, a draft and its review', async ({ page, home }, info) => {
      assistant.setTimeout(120_000)
      const sweep = new Sweep(page, info, mode)
      await sweep.prepare()
      await setMode(home.api, 'small', mode)
      await home.open(page)
      const panel = await home.settings(page, 'Assistant access')
      await expect(panel.locator('[data-assistant="off"]')).toBeVisible()
      await sweep.scan('assistant access, off')
      await panel.getByRole('switch', { name: 'Let assistants connect' }).click()
      await expect(panel.locator('[data-assistant="on"]')).toBeVisible()

      await panel.getByRole('button', { name: 'Connect an assistant' }).click()
      const connect = app.ui.dialog(page, 'Connect an assistant')
      await connect.getByLabel('Name', { exact: true }).fill('Laptop, Claude Code')
      await connect.getByRole('checkbox', { name: /Names and groups/ }).check()
      await sweep.scan('connect an assistant')
      await connect.getByRole('button', { name: 'Create the credential' }).click()
      const shown = app.ui.dialog(page, 'Credential created')
      await expect(shown.locator('[data-handover] code').first()).toBeVisible()
      await sweep.scan('credential created')
      await shown.getByRole('button', { name: 'Done' }).click()
      await expect(panel.locator('[data-connection="Laptop, Claude Code"]')).toBeVisible()
      await sweep.scan('assistant access, with a connection')

      const desk = await home.connect('Desk computer', ['status', 'catalog', 'history', 'links', 'propose'])
      const draft = await home.propose(desk, TROUBLESHOOTING)
      await page.goto(home.url + draft.reviewPath)
      const review = app.ui.dialog(page, 'Review a draft layout')
      await expect(review.locator('[data-review="draft"]')).toBeVisible()
      await sweep.scan('review a draft layout')
      await review.getByRole('button', { name: 'Edit the draft' }).click()
      await sweep.scan('review a draft layout, editing')
      await review.getByRole('button', { name: 'Done editing' }).click()
      await review.getByRole('button', { name: 'Create the new layout' }).click()
      await expect(review.locator('[data-approved]')).toBeVisible()
      await sweep.scan('draft approved')
      sweep.done()
    })

    assistant('sharing a layout and adding one from a recipe', async ({ page, home }, info) => {
      assistant.setTimeout(120_000)
      const sweep = new Sweep(page, info, mode)
      await sweep.prepare()
      await setMode(home.api, 'small', mode)
      await home.open(page)
      const panel = await home.settings(page, 'Layouts')
      const section = panel.locator('[data-share-section]')
      await section.getByRole('button', { name: 'Share', exact: true }).click()
      const share = app.ui.dialog(page, 'Share a layout')
      await expect(share).toBeVisible()
      await sweep.scan('share a layout')
      await share.getByRole('button', { name: 'Preview the file' }).click()
      const file = app.ui.dialog(page, 'Check the file before you share it')
      await expect(file.locator('[data-share-file]')).toBeVisible()
      await sweep.scan('share a layout, the file')
      await page.keyboard.press('Escape')
      await expect(file).toBeHidden()

      await section.getByRole('button', { name: 'Add', exact: true }).click()
      const add = app.ui.dialog(page, 'Add from a file or recipe')
      await add.getByRole('radio', { name: /^Troubleshooting/ }).check()
      await sweep.scan('add from a file or recipe')
      await add.getByRole('button', { name: 'Continue' }).click()
      const preview = app.ui.dialog(page, 'Check what will be created')
      await expect(preview.locator('[data-will-create]')).toBeVisible()
      await sweep.scan('add from a recipe, what will be created')
      sweep.done()
    })
  })
}
