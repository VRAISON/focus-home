// The form that adds or changes an application. Its promises: nothing is contacted while typing or
// on saving, a check is off until the owner switches it on, and a destination is contacted only
// after the owner approved exactly that destination.
//
// The server here is allowed to reach the pretend services on this machine (see health-support.ts),
// so "nothing was contacted" is measured where contacting would have been possible.
import { settle } from '../support/shots.ts'
import { edit, fitsWidth, seriousFindings, stored, tabTo } from './editing-support.ts'
import { app, expect, health, test } from './health-support.ts'

test.beforeEach(async ({ ownerApi, services }) => {
  await health.revokeAll(ownerApi)
  services.reset()
})

test.describe('adding an application', () => {
  test('with the keyboard alone, and nothing is contacted', async ({ page, ownerApi, services, network }) => {
    const link = services.url('pantry')
    await app.openDashboard(page)
    const offOrigin: string[] = []
    const sent: string[] = []
    page.on('request', (r) => {
      if (!r.url().startsWith(new URL(page.url()).origin)) offOrigin.push(r.url())
      else if (r.method() !== 'GET') sent.push(`${r.method()} ${new URL(r.url()).pathname}`)
    })

    await page.keyboard.press('e')
    await expect(edit.bar(page)).toBeVisible()
    await tabTo(page, 'Add application')
    await page.keyboard.press('Enter')
    const dialog = app.ui.dialog(page, 'Add application')
    await expect(dialog).toBeVisible()

    // The address has the focus. Typing it suggests a name without asking anyone.
    await expect(app.ui.field(dialog, 'Address')).toBeFocused()
    await page.keyboard.type(link)
    await expect(app.ui.field(dialog, 'Name')).not.toHaveValue('')
    expect(sent).toEqual([])
    await page.keyboard.press('Tab')
    await expect(app.ui.field(dialog, 'Name')).toBeFocused()
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('Pantry List')
    await page.keyboard.press('Enter')

    await expect(dialog).toBeHidden()
    await expect(edit.card(page, 'Pantry List')).toBeVisible()
    await expect(app.ui.toast(page)).toContainText('Added Pantry List')
    await edit.saved(page)
    const added = (await stored(ownerApi, 'small')).apps.find((a) => a.name === 'Pantry List')!
    expect(added.url).toBe(link)
    // Links only: no check was switched on, nothing waits for approval, and the service heard nothing.
    expect(added.health?.enabled ?? false).toBe(false)
    expect(await health.pending(ownerApi)).toEqual([])
    await page.waitForTimeout(1500)
    expect(services.totalSeen()).toBe(0)
    expect(offOrigin).toEqual([])
    expect(network.unexpected()).toEqual([])
    // The only thing sent was the layout itself.
    expect([...new Set(sent)]).toEqual(['PUT /api/profiles/small'])
  })

  test('the check is off by default; switched on, it names the destination and still contacts nothing', async ({
    page,
    ownerApi,
    services,
  }) => {
    await app.openDashboard(page)
    const dialog = await app.actions.openAddApplication(page)
    await app.ui.field(dialog, 'Address').fill(services.url('larder'))
    await app.ui.field(dialog, 'Name').fill('Larder')

    const check = dialog.getByRole('switch', { name: 'Check that it is up' })
    await expect(check).toHaveAttribute('aria-checked', 'false')
    await expect(dialog.locator('[data-check]')).toContainText('never contacts this application')
    await expect(dialog.locator('[data-destination]')).toHaveCount(0)

    await check.click()
    await expect(check).toHaveAttribute('aria-checked', 'true')
    // Exactly the destination the server would contact: scheme, host and port.
    await expect(dialog.locator('[data-destination]')).toHaveText(services.origin)
    const approve = dialog.getByRole('checkbox', { name: /^Approve .* when I save$/ })
    await expect(approve).not.toBeChecked()
    await expect(dialog.locator('[data-check]')).toContainText('Not approved: nothing is contacted')
    // Asking what would be contacted contacted nothing.
    expect(services.totalSeen()).toBe(0)

    await dialog.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(dialog).toBeHidden()
    await edit.saved(page)
    const added = (await stored(ownerApi, 'small')).apps.find((a) => a.name === 'Larder')!
    expect(added.health?.enabled).toBe(true)
    // The check waits for the owner: the destination is listed as not approved, and it heard nothing.
    expect(await health.pending(ownerApi)).toEqual([services.origin])
    await page.waitForTimeout(1500)
    expect(services.totalSeen()).toBe(0)
  })

  test('one explicit tick approves the destination on save, and only then is it contacted', async ({
    page,
    ownerApi,
    services,
  }) => {
    await app.openDashboard(page)
    const dialog = await app.actions.openAddApplication(page)
    await app.ui.field(dialog, 'Address').fill(services.url('cellar'))
    await app.ui.field(dialog, 'Name').fill('Cellar')
    await dialog.getByRole('switch', { name: 'Check that it is up' }).click()
    await dialog.getByRole('checkbox', { name: /^Approve .* when I save$/ }).check()
    await expect(dialog.locator('[data-check]')).toContainText('Saving approves this one destination')
    expect(services.totalSeen()).toBe(0)

    await dialog.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(dialog).toBeHidden()
    await expect.poll(() => health.pending(ownerApi)).toEqual([])
    await expect.poll(() => services.seen('cellar').length, { timeout: 15_000 }).toBeGreaterThan(0)
    // Only the application that was approved was asked.
    expect(services.totalSeen()).toBe(services.seen('cellar').length)
  })

  test('an address already approved says so and needs no second approval', async ({ page, ownerApi, services }) => {
    await health.approve(ownerApi, [services.origin])
    await app.openDashboard(page)
    const dialog = await app.actions.openAddApplication(page)
    await app.ui.field(dialog, 'Address').fill(services.url('attic'))
    await dialog.getByRole('switch', { name: 'Check that it is up' }).click()
    await expect(dialog.locator('[data-check]')).toContainText('You have already approved this destination')
    await expect(dialog.getByRole('checkbox', { name: /^Approve/ })).toHaveCount(0)
  })
})

