import type { Locator } from '@playwright/test'
// The favourites row, the infrastructure strip and the cards: rows that fill their width, labels that
// are not cut, targets a finger can hit, and a quiet page when nothing is happening.
import {
  clipped,
  expect,
  fitsWidth,
  openDashboard,
  openSettings,
  rowsOf,
  smallTargets,
  test,
  ui,
} from './health-support.ts'

test.describe('the example layout', () => {
  test.use({ layout: 'demo' })

  test('favourite tiles fill each row and are all one size', async ({ page }) => {
    await openDashboard(page)
    const box = (await ui.favourites(page).locator('.even-grid').boundingBox())!
    const rows = await rowsOf(ui.favouriteTiles(page))
    expect(rows.reduce((n, r) => n + r.count, 0)).toBe(9)
    // Every row but the last is full; the last tile of a full row ends at the container's right edge.
    for (const row of rows.slice(0, Math.max(1, rows.length - 1)))
      expect(
        Math.abs(row.right - (box.x + box.width)),
        `a row of ${row.count} ends at the right edge`,
      ).toBeLessThanOrEqual(1.5)
    const counts = rows.map((r) => r.count)
    expect(Math.max(...counts) - Math.min(...counts), `rows of ${counts.join(' + ')}`).toBeLessThanOrEqual(1)
    const sizes = await ui
      .favouriteTiles(page)
      .evaluateAll((els) =>
        els.map(
          (e) => `${Math.round(e.getBoundingClientRect().width)}x${Math.round(e.getBoundingClientRect().height)}`,
        ),
      )
    expect(new Set(sizes).size, `tile sizes ${[...new Set(sizes)].join(', ')}`).toBe(1)
  })

  test('infrastructure rows are even and every one fills the width', async ({ page }) => {
    await openDashboard(page)
    const strip = ui.infrastructure(page)
    const tiles = ui.infrastructureTiles(page)
    const rows = await rowsOf(tiles)
    const box = (await strip.boundingBox())!
    for (const row of rows) {
      expect(Math.abs(row.left - box.x), 'a row starts at the left edge').toBeLessThanOrEqual(1.5)
      expect(
        Math.abs(row.right - (box.x + box.width)),
        `a row of ${row.count} ends at the right edge`,
      ).toBeLessThanOrEqual(1.5)
    }
    // The machine tile counts as two, so rows may differ by two tiles, never by a stray handful.
    const counts = rows.map((r) => r.count)
    expect(Math.max(...counts) - Math.min(...counts), `rows of ${counts.join(' + ')}`).toBeLessThanOrEqual(2)
    // Every tile says where its number comes from; here, that it is an example.
    const unsourced = await tiles.evaluateAll((els) => els.filter((e) => !e.getAttribute('data-source')).length)
    expect(unsourced).toBe(0)
    await expect(tiles.first()).toContainText('Example, not a real reading')
  })

  test('no label is cut off', async ({ page }) => {
    await openDashboard(page)
    expect(await clipped(ui.infrastructure(page), '[data-infra-label]'), 'infrastructure labels').toEqual([])
    expect(await clipped(page.locator('header'), 'h1, p'), 'the greeting and the date').toEqual([])
    expect(await clipped(ui.favourites(page), '[data-clip]'), 'favourite names').toEqual([])
    expect(await clipped(page.locator('.groups'), '[data-clip]'), 'card names and addresses').toEqual([])
    expect(await fitsWidth(page)).toBe(true)
  })

  test('every state is a mark and words, and the header shows the overall state at this width', async ({ page }) => {
    await openDashboard(page)
    await expect(ui.pill(page)).toBeVisible()
    await expect(ui.pill(page)).toContainText('4 need attention')
    await expect(ui.pill(page)).toContainText('Example')
    const silent = await page.evaluate(() => {
      let n = 0
      for (const mark of document.querySelectorAll('main .dot[data-state]')) {
        const words = mark.querySelector('.sr-only')?.textContent || mark.parentElement?.textContent?.trim()
        if (!words) n++
      }
      return n
    })
    expect(silent, 'state marks without any words').toBe(0)
    await expect(ui.cardState(page, 'Video Rendering')).toHaveText(/^Down since /)
    await expect(ui.cardState(page, 'Build Pipelines')).toHaveText('Warning')
  })

  test('on a touch screen the actions sit beside the text and are big enough for a finger', async ({ page }) => {
    await openDashboard(page)
    test.skip(!(await page.evaluate(() => matchMedia('(hover: none)').matches)), 'only where nothing can hover')
    const card = ui.card(page, 'Film Library')
    const menu = card.locator('.touch-menu')
    await expect(menu).toBeVisible()
    const m = (await menu.boundingBox())!
    expect(Math.min(m.width, m.height)).toBeGreaterThanOrEqual(44)
    // The button does not lie over the name or the address.
    const overlaps = await card.evaluate((el) => {
      const b = el.querySelector('.touch-menu')!.getBoundingClientRect()
      return [...el.querySelectorAll('[data-clip]')].some((t) => t.getBoundingClientRect().right > b.left + 0.5)
    })
    expect(overlaps).toBe(false)
    expect(await smallTargets(page.locator('header'), 44), 'header targets under 44px').toEqual([])
    await menu.tap()
    await expect(ui.contextMenu(page)).toContainText('films.home.example')
  })

  test('a keyboard user can read a full name and address', async ({ page }) => {
    await openDashboard(page)
    await ui.launcher(page, 'Film Library').focus()
    // Focus from the keyboard, not a script: tab back and forth once.
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Tab')
    const described = await ui.launcher(page, 'Film Library').getAttribute('aria-describedby')
    expect(described).toBeTruthy()
    const words = await page.evaluate(
      (ids) =>
        ids!
          .split(' ')
          .map((id) => document.getElementById(id)?.textContent)
          .join(' '),
      described,
    )
    expect(words).toContain('Up')
    // The card's tooltip carries the whole name, the address and the state in a sentence.
    await expect(ui.card(page, 'Film Library')).toHaveAttribute(
      'title',
      /Film Library[\s\S]*films\.home\.example[\s\S]*Up/,
    )
  })

  test('nothing scrolls sideways at 640 pixels, which is 200% zoom on a laptop', async ({ page }) => {
    await page.setViewportSize({ width: 640, height: 800 })
    await openDashboard(page)
    expect(await fitsWidth(page)).toBe(true)
    await expect(ui.pill(page)).toBeVisible()
    expect(await clipped(ui.infrastructure(page), '[data-infra-label]')).toEqual([])
    expect(await clipped(page.locator('header'), 'h1, p'), 'the greeting and the date').toEqual([])
  })
})

