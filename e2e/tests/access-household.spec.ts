// Household access: what a member sees, what the owner controls, and the Security section for both.
import { layouts } from '../fixtures/layouts.ts'
import { app, expect, fitsWidth, lowContrast, seriousFindings, smallTargets, test } from './access-support.ts'

test.use({ clockMode: 'real' })

const family = () => ({ ...layouts.small(), id: 'family', name: 'Family' })
const CHANGE = { 'x-focus': '1' }

test.describe('a household member', () => {
  test.use({ role: 'visitor' })

  test('sees only the layouts chosen for them, with nothing to edit', async ({
    page,
    context,
    ownerApi,
    useLayouts,
  }) => {
    await useLayouts('demo', family())
    await app.removeHouseholdMembers(ownerApi)
    const sam = await app.addHouseholdMember(ownerApi, {
      name: 'Sam',
      layouts: ['family'],
      password: app.throwawayPassword(),
    })
    await app.signInMember(context, sam)
    await app.openDashboard(page)

    // Their layout, and no way to another one.
    await expect(app.ui.launcher(page, 'Router')).toBeVisible()
    await expect(page.locator('footer')).toContainText('Family')
    await expect(page.locator('footer select')).toHaveCount(0)
    await expect(page.getByText('Example household')).toHaveCount(0)
    const state = await (await page.request.get('/api/state')).json()
    expect(state.profiles.map((p: { id: string }) => p.id)).toEqual(['family'])
    // Asking for another layout by name gets them their own, never the other one.
    const other = await page.request.get('/api/state?profile=fixture-demo')
    if (other.ok()) expect((await other.json()).profile.id).toBe('family')

    // No edit controls anywhere, including by keyboard shortcut and the menu on a launcher.
    await expect(app.ui.editButton(page)).toHaveCount(0)
    await page.keyboard.press('e')
    await expect(page.getByRole('button', { name: /^Edit /, exact: false })).toHaveCount(0)
    await expect(page.getByRole('button', { name: /favorites: /i })).toHaveCount(0)
    await app.ui.launcher(page, 'Router').click({ button: 'right' })
    const menu = app.ui.contextMenu(page)
    await expect(menu).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: /edit|delete|remove|favorite|hide|move/i })).toHaveCount(0)
    await page.keyboard.press('Escape')

    // System figures stay hidden unless the owner allows them, and are not even asked for.
    await expect(app.ui.infrastructure(page)).toHaveCount(0)

    // Settings hold only their own look on this device and their own sign-in.
    const panel = await app.actions.openSettings(page, 'Appearance')
    await expect(panel.locator('nav button')).toHaveText(app.MEMBER_SETTINGS_TABS.map((t) => t.label))
    expect(await seriousFindings(page)).toEqual([])
    await app.ui.settingsTab(page, 'Security').click()
    await expect(panel.getByText('You cannot change them.', { exact: false })).toBeVisible()
    await expect(panel.getByRole('list', { name: 'Signed-in devices' })).toBeVisible()
    await expect(panel.getByRole('list', { name: 'Recent security events' })).toHaveCount(0)
    expect(await seriousFindings(page)).toEqual([])
    expect(await lowContrast(panel)).toEqual([])

    // The server refuses changes whatever the page shows.
    const change = await page.request.put('/api/profiles/family', { headers: CHANGE, data: { name: 'Mine now' } })
    expect([403, 404, 405]).toContain(change.status())
    expect((await page.request.get('/api/viewers')).status()).toBe(403)
    await app.removeHouseholdMembers(ownerApi)
  })

  test('changes to how the dashboard looks stay on their device', async ({ page, context, ownerApi, useLayouts }) => {
    await useLayouts(family())
    await app.removeHouseholdMembers(ownerApi)
    const sam = await app.addHouseholdMember(ownerApi, {
      name: 'Sam',
      layouts: ['family'],
      password: app.throwawayPassword(),
    })
    await app.signInMember(context, sam)
    await app.openDashboard(page)
    const before = await (await ownerApi.get('/api/state?profile=family')).json()

    const panel = await app.actions.openSettings(page, 'Appearance')
    await panel.getByRole('button', { name: 'Light', exact: true }).click()
    await expect(page.locator('html')).toHaveAttribute('data-mode', 'light')
    await page.reload()
    await expect(app.ui.launchers(page).first()).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('data-mode', 'light')

    const after = await (await ownerApi.get('/api/state?profile=family')).json()
    expect(after.profile.settings).toEqual(before.profile.settings)
    await app.removeHouseholdMembers(ownerApi)
  })

  test('with nothing shared yet, they are told so instead of seeing an error', async ({ page, context, ownerApi }) => {
    await app.removeHouseholdMembers(ownerApi)
    const sam = await app.addHouseholdMember(ownerApi, { name: 'Sam', layouts: [], password: app.throwawayPassword() })
    await app.signInMember(context, sam)
    await page.goto('/')
    const screen = app.ui.screen(page, 'no-layout')
    await expect(screen.getByRole('heading', { level: 1 })).toHaveText('Nothing has been shared with you yet')
    expect(await seriousFindings(page)).toEqual([])
    expect(await lowContrast(screen)).toEqual([])
    await page.setViewportSize({ width: 390, height: 844 })
    expect(await fitsWidth(page)).toBe(true)
    expect(await smallTargets(screen, 44)).toEqual([])
    await app.removeHouseholdMembers(ownerApi)
  })

  test('when the owner ends their session from another device, they are returned to sign-in', async ({
    page,
    context,
    ownerApi,
    useLayouts,
  }) => {
    await useLayouts(family())
    await app.removeHouseholdMembers(ownerApi)
    const sam = await app.addHouseholdMember(ownerApi, {
      name: 'Sam',
      layouts: ['family'],
      password: app.throwawayPassword(),
    })
    await app.signInMember(context, sam)
    await app.openDashboard(page)

    const ended = await ownerApi.post(`/api/viewers/${sam.id}/revoke`, { headers: CHANGE, data: {} })
    expect(ended.ok()).toBe(true)
    // The page finds out the next time it asks the server anything; coming back to the tab does that.
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    const screen = app.ui.screen(page, 'sign-in')
    await expect(screen).toBeVisible({ timeout: 40_000 })
    await expect(screen.getByText('Your sign-in has ended.', { exact: false })).toBeVisible()
    await expect(app.ui.launchers(page)).toHaveCount(0)
    // It is still the same page: no reload, same address.
    expect(new URL(page.url()).pathname).toBe('/')
    const kept = await page.evaluate(() => localStorage.getItem('focus.state'))
    expect(kept).toBeNull()
    await app.removeHouseholdMembers(ownerApi)
  })
})

