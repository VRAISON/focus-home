// Settings, Layouts: sharing a layout as a file, and making a new layout from a file or a recipe.
import fs from 'node:fs'
import { app, expect, expectSound, layouts, smallTargets, test } from './assistant-support.ts'

const BACKUP_SENTENCE =
  'A share file has no passwords, keys or check settings. To move your whole installation, use a backup.'

test.describe('sharing a layout', () => {
  test('the file has no addresses unless asked for, and the preview is exactly the file', async ({ page, home }) => {
    await home.open(page)
    const panel = await home.settings(page, 'Layouts')
    const section = panel.locator('[data-share-section]')
    await expect(section).toContainText(BACKUP_SENTENCE)
    await expectSound(page, panel)
    if (page.viewportSize()!.width < 640) expect(await smallTargets(section, 44)).toEqual([])
    const opener = section.getByRole('button', { name: 'Share', exact: true })
    // Opened with the keyboard, so there is a place for focus to go back to in every browser.
    await opener.focus()
    await page.keyboard.press('Enter')

    const dialog = app.ui.dialog(page, 'Share a layout')
    await expect(dialog).toContainText(BACKUP_SENTENCE)
    const addresses = dialog.getByRole('checkbox', { name: /Include addresses/ })
    await expect(addresses).not.toBeChecked()
    await expect(
      dialog.getByText('the file reveals the host names of your services to anyone who gets it'),
    ).toBeVisible()
    await expect(dialog.getByLabel('Name in the file')).toHaveValue('Small')
    await dialog.getByLabel('Description (optional)').fill('Twelve household services in three groups.')
    await expectSound(page, dialog)
    if (page.viewportSize()!.width < 640) expect(await smallTargets(dialog.locator('.roomy').first(), 44)).toEqual([])
    await dialog.getByRole('button', { name: 'Preview the file' }).click()

    const preview = app.ui.dialog(page, 'Check the file before you share it')
    const leftOut = preview.locator('[data-left-out]')
    await expect(leftOut).toContainText('The addresses of all 12 apps.')
    await expect(leftOut).toContainText(
      'Passwords, keys, household members, assistant connections and who made the file',
    )
    const shown = await preview.locator('[data-share-file]').inputValue()
    await expectSound(page, preview)

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      preview.getByRole('button', { name: 'Download' }).click(),
    ])
    expect(download.suggestedFilename()).toBe('small.focus-layout.json')
    const text = fs.readFileSync(await download.path(), 'utf8')
    expect(text, 'what was previewed is what was downloaded').toBe(shown)
    const file = JSON.parse(text)
    expect(file.format).toBe('focus-home-share')
    expect(file.kind).toBe('layout')
    expect(file.description).toBe('Twelve household services in three groups.')
    expect(file.apps).toHaveLength(12)
    expect(file.apps.every((a: Record<string, unknown>) => !('link' in a) && !('url' in a) && !('id' in a))).toBe(true)
    expect(text).not.toContain('home.example')
    expect(text).not.toMatch(/https?:/)
    // Only the fields a share file is allowed to carry: nothing about checks, ids or sign-in.
    const allowed = new Set(['name', 'group', 'icon', 'tags', 'description', 'favorite'])
    expect(file.apps.flatMap((a: object) => Object.keys(a)).filter((k: string) => !allowed.has(k))).toEqual([])
    expect(Object.keys(file).sort()).toEqual([
      'apps',
      'description',
      'format',
      'groups',
      'kind',
      'name',
      'style',
      'version',
    ])

    // With addresses, by choice: a warning, and the links are in the file.
    await preview.getByRole('button', { name: 'Back' }).click()
    await addresses.check()
    await dialog.getByRole('button', { name: 'Preview the file' }).click()
    await expect(preview.getByText('This file contains your addresses.')).toBeVisible()
    await expect(preview.locator('[data-left-out]')).not.toContainText('The addresses of all 12 apps.')
    const withLinks = JSON.parse(await preview.locator('[data-share-file]').inputValue())
    expect(withLinks.apps.find((a: { name: string }) => a.name === 'Router').link).toBe('https://router.home.example/')

    // Copying puts the same text on the clipboard button's state; Escape closes and focus returns.
    await preview.getByRole('button', { name: 'Copy the text' }).click()
    await expect(preview.getByRole('button', { name: 'Copied' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(preview).toBeHidden()
    await expect(opener).toBeFocused()
  })

  test('a recipe has slots in place of app names', async ({ page, home }) => {
    await home.open(page)
    const panel = await home.settings(page, 'Layouts')
    await panel.locator('[data-share-section]').getByRole('button', { name: 'Share', exact: true }).click()
    const dialog = app.ui.dialog(page, 'Share a layout')
    await dialog.getByRole('button', { name: 'Recipe with empty slots' }).click()
    await expect(dialog.getByRole('checkbox', { name: /Use my app names as slot labels/ })).not.toBeChecked()
    await dialog.getByRole('button', { name: 'Preview the file' }).click()
    const preview = app.ui.dialog(page, 'Check the file before you share it')
    await expect(preview.locator('[data-left-out]')).toContainText('The names of your apps')
    const text = await preview.locator('[data-share-file]').inputValue()
    const file = JSON.parse(text)
    expect(file.kind).toBe('recipe')
    expect(file.slots).toHaveLength(12)
    expect(file.slots[0].label).toBe('Network 1')
    for (const name of ['Router', 'Film Library', 'Password Safe', 'home.example']) expect(text).not.toContain(name)
  })
})

test.describe('adding a layout from a recipe or a file', () => {
  test('a built-in recipe becomes a new layout, filled from your own apps', async ({ page, home }) => {
    await home.open(page)
    const panel = await home.settings(page, 'Layouts')
    await panel.locator('[data-share-section]').getByRole('button', { name: 'Add', exact: true }).click()
    const dialog = app.ui.dialog(page, 'Add from a file or recipe')
    await expect(dialog).toContainText(BACKUP_SENTENCE)
    await expect(dialog.locator('[data-recipe]')).toHaveCount(4)
    await expectSound(page, dialog)

    // Nothing chosen yet.
    await dialog.getByRole('button', { name: 'Continue' }).click()
    await expect(app.ui.problem(dialog)).toContainText('Choose a recipe, or a share file.')
    await dialog.getByRole('radio', { name: /^Troubleshooting/ }).check()
    await dialog.getByRole('button', { name: 'Continue' }).click()

    const preview = app.ui.dialog(page, 'Check what will be created')
    await expect(preview.getByLabel('Name of the new layout')).toHaveValue('Troubleshooting')
    await expect(preview.locator('[data-will-create]')).toContainText('Nothing you have is changed.')
    // The slot named like one of the owner's apps is filled in already; the others are the owner's choice.
    await expect(preview.getByLabel(/^Router/)).toHaveValue('router')
    await preview.getByLabel(/^Media server/).selectOption({ label: 'Film Library' })
    await preview.getByLabel(/^File server/).selectOption({ label: 'Storage Box' })
    await expect(preview.locator('[data-import-notes]')).toContainText('A slot you leave empty is skipped.')
    await expectSound(page, preview)
    if (page.viewportSize()!.width < 640) expect(await smallTargets(preview.locator('.roomy').first(), 44)).toEqual([])
    await preview.getByRole('button', { name: 'Create the new layout' }).click()

    const done = app.ui.dialog(page, 'Layout created')
    await expect(done.locator('[data-created]')).toContainText('“Troubleshooting” was created with')
    const state = await home.must('GET', '/api/state?profile=troubleshooting')
    expect(state.profiles.map((p: { name: string }) => p.name)).toEqual(['Small', 'Troubleshooting'])
    const names = state.profile.apps.map((a: { name: string }) => a.name)
    expect(names).toEqual(expect.arrayContaining(['Router', 'Film Library', 'Storage Box']))
    // The layout it was filled from is untouched.
    expect((await home.must('GET', '/api/state?profile=small')).profile.apps).toHaveLength(12)

    await done.getByRole('button', { name: 'Open the new layout' }).click()
    await expect(done).toBeHidden()
    await expect(app.ui.settingsPanel(page)).toBeHidden()
    await expect(app.ui.group(page, 'Check first')).toBeVisible()
    await expect(app.ui.launcher(page, 'Router')).toBeVisible()
  })

  test('a share file from another installation is previewed, then created with checks off and nothing overwritten', async ({
    page,
    home,
  }) => {
    // The file comes from this server's own export: the round trip a recipient would make.
    const exported = await home.must('POST', '/api/share/export', { layoutId: 'small', includeAddresses: false })
    await home.open(page)
    const panel = await home.settings(page, 'Layouts')
    await panel.locator('[data-share-section]').getByRole('button', { name: 'Add', exact: true }).click()
    const dialog = app.ui.dialog(page, 'Add from a file or recipe')
    await dialog.getByRole('radio', { name: /A share file someone gave you/ }).check()

    // Something that is not a share file is refused in plain words.
    await dialog.getByLabel('Or paste the text of the file').fill('{"hello": "world"}')
    await dialog.getByRole('button', { name: 'Continue' }).click()
    await expect(app.ui.problem(dialog)).toContainText('This is not a FOCUS Home share file.')

    // A real file, through the file chooser.
    await dialog.locator('input[type="file"]').setInputFiles({
      name: 'small.focus-layout.json',
      mimeType: 'application/json',
      buffer: Buffer.from(exported.text),
    })
    await expect(dialog.getByText('small.focus-layout.json')).toBeVisible()
    await dialog.getByRole('button', { name: 'Continue' }).click()

    const preview = app.ui.dialog(page, 'Check what will be created')
    // The name is taken: the new one gets another name, and the preview says nothing is overwritten.
    await expect(preview.getByLabel('Name of the new layout')).toHaveValue('Small (2)')
    const notes = preview.locator('[data-import-notes]')
    await expect(notes).toContainText(
      'A layout called "Small" already exists. The new one will be called "Small (2)". Nothing is overwritten.',
    )
    await expect(notes).toContainText('12 apps have no address. Add them after importing.')
    await expect(notes).toContainText('Checks are off for every imported app. Nothing is contacted by importing.')
    await expect(preview.locator('[data-will-create]')).toContainText('A new layout with 12 apps in up to 3 groups.')
    await expectSound(page, preview)
    await preview.getByRole('button', { name: 'Create the new layout' }).click()

    await expect(app.ui.dialog(page, 'Layout created').locator('[data-created]')).toContainText(
      '“Small (2)” was created with 12 apps.',
    )
    const state = await home.must('GET', '/api/state?profile=small-2')
    expect(state.profiles.map((p: { name: string }) => p.name)).toEqual(['Small', 'Small (2)'])
    expect(state.profile.apps).toHaveLength(12)
    expect(state.profile.apps.every((a: { url: string; health?: unknown }) => a.url === '' && !a.health)).toBe(true)
    const original = (await home.must('GET', '/api/state?profile=small')).profile
    expect(original.apps.map((a: { url: string }) => a.url)).toEqual(layouts.small().apps.map((a) => a.url))
  })
})
