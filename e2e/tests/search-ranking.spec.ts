// What search finds, in which order, and what it never does by itself.
//
// The promises: what is typed stays in the browser; Enter opens an application or does nothing; a web
// search is a separate, named last result that exists only after the owner switched it on, and it is
// never the result Enter would take.
import type { APIRequestContext, Page } from '@playwright/test'
import { type FixtureLayout, smallLayout } from '../fixtures/layouts.ts'
import { expect, FIXED_NOW, test } from '../support/fixtures.ts'
import { settle } from '../support/shots.ts'
import { fitsWidth, saveElsewhere, seriousFindings, stored } from './editing-support.ts'

/**
 * The small layout plus eight applications that each match the word "lamp" in a different way:
 * by the whole name, the start of the name, a later word, the middle of a word, the host, a tag and
 * the description. Listed here in the reverse of the order search should show them.
 */
function lampLayout(): FixtureLayout {
  const l = smallLayout()
  const add = (name: string, host: string, more: Partial<FixtureLayout['apps'][number]> = {}) =>
    l.apps.push({ id: `lamp-${host}`, name, url: `https://${host}.home.example`, group: 'household', ...more })
  add('Good Night', 'night', { description: 'Turns every lamp off' })
  add('Evening Scene', 'evening', { tags: ['lamp'] })
  add('Bright Room', 'lamp')
  add('Clamp Meter', 'meter')
  add('Hall Lamp Switch', 'hall')
  add('Lamp Timer', 'timer')
  add('Lamp Works', 'works', { favourite: true })
  add('Lamp', 'lights')
  return { ...l, id: 'lamps', name: 'Lamps' }
}

test.use({ layout: lampLayout() })

const names = (page: Page) =>
  page
    .locator('#search-results [role="option"][data-kind="app"] .font-medium')
    .allTextContents()
    .then((all) => all.map((t) => t.trim()))

/** Sets the search settings of the layout the way Settings would store them. */
async function searchSettings(api: APIRequestContext, search: Record<string, unknown>): Promise<void> {
  const l = await stored(api, 'lamps')
  await saveElsewhere(api, { ...l, settings: { ...l.settings, search: { ...l.settings.search, ...search } } })
}

/** A search page of this house, on a name that cannot exist outside the test. */
const HOUSE_SEARCH = { engine: 'custom', customUrl: 'https://search.home.example/find?q=%s' }

test.describe('the order of results', () => {
  test('the kind of match decides: name, start of name, later word, inside a word, host, tag, description', async ({
    page,
    app,
  }) => {
    await app.openDashboard(page)
    await app.actions.search(page, 'lamp')
    expect(await names(page)).toEqual([
      'Lamp',
      // Both names start with the word; the favourite comes first.
      'Lamp Works',
      'Lamp Timer',
      'Hall Lamp Switch',
      'Clamp Meter',
      'Bright Room',
      'Evening Scene',
      'Good Night',
    ])
    // Enter would open the first one.
    await expect(app.ui.searchActiveOption(page)).toContainText('Lamp')
    await expect(page.locator('[data-search-count]')).toHaveText('8 applications found.')
  })

  test('what was opened lately on this device moves up among equals, never past a better match', async ({
    page,
    app,
  }) => {
    await app.openDashboard(page)
    await page.evaluate(
      (at) => localStorage.setItem('focus.launches', JSON.stringify({ 'lamp-timer': { n: 12, at } })),
      FIXED_NOW.getTime(),
    )
    await app.actions.openSearch(page)
    // Before anything is typed: this device's own history.
    await expect(page.getByRole('group', { name: 'Recently opened' }).getByRole('option')).toHaveText([/Lamp Timer/])
    await page.keyboard.type('lamp')
    await expect
      .poll(() => names(page).then((n) => n.slice(0, 4)))
      .toEqual(['Lamp', 'Lamp Timer', 'Lamp Works', 'Hall Lamp Switch'])
  })

  const SLIPS: [typed: string, why: string, first: string[]][] = [
    ['routr', 'a missing letter', ['Router']],
    ['flim', 'two letters swapped', ['Film Library', 'Film Requests']],
    ['pasword', 'a missing double letter', ['Password Safe']],
    ['gardem', 'a wrong letter', ['Garden Log']],
    ['requsets', 'swapped letters in a later word', ['Film Requests']],
    ['lmap', 'a slip: the favourite, the whole name, then the others', ['Lamp Works', 'Lamp', 'Lamp Timer']],
  ]
  for (const [typed, why, first] of SLIPS)
    test(`a typing slip still finds it: "${typed}" (${why})`, async ({ page, app }) => {
      await app.openDashboard(page)
      await app.actions.search(page, typed)
      expect((await names(page)).slice(0, first.length)).toEqual(first)
    })

  test('every word has to match', async ({ page, app }) => {
    await app.openDashboard(page)
    await app.actions.search(page, 'film req')
    expect(await names(page)).toEqual(['Film Requests'])
    // A host and a tag count as well.
    await app.ui.searchInput(page).fill('recipes')
    await expect.poll(() => names(page)).toEqual(['Recipe Box'])
    await app.ui.searchInput(page).fill('nas')
    await expect.poll(() => names(page).then((n) => n[0])).toBe('Storage Box')
  })
})

