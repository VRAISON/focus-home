// What is kept in the browser, and what happens when the server stops answering or the sign-in ends.
import { app, expect, lowContrast, seriousFindings, test } from './access-support.ts'

test.use({ clockMode: 'real' })

test.describe('the offline copy of the page', () => {
  // The other tests block service workers; these are about the worker itself. Chromium only: it is
  // the engine where Playwright can see a worker's requests and storage reliably.
  test.use({ serviceWorkers: 'allow' })
  test.skip(({ browserName }) => browserName !== 'chromium', 'Service worker inspection is Chromium only.')

  test('keeps the page itself and never anything under /api/', async ({ page }) => {
    await app.openDashboard(page)
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready
    })
    // Load again under the worker's control, and use the page so that it asks for data.
    await page.reload()
    await expect(app.ui.launchers(page).first()).toBeVisible()
    expect(await page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
    const panel = await app.actions.openSettings(page, 'Security')
    await expect(panel.getByRole('list', { name: 'Signed-in devices' })).toBeVisible()
    await page.waitForTimeout(500)

    const kept = await page.evaluate(async () => {
      const out: { cache: string; url: string }[] = []
      for (const name of await caches.keys())
        for (const req of await (await caches.open(name)).keys())
          out.push({ cache: name, url: new URL(req.url).pathname })
      return out
    })
    expect(kept.length).toBeGreaterThan(0)
    expect([...new Set(kept.map((k) => k.cache))]).toEqual(['focus-home-shell-v2'])
    expect(kept.filter((k) => k.url.startsWith('/api'))).toEqual([])
    expect(kept.some((k) => k.url === '/')).toBe(true)
  })

  test('with the server gone, a signed-out browser gets the page and a plain "cannot reach" screen', async ({
    page,
    context,
  }) => {
    await app.openDashboard(page)
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready
    })
    await page.reload()
    await expect(app.ui.launchers(page).first()).toBeVisible()
    await app.actions.signOutFromSettings(page)

    await context.setOffline(true)
    await page.reload()
    const screen = app.ui.screen(page, 'unreachable')
    await expect(screen.getByRole('heading', { level: 1 })).toHaveText('FOCUS Home cannot reach its server')
    await expect(app.ui.screen(page, 'sign-in')).toHaveCount(0)
    await expect(app.ui.launchers(page)).toHaveCount(0)
    await context.setOffline(false)
    await screen.getByRole('button', { name: 'Try again' }).click()
    await expect(app.ui.screen(page, 'sign-in')).toBeVisible()
  })
})

test.describe('when the server stops answering', () => {
  test('someone signed in keeps their last dashboard, marked as a saved copy, without edit controls', async ({
    page,
  }) => {
    await app.openDashboard(page)
    await expect(app.ui.editButton(page)).toBeVisible()
    await page.route('**/api/**', (route) => route.abort('connectionrefused'))
    await page.reload()
    await expect(app.ui.launchers(page).first()).toBeVisible()
    await expect(
      page
        .getByText(/Server unreachable/i)
        .filter({ visible: true })
        .first(),
    ).toBeVisible()
    await expect(app.ui.editButton(page)).toHaveCount(0)
    await expect(app.ui.screen(page, 'sign-in')).toHaveCount(0)
  })

  test('someone who never signed in here sees "cannot reach", not the sign-in form', async ({
    browser,
    server,
    owner,
  }) => {
    // `owner` is asked for so that the server has been claimed: when this test was the first one a
    // worker ran, "Try again" led to first-run setup instead of sign-in and the test failed.
    expect(owner.origin).toBe(server.baseURL)
    const context = await browser.newContext({ baseURL: server.baseURL })
    const page = await context.newPage()
    await page.route('**/api/**', (route) => route.abort('connectionrefused'))
    await page.goto('/')
    const screen = app.ui.screen(page, 'unreachable')
    await expect(screen).toBeVisible()
    await expect(app.ui.screen(page, 'sign-in')).toHaveCount(0)
    expect(await seriousFindings(page)).toEqual([])
    expect(await lowContrast(screen)).toEqual([])
    await page.unroute('**/api/**')
    await screen.getByRole('button', { name: 'Try again' }).click()
    await expect(app.ui.screen(page, 'sign-in')).toBeVisible()
    await context.close()
  })
})

