// Bringing in what the owner already has: paste or upload, review, then add.
//
// The promises: the wizard reads only what it is given; the review says that nothing will be
// contacted and nothing is; a link that is not safe is shown with the reason and cannot be added;
// what is already there starts unticked; and one Undo takes a whole import back.
//
// The server here may reach the pretend services on this machine (see health-support.ts), so
// "nothing was contacted" is measured where contacting would have been possible.
import type { Locator, Page } from '@playwright/test'
import { emptyLayout, smallLayout } from '../fixtures/layouts.ts'
import { settle } from '../support/shots.ts'
import { edit, fitsWidth, seriousFindings, shapeOf, stored, storedLayouts } from './editing-support.ts'
import { app, expect, health, test } from './health-support.ts'
import { MIXED, SAMPLES, type Sample } from './import-support.ts'

const rows = (dialog: Locator) => dialog.getByRole('list', { name: 'Applications found' }).getByRole('listitem')
const rowOf = (dialog: Locator, name: string) =>
  rows(dialog).filter({ has: dialog.page().getByLabel(new RegExp(`^(Include ${name}|${name} cannot be added)$`)) })
const found = (dialog: Locator) =>
  rows(dialog).evaluateAll((items) =>
    items.map(
      (li) =>
        li.querySelector<HTMLInputElement>('input:not([type="checkbox"])')?.value ??
        li.querySelector('.font-medium')?.textContent ??
        '',
    ),
  )
const addButton = (dialog: Locator) => dialog.getByRole('button', { name: /^Add \d* ?to / })

/** Gives the first step its content, by paste or as a file, and goes to the review. */
async function review(page: Page, dialog: Locator, s: Pick<Sample, 'source' | 'content' | 'file' | 'host'>) {
  await dialog.getByRole('group', { name: 'What you are importing' }).getByRole('button', { name: s.source }).click()
  if (s.host) await dialog.getByLabel('Host the containers run on (for Docker Compose)').fill(s.host)
  if (s.file) {
    await dialog
      .getByLabel('File to import')
      .setInputFiles({ name: s.file, mimeType: 'text/plain', buffer: Buffer.from(s.content) })
    await expect(dialog).toContainText(`${s.file} was read in this browser.`)
    await expect(dialog.getByLabel('Content to import')).toHaveValue(s.content)
  } else await dialog.getByLabel('Content to import').fill(s.content)
  await dialog.getByRole('button', { name: 'Review' }).click()
  await expect(dialog.getByRole('button', { name: 'Back' })).toBeVisible()
  void page
}

test.beforeEach(async ({ ownerApi, services }) => {
  await health.revokeAll(ownerApi)
  services.reset()
})

test.describe('every kind of source ends in the same review', () => {
  for (const s of SAMPLES)
    test(`${s.source}${s.file ? ` (uploaded as ${s.file})` : ' (pasted)'}`, async ({ page, ownerApi, network }) => {
      await app.openDashboard(page)
      const dialog = await app.actions.openImport(page)
      await expect(dialog).toContainText('Step 1 of 2')
      await expect(dialog).toContainText('It does not scan your network, it contacts none of the addresses')
      await review(page, dialog, s)

      await expect(dialog).toContainText('Step 2 of 2: review')
      await expect(dialog).toContainText(`in ${s.source === 'CSV, JSON or YAML' ? 'csv' : s.source.toLowerCase()}`)
      await expect(dialog.locator('[data-nothing-contacted]')).toContainText(
        'Nothing will be contacted. Importing adds links only: no check is switched on and no destination is approved.',
      )
      const listed = await found(dialog)
      // DNS records give host names; everything else gives the names that were written.
      const expected = s.source === 'DNS records' ? s.finds.map((n) => `${n}.home.example`) : s.finds
      expect(listed).toEqual(expected)

      // A DNS record only says that a name exists, so those start unticked and say why.
      if (s.source === 'DNS records') {
        await expect(rows(dialog).first()).toContainText('Check that it is a web page')
        await expect(addButton(dialog)).toBeDisabled()
        for (const n of expected) await dialog.getByLabel(`Include ${n}`, { exact: true }).check()
      }
      await expect(dialog.getByRole('status')).toHaveText(`${s.finds.length} of ${s.finds.length} ticked`)
      await addButton(dialog).click()
      await expect(dialog).toBeHidden()
      await expect(app.ui.toast(page)).toContainText(`Imported ${s.finds.length} applications into Small`)

      await expect.poll(async () => (await stored(ownerApi, 'small')).apps.length).toBe(12 + s.finds.length)
      const after = await stored(ownerApi, 'small')
      const added = after.apps.slice(12)
      const [name, url] = s.one
      const one = added.find((a) => a.name === (s.source === 'DNS records' ? `${name}.home.example` : name))!
      expect(one.url.replace(/\/$/, '')).toBe(url)
      // Links only.
      expect(added.filter((a) => a.health)).toEqual([])
      expect(JSON.stringify(added)).not.toContain('not-a-real-password')
      expect(await health.pending(ownerApi)).toEqual([])
      expect(network.unexpected()).toEqual([])
    })
})

