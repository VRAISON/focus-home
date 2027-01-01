// Settings, Diagnostics on a brand-new installation: nothing has been saved and nothing is monitored,
// so nothing may look like a problem and no check may be counted.
import { app, expect, test } from './access-support.ts'

test.use({ clockMode: 'real', role: 'visitor' })

test('a new installation shows no problem with the secrets key and counts no checks', async ({
  page,
  startFreshServer,
}) => {
  const fresh = await startFreshServer()
  await page.goto(fresh.baseURL)
  const welcome = await app.actions.completeSetup(page, app.readSetupCode(fresh), 'four unrelated calm words')
  await welcome.getByRole('button', { name: /^Explore the example/ }).click()
  await expect(app.ui.launchers(page).first()).toBeVisible()

  const panel = await app.actions.openSettings(page, 'Diagnostics')
  const diag = panel.locator('[data-diagnostics]')
  await expect(diag).toContainText('Monitoring engine')

  // No key yet is the normal state here: said in plain words, and not in the colour of a problem.
  const key = diag.locator('[data-secrets-key]')
  await expect(key).toHaveAttribute('data-secrets-key', 'not-made')
  await expect(key).toHaveText('Not made yet (it is made the first time you save a key)')
  const colours = await key.evaluate((el) => {
    const probe = document.createElement('span')
    probe.style.color = 'var(--bad-ink)'
    el.append(probe)
    const bad = getComputedStyle(probe).color
    probe.remove()
    return { bad, shown: getComputedStyle(el).color }
  })
  expect(colours.shown).not.toBe(colours.bad)

  // The example layout's entries are never contacted, so they are not checks.
  await expect(diag.locator('[data-checks-total]')).toHaveText('0')
  await expect(diag.locator('[data-example-entries]')).toHaveText(/^[1-9]\d*, never contacted$/)

  // The report for a bug says the same.
  const text = await (await page.request.get(`${fresh.baseURL}/api/diagnostics?format=text`)).text()
  expect(text).toContain('not made yet (it is made the first time you save a key)')
  expect(text).toMatch(/Health checks\s+0 applications/)
  expect(text).toMatch(/example entries\s+[1-9]\d* \(never contacted\)/i)
})