test.describe('a layout with nothing connected', () => {
  test.use({ layout: 'small', frozenLiveData: false })

  test('shows no empty or invented tiles', async ({ page }) => {
    await page.route('**/api/metrics', (route) =>
      route.fulfill({ json: { at: new Date().toISOString(), integrations: [] } }),
    )
    await openDashboard(page)
    await expect(ui.infrastructureTiles(page)).toHaveCount(0)
    await expect(ui.pill(page)).toContainText('Not monitored')
    await expect(page.locator('main')).not.toContainText(/Example data|not a real reading|All systems/i)
  })
})

test.describe('live figures', () => {
  test.use({ layout: 'small' })

  test('each tile names its source and values carry their units', async ({ page }) => {
    await openDashboard(page)
    const tiles = ui.infrastructureTiles(page)
    await expect(tiles).toHaveCount(3)
    for (const t of await tiles.all()) await expect(t).toContainText('from This server')
    await expect(tiles.filter({ hasText: 'CPU' })).toContainText('%')
    const rows = await rowsOf(tiles)
    const box = (await ui.infrastructure(page).boundingBox())!
    for (const row of rows) expect(Math.abs(row.right - (box.x + box.width))).toBeLessThanOrEqual(1.5)
  })
})

/**
 * Buttons, links and fields under 44 pixels. A switch is drawn small and takes touches on a larger area
 * around it (`.roomy .switch::before`), so it is measured by touching: a point 21 pixels from its centre
 * in each direction has to land on the switch itself.
 */