test.describe('the review', () => {
  test('a link that is not safe is shown with the reason and cannot be ticked; repeats start unticked', async ({
    page,
    ownerApi,
  }) => {
    await app.openDashboard(page)
    const dialog = await app.actions.openImport(page)
    await review(page, dialog, { source: 'Work it out for me', content: MIXED })

    await expect(rows(dialog)).toHaveCount(7)
    const kinds = await rows(dialog).evaluateAll((items) => items.map((li) => li.getAttribute('data-row')))
    expect(kinds).toEqual(['ok', 'duplicate', 'duplicate', 'unsafe', 'unsafe', 'unsafe', 'ok'])

    // Not safe: the server's own reason, a tick box that cannot be used, and no link to click.
    const REASONS: [string, RegExp][] = [
      ['Run Script', /Not added: Links that start with "javascript:" are not allowed/],
      ['Local File', /Not added: Links that start with "file:" are not allowed/],
      ['With Sign-in', /Not added: The link contains a user name or password/],
    ]
    for (const [name, reason] of REASONS) {
      const row = rowOf(dialog, name)
      await expect(row).toContainText(reason)
      const tick = row.getByRole('checkbox')
      await expect(tick).toBeDisabled()
      await expect(tick).not.toBeChecked()
      await expect(row.getByRole('link')).toHaveCount(0)
      await expect(row.getByRole('combobox')).toHaveCount(0)
    }
    // The password that was in the file is not repeated on the screen.
    await expect(dialog).not.toContainText('hunter2')
    await expect(rowOf(dialog, 'With Sign-in')).toContainText('https://…@vault.home.example')

    // Already there, and twice in the list: both say so and start unticked, but may be ticked.
    await expect(rowOf(dialog, 'Films Again')).toContainText('Already in Small')
    await expect(rowOf(dialog, 'Seed Catalog Copy')).toContainText('Repeated in this list')
    await expect(rowOf(dialog, 'Films Again').getByRole('checkbox')).not.toBeChecked()
    await expect(rowOf(dialog, 'Seed Catalog Copy').getByRole('checkbox')).not.toBeChecked()
    await expect(dialog).toContainText('2 already there or repeated: left unticked.')
    await expect(dialog).toContainText('3 with a link that is not safe: cannot be added.')
    await expect(dialog.getByRole('status')).toHaveText('2 of 4 ticked')

    // "Tick all" cannot tick what is not safe.
    await dialog.getByRole('button', { name: 'Tick all', exact: true }).click()
    await expect(dialog.getByRole('status')).toHaveText('4 of 4 ticked')
    for (const [name] of REASONS) await expect(rowOf(dialog, name).getByRole('checkbox')).not.toBeChecked()
    await dialog.getByRole('button', { name: 'Untick all' }).click()
    await expect(addButton(dialog)).toBeDisabled()
    await dialog.getByLabel('Include Seed Catalog', { exact: true }).check()
    await dialog.getByLabel('Include Rain Gauge', { exact: true }).check()

    // A name can be put right before adding, and a group chosen.
    await dialog.getByLabel('Name for http://192.168.1.61:8080/').fill('Rain Meter')
    await dialog.getByLabel('Group for Rain Meter').selectOption({ label: 'Household' })
    await addButton(dialog).click()
    await expect(dialog).toBeHidden()

    await expect.poll(async () => (await stored(ownerApi, 'small')).apps.length).toBe(14)
    const after = await stored(ownerApi, 'small')
    expect(after.apps.slice(12).map((a) => a.name)).toEqual(['Seed Catalog', 'Rain Meter'])
    expect(after.categories.find((c) => c.id === after.apps[13].categoryId)?.name).toBe('Household')
    expect(JSON.stringify(after)).not.toMatch(/javascript:|file:\/\/|hunter2/)
  })

  test('a plain list of addresses shows its unsafe lines too, locked, with the reason', async ({ page, ownerApi }) => {
    await app.openDashboard(page)
    const dialog = await app.actions.openImport(page)
    await review(page, dialog, {
      source: 'List of addresses',
      content: [
        'Seed Catalog, https://seeds.home.example',
        'Run Script, javascript:alert(1)',
        'Local File, file:///etc/hosts',
        'Inline Page, data:text/html,hello',
      ].join('\n'),
    })
    await expect(rows(dialog)).toHaveCount(4)
    const kinds = await rows(dialog).evaluateAll((items) => items.map((li) => li.getAttribute('data-row')))
    expect(kinds).toEqual(['ok', 'unsafe', 'unsafe', 'unsafe'])
    for (const scheme of ['javascript', 'file', 'data'])
      await expect(dialog).toContainText(`Not added: Links that start with "${scheme}:" are not allowed`)
    for (const tick of await rows(dialog).filter({ hasText: 'Not added:' }).getByRole('checkbox').all()) {
      await expect(tick).toBeDisabled()
      await expect(tick).not.toBeChecked()
    }
    await expect(dialog).toContainText('3 with a link that is not safe: cannot be added.')
    await expect(addButton(dialog)).toHaveText('Add 1 to Small')
    await addButton(dialog).click()
    await expect(dialog).toBeHidden()
    await expect.poll(async () => (await stored(ownerApi, 'small')).apps.length).toBe(13)
    expect(JSON.stringify(await stored(ownerApi, 'small'))).not.toMatch(/javascript:|file:\/\/|data:text/)
  })

  test('nothing is added before Add, and Back keeps what was pasted', async ({ page, ownerApi }) => {
    const before = shapeOf(await stored(ownerApi, 'small'))
    await app.openDashboard(page)
    const dialog = await app.actions.openImport(page)
    await review(page, dialog, SAMPLES[0])
    await dialog.getByRole('button', { name: 'Back' }).click()
    await expect(dialog.getByLabel('Content to import')).toHaveValue(SAMPLES[0].content)
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toBeHidden()
    await page.waitForTimeout(700)
    expect(shapeOf(await stored(ownerApi, 'small'))).toEqual(before)
  })

  test('something that holds no application says so and stays on the first step', async ({ page }) => {
    await app.openDashboard(page)
    const dialog = await app.actions.openImport(page)
    await dialog.getByLabel('Content to import').fill('just a note to myself, nothing to import')
    await dialog.getByRole('button', { name: 'Review' }).click()
    await expect(dialog.getByRole('alert')).toHaveText('Nothing that looks like an application was found in that.')
    await expect(dialog.getByLabel('Content to import')).toBeVisible()
  })
})

