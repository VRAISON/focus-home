// "From site": the one button in the form that can lead to contacting an application.
// It first shows the exact destination, contacting nothing; only the owner's go-ahead fetches, once.
//
// The site here is a small server of this test's own on this machine, which counts what reaches it.
import http from 'node:http'
import type { Locator, Page } from '@playwright/test'
import { claimAny, HOST, RANGES } from '../support/ports.ts'
import { edit, saveElsewhere, stored } from './editing-support.ts'
import { app, expect, health, test } from './health-support.ts'

// A 1x1 PNG.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==',
  'base64',
)

interface Site {
  origin: string
  seen: string[]
  redirect: boolean
  stop(): Promise<void>
}

async function startSite(): Promise<Site> {
  const site: Site = { origin: '', seen: [], redirect: false, stop: async () => {} }
  const server = http.createServer((req, res) => {
    site.seen.push(req.url ?? '')
    if (site.redirect && req.url === '/favicon.ico') {
      res.writeHead(302, { location: '/elsewhere.png' })
      return res.end()
    }
    res.writeHead(200, { 'content-type': 'image/png' })
    res.end(PNG)
  })
  const port = await claimAny(RANGES.scripts)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen({ port, host: HOST, exclusive: true }, resolve)
  })
  site.origin = `http://${HOST}:${port}`
  site.stop = () => new Promise((resolve) => server.close(() => resolve()))
  return site
}

let site: Site
// `page` is asked for so that the layouts are in place before one of them is changed.
test.beforeEach(async ({ ownerApi, page: _page }) => {
  await health.revokeAll(ownerApi)
  site = await startSite()
  // The Router of the small layout now lives at the test's own site.
  const l = await stored(ownerApi, 'small')
  l.apps[0].url = `${site.origin}/`
  await saveElsewhere(ownerApi, l)
})
test.afterEach(async () => site.stop())

async function openIcons(page: Page): Promise<Locator> {
  await app.openDashboard(page)
  await app.actions.enterEditMode(page)
  await edit.card(page, 'Router').click()
  const dialog = app.ui.dialog(page, 'Edit Router')
  await dialog.getByRole('button', { name: /^More details/ }).click()
  return dialog
}

test('asking shows the exact destination and contacts nothing; declining contacts nothing', async ({ page }) => {
  const dialog = await openIcons(page)
  await dialog.getByRole('button', { name: 'From site' }).click()
  const ask = dialog.locator('[data-icon-ask]')
  await expect(ask).toContainText(
    `FOCUS will contact ${site.origin} once to read its icon. Nothing else is contacted and redirects are not followed.`,
  )
  expect(site.seen).toEqual([])
  await ask.getByRole('button', { name: 'Do not contact it' }).click()
  await expect(ask).toHaveCount(0)
  await page.waitForTimeout(500)
  expect(site.seen).toEqual([])
})

test('an address at home that is not an approved destination is not contacted, and there is no way round', async ({
  page,
}) => {
  const dialog = await openIcons(page)
  await dialog.getByRole('button', { name: 'From site' }).click()
  await dialog.locator('[data-icon-ask]').getByRole('button', { name: 'Contact it once' }).click()
  await expect(dialog.locator('[data-icon-problem]')).toHaveText(
    'That address is on your home network and is not an approved destination, so it was not contacted. You can approve it under Settings, Monitoring.',
  )
  await expect(dialog.locator('[data-icon-ask]')).toHaveCount(0)
  await page.waitForTimeout(500)
  expect(site.seen).toEqual([])
})

test('after the go-ahead for an approved destination it is contacted exactly once, and the icon is kept', async ({
  page,
  ownerApi,
}) => {
  await health.approve(ownerApi, [site.origin])
  const dialog = await openIcons(page)
  await dialog.getByRole('button', { name: 'From site' }).click()
  await expect(dialog.locator('[data-icon-ask]')).toBeVisible()
  expect(site.seen).toEqual([])
  await dialog.locator('[data-icon-ask]').getByRole('button', { name: 'Contact it once' }).click()
  await expect(dialog.locator('[data-icon-ask]')).toHaveCount(0)
  await expect(dialog.locator('[data-icon-problem]')).toHaveCount(0)
  await expect.poll(() => site.seen).toEqual(['/favicon.ico'])

  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toBeHidden()
  await expect.poll(async () => (await stored(ownerApi, 'small')).apps[0]).toMatchObject({ name: 'Router' })
  await expect
    .poll(async () => ((await stored(ownerApi, 'small')).apps[0] as unknown as { icon?: string }).icon ?? '')
    .toMatch(/^file:/)
  // Once, and nothing since.
  expect(site.seen).toEqual(['/favicon.ico'])
})

test('a redirect is not followed, and says so', async ({ page, ownerApi }) => {
  await health.approve(ownerApi, [site.origin])
  site.redirect = true
  const dialog = await openIcons(page)
  await dialog.getByRole('button', { name: 'From site' }).click()
  await dialog.locator('[data-icon-ask]').getByRole('button', { name: 'Contact it once' }).click()
  await expect(dialog.locator('[data-icon-problem]')).toHaveText(
    'The site answered with a redirect to somewhere else. It was not followed, and no icon was kept.',
  )
  expect(site.seen).toEqual(['/favicon.ico'])
})
