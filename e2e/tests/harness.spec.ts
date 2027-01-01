// Checks of the test harness itself: the promises every other test relies on.
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { LARGE_APP_COUNT, LARGE_GROUP_COUNT, layouts } from '../fixtures/layouts.ts'
import { expect, test } from '../support/fixtures.ts'
import { RANGES } from '../support/ports.ts'
import { REPO_ROOT } from '../support/server.ts'

const here = path.dirname(fileURLToPath(import.meta.url))

test.describe('harness: isolation', () => {
  test('the server under test lives in a throwaway directory outside the repository', async ({ server }) => {
    const tmp = fs.realpathSync(os.tmpdir())
    expect(server.dataDir.startsWith(tmp + path.sep)).toBe(true)
    expect(server.dataDir.startsWith(REPO_ROOT + path.sep)).toBe(false)
    // Inside the ports reserved for the servers under test, wherever FOCUS_E2E_PORT_FIRST has put them.
    const port = Number(new URL(server.baseURL).port)
    expect(new URL(server.baseURL).hostname).toBe('127.0.0.1')
    expect(port).toBeGreaterThanOrEqual(RANGES.app.first)
    expect(port).toBeLessThanOrEqual(RANGES.app.last)
  })

  test('a page request to an outside address is stopped and written down', async ({ page, network }) => {
    // From a blank page, so that it is the harness that stops the request and not the product's own content rules.
    await page.goto('about:blank')
    network.expectAttempt(/^https:\/\/outside\.home\.example\//)
    const outcome = await page.evaluate(() =>
      fetch('https://outside.home.example/ping').then(
        () => 'reached',
        () => 'blocked',
      ),
    )
    expect(outcome).toBe('blocked')
    expect(network.blocked.map((b) => b.url)).toEqual(['https://outside.home.example/ping'])
    expect(network.unexpected()).toEqual([])
  })

  test('the date and time the page sees are pinned, and animations still finish', async ({ page, app }) => {
    await app.openDashboard(page)
    expect(await page.evaluate(() => new Date().toISOString())).toBe('2027-01-15T09:41:00.000Z')
    // Two page loads, then a dialog must still close all the way (a fake animation clock breaks this).
    await app.openDashboard(page)
    const panel = await app.actions.openSettings(page)
    await app.actions.closeSettings(page)
    await expect(panel).toHaveCount(0)
  })
})

test.describe('harness: pieces that need no browser', () => {
  // biome-ignore lint/correctness/noEmptyPattern: Playwright requires an object pattern here, even an empty one
  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== 'chromium-desktop', 'Runs once; it does not depend on the browser or window size.')
  })

  test('the fictional layouts are what they say they are', () => {
    const large = layouts.large()
    expect(large.apps).toHaveLength(LARGE_APP_COUNT)
    expect(large.groups).toHaveLength(LARGE_GROUP_COUNT)
    expect(new Set(large.apps.map((a) => a.id)).size).toBe(LARGE_APP_COUNT)
    expect(new Set(large.apps.map((a) => a.name)).size).toBe(LARGE_APP_COUNT)
    expect(Math.max(...large.apps.map((a) => a.name.length))).toBeGreaterThan(60)
    expect(Math.max(...large.apps.map((a) => new URL(a.url).hostname.length))).toBeGreaterThan(70)
    expect(layouts.small().apps).toHaveLength(12)
    expect(JSON.stringify(layouts.large())).toBe(JSON.stringify(layouts.large()))
    for (const make of Object.values(layouts)) {
      for (const a of make().apps) expect(new URL(a.url).hostname.endsWith('.home.example'), a.url).toBe(true)
    }
  })

  test('the pretend services can be up, slow, failing, locked, down, and change on command', async ({ services }) => {
    services.reset()
    const get = (name: string, timeoutMs = 2000) =>
      fetch(services.url(name), { signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' })

    expect((await get('films')).status).toBe(200)

    services.set('films', 'failing')
    expect((await get('films')).status).toBe(500)

    services.set('films', 'unauthorized')
    const locked = await get('films')
    expect(locked.status).toBe(401)
    expect(locked.headers.get('www-authenticate')).toContain('Basic')

    services.set('films', 'redirect')
    expect((await get('films')).status).toBe(302)

    services.set('films', 'down')
    await expect(get('films')).rejects.toThrow()

    services.set('films', { mode: 'slow', delayMs: 300 })
    const started = Date.now()
    expect((await get('films')).status).toBe(200)
    expect(Date.now() - started).toBeGreaterThanOrEqual(280)

    services.set('films', 'hang')
    await expect(get('films', 300)).rejects.toThrow()

    // Flipping from another process works through the control address.
    const flip = await fetch(`${services.origin}/__control/films`, {
      method: 'POST',
      body: JSON.stringify({ mode: 'up' }),
    })
    expect(flip.status).toBe(200)
    expect((await get('films')).status).toBe(200)
    const bad = await fetch(`${services.origin}/__control/films`, {
      method: 'POST',
      body: JSON.stringify({ mode: 'sideways' }),
    })
    expect(bad.status).toBe(400)

    // Every request was remembered; a service nobody asked for saw nothing.
    expect(services.seen('films')).toHaveLength(8)
    expect(services.seen('music')).toHaveLength(0)
    const control = (await (await fetch(`${services.origin}/__control`)).json()) as {
      services: Record<string, { mode: string; requests: number }>
    }
    expect(control.services.films).toMatchObject({ mode: 'up', requests: 8 })
  })

  test('a server started by the harness cannot connect to another machine', async () => {
    const log = path.join(fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'focus-e2e-guard-')), 'egress.log')
    const guard = path.join(here, '../support/no-egress.mjs')
    // 192.0.2.1 is reserved for documentation and is never routed; the guard refuses before anything is sent.
    const script = `
      import dns from 'node:dns'
      const out = {}
      const attempt = async (name, url) => { try { await fetch(url, { signal: AbortSignal.timeout(3000) }); out[name] = 'reached' } catch (e) { out[name] = String(e.cause?.message ?? e.message) } }
      await attempt('address', 'http://192.0.2.1:8080/')
      await attempt('name', 'https://films.home.example/')
      out.lookup = await new Promise((r) => dns.lookup('films.home.example', (e) => r(e ? e.code : 'resolved')))
      console.log(JSON.stringify(out))`
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ['--import', `file://${guard}`, '--input-type=module', '-e', script],
      {
        env: { PATH: process.env.PATH ?? '', FOCUS_E2E_EGRESS_LOG: log },
        timeout: 15_000,
      },
    )
    const out = JSON.parse(stdout) as Record<string, string>
    expect(out.address).toContain('Blocked by the test harness')
    expect(out.name).toContain('Blocked by the test harness')
    expect(out.lookup).toBe('ENOTFOUND')
    const lines = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { kind: string; host: string }) // biome-ignore format: compact
    expect(lines.map((l) => l.host)).toEqual(expect.arrayContaining(['192.0.2.1', 'films.home.example']))
    fs.rmSync(path.dirname(log), { recursive: true, force: true })
  })
})
