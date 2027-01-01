// Settings on a phone and everywhere else: every section can be reached and used, nothing is cut off
// at the side, and the one setting that lets typed words leave the device is off until it is chosen.
import { SETTINGS_TABS } from '../support/app.ts'
import { expect, test } from '../support/fixtures.ts'
import { settle } from '../support/shots.ts'
import { fitsWidth, outsideWindow, seriousFindings, sidewaysScroll, smallTargets, stored } from './editing-support.ts'

test.describe('every section of Settings', () => {
  for (const tab of SETTINGS_TABS)
    test(`${tab.label}: fits the window, no sideways scrolling, nothing serious in the scan`, async ({ page, app }) => {
      await app.openDashboard(page)
      const panel = await app.actions.openSettings(page, tab.label)
      await settle(page)
      // The page behind does not grow sideways, no part of the panel needs a sideways scrollbar,
      // and every control is inside the window.
      expect(await fitsWidth(page)).toBe(true)
      expect(await sidewaysScroll(panel)).toEqual([])
      expect(await outsideWindow(panel)).toEqual([])
      expect(await seriousFindings(page)).toEqual([])
      // The section named in the list is the one showing, and it can be left with the keyboard.
      await expect(panel.locator('nav button[aria-current="page"]')).toHaveText(tab.label)
      await page.keyboard.press('Escape')
      await expect(panel).toBeHidden()
    })

  test('on a phone the list of sections wraps instead of scrolling, and every section is one touch away', async ({
    page,
    app,
  }, testInfo) => {
    test.skip(testInfo.project.metadata.viewport !== 'mobile', 'Phone sizes only.')
    await app.openDashboard(page)
    const panel = await app.actions.openSettings(page)
    const nav = panel.getByRole('navigation', { name: 'Settings sections' })
    const view = page.viewportSize()!
    for (const tab of SETTINGS_TABS) {
      const b = (await nav.getByRole('button', { name: tab.label, exact: true }).boundingBox())!
      expect(b.x, tab.label).toBeGreaterThanOrEqual(0)
      expect(b.x + b.width, tab.label).toBeLessThanOrEqual(view.width)
      expect(b.height, tab.label).toBeGreaterThanOrEqual(44)
    }
    expect(await nav.evaluate((n) => n.scrollWidth <= n.clientWidth + 1)).toBe(true)
  })

  for (const label of ['Appearance', 'Dashboard', 'Applications', 'Layouts'])
    test(`${label}: on a phone every control is large enough to touch`, async ({ page, app }, testInfo) => {
      test.skip(testInfo.project.metadata.viewport !== 'mobile', 'Phone sizes only.')
      await app.openDashboard(page)
      const panel = await app.actions.openSettings(page, label)
      await settle(page)
      const content = panel.locator('[data-settings-content]')
      // A switch is drawn small and takes touches on a larger area around it. That area is measured by
      // asking the page what is under a finger 21px above, below and beside its middle.
      const switches = await content.getByRole('switch').evaluateAll((els) =>
        els
          .map((el) => {
            el.scrollIntoView({ block: 'center' })
            const r = el.getBoundingClientRect()
            const [x, y] = [r.left + r.width / 2, r.top + r.height / 2]
            const hit = [
              [x, y - 21],
              [x, y + 21],
              [x - 21, y],
              [x + 21, y],
            ].every(([px, py]) => document.elementFromPoint(px, py) === el)
            return hit ? '' : `switch "${el.getAttribute('aria-label')}" takes touches on less than 44px`
          })
          .filter(Boolean),
      )
      expect(switches).toEqual([])
      const others = (await smallTargets(content, 44)).filter((t) => !/ 32x19$/.test(t))
      expect(others).toEqual([])
    })
})

test.describe('the settings of these sections do what they say', () => {
  test('a web search is off until the owner switches it on, and says where the words would go', async ({
    page,
    app,
    ownerApi,
  }) => {
    // What a fresh layout is stored with: the old default, which was never anybody's choice.
    expect((await stored(ownerApi, 'small')).settings.search.optedIn ?? false).toBe(false)

    await app.openDashboard(page)
    const panel = await app.actions.openSettings(page, 'Dashboard')
    const offer = panel.getByRole('switch', { name: 'Offer a web search' })
    await expect(offer).toHaveAttribute('aria-checked', 'false')
    await expect(panel).toContainText('Off. What you type in search never leaves this device.')
    await expect(panel.getByLabel('Search with')).toHaveCount(0)

    await offer.click()
    await expect(offer).toHaveAttribute('aria-checked', 'true')
    await expect(panel).toContainText('Picking it sends what you typed to duckduckgo.com.')
    await expect(panel).toContainText('Pressing Enter without picking it sends nothing.')
    // The choice is stored as the owner's own, and survives a reload.
    await expect
      .poll(async () => (await stored(ownerApi, 'small')).settings.search)
      .toMatchObject({
        web: true,
        optedIn: true,
      })
    await app.openDashboard(page)
    await app.actions.search(page, 'garden')
    await expect(page.locator('#search-results [data-kind="web"]')).toContainText('Search the web with DuckDuckGo')

    // And off again.
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    const again = await app.actions.openSettings(page, 'Dashboard')
    await again.getByRole('switch', { name: 'Offer a web search' }).click()
    await expect.poll(async () => (await stored(ownerApi, 'small')).settings.search.optedIn).toBe(false)
    await app.actions.closeSettings(page)
    await app.actions.search(page, 'garden')
    await expect(page.locator('#search-results [data-kind="web"]')).toHaveCount(0)
  })

  test('Applications lists what the layout holds, by group, and opens the form for one', async ({ page, app }) => {
    await app.openDashboard(page)
    const panel = await app.actions.openSettings(page, 'Applications')
    await expect(panel).toContainText('Film Library')
    await expect(panel).toContainText('Password Safe')
    await panel
      .getByRole('button', { name: /Film Library/ })
      .first()
      .click()
    await expect(app.ui.dialog(page, 'Edit Film Library')).toBeVisible()
  })

  test('the colour choices have names, not only colours', async ({ page, app }) => {
    await app.openDashboard(page)
    const panel = await app.actions.openSettings(page, 'Appearance')
    const unnamed = await panel
      .locator('[data-settings-content]')
      .locator('button, input, select')
      .evaluateAll((els) =>
        els
          .filter((e) => e.getClientRects().length > 0)
          .filter(
            (e) =>
              !(
                e.getAttribute('aria-label') ||
                e.getAttribute('aria-labelledby') ||
                (e as HTMLInputElement).labels?.length ||
                (e.textContent ?? '').trim()
              ),
          )
          .map((e) => e.outerHTML.slice(0, 90)),
      )
    expect(unnamed).toEqual([])
  })
})
