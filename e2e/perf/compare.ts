// Measures an older version and this checkout side by side, interleaved, on one machine.
//
//   npx tsx e2e/perf/compare.ts --old-root <built checkout of the old version> --old-harness <its e2e folder>
//   options: --old-label 0.1.0  --label 0.2.0-rc.1  --runs 11  --idle 60  --search-rounds 5
//            --port-first 18232 (uses two ports)  --out e2e/perf/results/compare.json
//
// For v0.1.0:
//   git archive v0.1.0 | tar -x -C <dir>;  (cd <dir> && npm ci --offline && npm run build)
//   git archive 344b49b e2e/support e2e/fixtures | tar -x -C <harness dir>   (the adapter of that time)
//   the harness folder needs a package.json with {"type":"module"} and this checkout's node_modules
//   linked beside it.
//
// The loading and idle measurements are those of measure.ts; the search measurement is that of
// tests/search-speed.spec.ts. Each version is driven through the adapter of its own time. Loads
// alternate between the versions, and which goes first alternates too, so a busy moment on the
// machine falls on both. One load and one search round of each are made first and not counted.
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { type Browser, chromium, request } from '@playwright/test'

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}
const here = path.dirname(fileURLToPath(import.meta.url))
const NEW_H = path.resolve(here, '..')
const NEW_ROOT = path.resolve(here, '../..')
const OLD_H = path.resolve(arg('old-harness', ''))
const OLD_ROOT = path.resolve(arg('old-root', ''))
const OLD_LABEL = arg('old-label', '0.1.0')
const NEW_LABEL = arg('label', '0.2.0-rc.1')
const OUT = path.resolve(arg('out', path.join(here, 'results/compare.json')))
const RUNS = Number(arg('runs', '11'))
const IDLE = Number(arg('idle', '60'))
const SEARCH_ROUNDS = Number(arg('search-rounds', '5'))
const PORT_FIRST = Number(arg('port-first', '18232'))
if (!process.argv.includes('--old-root') || !process.argv.includes('--old-harness'))
  throw new Error('Say where the old version is: --old-root <built checkout> --old-harness <its e2e folder>.')

async function harness(dir: string) {
  return {
    app: await import(`${dir}/support/app.ts`),
    server: await import(`${dir}/support/server.ts`),
    network: await import(`${dir}/support/network.ts`),
    layouts: (await import(`${dir}/fixtures/layouts.ts`)).layouts,
  }
}
type H = Awaited<ReturnType<typeof harness>>
interface Target {
  name: string
  h: H
  root: string
  baseURL: string
  owner: unknown
  api: Awaited<ReturnType<typeof request.newContext>>
  stop: () => Promise<void>
  egress: () => unknown[]
}

const median = (values: number[]) => {
  const s = [...values].sort((a, b) => a - b)
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2
}

async function newContext(browser: Browser, t: Target) {
  const context = await browser.newContext({
    baseURL: t.baseURL,
    viewport: { width: 1440, height: 900 },
    serviceWorkers: 'block',
    locale: 'en-US',
    timezoneId: 'UTC',
  })
  const guard = new t.h.network.NetworkGuard(t.baseURL)
  await guard.attach(context)
  await t.h.app.signIn(context, t.owner)
  return { context, guard }
}

async function measureLoad(browser: Browser, t: Target) {
  const { context, guard } = await newContext(browser, t)
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  await cdp.send('Network.enable')
  const kinds = new Map<string, string>()
  const byKind: Record<string, { requests: number; bytes: number }> = {}
  cdp.on('Network.responseReceived', (e) => kinds.set(e.requestId, e.type))
  cdp.on('Network.loadingFinished', (e) => {
    const kind = kinds.get(e.requestId) ?? 'Other'
    byKind[kind] ??= { requests: 0, bytes: 0 }
    byKind[kind].requests++
    byKind[kind].bytes += e.encodedDataLength
  })
  await page.addInitScript({
    content: `(() => {
      const selector = ${JSON.stringify(t.h.app.CSS.launcher)};
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) if (e.name === 'first-contentful-paint') window.__fcp = e.startTime;
      }).observe({ type: 'paint', buffered: true });
      function check() {
        const el = document.querySelector(selector);
        if (el) {
          const r = el.getBoundingClientRect();
          const hit = r.width > 0 && r.height > 0 ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
          if (hit && (hit === el || el.contains(hit) || hit.contains(el)) && getComputedStyle(el).pointerEvents !== 'none') {
            window.__firstLauncher = performance.now();
            return;
          }
        }
        requestAnimationFrame(check);
      }
      requestAnimationFrame(check);
    })()`,
  })
  await page.goto('/', { waitUntil: 'load' })
  await page.waitForFunction(() => (window as any).__firstLauncher !== undefined, undefined, { timeout: 30_000 })
  await page.waitForLoadState('networkidle')
  const timing = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming
    const w = window as any
    const scripts = (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
      .filter((r) => r.initiatorType === 'script' || /\.js(\?|$)/.test(r.name))
      .map((r) => r.responseEnd)
    return {
      launcher: w.__firstLauncher as number,
      fcp: (w.__fcp ?? null) as number | null,
      dcl: nav.domContentLoadedEventEnd,
      load: nav.loadEventEnd,
      responseEnd: nav.responseEnd,
      lastScriptFetched: scripts.length ? Math.max(...scripts) : null,
    }
  })
  if (guard.blocked.length) throw new Error(`Outside requests while loading: ${JSON.stringify(guard.blocked)}`)
  await context.close()
  const total = Object.values(byKind).reduce(
    (a, k) => ({ requests: a.requests + k.requests, bytes: a.bytes + k.bytes }),
    { requests: 0, bytes: 0 },
  )
  const bundle = ['Document', 'Script', 'Stylesheet'].reduce((n, k) => n + (byKind[k]?.bytes ?? 0), 0)
  return {
    launcherMs: timing.launcher,
    fcpMs: timing.fcp,
    dclMs: timing.dcl,
    loadMs: timing.load,
    lastScriptFetchedMs: timing.lastScriptFetched,
    requests: total.requests,
    transferredBytes: total.bytes,
    bundleBytes: bundle,
    byKind,
  }
}

