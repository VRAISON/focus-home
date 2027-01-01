// Settings, Assistant access: the switch, connecting an assistant, the credential shown once, the
// connection test, revoking, replacing and removing a connection, and approving launch links.
import { app, expect, expectSound, smallTargets, test } from './assistant-support.ts'

const SECRET = /^fha_[A-Za-z0-9_-]{32,128}$/

test.describe('assistant access', () => {
  test('is off until the owner switches it on, and says what that means first', async ({ page, home }) => {
    await home.open(page)
    const panel = await home.settings(page, 'Assistant access')
    const tab = panel.locator('[data-assistant]')
    await expect(tab).toHaveAttribute('data-assistant', 'off')

    // The explanation comes before the switch, and is there while everything is still off.
    await expect(panel.getByText('a program such as Claude Code, running on your own computer')).toBeVisible()
    await expect(panel.getByText('What it reads leaves this server.')).toBeVisible()
    await expect(panel.getByText('usually, to the company that runs the assistant')).toBeVisible()
    await expect(panel.getByText('change anything: a draft waits until you approve it here')).toBeVisible()
    const toggle = panel.getByRole('switch', { name: 'Let assistants connect' })
    await expect(toggle).toHaveAttribute('aria-checked', 'false')
    await expect(panel.getByText('Off. Nothing can be read by an assistant.')).toBeVisible()
    await expect(panel.getByRole('button', { name: 'Connect an assistant' })).toHaveCount(0)
    expect((await home.must('GET', '/api/assistant')).enabled).toBe(false)
    await expectSound(page, panel)

    // Keyboard only: the switch is reached and turned with the keyboard.
    await toggle.focus()
    await page.keyboard.press('Space')
    await expect(tab).toHaveAttribute('data-assistant', 'on')
    await expect(toggle).toHaveAttribute('aria-checked', 'true')
    await expect(panel.getByRole('button', { name: 'Connect an assistant' })).toBeVisible()
    await expect(panel.getByText('No assistant is connected')).toBeVisible()
    expect((await home.must('GET', '/api/assistant')).enabled).toBe(true)
    await expectSound(page, panel)
    if (page.viewportSize()!.width < 640) expect(await smallTargets(tab, 44)).toEqual([])
  })

  test('connect: status only by default, the credential is shown once, and the test line follows the first whoami', async ({
    page,
    home,
  }) => {
    await home.enable()
    await home.open(page)
    const panel = await home.settings(page, 'Assistant access')
    await panel.getByRole('button', { name: 'Connect an assistant' }).click()
    const dialog = app.ui.dialog(page, 'Connect an assistant')
    await expect(dialog).toBeVisible()
    // Focus is managed by the dialog: it lands on the first field.
    await expect(dialog.getByLabel('Name', { exact: true })).toBeFocused()

    // Permissions are plain choices: the first is always on, the others start off, each says what it reveals.
    const always = dialog.getByRole('checkbox', { name: /Whether things are up/ })
    await expect(always).toBeChecked()
    await expect(always).toBeDisabled()
    for (const name of [/Names and groups/, /What happened before/, /Launch links/, /Draft a layout/])
      await expect(dialog.getByRole('checkbox', { name })).not.toBeChecked()
    await expect(dialog.getByText('Reveals what you run.')).toBeVisible()
    await expect(dialog.getByText('Reveals when things were down.')).toBeVisible()
    await expect(dialog.getByText('Reveals where your services are.')).toBeVisible()
    // One layout exists, so it is the one chosen.
    await expect(dialog.getByRole('checkbox', { name: 'Small', exact: true })).toBeChecked()
    await expect(dialog.getByLabel('Stops working after')).toHaveValue('90')
    await expectSound(page, dialog)
    if (page.viewportSize()!.width < 640) expect(await smallTargets(dialog.locator('.roomy').first(), 44)).toEqual([])

    // A name is needed.
    await dialog.getByRole('button', { name: 'Create the credential' }).click()
    await expect(app.ui.problem(dialog)).toContainText('Give the connection a name')

    await dialog.getByLabel('Name', { exact: true }).fill('Laptop, Claude Code')
    await dialog.getByLabel('Stops working after').selectOption('30')
    await dialog.getByRole('button', { name: 'Create the credential' }).click()

    const shown = app.ui.dialog(page, 'Credential created')
    await expect(shown).toBeVisible()
    const secret = (await shown.locator('[data-handover] code').first().innerText()).trim()
    expect(secret).toMatch(SECRET)
    // The exact next steps, with this server's own address and no credential in any command.
    await expect(
      shown.getByText('node <path-to>/focus-home/mcp/dist/focus-mcp.js login', { exact: true }),
    ).toBeVisible()
    await expect(
      shown.getByText(
        `claude mcp add --env FOCUS_URL=${home.url} --env FOCUS_ALLOW_LOOPBACK_HTTP=1 --transport stdio focus-home -- node <path-to>/focus-home/mcp/dist/focus-mcp.js`,
        { exact: true },
      ),
    ).toBeVisible()
    await expect(
      shown.getByText(
        `FOCUS_URL=${home.url} FOCUS_ALLOW_LOOPBACK_HTTP=1 node <path-to>/focus-home/mcp/dist/focus-mcp.js test`,
        { exact: true },
      ),
    ).toBeVisible()
    for (const line of await shown.locator('.copy-line code').allInnerTexts())
      if (line.trim() !== secret) expect(line).not.toContain('fha_')
    await expectSound(page, shown)

    // Nothing has tested the connection yet.
    const line = shown.locator('[data-connection-test]')
    await expect(line).toContainText('Waiting for a connection test.')
    await expect(line).toHaveAttribute('data-connection-test', '')

    // The assistant's side: `focus-mcp test` asks the server who it is.
    const who = await home.assistant(secret, '/whoami')
    expect(who.status).toBe(200)
    expect(who.json.credential.name).toBe('Laptop, Claude Code')
    expect(who.json.credential.scopes).toEqual(['status'])
    await expect(line).toContainText('Connection test passed.', { timeout: 15_000 })
    await expect(line).toHaveAttribute('data-connection-test', 'ok')

    // Once tested, closing asks nothing.
    await shown.getByRole('button', { name: 'Done' }).click()
    await expect(shown).toBeHidden()

    const row = panel.locator('[data-connection="Laptop, Claude Code"]')
    await expect(row.getByText('Works', { exact: true })).toBeVisible()
    await expect(row).toContainText('Whether things are up')
    await expect(row).not.toContainText('Names and groups')
    await expect(row).toContainText('Small')
    await expect(row).toContainText('a connection test')
    await expect(row).toContainText('1 time')
    await expect(row.locator('[data-last-test]')).toContainText('Passed')

    // Shown once: the credential is nowhere on the page, nowhere in what the server says, and not after a reload.
    expect(await page.content()).not.toContain(secret)
    expect(JSON.stringify(await home.must('GET', '/api/assistant'))).not.toContain(secret)
    expect(JSON.stringify(await home.must('GET', '/api/assistant/credentials'))).not.toContain('fha_')
    await page.reload()
    await home.settings(page, 'Assistant access')
    await expect(page.locator('[data-connection="Laptop, Claude Code"]')).toBeVisible()
    expect(await page.content()).not.toContain('fha_')
    const stored = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))
    expect(stored).not.toContain('fha_')
  })

  test('closing before the credential was tested asks first; an unfinished form asks too', async ({ page, home }) => {
    await home.enable()
    await home.open(page)
    const panel = await home.settings(page, 'Assistant access')
    const opener = panel.getByRole('button', { name: 'Connect an assistant' })
    // Opened with the keyboard, so there is a place for focus to go back to in every browser.
    await opener.focus()
    await page.keyboard.press('Enter')
    const dialog = app.ui.dialog(page, 'Connect an assistant')
    await dialog.getByLabel('Name', { exact: true }).fill('Desk')
    await page.keyboard.press('Escape')
    const discard = page.getByRole('alertdialog', { name: 'Stop connecting this assistant?' })
    await expect(discard).toBeVisible()
    await discard.getByRole('button', { name: 'Keep editing' }).last().click()
    await expect(dialog.getByLabel('Name', { exact: true })).toHaveValue('Desk')

    await dialog.getByRole('button', { name: 'Create the credential' }).click()
    const shown = app.ui.dialog(page, 'Credential created')
    await expect(shown.locator('[data-handover] code').first()).toBeVisible()
    await shown.getByRole('button', { name: 'Done' }).click()
    const ask = page.getByRole('alertdialog', { name: 'Have you copied the credential?' })
    await expect(ask).toBeVisible()
    await expect(ask.getByRole('button', { name: 'Go back' }).last()).toBeFocused()
    await ask.getByRole('button', { name: 'Go back' }).last().click()
    await expect(shown.locator('[data-handover] code').first()).toBeVisible()
    await page.keyboard.press('Escape')
    await ask.getByRole('button', { name: 'Yes, close' }).click()
    await expect(shown).toBeHidden()
    // Focus goes back to where the dialog was opened from.
    await expect(opener).toBeFocused()
    await expect(panel.locator('[data-connection="Desk"] [data-last-test]')).toContainText('Not run yet')
  })

  test('change what a connection sees, then revoke it in two steps and remove it', async ({ page, home }) => {
    await home.enable()
    const laptop = await home.connect('Laptop', ['status'])
    expect((await home.assistant(laptop.secret, '/layouts')).json.items[0].name).toBeUndefined()
    await home.open(page)
    const panel = await home.settings(page, 'Assistant access')
    const row = panel.locator('[data-connection="Laptop"]')

    await row.getByRole('button', { name: 'Change what it sees' }).click()
    await row.getByRole('checkbox', { name: /Names and groups/ }).check()
    await row.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(row.locator('dl')).toContainText('Names and groups')
    // Access is checked on every request: the same credential now gets names.
    expect((await home.assistant(laptop.secret, '/layouts')).json.items[0].name).toBe('Small')

    // Revoking takes two presses; Escape withdraws the question.
    await row.getByRole('button', { name: 'Revoke Laptop' }).click()
    await expect(row.getByRole('button', { name: 'Yes, revoke Laptop' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(row.getByRole('button', { name: 'Revoke Laptop' })).toBeVisible()
    expect((await home.assistant(laptop.secret, '/whoami')).status).toBe(200)
    await row.getByRole('button', { name: 'Revoke Laptop' }).click()
    await row.getByRole('button', { name: 'Yes, revoke Laptop' }).click()
    await expect(row.getByText('Revoked', { exact: true })).toBeVisible()
    const refused = await home.assistant(laptop.secret, '/whoami')
    expect(refused.status).toBe(401)
    expect(refused.json.error.code).toBe('revoked')
    await expect(row.getByRole('button', { name: 'Change what it sees' })).toHaveCount(0)
    await expectSound(page, panel)

    await row.getByRole('button', { name: 'Remove from the list: Laptop' }).click()
    await row.getByRole('button', { name: 'Yes, remove Laptop' }).click()
    await expect(row).toHaveCount(0)
    expect((await home.must('GET', '/api/assistant')).credentials).toEqual([])
  })

  test('replacing the credential shows a new one once and stops the old one at once', async ({ page, home }) => {
    await home.enable()
    const laptop = await home.connect('Laptop', ['status'])
    await home.open(page)
    const panel = await home.settings(page, 'Assistant access')
    const row = panel.locator('[data-connection="Laptop"]')
    await row.getByRole('button', { name: 'Replace the credential of Laptop' }).click()
    await row.getByRole('button', { name: 'Yes, stop the old one now' }).click()

    const shown = app.ui.dialog(page, 'New credential')
    await expect(shown).toBeVisible()
    const next = (await shown.locator('[data-handover] code').first().innerText()).trim()
    expect(next).toMatch(SECRET)
    expect(next).not.toBe(laptop.secret)
    expect((await home.assistant(laptop.secret, '/whoami')).status).toBe(401)
    await expect(shown.locator('[data-connection-test]')).toContainText('Waiting for a connection test.')
    expect((await home.assistant(next, '/whoami')).status).toBe(200)
    await expect(shown.locator('[data-connection-test]')).toContainText('Connection test passed.', { timeout: 15_000 })
    await shown.getByRole('button', { name: 'Done' }).click()
    await expect(shown).toBeHidden()
    expect(await page.content()).not.toContain(next)
  })

  test('with access switched off again, connections are shown as paused and are refused', async ({ page, home }) => {
    await home.enable()
    const laptop = await home.connect('Laptop', ['status'])
    await home.open(page)
    const panel = await home.settings(page, 'Assistant access')
    await panel.getByRole('switch', { name: 'Let assistants connect' }).click()
    await expect(panel.locator('[data-assistant]')).toHaveAttribute('data-assistant', 'off')
    await expect(panel.locator('[data-connection="Laptop"]')).toContainText('Paused: assistant access is off')
    await expect(panel.getByRole('button', { name: 'Connect an assistant' })).toHaveCount(0)
    const refused = await home.assistant(laptop.secret, '/whoami')
    expect(refused.status).toBe(403)
    expect(refused.json.error.code).toBe('disabled')
  })

  test('launch links: the exact address is shown, approved per app, and flagged when it changes', async ({
    page,
    home,
  }) => {
    await home.enable()
    const laptop = await home.connect('Laptop', ['status', 'catalog', 'links'])
    const apps = (await home.assistant(laptop.secret, '/apps?limit=100')).json.items as { id: string; name: string }[]
    const router = apps.find((a) => a.name === 'Router')!
    expect((await home.assistant(laptop.secret, `/apps/${router.id}`)).json.app.link).toBeUndefined()

    await home.open(page)
    const panel = await home.settings(page, 'Assistant access')
    const links = panel.getByRole('region', { name: 'Launch links' })
    const item = links.locator('[data-link-app="Router"]')
    await expect(item).toContainText('https://router.home.example/')
    const tick = item.getByRole('checkbox')
    await expect(tick).not.toBeChecked()
    await tick.check()
    await expect(tick).toBeChecked()
    expect((await home.assistant(laptop.secret, `/apps/${router.id}`)).json.app.link).toBe(
      'https://router.home.example/',
    )
    await expectSound(page, panel)

    // The owner changes the address: the approval no longer holds, and the list says so.
    const state = await home.must('GET', '/api/state')
    const profile = state.profile
    profile.apps.find((a: { name: string }) => a.name === 'Router').url = 'https://gateway.home.example/'
    await home.must('PUT', `/api/profiles/${profile.id}`, profile)
    expect((await home.assistant(laptop.secret, `/apps/${router.id}`)).json.app.link).toBeUndefined()
    await page.reload()
    const again = (await home.settings(page, 'Assistant access')).getByRole('region', { name: 'Launch links' })
    const changed = again.locator('[data-link-app="Router"]')
    await expect(changed).toContainText('https://gateway.home.example/')
    await expect(changed).toContainText('The address changed after you approved it')
    await expect(changed.getByRole('checkbox')).not.toBeChecked()
    await changed.getByRole('checkbox').check()
    await expect(changed).not.toContainText('The address changed after you approved it')
    expect((await home.assistant(laptop.secret, `/apps/${router.id}`)).json.app.link).toBe(
      'https://gateway.home.example/',
    )
  })

  test('a household member has no assistant settings and cannot reach them', async ({ page, home, context }) => {
    const sam = await app.addHouseholdMember(home.api, {
      name: 'Sam',
      layouts: ['small'],
      password: app.throwawayPassword(),
    })
    await context.clearCookies()
    await page.goto(home.url)
    await app.actions.signInAsMember(page, 'Sam', { password: sam.password! })
    await app.actions.chooseOwnPassword(page, app.throwawayPassword())
    await app.ui.searchInput(page).waitFor({ state: 'visible' })
    await app.ui.settingsButton(page).click()
    await expect(app.ui.settingsPanel(page).locator('nav button')).toHaveText(
      app.MEMBER_SETTINGS_TABS.map((t) => t.label),
    )
    expect((await page.request.get(`${home.url}/api/assistant`)).status()).toBe(403)
    expect((await page.request.get(`${home.url}/api/assistant/proposals`)).status()).toBe(403)
  })
})
