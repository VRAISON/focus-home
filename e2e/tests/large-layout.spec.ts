import { LARGE_APP_COUNT, LARGE_GROUP_COUNT } from '../fixtures/layouts.ts'
import { expect, test } from '../support/fixtures.ts'

test.use({ layout: 'large' })

test.describe('a large layout (250 applications)', () => {
  test('every application is shown and the page never scrolls sideways', async ({ page, app }) => {
    await app.openDashboard(page)
    await expect(app.ui.launchers(page)).toHaveCount(LARGE_APP_COUNT)
    await expect(app.ui.groups(page)).toHaveCount(LARGE_GROUP_COUNT)

    const overflow = await page.evaluate(() => {
      const doc = document.documentElement
      const width = doc.clientWidth
      // Anything a person could scroll sideways to reach, ignoring strips that scroll on purpose.
      const offenders: string[] = []
      for (const el of document.querySelectorAll<HTMLElement>('main *')) {
        const r = el.getBoundingClientRect()
        if (r.width === 0 || r.right <= width + 1) continue
        let scroller: HTMLElement | null = el.parentElement
        while (scroller && !/(auto|scroll|hidden|clip)/.test(getComputedStyle(scroller).overflowX))
          scroller = scroller.parentElement
        if (!scroller)
          offenders.push(
            `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 60)} right=${Math.round(r.right)}`,
          )
      }
      return {
        scrollWidth: doc.scrollWidth,
        clientWidth: width,
        bodyScrollWidth: document.body.scrollWidth,
        offenders: offenders.slice(0, 10),
      }
    })
    expect(overflow.scrollWidth, 'the page is wider than the window').toBeLessThanOrEqual(overflow.clientWidth)
    expect(overflow.bodyScrollWidth).toBeLessThanOrEqual(overflow.clientWidth)
    expect(overflow.offenders, 'elements stick out past the right edge').toEqual([])
  })

  test('every launcher stays inside the window and keeps its link', async ({ page, app }) => {
    await app.openDashboard(page)
    const report = await app.ui.launchers(page).evaluateAll((links) => {
      const width = document.documentElement.clientWidth
      return {
        outside: links.filter((a) => { const r = a.getBoundingClientRect(); return r.left < -1 || r.right > width + 1 }).length, // biome-ignore format: compact
        withoutLink: links.filter((a) => !/^https:\/\/[a-z0-9.-]+\.home\.example/.test(a.getAttribute('href') ?? ''))
          .length,
      }
    })
    expect(report).toEqual({ outside: 0, withoutLink: 0 })
  })
})
