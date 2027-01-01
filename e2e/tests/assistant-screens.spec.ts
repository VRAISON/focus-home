// Pictures of every assistant and sharing screen at three widths, for people to look at. Not a test
// of behaviour: it only runs when asked for.
//
//   FOCUS_E2E_ASSISTANT_SHOTS=1 npx playwright test assistant-screens --project=chromium-desktop
//
// Files go to e2e/screenshots/after/assistant/<screen>-<width>.png. Everything shown is fictional.
import fs from 'node:fs'
import path from 'node:path'
import type { Locator, Page } from '@playwright/test'
import { REPO_ROOT } from '../support/server.ts'
import { settle } from '../support/shots.ts'
import { app, expect, TROUBLESHOOTING, test } from './assistant-support.ts'

const OUT = path.join(REPO_ROOT, 'e2e/screenshots/after/assistant')
const SIZES = [
  { width: 390, height: 844 },
  { width: 820, height: 1180 },
  { width: 1440, height: 900 },
]
const FULL = ['status', 'catalog', 'history', 'links', 'propose']

/** One picture per width. `bottom` scrolls the given dialog or panel to its end first. */
async function snap(page: Page, name: string, opts: { bottomOf?: Locator } = {}) {
  fs.mkdirSync(OUT, { recursive: true })
  // A passing message would cover a corner of the picture.
  await expect(app.ui.toast(page).locator(':scope > *')).toHaveCount(0, { timeout: 15_000 })
  // No picture shows a whole credential, even one from a server that no longer exists.
  await page.evaluate(() => {
    for (const el of document.querySelectorAll('code, input, textarea')) {
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        if (/fha_[A-Za-z0-9_-]{8,}/.test(el.value))
          el.value = el.value.replace(/fha_[A-Za-z0-9_-]{8,}/g, 'fha_••••••••')
      } else if (/fha_[A-Za-z0-9_-]{8,}/.test(el.textContent ?? '')) el.textContent = 'fha_••••••••'
    }
  })
  for (const size of SIZES) {
    await page.setViewportSize(size)
    await settle(page)
    if (opts.bottomOf)
      await opts.bottomOf.evaluate((el) => {
        for (const s of [el, ...el.querySelectorAll<HTMLElement>('*')])
          if (s.scrollHeight > s.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(s).overflowY))
            s.scrollTop = s.scrollHeight
      })
    await page.screenshot({
      path: path.join(OUT, `${name}-${size.width}.png`),
      animations: 'disabled',
      caret: 'hide',
      scale: 'css',
    })
  }
  await page.setViewportSize(SIZES[2])
}

