// Shared by the access tests (setup, sign-in, household access, offline shell). Not a test file.
//
// Most access tests use the worker's shared, already claimed server like every other test. The ones
// that need an installation nobody owns yet, a locked one, or one that insists on https start a server
// of their own here, on the ports set aside for it
// (`RANGES.accessFresh`: 18400 to 18419 unless FOCUS_E2E_PORT_FIRST moves them), and stop it when the test ends.
import fs from 'node:fs'
import path from 'node:path'
import { AxeBuilder } from '@axe-core/playwright'
import type { Locator, Page } from '@playwright/test'
import * as app from '../support/app.ts'
import { test as base, expect } from '../support/fixtures.ts'
import { isFree, RANGES } from '../support/ports.ts'
import { type RunningServer, type StartOptions, startServer } from '../support/server.ts'

const FIRST_PORT = RANGES.accessFresh.first
const PORTS_PER_WORKER = 2

interface AccessFixtures {
  /** Starts a server with an empty data directory for this test only. It is stopped when the test ends. */
  startFreshServer: (opts?: Omit<StartOptions, 'port'>) => Promise<RunningServer>
}

export const test = base.extend<AccessFixtures>({
  startFreshServer: async ({ network }, use, testInfo) => {
    const started: RunningServer[] = []
    await use(async (opts = {}) => {
      const from = FIRST_PORT + (testInfo.parallelIndex % 8) * PORTS_PER_WORKER
      let port = 0
      for (let p = from; p < from + PORTS_PER_WORKER; p++)
        if (!started.some((s) => s.port === p) && (await isFree(p))) {
          port = p
          break
        }
      if (!port) throw new Error(`No free port for a fresh server (${from} to ${from + PORTS_PER_WORKER - 1}).`)
      const server = await startServer({ ...opts, port })
      started.push(server)
      network.allowOrigin(server.baseURL)
      return server
    })
    for (const s of started) await s.stop()
  },
})

export { app, expect }

/** Marks a data directory as claimed before, without a database: the server then locks itself and asks for repair. */
export function seedClaimedWithoutDatabase(dataDir: string): void {
  fs.writeFileSync(
    path.join(dataDir, app.CLAIMED_FILE),
    `${JSON.stringify({ claimedAt: '2027-01-01T00:00:00.000Z' })}\n`,
    {
      mode: 0o600,
    },
  )
}

/** Runs axe on the page and returns the findings that count: serious and critical ones. */
export async function seriousFindings(
  page: Page,
  scope?: string,
): Promise<{ rule: string; impact: string; nodes: string[] }[]> {
  let builder = new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
  if (scope) builder = builder.include(scope)
  const results = await builder.analyze()
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => ({ rule: v.id, impact: String(v.impact), nodes: v.nodes.map((n) => n.target.join(' ')) }))
}

/** True when nothing on the page is wider than the window (no sideways scrolling). */
export async function fitsWidth(page: Page): Promise<boolean> {
  return page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
}

/** Buttons, links and fields inside `scope` that are smaller than `min` pixels in either direction. */
export async function smallTargets(scope: Locator, min: number): Promise<string[]> {
  return scope.evaluate((root, least) => {
    const out: string[] = []
    const all = root.querySelectorAll<HTMLElement>('button, a[href], input:not(.sr-only), select, textarea, summary')
    for (const el of all) {
      const r = el.getBoundingClientRect()
      if (r.width === 0 && r.height === 0) continue
      // A tick box counts with the whole row it sits in: the row is the target.
      const box = el instanceof HTMLInputElement && el.type === 'checkbox' ? (el.closest('label') ?? el) : el
      const b = box.getBoundingClientRect()
      if (b.width < least - 0.5 || b.height < least - 0.5)
        out.push(
          `${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 40)}" ${Math.round(b.width)}x${Math.round(b.height)}`,
        )
    }
    return out
  }, min)
}

/**
 * Contrast of every piece of text inside `scope` against what is painted behind it, measured from the
 * rendered page: the text colour the browser computed, and the background found by walking up to the
 * first opaque ancestor and blending the see-through ones over it. Returns the pieces under `needs`.
 */
export async function lowContrast(scope: Locator, needs = 4.5): Promise<string[]> {
  return scope.evaluate((root, least) => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!
    // Any CSS colour (oklch, color-mix, ...) becomes four numbers by painting one pixel with it.
    const rgba = (colour: string): [number, number, number, number] => {
      ctx.clearRect(0, 0, 1, 1)
      ctx.fillStyle = '#000'
      ctx.fillStyle = colour
      ctx.fillRect(0, 0, 1, 1)
      const d = ctx.getImageData(0, 0, 1, 1).data
      return [d[0], d[1], d[2], d[3] / 255]
    }
    const over = (top: [number, number, number, number], under: [number, number, number]): [number, number, number] => [
      top[0] * top[3] + under[0] * (1 - top[3]),
      top[1] * top[3] + under[1] * (1 - top[3]),
      top[2] * top[3] + under[2] * (1 - top[3]),
    ]
    const lum = (c: [number, number, number]) => {
      const [r, g, b] = c.map((v) => {
        const s = v / 255
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
      })
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const backgroundOf = (el: Element): [number, number, number] => {
      const layers: [number, number, number, number][] = []
      for (let at: Element | null = el; at; at = at.parentElement) {
        const c = rgba(getComputedStyle(at).backgroundColor)
        if (c[3] > 0) layers.push(c)
        if (c[3] >= 0.999) break
      }
      let base = rgba(getComputedStyle(document.body).backgroundColor).slice(0, 3) as [number, number, number]
      for (const layer of layers.reverse()) base = over(layer, base)
      return base
    }
    const out: string[] = []
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    const seen = new Set<Element>()
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement
      if (!el || seen.has(el) || !n.textContent?.trim()) continue
      seen.add(el)
      const style = getComputedStyle(el)
      const r = el.getBoundingClientRect()
      if (r.width < 2 || r.height < 2 || style.visibility === 'hidden' || el.closest('.sr-only, [aria-hidden="true"]'))
        continue
      if ((el.closest('button, input, select, textarea') as HTMLButtonElement | null)?.disabled) continue
      const bg = backgroundOf(el)
      const ink = rgba(style.color)
      const fg = over([ink[0], ink[1], ink[2], ink[3] * Number(style.opacity || 1)], bg)
      const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x)
      const ratio = (a + 0.05) / (b + 0.05)
      const size = Number.parseFloat(style.fontSize)
      const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700)
      if (ratio < (large ? 3 : least))
        out.push(`${ratio.toFixed(2)}:1 "${n.textContent.trim().slice(0, 40)}" (${size}px)`)
    }
    return out
  }, needs)
}