test.describe('when the sign-in ends while the page is open', () => {
  test('an unsaved change is not lost: after signing in again it is saved', async ({
    page,
    context,
    owner,
    ownerApi,
  }) => {
    await app.openDashboard(page)
    const panel = await app.actions.openSettings(page, 'Dashboard')
    // End this browser's session behind the page's back.
    await context.request.post('/api/logout', { headers: { 'x-focus': '1' }, data: {} })

    const title = panel.getByLabel('Your name', { exact: true })
    await title.fill('Avery')
    await title.blur()
    const screen = app.ui.screen(page, 'sign-in')
    await expect(screen).toBeVisible({ timeout: 15_000 })
    await expect(screen.getByText('Your sign-in has ended.', { exact: false })).toBeVisible()

    await app.actions.signInAsOwner(page, owner.password)
    await expect(app.ui.greeting(page)).toContainText('Avery')
    await expect
      .poll(async () => JSON.stringify((await (await ownerApi.get('/api/state')).json()).profile.settings))
      .toContain('Avery')
  })
})

test.describe('a cold load', () => {
  test('asks who is signed in first, then for the layout without waiting to learn who they are', async ({ page }) => {
    const started: string[] = []
    const finished: string[] = []
    const pathOf = (url: string) => new URL(url).pathname
    page.on('request', (r) => {
      if (pathOf(r.url()).startsWith('/api/')) started.push(pathOf(r.url()))
    })
    page.on('requestfinished', (r) => {
      if (pathOf(r.url()).startsWith('/api/')) finished.push(pathOf(r.url()))
    })
    // The account answer is held back, so the order does not depend on which answer happens to be quicker.
    let stateStartedBeforeAccountAnswered = false
    await page.route('**/api/account', async (route) => {
      await expect.poll(() => started.includes('/api/state'), { timeout: 5000 }).toBe(true)
      stateStartedBeforeAccountAnswered = !finished.includes('/api/account')
      await route.continue()
    })
    // And nothing at all is asked for until the session answer is in.
    let askedBeforeSessionAnswered: string[] = []
    await page.route('**/api/session', async (route) => {
      await page.waitForTimeout(300)
      askedBeforeSessionAnswered = started.filter((p) => p !== '/api/session')
      await route.continue()
    })
    await app.openDashboard(page)

    expect(askedBeforeSessionAnswered).toEqual([])
    expect(started[0]).toBe('/api/session')
    expect(stateStartedBeforeAccountAnswered).toBe(true)
    // The layout is asked for once, not a second time when the account answer arrives.
    expect(started.filter((p) => p === '/api/state')).toHaveLength(1)
    expect(started.indexOf('/api/status')).toBeGreaterThan(started.indexOf('/api/state'))
  })

  test('a signed-out browser asks for nothing but the session', async ({ browser, server }) => {
    const context = await browser.newContext({ baseURL: server.baseURL })
    const page = await context.newPage()
    const started: string[] = []
    page.on('request', (r) => {
      const p = new URL(r.url()).pathname
      if (p.startsWith('/api/')) started.push(p)
    })
    await page.goto('/')
    await expect(app.ui.screen(page, 'sign-in')).toBeVisible()
    await page.waitForTimeout(300)
    expect(started).toEqual(['/api/session'])
    await context.close()
  })

  test('a sign-in that ends between the two answers lands on sign-in', async ({ page }) => {
    await page.route('**/api/state**', (route) =>
      route.fulfill({ status: 401, json: { error: 'Sign in first.', code: 'not_signed_in' } }),
    )
    await page.goto('/')
    await expect(app.ui.screen(page, 'sign-in')).toBeVisible()
    await expect(app.ui.launchers(page)).toHaveCount(0)
  })
})
