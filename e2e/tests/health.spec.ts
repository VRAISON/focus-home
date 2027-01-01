// Health as a person sees it: real checks against the pretend services on this machine, through a
// real server, with destinations approved through the interface or the same API it uses.
import { app, expect, health, openDashboard, openSettings, serviceLayout, test, ui } from './health-support.ts'

// The page's clock is left alone: "since" and "ago" are compared with the server's real time.
test.use({ clockMode: 'real', frozenLiveData: false })

const LAYOUT = 'health'
const FILMS = 'health-films'

test.beforeEach(async ({ ownerApi, services }) => {
  await health.revokeAll(ownerApi)
  services.reset()
})

test.describe('approval', () => {
  // `page` is asked for here so the harness has put its own layout in place before this one replaces it.
  test.beforeEach(async ({ page: _page, ownerApi, services, useLayouts }) => {
    await useLayouts(serviceLayout(services, ['Films', 'Notes']))
    await health.monitor(ownerApi, LAYOUT, FILMS)
    services.reset()
  })

  test('an unapproved application says so and is never contacted', async ({ page, services }) => {
    await openDashboard(page)
    await expect(ui.cardState(page, 'Films')).toHaveText('Not monitored – needs approval')
    await expect(ui.cardState(page, 'Notes')).toHaveText('Not monitored')
    // With nothing checked the header never claims that things are normal.
    await expect(ui.pill(page)).toContainText('Not monitored')
    await expect(ui.pill(page)).not.toContainText(/normal|All/i)
    // Long enough for a check to have run, had one been allowed.
    await page.waitForTimeout(2500)
    expect(services.totalSeen()).toBe(0)
  })

  test('approving in Settings starts the check: Checking, then Up', async ({ page, services }) => {
    // A slow first answer keeps "Checking" on screen long enough to be seen.
    services.set('films', { mode: 'slow', delayMs: 3000 })
    await openDashboard(page)
    const panel = await openSettings(page, 'Monitoring')
    const pending = panel.locator('[data-pending-destinations]')
    await expect(pending).toContainText(services.origin.replace('http://', ''))
    await expect(pending).toContainText('Used by Films')
    expect(services.totalSeen()).toBe(0)
    await pending.getByRole('button', { name: /^Approve http/ }).click()
    await expect(panel.locator('[data-approved-destinations]')).toContainText(services.origin.replace('http://', ''))
    await page.keyboard.press('Escape')
    await expect(ui.cardState(page, 'Films')).toHaveText('Checking…', { timeout: 15_000 })
    await expect(ui.pill(page)).toContainText('Checking')
    await expect(ui.pill(page)).not.toContainText(/normal|All/i)
    await expect(ui.cardState(page, 'Films')).toHaveText('Up', { timeout: 30_000 })
    await expect(ui.pill(page)).toContainText('All 1 up')
    expect(services.seen('films').length).toBeGreaterThan(0)
    // The other application was never switched on, so it was never asked.
    expect(services.seen('notes').length).toBe(0)
  })
})

