// Search over 250 applications: how long one key takes to show on screen.
import { expect, test } from '../support/fixtures.ts'

test.use({ layout: 'large' })

test('with 250 applications each key is on screen within a frame or two', async ({ page, app }, testInfo) => {
  await app.openDashboard(page)
  await app.actions.openSearch(page)

  // From the key going down to the first frame drawn after the results changed.
  await page.evaluate(() => {
    const w = window as unknown as { __keys: number[] }
    w.__keys = []
    const input = document.querySelector<HTMLInputElement>('[role="combobox"][aria-label="Search"]')!
    let t0 = 0
    input.addEventListener('keydown', () => (t0 = performance.now()), true)
    input.addEventListener('input', () => {
      const started = t0
      // The frame after this one has the new results in it; the message after it runs once it is painted.
      requestAnimationFrame(() => {
        const done = new MessageChannel()
        done.port1.onmessage = () => w.__keys.push(performance.now() - started)
        done.port2.postMessage(0)
      })
    })
  })

  const typed = 'film library garage'
  const keys = typed.length + 8
  /** Types the words, deletes eight letters, and returns how long each key took to reach the screen. */
  const round = async (): Promise<number[]> => {
    await app.ui.searchInput(page).fill('')
    // Emptying the box is a change too; let its measurement land before the list is cleared.
    await page.waitForTimeout(150)
    await page.evaluate(() => {
      ;(window as unknown as { __keys: number[] }).__keys = []
    })
    for (const ch of typed) {
      await page.keyboard.type(ch)
      await page.waitForTimeout(60)
    }
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press('Backspace')
      await page.waitForTimeout(60)
    }
    await expect(app.ui.searchOptions(page).first()).toBeVisible()
    await expect.poll(() => page.evaluate(() => (window as unknown as { __keys: number[] }).__keys.length)).toBe(keys)
    return (await page.evaluate(() => (window as unknown as { __keys: number[] }).__keys)).sort((a, b) => a - b)
  }

  // Up to three rounds, and the quietest one counts. The suite runs several browsers at once, so one
  // key now and then waits for a turn on the processor; that says nothing about search. A search that
  // is really slow is slow in every round.
  const rounds: { median: number; worst: number }[] = []
  for (let i = 0; i < 3; i++) {
    const times = await round()
    expect(times.length).toBe(keys)
    rounds.push({ median: times[Math.floor(times.length / 2)], worst: times[times.length - 1] })
    if (rounds[i].median < 50 && rounds[i].worst < 100) break
  }
  const best = rounds.reduce((a, b) => (b.worst < a.worst ? b : a))
  const line = `${testInfo.project.name}: ${keys} keys over 250 applications, key to paint median ${best.median.toFixed(1)} ms, worst ${best.worst.toFixed(1)} ms (quietest of ${rounds.length} round${rounds.length > 1 ? 's' : ''}; all rounds, median/worst: ${rounds.map((r) => `${r.median.toFixed(0)}/${r.worst.toFixed(0)}`).join(', ')})`
  testInfo.annotations.push({ type: 'keystroke-to-paint', description: line })
  console.log(line)

  // "Instant" is under a tenth of a second; the median should be a frame or two.
  expect(best.median).toBeLessThan(50)
  expect(best.worst).toBeLessThan(100)
})

test('the best matches of 250 are the right ones', async ({ page, app }) => {
  await app.openDashboard(page)
  await app.actions.search(page, 'replication')
  await expect(app.ui.searchOptions(page)).toHaveCount(1)
  await expect(app.ui.searchOptions(page).first()).toContainText('ReplicationCoordinator')
  // Never more than ten for words: the list stays short enough to read.
  await app.ui.searchInput(page).fill('film')
  await expect(app.ui.searchOptions(page)).toHaveCount(10)
  await expect(app.ui.searchOptions(page).first()).toContainText('Film Library')
  // A filter alone lists a whole group.
  await app.ui.searchInput(page).fill('group:guests')
  await expect(app.ui.searchOptions(page)).toHaveCount(3)
})