test.describe('where an import goes, and taking it back', () => {
  test('Undo takes the whole import back, its new groups included; Redo brings it back', async ({ page, ownerApi }) => {
    const before = shapeOf(await stored(ownerApi, 'small'))
    await app.openDashboard(page)
    const dialog = await app.actions.openImport(page)
    // Homepage config: three applications in two groups the layout does not have.
    await review(page, dialog, SAMPLES[4])
    await addButton(dialog).click()
    await expect(dialog).toBeHidden()
    await expect.poll(async () => (await stored(ownerApi, 'small')).apps.length).toBe(15)
    const imported = await stored(ownerApi, 'small')
    expect(imported.categories.map((c) => c.name)).toEqual(['Network', 'Media', 'Household', 'Workshop', 'Cellar'])

    const toast = app.ui.toast(page)
    await expect(toast).toContainText('Imported 3 applications into Small')
    await toast.getByRole('button', { name: 'Undo' }).last().click()
    await expect(toast).toContainText('Undone: Imported 3 applications into Small')
    await expect.poll(async () => shapeOf(await stored(ownerApi, 'small'))).toEqual(before)

    // The same step is in the editing strip's history.
    await page.keyboard.press('Escape')
    await app.actions.enterEditMode(page)
    await edit.bar(page).getByRole('button', { name: /^Redo/ }).click()
    await expect.poll(async () => shapeOf(await stored(ownerApi, 'small'))).toEqual(shapeOf(imported))
  })

  test('into a new layout: it is made, named, filled and shown; the old one is untouched', async ({
    page,
    ownerApi,
  }) => {
    const before = shapeOf(await stored(ownerApi, 'small'))
    await app.openDashboard(page)
    const dialog = await app.actions.openImport(page)
    await review(page, dialog, { source: 'Work it out for me', content: MIXED })
    await expect(rowOf(dialog, 'Films Again')).toContainText('Already in Small')

    await dialog.getByLabel('Add to layout').selectOption({ label: 'A new layout…' })
    await dialog.getByLabel('Name of the new layout').fill('Garden Shed')
    // A new layout holds nothing, so only the repeat inside the list is still marked.
    await expect(rowOf(dialog, 'Films Again')).not.toContainText('Already in')
    await expect(rowOf(dialog, 'Films Again').getByRole('checkbox')).toBeChecked()
    await expect(rowOf(dialog, 'Seed Catalog Copy')).toContainText('Repeated in this list')
    await expect(addButton(dialog)).toHaveText('Add 3 to Garden Shed')
    await addButton(dialog).click()
    await expect(dialog).toBeHidden()
    await expect(app.ui.toast(page)).toContainText('Imported 3 applications into Garden Shed')

    await expect
      .poll(async () => (await storedLayouts(ownerApi)).map((l) => `${l.name}: ${l.apps}`).sort())
      .toEqual(['Garden Shed: 3', 'Small: 12'])
    expect(shapeOf(await stored(ownerApi, 'small'))).toEqual(before)
    // The new layout is the one on screen.
    await page.keyboard.press('Escape')
    await expect(app.ui.card(page, 'Seed Catalog')).toBeVisible()
    await expect(app.ui.card(page, 'Router')).toHaveCount(0)
  })

  test('into another layout that exists: duplicates are judged against that one', async ({
    page,
    ownerApi,
    useLayouts,
  }) => {
    const other = { ...emptyLayout(), id: 'shed', name: 'Shed' }
    await useLayouts(smallLayout(), other)
    await app.openDashboard(page)
    const dialog = await app.actions.openImport(page)
    await review(page, dialog, { source: 'Work it out for me', content: MIXED })
    await dialog.getByLabel('Add to layout').selectOption({ label: 'Shed' })
    await expect(rowOf(dialog, 'Films Again')).not.toContainText('Already in')
    await expect(addButton(dialog)).toHaveText('Add 3 to Shed')
    await addButton(dialog).click()
    await expect(dialog).toBeHidden()
    await expect
      .poll(async () => (await stored(ownerApi, 'shed')).apps.map((a) => a.name))
      .toEqual(['Seed Catalog', 'Films Again', 'Rain Gauge'])
    expect((await stored(ownerApi, 'small')).apps.length).toBe(12)
  })
})