test('one failure warns, two mean down, and it takes two good answers to come back', async ({
  page,
  context,
  ownerApi,
  services,
  useLayouts,
}) => {
  await useLayouts(serviceLayout(services, ['Films', 'Notes']))
  await health.monitor(ownerApi, LAYOUT, FILMS)
  await health.approve(ownerApi, await health.pending(ownerApi))
  await expect.poll(() => health.state(ownerApi, LAYOUT, FILMS), { timeout: 20_000 }).toBe('up')
  await health.markSeen(ownerApi)

  await openDashboard(page)
  await expect(ui.cardState(page, 'Films')).toHaveText('Up')
  await expect(ui.pill(page).locator('.unread')).toHaveCount(0)

  services.set('films', 'failing')
  await health.checkNow(ownerApi, LAYOUT, FILMS)
  await page.reload()
  await expect(ui.cardState(page, 'Films')).toHaveText('Warning')
  await expect(ui.pill(page)).toContainText('1 needs attention')

  await health.checkNow(ownerApi, LAYOUT, FILMS)
  await page.reload()
  await expect(ui.cardState(page, 'Films')).toHaveText(/^Down since \d/)

  services.set('films', 'up')
  await health.checkNow(ownerApi, LAYOUT, FILMS)
  await page.reload()
  // One good answer is not yet a recovery.
  await expect(ui.cardState(page, 'Films')).toHaveText(/^Down since \d/)

  await health.checkNow(ownerApi, LAYOUT, FILMS)
  await page.reload()
  await expect(ui.cardState(page, 'Films')).toHaveText('Up')

  // Something is new, and the header says so.
  const unread = ui.pill(page).locator('.unread')
  await expect(unread).toContainText('new')

  // Looking at it in a second tab does not mark it as seen.
  const second = await context.newPage()
  await openDashboard(second)
  await ui.pill(second).click()
  await expect(ui.drawer(second)).toContainText('Came back')
  await second.close()
  await page.reload()
  await expect(ui.pill(page).locator('.unread')).toContainText('new')

  // The drawer tells the story: it came back, and for how long it was down.
  await ui.pill(page).click()
  const drawer = ui.drawer(page)
  await expect(drawer).toContainText('Came back')
  await expect(drawer).toContainText(/Back up after .+ down/)
  await expect(drawer).toContainText('as seen from the test server')
  // Opening and closing the drawer changes nothing either.
  await page.keyboard.press('Escape')
  await expect(unread).toContainText('new')

  await ui.pill(page).click()
  await drawer.getByRole('button', { name: 'Mark as seen' }).click()
  await expect(drawer).toContainText('Nothing has changed since you last marked this as seen')
  await page.keyboard.press('Escape')
  await expect(ui.pill(page).locator('.unread')).toHaveCount(0)
  await page.reload()
  await expect(ui.cardState(page, 'Films')).toHaveText('Up')
  await expect(ui.pill(page).locator('.unread')).toHaveCount(0)

  // The application's own view has the outage and the results, as a picture and as a table.
  await ui.card(page, 'Films').click({ button: 'right' })
  await ui.contextMenu(page).getByRole('menuitem', { name: 'Health and history' }).click()
  const detail = ui.dialog(page, 'Films')
  await expect(detail).toContainText(/Down for /)
  await expect(detail.getByRole('img', { name: /Timeline of check results/ })).toBeVisible()
  await detail.getByRole('button', { name: 'Show as a table' }).click()
  await expect(detail.getByRole('table')).toContainText('Expected answer')
})

test('a household member sees the states of their own layout and no owner controls', async ({
  browser,
  network,
  ownerApi,
  services,
  server,
  useLayouts,
}) => {
  await useLayouts(serviceLayout(services, ['Films']), serviceLayout(services, ['Ledger', 'Vault'], 'private'))
  await health.monitor(ownerApi, LAYOUT, FILMS)
  await health.monitor(ownerApi, 'private', 'private-ledger')
  await health.approve(ownerApi, await health.pending(ownerApi))
  await expect.poll(() => health.state(ownerApi, LAYOUT, FILMS), { timeout: 20_000 }).toBe('up')
  await app.removeHouseholdMembers(ownerApi)
  const member = await app.addHouseholdMember(ownerApi, {
    name: 'Sam',
    layouts: [LAYOUT],
    password: app.throwawayPassword(),
  })

  const context = await browser.newContext({ baseURL: server.baseURL })
  await network.attach(context)
  try {
    await app.signInMember(context, member)
    const page = await context.newPage()
    await openDashboard(page)
    await expect(ui.cardState(page, 'Films')).toHaveText('Up')
    // The counts are of what this person may see: one application, not three.
    await expect(ui.pill(page)).toContainText('All 1 up')
    await ui.pill(page).click()
    const drawer = ui.drawer(page)
    await expect(drawer).toContainText('1 monitored')
    await expect(drawer).not.toContainText(/Ledger|Vault/)
    await expect(drawer.getByRole('button', { name: 'Monitoring settings' })).toHaveCount(0)
    await page.keyboard.press('Escape')
    // No owner controls: no monitoring or diagnostics in Settings, and the server refuses the requests behind them.
    await app.ui.settingsButton(page).click()
    const nav = page.getByRole('navigation', { name: 'Settings sections' })
    await expect(nav.getByRole('button', { name: 'Security' })).toBeVisible()
    await expect(nav.getByRole('button', { name: 'Monitoring' })).toHaveCount(0)
    await expect(nav.getByRole('button', { name: 'Diagnostics' })).toHaveCount(0)
    for (const path of ['/api/targets', '/api/diagnostics', `/api/apps/${FILMS}/check?profile=${LAYOUT}`])
      expect((await context.request.get(path)).status(), path).toBeGreaterThanOrEqual(401)
    // Asking for the other layout by name gives nothing about it.
    const other = await context.request.get('/api/status?profile=private')
    expect(await other.text()).not.toMatch(/private-ledger|private-vault/)
  } finally {
    await context.close()
    await app.removeHouseholdMembers(ownerApi)
  }
})