async function measureIdle(browser: Browser, t: Target, seconds: number) {
  const { context, guard } = await newContext(browser, t)
  const page = await context.newPage()
  await t.h.app.openDashboard(page)
  await page.waitForLoadState('networkidle')
  const seen: Record<string, number> = {}
  page.on('requestfinished', (req) => {
    const key = `${req.method()} ${new URL(req.url()).pathname}`
    seen[key] = (seen[key] ?? 0) + 1
  })
  await page.waitForTimeout(seconds * 1000)
  const blocked = guard.blocked.length
  await context.close()
  const requests = Object.values(seen).reduce((a, b) => a + b, 0)
  return { seconds, requests, requestsPerMinute: Math.round((requests / seconds) * 600) / 10, byRequest: seen, blocked }
}

/** One round of the method in e2e/tests/search-speed.spec.ts: 19 letters typed, 8 deleted, key down to paint. */
async function searchRound(browser: Browser, t: Target) {
  const { context } = await newContext(browser, t)
  const page = await context.newPage()
  await t.h.app.openDashboard(page)
  await page.waitForLoadState('networkidle')
  await t.h.app.actions.openSearch(page)
  await t.h.app.ui.searchInput(page).evaluate((input: HTMLInputElement) => {
    const w = window as any
    w.__keys = []
    let t0 = 0
    input.addEventListener('keydown', () => (t0 = performance.now()), true)
    input.addEventListener('input', () => {
      const started = t0
      requestAnimationFrame(() => {
        const done = new MessageChannel()
        done.port1.onmessage = () => w.__keys.push(performance.now() - started)
        done.port2.postMessage(0)
      })
    })
  })
  const typed = 'film library garage'
  const keys = typed.length + 8
  await t.h.app.ui.searchInput(page).fill('')
  await page.waitForTimeout(150)
  await page.evaluate(() => {
    ;(window as any).__keys = []
  })
  for (const ch of typed) {
    await page.keyboard.type(ch)
    await page.waitForTimeout(60)
  }
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press('Backspace')
    await page.waitForTimeout(60)
  }
  await page.waitForFunction((n) => (window as any).__keys.length >= n, keys, { timeout: 10_000 })
  const times: number[] = await page.evaluate(() => (window as any).__keys)
  const options = await t.h.app.ui.searchOptions(page).count()
  await context.close()
  return { times, options }
}

async function served(baseURL: string, root: string) {
  const assets = path.join(root, 'dist/web/assets')
  const largest = (ext: string) =>
    fs
      .readdirSync(assets)
      .filter((f) => f.endsWith(ext))
      .map((f) => ({ f, size: fs.statSync(path.join(assets, f)).size }))
      .sort((a, b) => b.size - a.size)[0]
  const out: Record<string, unknown>[] = []
  for (const [label, p, raw] of [
    ['page', '/', fs.statSync(path.join(root, 'dist/web/index.html')).size],
    ['largest script', `/assets/${largest('.js').f}`, largest('.js').size],
    ['largest stylesheet', `/assets/${largest('.css').f}`, largest('.css').size],
  ] as const)
    for (const acceptEncoding of ['identity', 'gzip, deflate, br, zstd']) {
      const body: Buffer[] = []
      const res = await new Promise<http.IncomingMessage>((resolve, reject) =>
        http.get(baseURL + p, { headers: { 'accept-encoding': acceptEncoding } }, resolve).on('error', reject),
      )
      for await (const chunk of res) body.push(chunk as Buffer)
      out.push({
        what: label,
        rawBytesOnDisk: raw,
        acceptEncoding,
        status: res.statusCode,
        contentEncoding: String(res.headers['content-encoding'] ?? 'none'),
        bytesOnTheWire: Buffer.concat(body).length,
      })
    }
  return out
}

