// First-run setup and sign-in: what a person meets before the dashboard.
import type { Page } from '@playwright/test'
import {
  app,
  expect,
  fitsWidth,
  lowContrast,
  seedClaimedWithoutDatabase,
  seriousFindings,
  smallTargets,
  test,
} from './access-support.ts'

// The countdowns on these screens follow the real clock.
test.use({ role: 'visitor', clockMode: 'real' })

const GOOD_PASSWORD = 'four unrelated calm words'
/**
 * How long to wait for the answer to a setup or a sign-in. The server hashes every password at a
 * deliberately high cost (scrypt, about 64 MiB each); with seven browsers at work on a busy machine
 * one answer has taken more than the usual five seconds.
 */
const SLOW_SERVER = 15_000

/** Every request the page makes to the server's API, as "METHOD /path". */
function watchApi(page: Page): string[] {
  const seen: string[] = []
  page.on('request', (r) => {
    const url = new URL(r.url())
    if (url.pathname.startsWith('/api/')) seen.push(`${r.method()} ${url.pathname}`)
  })
  return seen
}

test.describe('first-run setup', () => {
  test('a fresh install asks for the setup code, then offers three ways to start', async ({
    page,
    startFreshServer,
  }) => {
    const fresh = await startFreshServer()
    const asked = watchApi(page)
    await page.goto(fresh.baseURL)

    const setup = app.ui.screen(page, 'setup')
    await expect(setup.getByRole('heading', { level: 1 })).toHaveText('Set up FOCUS Home')
    await expect(setup.getByText('docker exec <container> focus-admin setup-token')).toBeVisible()
    await expect(setup.getByText('At least 10 characters.', { exact: false })).toBeVisible()
    // Nothing about the dashboard is asked for before there is an owner.
    expect(asked.filter((a) => a !== 'GET /api/session')).toEqual([])

    // The code is accepted however it is typed: lower case, spaces for dashes.
    const code = app.readSetupCode(fresh)
    const welcome = await app.actions.completeSetup(
      page,
      `  ${code.toLowerCase().replaceAll('-', ' ')} `,
      GOOD_PASSWORD,
    )
    await expect(welcome.getByRole('heading', { level: 1 })).toHaveText('You are the owner. How do you want to start?')
    await expect(welcome.getByRole('button', { name: /^Start empty/ })).toBeVisible()
    await expect(welcome.getByRole('button', { name: /^Explore the example/ })).toContainText('Example data')
    await expect(welcome.getByRole('button', { name: /^Import/ })).toBeVisible()
    await expect(welcome.getByText('focus-admin backup')).toBeVisible()

    await welcome.getByRole('button', { name: /^Start empty/ }).click()
    await expect(app.ui.searchInput(page)).toBeVisible()
    await expect(app.ui.launchers(page)).toHaveCount(0)
    await expect(app.ui.editButton(page)).toBeVisible()

    // The choices stay reachable from Settings.
    const panel = await app.actions.openSettings(page, 'Layouts')
    await panel.getByRole('button', { name: 'Show the choices' }).click()
    await expect(app.ui.screen(page, 'welcome').getByRole('heading', { level: 1 })).toHaveText('Ways to start')
    await app.ui
      .screen(page, 'welcome')
      .getByRole('button', { name: /^Explore the example/ })
      .click()
    await expect(app.ui.launchers(page).first()).toBeVisible()
    await expect(page.getByText('Example layout: statuses and numbers are examples')).toBeVisible()
  })

  test('a wrong code is refused with a plain reason, and nothing is claimed', async ({ page, startFreshServer }) => {
    const fresh = await startFreshServer()
    await page.goto(fresh.baseURL)
    const setup = app.ui.screen(page, 'setup')
    await setup.getByLabel(app.TEXT.setupCodeField, { exact: true }).fill('AAAA-BBBB-CCCC-DDDD-EEEE')
    await setup.getByLabel(app.TEXT.newPasswordField, { exact: true }).fill(GOOD_PASSWORD)
    await setup.getByLabel(app.TEXT.repeatPasswordField, { exact: true }).fill(GOOD_PASSWORD)
    await setup.getByRole('button', { name: app.TEXT.finishSetupButton }).click()

    await expect(app.ui.problem(setup)).toContainText('That setup code is not right, or it has expired.')
    await expect(setup.getByLabel(app.TEXT.setupCodeField, { exact: true })).toHaveAttribute('aria-invalid', 'true')
    await expect(setup).toBeVisible()
    const session = await (await page.request.get(`${fresh.baseURL}/api/session`)).json()
    expect(session).toMatchObject({ state: 'setup', claimed: false, role: null })
  })

  test('mistakes are caught before anything is sent: short password, passwords that differ', async ({
    page,
    startFreshServer,
  }) => {
    const fresh = await startFreshServer()
    const asked = watchApi(page)
    await page.goto(fresh.baseURL)
    const setup = app.ui.screen(page, 'setup')
    await setup.getByLabel(app.TEXT.setupCodeField, { exact: true }).fill(app.readSetupCode(fresh))
    await setup.getByLabel(app.TEXT.newPasswordField, { exact: true }).fill('short')
    await setup.getByLabel(app.TEXT.repeatPasswordField, { exact: true }).fill('short')
    await setup.getByRole('button', { name: app.TEXT.finishSetupButton }).click()
    await expect(app.ui.problem(setup)).toContainText('at least 10 characters')

    await setup.getByLabel(app.TEXT.newPasswordField, { exact: true }).fill(GOOD_PASSWORD)
    await setup.getByLabel(app.TEXT.repeatPasswordField, { exact: true }).fill(`${GOOD_PASSWORD}!`)
    await setup.getByRole('button', { name: app.TEXT.finishSetupButton }).click()
    await expect(app.ui.problem(setup)).toContainText('The two passwords are not the same.')
    expect(asked.filter((a) => a.startsWith('POST'))).toEqual([])
  })

  test('too many attempts shows a countdown and holds the button until it ends', async ({ page, startFreshServer }) => {
    const fresh = await startFreshServer()
    await page.goto(fresh.baseURL)
    await page.route('**/api/setup', (route) =>
      route.fulfill({ status: 429, json: { error: 'Too many attempts.', code: 'too_many_attempts', retryAfter: 3 } }),
    )
    const setup = app.ui.screen(page, 'setup')
    await setup.getByLabel(app.TEXT.setupCodeField, { exact: true }).fill('AAAA-BBBB-CCCC-DDDD-EEEE')
    await setup.getByLabel(app.TEXT.newPasswordField, { exact: true }).fill(GOOD_PASSWORD)
    await setup.getByLabel(app.TEXT.repeatPasswordField, { exact: true }).fill(GOOD_PASSWORD)
    const finish = setup.getByRole('button', { name: app.TEXT.finishSetupButton })
    await finish.click()
    await expect(setup.getByText(/Too many attempts\. You can try again in 0:0[123]/)).toBeVisible()
    await expect(finish).toBeDisabled()
    await expect(finish).toBeEnabled({ timeout: 8000 })
    await expect(setup.getByText(/You can try again in/)).toHaveCount(0)
  })

  test('over plain http on a server that wants https, setup explains what to do before asking for anything', async ({
    page,
    startFreshServer,
  }) => {
    const fresh = await startFreshServer({ env: { FOCUS_INSECURE_LOCAL: '0' } })
    await page.goto(fresh.baseURL)
    const setup = app.ui.screen(page, 'setup')
    await expect(setup.getByText('Signing in needs a secure connection (https)')).toBeVisible()
    await expect(setup.getByText('FOCUS_INSECURE_LOCAL=1')).toBeVisible()
    await expect(setup.getByLabel(app.TEXT.newPasswordField, { exact: true })).toHaveCount(0)
    await expect(setup.getByRole('button', { name: app.TEXT.finishSetupButton })).toHaveCount(0)
    expect(await seriousFindings(page)).toEqual([])
  })

  test('an installation that lost its database says so, with the steps, and offers no setup', async ({
    page,
    startFreshServer,
  }) => {
    const fresh = await startFreshServer({ seed: seedClaimedWithoutDatabase })
    await page.goto(fresh.baseURL)
    const recovery = app.ui.screen(page, 'recovery')
    await expect(recovery.getByRole('heading', { level: 1 })).toHaveText('FOCUS Home needs repair on the server')
    await expect(recovery.getByRole('listitem').first()).toBeVisible()
    await expect(app.ui.screen(page, 'setup')).toHaveCount(0)
    await expect(recovery.getByRole('button', { name: 'Check again' })).toBeVisible()
    expect(await seriousFindings(page)).toEqual([])
    expect(await lowContrast(recovery)).toEqual([])
  })

  test('setup can be finished with the keyboard alone', async ({ page, startFreshServer, browserName }) => {
    const fresh = await startFreshServer()
    await page.goto(fresh.baseURL)
    const setup = app.ui.screen(page, 'setup')
    await expect(setup).toBeVisible()
    // WebKit on a Mac only tabs to buttons with Option held; fields are reached either way.
    const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab'
    const tabTo = async (label: string) => {
      for (let i = 0; i < 12; i++) {
        await page.keyboard.press(tab)
        const name = await page.evaluate(() => {
          const el = document.activeElement as HTMLElement | null
          if (!el) return ''
          const labelled = el.id ? document.querySelector(`label[for="${el.id}"]`)?.textContent : ''
          return (el.getAttribute('aria-label') ?? labelled ?? el.textContent ?? '').trim()
        })
        if (name === label) return
      }
      throw new Error(`Tab never reached "${label}".`)
    }
    await tabTo(app.TEXT.setupCodeField)
    // Whatever has the keyboard shows it.
    const ring = await page.evaluate(() => {
      const s = getComputedStyle(document.activeElement as Element)
      return {
        outline: s.outlineStyle !== 'none' && Number.parseFloat(s.outlineWidth) > 0,
        shadow: s.boxShadow !== 'none',
      }
    })
    expect(ring.outline || ring.shadow).toBe(true)
    await page.keyboard.type(app.readSetupCode(fresh))
    await tabTo(app.TEXT.newPasswordField)
    await page.keyboard.type(GOOD_PASSWORD)
    await tabTo(app.TEXT.repeatPasswordField)
    await page.keyboard.type(GOOD_PASSWORD)
    await page.keyboard.press('Enter')

    const welcome = app.ui.screen(page, 'welcome')
    await expect(welcome).toBeVisible({ timeout: SLOW_SERVER })
    // The new screen's heading takes the keyboard, so the next Tab lands on the first choice.
    await expect(welcome.getByRole('heading', { level: 1 })).toBeFocused()
    await page.keyboard.press(tab)
    await expect(welcome.getByRole('button', { name: /^Start empty/ })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(app.ui.searchInput(page)).toBeVisible({ timeout: SLOW_SERVER })
  })

  test('setup and the choices: no serious accessibility findings, readable contrast, and they fit a phone', async ({
    page,
    startFreshServer,
  }) => {
    const fresh = await startFreshServer()
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(fresh.baseURL)
    const setup = app.ui.screen(page, 'setup')
    await expect(setup).toBeVisible()
    expect(await seriousFindings(page)).toEqual([])
    expect(await lowContrast(setup)).toEqual([])
    expect(await fitsWidth(page)).toBe(true)
    expect(await smallTargets(setup, 44)).toEqual([])

    // With a refusal showing.
    await setup.getByLabel(app.TEXT.setupCodeField, { exact: true }).fill('AAAA-BBBB-CCCC-DDDD-EEEE')
    await setup.getByLabel(app.TEXT.newPasswordField, { exact: true }).fill(GOOD_PASSWORD)
    await setup.getByLabel(app.TEXT.repeatPasswordField, { exact: true }).fill(GOOD_PASSWORD)
    await setup.getByRole('button', { name: app.TEXT.finishSetupButton }).click()
    await expect(app.ui.problem(setup)).toBeVisible()
    expect(await seriousFindings(page)).toEqual([])
    expect(await lowContrast(setup)).toEqual([])
    // The refusal is words and a mark, not colour alone.
    await expect(app.ui.problem(setup).locator('svg')).toBeVisible()

    const welcome = await app.actions.completeSetup(page, app.readSetupCode(fresh), GOOD_PASSWORD)
    expect(await seriousFindings(page)).toEqual([])
    expect(await lowContrast(welcome)).toEqual([])
    expect(await fitsWidth(page)).toBe(true)
    expect(await smallTargets(welcome, 44)).toEqual([])

    // The same page at twice the size (a 1280 window zoomed to 200% lays out like a 640 one).
    await page.setViewportSize({ width: 640, height: 400 })
    expect(await fitsWidth(page)).toBe(true)
    await expect(welcome.getByRole('button', { name: /^Import/ })).toBeVisible()
  })
})

test.describe('sign-in', () => {
  test('nothing about the dashboard is asked for before sign-in, and the owner signs out and in again', async ({
    page,
    owner,
  }) => {
    const asked = watchApi(page)
    const screen = await app.actions.openSignIn(page)
    await expect(screen.getByRole('heading', { level: 1 })).toHaveText('Sign in')
    expect(asked.filter((a) => a !== 'GET /api/session')).toEqual([])
    const refused = await page.request.get('/api/state')
    expect(refused.status()).toBe(401)

    await app.actions.signInAsOwner(page, owner.password)
    await expect(app.ui.launchers(page).first()).toBeVisible()
    await expect(app.ui.editButton(page)).toBeVisible()

    await app.actions.signOutFromSettings(page)
    await expect(app.ui.screen(page, 'sign-in').getByText('You are signed out.')).toBeVisible()
    await expect(app.ui.launchers(page)).toHaveCount(0)
    // Nothing of the signed-out person stays behind in this browser.
    const kept = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('focus')))
    expect(kept.filter((k) => !['focus.look', 'focus.signin'].includes(k) && !k.startsWith('focus.device.'))).toEqual(
      [],
    )
    expect((await page.request.get('/api/state')).status()).toBe(401)

    await app.actions.signInAsOwner(page, owner.password)
    await expect(app.ui.launchers(page).first()).toBeVisible({ timeout: SLOW_SERVER })
  })

  test('a refusal never says which part was wrong', async ({ page, ownerApi }) => {
    await app.removeHouseholdMembers(ownerApi)
    const sam = await app.addHouseholdMember(ownerApi, { name: 'Sam', layouts: [], password: app.throwawayPassword() })
    const screen = await app.actions.openSignIn(page)
    const message = async () => (await app.ui.problem(screen).innerText()).trim()

    // A person who exists with the wrong password, and a person who does not exist.
    await app.actions.signInAsMember(page, sam.name, { password: 'not the password' })
    await expect(app.ui.problem(screen)).toBeVisible()
    const known = await message()
    await screen.getByLabel(app.TEXT.memberNameField, { exact: true }).fill('Nobody By This Name')
    await screen.getByLabel(app.TEXT.passwordField, { exact: true }).fill('not the password')
    await app.ui.signInButton(page).click()
    await expect(screen.getByLabel(app.TEXT.passwordField, { exact: true })).toHaveValue('', { timeout: SLOW_SERVER })
    const unknown = await message()

    expect(known).toBe('That did not match. Check what you typed and try again.')
    expect(unknown).toBe(known)
    expect(known).not.toMatch(/name|password|code|account/i)
    await app.removeHouseholdMembers(ownerApi)
  })

  test('a lockout shows a countdown and the form comes back by itself', async ({ page }) => {
    const screen = await app.actions.openSignIn(page)
    await page.route('**/api/login', (route) =>
      route.fulfill({ status: 429, json: { error: 'Too many attempts.', code: 'too_many_attempts', retryAfter: 3 } }),
    )
    await screen.getByLabel(app.TEXT.passwordField, { exact: true }).fill('anything at all')
    await app.ui.signInButton(page).click()
    await expect(screen.getByText(/Too many attempts\. You can try again in 0:0[123]/)).toBeVisible()
    await expect(app.ui.signInButton(page)).toBeDisabled()
    await expect(app.ui.signInButton(page)).toBeEnabled({ timeout: 8000 })
  })

  test('the form is one a password manager understands', async ({ page }) => {
    const screen = await app.actions.openSignIn(page)
    const password = screen.getByLabel(app.TEXT.passwordField, { exact: true })
    await expect(password).toHaveAttribute('type', 'password')
    await expect(password).toHaveAttribute('autocomplete', 'current-password')
    await expect(password).toHaveAttribute('name', 'password')
    // The owner has no name to type, but a password manager still gets one to file the password under.
    await expect(screen.locator('form input[autocomplete="username"]')).toHaveCount(1)
    await screen.getByRole('button', { name: app.TEXT.memberChoice }).click()
    const name = screen.getByLabel(app.TEXT.memberNameField, { exact: true })
    await expect(name).toHaveAttribute('autocomplete', 'username')
    await screen.getByRole('button', { name: app.TEXT.useCodeInstead }).click()
    await expect(screen.getByLabel(app.TEXT.oneTimeCodeField, { exact: true })).toHaveAttribute(
      'autocomplete',
      'one-time-code',
    )
  })

  test('sign-in works with the keyboard alone', async ({ page, owner, browserName }) => {
    const screen = await app.actions.openSignIn(page)
    const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab'
    await expect(screen.getByRole('heading', { level: 1 })).toBeFocused()
    await page.keyboard.press(tab)
    await expect(screen.getByRole('button', { name: app.TEXT.ownerChoice, exact: true })).toBeFocused()
    await page.keyboard.press(tab)
    await page.keyboard.press(tab)
    await expect(screen.getByLabel(app.TEXT.passwordField, { exact: true })).toBeFocused()
    await page.keyboard.type(owner.password)
    await page.keyboard.press('Enter')
    await expect(app.ui.searchInput(page)).toBeVisible()
  })

  test('sign-in: no serious accessibility findings, readable contrast, fits a phone, and respects reduced motion', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.setViewportSize({ width: 390, height: 844 })
    const screen = await app.actions.openSignIn(page)
    for (const choice of [app.TEXT.ownerChoice, app.TEXT.memberChoice]) {
      await screen.getByRole('button', { name: choice, exact: true }).click()
      expect(await seriousFindings(page)).toEqual([])
      expect(await lowContrast(screen)).toEqual([])
      expect(await fitsWidth(page)).toBe(true)
      expect(await smallTargets(screen, 44)).toEqual([])
    }
    // Which choice is on is said in words to assistive technology, not only by shading.
    await expect(screen.getByRole('button', { name: app.TEXT.memberChoice, exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await screen.getByText('Forgot the password?').click()
    expect(await seriousFindings(page)).toEqual([])
    expect(await lowContrast(screen)).toEqual([])
    // Nothing on the screen is still moving.
    const moving = await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length)
    expect(moving).toBe(0)
    await page.setViewportSize({ width: 640, height: 400 })
    expect(await fitsWidth(page)).toBe(true)
  })

  test('a first sign-in with a one-time code must choose a password before anything is shown', async ({
    page,
    ownerApi,
    useLayouts,
  }) => {
    await useLayouts('small')
    await app.removeHouseholdMembers(ownerApi)
    const sam = await app.addHouseholdMember(ownerApi, { name: 'Sam', layouts: ['small'] })
    const asked = watchApi(page)
    await app.actions.openSignIn(page)
    // The code is typed the way people type: lower case, spaces.
    await app.actions.signInAsMember(page, 'sam', { code: sam.code!.toLowerCase().replaceAll('-', ' ') })

    const change = app.ui.screen(page, 'change-password')
    await expect(change.getByRole('heading', { level: 1 })).toHaveText('Choose your own password')
    expect(asked.some((a) => a === 'GET /api/state')).toBe(false)
    expect((await page.request.get('/api/state')).status()).toBe(403)
    expect(await seriousFindings(page)).toEqual([])
    expect(await lowContrast(change)).toEqual([])

    const own = app.throwawayPassword()
    await app.actions.chooseOwnPassword(page, own)
    await expect(app.ui.launchers(page).first()).toBeVisible()

    // The code is used up; the new password is what works now.
    await app.actions.signOutFromSettings(page)
    await app.actions.signInAsMember(page, 'Sam', { code: sam.code! })
    await expect(app.ui.problem(app.ui.screen(page, 'sign-in'))).toBeVisible()
    await page.getByRole('button', { name: 'Use my password instead' }).click()
    await page.getByLabel(app.TEXT.passwordField, { exact: true }).fill(own)
    await app.ui.signInButton(page).click()
    await expect(app.ui.launchers(page).first()).toBeVisible()
    await app.removeHouseholdMembers(ownerApi)
  })
})
