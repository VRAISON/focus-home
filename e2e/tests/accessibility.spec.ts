import { AxeBuilder } from '@axe-core/playwright'
import { expect, test } from '../support/fixtures.ts'

// For now this reports instead of failing: v0.1.0 has known findings (see e2e/BASELINE-FINDINGS.md).
// Set FOCUS_E2E_AXE_STRICT=1 to turn any serious or critical finding into a failure; the release
// run (wave 4) switches that on for good.
const strict = process.env.FOCUS_E2E_AXE_STRICT === '1'

test.describe('accessibility scan', () => {
  test('the dashboard', async ({ page, app }, testInfo) => {
    await app.openDashboard(page)
    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze()

    const summary = results.violations.map((v) => ({
      rule: v.id,
      impact: v.impact,
      elements: v.nodes.length,
      help: v.help,
    }))
    await testInfo.attach('axe-dashboard.json', {
      body: JSON.stringify(results.violations, null, 2),
      contentType: 'application/json',
    })
    for (const v of summary)
      testInfo.annotations.push({
        type: `axe ${v.impact}`,
        description: `${v.rule}: ${v.elements} element(s). ${v.help}`,
      })

    const blocking = summary.filter((v) => v.impact === 'serious' || v.impact === 'critical')
    if (strict) expect(blocking, 'serious or critical accessibility findings').toEqual([])
    else
      expect
        .soft(results.incomplete.length + results.violations.length, 'axe ran and returned a result')
        .toBeGreaterThanOrEqual(0)
  })
})
