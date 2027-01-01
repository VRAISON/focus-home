// Three checks that belong to no single area: the page at 200% zoom, the page when the device asks
// for less motion, and the health drawer with the keyboard alone. (First run, sign-in, adding an
// application, reordering, import and the draft review have their keyboard walks in their own files.)
import { VIEWPORTS, type ViewportName } from '../../playwright.config.ts'
import { fitsWidth, seriousFindings } from './access-support.ts'
import { outsideWindow, sidewaysScroll, tabTo } from './editing-support.ts'
import { app, expect, openDashboard, test, ui } from './health-support.ts'

/**
 * Zooming a browser to 200% halves the room the page has and doubles the pixels per unit. That is
 * what this window is: half the project's size at twice the density (1440×900 becomes 720×450). It is
 * never narrower than 320, the width the reflow rule of WCAG (1.4.10) is written for, so on the phone
 * project this is the 320-wide check rather than a true 200%.
 */
function zoomed(viewport: ViewportName): { width: number; height: number } {
  const full = VIEWPORTS[viewport]
  return { width: Math.max(320, Math.round(full.width / 2)), height: Math.max(400, Math.round(full.height / 2)) }
}

test.describe('at 200% zoom', () => {
  test.use({ layout: 'demo', deviceScaleFactor: 2 })

  test('the dashboard and every section of Settings fit, with nothing cut off or out of reach', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000)
    const size = zoomed(testInfo.project.metadata.viewport as ViewportName)
    await page.setViewportSize(size)
    await openDashboard(page)
    expect(await page.evaluate(() => window.devicePixelRatio), 'twice the pixel density').toBe(2)
    testInfo.annotations.push({ type: 'zoom-window', description: `${size.width}×${size.height} at 2×` })

    // The dashboard: no sideways scrolling, and the things a person needs first are on the page.
    expect(await fitsWidth(page), 'the dashboard scrolls sideways').toBe(true)
    await expect(ui.pill(page)).toBeVisible()
    await expect(ui.searchInput(page)).toBeVisible()
    await expect(ui.settingsButton(page)).toBeVisible()
    expect(await outsideWindow(page.locator('header')), 'header controls outside the window').toEqual([])
    expect(await outsideWindow(page.locator('main')), 'dashboard controls outside the window').toEqual([])
    expect(await seriousFindings(page), 'dashboard').toEqual([])

    // The drawer opens over it and fits as well.
    await ui.pill(page).click()
    const drawer = ui.drawer(page)
    await expect(drawer).toContainText('Needs attention now')
    expect(await fitsWidth(page), 'the health drawer scrolls sideways').toBe(true)
    expect(await outsideWindow(drawer), 'drawer controls outside the window').toEqual([])
    await page.keyboard.press('Escape')
    await expect(drawer).toBeHidden()

    // Settings: every section can be reached, fits, and scrolls only up and down.
    for (const tab of app.SETTINGS_TABS) {
      const panel = await app.actions.openSettings(page, tab.label)
      await page.waitForLoadState('networkidle')
      expect(await fitsWidth(page), `Settings, ${tab.label}: the page scrolls sideways`).toBe(true)
      expect(await outsideWindow(panel), `Settings, ${tab.label}: controls outside the window`).toEqual([])
      expect(await sidewaysScroll(panel), `Settings, ${tab.label}: something scrolls sideways`).toEqual([])
      expect(await seriousFindings(page), `Settings, ${tab.label}`).toEqual([])
    }
    // The way out is still on screen.
    await expect(
      ui
        .settingsPanel(page)
        .getByRole('button', { name: /^Close/ })
        .first(),
    ).toBeInViewport()
  })
})

