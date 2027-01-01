// Editing a layout: moving applications and groups, undo and redo, the saved state, a newer version
// on the server, and the menu of one card. Everything here runs against layouts of invented services.
import { emptyLayout } from '../fixtures/layouts.ts'
import { expect, test } from '../support/fixtures.ts'
import { settle } from '../support/shots.ts'
import { edit, namesIn, saveElsewhere, seriousFindings, shapeOf, stored, storedLayouts } from './editing-support.ts'

const MEDIA = ['Film Library', 'Music Room', 'Photo Album', 'Film Requests']

/**
 * The pause of a person between two keys. A key pressed in the same instant as the one before it can
 * arrive before the page has measured where the cards are; nobody types that fast, a test does.
 */
const HUMAN = 150

test.describe('moving applications', () => {
  test('the keyboard moves a card with its handle, and the move is announced', async ({ page, app, ownerApi }) => {
    await app.openDashboard(page)
    await app.actions.enterEditMode(page)
    expect(namesIn(await stored(ownerApi, 'small'), 'Media')).toEqual(MEDIA)

    const handle = edit.handle(page, 'Film Library')
    await handle.focus()
    await expect(handle).toBeFocused()
    // One place on is to the right where the cards sit side by side, and down where they are one column.
    const sideBySide = await page.evaluate(() => {
      const cards = [...document.querySelectorAll('section[aria-label="Media"] [data-sortable]')]
      return Math.abs(cards[0].getBoundingClientRect().top - cards[1].getBoundingClientRect().top) < 2
    })
    await page.keyboard.press('Space')
    // Picking up is announced, with where the card is.
    await expect(page.locator('[aria-live="assertive"]')).toContainText(
      'Picked up Film Library, at position 1 of 4 in Media',
    )
    await page.waitForTimeout(HUMAN)
    await page.keyboard.press(sideBySide ? 'ArrowRight' : 'ArrowDown')
    await expect(page.locator('[aria-live="assertive"]')).toContainText('Film Library is over position 2 of 4 in Media')
    await page.waitForTimeout(HUMAN)
    await page.keyboard.press('Space')

    // The finished move is said in words, with Undo beside it.
    const toast = app.ui.toast(page)
    await expect(toast).toContainText('Moved Film Library to position 2 of 4 in Media')
    await expect(toast.getByRole('button', { name: 'Undo' }).last()).toBeVisible()
    await edit.saved(page)
    expect(namesIn(await stored(ownerApi, 'small'), 'Media')).toEqual([
      'Music Room',
      'Film Library',
      'Photo Album',
      'Film Requests',
    ])
    // Focus is still on the handle, so the card can be moved again at once.
    await expect(edit.handle(page, 'Film Library')).toBeFocused()
  })

  test('Escape during a keyboard move puts the card back and saves nothing different', async ({
    page,
    app,
    ownerApi,
  }) => {
    await app.openDashboard(page)
    await app.actions.enterEditMode(page)
    await edit.handle(page, 'Router').focus()
    const said = page.locator('[aria-live="assertive"]')
    await page.keyboard.press('Space')
    await expect(said).toContainText('Picked up Router')
    await page.waitForTimeout(HUMAN)
    await page.keyboard.press('ArrowDown')
    await expect(said).toContainText('Router is over position')
    await page.waitForTimeout(HUMAN)
    await page.keyboard.press('Escape')
    await expect(page.locator('[aria-live="assertive"]')).toContainText('Moving Router was cancelled')
    // Still in edit mode: Escape ended the move, nothing else.
    await expect(edit.bar(page)).toBeVisible()
    await edit.saved(page)
    expect(namesIn(await stored(ownerApi, 'small'), 'Network')).toEqual([
      'Router',
      'Name Server',
      'Storage Box',
      'Status Page',
    ])
  })

  test('the card menu moves up, down and to another group', async ({ page, app, ownerApi }) => {
    await app.openDashboard(page)
    await app.actions.enterEditMode(page)

    // The first card cannot move up: the choice is there, marked as not available.
    await edit.more(page, 'Film Library').click()
    const menu = app.ui.contextMenu(page)
    await expect(menu.getByRole('menuitem', { name: 'Move up' })).toHaveAttribute('aria-disabled', 'true')
    await menu.getByRole('menuitem', { name: 'Move down' }).click()
    await expect(app.ui.toast(page)).toContainText('Moved Film Library to position 2 of 4 in Media')

    await edit.choose(page, 'Film Requests', 'Move up')
    await expect(app.ui.toast(page)).toContainText('Moved Film Requests to position 3 of 4 in Media')

    await edit.choose(page, 'Photo Album', 'Move to another group…', 'Household')
    await expect(app.ui.toast(page)).toContainText('Moved Photo Album to position 5 of 5 in Household')

    await edit.saved(page)
    const now = await stored(ownerApi, 'small')
    expect(namesIn(now, 'Media')).toEqual(['Music Room', 'Film Library', 'Film Requests'])
    expect(namesIn(now, 'Household').at(-1)).toBe('Photo Album')
  })

  test('the menu is usable from the keyboard and gives focus back', async ({ page, app }) => {
    await app.openDashboard(page)
    await app.actions.enterEditMode(page)
    const more = edit.more(page, 'Router')
    await more.focus()
    await page.keyboard.press('Enter')
    const menu = app.ui.contextMenu(page)
    await expect(menu.getByRole('menuitem', { name: 'Open here' })).toBeFocused()
    await page.keyboard.press('End')
    await expect(menu.getByRole('menuitem', { name: 'Delete' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(menu).toBeHidden()
    await expect(more).toBeFocused()
    await expect(edit.bar(page)).toBeVisible()
  })

  test('the menu stays open when the page scrolls by itself, and closes when the person scrolls', async ({
    page,
    app,
  }, testInfo) => {
    test.skip(testInfo.project.metadata.viewport === 'mobile', 'A wheel is a desktop thing.')
    await page.setViewportSize({ width: 1000, height: 420 })
    await app.openDashboard(page)
    await app.actions.enterEditMode(page)
    await edit.more(page, 'Router').click()
    const menu = app.ui.contextMenu(page)
    await expect(menu).toBeVisible()
    await page.evaluate(() => window.scrollBy(0, 30))
    await expect(menu).toBeVisible()
    await page.mouse.move(20, 200)
    await page.mouse.wheel(0, 120)
    await expect(menu).toBeHidden()
  })
})

test.describe('undo and redo', () => {
  test('six different changes are taken back one by one, and done again, exactly', async ({ page, app, ownerApi }) => {
    test.slow()
    await app.openDashboard(page)
    await app.actions.enterEditMode(page)
    const snapshots: string[][] = [shapeOf(await stored(ownerApi, 'small'))]
    const labels: string[] = []
    const step = async (label: string, run: () => Promise<void>) => {
      await run()
      await expect(app.ui.toast(page)).toContainText(label)
      await edit.saved(page)
      // The server holds what the screen shows before the next change is made.
      await expect
        .poll(async () => shapeOf(await stored(ownerApi, 'small')).join('\n'))
        .not.toBe(snapshots.at(-1)!.join('\n'))
      snapshots.push(shapeOf(await stored(ownerApi, 'small')))
      labels.push(label)
    }

    await step('Moved Film Library to position 2 of 4 in Media', () => edit.choose(page, 'Film Library', 'Move down'))
    await step('Removed Router from favorites', () => edit.choose(page, 'Router', 'Remove from favorites'))
    await step('Renamed Household to Family', async () => {
      await edit.groupName(page, 'Household').fill('Family')
      await page.keyboard.press('Enter')
    })
    await step('Moved Garden Log to position 5 of 5 in Network', () =>
      edit.choose(page, 'Garden Log', 'Move to another group…', 'Network'),
    )
    await step('Deleted Status Page', () => edit.choose(page, 'Status Page', 'Delete'))
    await step('Deleted the group Media and moved its 4 applications to Network', async () => {
      await page.getByRole('button', { name: 'Delete the group Media' }).click()
      const dialog = page.getByRole('dialog', { name: 'Delete the group Media?' })
      await dialog.getByRole('button', { name: 'Move and delete the group' }).click()
    })
    expect(new Set(snapshots.map((s) => s.join('\n'))).size).toBe(7)

    // Back, one step at a time: from the keyboard and with the button, both.
    for (let i = labels.length - 1; i >= 0; i--) {
      if (i % 2) await page.keyboard.press('ControlOrMeta+z')
      else await edit.bar(page).getByRole('button', { name: /^Undo/ }).click()
      await expect(app.ui.toast(page)).toContainText(`Undone: ${labels[i]}`)
      await expect.poll(async () => shapeOf(await stored(ownerApi, 'small'))).toEqual(snapshots[i])
    }
    await expect(edit.bar(page).getByRole('button', { name: /^Undo/ })).toBeDisabled()
    // The screen shows the same as the server: the group is back under its old name, with its cards in order.
    await expect(edit.groupName(page, 'Household')).toHaveValue('Household')
    expect(
      await page
        .locator('section[aria-label="Media"] [data-sortable] button[aria-label^="Edit "]')
        .evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')!.slice(5))),
    ).toEqual(MEDIA)

    // And forward again.
    for (let i = 0; i < labels.length; i++) {
      if (i % 2) await page.keyboard.press('ControlOrMeta+Shift+z')
      else await edit.bar(page).getByRole('button', { name: /^Redo/ }).click()
      await expect(app.ui.toast(page)).toContainText(`Done again: ${labels[i]}`)
      await expect.poll(async () => shapeOf(await stored(ownerApi, 'small'))).toEqual(snapshots[i + 1])
    }
    await expect(edit.bar(page).getByRole('button', { name: /^Redo/ })).toBeDisabled()
  })

  test('a new change after Undo drops what could have been redone', async ({ page, app }) => {
    await app.openDashboard(page)
    await app.actions.enterEditMode(page)
    await edit.choose(page, 'Router', 'Move down')
    await edit.choose(page, 'Router', 'Move down')
    await page.keyboard.press('ControlOrMeta+z')
    await expect(edit.bar(page).getByRole('button', { name: /^Redo/ })).toBeEnabled()
    await edit.choose(page, 'Storage Box', 'Move up')
    await expect(edit.bar(page).getByRole('button', { name: /^Redo/ })).toBeDisabled()
  })

  test('the steps are forgotten when another layout is shown', async ({ page, app, useLayouts }) => {
    const other = { ...emptyLayout(), id: 'second', name: 'Second' }
    await useLayouts('small', other)
    await app.openDashboard(page)
    await app.actions.enterEditMode(page)
    await edit.choose(page, 'Router', 'Move down')
    await expect(edit.bar(page).getByRole('button', { name: /^Undo/ })).toBeEnabled()
    await edit.saved(page)

    await page.locator('footer select').selectOption('second')
    await expect(page.locator('footer select')).toHaveValue('second')
    await expect(edit.bar(page).getByRole('button', { name: /^Undo/ })).toBeDisabled()
    await page.keyboard.press('ControlOrMeta+z')
    await expect(app.ui.toast(page)).toContainText('Nothing to undo')
  })

  test('typing in a field keeps its own undo', async ({ page, app, ownerApi }) => {
    await app.openDashboard(page)
    await app.actions.enterEditMode(page)
    await edit.choose(page, 'Router', 'Move down')
    await edit.saved(page)
    const before = shapeOf(await stored(ownerApi, 'small'))
    await edit.groupName(page, 'Media').click()
    await page.keyboard.press('ControlOrMeta+z')
    await page.waitForTimeout(700)
    expect(shapeOf(await stored(ownerApi, 'small'))).toEqual(before)
    await expect(edit.bar(page).getByRole('button', { name: /^Undo/ })).toBeEnabled()
  })
})

test.describe('the saved state', () => {
  test('says Saving, then Saved', async ({ page, app }) => {
    await app.openDashboard(page)
    await app.actions.enterEditMode(page)
    await expect(edit.saveState(page)).toHaveText('Saved')
    // Hold the save back so the waiting state can be seen.
    let release: () => void = () => {}
    const held = new Promise<void>((r) => {
      release = r
    })
    await page.route('**/api/profiles/small', async (route) => {
      if (route.request().method() === 'PUT') await held
      await route.continue()
    })
    await edit.choose(page, 'Router', 'Move down')
    await expect(edit.saveState(page)).toHaveText('Saving…')
    release()
    await expect(edit.saveState(page)).toHaveText('Saved')
  })

  test('a failed save says so, keeps the change and can be tried again', async ({ page, app, ownerApi }) => {
    await app.openDashboard(page)
    await app.actions.enterEditMode(page)
    await page.route('**/api/profiles/small', (route) =>
      route.request().method() === 'PUT' ? route.abort('connectionrefused') : route.continue(),
    )
    await edit.choose(page, 'Router', 'Move down')
    await expect(edit.saveState(page)).toHaveText('Could not save')
    expect(namesIn(await stored(ownerApi, 'small'), 'Network')[0]).toBe('Router')
    // The change is still on screen.
    await expect(page.locator('section[aria-label="Network"] [data-sortable]').first()).toContainText('Name Server')

    await page.unroute('**/api/profiles/small')
    await edit.bar(page).getByRole('button', { name: 'Retry' }).click()
    await expect(edit.saveState(page)).toHaveText('Saved')
    expect(namesIn(await stored(ownerApi, 'small'), 'Network').slice(0, 2)).toEqual(['Name Server', 'Router'])
  })
})

test.describe('a newer version on the server', () => {
  const changeElsewhere = async (ownerApi: Parameters<typeof stored>[0]) => {
    const theirs = await stored(ownerApi, 'small')
    theirs.apps.find((a) => a.name === 'Garden Log')!.name = 'Allotment Diary'
    await saveElsewhere(ownerApi, theirs)
  }

  test('asks instead of overwriting; "Keep mine" saves what is on screen', async ({ page, app, ownerApi }) => {
    await app.openDashboard(page)
    await app.actions.enterEditMode(page)
    await changeElsewhere(ownerApi)

    await edit.choose(page, 'Router', 'Move down')
    const prompt = edit.conflict(page)
    await expect(prompt).toBeVisible()
    await expect(edit.saveState(page)).toHaveAttribute('data-save-state', 'conflict')
    // Nothing was overwritten while the question is open.
    const waiting = await stored(ownerApi, 'small')
    expect(waiting.apps.some((a) => a.name === 'Allotment Diary')).toBe(true)
    expect(namesIn(waiting, 'Network')[0]).toBe('Router')

    await prompt.getByRole('button', { name: 'Keep mine' }).click()
    await expect(prompt).toBeHidden()
    await expect(edit.saveState(page)).toHaveText('Saved')
    const after = await stored(ownerApi, 'small')
    expect(namesIn(after, 'Network').slice(0, 2)).toEqual(['Name Server', 'Router'])
    expect(after.apps.some((a) => a.name === 'Garden Log')).toBe(true)

    // The next change saves without asking again.
    await edit.choose(page, 'Router', 'Move down')
    await expect(edit.saveState(page)).toHaveText('Saved')
    await expect(prompt).toBeHidden()
  })

  test('"Load the newer version" shows it and drops the change made here', async ({ page, app, ownerApi }) => {
    await app.openDashboard(page)
    await app.actions.enterEditMode(page)
    await changeElsewhere(ownerApi)

    await edit.choose(page, 'Router', 'Move down')
    const prompt = edit.conflict(page)
    await expect(prompt).toBeVisible()
    await prompt.getByRole('button', { name: 'Load the newer version' }).click()
    await expect(prompt).toBeHidden()
    await expect(edit.card(page, 'Allotment Diary')).toBeVisible()
    await expect(page.locator('section[aria-label="Network"] [data-sortable]').first()).toContainText('Router')
    await expect(edit.bar(page).getByRole('button', { name: /^Undo/ })).toBeDisabled()
    const after = await stored(ownerApi, 'small')
    expect(namesIn(after, 'Network')[0]).toBe('Router')
    expect(after.apps.some((a) => a.name === 'Allotment Diary')).toBe(true)
  })
})

test.describe('groups', () => {
  test('add one, name it at once, move it and rename it', async ({ page, app, ownerApi }) => {
    await app.openDashboard(page)
    await app.actions.enterEditMode(page)
    await page.getByRole('button', { name: 'Add group' }).click()
    // The new name is selected, ready to be typed over.
    const name = edit.groupName(page, 'New group')
    await expect(name).toBeFocused()
    await page.keyboard.type('Workshop')
    await page.keyboard.press('Enter')
    await expect(page.locator('section[aria-label="Workshop"]')).toContainText('Nothing in this group yet')
    await edit.saved(page)
    expect((await stored(ownerApi, 'small')).categories.map((c) => c.name)).toEqual([
      'Network',
      'Media',
      'Household',
      'Workshop',
    ])

    await page.getByRole('button', { name: 'Move the group Workshop earlier' }).click()
    await expect(app.ui.toast(page)).toContainText('Moved the group Workshop to position 3 of 4')
    await edit.groupName(page, 'Media').fill('Films and music')
    await page.keyboard.press('Enter')
    await edit.saved(page)
    expect((await stored(ownerApi, 'small')).categories.map((c) => c.name)).toEqual([
      'Network',
      'Films and music',
      'Workshop',
      'Household',
    ])

    // An empty group goes at once; Undo brings it back.
    await page.getByRole('button', { name: 'Delete the group Workshop' }).click()
    await expect(app.ui.toast(page)).toContainText('Deleted the group Workshop')
    await app.ui.toast(page).getByRole('button', { name: 'Undo' }).last().click()
    await expect(page.locator('section[aria-label="Workshop"]')).toBeVisible()
  })

  test('deleting a group asks where its applications go; moving is the default', async ({ page, app, ownerApi }) => {
    await app.openDashboard(page)
    await app.actions.enterEditMode(page)
    await page.getByRole('button', { name: 'Delete the group Media' }).click()
    const dialog = page.getByRole('dialog', { name: 'Delete the group Media?' })
    await expect(dialog).toContainText('It holds 4 applications')
    await expect(dialog.getByRole('radio', { name: 'Move them to another group' })).toBeChecked()
    await dialog.getByLabel('Group to move the applications to').selectOption({ label: 'Household' })
    await dialog.getByRole('button', { name: 'Move and delete the group' }).click()
    await expect(app.ui.toast(page)).toContainText('Deleted the group Media and moved its 4 applications to Household')
    await edit.saved(page)
    const after = await stored(ownerApi, 'small')
    expect(after.categories.map((c) => c.name)).toEqual(['Network', 'Household'])
    expect(namesIn(after, 'Household').slice(-4)).toEqual(MEDIA)
    expect(after.apps).toHaveLength(12)
  })

  test('deleting a group with its applications is the other choice, and Undo restores all of it', async ({
    page,
    app,
    ownerApi,
  }) => {
    await app.openDashboard(page)
    await app.actions.enterEditMode(page)
    const before = shapeOf(await stored(ownerApi, 'small'))
    await page.getByRole('button', { name: 'Delete the group Media' }).click()
    const dialog = page.getByRole('dialog', { name: 'Delete the group Media?' })
    await dialog.getByRole('radio', { name: /Delete them too/ }).check()
    await dialog.getByRole('button', { name: 'Delete the group and 4 applications' }).click()
    await expect(app.ui.toast(page)).toContainText('Deleted the group Media with its 4 applications')
    await edit.saved(page)
    expect((await stored(ownerApi, 'small')).apps).toHaveLength(8)

    await app.ui.toast(page).getByRole('button', { name: 'Undo' }).last().click()
    await expect.poll(async () => shapeOf(await stored(ownerApi, 'small'))).toEqual(before)
  })

  test('cancelling the question deletes nothing', async ({ page, app, ownerApi }) => {
    await app.openDashboard(page)
    await app.actions.enterEditMode(page)
    await page.getByRole('button', { name: 'Delete the group Media' }).click()
    const dialog = page.getByRole('dialog', { name: 'Delete the group Media?' })
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toBeHidden()
    await expect(page.locator('section[aria-label="Media"]')).toBeVisible()
    expect((await stored(ownerApi, 'small')).apps).toHaveLength(12)
  })

  test('folding a group away is remembered on this device only, and the arrow follows it', async ({
    page,
    app,
    ownerApi,
  }) => {
    // The layout itself says Media starts folded away; this device then opens it.
    const layout = await stored(ownerApi, 'small')
    layout.categories.find((c) => c.name === 'Media')!.collapsed = true
    await saveElsewhere(ownerApi, layout)

    await app.openDashboard(page)
    const header = page.locator('section[aria-label="Media"] h2 button')
    const arrow = header.locator('svg[data-collapsed]')
    await expect(header).toHaveAttribute('aria-expanded', 'false')
    await expect(arrow).toHaveAttribute('data-collapsed', 'true')
    await expect(app.ui.launcher(page, 'Film Library')).toBeHidden()

    await header.click()
    await expect(header).toHaveAttribute('aria-expanded', 'true')
    // The arrow points down again: it follows what is shown here, not what the layout says.
    await expect(arrow).toHaveAttribute('data-collapsed', 'false')
    await expect(arrow).not.toHaveClass(/-rotate-90/)
    await expect(app.ui.launcher(page, 'Film Library')).toBeVisible()

    await page.reload()
    await expect(page.locator('section[aria-label="Media"] h2 button')).toHaveAttribute('aria-expanded', 'true')
    // Nothing was saved to the layout: the choice belongs to this browser.
    expect((await stored(ownerApi, 'small')).categories.find((c) => c.name === 'Media')!.collapsed).toBe(true)

    await page.locator('section[aria-label="Network"] h2 button').click()
    await expect(page.locator('section[aria-label="Network"] h2 button svg[data-collapsed]')).toHaveAttribute(
      'data-collapsed',
      'true',
    )
  })
})

test.describe('edit mode is built from real controls', () => {
  test('no button sits inside another, and the scan finds nothing serious', async ({ page, app }) => {
    await app.openDashboard(page)
    await app.actions.enterEditMode(page)
    expect(
      await page.evaluate(
        () =>
          document.querySelectorAll(
            'button button, a button, button a, [role="button"] button, [role="button"] a, button [role="button"]',
          ).length,
      ),
    ).toBe(0)
    expect(await seriousFindings(page)).toEqual([])
    // Every card has its three controls, each with a name.
    await expect(edit.card(page, 'Router')).toBeVisible()
    await expect(edit.handle(page, 'Router')).toBeVisible()
    await expect(edit.more(page, 'Router')).toBeVisible()
  })

  test('the controls are big enough for a finger on a phone', async ({ page, app }, testInfo) => {
    test.skip(testInfo.project.metadata.viewport !== 'mobile', 'Phone sizes only.')
    await app.openDashboard(page)
    await app.actions.enterEditMode(page)
    const small = await page.locator('.groups, [aria-label="Editing tools"]').evaluateAll((roots) => {
      const out: string[] = []
      for (const root of roots)
        for (const el of root.querySelectorAll<HTMLElement>('button, input')) {
          const r = el.getBoundingClientRect()
          if (r.width === 0 || el.closest('.sr-only')) continue
          if (r.width < 43.5 || r.height < 43.5)
            out.push(`${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim()} ${r.width}x${r.height}`)
        }
      return out
    })
    expect(small).toEqual([])
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true)
  })
})

test.describe('an empty layout', () => {
  test.use({ layout: 'empty' })

  test('asks for the first application and opens the form', async ({ page, app }) => {
    await app.openDashboard(page, { waitForApps: false })
    await expect(app.ui.emptyLayoutNotice(page)).toBeVisible()
    await expect(page.getByText('Adding one contacts nothing')).toBeVisible()
    await page.getByRole('button', { name: 'Add an application' }).click()
    await expect(app.ui.dialog(page, 'Add application')).toBeVisible()
    await settle(page)
    expect(await seriousFindings(page)).toEqual([])
  })

  test('offers the import as well', async ({ page, app }) => {
    await app.openDashboard(page, { waitForApps: false })
    await page.getByRole('button', { name: 'Import services' }).click()
    await expect(app.ui.dialog(page, 'Import services')).toBeVisible()
  })
})

test.describe('the example layout', () => {
  test.use({ layout: 'demo' })

  test('is named as an example, and "Remove the example" is always there', async ({ page, app, ownerApi }) => {
    await app.openDashboard(page)
    const banner = page.locator('[data-example-banner]')
    await expect(banner).toContainText('This is the example')
    await expect(banner).toContainText('made up')
    await app.actions.enterEditMode(page)
    await expect(banner.getByRole('button', { name: 'Remove the example' })).toBeVisible()

    // One press asks, the second removes. It was the only layout, so an empty one takes its place.
    await banner.getByRole('button', { name: 'Remove the example' }).click()
    await banner.getByRole('button', { name: 'Remove it for good' }).click()
    // Removing deletes a layout and everything recorded for it; allow for a busy machine.
    await expect(app.ui.emptyLayoutNotice(page)).toBeVisible({ timeout: 15_000 })
    await expect(banner).toBeHidden()
    const left = await storedLayouts(ownerApi)
    expect(left).toHaveLength(1)
    expect(left[0].apps).toBe(0)
  })
})

/** Names of cards in which a word is split over two lines, and cards that still show an address or a state. */
async function cardFaults(page: import('@playwright/test').Page) {
  return page.locator('.groups [data-sortable] .card').evaluateAll((cards) => {
    const split: string[] = []
    const extra: string[] = []
    const astray: string[] = []
    for (const card of cards) {
      const name = card.querySelector<HTMLElement>('[data-card-name]')
      const text = name?.firstChild
      if (!name || !text || text.nodeType !== Node.TEXT_NODE) {
        split.push(`no name found in: ${card.textContent}`)
        continue
      }
      const whole = text.textContent ?? ''
      for (const word of whole.matchAll(/\S+/g)) {
        const range = document.createRange()
        range.setStart(text, word.index)
        range.setEnd(text, word.index + word[0].length)
        const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top)))
        if (lines.size > 1) split.push(`${whole}: "${word[0]}"`)
      }
      // Only the picture and the name are drawn; the address and the state come back when editing ends.
      const shown = [...card.querySelectorAll<HTMLElement>('*')].filter(
        (el) =>
          el.children.length === 0 &&
          (el.textContent ?? '').trim() !== '' &&
          !name.contains(el) &&
          !el.closest('.icon-tile, .sr-only, p') &&
          el.getClientRects().length > 0,
      )
      // The handle and the menu button are drawn on their own card, also at the foot of a column.
      const box = (card.closest('[data-sortable]') ?? card).getBoundingClientRect()
      for (const b of (card.closest('[data-sortable]') ?? card).querySelectorAll('button[aria-label]')) {
        const r = b.getBoundingClientRect()
        if (r.left < box.left - 1 || r.right > box.right + 1 || r.top < box.top - 1 || r.bottom > box.bottom + 1)
          astray.push(b.getAttribute('aria-label') ?? '')
      }
      if (shown.length) extra.push(`${whole}: ${shown.map((el) => el.textContent).join(' | ')}`)
    }
    return { cards: cards.length, split, extra, astray }
  })
}