test.describe('the link is checked before it is saved', () => {
  const REFUSED: [string, string, RegExp][] = [
    ['a link that runs script', 'javascript:alert(1)', /Links that start with "javascript:" are not allowed/],
    ['a link to a local file', 'file:///etc/hosts', /Links that start with "file:" are not allowed/],
    ['a link with a sign-in in it', 'https://robin:hunter2@films.home.example', /contains a user name or password/],
    ['a link with a space in it', 'https://films.home .example', /spaces or hidden characters/],
  ]
  for (const [what, link, reason] of REFUSED)
    test(`${what} is refused with the reason`, async ({ page, ownerApi }) => {
      await app.openDashboard(page)
      const dialog = await app.actions.openAddApplication(page)
      await app.ui.field(dialog, 'Address').fill(link)
      await app.ui.field(dialog, 'Name').fill('Not Safe')
      await page.keyboard.press('Enter')

      // The form stays, says why in the server's words, and puts the focus on the address.
      await expect(dialog).toBeVisible()
      await expect(dialog.locator('[data-link-problem]')).toHaveText(reason)
      await expect(app.ui.field(dialog, 'Address')).toHaveAttribute('aria-invalid', 'true')
      await expect(app.ui.field(dialog, 'Address')).toBeFocused()
      await page.waitForTimeout(700)
      expect((await stored(ownerApi, 'small')).apps.some((a) => a.name === 'Not Safe')).toBe(false)

      // Corrected, it saves.
      await app.ui.field(dialog, 'Address').fill('https://safe.home.example')
      await expect(dialog.locator('[data-link-problem]')).toHaveCount(0)
      await page.keyboard.press('Enter')
      await expect(dialog).toBeHidden()
      await expect
        .poll(async () => (await stored(ownerApi, 'small')).apps.find((a) => a.name === 'Not Safe')?.url)
        .toBe('https://safe.home.example')
    })

  test('a bare host gets its scheme shown before saving: http at home, https elsewhere', async ({ page, ownerApi }) => {
    await app.openDashboard(page)
    const dialog = await app.actions.openAddApplication(page)
    await app.ui.field(dialog, 'Address').fill('192.168.1.20:8096')
    await expect(dialog).toContainText('Will be saved as http://192.168.1.20:8096')
    await app.ui.field(dialog, 'Address').fill('photos.home.example/albums')
    await expect(dialog).toContainText('Will be saved as https://photos.home.example/albums')
    await app.ui.field(dialog, 'Name').fill('Albums')
    await page.keyboard.press('Enter')
    await expect(dialog).toBeHidden()
    await expect
      .poll(async () => (await stored(ownerApi, 'small')).apps.find((a) => a.name === 'Albums')?.url)
      .toBe('https://photos.home.example/albums')
  })

  test('a name is needed too', async ({ page }) => {
    await app.openDashboard(page)
    const dialog = await app.actions.openAddApplication(page)
    await app.ui.field(dialog, 'Address').fill('https://ledger.home.example')
    await app.ui.field(dialog, 'Name').fill('')
    await page.keyboard.press('Enter')
    await expect(dialog.getByRole('alert')).toHaveText('Give the application a name.')
    await expect(app.ui.field(dialog, 'Name')).toBeFocused()
  })
})

