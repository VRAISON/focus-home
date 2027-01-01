// Browser tests for FOCUS Home. See e2e/README.md.
//
//   npx playwright test                                   every engine and viewport
//   npx playwright test --project=chromium-desktop        one engine and viewport
//   FOCUS_E2E_ROOT=/path/to/built/checkout npx playwright test     test another build (a tag, say)
//   FOCUS_E2E_CAPTURE=before npx playwright test          capture the screenshot set instead of testing
//   FOCUS_E2E_CAPTURE=docs npx playwright test            take the pictures the documentation shows (docs/images)
//
// Every worker starts its own server on 127.0.0.1 with a throwaway data directory; nothing here
// reads or writes the repository's data folder, and browsers cannot reach anything but that server.
import os from 'node:os'
import { defineConfig, type Project } from '@playwright/test'
import { MAX_WORKERS } from './e2e/support/ports.ts'

export const VIEWPORTS = {
  mobile: { width: 390, height: 844 },
  tablet: { width: 820, height: 1180 },
  desktop: { width: 1440, height: 900 },
  ultrawide: { width: 2560, height: 1080 },
} as const
export type ViewportName = keyof typeof VIEWPORTS
export const ENGINES = ['chromium', 'firefox', 'webkit'] as const
export type EngineName = (typeof ENGINES)[number]

/**
 * Set to "before" or "after" to run the capture files (screens and measurements) instead of the tests,
 * or to "docs" to take only the pictures the documentation shows.
 */
const capture = process.env.FOCUS_E2E_CAPTURE
const docs = capture === 'docs'
/**
 * The full engine and viewport grid for tests; for captures, every viewport in Chromium plus one
 * desktop pass in the others; for the documentation pictures, Chromium at desktop size only.
 */
const grid: [EngineName, ViewportName][] = ENGINES.flatMap((engine) =>
  (Object.keys(VIEWPORTS) as ViewportName[])
    .filter((viewport) => !capture || (engine === 'chromium' && !docs) || viewport === 'desktop')
    .filter(() => !docs || engine === 'chromium')
    .map((viewport) => [engine, viewport] as [EngineName, ViewportName]),
)
/** Which files run: the tests, the before/after capture set, or the documentation pictures. */
const testMatch = docs
  ? /capture\/docs\.capture\.ts$/
  : capture
    ? /capture\/(?!docs\.)[^/]*\.capture\.ts$/
    : /tests\/.*\.spec\.ts$/

const projects: Project[] = grid.map(([engine, viewport]) => ({
  name: `${engine}-${viewport}`,
  metadata: { engine, viewport },
  use: {
    browserName: engine,
    viewport: VIEWPORTS[viewport],
    // Phones and tablets are touch screens. (Engine emulation only: this is not a real iPhone or iPad.)
    hasTouch: viewport === 'mobile' || viewport === 'tablet',
  },
}))

export default defineConfig({
  testDir: 'e2e',
  testMatch,
  outputDir: 'e2e/.results',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: Math.max(1, Math.min(MAX_WORKERS, Math.floor(os.cpus().length / 2))),
  timeout: capture ? 120_000 : 30_000,
  // Ten seconds, not Playwright's five: a sign-in costs the server a deliberately expensive password
  // hash, and with several browsers at work on a busy machine five seconds was not always enough.
  expect: { timeout: 10_000 },
  reporter: [
    ['list'],
    ['html', { outputFolder: 'e2e/.report', open: 'never' }],
    ['json', { outputFile: 'e2e/.results/report.json' }],
  ],
  use: {
    // The address comes from each worker's own server (see e2e/support/fixtures.ts).
    locale: 'en-US',
    timezoneId: 'UTC',
    colorScheme: 'dark',
    // The product's service worker would answer requests out of reach of the request blocker, and
    // would carry cached pages from one test to the next. Offline behaviour gets its own tests.
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
    actionTimeout: 10_000,
    navigationTimeout: 15_000,
  },
  projects,
})