for (const width of [1440, 2560]) {
  test.describe(`cards while editing, ${width} wide`, () => {
    test.use({ layout: 'demo', viewport: { width, height: 1200 } })

    for (const cards of ['standard', 'detailed', 'compact'] as const) {
      test(`${cards} cards show the name whole, and neither address nor state`, async ({
        page,
        app,
        ownerApi,
      }, testInfo) => {
        test.skip(testInfo.project.metadata.viewport !== 'desktop', 'A wide window is a desktop matter.')
        await app.setLayoutOptions(ownerApi, 'fixture-demo', { cards })
        await app.openDashboard(page)
        await app.actions.enterEditMode(page)
        await expect(edit.handle(page, 'Wireless Controller')).toBeVisible()
        await settle(page)
        const found = await cardFaults(page)
        expect(found.cards).toBe(34)
        expect(found.split).toEqual([])
        expect(found.extra).toEqual([])
        expect(found.astray).toEqual([])
        // Both controls stay, and nothing runs off the side.
        await expect(edit.more(page, 'Wireless Controller')).toBeVisible()
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true)
      })
    }
  })
}

test.describe('one menu button per card', () => {
  test.use({ layout: 'demo' })

  test('a card has one "More actions" button, whether or not it is shown yet', async ({ page, app }) => {
    await app.openDashboard(page)
    const card = app.ui.card(page, 'Name Server')
    await expect(card).toBeVisible()
    // Counted with the hidden ones: a second button that only a screen reader finds is still a second button.
    await expect(card.getByRole('button', { name: 'More actions for Name Server', includeHidden: true })).toHaveCount(1)
    const perCard = await page
      .locator('.groups .card')
      .evaluateAll((all) => all.map((c) => c.querySelectorAll('button[aria-label^="More actions for"]').length))
    expect(perCard.length).toBe(34)
    expect(perCard.every((n) => n === 1)).toBe(true)
    // It can be reached and used from the keyboard, and it opens the menu.
    const more = card.getByRole('button', { name: 'More actions for Name Server' })
    await more.focus()
    await expect(more).toBeFocused()
    await expect(more).toBeVisible()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('menu')).toBeVisible()
    await page.keyboard.press('Escape')
    expect(await seriousFindings(page)).toEqual([])
  })

  test('while editing there is still one, beside the handle', async ({ page, app }) => {
    await app.openDashboard(page)
    await app.actions.enterEditMode(page)
    await expect(edit.handle(page, 'Name Server')).toBeVisible()
    const perCard = await page
      .locator('.groups [data-sortable]')
      .evaluateAll((all) => all.map((c) => c.querySelectorAll('button[aria-label^="More actions for"]').length))
    expect(perCard.length).toBe(34)
    expect(perCard.every((n) => n === 1)).toBe(true)
    await expect(
      page.locator('.groups').getByRole('button', { name: 'More actions for Name Server', includeHidden: true }),
    ).toHaveCount(1)
    expect(await seriousFindings(page)).toEqual([])
  })
})
