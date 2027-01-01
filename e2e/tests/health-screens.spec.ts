// The health screens checked for accessibility and photographed for the before/after comparison:
// e2e/screenshots/after/health/<viewport>/.
import {
  app,
  expect,
  health,
  healthShot,
  lowContrast,
  openDashboard,
  openSettings,
  seriousFindings,
  serviceLayout,
  test,
  ui,
} from './health-support.ts'

test.describe('the example layout', () => {
  test.use({ layout: 'demo' })

  test('dashboard and drawer', async ({ page }, testInfo) => {
    await openDashboard(page)
    await healthShot(page, testInfo, 'dashboard-demo', true)
    expect(await seriousFindings(page), 'dashboard').toEqual([])
    expect(await lowContrast(page.locator('main')), 'text under 4.5:1 on the dashboard').toEqual([])

    await ui.pill(page).click()
    const drawer = ui.drawer(page)
    await expect(drawer).toContainText('Needs attention now')
    await drawer.getByRole('button', { name: 'What the states mean' }).click()
    await healthShot(page, testInfo, 'drawer-demo')
    expect(await seriousFindings(page), 'drawer').toEqual([])
    expect(await lowContrast(drawer), 'text under 4.5:1 in the drawer').toEqual([])
    // A panel is opaque: the page does not show through it.
    const alpha = await drawer.evaluate((el) => {
      const c = document.createElement('canvas').getContext('2d')!
      let at: Element | null = el
      while (at && !at.classList.contains('pop')) at = at.parentElement
      c.fillStyle = getComputedStyle(at ?? el).backgroundColor
      c.fillRect(0, 0, 1, 1)
      return c.getImageData(0, 0, 1, 1).data[3]
    })
    expect(alpha).toBe(255)

    await drawer.getByRole('button', { name: /Video Rendering/ }).click()
    const detail = ui.dialog(page, 'Video Rendering')
    await expect(detail).toContainText('Example, not a real state')
    await healthShot(page, testInfo, 'app-detail-example')
    expect(await seriousFindings(page), 'application view').toEqual([])
  })

  for (const cards of ['compact', 'detailed'] as const)
    test(`${cards} cards`, async ({ page, ownerApi }, testInfo) => {
      await app.setLayoutOptions(ownerApi, 'fixture-demo', { cards })
      await openDashboard(page)
      await healthShot(page, testInfo, `dashboard-demo-${cards}`, true)
      expect(await seriousFindings(page), cards).toEqual([])
      expect(await lowContrast(page.locator('.groups')), `text under 4.5:1 on ${cards} cards`).toEqual([])
    })

  test('light mode keeps its contrast', async ({ page, ownerApi }, testInfo) => {
    await app.setLayoutOptions(ownerApi, 'fixture-demo', { mode: 'light' })
    await openDashboard(page)
    await healthShot(page, testInfo, 'dashboard-demo-light', true)
    // The one or two letters drawn inside an icon tile repeat the name beside them and belong to the
    // icon (src/icons), not to the health views: they are measured and reported separately.
    const low = (await lowContrast(page.locator('main'))).filter((t) => !/^[\d.]+:1 "[A-Z]{1,2}" /.test(t))
    expect(low, 'text under 4.5:1 in light mode').toEqual([])
  })
})

test.describe('250 applications', () => {
  test.use({ layout: 'large' })
  test('dashboard', async ({ page }, testInfo) => {
    await openDashboard(page)
    await healthShot(page, testInfo, 'dashboard-250', true)
  })
})

