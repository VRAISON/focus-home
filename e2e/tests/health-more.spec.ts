// The parts of Settings, Monitoring and Diagnostics that need a fixture of their own: a certificate
// nobody signed, an integration that reads from a pretend device, and the report that is downloaded.
import fs from 'node:fs'
import https from 'node:https'
import type { AddressInfo } from 'node:net'
import { issueCertificate } from '../../tests/outbound.fixtures.ts'
import type { FixtureLayout } from '../fixtures/layouts.ts'
import { RANGES } from '../support/ports.ts'
import { expect, health, openDashboard, openSettings, serviceLayout, test, ui } from './health-support.ts'

test.use({ clockMode: 'real', frozenLiveData: false })

const CHANGE = { 'x-focus': '1' }

test.beforeEach(async ({ ownerApi, services }) => {
  await health.revokeAll(ownerApi)
  services.reset()
})

/** An https server on this machine with a certificate it signed itself. Uses the ports set aside for it (`RANGES.tls`). */
async function selfSignedServer() {
  const issued = issueCertificate({ subject: 'Pretend Camera Recorder', ips: ['127.0.0.1'] })
  const seen: string[] = []
  const server = https.createServer({ cert: issued.certPem, key: issued.keyPem }, (req, res) => {
    seen.push(`${req.method} ${req.url}`)
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end('ok')
  })
  for (let port = RANGES.tls.first; port <= RANGES.tls.last; port++) {
    const ok = await new Promise<boolean>((resolve) => {
      server.once('error', () => resolve(false))
      server.listen({ port, host: '127.0.0.1', exclusive: true }, () => resolve(true))
    })
    if (ok) break
    server.removeAllListeners('error')
  }
  if (!server.listening)
    throw new Error(`No free port between ${RANGES.tls.first} and ${RANGES.tls.last} for the https fixture.`)
  const port = (server.address() as AddressInfo).port
  return {
    issued,
    seen,
    origin: `https://127.0.0.1:${port}`,
    stop: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}

test('a certificate nobody signed is read, shown and accepted by the owner', async ({ page, ownerApi, useLayouts }) => {
  const device = await selfSignedServer()
  const layout: FixtureLayout = {
    id: 'health',
    name: 'Health',
    groups: [{ id: 'g', name: 'Services' }],
    apps: [{ id: 'recorder', name: 'Recorder', url: `${device.origin}/`, group: 'g' }],
    options: { ownerName: 'Robin', exampleData: false },
  }
  await useLayouts(layout).catch(async (err) => {
    await device.stop()
    throw err
  })
  try {
    await health.monitor(ownerApi, 'health', 'recorder')
    await health.approve(ownerApi, await health.pending(ownerApi))
    await health.checkNow(ownerApi, 'health', 'recorder')
    await health.checkNow(ownerApi, 'health', 'recorder')
    // Approved, but its certificate does not verify: that is a failure, never a quiet pass.
    expect(await health.state(ownerApi, 'health', 'recorder')).toBe('down')
    expect(device.seen, 'no request gets through an unverified connection').toEqual([])

    await openDashboard(page)
    await expect(ui.cardState(page, 'Recorder')).toHaveText(/^Down since/)
    await ui.pill(page).click()
    await expect(ui.drawer(page)).toContainText('certificate')
    await page.keyboard.press('Escape')

    const panel = await openSettings(page, 'Monitoring')
    const row = panel.locator('[data-approved-destinations] li', { hasText: device.origin })
    const open = row.getByRole('button', { name: `Certificate of ${device.origin}` })

    // Cancel changes nothing.
    await open.click()
    await expect(row).toContainText('Reading the certificate contacts')
    await expect(row).toContainText('ca folder')
    await row.getByRole('button', { name: 'Cancel' }).click()
    await expect(row.getByRole('button', { name: 'Read its certificate' })).toHaveCount(0)

    await open.click()
    await row.getByRole('button', { name: 'Read its certificate' }).click()
    await expect(row).toContainText('This certificate does not verify by itself')
    await expect(row).toContainText('Pretend Camera Recorder')
    const shown = (await row.locator('[data-fingerprint]').innerText()).replace(/[^0-9a-f]/gi, '').toLowerCase()
    expect(shown).toBe(device.issued.sha256)
    await row.getByRole('button', { name: 'Accept this certificate' }).click()
    await expect(row).toContainText('Only its confirmed certificate is accepted')

    await health.checkNow(ownerApi, 'health', 'recorder')
    await health.checkNow(ownerApi, 'health', 'recorder')
    expect(await health.state(ownerApi, 'health', 'recorder')).toBe('up')
    expect(device.seen.length).toBeGreaterThan(0)

    // With no files in the ca folder, reloading says so.
    await panel.getByRole('button', { name: 'Reload certificate authorities' }).click()
    await expect(panel.locator('[data-approved-destinations]')).toContainText(
      'There are no certificate authority files',
    )
  } finally {
    await device.stop()
  }
})

test('an integration shows what it will contact, and reads nothing until that is approved', async ({
  page,
  ownerApi,
  services,
  useLayouts,
}) => {
  test.setTimeout(90_000)
  await useLayouts(serviceLayout(services, ['Films']))
  services.set('stats', { body: { load: { cpu: 41.5 } } })
  const host = services.origin.replace('http://', '')
  try {
    await openDashboard(page)
    const panel = await openSettings(page, 'Monitoring')
    const section = panel.locator('[data-integrations]')
    await section.getByRole('button', { name: /^JSON endpoint/ }).click()
    const form = section.locator('[data-integration-form]')
    await form.getByLabel('Address', { exact: true }).fill(services.url('stats'))
    await form.getByLabel('Metrics', { exact: true }).fill('cpu | Processor | % | 100 | load.cpu')
    await form.getByRole('button', { name: 'Review what it will contact' }).click()
    await expect(form).toContainText(host)
    await expect(form).toContainText('not approved yet')
    await expect(form).toContainText('Saving approves these addresses')
    expect(services.seen('stats'), 'nothing is read before approval').toEqual([])

    await form.getByRole('button', { name: 'Approve and save' }).click()
    const saved = section.locator('li', { hasText: 'JSON endpoint' })
    await expect(saved).toContainText(/Live: 1 figure/, { timeout: 30_000 })
    expect(services.seen('stats').length).toBeGreaterThan(0)
    await expect(panel.locator('[data-approved-destinations]')).toContainText(host)

    // The figure reaches the dashboard with its unit and its source.
    await page.keyboard.press('Escape')
    const strip = ui.infrastructure(page)
    await expect(strip).toContainText('41.5')
    await expect(strip).toContainText('from JSON endpoint')

    // Revoking the destination stops it, and the integration says it is waiting.
    await health.revokeAll(ownerApi)
    const again = await openSettings(page, 'Monitoring')
    await expect(again.locator('[data-integrations] li', { hasText: 'JSON endpoint' })).toContainText(
      'Waiting for approval',
    )
  } finally {
    const list = (await (await ownerApi.get('/api/integrations')).json()) as { instances: { id: string }[] }
    for (const i of list.instances) await ownerApi.delete(`/api/integrations/${i.id}`, { headers: CHANGE, data: {} })
  }
})

test('the downloaded report leaves addresses out unless they are asked for', async ({
  page,
  ownerApi,
  services,
  server,
  useLayouts,
}) => {
  await useLayouts(serviceLayout(services, ['Films']))
  await health.monitor(ownerApi, 'health', 'health-films')
  await health.approve(ownerApi, await health.pending(ownerApi))
  await openDashboard(page)
  const panel = await openSettings(page, 'Diagnostics')
  const diag = panel.locator('[data-diagnostics]')
  await expect(diag).toContainText('Monitoring engine')

  const read = async () => {
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      diag.getByRole('link', { name: /Download report/ }).click(),
    ])
    const text = fs.readFileSync(await download.path(), 'utf8')
    return { name: download.suggestedFilename(), text, json: JSON.parse(text) as Record<string, any> }
  }
  const redacted = await read()
  expect(redacted.name).toBe('focus-home-diagnostics.json')
  expect(redacted.json.version).toBeTruthy()
  expect(redacted.json.monitoring.approvedTargets).toBe(1)
  // No destination, no observer name and no folder in the parts that describe the installation.
  expect(redacted.text).not.toContain(services.origin.replace('http://', ''))
  expect(redacted.json.dataDir.path).toBe('(hidden)')
  expect(redacted.json.runtime.observer).toBe('(hidden)')
  expect(redacted.json.runtime.destinations).toBeUndefined()
  expect(JSON.stringify(redacted.json.runtime.recentErrors)).not.toContain('127.0.0.1')

  await diag.getByRole('switch', { name: 'Show addresses' }).click()
  await expect(diag).toContainText('127.0.0.1')
  const full = await read()
  expect(full.name).toBe('focus-home-diagnostics-private.json')
  expect(full.text).toContain(services.origin.replace('http://', ''))
  expect(full.json.dataDir.path).toBe(server.dataDir)
})