test.describe('when the device asks for less motion', () => {
  test.use({ layout: 'demo' })

  test('panels, dialogs and menus appear without sliding or growing, and nothing keeps moving', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await openDashboard(page)

    /**
     * What is animating now, and whether it moves anything. Less motion does not mean no change at
     * all: a short fade is what the product keeps. Sliding, growing and anything endless is not.
     */
    const animating = () =>
      page.evaluate(() =>
        document
          .getAnimations()
          .filter((a) => a.playState === 'running')
          .map((a) => {
            const effect = a.effect as KeyframeEffect | null
            const t = effect?.getComputedTiming()
            const el = effect?.target as HTMLElement | null
            const changed = new Set<string>()
            for (const frame of effect?.getKeyframes() ?? [])
              for (const key of Object.keys(frame))
                if (!['offset', 'computedOffset', 'easing', 'composite'].includes(key)) changed.add(key)
            const where = el
              ? `${el.tagName.toLowerCase()}.${String(el.className).split(' ').slice(0, 3).join('.')}`
              : '?'
            return {
              what: `${[...changed].join('+') || 'nothing'} on ${where}, ${t?.duration} ms × ${t?.iterations}`,
              moves: [...changed].some((k) => !['opacity', 'color', 'backgroundColor', 'borderColor'].includes(k)),
              endless: t?.iterations === Number.POSITIVE_INFINITY,
              ms: Number(t?.duration) || 0,
            }
          }),
      )
    /** Right after something appears: nothing slides, grows or repeats, and a fade is over in a quarter of a second. */
    const still = async (what: string) => {
      // Two frames: one for the new element to be there, one for an animation to have been started.
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
      const now = await animating()
      expect(
        now.filter((a) => a.moves || a.endless).map((a) => a.what),
        `${what}: moving or endless`,
      ).toEqual([])
      expect(
        now.filter((a) => a.ms > 250).map((a) => a.what),
        `${what}: a fade longer than 250 ms`,
      ).toEqual([])
      await page.waitForTimeout(300)
      expect(
        (await animating()).map((a) => a.what),
        `${what}: still animating after 300 ms`,
      ).toEqual([])
    }

    await still('the dashboard')

    await ui.pill(page).click()
    await expect(ui.drawer(page)).toBeVisible()
    await still('the health drawer')
    await page.keyboard.press('Escape')
    await expect(ui.drawer(page)).toBeHidden()

    await ui.settingsButton(page).click()
    await expect(ui.settingsPanel(page)).toBeVisible()
    await still('Settings')
    await page.keyboard.press('Escape')
    await expect(ui.settingsPanel(page)).toBeHidden()

    await app.actions.openSearch(page)
    await page.keyboard.type('film')
    await expect(ui.searchOptions(page).first()).toBeVisible()
    await still('search results')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')

    const dialog = await app.actions.openAddApplication(page)
    await still('the add-application dialog')
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()

    // The stylesheet rule behind it: with less motion asked for, a card's hover change is immediate.
    const card = await page
      .locator('.groups .card')
      .first()
      .evaluate((el) => getComputedStyle(el).transitionDuration)
    const slowest = Math.max(...card.split(',').map((d) => Number.parseFloat(d) * (d.trim().endsWith('ms') ? 1 : 1000)))
    expect(slowest, `a card's transition lasts ${card}`).toBeLessThanOrEqual(10)
  })
})

test.describe('the health drawer with the keyboard alone', () => {
  test.use({ layout: 'demo' })

  test('open it, read one application, come back, close it, and focus returns each time', async ({
    page,
    browserName,
  }) => {
    await openDashboard(page)
    // Reach the status pill with Tab and open the drawer with Enter.
    const key = browserName === 'webkit' ? 'Alt+Tab' : 'Tab'
    let presses = 0
    while (!(await ui.pill(page).evaluate((el) => el === document.activeElement))) {
      expect(++presses, 'Tab reaches the status pill within a dozen presses').toBeLessThanOrEqual(12)
      await page.keyboard.press(key)
    }
    const ring = await page.evaluate(() => {
      const s = getComputedStyle(document.activeElement as Element)
      return (s.outlineStyle !== 'none' && Number.parseFloat(s.outlineWidth) > 0) || s.boxShadow !== 'none'
    })
    expect(ring, 'the focused pill shows a focus ring').toBe(true)
    await page.keyboard.press('Enter')
    const drawer = ui.drawer(page)
    await expect(drawer).toBeVisible()
    const inside = (scope: typeof drawer) => scope.evaluate((el) => el.contains(document.activeElement))
    await expect.poll(() => inside(drawer), { message: 'focus moves into the drawer' }).toBe(true)

    // Tab to the explanation of the states and open it with the keyboard.
    await tabTo(page, 'What the states mean', 12)
    await page.keyboard.press('Enter')
    await expect(drawer).toContainText('Not monitored')

    // Tab on to an application that needs attention and open its history.
    await tabTo(page, /Video Rendering/, 30)
    expect(await inside(drawer), 'Tab stays inside the drawer').toBe(true)
    await page.keyboard.press('Enter')
    const detail = ui.dialog(page, 'Video Rendering')
    await expect(detail).toBeVisible()
    await expect.poll(() => inside(detail), { message: 'focus moves into the application view' }).toBe(true)

    // Escape closes only the top view and gives focus back to the row that opened it.
    await page.keyboard.press('Escape')
    await expect(detail).toBeHidden()
    await expect(drawer).toBeVisible()
    await expect(drawer.getByRole('button', { name: /Video Rendering/ }).first()).toBeFocused()

    // Escape again closes the drawer and gives focus back to the pill.
    await page.keyboard.press('Escape')
    await expect(drawer).toBeHidden()
    await expect(ui.pill(page)).toBeFocused()
  })
})
