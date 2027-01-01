import { expect, test } from '../support/fixtures.ts'

test.describe('smoke', () => {
  test('the dashboard loads and shows its launchers', async ({ page, app, consoleProblems, network }) => {
    await app.openDashboard(page)

    await expect(page).toHaveTitle(/FOCUS Home/)
    await expect(app.ui.greeting(page)).toHaveText('Good morning, Robin')
    await expect(app.ui.launchers(page)).toHaveCount(12)
    await expect(app.ui.launcher(page, 'Film Library')).toHaveAttribute('href', 'https://films.home.example')

    // Give late work (fonts, the first status refresh) a moment to show up before judging.
    await page.waitForLoadState('networkidle')
    expect(consoleProblems, 'the page logged errors').toEqual([])
    expect(network.blocked, 'the page asked for something outside its own server').toEqual([])
  })

  test('the clock and date are pinned, so screenshots repeat', async ({ page, app }) => {
    await app.openDashboard(page)
    await expect(app.ui.clock(page)).toContainText('9:41')
  })
})

test.describe('smoke with the example-data fixture', () => {
  test.use({ layout: 'demo' })

  test('the fictional household loads with its example statuses', async ({ page, app, consoleProblems }) => {
    await app.openDashboard(page)
    await expect(app.ui.launchers(page)).toHaveCount(34)
    await expect(app.ui.favouriteTiles(page)).toHaveCount(9)
    await expect(app.ui.infrastructure(page)).toContainText('Example data')
    expect(consoleProblems).toEqual([])
  })
})

test.describe('smoke without a sign-in', () => {
  test.use({ role: 'visitor' })

  test('the page loads, logs no errors and asks for nothing outside its server', async ({
    page,
    consoleProblems,
    network,
  }) => {
    // What a visitor sees differs by version (v0.1.0 shows the dashboard; later versions ask for a
    // sign-in), so this only checks that the page comes up cleanly.
    await page.goto('/')
    await expect(page).toHaveTitle(/FOCUS Home/)
    await expect(page.locator('#root > *').first()).toBeAttached()
    await page.waitForLoadState('networkidle')
    expect(consoleProblems).toEqual([])
    expect(network.blocked).toEqual([])
  })
})