async function smallParts(scope: Locator): Promise<string[]> {
  const small = await smallTargets(scope, 44)
  const drawn = small.filter((line) => !/ 32x19$/.test(line))
  const switches = await scope.evaluate((root) => {
    const out: string[] = []
    for (const el of root.querySelectorAll<HTMLElement>('.switch')) {
      el.scrollIntoView({ block: 'center' })
      const r = el.getBoundingClientRect()
      const x = r.left + r.width / 2
      const y = r.top + r.height / 2
      const reach = [
        [x - 21, y],
        [x + 21, y],
        [x, y - 21],
        [x, y + 21],
      ]
      if (!reach.every(([px, py]) => document.elementFromPoint(px, py) === el))
        out.push(`switch "${el.getAttribute('aria-label') ?? ''}" takes touches on less than 44 pixels`)
    }
    return out
  })
  return [...drawn, ...switches]
}

test.describe('settings on a phone', () => {
  test.use({ layout: 'small' })

  test('Monitoring, Diagnostics and Assistant access have finger-sized targets at 390 pixels', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await openDashboard(page)
    const panel = await openSettings(page, 'Monitoring')
    const content = panel.locator('[data-settings-content]')
    await expect(content.locator('[data-checks]')).toBeVisible()
    await content.getByRole('button', { name: 'Check settings for Router' }).click()
    await expect(content.locator('[data-check-form]')).toContainText('Expected answers')
    await content
      .locator('[data-integrations]')
      .getByRole('button', { name: /^JSON endpoint/ })
      .click()
    await expect(content.locator('[data-integration-form]')).toBeVisible()
    expect(await smallParts(content.locator('.roomy').first()), 'Monitoring').toEqual([])
    expect(await fitsWidth(page), 'Monitoring fits').toBe(true)

    await ui.settingsTab(page, 'Diagnostics').click()
    await expect(content.locator('[data-diagnostics]')).toContainText('Monitoring engine')
    expect(await smallParts(content.locator('.roomy').first()), 'Diagnostics').toEqual([])
    expect(await fitsWidth(page), 'Diagnostics fits').toBe(true)

    await ui.settingsTab(page, 'Assistant access').click()
    await expect(content.locator('[data-assistant]')).not.toHaveAttribute('data-assistant', 'loading')
    expect(await smallParts(content.locator('.roomy').first()), 'Assistant access').toEqual([])
    expect(await fitsWidth(page), 'Assistant access fits').toBe(true)
  })
})

test.describe('250 applications', () => {
  test.use({ layout: 'large' })

  test('fit the window, in every card style', async ({ page, ownerApi, app }, testInfo) => {
    for (const cards of ['standard', 'compact', 'detailed'] as const) {
      await app.setLayoutOptions(ownerApi, 'large', { cards })
      await openDashboard(page)
      await expect(app.ui.launchers(page)).toHaveCount(250)
      expect(await fitsWidth(page), `${cards} cards`).toBe(true)
      // This fixture has names and addresses of seventy characters and more on purpose. A card gives a name
      // two lines and an address three; what is longer than that is cut on the card, and the whole text
      // must then be on the card itself for a pointer, a keyboard and a screen reader.
      const cut = await clipped(page.locator('.groups'), '[data-clip]')
      testInfo.annotations.push({ type: `labels cut, ${cards} cards`, description: `${cut.length} of 500` })
      if (process.env.FOCUS_E2E_PRINT_CUT) console.log(`CUT ${testInfo.project.name} ${cards} ${cut.length}`)
      const missing = await page.locator('.groups .card').evaluateAll(
        (cards) =>
          cards.filter((card) => {
            const name = card.querySelector('a .sr-only')?.textContent?.replace(/^Open /, '') ?? ''
            return !name || !(card.getAttribute('title') ?? '').startsWith(name)
          }).length,
      )
      expect(missing, `${cards}: cards without their full name available`).toBe(0)
      // No infrastructure or favourite label is ever cut, however many applications there are.
      expect(await clipped(ui.infrastructure(page), '[data-infra-label]')).toEqual([])
    }
  })
})