test.describe('nothing leaves by itself', () => {
  test('Enter with no match does nothing: no request, no page change, no web search offered', async ({
    page,
    app,
    network,
  }) => {
    await app.openDashboard(page)
    const before = page.url()
    const requests: string[] = []
    // A piece of the application's own font, fetched from the application itself when a character
    // is drawn for the first time (the curly quotes in the message), is not a request that leaves.
    const ownFont = (url: string) => {
      const u = new URL(url)
      return u.origin === new URL(before).origin && /^\/assets\/[\w.-]+\.woff2$/.test(u.pathname)
    }
    page.on('request', (r) => {
      if (!ownFont(r.url())) requests.push(`${r.method()} ${r.url()}`)
    })
    const opened: string[] = []
    page.context().on('page', (p) => opened.push(p.url()))

    await app.actions.openSearch(page)
    await page.keyboard.type('my bank statement 2027')
    await expect(page.locator('[data-search-empty]')).toContainText('No application matches “my bank statement 2027”.')
    await expect(page.locator('[data-search-empty]')).toContainText('Pressing Enter does nothing')
    await expect(page.locator('[data-search-count]')).toHaveText('No application matches.')
    await expect(app.ui.searchOptions(page)).toHaveCount(0)
    await expect(page.locator('[data-kind="web"]')).toHaveCount(0)
    await expect(app.ui.searchInput(page)).not.toHaveAttribute('aria-activedescendant', /.+/)

    await page.keyboard.press('Enter')
    await page.keyboard.press('ControlOrMeta+Enter')
    await page.waitForTimeout(400)

    expect(page.url()).toBe(before)
    expect(requests).toEqual([])
    expect(opened).toEqual([])
    expect(network.navigations()).toEqual([])
    expect(network.unexpected()).toEqual([])
    // The words are still there, to be corrected.
    await expect(app.ui.searchInput(page)).toHaveValue('my bank statement 2027')
  })

  test('the setting a fresh installation came with does not count as the owner switching it on', async ({
    page,
    app,
    ownerApi,
  }) => {
    // `web: true` was the old default. Without the owner's own choice beside it, nothing is offered.
    await searchSettings(ownerApi, { web: true, optedIn: false, ...HOUSE_SEARCH })
    await app.openDashboard(page)
    await app.actions.search(page, 'lamp')
    await expect(page.locator('[data-kind="web"]')).toHaveCount(0)
    await app.ui.searchInput(page).fill('nothing here')
    await expect(page.locator('[data-search-empty]')).toBeVisible()
    await expect(page.locator('[data-kind="web"]')).toHaveCount(0)
  })

  test('switched on, the web search is the last result, says where the words go, and is never preselected', async ({
    page,
    app,
    ownerApi,
    network,
  }) => {
    await searchSettings(ownerApi, { web: true, optedIn: true, ...HOUSE_SEARCH })
    await app.openDashboard(page)

    // With applications found: they come first and Enter takes the first of them.
    await app.actions.search(page, 'garden')
    const web = page.locator('#search-results [role="option"][data-kind="web"]')
    await expect(web).toHaveCount(1)
    await expect(app.ui.searchOptions(page).last()).toHaveAttribute('data-kind', 'web')
    await expect(web).toContainText('Search the web with search.home.example for “garden”')
    await expect(web).toContainText('Sends what you typed to search.home.example.')
    await expect(page.getByRole('group', { name: 'On the web (leaves this device)' })).toBeVisible()
    await expect(app.ui.searchActiveOption(page)).toContainText('Garden Log')

    // With none found: the web search is there, but nothing is chosen, and Enter still does nothing.
    await app.ui.searchInput(page).fill('weather tomorrow')
    await expect(web).toContainText('for “weather tomorrow”')
    await expect(app.ui.searchActiveOption(page)).toHaveCount(0)
    await page.keyboard.press('Enter')
    await page.waitForTimeout(300)
    expect(network.navigations()).toEqual([])

    // Only choosing it sends the words. The harness stops the request and keeps the address.
    await page.keyboard.press('ArrowDown')
    await expect(app.ui.searchActiveOption(page)).toHaveAttribute('data-kind', 'web')
    network.expectAttempt(/^https:\/\/search\.home\.example\//)
    await page.keyboard.press('Enter')
    await expect
      .poll(() => network.navigations().map((n) => n.url))
      .toEqual(['https://search.home.example/find?q=weather%20tomorrow'])
  })

  test('filters are not sent along: only the words are', async ({ page, app, ownerApi }) => {
    await searchSettings(ownerApi, { web: true, optedIn: true, ...HOUSE_SEARCH })
    await app.openDashboard(page)
    await app.actions.openSearch(page)
    await page.keyboard.type('group:media tuner')
    await expect(page.locator('[data-kind="web"]')).toContainText('for “tuner”')
    // Filters alone are not a question for the web.
    await app.ui.searchInput(page).fill('group:media')
    await expect(app.ui.searchOptions(page).first()).toBeVisible()
    await expect(page.locator('[data-kind="web"]')).toHaveCount(0)
  })
})

test.describe('filters', () => {
  test('group:, tag: and is:favorite narrow the list, alone or with words', async ({ page, app }) => {
    await app.openDashboard(page)
    await app.actions.search(page, 'group:media')
    // Filters alone keep the order of the layout.
    expect(await names(page)).toEqual(['Film Library', 'Music Room', 'Photo Album', 'Film Requests'])
    await expect(page.locator('[data-search-count]')).toHaveText('4 applications found.')

    const input = app.ui.searchInput(page)
    await input.fill('group:media film')
    await expect.poll(() => names(page)).toEqual(['Film Library', 'Film Requests'])
    await input.fill('tag:video')
    await expect.poll(() => names(page)).toEqual(['Film Library', 'Film Requests'])
    await input.fill('tag:video group:network')
    await expect(page.locator('[data-search-empty]')).toBeVisible()
    await input.fill('is:favorite group:network')
    await expect.poll(() => names(page)).toEqual(['Router', 'Storage Box'])
    // The older word for a group still works.
    await input.fill('category:network is:fav')
    await expect.poll(() => names(page)).toEqual(['Router', 'Storage Box'])
  })

  test('a filter that means nothing is named instead of being ignored', async ({ page, app }) => {
    await app.openDashboard(page)
    await app.actions.openSearch(page)
    await page.keyboard.type('is:blue')
    await expect(page.locator('[data-search-empty]')).toContainText('“is:blue” is not a filter. Try is:down')
  })

  test('the filter buttons write the same words, and take them away again', async ({ page, app }) => {
    await app.openDashboard(page)
    await app.actions.openSearch(page)
    const filters = page.getByRole('group', { name: 'Filters' })
    const media = filters.getByRole('button', { name: 'Media', exact: true })
    await expect(media).toHaveAttribute('aria-pressed', 'false')
    await media.click()
    // A space follows, so the next word can be typed at once.
    await expect(app.ui.searchInput(page)).toHaveValue('group:media ')
    await expect(app.ui.searchInput(page)).toBeFocused()
    await expect(media).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(() => names(page)).toEqual(['Film Library', 'Music Room', 'Photo Album', 'Film Requests'])

    await filters.getByRole('button', { name: 'Favorites' }).click()
    await expect(app.ui.searchInput(page)).toHaveValue('group:media is:favorite ')
    await expect.poll(() => names(page)).toEqual(['Film Library'])

    await page.keyboard.type('fi')
    await expect.poll(() => names(page)).toEqual(['Film Library'])
    await media.click()
    await expect(app.ui.searchInput(page)).not.toHaveValue(/group:/)
    await expect(media).toHaveAttribute('aria-pressed', 'false')

    // A tag button, from the tags the layout uses most.
    await app.ui.searchInput(page).fill('')
    await filters.getByRole('button', { name: '#video' }).click()
    await expect(app.ui.searchInput(page)).toHaveValue('tag:video ')
    await expect.poll(() => names(page)).toEqual(['Film Library', 'Film Requests'])
  })
})

test.describe('with the keyboard', () => {
  test('the slash key opens search from the page, but is a plain character inside a field', async ({ page, app }) => {
    await app.openDashboard(page)
    await page.locator('body').click({ position: { x: 5, y: 5 } })
    await page.keyboard.press('/')
    await expect(app.ui.searchInput(page)).toBeFocused()
    await expect(app.ui.searchInput(page)).toHaveValue('')
    await page.keyboard.type('a/b')
    await expect(app.ui.searchInput(page)).toHaveValue('a/b')
  })

  test('Ctrl or Cmd with Enter opens the chosen application in a new tab and keeps this page', async ({
    page,
    app,
    network,
  }) => {
    await app.openDashboard(page)
    const here = page.url()
    await app.actions.search(page, 'garden')
    network.expectAttempt('https://garden.home.example')
    const [tab] = await Promise.all([page.context().waitForEvent('page'), page.keyboard.press('ControlOrMeta+Enter')])
    await expect.poll(() => network.navigations().map((n) => n.url)).toEqual(['https://garden.home.example/'])
    expect(page.url()).toBe(here)
    await tab.close()
    // Opening it was noted on this device only, for next time.
    expect(await page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('focus.launches') ?? '{}')))).toEqual([
      'garden-log',
    ])
  })

  test('the arrow keys stop at both ends and the chosen result is announced from the search box', async ({
    page,
    app,
  }) => {
    await app.openDashboard(page)
    await app.actions.search(page, 'film')
    const input = app.ui.searchInput(page)
    await expect(input).toHaveAttribute('aria-expanded', 'true')
    const first = await app.ui.searchOptions(page).first().getAttribute('id')
    await expect(input).toHaveAttribute('aria-activedescendant', first!)
    await page.keyboard.press('ArrowUp')
    await expect(app.ui.searchActiveOption(page)).toContainText('Film Library')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    await expect(app.ui.searchActiveOption(page)).toContainText('Film Requests')
    // Typing again starts from the first result.
    await page.keyboard.press('Backspace')
    await expect(app.ui.searchActiveOption(page)).toContainText('Film Library')
    // Focus never leaves the box.
    await expect(input).toBeFocused()
  })

  test('the number found is said after each change', async ({ page, app }) => {
    await app.openDashboard(page)
    const count = page.locator('[data-search-count]')
    await expect(count).toHaveAttribute('aria-live', 'polite')
    await app.actions.openSearch(page)
    await expect(count).toHaveText('')
    await page.keyboard.type('film')
    await expect(count).toHaveText('2 applications found.')
    await page.keyboard.type(' lib')
    await expect(count).toHaveText('1 application found.')
    await page.keyboard.type('xx')
    await expect(count).toHaveText('No application matches.')
  })
})