async function start(name: string, dir: string, root: string, port: number): Promise<Target> {
  const h = await harness(dir)
  const server = await h.server.startServer({ port, root })
  const api = await request.newContext({ baseURL: server.baseURL })
  const owner = await h.app.claimOwner(api, server)
  await h.app.signInApi(api, owner)
  return {
    name,
    h,
    root,
    baseURL: server.baseURL,
    owner,
    api,
    stop: () => server.stop(),
    egress: () => server.egress(),
  }
}

const targets = [
  await start(OLD_LABEL, OLD_H, OLD_ROOT, PORT_FIRST),
  await start(NEW_LABEL, NEW_H, NEW_ROOT, PORT_FIRST + 1),
]
const browser = await chromium.launch()
const result: any = {
  measuredAt: new Date().toISOString(),
  machine: {
    platform: `${os.platform()} ${os.arch()}`,
    cpus: os.cpus().length,
    cpu: os.cpus()[0].model,
    node: process.version,
    browser: `chromium ${browser.version()} (headless)`,
  },
  runs: RUNS,
  layouts: {},
  search: {},
  served: {},
}
try {
  for (const layout of ['built-in', 'large'] as const) {
    for (const t of targets) {
      if (layout === 'built-in') await t.h.app.showBuiltInExample(t.api)
      else await t.h.app.replaceLayouts(t.api, [t.h.layouts.large()])
    }
    // One load of each that does not count, so neither version pays for a cold server or browser.
    for (const t of targets) await measureLoad(browser, t)
    const loads: Record<string, Awaited<ReturnType<typeof measureLoad>>[]> = { [OLD_LABEL]: [], [NEW_LABEL]: [] }
    for (let i = 0; i < RUNS; i++) {
      // Alternate which version goes first.
      const order = i % 2 ? [targets[1], targets[0]] : targets
      for (const t of order) loads[t.name].push(await measureLoad(browser, t))
      process.stderr.write(`${layout} load ${i + 1}/${RUNS}\n`)
    }
    result.layouts[layout] = {}
    for (const t of targets) {
      const l = loads[t.name]
      const col = (k: keyof (typeof l)[number]) => l.map((x) => x[k] as number)
      result.layouts[layout][t.name] = {
        launcherMs: {
          median: median(col('launcherMs')),
          min: Math.min(...col('launcherMs')),
          max: Math.max(...col('launcherMs')),
          all: col('launcherMs').map((n) => Math.round(n)),
        },
        fcpMs: median(l.map((x) => x.fcpMs ?? 0)),
        dclMs: median(col('dclMs')),
        loadMs: median(col('loadMs')),
        lastScriptFetchedMs: median(l.map((x) => x.lastScriptFetchedMs ?? 0)),
        requests: median(col('requests')),
        transferredBytes: median(col('transferredBytes')),
        bundleBytes: median(col('bundleBytes')),
        byKind: l[0].byKind,
      }
    }
    if (IDLE > 0) {
      // Counting requests is not a timing: both versions sit idle at the same time.
      const idle = await Promise.all(targets.map((t) => measureIdle(browser, t, IDLE)))
      for (const [i, t] of targets.entries()) result.layouts[layout][t.name].idle = idle[i]
      process.stderr.write(`${layout} idle done\n`)
    }
    if (layout === 'large') {
      const rounds: Record<string, { times: number[]; options: number }[]> = { [OLD_LABEL]: [], [NEW_LABEL]: [] }
      for (const t of targets) await searchRound(browser, t) // does not count
      for (let i = 0; i < SEARCH_ROUNDS; i++) {
        const order = i % 2 ? [targets[1], targets[0]] : targets
        for (const t of order) rounds[t.name].push(await searchRound(browser, t))
      }
      for (const t of targets) {
        const r = rounds[t.name]
        const all = r.flatMap((x) => x.times)
        result.search[t.name] = {
          rounds: r.length,
          keysPerRound: r[0].times.length,
          medianMs: median(all),
          worstMs: Math.max(...all),
          perRound: r.map((x) => ({
            medianMs: median(x.times),
            worstMs: Math.max(...x.times),
            optionsShownAtEnd: x.options,
          })),
        }
      }
    }
  }
  for (const t of targets) {
    result.served[t.name] = await served(t.baseURL, t.root)
    result.served[`${t.name} server egress attempts`] = t.egress().length
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true })
  fs.writeFileSync(OUT, `${JSON.stringify(result, null, 2)}\n`)
  console.log(JSON.stringify(result, (k, v) => (k === 'byKind' ? undefined : v), 1))
} finally {
  await browser.close()
  for (const t of targets) {
    await t.api.dispose()
    await t.stop()
  }
}