test.describe('help while typing', () => {
  test('an address that is already there is pointed out, by name and group', async ({ page, ownerApi }) => {
    await app.openDashboard(page)
    const dialog = await app.actions.openAddApplication(page)
    await app.ui.field(dialog, 'Address').fill('films.home.example/')
    await expect(dialog.locator('[data-duplicate]')).toContainText('Film Library is already in Media')
    // It is a warning, not a refusal.
    await app.ui.field(dialog, 'Name').fill('Films Again')
    await dialog.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(dialog).toBeHidden()
    await expect
      .poll(
        async () => (await stored(ownerApi, 'small')).apps.filter((a) => a.url.includes('films.home.example')).length,
      )
      .toBe(2)
  })

  test('name, icon and group are suggested from the address, in the browser', async ({ page }) => {
    await app.openDashboard(page)
    const dialog = await app.actions.openAddApplication(page)
    const requests: string[] = []
    page.on('request', (r) => requests.push(`${r.method()} ${r.url()}`))
    await app.ui.field(dialog, 'Address').pressSequentially('https://grafana.home.example', { delay: 5 })
    await expect(app.ui.field(dialog, 'Name')).toHaveValue('Grafana')
    await expect(dialog.locator('[data-suggested]')).toContainText('suggested from the address. Nothing was contacted.')
    // Not one request left the page while the address was typed: no lookup, no icon fetch.
    expect(requests.filter((r) => !/\/icons\//.test(r))).toEqual([])
    expect(requests.filter((r) => !r.includes(new URL(page.url()).origin))).toEqual([])

    // What the owner types is never replaced by a suggestion.
    await app.ui.field(dialog, 'Name').fill('Charts')
    await app.ui.field(dialog, 'Address').fill('https://prometheus.home.example')
    await expect(app.ui.field(dialog, 'Name')).toHaveValue('Charts')
  })

  test('a bare number address suggests no name; a word in its path does', async ({ page }) => {
    await app.openDashboard(page)
    const dialog = await app.actions.openAddApplication(page)
    const name = app.ui.field(dialog, 'Name')
    for (const address of ['http://127.0.0.1:18098/healthz', 'http://192.0.2.10:8080', '192.168.1.20']) {
      await app.ui.field(dialog, 'Address').fill(address)
      // The field stays empty and shows its example; "127" or "192" is nobody's name for anything.
      await expect(name).toHaveValue('')
      await expect(name).toHaveAttribute('placeholder', 'Film Library')
      await expect(dialog.getByText(/name.* suggested from the address/)).toHaveCount(0)
    }
    await app.ui.field(dialog, 'Address').fill('http://192.168.1.20:8080/recipes/')
    await expect(name).toHaveValue('Recipes')
  })

  test('the details are folded away at first; the icons are one stop for Tab', async ({ page }) => {
    await app.openDashboard(page)
    const dialog = await app.actions.openAddApplication(page)
    const more = dialog.getByRole('button', { name: /^More details/ })
    await expect(more).toHaveAttribute('aria-expanded', 'false')
    await expect(dialog.getByLabel('Description')).toHaveCount(0)
    await more.click()
    await expect(dialog.getByLabel('Description')).toBeVisible()
    await expect(dialog.getByLabel('Tags')).toBeVisible()
    await expect(dialog.getByRole('combobox', { name: /^Group/ })).toBeVisible()
    await expect(dialog.getByRole('switch', { name: 'Favorite' })).toBeVisible()

    const icons = dialog.getByRole('radiogroup', { name: /^Icons/ })
    await expect(icons.getByRole('radio').first()).toBeVisible()
    expect(await icons.locator('[role="radio"][tabindex="0"]').count()).toBe(1)
    await icons.locator('[role="radio"][tabindex="0"]').focus()
    await page.keyboard.press('ArrowRight')
    await expect(icons.getByRole('radio').nth(1)).toBeFocused()
    await page.keyboard.press('Space')
    await expect(icons.getByRole('radio').nth(1)).toHaveAttribute('aria-checked', 'true')
    expect(await icons.locator('[role="radio"][tabindex="0"]').count()).toBe(1)
  })
})

test.describe('leaving the form', () => {
  test('asks before throwing away what was typed', async ({ page }) => {
    await app.openDashboard(page)
    const dialog = await app.actions.openAddApplication(page)
    // Nothing typed: it simply closes.
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()

    await app.actions.openAddApplication(page)
    await app.ui.field(dialog, 'Address').fill('https://ledger.home.example')
    await page.keyboard.press('Escape')
    const question = page.getByRole('alertdialog', { name: 'Discard your changes?' })
    await expect(question).toBeVisible()
    await question.getByRole('button', { name: 'Keep editing' }).last().click()
    await expect(app.ui.field(dialog, 'Address')).toHaveValue('https://ledger.home.example')

    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await question.getByRole('button', { name: 'Discard changes' }).click()
    await expect(dialog).toBeHidden()
  })

  test('deleting from the form can be undone', async ({ page, ownerApi }) => {
    await app.openDashboard(page)
    await app.actions.enterEditMode(page)
    await edit.card(page, 'Router').click()
    const dialog = app.ui.dialog(page, 'Edit Router')
    await dialog.getByRole('button', { name: 'Delete' }).click()
    await expect(dialog).toBeHidden()
    await expect(app.ui.toast(page)).toContainText('Deleted Router')
    await edit.saved(page)
    expect((await stored(ownerApi, 'small')).apps.some((a) => a.name === 'Router')).toBe(false)
    await app.ui.toast(page).getByRole('button', { name: 'Undo' }).last().click()
    await expect.poll(async () => (await stored(ownerApi, 'small')).apps[0].name).toBe('Router')
  })
})

test.describe('the form on every screen', () => {
  test('nothing serious in the scan, with the details and the check open', async ({ page, services }) => {
    await app.openDashboard(page)
    const dialog = await app.actions.openAddApplication(page)
    await settle(page)
    expect(await seriousFindings(page)).toEqual([])
    await app.ui.field(dialog, 'Address').fill(services.url('shed'))
    await dialog.getByRole('button', { name: /^More details/ }).click()
    await dialog.getByRole('switch', { name: 'Check that it is up' }).click()
    await expect(dialog.locator('[data-destination]')).toBeVisible()
    await settle(page)
    expect(await seriousFindings(page)).toEqual([])
    expect(await fitsWidth(page)).toBe(true)
  })

  test('on a phone it is a sheet from the bottom, and Add stays in view', async ({ page }, testInfo) => {
    test.skip(testInfo.project.metadata.viewport !== 'mobile', 'Phone sizes only.')
    await app.openDashboard(page)
    const dialog = await app.actions.openAddApplication(page)
    await dialog.getByRole('button', { name: /^More details/ }).click()
    await settle(page)
    const box = (await dialog.boundingBox())!
    const view = page.viewportSize()!
    expect(Math.round(box.y + box.height)).toBeGreaterThanOrEqual(view.height - 1)
    expect(box.width).toBeGreaterThan(view.width - 20)
    // The content scrolls under the buttons; the buttons do not scroll away.
    await expect(dialog.getByRole('button', { name: 'Add', exact: true })).toBeInViewport({ ratio: 1 })
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeInViewport({ ratio: 1 })
  })
})