test('a sign-in page can count as up, and "check now" works from Settings', async ({
  page,
  ownerApi,
  services,
  useLayouts,
}) => {
  await useLayouts(serviceLayout(services, ['Films']))
  services.set('films', 'unauthorized')
  await health.monitor(ownerApi, LAYOUT, FILMS)
  await health.approve(ownerApi, await health.pending(ownerApi))
  await health.checkNow(ownerApi, LAYOUT, FILMS)
  await health.checkNow(ownerApi, LAYOUT, FILMS)
  await openDashboard(page)
  await expect(ui.cardState(page, 'Films')).toHaveText(/^Down since/)

  const panel = await openSettings(page, 'Monitoring')
  const checks = panel.locator('[data-checks]')
  await checks.getByRole('button', { name: 'Check settings for Films' }).click()
  const form = checks.locator('[data-check-form]')
  await form.getByRole('checkbox', { name: /A sign-in page answers 401 or 403/ }).check()
  await form.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(app.ui.toast(page)).toContainText('The check for Films was saved')
  // Two good answers bring it back.
  await form.getByRole('button', { name: 'Check now' }).click()
  await expect(form.getByRole('button', { name: 'Check now' })).toBeEnabled()
  await form.getByRole('button', { name: 'Check now' }).click()
  await expect(checks.locator('li', { hasText: 'Films' }).locator('.status-label').first()).toHaveText('Up')
})

test('changing a check in Settings does not disturb the next change to the layout', async ({
  page,
  ownerApi,
  services,
  useLayouts,
}) => {
  await useLayouts(serviceLayout(services, ['Films', 'Notes']))
  const stored = async () => {
    const state = (await (await ownerApi.get(`/api/state?profile=${LAYOUT}`)).json()) as {
      profile: {
        apps: { id: string; name: string; health?: { enabled?: boolean; intervalSec?: number; authIsUp?: boolean } }[]
      }
    }
    return state.profile.apps
  }
  await openDashboard(page)
  const panel = await openSettings(page, 'Monitoring')
  const checks = panel.locator('[data-checks]')
  // Two saves of the check, one after the other: switched on, then its settings changed.
  await checks.getByRole('switch', { name: 'Monitor Films' }).click()
  await expect(panel.locator('[data-pending-destinations]')).toContainText('Used by Films')
  await checks.getByRole('button', { name: 'Check settings for Films' }).click()
  const form = checks.locator('[data-check-form]')
  await form.getByRole('checkbox', { name: /A sign-in page answers 401 or 403/ }).check()
  await form.getByLabel('Check every (seconds)').fill('120')
  await form.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(app.ui.toast(page)).toContainText('The check for Films was saved')
  await app.actions.closeSettings(page)

  // Renaming another application straight afterwards is saved without the question about a newer
  // version, and the check keeps what was just set: this page's copy already had it.
  const menu = await app.actions.openContextMenu(page, 'Notes')
  await menu.getByRole('menuitem', { name: 'Edit', exact: true }).click()
  const dialog = page.getByRole('dialog').last()
  await app.ui.field(dialog, 'Name').fill('Notebook')
  await page.keyboard.press('Enter')
  await expect(dialog).toBeHidden()
  await expect
    .poll(async () => {
      const apps = await stored()
      const films = apps.find((a) => a.id === FILMS)?.health
      return [apps.some((a) => a.name === 'Notebook'), films?.enabled, films?.intervalSec]
    })
    .toEqual([true, true, 120])
  const check = await (await ownerApi.get(`/api/apps/${FILMS}/check?profile=${LAYOUT}`)).text()
  expect(check, 'the expected answers kept with the check').toContain('401')
  await expect(page.getByText('This layout was changed somewhere else')).toHaveCount(0)
  await expect(page.getByText('Not saved: changed somewhere else')).toHaveCount(0)
})
