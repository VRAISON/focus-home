// Searching by what the checks last said: is:down, is:up, is:unmonitored.
// The states here are real: the server checked the pretend services on this machine.
import { app, expect, health, serviceLayout, test } from './health-support.ts'

test('is:down lists what is not responding, from real checks', async ({ page, ownerApi, services, useLayouts }) => {
  const layout = serviceLayout(services, ['Pantry', 'Cellar', 'Attic'], 'states')
  await useLayouts(layout)
  await health.revokeAll(ownerApi)
  services.set('pantry', 'up')
  services.set('cellar', 'down')
  await health.monitor(ownerApi, 'states', 'states-pantry')
  await health.monitor(ownerApi, 'states', 'states-cellar')
  await health.approve(ownerApi, [services.origin])
  await health.checkNow(ownerApi, 'states', 'states-pantry')
  // One failed check warns; the second means down.
  await health.checkNow(ownerApi, 'states', 'states-cellar')
  await health.checkNow(ownerApi, 'states', 'states-cellar')
  await expect.poll(() => health.state(ownerApi, 'states', 'states-cellar')).toBe('down')
  await expect.poll(() => health.state(ownerApi, 'states', 'states-pantry')).toBe('up')

  await app.openDashboard(page)
  const found = () =>
    page
      .locator('#search-results [role="option"][data-kind="app"] .font-medium')
      .allTextContents()
      .then((all) => all.map((t) => t.trim()))
  await app.actions.openSearch(page)
  await page.keyboard.type('is:down')
  await expect.poll(found).toEqual(['Cellar'])
  // The state is written beside the result too, not shown by colour alone.
  await expect(app.ui.searchOptions(page).first()).toContainText(/down|not responding/i)

  const input = app.ui.searchInput(page)
  await input.fill('is:up')
  await expect.poll(found).toEqual(['Pantry'])
  await input.fill('is:unmonitored')
  await expect.poll(found).toEqual(['Attic'])
  await input.fill('is:down pan')
  await expect(page.locator('[data-search-empty]')).toBeVisible()

  // The button for it says how many need attention, and writes the filter.
  await input.fill('')
  const attention = page.getByRole('group', { name: 'Filters' }).getByRole('button', { name: 'Needs attention (1)' })
  await attention.click()
  await expect(input).toHaveValue('is:problem ')
  await expect.poll(found).toEqual(['Cellar'])
})
