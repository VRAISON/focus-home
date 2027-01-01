// Saving screenshots for the before/after comparison. Generic: no product knowledge here.
import fs from 'node:fs'
import path from 'node:path'
import type { Locator, Page, TestInfo } from '@playwright/test'
import { REPO_ROOT } from './server.ts'

/** "before" (the previous release) or "after" (the release candidate). */
export const CAPTURE_SET = process.env.FOCUS_E2E_CAPTURE || 'after'
export const SHOTS_ROOT = path.join(REPO_ROOT, 'e2e/screenshots', CAPTURE_SET)

/** Waits until fonts are in and nothing is moving, so two runs produce the same picture. */
export async function settle(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready
    const deadline = performance.now() + 3000
    for (;;) {
      const running = document.getAnimations().filter((a) => {
        const t = a.effect?.getComputedTiming()
        return a.playState === 'running' && t && t.iterations !== Number.POSITIVE_INFINITY
      })
      if (!running.length || performance.now() > deadline) break
      await new Promise((r) => setTimeout(r, 50))
    }
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
  })
  await page.waitForTimeout(250)
}

export interface ShotOptions {
  /** Capture the whole scrollable page instead of the window. */
  fullPage?: boolean
  /** Capture just this element. */
  of?: Locator
}

/** Saves e2e/screenshots/<set>/<engine>/<viewport>/<name>.png */
export async function shot(page: Page, testInfo: TestInfo, name: string, opts: ShotOptions = {}): Promise<string> {
  const { engine, viewport } = testInfo.project.metadata as { engine: string; viewport: string }
  const file = path.join(SHOTS_ROOT, engine, viewport, `${name}.png`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  await settle(page)
  // Endless decorative animations (a pulsing dot) are frozen at their first frame; the caret is hidden.
  const common = { path: file, animations: 'disabled', caret: 'hide', scale: 'css' } as const
  if (opts.of) await opts.of.screenshot(common)
  else await page.screenshot({ ...common, fullPage: opts.fullPage })
  await shrink(file)
  return file
}

/**
 * Re-encodes a screenshot with a 256-colour palette, which makes the set about a third of the size.
 * These pictures are for people to compare by eye, not pixel baselines, so the small colour loss is fine.
 * Set FOCUS_E2E_SHOTS_LOSSLESS=1 to keep the original bytes.
 */
async function shrink(file: string): Promise<void> {
  if (process.env.FOCUS_E2E_SHOTS_LOSSLESS === '1') return
  try {
    const { default: sharp } = await import('sharp')
    const small = await sharp(file).png({ palette: true, effort: 9 }).toBuffer()
    if (small.length < fs.statSync(file).size) fs.writeFileSync(file, small)
  } catch {
    // Without the image library the original file simply stays as it is.
  }
}