test.describe('an import contacts nothing', () => {
  test('addresses of services that are running are added without one request reaching them', async ({
    page,
    ownerApi,
    services,
    network,
  }) => {
    // These answer on this machine, and the server is allowed to reach them. It must not.
    const list = ['pantry', 'cellar', 'attic'].map(
      (n) => `${n[0].toUpperCase()}${n.slice(1)} Shelf, ${services.url(n)}`,
    )
    await app.openDashboard(page)
    const offOrigin: string[] = []
    page.on('request', (r) => {
      if (!r.url().startsWith(new URL(page.url()).origin)) offOrigin.push(r.url())
    })
    const dialog = await app.actions.openImport(page)
    await review(page, dialog, { source: 'List of addresses', content: list.join('\n') })
    expect(services.totalSeen()).toBe(0)
    await expect(dialog.getByRole('status')).toHaveText('3 of 3 ticked')
    await addButton(dialog).click()
    await expect(dialog).toBeHidden()
    await expect.poll(async () => (await stored(ownerApi, 'small')).apps.length).toBe(15)

    // Long enough for a check to have run, had one been switched on.
    await page.waitForTimeout(2500)
    expect(services.totalSeen()).toBe(0)
    expect(offOrigin).toEqual([])
    expect(network.unexpected()).toEqual([])
    expect(await health.pending(ownerApi)).toEqual([])
    const added = (await stored(ownerApi, 'small')).apps.slice(12)
    expect(added.map((a) => a.health?.enabled ?? false)).toEqual([false, false, false])
    // On the page they say so: not monitored.
    await page.keyboard.press('Escape')
    await expect(app.ui.card(page, 'Pantry Shelf')).toContainText('Not monitored')
  })
})

