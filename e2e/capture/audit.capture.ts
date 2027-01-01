// Measurements for the before/after comparison (e2e/BASELINE-FINDINGS.md holds the "before").
// Runs with the capture set:
//
//   FOCUS_E2E_CAPTURE=after npx playwright test audit        the release candidate (this file as it is)
//   npx tsx e2e/capture/audit-summary.ts after
//   FOCUS_E2E_CAPTURE=before FOCUS_E2E_ROOT=<built v0.1.0 checkout> npx playwright test audit
//       needs this file and support/app.ts from that time: git show 344b49b:e2e/capture/audit.capture.ts
//
// Each check writes plain numbers to e2e/audit/<before|after>/<engine>-<viewport>/<check>.json, under
// the same names as the v0.1.0 run so the two can be laid side by side.
// Nothing here fails on a finding: it records what is there. The tests that fail on findings are in
// e2e/tests (a11y-sweep.spec.ts scans every screen in both modes).
import fs from 'node:fs'
import path from 'node:path'
import { AxeBuilder } from '@axe-core/playwright'
import type { Locator, Page, TestInfo } from '@playwright/test'
import { VIEWPORTS, type ViewportName } from '../../playwright.config.ts'
import { CARD_STYLES, SETTINGS_TABS, THEMES } from '../support/app.ts'
import { test } from '../support/fixtures.ts'
import { REPO_ROOT } from '../support/server.ts'
import { CAPTURE_SET, settle, shot } from '../support/shots.ts'
import { test as access, seedClaimedWithoutDatabase } from '../tests/access-support.ts'

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

