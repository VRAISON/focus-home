// Pictures of every access screen at three widths, for people to look at. Not a test of behaviour:
// it only runs when asked for.
//
//   FOCUS_E2E_ACCESS_SHOTS=1 npx playwright test access-screens --project=chromium-desktop
//
// Files go to e2e/screenshots/after/access/<screen>-<width>.png. Everything shown is fictional.
import fs from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { layouts } from '../fixtures/layouts.ts'
import { REPO_ROOT } from '../support/server.ts'
import { settle } from '../support/shots.ts'
import { app, expect, seedClaimedWithoutDatabase, test } from './access-support.ts'

const OUT = path.join(REPO_ROOT, 'e2e/screenshots/after/access')
const SIZES = [
  { width: 390, height: 844 },
  { width: 820, height: 1180 },
  { width: 1440, height: 900 },
]

async function snap(page: Page, name: string, opts: { fullPage?: boolean } = {}) {
  fs.mkdirSync(OUT, { recursive: true })
  for (const size of SIZES) {
    await page.setViewportSize(size)
    await settle(page)
    await page.screenshot({
      path: path.join(OUT, `${name}-${size.width}.png`),
      animations: 'disabled',
      caret: 'hide',
      scale: 'css',
      fullPage: opts.fullPage ?? true,
    })
  }
  await page.setViewportSize(SIZES[2])
}

