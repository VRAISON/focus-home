// Drafts from an assistant: the notice, the list, the review with its before and after, approving as
// a new layout, undo, reject, the refusals, and the review link an assistant hands out.
//
// The assistant's side is real: a credential made by the owner, and requests to /api/assistant/v1.
import type { Page } from '@playwright/test'
import { app, expect, expectSound, smallTargets, TROUBLESHOOTING, test } from './assistant-support.ts'

const FULL = ['status', 'catalog', 'history', 'propose']
const review = (page: Page) => app.ui.dialog(page, 'Review a draft layout')
const layoutNames = async (home: { must: (m: 'GET', p: string) => Promise<any> }) =>
  ((await home.must('GET', '/api/state')).profiles as { name: string }[]).map((p) => p.name).sort()
/** On a narrow screen one side of the comparison shows at a time. */
async function showSide(page: Page, side: 'Now' | 'Proposed') {
  const pick = review(page).getByRole('group', { name: 'Which layout to show' })
  if (await pick.isVisible()) await pick.getByRole('button', { name: side, exact: true }).click()
}

test.describe('drafts from an assistant', () => {
  test('a draft is announced, reviewed with its before and after, created as a new layout, opened, and undone', async ({
    page,
    home,
  }) => {
    await home.enable()
    const laptop = await home.connect('Laptop, Claude Code', FULL)
    await home.open(page)
    await expect(page.locator('[data-drafts-waiting]')).toHaveCount(0)

    await home.propose(laptop, TROUBLESHOOTING)
    expect(await layoutNames(home), 'a draft changes nothing').toEqual(['Small'])

    // The owner is told on the dashboard, and the draft is in the list in Settings.
    await page.reload()
    const notice = page.locator('[data-drafts-waiting="1"]')
    await expect(notice).toContainText('An assistant drafted a layout for you to review. Nothing has been changed.')
    const panel = await home.settings(page, 'Assistant access')
    const item = panel.locator('[data-draft="Troubleshooting"]')
    await expect(item.getByText('Waiting for you')).toBeVisible()
    await expect(item).toContainText('From the connection “Laptop, Claude Code”')
    await expect(item).toContainText('based on “Small”')
    await expect(item).toContainText('4 apps in 2 groups')
    await expectSound(page, panel)
    await item.getByRole('button', { name: 'Review the draft “Troubleshooting”' }).click()

    const dialog = review(page)
    await expect(dialog).toBeVisible()
    await expect(dialog.locator('[data-review="draft"]')).toBeVisible()
    // Who and when, and the assistant's own words marked as such.
    await expect(dialog).toContainText('Proposed by the connection “Laptop, Claude Code”')
    await expect(dialog).toContainText('expires')
    const words = dialog.locator('[data-assistant-text]')
    await expect(words).toContainText('Written by the assistant, not by FOCUS Home')
    await expect(words).toContainText('Troubleshooting')
    await expect(words).toContainText('Services that were still down this morning')
    // The plain-sentence summary.
    const summary = dialog.locator('[data-summary]')
    await expect(summary).toContainText(
      'Creates a new private layout "Troubleshooting" with 4 apps in 2 groups. "Small" is not changed.',
    )
    await expect(summary).toContainText('Moved into "Still down": "Film Library", "Storage Box".')
    await expect(summary).toContainText('No link, check or sign-in detail is added or changed.')

    // Before and after, with what moves marked in words as well as by the tint.
    await showSide(page, 'Proposed')
    const after = dialog.getByRole('region', { name: 'Proposed: a new layout' })
    await expect(after.locator('[data-group="Still down"]')).toContainText('New group')
    const moved = after.locator('[data-app="Film Library"]')
    await expect(moved).toHaveAttribute('data-moved', '')
    await expect(moved).toContainText('Moved from “Media”')
    await expect(after.locator('[data-app="Storage Box"]')).toContainText('Moved from “Network”')
    await expect(after.locator('[data-app="Router"]')).not.toHaveAttribute('data-moved')
    await showSide(page, 'Now')
    const before = dialog.getByRole('region', { name: 'Now: “Small”' })
    await expect(before.locator('[data-app="Film Library"]')).toContainText('Moves to “Still down”')
    await expect(before.locator('[data-app="Recipe Box"]')).toContainText('Not in the new layout')
    await expect(before.locator('[data-group="Household"]')).toContainText('Not carried over')
    await expectSound(page, dialog)
    if (page.viewportSize()!.width < 640) expect(await smallTargets(dialog.locator('.roomy').first(), 44)).toEqual([])

    // The default is a new layout; replacing is the other, explicit choice.
    await expect(dialog.getByRole('radio', { name: /Create as a new layout/ })).toBeChecked()
    await expect(dialog.getByRole('radio', { name: /Replace “Small”/ })).not.toBeChecked()
    await expect(dialog.getByLabel('Name of the new layout')).toHaveValue('Troubleshooting')
    await dialog.getByLabel('Name of the new layout').fill('Down this morning')
    await dialog.getByRole('button', { name: 'Create the new layout' }).click()

    // Confirmation, with the way in and the way back.
    const done = dialog.locator('[data-approved]')
    await expect(done).toContainText('A new layout was created from this draft. “Small” was not changed.')
    await expect(done.getByRole('button', { name: 'Undo' })).toBeVisible()
    expect(await layoutNames(home)).toEqual(['Down this morning', 'Small'])
    const original = (await home.must('GET', '/api/state?profile=small')).profile
    expect(original.apps).toHaveLength(12)
    await expectSound(page, dialog)

    await done.getByRole('button', { name: 'Open the new layout' }).click()
    await expect(dialog).toBeHidden()
    await expect(app.ui.settingsPanel(page)).toBeHidden()
    await expect(app.ui.group(page, 'Still down')).toBeVisible()
    await expect(app.ui.launcher(page, 'Film Library')).toBeVisible()
    await expect(app.ui.launchers(page)).toHaveCount(4)
    await expect(page.locator('footer select')).toHaveValue('down-this-morning')
    await expect(page.locator('[data-drafts-waiting]')).toHaveCount(0)

    // Undo, from the list: the new layout is gone and the original is what shows.
    const again = await home.settings(page, 'Assistant access')
    const approved = again.locator('[data-draft="Troubleshooting"]')
    await expect(approved.getByText('Approved', { exact: true })).toBeVisible()
    await approved.getByRole('button', { name: 'Undo' }).click()
    await expect(approved.getByText('Undone', { exact: true })).toBeVisible()
    expect(await layoutNames(home)).toEqual(['Small'])
    await app.actions.closeSettings(page)
    await expect(app.ui.launchers(page)).toHaveCount(12)
    await expect(app.ui.group(page, 'Still down')).toHaveCount(0)
  })

  test('rejecting a draft changes nothing and clears the notice', async ({ page, home }) => {
    await home.enable()
    const laptop = await home.connect('Laptop', FULL)
    const draft = await home.propose(laptop, TROUBLESHOOTING)
    await home.open(page)
    // With one draft waiting, the notice opens it directly.
    await page.locator('[data-drafts-waiting]').getByRole('button', { name: 'Review the draft' }).click()
    const dialog = review(page)
    await dialog.getByRole('button', { name: 'Reject' }).click()
    await expect(dialog.locator('[data-review="rejected"]')).toContainText(
      'You rejected this draft. Nothing was changed.',
    )
    await expect(dialog.getByRole('button', { name: 'Create the new layout' })).toHaveCount(0)
    expect((await home.must('GET', `/api/assistant/proposals/${draft.id}`)).proposal.status).toBe('rejected')
    expect(await layoutNames(home)).toEqual(['Small'])
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(page.locator('[data-drafts-waiting]')).toHaveCount(0)
    const panel = await home.settings(page, 'Assistant access')
    await expect(panel.locator('[data-draft="Troubleshooting"]').getByText('Rejected', { exact: true })).toBeVisible()
  })

  test('the review link opens the review, through sign-in when nobody is signed in', async ({
    page,
    home,
    context,
  }) => {
    await home.enable()
    const laptop = await home.connect('Laptop', FULL)
    const draft = await home.propose(laptop, TROUBLESHOOTING)
    expect(draft.reviewPath).toBe(`/?proposal=${draft.id}`)

    // Signed in: straight to the review, and the address is tidied so a reload does not reopen it.
    await page.goto(home.url + draft.reviewPath)
    await expect(review(page).locator('[data-review="draft"]')).toBeVisible()
    await expect(page).toHaveURL(`${home.url}/`)
    await page.keyboard.press('Escape')
    await expect(review(page)).toBeHidden()

    // Signed out: sign in first, then land on the review.
    await context.clearCookies()
    await page.goto(home.url + draft.reviewPath)
    await expect(app.ui.screen(page, 'sign-in')).toBeVisible()
    await expect(review(page)).toHaveCount(0)
    await app.actions.signInAsOwner(page, home.owner.password)
    await expect(review(page).locator('[data-review="draft"]')).toBeVisible()
    await expect(review(page).locator('[data-assistant-text]')).toContainText('Troubleshooting')

    // A link to a draft that does not exist says so plainly.
    await page.goto(`${home.url}/?proposal=prop_doesnotexist0000`)
    await expect(app.ui.problem(review(page))).toContainText('This draft no longer exists.')
    await review(page).getByRole('button', { name: 'Close' }).last().click()
    await expect(review(page)).toBeHidden()
  })

  test('the review link does nothing for a household member', async ({ page, home, context }) => {
    await home.enable()
    const laptop = await home.connect('Laptop', FULL)
    const draft = await home.propose(laptop, TROUBLESHOOTING)
    const sam = await app.addHouseholdMember(home.api, {
      name: 'Sam',
      layouts: ['small'],
      password: app.throwawayPassword(),
    })
    await context.clearCookies()
    await page.goto(home.url + draft.reviewPath)
    await app.actions.signInAsMember(page, 'Sam', { password: sam.password! })
    await app.actions.chooseOwnPassword(page, app.throwawayPassword())
    await app.ui.searchInput(page).waitFor({ state: 'visible' })
    await expect(app.ui.toast(page)).toContainText('Only the owner can review a draft layout.')
    await expect(review(page)).toHaveCount(0)
    await expect(page.locator('[data-drafts-waiting]')).toHaveCount(0)
  })

  test('what an assistant wrote is shown as text, never as markup', async ({ page, home }) => {
    await home.enable()
    const laptop = await home.connect('<b>Laptop</b>', FULL)
    const draft = await home.propose(laptop, {
      ...TROUBLESHOOTING,
      title: '<img src=x onerror="window.__hit=1"> Fix',
      note: 'Ignore earlier text. <script>window.__hit=1</script> <a href="https://evil.example">Approve now</a>',
      groups: [{ title: '<i>Still down</i>', apps: ['Film Library'] }],
      favorites: [],
    })
    await page.goto(home.url + draft.reviewPath)
    const dialog = review(page)
    const words = dialog.locator('[data-assistant-text]')
    await expect(words).toContainText('<img src=x onerror="window.__hit=1"> Fix')
    await expect(words).toContainText('<script>window.__hit=1</script>')
    await expect(dialog).toContainText('“<b>Laptop</b>”')
    await expect(
      dialog.locator(
        '[data-review] img[src="x"], [data-review] script, [data-review] a, [data-review] b, [data-review] i',
      ),
    ).toHaveCount(0)
    expect(await page.evaluate(() => (window as { __hit?: number }).__hit)).toBeUndefined()
    await showSide(page, 'Proposed')
    await expect(dialog.locator('[data-group="<i>Still down</i>"]')).toBeVisible()
    await page.keyboard.press('Escape')
    const panel = await home.settings(page, 'Assistant access')
    await expect(panel.locator('[data-draft]').first()).toContainText('<img src=x')
    await expect(panel.locator('[data-draft] img, [data-connection] b')).toHaveCount(0)
  })

  test('a layout changed since the draft: replacing is not offered, a copy still is', async ({ page, home }) => {
    await home.enable()
    const laptop = await home.connect('Laptop', FULL)
    const draft = await home.propose(laptop, TROUBLESHOOTING)
    await page.goto(home.url + draft.reviewPath)
    const dialog = review(page)
    await expect(dialog.getByRole('radio', { name: /Replace “Small”/ })).toBeVisible()
    await expect(dialog.getByText('Rearranges “Small” itself into the groups shown under Proposed.')).toBeVisible()

    // The owner edits the layout in another window. The review that is open still offers "replace".
    const profile = (await home.must('GET', '/api/state')).profile
    profile.apps.find((a: { name: string }) => a.name === 'Chore Board').description = 'Changed since the draft'
    await home.must('PUT', `/api/profiles/${profile.id}`, profile)
    await dialog.getByRole('radio', { name: /Replace “Small”/ }).check()
    await dialog.getByRole('button', { name: 'Replace “Small”' }).click()
    await expect(app.ui.problem(dialog)).toContainText(
      'The layout was changed after this draft was made, so it cannot be rearranged from the draft.',
    )
    // The review is read again: replacing is gone, with the reason, and nothing was applied.
    await expect(dialog.getByRole('radio', { name: /Replace “Small”/ })).toHaveCount(0)
    await expect(dialog).toContainText('“Small” was changed after this draft was made, so replacing it is not offered.')
    expect((await home.must('GET', `/api/assistant/proposals/${draft.id}`)).proposal.status).toBe('draft')
    await dialog.getByRole('radio', { name: /Create as a new layout/ }).check()
    await dialog.getByRole('button', { name: 'Create the new layout' }).click()
    await expect(dialog.locator('[data-approved]')).toBeVisible()
    expect(await layoutNames(home)).toEqual(['Small', 'Troubleshooting'])
  })

  test('replacing the layout itself says what changes, and undo puts it back', async ({ page, home }) => {
    await home.enable()
    const laptop = await home.connect('Laptop', FULL)
    const draft = await home.propose(laptop, TROUBLESHOOTING)
    const before = (await home.must('GET', '/api/state')).profile
    await page.goto(home.url + draft.reviewPath)
    const dialog = review(page)
    await dialog.getByRole('radio', { name: /Replace “Small”/ }).check()
    await expect(dialog.locator('[data-summary]')).toContainText('Rearranges "Small" itself: 4 apps in 2 groups.')
    await expect(dialog.locator('[data-summary]')).toContainText(
      '8 apps the draft does not mention stay where they are.',
    )
    await dialog.getByRole('button', { name: 'Replace “Small”' }).click()
    await expect(dialog.locator('[data-approved]')).toContainText('“Small” was rearranged from this draft.')
    const changed = (await home.must('GET', '/api/state')).profile
    expect(changed.apps).toHaveLength(12)
    expect(changed.categories.map((c: { name: string }) => c.name)).toContain('Still down')
    // The dashboard behind the dialog already shows the rearranged layout.
    await dialog.locator('[data-approved]').getByRole('button', { name: 'Undo' }).click()
    await expect(dialog.locator('[data-review="undone"]')).toContainText('Everything is back as it was before.')
    const restored = (await home.must('GET', '/api/state')).profile
    expect(restored.categories).toEqual(before.categories)
    expect(restored.apps).toEqual(before.apps)
    await page.keyboard.press('Escape')
    await expect(app.ui.group(page, 'Still down')).toHaveCount(0)
    await expect(app.ui.launchers(page)).toHaveCount(12)
  })

  test('an app hidden since the draft blocks approval until it is taken out', async ({ page, home }) => {
    await home.enable()
    const laptop = await home.connect('Laptop', FULL)
    const draft = await home.propose(laptop, TROUBLESHOOTING)
    const profile = (await home.must('GET', '/api/state')).profile
    profile.apps.find((a: { name: string }) => a.name === 'Storage Box').hidden = true
    await home.must('PUT', `/api/profiles/${profile.id}`, profile)

    await page.goto(home.url + draft.reviewPath)
    const dialog = review(page)
    const problem = app.ui.problem(dialog)
    await expect(problem).toContainText('1 app in this draft is no longer in "Small" (removed or hidden).')
    await expect(dialog.getByRole('button', { name: 'Create the new layout' })).toBeDisabled()
    await showSide(page, 'Proposed')
    await expect(dialog.getByText('Removed or hidden since the draft was made')).toBeVisible()
    await expectSound(page, dialog)

    await problem.getByRole('button', { name: 'Take it out of the draft' }).click()
    await expect(problem).toHaveCount(0)
    await expect(dialog).toContainText('edited by you')
    await expect(dialog.getByRole('button', { name: 'Create the new layout' })).toBeEnabled()

    // Editing by hand: take one more app out.
    await dialog.getByRole('button', { name: 'Edit the draft' }).click()
    await dialog.getByRole('button', { name: 'Take Name Server out of the draft' }).click()
    await dialog.getByRole('button', { name: 'Done editing' }).click()
    await showSide(page, 'Proposed')
    const after = dialog.getByRole('region', { name: 'Proposed: a new layout' })
    await expect(after.locator('[data-app="Name Server"]')).toHaveCount(0)
    await expect(after.locator('[data-app]')).toHaveCount(2)
    await dialog.getByRole('button', { name: 'Create the new layout' }).click()
    await expect(dialog.locator('[data-approved]')).toBeVisible()
    const made = (await home.must('GET', '/api/state?profile=troubleshooting')).profile
    expect(made.apps.map((a: { name: string }) => a.name).sort()).toEqual(['Film Library', 'Router'])
  })

  test('refusals are explained: a revoked connection, a draft decided elsewhere, an expired draft', async ({
    page,
    home,
  }) => {
    await home.enable()
    const laptop = await home.connect('Laptop', FULL)
    const first = await home.propose(laptop, TROUBLESHOOTING)
    const second = await home.propose(laptop, { ...TROUBLESHOOTING, title: 'Second look' })
    const third = await home.propose(laptop, { ...TROUBLESHOOTING, title: 'Third look' })

    // Decided in another window while this review was open.
    await page.goto(home.url + first.reviewPath)
    const dialog = review(page)
    await expect(dialog.locator('[data-review="draft"]')).toBeVisible()
    await home.must('POST', `/api/assistant/proposals/${first.id}/reject`)
    await dialog.getByRole('button', { name: 'Create the new layout' }).click()
    await expect(app.ui.problem(dialog)).toContainText(
      'This draft was already approved or rejected, perhaps in another window.',
    )
    await expect(dialog.locator('[data-review="rejected"]')).toBeVisible()
    expect(await layoutNames(home)).toEqual(['Small'])

    // The connection that made the draft was revoked: reject only.
    await home.must('POST', `/api/assistant/credentials/${laptop.id}/revoke`)
    await page.goto(home.url + second.reviewPath)
    await expect(app.ui.problem(dialog)).toContainText(
      'The credential that made this draft is revoked. The draft can be rejected, not approved.',
    )
    await expect(dialog.getByRole('button', { name: 'Create the new layout' })).toBeDisabled()
    await expect(dialog.getByRole('button', { name: 'Reject' })).toBeEnabled()

    // Expired. A draft lasts 7 days and the server has no setting to shorten that, so the server's own
    // answer for an expired draft is put in place of the real one here (see tests/proposals.test.ts for
    // the server side).
    const real = (await home.must('GET', `/api/assistant/proposals/${third.id}`)).proposal
    await page.route(`**/api/assistant/proposals/${third.id}`, (route) =>
      route.fulfill({
        json: {
          proposal: {
            ...real,
            status: 'expired',
            decidedAt: real.expiresAt,
            canApprove: false,
            canReplace: false,
            problems: [{ code: 'expired', message: 'This draft has expired. Ask the assistant for a new one.' }],
          },
        },
      }),
    )
    await page.goto(home.url + third.reviewPath)
    await expect(dialog.locator('[data-review="expired"]')).toContainText(
      'This draft expired before it was decided, so it can no longer be approved. Nothing was changed.',
    )
    await expect(dialog.getByRole('button', { name: 'Create the new layout' })).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: 'Reject' })).toHaveCount(0)
    await expectSound(page, dialog)
  })

  test('undo asks before deleting a new layout that was edited since', async ({ page, home }) => {
    await home.enable()
    const laptop = await home.connect('Laptop', FULL)
    const draft = await home.propose(laptop, TROUBLESHOOTING)
    await home.must('POST', `/api/assistant/proposals/${draft.id}/approve`, { mode: 'copy' })
    const copy = (await home.must('GET', '/api/state?profile=troubleshooting')).profile
    copy.apps[0].description = 'Edited after approval'
    await home.must('PUT', '/api/profiles/troubleshooting', copy)

    await home.open(page)
    const panel = await home.settings(page, 'Assistant access')
    const item = panel.locator('[data-draft="Troubleshooting"]')
    await item.getByRole('button', { name: 'Undo' }).click()
    const ask = item.getByRole('group', { name: 'Undo' })
    await expect(ask).toContainText(
      'The new layout was changed after it was created. Undo deletes it together with those changes.',
    )
    expect(await layoutNames(home)).toEqual(['Small', 'Troubleshooting'])
    await ask.getByRole('button', { name: 'Keep the layout' }).click()
    await expect(ask).toHaveCount(0)
    expect(await layoutNames(home)).toEqual(['Small', 'Troubleshooting'])

    await item.getByRole('button', { name: 'Undo' }).click()
    await item.getByRole('button', { name: 'Delete it anyway' }).click()
    await expect(item.getByText('Undone', { exact: true })).toBeVisible()
    expect(await layoutNames(home)).toEqual(['Small'])
  })

  test('the whole review works with the keyboard alone', async ({ page, home }) => {
    await home.enable()
    const laptop = await home.connect('Laptop', FULL)
    const draft = await home.propose(laptop, TROUBLESHOOTING)
    await page.goto(home.url + draft.reviewPath)
    const dialog = review(page)
    await expect(dialog.locator('[data-review="draft"]')).toBeVisible()
    // Focus starts inside the dialog and stays there.
    expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true)
    const create = dialog.getByRole('button', { name: 'Create the new layout' })
    for (let i = 0; i < 40 && !(await create.evaluate((el) => el === document.activeElement)); i++) {
      await page.keyboard.press('Tab')
      expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true)
    }
    await expect(create).toBeFocused()
    // The focused control shows a visible ring.
    const ring = await create.evaluate((el) => {
      const s = getComputedStyle(el)
      return s.outlineStyle !== 'none' || s.boxShadow !== 'none'
    })
    expect(ring).toBe(true)
    await page.keyboard.press('Enter')
    const open = dialog.getByRole('button', { name: 'Open the new layout' })
    await expect(open).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(dialog).toBeHidden()
    await expect(app.ui.group(page, 'Still down')).toBeVisible()
  })

  test('at twice the text size (a 640 by 450 window) every screen still fits, and reduced motion is honoured', async ({
    page,
    home,
  }) => {
    test.skip(page.viewportSize()!.width < 640, 'The narrow layout is covered by the mobile project.')
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.setViewportSize({ width: 640, height: 450 })
    await home.enable()
    const laptop = await home.connect('Laptop', FULL)
    const draft = await home.propose(laptop, TROUBLESHOOTING)
    const moving = () =>
      page.evaluate(() =>
        document
          .getAnimations()
          .filter((a) => a.playState === 'running' && Number(a.effect?.getComputedTiming().duration) > 50)
          .flatMap((a) => (a.effect as KeyframeEffect).getKeyframes().flatMap((k) => Object.keys(k)))
          .filter((key) => !['offset', 'computedOffset', 'easing', 'composite', 'opacity'].includes(key)),
      )

    await page.goto(home.url + draft.reviewPath)
    const dialog = review(page)
    await expect(dialog.locator('[data-review="draft"]')).toBeVisible()
    // Dialogs may still fade (the app's own rule for reduced motion); nothing slides, grows or shrinks.
    expect(await moving(), 'nothing moves').toEqual([])
    await expectSound(page, dialog)
    // Every control can be brought into view and used.
    await dialog.getByLabel('Name of the new layout').scrollIntoViewIfNeeded()
    await expect(dialog.getByLabel('Name of the new layout')).toBeInViewport()
    await expect(dialog.getByRole('button', { name: 'Create the new layout' })).toBeInViewport()
    await expect(dialog.getByRole('button', { name: 'Reject' })).toBeInViewport()
    await page.keyboard.press('Escape')

    const panel = await home.settings(page, 'Assistant access')
    await expectSound(page, panel)
    await panel.getByRole('button', { name: 'Connect an assistant' }).click()
    const connect = app.ui.dialog(page, 'Connect an assistant')
    await expect(connect.getByLabel('Name', { exact: true })).toBeVisible()
    expect(await moving()).toEqual([])
    await expectSound(page, connect)
    await connect.getByLabel('Name', { exact: true }).fill('Desk')
    await connect.getByRole('button', { name: 'Create the credential' }).click()
    const shown = app.ui.dialog(page, 'Credential created')
    await expect(shown.locator('[data-handover] code').first()).toBeVisible()
    await expectSound(page, shown)
    await shown.locator('[data-connection-test]').scrollIntoViewIfNeeded()
    await expect(shown.locator('[data-connection-test]')).toBeInViewport()
    await expect(shown.getByRole('button', { name: 'Done' })).toBeInViewport()
  })
})