test.describe('the owner', () => {
  test('starts with nobody else allowed, adds a person with a one-time code shown once, and controls them', async ({
    page,
    browser,
    owner,
    ownerApi,
    useLayouts,
    server,
  }) => {
    await useLayouts('demo', family())
    await app.removeHouseholdMembers(ownerApi)
    await app.openDashboard(page)
    const panel = await app.actions.openSettings(page, 'Household access')
    await expect(panel.getByText('Nobody else can open this dashboard')).toBeVisible()
    expect(await seriousFindings(page)).toEqual([])
    expect(await lowContrast(panel)).toEqual([])

    await panel.getByRole('button', { name: 'Add a person' }).click()
    const form = panel.getByRole('form', { name: 'Add a person' })
    await form.getByLabel('Name').fill('Sam')
    await form.getByLabel('Family').check()
    expect(await seriousFindings(page)).toEqual([])
    await form.getByRole('button', { name: 'Add person' }).click()

    const handover = panel.locator('[data-handover]')
    await expect(handover).toContainText('One-time code for Sam')
    const code = (await handover.locator('.copy-line code, .copy-line .num').first().innerText()).trim()
    expect(code).toMatch(/^[A-Z0-9]{4}(-[A-Z0-9]{4})+$/)
    expect(await seriousFindings(page)).toEqual([])
    expect(await lowContrast(panel)).toEqual([])
    await handover.getByRole('button', { name: 'Done' }).click()
    await expect(panel.getByText(code)).toHaveCount(0)

    const person = panel.locator('li[data-person="Sam"]')
    await expect(person).toContainText('Family')
    await expect(person).toContainText('Waiting')
    await expect(person).not.toContainText('Example household')

    // Sam signs in on another device with that code.
    const other = await browser.newContext({ baseURL: server.baseURL })
    const samPage = await other.newPage()
    await samPage.goto('/')
    await app.actions.signInAsMember(samPage, 'Sam', { code })
    await app.actions.chooseOwnPassword(samPage, app.throwawayPassword())
    await expect(app.ui.launcher(samPage, 'Router')).toBeVisible()

    // Switching Sam off signs them out; the state is said in words.
    await person.getByRole('button', { name: 'Switch off' }).click()
    await expect(person).toContainText('Switched off')
    await samPage.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await expect(app.ui.screen(samPage, 'sign-in')).toBeVisible({ timeout: 40_000 })
    await other.close()

    // Removing takes two steps.
    await person.getByRole('button', { name: 'Remove Sam', exact: true }).click()
    await expect(panel.locator('li[data-person="Sam"]')).toHaveCount(1)
    await person.getByRole('button', { name: 'Yes, remove Sam' }).click()
    await expect(panel.locator('li[data-person="Sam"]')).toHaveCount(0)
    await expect(panel.getByText('Nobody else can open this dashboard')).toBeVisible()
    void owner
  })

  test('Security lists devices, signs another one out, and shows recent events and the connection', async ({
    page,
    browser,
    owner,
    server,
  }) => {
    // A second device of the owner's, signed in on its own (not the session the tests share).
    const other = await browser.newContext({ baseURL: server.baseURL })
    await app.signInApi(other.request, owner)
    const otherPage = await other.newPage()
    await app.openDashboard(otherPage, { waitForApps: false })

    await app.openDashboard(page, { waitForApps: false })
    const panel = await app.actions.openSettings(page, 'Security')
    const devices = panel.getByRole('list', { name: 'Signed-in devices' })
    await expect(devices.getByText('This device')).toHaveCount(1)
    await expect(
      panel.getByRole('list', { name: 'Recent security events' }).getByRole('listitem').first(),
    ).toBeVisible()
    await expect(panel.getByText('Plain http allowed')).toBeVisible()
    await expect(panel.getByText('focus-admin reset-owner', { exact: false }).first()).toBeVisible()
    expect(await seriousFindings(page)).toEqual([])
    expect(await lowContrast(panel)).toEqual([])

    // Sign the other devices out one by one until only this one is left; the other page falls back to sign-in.
    const others = devices.getByRole('button', { name: /^Sign out / })
    for (let left = await others.count(); left > 0; left--) {
      await others.first().click()
      await expect(others).toHaveCount(left - 1)
    }
    await otherPage.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await expect(app.ui.screen(otherPage, 'sign-in')).toBeVisible({ timeout: 40_000 })
    await other.close()
    // This device is still signed in.
    await expect(devices.getByText('This device')).toBeVisible()
    expect((await page.request.get('/api/state')).ok()).toBe(true)
  })

  test('a wrong current password is refused in words; Security and Household access fit a phone', async ({
    page,
    ownerApi,
    useLayouts,
  }) => {
    await useLayouts(family())
    await app.removeHouseholdMembers(ownerApi)
    await app.addHouseholdMember(ownerApi, { name: 'Grandma Ines', layouts: ['family'], showMetrics: true })
    await page.setViewportSize({ width: 390, height: 844 })
    await app.openDashboard(page)
    const panel = await app.actions.openSettings(page, 'Security')
    await expect(panel.getByRole('list', { name: 'Signed-in devices' })).toBeVisible()
    expect(await fitsWidth(page)).toBe(true)
    expect(await smallTargets(panel.locator('.roomy').first(), 44)).toEqual([])

    await panel.getByLabel('Current password', { exact: true }).fill('not my password at all')
    await panel.getByLabel('New password', { exact: true }).fill('another four calm words')
    await panel.getByLabel('Repeat the new password', { exact: true }).fill('another four calm words')
    await panel.getByRole('button', { name: 'Change password' }).click()
    await expect(app.ui.problem(panel)).toContainText('The current password is not right.')
    expect((await page.request.get('/api/state')).ok()).toBe(true)

    await app.ui.settingsTab(page, 'Household access').click()
    await expect(panel.locator('li[data-person="Grandma Ines"]')).toBeVisible()
    expect(await fitsWidth(page)).toBe(true)
    expect(await smallTargets(panel.locator('.roomy').first(), 44)).toEqual([])
    expect(await seriousFindings(page)).toEqual([])
    await app.removeHouseholdMembers(ownerApi)
  })
})