test('"Copy for a bug report" never carries a folder or an address, even with addresses showing', async ({
  page,
  context,
  browserName,
  ownerApi,
  services,
  server,
  useLayouts,
}) => {
  test.skip(browserName !== 'chromium', 'reading the clipboard back needs a permission only Chromium grants to a test')
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await useLayouts(serviceLayout(services, ['Films']))
  await health.monitor(ownerApi, 'health', 'health-films')
  await health.approve(ownerApi, await health.pending(ownerApi))
  await openDashboard(page)
  const panel = await openSettings(page, 'Diagnostics')
  const diag = panel.locator('[data-diagnostics]')
  // The switch is on, and the copy is still the redacted one.
  await diag.getByRole('switch', { name: 'Show addresses' }).click()
  await expect(diag).toContainText('127.0.0.1')
  await diag.getByRole('button', { name: 'Copy for a bug report' }).click()
  await expect(page.getByText('Copied, with addresses left out.')).toBeVisible()
  const copied = await page.evaluate(() => navigator.clipboard.readText())
  expect(copied).toContain('FOCUS Home')
  expect(copied.length).toBeGreaterThan(200)
  expect(copied).not.toContain('127.0.0.1')
  expect(copied).not.toContain(server.dataDir)
  expect(copied).not.toMatch(/\/(private|var|tmp|Users|home)\//)
  expect(copied).not.toContain('the test server')
})

// The list of settings in the report hides folders and the listening address too.
test('the downloaded report hides folders in its settings list too', async ({ ownerApi, server }) => {
  const text = await (await ownerApi.get('/api/diagnostics?download=1')).text()
  expect(text).not.toContain(server.dataDir)
})

test('a stopped checker is called a monitoring problem, and an old result is called stale', async ({
  page,
  ownerApi,
  services,
  useLayouts,
}) => {
  await useLayouts(serviceLayout(services, ['Films', 'Notes']))
  await health.monitor(ownerApi, 'health', 'health-films')
  await health.approve(ownerApi, await health.pending(ownerApi))
  await expect.poll(() => health.state(ownerApi, 'health', 'health-films'), { timeout: 20_000 }).toBe('up')
  try {
    // The checker stops: the header says so at once, and never that all is well.
    await health.scheduler(ownerApi, { action: 'pause' })
    await openDashboard(page)
    await expect(ui.pill(page)).toContainText('Monitoring problem')
    await expect(ui.pill(page)).not.toContainText(/normal|All/i)
    const seen = services.seen('films').length
    await ui.pill(page).click()
    await expect(ui.drawer(page).getByRole('alert')).toContainText('has stopped answering')
    await page.keyboard.press('Escape')

    // A day later, by the server's reckoning: the last result is too old to trust.
    await health.scheduler(ownerApi, { action: 'pause', aheadMs: 86_400_000 })
    await page.reload()
    await expect(ui.cardState(page, 'Films')).toHaveText('Stale, was up')
    await expect(ui.cardState(page, 'Notes')).toHaveText('Not monitored')
    await ui.pill(page).click()
    const drawer = ui.drawer(page)
    await expect(drawer).toContainText('1 stale')
    await expect(drawer.locator('.health-row', { hasText: 'Films' }).first()).toContainText('Stale')
    expect(services.seen('films').length, 'nothing is checked while paused').toBe(seen)
  } finally {
    await health.scheduler(ownerApi, { action: 'resume' })
  }
  await expect.poll(() => health.state(ownerApi, 'health', 'health-films'), { timeout: 20_000 }).toBe('up')
})