test.describe('asking the server', () => {
  test.use({ layout: 'small', clockMode: 'controlled' })

  test('is rare when nothing is monitored and stops while the tab is hidden', async ({ page }) => {
    const asked: string[] = []
    page.on('request', (r) => {
      const path = new URL(r.url()).pathname
      if (/^\/api\/(status|metrics|weather|health)/.test(path)) asked.push(path)
    })
    await openDashboard(page)
    await page.waitForTimeout(500)
    asked.length = 0
    // One idle minute on screen. The release before this one asked eight times.
    await page.clock.fastForward(60_000)
    await page.waitForTimeout(300)
    expect(asked.length, `asked for ${asked.join(', ')}`).toBeLessThanOrEqual(2)

    // Ten minutes in a hidden tab: nothing at all.
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    asked.length = 0
    await page.clock.fastForward(600_000)
    await page.waitForTimeout(300)
    expect(asked, 'requests from a hidden tab').toEqual([])

    // Coming back asks at once.
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect.poll(() => asked.includes('/api/status')).toBe(true)
  })

  test('a session ended on another device sends this page to sign-in, on return or at the next refresh', async ({
    browser,
    server,
    owner,
    ownerApi,
    app,
  }) => {
    // Two more devices of the owner's, each with its own session and a clock the test moves.
    const open = async () => {
      const device = await browser.newContext({ baseURL: server.baseURL })
      await device.clock.install({ time: new Date('2027-01-15T09:41:00Z') })
      await app.signInApi(device.request, owner)
      const mine = (await (await device.request.get('/api/sessions')).json()) as {
        sessions: { id: string; current: boolean }[]
      }
      const id = mine.sessions.find((s) => s.current)?.id
      expect(id, 'the session of the new device').toBeTruthy()
      const page = await device.newPage()
      await app.openDashboard(page, { waitForApps: false })
      await page.waitForTimeout(500)
      const end = async () =>
        expect((await ownerApi.delete(`/api/sessions/${id}`, { headers: { 'x-focus': '1' } })).ok()).toBe(true)
      return { device, page, end }
    }

    // Left open and on screen: the next refresh finds out. On a layout with nothing monitored the
    // refreshes are at their slowest and spread out, one every 100 seconds; with anything reporting it
    // is 30 seconds. The clock is moved, so no real time passes.
    const left = await open()
    await left.end()
    const signIn = app.ui.screen(left.page, 'sign-in')
    let waited = 0
    // No later than 100 seconds after the session ended, in steps small enough to see when.
    while (waited < 100 && (await signIn.count()) === 0) {
      await left.page.clock.fastForward(10_000)
      waited += 10
      await left.page.waitForTimeout(250)
    }
    // The refresh that finds out is a real request; on a busy machine its answer can take a while.
    await expect(signIn).toBeVisible({ timeout: 15_000 })
    await expect(left.page.getByText('Your sign-in has ended.', { exact: false })).toBeVisible()
    await left.device.close()

    // Hidden, then brought back: asked at once, with no time passing at all.
    const away = await open()
    await away.page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await away.end()
    await away.page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect(app.ui.screen(away.page, 'sign-in')).toBeVisible()
    await away.device.close()
  })
})
