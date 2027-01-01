// The form judges a link by the same rule as the server, including the extra kinds of link this
// installation allows (here: ssh), so it never refuses what the server would accept, or the reverse.
import { test as base, expect } from '../support/fixtures.ts'
import { claimPort, RANGES } from '../support/ports.ts'
import { startServer } from '../support/server.ts'
import { stored } from './editing-support.ts'

const test = base.extend({
  server: [
    // biome-ignore lint/correctness/noEmptyPattern: Playwright requires an object pattern here, even an empty one
    async ({}, use, workerInfo) => {
      const port = await claimPort(RANGES.app, workerInfo.parallelIndex)
      const server = await startServer({ port, env: { FOCUS_LINK_SCHEMES: 'ssh' } })
      await use(server)
      await server.stop()
    },
    { scope: 'worker', timeout: 60_000 },
  ],
})

test('a kind of link the owner allowed is accepted; one that was not allowed is refused with the reason', async ({
  page,
  app,
  ownerApi,
}) => {
  await app.openDashboard(page)
  const dialog = await app.actions.openAddApplication(page)
  await app.ui.field(dialog, 'Address').fill('vnc://desk.home.example')
  await app.ui.field(dialog, 'Name').fill('Desk Screen')
  await page.keyboard.press('Enter')
  await expect(dialog.locator('[data-link-problem]')).toContainText('Links that start with "vnc:" are not allowed')

  await app.ui.field(dialog, 'Address').fill('ssh://shed.home.example')
  await expect(dialog.locator('[data-link-problem]')).toHaveCount(0)
  await page.keyboard.press('Enter')
  await expect(dialog).toBeHidden()
  await expect
    .poll(async () => (await stored(ownerApi, 'small')).apps.find((a) => a.name === 'Desk Screen')?.url)
    .toBe('ssh://shed.home.example')
})