function record(info: TestInfo, check: string, data: unknown): void {
  const { engine, viewport } = info.project.metadata as { engine: string; viewport: string }
  const file = path.join(REPO_ROOT, 'e2e/audit', CAPTURE_SET, `${engine}-${viewport}`, `${check}.json`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`)
}

async function axe(page: Page) {
  await settle(page)
  const results = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze()
  // axe cannot judge text over gradients, blur or see-through panels: it lists those as "needs review"
  // instead of pass or fail. Keep that count, so "0 contrast findings" is not read as "contrast is fine".
  const unsure = results.incomplete.find((v) => v.id === 'color-contrast')?.nodes.length ?? 0
  const found = results.violations.map((v) => ({
    rule: v.id,
    impact: v.impact,
    help: v.help,
    elements: v.nodes.length,
    // For contrast findings keep the measured ratios; for the rest one example element is enough.
    worstContrast:
      v.id === 'color-contrast'
        ? Math.min(...v.nodes.map((n) => Number((n.any[0]?.data as any)?.contrastRatio ?? 99)))
        : undefined,
    colours:
      v.id === 'color-contrast'
        ? [
            ...new Set(
              v.nodes.map((n) => `${(n.any[0]?.data as any)?.fgColor} on ${(n.any[0]?.data as any)?.bgColor}`),
            ),
          ].slice(0, 8)
        : undefined,
    example: v.nodes[0]?.target.join(' ').slice(0, 160),
  }))
  return unsure
    ? [
        ...found,
        {
          rule: 'color-contrast (could not be judged)',
          impact: 'needs review',
          help: 'Text over a gradient, blur or see-through panel: axe could not measure it',
          elements: unsure,
        },
      ]
    : found
}

/** Relative luminance and contrast ratio as WCAG defines them. */
function contrastRatio(a: number[], b: number[]): number {
  const lum = (c: number[]) => {
    const [r, g, bl] = c.map((v) => {
      const x = v / 255
      return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl
  }
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x)
  return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100
}

/**
 * Measures contrast the way an eye sees it: the text colour the browser computed against the colour
 * that actually fills most of the area behind the text in a screenshot (so gradients, blur and
 * see-through panels are included, which axe cannot do).
 */
async function contrastSamples(page: Page, app: typeof import('../support/app.ts')) {
  const { default: sharp } = await import('sharp')
  const out: {
    name: string
    text: string
    size: string
    colour: string
    background: string
    ratio: number
    needs: number
    passes: boolean
  }[] = []
  for (const sample of app.CONTRAST_SAMPLES) {
    const el = sample.find(page)
    if (!(await el.count()) || !(await el.isVisible())) continue
    const info = await el.evaluate((node) => {
      const input = node as HTMLInputElement
      const style =
        input.placeholder !== undefined && input.placeholder && !input.value
          ? getComputedStyle(node, '::placeholder')
          : getComputedStyle(node)
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 1
      const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D
      ctx.fillStyle = style.color
      ctx.fillRect(0, 0, 1, 1)
      const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data
      return {
        rgb: [r, g, b],
        size: `${style.fontSize} / ${style.fontWeight}`,
        text: (input.placeholder && !input.value ? input.placeholder : (node.textContent ?? '')).trim().slice(0, 40),
      }
    })
    const { data } = await sharp(await el.screenshot({ animations: 'disabled', caret: 'hide', scale: 'css' }))
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })
    const seen = new Map<string, number>()
    for (let i = 0; i < data.length; i += 3) {
      // Group near-identical shades together (steps of 4), so film grain does not split the vote.
      const key = `${data[i] >> 2},${data[i + 1] >> 2},${data[i + 2] >> 2}`
      seen.set(key, (seen.get(key) ?? 0) + 1)
    }
    const background = [...seen]
      .sort((a, b) => b[1] - a[1])[0][0]
      .split(',')
      .map((v) => Number(v) * 4 + 2)
    const ratio = contrastRatio(info.rgb, background)
    out.push({
      name: sample.name,
      text: info.text,
      size: info.size,
      colour: `rgb(${info.rgb.join(', ')})`,
      background: `rgb(${background.join(', ')})`,
      ratio,
      needs: sample.needs,
      passes: ratio >= sample.needs,
    })
  }
  return out
}

test.describe('contrast of secondary text', () => {
  test.use({ layout: 'built-in' })
  test('dark and light, every theme', async ({ page, app, ownerApi }, info) => {
    test.setTimeout(120_000)
    const out: Record<string, Awaited<ReturnType<typeof contrastSamples>>> = {}
    for (const mode of ['dark', 'light'] as const) {
      for (const theme of THEMES) {
        await app.setLayoutOptions(ownerApi, app.BUILT_IN.example, { mode, theme })
        await app.openDashboard(page)
        await settle(page)
        out[`${mode} / ${theme}`] = await contrastSamples(page, app)
      }
    }
    record(info, 'contrast', out)
  })
})

test.describe('axe on every screen', () => {
  test.use({ layout: 'built-in' })

  test('example layout screens', async ({ page, app, ownerApi }, info) => {
    test.setTimeout(240_000)
    const out: Record<string, Awaited<ReturnType<typeof axe>>> = {}
    const fresh = async () => {
      await app.openDashboard(page)
    }

    await fresh()
    out.dashboard = await axe(page)

    await app.actions.search(page, 'net')
    out['search-results'] = await axe(page)

    await fresh()
    await page.locator('header .health-pill').click()
    await app.ui.dialog(page, 'Health').waitFor()
    out['health-drawer'] = await axe(page)
    await app.ui
      .dialog(page, 'Health')
      .getByRole('button', { name: /Video Rendering/ })
      .click()
    await app.ui.dialog(page, 'Video Rendering').waitFor()
    out['health-application'] = await axe(page)

    await fresh()
    await app.actions.openContextMenu(page, 'Film Library')
    out['context-menu'] = await axe(page)

    await fresh()
    await app.actions.enterEditMode(page)
    out['edit-mode'] = await axe(page)

    await app.actions.openAddApplication(page)
    out['add-application'] = await axe(page)

    for (const tab of SETTINGS_TABS) {
      await fresh()
      await app.actions.openSettings(page, tab.label)
      await page.waitForLoadState('networkidle')
      out[`settings-${tab.id}`] = await axe(page)
    }

    await fresh()
    await app.actions.openImport(page)
    out['import-step-1'] = await axe(page)
    await app.actions.reviewImport(page, app.IMPORT_SAMPLE)
    out['import-step-2-review'] = await axe(page)

    await fresh()
    await app.actions.enterFocusMode(page)
    out['focus-mode'] = await axe(page)

    await app.setLayoutOptions(ownerApi, app.BUILT_IN.example, { mode: 'light' })
    await fresh()
    out['mode-light'] = await axe(page)
    await app.setLayoutOptions(ownerApi, app.BUILT_IN.example, { mode: 'dark' })

    for (const theme of THEMES) {
      await app.setLayoutOptions(ownerApi, app.BUILT_IN.example, { theme })
      await fresh()
      out[`theme-${theme}`] = await axe(page)
    }
    await app.setLayoutOptions(ownerApi, app.BUILT_IN.example, { theme: THEMES[0] })

    for (const cards of CARD_STYLES) {
      await app.setLayoutOptions(ownerApi, app.BUILT_IN.example, { cards })
      await fresh()
      out[`cards-${cards}`] = await axe(page)
    }
    record(info, 'axe-example-layout', out)
  })
})

test.describe('axe, not signed in', () => {
  test.use({ layout: 'built-in', role: 'visitor' })
  test('sign-in screen', async ({ page, app }, info) => {
    const screen = await app.actions.openSignIn(page)
    const out: Record<string, Awaited<ReturnType<typeof axe>>> = { 'sign-in': await axe(page) }
    await screen.getByRole('button', { name: app.TEXT.memberChoice, exact: true }).click()
    out['sign-in-household-member'] = await axe(page)
    record(info, 'axe-sign-in', out)
  })
})

access.describe('axe, first run', () => {
  access.use({ role: 'visitor', clockMode: 'real' })
  access('setup, the choices after it, recovery', async ({ page, app, startFreshServer }, info) => {
    const out: Record<string, Awaited<ReturnType<typeof axe>>> = {}
    const fresh = await startFreshServer()
    await page.goto(fresh.baseURL)
    await app.ui.screen(page, 'setup').waitFor()
    out.setup = await axe(page)
    await app.actions.completeSetup(page, app.readSetupCode(fresh), app.throwawayPassword())
    out['welcome-choices'] = await axe(page)
    const locked = await startFreshServer({ seed: seedClaimedWithoutDatabase })
    await page.goto(locked.baseURL)
    await app.ui.screen(page, 'recovery').waitFor()
    out.recovery = await axe(page)
    record(info, 'axe-first-run', out)
  })
})

test.describe('axe, other layouts', () => {
  test('empty layout', async ({ page, app, useLayouts }, info) => {
    await useLayouts('empty')
    await app.openDashboard(page, { waitForApps: false })
    record(info, 'axe-empty-layout', { 'empty-layout': await axe(page) })
  })
  test('large layout', async ({ page, app, useLayouts }, info) => {
    test.setTimeout(180_000)
    await useLayouts('large')
    await app.openDashboard(page)
    record(info, 'axe-large-250', { 'large-250': await axe(page) })
  })
})

/** Text that is cut off, rows that stop short, small touch targets, status shown by colour alone. */
async function measureLayout(page: Page, app: typeof import('../support/app.ts')) {
  const fav = app.ui.favouriteTiles(page)
  const infra = app.ui.infrastructureTiles(page)
  const rows = async (tiles: Locator) =>
    tiles.evaluateAll((els) => {
      const boxes = els.map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0)
      if (!boxes.length) return null
      const tops = [...new Set(boxes.map((b) => Math.round(b.top)))].sort((a, b) => a - b)
      const perRow = tops.map((t) => boxes.filter((b) => Math.round(b.top) === t).length)
      const left = Math.min(...boxes.map((b) => b.left))
      const lastRowRight = Math.max(
        ...boxes.filter((b) => Math.round(b.top) === tops[tops.length - 1]).map((b) => b.right),
      )
      const firstRowRight = Math.max(...boxes.filter((b) => Math.round(b.top) === tops[0]).map((b) => b.right))
      return {
        tiles: boxes.length,
        perRow,
        left: Math.round(left),
        firstRowRight: Math.round(firstRowRight),
        lastRowRight: Math.round(lastRowRight),
        tileWidths: [...new Set(boxes.map((b) => Math.round(b.width)))],
      }
    })

  const general = await page.evaluate(() => {
    const main = document.querySelector('main') as HTMLElement
    const mainBox = main.getBoundingClientRect()
    const padL = Number.parseFloat(getComputedStyle(main).paddingLeft)
    const padR = Number.parseFloat(getComputedStyle(main).paddingRight)
    const region = (el: Element) =>
      el.closest('section[aria-label="Favorites"]')
        ? 'favourites'
        : el.closest('#infrastructure')
          ? 'infrastructure'
          : el.closest('.groups')
            ? 'groups'
            : el.closest('header')
              ? 'header'
              : 'other'
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect()
      const s = getComputedStyle(el)
      return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'
    }

    // Text cut off with an ellipsis (one line) or by a line limit (several lines).
    const cut: { region: string; text: string; shown: number; needed: number }[] = []
    for (const el of document.querySelectorAll<HTMLElement>('main *')) {
      if (!el.textContent?.trim() || !visible(el)) continue
      const s = getComputedStyle(el)
      const oneLine = s.textOverflow === 'ellipsis' && s.overflowX === 'hidden' && el.scrollWidth > el.clientWidth + 1
      const clamped = s.webkitLineClamp !== 'none' && s.webkitLineClamp !== '' && el.scrollHeight > el.clientHeight + 1
      if (oneLine || clamped)
        cut.push({
          region: region(el),
          text: el.textContent.trim().slice(0, 80),
          shown: el.clientWidth,
          needed: el.scrollWidth,
        })
    }
    const cutByRegion: Record<string, number> = {}
    for (const c of cut) cutByRegion[c.region] = (cutByRegion[c.region] ?? 0) + 1

    // Things a finger has to hit.
    const targets = [
      ...document.querySelectorAll<HTMLElement>(
        'a[href], button, input, select, textarea, [role="button"], [role="switch"], [role="option"], [role="menuitem"], [tabindex]:not([tabindex="-1"])',
      ),
    ].filter(visible)
    const sizes = targets.map((el) => {
      const r = el.getBoundingClientRect()
      return {
        w: Math.round(r.width),
        h: Math.round(r.height),
        name: (el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || el.tagName)
          .trim()
          .slice(0, 50),
        region: region(el),
      }
    })
    const under = (n: number) => sizes.filter((s) => Math.min(s.w, s.h) < n)
    const smallByRegion: Record<string, number> = {}
    for (const s of under(44)) smallByRegion[s.region] = (smallByRegion[s.region] ?? 0) + 1

    // Status marks: is there any text or name next to the colour? (v0.1.0 marked them `data-status`,
    // the release candidate `data-state`, with the state in words inside or beside the mark.)
    const dots = [...document.querySelectorAll<HTMLElement>('.dot[data-status], .dot[data-state]')].filter(visible)
    // Named: the mark carries words itself (for a screen reader), or words are written right beside it.
    const named = dots.filter(
      (d) =>
        d.getAttribute('aria-label') ||
        d.getAttribute('title') ||
        d.textContent?.trim() ||
        (d.parentElement?.textContent ?? '').trim().length > 0,
    )

    const doc = document.documentElement
    return {
      window: { width: doc.clientWidth, height: doc.clientHeight },
      content: {
        left: Math.round(mainBox.left + padL),
        right: Math.round(mainBox.right - padR),
        width: Math.round(mainBox.width - padL - padR),
      },
      sidewaysScroll: doc.scrollWidth > doc.clientWidth,
      pageHeight: doc.scrollHeight,
      cutOff: { total: cut.length, byRegion: cutByRegion, examples: cut.slice(0, 40) },
      targets: {
        total: sizes.length,
        under44: under(44).length,
        under24: under(24).length,
        under44ByRegion: smallByRegion,
        smallest: under(44)
          .sort((a, b) => Math.min(a.w, a.h) - Math.min(b.w, b.h))
          .slice(0, 12),
      },
      statusDots: { total: dots.length, colourOnly: dots.length - named.length },
    }
  })
  return { ...general, favouritesRow: await rows(fav), infrastructureTiles: await rows(infra) }
}

test.describe('layout measurements, example layout', () => {
  test.use({ layout: 'built-in' })
  test('cut-off text, short rows, touch targets', async ({ page, app }, info) => {
    await app.openDashboard(page)
    await settle(page)
    record(info, 'layout-example', await measureLayout(page, app))
  })
})

test.describe('layout measurements, large layout', () => {
  test.use({ layout: 'large' })
  test('cut-off text, short rows, touch targets', async ({ page, app }, info) => {
    await app.openDashboard(page)
    await settle(page)
    record(info, 'layout-large-250', await measureLayout(page, app))
  })
})

/**
 * Opens a dialog from the keyboard and checks the four things a keyboard or screen-reader user needs:
 * focus moves into it, Tab cannot leave it, Escape closes it, and focus goes back to where it was.
 */
async function probeDialog(page: Page, opener: Locator, dialog: Locator) {
  await opener.focus()
  await page.keyboard.press('Enter')
  await dialog.waitFor({ state: 'visible' })
  await settle(page)
  const inside = () => dialog.evaluate((d) => d.contains(document.activeElement))
  const focusMovesInOnOpen = await inside()
  const facts = await dialog.evaluate((d) => {
    const main = document.querySelector('main')
    return {
      ariaModal: d.getAttribute('aria-modal'),
      hasName: !!(d.getAttribute('aria-label') || d.getAttribute('aria-labelledby')),
      // The product marks the page behind its layers inert on a wrapper, not always on <main> itself.
      pageBehindIsInert: !!main && (!!main.closest('[inert]') || main.getAttribute('aria-hidden') === 'true'),
      focusableInside: d.querySelectorAll(
        'a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])',
      ).length,
    }
  })
  const focusEdge = (which: 'first' | 'last') =>
    dialog.evaluate((d, w) => {
      const all = [
        ...d.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]):not([type="file"]), select, textarea, [tabindex]:not([tabindex="-1"])',
        ),
      ].filter((e) => e.getBoundingClientRect().width > 0)
      ;(w === 'first' ? all[0] : all[all.length - 1])?.focus()
    }, which)
  await focusEdge('last')
  await page.keyboard.press('Tab')
  const tabFromLastStaysInside = await inside()
  await focusEdge('first')
  await page.keyboard.press('Shift+Tab')
  const shiftTabFromFirstStaysInside = await inside()
  await focusEdge('first')
  await page.keyboard.press('Escape')
  const escapeCloses = await dialog.waitFor({ state: 'hidden', timeout: 3000 }).then(() => true, () => false) // biome-ignore format: compact
  const openerStillThere = (await opener.count()) > 0
  const focusReturnsToOpener = openerStillThere ? await opener.evaluate((el) => el === document.activeElement) : false
  const focusAfterClose = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement
    return el === document.body
      ? '(nothing: the page body)'
      : (el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || el.tagName)
          .trim()
          .split('\n')[0]
          .slice(0, 60)
  })
  return {
    focusMovesInOnOpen,
    ...facts,
    tabFromLastStaysInside,
    shiftTabFromFirstStaysInside,
    escapeCloses,
    openerStillThere,
    focusReturnsToOpener,
    focusAfterClose,
  }
}

test.describe('keyboard and focus', () => {
  test.use({ layout: 'built-in' })

  test('tab order, focus ring, and what focus reveals', async ({ page, app }, info) => {
    await app.openDashboard(page)
    const stops: { name: string; tag: string; ring: boolean }[] = []
    // Safari stops Tab only on fields unless "Tab moves to every control" is on; Option with Tab always
    // visits buttons and links too. (The v0.1.0 numbers for WebKit were taken with plain Tab.)
    const key = info.project.metadata.engine === 'webkit' ? 'Alt+Tab' : 'Tab'
    for (let i = 0; i < 24; i++) {
      await page.keyboard.press(key)
      stops.push(
        await page.evaluate(() => {
          const el = document.activeElement as HTMLElement
          // A ring is whatever is drawn differently because of focus: on the control itself, or on the
          // box around it (the search field draws its ring on its frame). Compare with focus taken away.
          const look = () =>
            [el, el.parentElement, el.parentElement?.parentElement]
              .filter((n): n is HTMLElement => !!n)
              .map((n) => {
                const s = getComputedStyle(n)
                return `${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor} | ${s.boxShadow} | ${s.borderColor}`
              })
              .join(' || ')
          const focused = look()
          el.blur()
          const plain = look()
          el.focus({ preventScroll: true })
          return {
            name: (el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || '')
              .trim()
              .slice(0, 60),
            tag: el.tagName.toLowerCase(),
            ring: focused !== plain,
          }
        }),
      )
    }
    // Does focusing a launcher show its full name and address anywhere on screen (not only in a mouse tooltip)?
    const longName = 'Wireless Controller'
    const link = app.ui.launcher(page, longName)
    await link.focus()
    const revealed = await page.evaluate((name) => {
      const el = document.activeElement as HTMLElement
      const card = el.closest('.card') as HTMLElement
      const label = [...card.querySelectorAll<HTMLElement>('*')].find(
        (n) => n.children.length === 0 && n.textContent?.trim() === name,
      )
      const popups = [...document.querySelectorAll('[role="tooltip"]')].length
      return {
        labelStillCut: label ? label.scrollWidth > label.clientWidth + 1 : null,
        tooltipElements: popups,
        describedBy: el.getAttribute('aria-describedby'),
      }
    }, longName)
    record(info, 'keyboard', {
      firstStops: stops,
      skipLink: /skip/i.test(stops[0]?.name ?? ''),
      stopsWithoutVisibleRing: stops.filter((s) => !s.ring).length,
      focusOnLongName: revealed,
    })
  })

  test('dialogs keep and return focus', async ({ page, app }, info) => {
    const results: Record<string, unknown> = {}

    await app.openDashboard(page)
    results.settings = await probeDialog(page, app.ui.settingsButton(page), app.ui.settingsPanel(page))

    await app.openDashboard(page)
    await app.actions.enterEditMode(page)
    results['add-application'] = await probeDialog(
      page,
      page
        .locator('.groups')
        .getByRole('button', { name: /^Add( an application to .+)?$/ })
        .first(),
      app.ui.dialog(page, app.TEXT.addApplicationDialog),
    )

    // The import wizard is opened from Settings, which closes as the wizard opens, so its opener is gone by design.
    await app.openDashboard(page)
    const panel = await app.actions.openSettings(page, 'Applications')
    results.import = await probeDialog(
      page,
      panel.getByRole('button', { name: 'Import', exact: true }),
      app.ui.dialog(page, app.TEXT.importDialog),
    )

    record(info, 'dialogs', results)
  })
})

test.describe('sign-in screen focus', () => {
  test.use({ layout: 'built-in', role: 'visitor' })
  test('where the keyboard starts and what Tab visits', async ({ page, app }, info) => {
    // v0.1.0 signed people in with a dialog over the dashboard; now it is a screen of its own, so
    // there is nothing to trap or return focus to. What matters is where the keyboard starts.
    const screen = await app.actions.openSignIn(page)
    await settle(page)
    const nameOfFocus = () =>
      page.evaluate(() => {
        const el = document.activeElement as HTMLElement
        if (!el || el === document.body) return '(nothing: the page body)'
        const labelled = el.id ? document.querySelector(`label[for="${el.id}"]`)?.textContent : ''
        return (el.getAttribute('aria-label') || labelled || el.textContent || el.tagName).trim().slice(0, 60)
      })
    const focusOnOpen = await nameOfFocus()
    const key = info.project.metadata.engine === 'webkit' ? 'Alt+Tab' : 'Tab'
    const stops: string[] = []
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press(key)
      stops.push(await nameOfFocus())
    }
    record(info, 'dialog-sign-in', {
      'sign-in': {
        isAScreenNotADialog: (await screen.getAttribute('role')) !== 'dialog',
        heading: await screen.getByRole('heading', { level: 1 }).innerText(),
        focusOnOpen,
        tabStops: stops,
        tabStaysOnTheScreen: await screen.evaluate((el) => el.contains(document.activeElement)),
      },
    })
  })
})

test.describe('zoom and motion', () => {
  test.use({ layout: 'built-in' })

  test('200% zoom', async ({ page, app }, info) => {
    // Zooming a browser to 200% halves the width the page has to work with; that is what this sets.
    const viewport = info.project.metadata.viewport as ViewportName
    const full = VIEWPORTS[viewport]
    await page.setViewportSize({ width: Math.round(full.width / 2), height: Math.round(full.height / 2) })
    await app.openDashboard(page)
    await settle(page)
    const dashboard = await measureLayout(page, app)
    await shot(page, info, 'zoom-200-dashboard')
    await app.actions.openSettings(page, 'Appearance')
    const settingsClipped = await app.ui.settingsPanel(page).evaluate((panel) => {
      let overlapping = 0
      const rows = [...panel.querySelectorAll<HTMLElement>('*')].filter(
        (e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX !== 'visible',
      )
      for (const e of panel.querySelectorAll<HTMLElement>('*'))
        if (e.getBoundingClientRect().right > panel.getBoundingClientRect().right + 1) overlapping++
      return { elementsPastPanelEdge: overlapping, scrollingSideways: rows.length }
    })
    await shot(page, info, 'zoom-200-settings')
    record(info, 'zoom-200', {
      equivalentWindow: page.viewportSize(),
      sidewaysScroll: dashboard.sidewaysScroll,
      cutOff: dashboard.cutOff.total,
      cutOffByRegion: dashboard.cutOff.byRegion,
      settings: settingsClipped,
    })
  })

  test('reduced motion', async ({ page, app }, info) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await app.openDashboard(page)
    await settle(page)
    // Watch the settings panel slide in: how long does it keep moving when the device asks for less motion?
    await page.evaluate(() => {
      const w = window as any
      w.__frames = []
      const watch = () => {
        const el = document.querySelector('aside[role="dialog"]') as HTMLElement | null
        if (el) {
          const s = getComputedStyle(el)
          w.__frames.push({ t: performance.now(), transform: s.transform, opacity: s.opacity })
        }
        if (w.__frames.length < 120) requestAnimationFrame(watch)
      }
      requestAnimationFrame(watch)
    })
    await app.ui.settingsButton(page).click()
    await app.ui.settingsPanel(page).waitFor()
    await page.waitForTimeout(900)
    const panel = await page.evaluate(() => {
      const frames = (window as any).__frames as { t: number; transform: string; opacity: string }[]
      const moving = frames.filter(
        (f) => (f.transform !== 'none' && f.transform !== 'matrix(1, 0, 0, 1, 0, 0)') || Number(f.opacity) < 0.99,
      )
      return {
        framesSeen: frames.length,
        framesStillMoving: moving.length,
        movedForMs: moving.length ? Math.round(moving[moving.length - 1].t - moving[0].t) : 0,
      }
    })
    const css = await page.evaluate(() => {
      const endless = document
        .getAnimations()
        .filter(
          (a) => a.effect?.getComputedTiming().iterations === Number.POSITIVE_INFINITY && a.playState === 'running',
        ).length
      const card = document.querySelector('.card') as HTMLElement
      return { endlessAnimationsRunning: endless, cardTransitionDuration: getComputedStyle(card).transitionDuration }
    })
    record(info, 'reduced-motion', { settingsPanelSlide: panel, css })
  })
})