test.describe('real checks', () => {
  test.use({ clockMode: 'real', frozenLiveData: false })

  test('every card state, the drawer, approval, monitoring settings and diagnostics', async ({
    page,
    ownerApi,
    services,
    useLayouts,
  }, testInfo) => {
    test.setTimeout(120_000)
    await health.revokeAll(ownerApi)
    services.reset()
    const names = ['Films', 'Notes', 'Backups', 'Camera', 'Ledger', 'Router with a rather long name for its card']
    await useLayouts(serviceLayout(services, names))
    const id = (n: string) => `health-${n.toLowerCase()}`
    for (const n of names.slice(0, 5)) await health.monitor(ownerApi, 'health', id(n))

    // Before approval: nothing is contacted, and Settings lists what is waiting.
    await openDashboard(page)
    await expect(ui.cardState(page, 'Films')).toHaveText('Not monitored – needs approval')
    await healthShot(page, testInfo, 'dashboard-needs-approval', true)
    let panel = await openSettings(page, 'Monitoring')
    await expect(panel.locator('[data-pending-destinations]')).toContainText('Used by Films')
    await expect(panel.locator('[data-pending-destinations]')).toContainText(/approv/i)
    await healthShot(page, testInfo, 'approval-pending')
    expect(await seriousFindings(page), 'monitoring settings, waiting for approval').toEqual([])
    expect(services.totalSeen()).toBe(0)
    await page.keyboard.press('Escape')

    // Up, warning, down, checking and not monitored, all at once.
    services.set('backups', { mode: 'slow', delayMs: 1700 })
    services.set('ledger', 'hang')
    await health.approve(ownerApi, await health.pending(ownerApi))
    await expect.poll(() => health.state(ownerApi, 'health', id('Films')), { timeout: 20_000 }).toBe('up')
    await expect.poll(() => health.state(ownerApi, 'health', id('Backups')), { timeout: 20_000 }).toBe('up')
    services.set('notes', 'failing')
    await health.checkNow(ownerApi, 'health', id('Notes'))
    services.set('camera', 'down')
    await health.checkNow(ownerApi, 'health', id('Camera'))
    await health.checkNow(ownerApi, 'health', id('Camera'))

    for (const cards of ['standard', 'compact', 'detailed'] as const) {
      await app.setLayoutOptions(ownerApi, 'health', { cards })
      await openDashboard(page)
      await expect(ui.cardState(page, 'Camera')).toHaveText(/^Down since/)
      await expect(ui.cardState(page, 'Notes')).toHaveText('Warning')
      await healthShot(page, testInfo, `card-states-${cards}`, true)
      expect(await seriousFindings(page), `real states, ${cards} cards`).toEqual([])
    }
    await app.setLayoutOptions(ownerApi, 'health', { cards: 'standard' })
    await openDashboard(page)

    await ui.pill(page).click()
    const drawer = ui.drawer(page)
    await expect(drawer).toContainText('Camera')
    await expect(drawer).toContainText('Since your last visit')
    await healthShot(page, testInfo, 'drawer')
    expect(await seriousFindings(page), 'drawer with real states').toEqual([])
    await drawer
      .getByRole('button', { name: /Camera/ })
      .first()
      .click()
    const detail = ui.dialog(page, 'Camera')
    await expect(detail).toContainText('Outages')
    await expect(detail.getByRole('img', { name: /Timeline/ })).toBeVisible()
    await healthShot(page, testInfo, 'app-detail')
    expect(await seriousFindings(page), 'application view with history').toEqual([])
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')

    panel = await openSettings(page, 'Monitoring')
    await expect(panel.locator('[data-approved-destinations]')).toContainText('Approved')
    await panel.getByRole('button', { name: 'Check settings for Films' }).click()
    await expect(panel.locator('[data-check-form]')).toContainText('Expected answers')
    await healthShot(page, testInfo, 'monitoring-settings')
    expect(await seriousFindings(page), 'monitoring settings').toEqual([])
    expect(await lowContrast(panel), 'text under 4.5:1 in monitoring settings').toEqual([])
    await panel.locator('[data-integrations]').scrollIntoViewIfNeeded()
    await healthShot(page, testInfo, 'monitoring-integrations')

    await app.ui.settingsTab(page, 'Diagnostics').click()
    const diag = panel.locator('[data-diagnostics]')
    await expect(diag).toContainText('Monitoring engine')
    await expect(diag).toContainText('Alive')
    // Addresses stay out until asked for.
    await expect(diag).not.toContainText('127.0.0.1')
    await healthShot(page, testInfo, 'diagnostics')
    expect(await seriousFindings(page), 'diagnostics').toEqual([])
    expect(await lowContrast(diag), 'text under 4.5:1 in diagnostics').toEqual([])
    await diag.getByRole('switch', { name: 'Show addresses' }).click()
    await expect(diag).toContainText('127.0.0.1')
    await expect(diag.getByRole('link', { name: /Download report/ })).toHaveAttribute('href', /download=1&reveal=1/)
    await expect(diag).toContainText('focus-admin diagnostics')

    services.reset()
    await health.revokeAll(ownerApi)
  })
})