test.describe('search on every screen', () => {
  test('nothing serious in the scan with results, with filters and with nothing found', async ({ page, app }) => {
    await app.openDashboard(page)
    await app.actions.search(page, 'lamp')
    await settle(page)
    expect(await seriousFindings(page)).toEqual([])
    await app.ui.searchInput(page).fill('group:media is:favorite')
    await settle(page)
    expect(await seriousFindings(page)).toEqual([])
    await app.ui.searchInput(page).fill('nothing like this')
    await expect(page.locator('[data-search-empty]')).toBeVisible()
    await settle(page)
    expect(await seriousFindings(page)).toEqual([])
    expect(await fitsWidth(page)).toBe(true)
  })

  test('on a phone the results and the filter buttons are large enough to touch', async ({ page, app }, testInfo) => {
    test.skip(testInfo.project.metadata.viewport !== 'mobile', 'Phone sizes only.')
    await app.openDashboard(page)
    await app.ui.searchInput(page).click()
    await page.keyboard.type('film')
    await expect(app.ui.searchOptions(page).first()).toBeVisible()
    await settle(page)
    const small = await page
      .locator('search')
      .locator('[role="option"], [role="group"][aria-label="Filters"] button')
      .evaluateAll((els) =>
        els
          .map((e) => ({
            name: (e.textContent ?? '').trim().slice(0, 30),
            h: Math.round(e.getBoundingClientRect().height),
          }))
          .filter((e) => e.h < 44),
      )
    expect(small).toEqual([])
    expect(await fitsWidth(page)).toBe(true)
  })
})
