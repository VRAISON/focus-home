import { expect, test } from '../support/fixtures.ts'

test.describe('search with the keyboard', () => {
  test('the shortcut opens search, arrows move, Enter opens the chosen application', async ({
    page,
    app,
    network,
    server,
  }) => {
    await app.openDashboard(page)

    // Cmd+K on macOS, Ctrl+K elsewhere, from anywhere on the page.
    await app.actions.openSearch(page)
    await expect(app.ui.searchInput(page)).toBeFocused()

    // "film" matches Film Library and Film Requests; nothing else in the small fixture.
    await page.keyboard.type('film')
    const options = app.ui.searchOptions(page)
    await expect(options.first()).toContainText('Film Library')
    await expect(options.nth(1)).toContainText('Film Requests')
    await expect(app.ui.searchActiveOption(page)).toContainText('Film Library')

    await page.keyboard.press('ArrowDown')
    await expect(app.ui.searchActiveOption(page)).toContainText('Film Requests')
    await page.keyboard.press('ArrowUp')
    await expect(app.ui.searchActiveOption(page)).toContainText('Film Library')
    await page.keyboard.press('ArrowDown')

    // Enter follows the link. The harness stops the request before it leaves the machine and keeps the address.
    network.expectAttempt('https://requests.home.example')
    await page.keyboard.press('Enter')
    await expect.poll(() => network.navigations().map((n) => n.url)).toEqual(['https://requests.home.example/'])

    // The dashboard itself never left its own origin.
    expect(new URL(page.url()).origin).toBe(server.baseURL)
  })

  test('Escape clears the text, then closes search', async ({ page, app }) => {
    await app.openDashboard(page)
    await app.actions.search(page, 'garden')
    await expect(app.ui.searchOptions(page).first()).toContainText('Garden Log')

    await page.keyboard.press('Escape')
    await expect(app.ui.searchInput(page)).toHaveValue('')
    await page.keyboard.press('Escape')
    await expect(app.ui.searchResults(page)).toBeHidden()
    await expect(app.ui.searchInput(page)).not.toBeFocused()
  })

  test('an exact name comes first', async ({ page, app }) => {
    await app.openDashboard(page)
    await app.actions.search(page, 'router')
    await expect(app.ui.searchOptions(page).first()).toContainText('Router')
  })
})