test.describe('pictures of the access screens', () => {
  test.skip(process.env.FOCUS_E2E_ACCESS_SHOTS !== '1', 'Only when FOCUS_E2E_ACCESS_SHOTS=1.')
  test.skip(({ browserName }) => browserName !== 'chromium', 'One engine is enough for pictures.')
  test.use({ role: 'visitor', clockMode: 'real' })
  test.setTimeout(180_000)

  test('first run: setup, a wrong code, the choices', async ({ page, startFreshServer }) => {
    const fresh = await startFreshServer()
    await page.goto(fresh.baseURL)
    const setup = app.ui.screen(page, 'setup')
    await expect(setup).toBeVisible()
    await snap(page, 'setup')

    await setup.getByLabel(app.TEXT.setupCodeField, { exact: true }).fill('WRNG-C0DE-0000-0000-0000')
    await setup.getByLabel(app.TEXT.newPasswordField, { exact: true }).fill('correct horse battery')
    await setup.getByLabel(app.TEXT.repeatPasswordField, { exact: true }).fill('correct horse battery')
    await setup.getByRole('button', { name: app.TEXT.finishSetupButton }).click()
    await expect(app.ui.problem(setup)).toBeVisible()
    await snap(page, 'setup-wrong-code')

    await page.route('**/api/setup', (route) =>
      route.fulfill({
        status: 429,
        json: { error: 'Too many attempts. Try again in 4 minutes.', code: 'too_many_attempts', retryAfter: 240 },
      }),
    )
    await setup.getByRole('button', { name: app.TEXT.finishSetupButton }).click()
    await expect(setup.getByText('Too many attempts').first()).toBeVisible()
    await snap(page, 'setup-too-many-attempts')
    await page.unroute('**/api/setup')
    await page.reload()

    await app.actions.completeSetup(page, app.readSetupCode(fresh), app.throwawayPassword())
    await snap(page, 'choices-after-setup')
  })

  test('setup when the server insists on https', async ({ page, startFreshServer }) => {
    const fresh = await startFreshServer({ env: { FOCUS_INSECURE_LOCAL: '0' } })
    await page.goto(fresh.baseURL)
    await expect(app.ui.screen(page, 'setup').getByText('Signing in needs a secure connection')).toBeVisible()
    await snap(page, 'setup-needs-https')
  })

  test('recovery needed', async ({ page, startFreshServer }) => {
    const fresh = await startFreshServer({ seed: seedClaimedWithoutDatabase })
    await page.goto(fresh.baseURL)
    await expect(app.ui.screen(page, 'recovery')).toBeVisible()
    await snap(page, 'recovery')
  })

  test('sign-in, its refusals, and the server out of reach', async ({ page }) => {
    const screen = await app.actions.openSignIn(page)
    await snap(page, 'sign-in-owner')

    await screen.getByRole('button', { name: app.TEXT.memberChoice }).click()
    await screen.getByLabel(app.TEXT.memberNameField, { exact: true }).fill('Sam')
    await screen.getByRole('button', { name: app.TEXT.useCodeInstead }).click()
    await screen.getByLabel(app.TEXT.oneTimeCodeField, { exact: true }).fill('7K2M-Q9XD-4HTP')
    await snap(page, 'sign-in-household-code')

    await screen.getByRole('button', { name: 'Use my password instead' }).click()
    await screen.getByLabel(app.TEXT.passwordField, { exact: true }).fill('not the password')
    await app.ui.signInButton(page).click()
    await expect(app.ui.problem(screen)).toBeVisible()
    await snap(page, 'sign-in-refused')

    await page.route('**/api/login', (route) =>
      route.fulfill({
        status: 429,
        json: { error: 'Too many attempts. Try again in 58 seconds.', code: 'too_many_attempts', retryAfter: 58 },
      }),
    )
    await screen.getByLabel(app.TEXT.passwordField, { exact: true }).fill('not the password')
    await app.ui.signInButton(page).click()
    await expect(screen.getByText('Too many attempts').first()).toBeVisible()
    await snap(page, 'sign-in-too-many-attempts')
    await page.unroute('**/api/login')

    await screen.getByText('Forgot the password?').click()
    await snap(page, 'sign-in-forgot-password')

    await page.route('**/api/session', (route) => route.abort('connectionrefused'))
    await page.reload()
    await expect(app.ui.screen(page, 'unreachable')).toBeVisible()
    await snap(page, 'server-unreachable')
  })

  test('a household member: first sign-in, nothing shared, the dashboard, their settings', async ({
    page,
    ownerApi,
    useLayouts,
  }) => {
    const family = { ...layouts.small(), id: 'family', name: 'Family' }
    await useLayouts('demo', family)
    await app.removeHouseholdMembers(ownerApi)
    const sam = await app.addHouseholdMember(ownerApi, { name: 'Sam', layouts: [] })

    await app.actions.openSignIn(page)
    await app.actions.signInAsMember(page, 'Sam', { code: sam.code! })
    await expect(app.ui.screen(page, 'change-password')).toBeVisible()
    await snap(page, 'choose-own-password')

    await app.actions.chooseOwnPassword(page, app.throwawayPassword())
    await expect(app.ui.screen(page, 'no-layout')).toBeVisible()
    await snap(page, 'nothing-shared-yet')

    await ownerApi.patch(`/api/viewers/${sam.id}`, { headers: { 'x-focus': '1' }, data: { layouts: ['family'] } })
    await page.getByRole('button', { name: 'Check again' }).click()
    await expect(app.ui.launchers(page).first()).toBeVisible()
    await snap(page, 'household-member-dashboard')

    const panel = await app.actions.openSettings(page, 'Appearance')
    await snap(page, 'household-member-appearance', { fullPage: false })
    await app.ui.settingsTab(page, 'Security').click()
    await expect(panel.getByText('Signed-in devices').first()).toBeVisible()
    await expect(panel.getByRole('list', { name: 'Signed-in devices' })).toBeVisible()
    await snap(page, 'household-member-security', { fullPage: false })
    await app.removeHouseholdMembers(ownerApi)
  })

  test('the owner: security and household access', async ({ page, context, owner, ownerApi, useLayouts }) => {
    const family = { ...layouts.small(), id: 'family', name: 'Family' }
    await useLayouts('demo', family)
    await app.removeHouseholdMembers(ownerApi)
    await app.signIn(context, owner)
    await app.openDashboard(page)

    const panel = await app.actions.openSettings(page, 'Security')
    await expect(panel.getByRole('list', { name: 'Signed-in devices' })).toBeVisible()
    await expect(panel.getByRole('list', { name: 'Recent security events' })).toBeVisible()
    await snap(page, 'owner-security', { fullPage: false })
    await panel.getByText('If you are locked out').scrollIntoViewIfNeeded()
    await snap(page, 'owner-security-lower', { fullPage: false })

    await app.ui.settingsTab(page, 'Household access').click()
    await expect(panel.getByText('Nobody else can open this dashboard')).toBeVisible()
    await snap(page, 'household-empty', { fullPage: false })

    await panel.getByRole('button', { name: 'Add a person' }).click()
    const form = panel.getByRole('form', { name: 'Add a person' })
    await form.getByLabel('Name').fill('Sam')
    await form.getByLabel('Family').check()
    await form.scrollIntoViewIfNeeded()
    await snap(page, 'household-add-person', { fullPage: false })
    await form.getByRole('button', { name: 'Add person' }).click()
    await expect(panel.getByText('One-time code for Sam')).toBeVisible()
    await panel.getByText('One-time code for Sam').scrollIntoViewIfNeeded()
    await snap(page, 'household-code-shown-once', { fullPage: false })
    await panel.getByRole('button', { name: 'Done' }).click()

    await app.addHouseholdMember(ownerApi, {
      name: 'Grandma Ines',
      layouts: ['family', 'fixture-demo'],
      showMetrics: true,
      password: app.throwawayPassword(),
    })
    const robin = await app.addHouseholdMember(ownerApi, { name: 'Robin (tablet in the kitchen)', layouts: ['family'] })
    await ownerApi.patch(`/api/viewers/${robin.id}`, { headers: { 'x-focus': '1' }, data: { disabled: true } })
    await app.ui.settingsTab(page, 'Security').click()
    await app.ui.settingsTab(page, 'Household access').click()
    await expect(panel.getByRole('list', { name: 'People with household access' })).toBeVisible()
    await panel.getByRole('heading', { name: 'People' }).scrollIntoViewIfNeeded()
    await snap(page, 'household-people', { fullPage: false })
    await app.removeHouseholdMembers(ownerApi)
  })
})