test.describe('pictures of the assistant and sharing screens', () => {
  test.skip(process.env.FOCUS_E2E_ASSISTANT_SHOTS !== '1', 'Only when FOCUS_E2E_ASSISTANT_SHOTS=1.')
  test.skip(({ browserName }) => browserName !== 'chromium', 'One engine is enough for pictures.')
  test.setTimeout(240_000)

  test('assistant access: off, on, connecting, the credential, connections, launch links', async ({ page, home }) => {
    await home.open(page)
    const panel = await home.settings(page, 'Assistant access')
    await expect(panel.locator('[data-assistant="off"]')).toBeVisible()
    await snap(page, 'access-off')

    await panel.getByRole('switch', { name: 'Let assistants connect' }).click()
    await expect(panel.locator('[data-assistant="on"]')).toBeVisible()
    await snap(page, 'access-on-empty')

    await panel.getByRole('button', { name: 'Connect an assistant' }).click()
    const dialog = app.ui.dialog(page, 'Connect an assistant')
    await dialog.getByLabel('Name', { exact: true }).fill('Laptop, Claude Code')
    await dialog.getByRole('checkbox', { name: /Names and groups/ }).check()
    await snap(page, 'connect')
    await snap(page, 'connect-end', { bottomOf: dialog })
    await dialog.getByRole('button', { name: 'Create the credential' }).click()

    const shown = app.ui.dialog(page, 'Credential created')
    const secret = (await shown.locator('[data-handover] code').first().innerText()).trim()
    await snap(page, 'credential-once')
    await snap(page, 'credential-once-end', { bottomOf: shown })
    await home.assistant(secret, '/whoami')
    await expect(shown.locator('[data-connection-test]')).toContainText('Connection test passed.', { timeout: 15_000 })
    await snap(page, 'credential-tested', { bottomOf: shown })
    await shown.getByRole('button', { name: 'Done' }).click()

    const desk = await home.connect('Desk computer', FULL)
    await home.connect('Old tablet', ['status'])
    await home.assistant(desk.secret, '/layouts')
    const old = (await home.must('GET', '/api/assistant')).credentials.find(
      (c: { name: string }) => c.name === 'Old tablet',
    )
    await home.must('POST', `/api/assistant/credentials/${old.id}/revoke`)
    const links = await home.must('GET', '/api/assistant/links?layout=small')
    const router = links.apps.find((a: { name: string }) => a.name === 'Router')
    await home.must('PUT', '/api/assistant/links', { layoutId: 'small', approve: [router.appId] })
    await page.reload()
    const again = await home.settings(page, 'Assistant access')
    await expect(again.locator('[data-connection="Desk computer"]')).toBeVisible()
    await snap(page, 'connections')
    await again
      .locator('[data-connection="Desk computer"]')
      .getByRole('button', { name: 'Change what it sees' })
      .click()
    await again.locator('[data-connection="Desk computer"]').scrollIntoViewIfNeeded()
    await snap(page, 'connection-change')
    await again.locator('[data-connection="Desk computer"]').getByRole('button', { name: 'Cancel' }).click()
    await again
      .locator('[data-connection="Desk computer"]')
      .getByRole('button', { name: 'Revoke Desk computer' })
      .click()
    await snap(page, 'connection-revoke-confirm')
    await page.keyboard.press('Escape')
    await again.getByRole('region', { name: 'Launch links' }).scrollIntoViewIfNeeded()
    await snap(page, 'launch-links', { bottomOf: again })
  })

  test('drafts: the notice, the list, the review, approved, problems, undo', async ({ page, home }) => {
    await home.enable()
    const laptop = await home.connect('Laptop, Claude Code', FULL)
    const draft = await home.propose(laptop, TROUBLESHOOTING)
    await home.open(page)
    await expect(page.locator('[data-drafts-waiting]')).toBeVisible()
    await snap(page, 'drafts-notice')

    await page.goto(home.url + draft.reviewPath)
    const dialog = app.ui.dialog(page, 'Review a draft layout')
    await expect(dialog.locator('[data-review="draft"]')).toBeVisible()
    await snap(page, 'review')
    await snap(page, 'review-end', { bottomOf: dialog })
    await dialog.getByRole('button', { name: 'Edit the draft' }).click()
    await snap(page, 'review-editing', { bottomOf: dialog })
    await dialog.getByRole('button', { name: 'Done editing' }).click()
    await dialog.getByRole('radio', { name: /Replace “Small”/ }).check()
    await snap(page, 'review-replace', { bottomOf: dialog })
    await dialog.getByRole('radio', { name: /Create as a new layout/ }).check()
    await dialog.getByRole('button', { name: 'Create the new layout' }).click()
    await expect(dialog.locator('[data-approved]')).toBeVisible()
    await snap(page, 'review-approved')

    // A second draft that can no longer be approved as it stands.
    const second = await home.propose(laptop, { ...TROUBLESHOOTING, title: 'Evening check' })
    const profile = (await home.must('GET', '/api/state?profile=small')).profile
    profile.apps.find((a: { name: string }) => a.name === 'Storage Box').hidden = true
    await home.must('PUT', '/api/profiles/small', profile)
    await page.goto(home.url + second.reviewPath)
    await expect(app.ui.problem(dialog)).toBeVisible()
    await snap(page, 'review-problem')
    await dialog.getByRole('button', { name: 'Reject' }).click()
    await expect(dialog.locator('[data-review="rejected"]')).toBeVisible()
    await snap(page, 'review-rejected')
    await page.keyboard.press('Escape')

    await home.propose(laptop, {
      ...TROUBLESHOOTING,
      title: 'Media evening',
      groups: [{ title: 'Tonight', apps: ['Film Library', 'Music Room'] }],
      favorites: [],
    })
    const copy = (await home.must('GET', '/api/state?profile=troubleshooting')).profile
    copy.apps[0].description = 'Edited after approval'
    await home.must('PUT', '/api/profiles/troubleshooting', copy)
    const panel = await home.settings(page, 'Assistant access')
    const list = panel.getByRole('region', { name: 'Drafts from assistants' })
    await list.scrollIntoViewIfNeeded()
    await snap(page, 'drafts-list', { bottomOf: panel })
    await list.locator('[data-draft="Troubleshooting"]').getByRole('button', { name: 'Undo' }).click()
    await expect(list.getByRole('button', { name: 'Delete it anyway' })).toBeVisible()
    await snap(page, 'drafts-undo-confirm', { bottomOf: panel })
  })

  test('sharing: the entry points, options, the file, adding from a recipe and from a file', async ({ page, home }) => {
    const exported = await home.must('POST', '/api/share/export', { layoutId: 'small', includeAddresses: false })
    await home.open(page)
    const panel = await home.settings(page, 'Layouts')
    const section = panel.locator('[data-share-section]')
    await section.scrollIntoViewIfNeeded()
    await snap(page, 'share-entry')

    await section.getByRole('button', { name: 'Share', exact: true }).click()
    const share = app.ui.dialog(page, 'Share a layout')
    await share.getByLabel('Description (optional)').fill('Twelve household services in three groups.')
    await snap(page, 'share-options')
    await share.getByRole('button', { name: 'Preview the file' }).click()
    const file = app.ui.dialog(page, 'Check the file before you share it')
    await expect(file.locator('[data-share-file]')).toBeVisible()
    await snap(page, 'share-file')
    await file.getByRole('button', { name: 'Back' }).click()
    await share.getByRole('checkbox', { name: /Include addresses/ }).check()
    await share.getByRole('button', { name: 'Preview the file' }).click()
    await expect(file.getByText('This file contains your addresses.')).toBeVisible()
    await snap(page, 'share-file-with-addresses')
    await page.keyboard.press('Escape')

    await section.getByRole('button', { name: 'Add', exact: true }).click()
    const add = app.ui.dialog(page, 'Add from a file or recipe')
    await add.getByRole('radio', { name: /^Troubleshooting/ }).check()
    await snap(page, 'add-choose')
    await add.getByRole('button', { name: 'Continue' }).click()
    const preview = app.ui.dialog(page, 'Check what will be created')
    await expect(preview.locator('[data-will-create]')).toBeVisible()
    await snap(page, 'add-recipe-preview')
    await snap(page, 'add-recipe-preview-end', { bottomOf: preview })
    await preview.getByRole('button', { name: 'Create the new layout' }).click()
    await expect(app.ui.dialog(page, 'Layout created').locator('[data-created]')).toBeVisible()
    await snap(page, 'add-created')
    await app.ui.dialog(page, 'Layout created').getByRole('button', { name: 'Close' }).last().click()

    await section.getByRole('button', { name: 'Add', exact: true }).click()
    await add.getByRole('radio', { name: /A share file someone gave you/ }).check()
    await add.getByLabel('Or paste the text of the file').fill('{"hello": "world"}')
    await add.getByRole('button', { name: 'Continue' }).click()
    await expect(app.ui.problem(add)).toBeVisible()
    await snap(page, 'add-not-a-share-file', { bottomOf: add })
    await add.getByLabel('Or paste the text of the file').fill(exported.text)
    await add.getByRole('button', { name: 'Continue' }).click()
    await expect(preview.locator('[data-import-notes]')).toBeVisible()
    await snap(page, 'add-file-preview')
  })
})