test.describe('the wizard on every screen', () => {
  test('both steps: nothing serious in the scan, nothing wider than the window, every control named', async ({
    page,
  }) => {
    await app.openDashboard(page)
    const dialog = await app.actions.openImport(page)
    await settle(page)
    expect(await seriousFindings(page)).toEqual([])
    expect(await fitsWidth(page)).toBe(true)
    // The paste box and the file control have names of their own.
    await expect(dialog.getByRole('textbox', { name: 'Content to import' })).toBeVisible()
    await expect(dialog.getByLabel('File to import')).toHaveCount(1)
    await expect(dialog.getByRole('button', { name: 'Choose file' })).toBeVisible()

    await review(page, dialog, { source: 'Work it out for me', content: MIXED })
    await settle(page)
    expect(await seriousFindings(page)).toEqual([])
    expect(await fitsWidth(page)).toBe(true)
    // No row is cut off at the side of the dialog.
    const box = (await dialog.boundingBox())!
    for (const row of await rows(dialog).all()) {
      const r = (await row.boundingBox())!
      expect(r.x).toBeGreaterThanOrEqual(box.x - 1)
      expect(r.x + r.width).toBeLessThanOrEqual(box.x + box.width + 1)
    }
    const unnamed = await dialog.locator('input, select, textarea, button').evaluateAll((els) =>
      els
        .filter((e) => !(e as HTMLInputElement).hidden)
        .filter(
          (e) =>
            !(e.getAttribute('aria-label') || (e as HTMLInputElement).labels?.length || (e.textContent ?? '').trim()),
        )
        .map((e) => e.outerHTML.slice(0, 80)),
    )
    expect(unnamed).toEqual([])
  })

  test('with the keyboard alone: paste, review, untick one, add', async ({ page, ownerApi }) => {
    await app.openDashboard(page)
    const dialog = await app.actions.openImport(page)
    // The paste box has the focus when the wizard opens.
    await expect(dialog.getByLabel('Content to import')).toBeFocused()
    await page.keyboard.insertText(SAMPLES[0].content)
    await dialog.getByRole('button', { name: 'Review' }).focus()
    await page.keyboard.press('Enter')
    const first = dialog.getByLabel('Include Workshop Wiki', { exact: true })
    await expect(first).toBeVisible()
    await first.focus()
    await page.keyboard.press('Space')
    await expect(first).not.toBeChecked()
    await addButton(dialog).focus()
    await expect(addButton(dialog)).toHaveText('Add 2 to Small')
    await page.keyboard.press('Enter')
    await expect(dialog).toBeHidden()
    await expect
      .poll(async () => (await stored(ownerApi, 'small')).apps.slice(12).map((a) => a.name))
      .toEqual(['Print Queue', 'Ledger'])
  })
})
