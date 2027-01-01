// A repeatable load and idle measurement for FOCUS Home.
//
//   npx tsx e2e/perf/measure.ts                         this checkout (build it first)
//   npx tsx e2e/perf/measure.ts --root <built checkout> --label v0.1.0
//   options: --runs 5  --idle 60 (0 skips it)  --cpu 1 (4 = a processor four times slower)
//            --layouts built-in,large  --out e2e/perf/results/<label>.json
//
// What it reports, per layout (median of the runs, cold cache each time, signed in as the owner):
//   - time to first interactive launcher: from the start of navigation until the first application
//     link is on screen and is the thing a click at its centre would hit
//   - bytes transferred while loading, in total and for the interface bundle (page, scripts, styles),
//     and what the server sends for the page, the largest script and the largest stylesheet when asked
//     with and without compression
//   - how many requests the page makes on its own while it sits idle and visible
//
// It starts its own server on 127.0.0.1 with a throwaway data directory and blocks every request
// that is not for that server. Numbers depend on the machine: compare runs from the same machine only.
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { type Browser, chromium, request } from '@playwright/test'
import { type LayoutName, layouts } from '../fixtures/layouts.ts'
import * as app from '../support/app.ts'
import { NetworkGuard } from '../support/network.ts'
import { claimAny, RANGES } from '../support/ports.ts'
import { REPO_ROOT, startServer, targetRoot } from '../support/server.ts'

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}
const root = path.resolve(arg('root', targetRoot()))
const label = arg('label', 'current')
const runs = Number(arg('runs', '5'))
const idleSeconds = Number(arg('idle', '60'))
const cpuSlowdown = Number(arg('cpu', '1'))
const wanted = arg('layouts', 'built-in,large').split(',') as (LayoutName | 'built-in')[]
const outFile = path.resolve(arg('out', path.join(REPO_ROOT, 'e2e/perf/results', `${label}.json`)))

const median = (values: number[]) => {
  const s = [...values].sort((a, b) => a - b)
  return s.length % 2 ? s[(s.length - 1) / 2] : Math.round((s[s.length / 2 - 1] + s[s.length / 2]) / 2)
}

interface LoadRun {
  firstInteractiveLauncherMs: number
  firstContentfulPaintMs: number | null
  domContentLoadedMs: number
  loadEventMs: number
  requests: number
  transferredBytes: number
  bundleBytes: number
  byKind: Record<string, { requests: number; bytes: number }>
}

async function measureLoad(browser: Browser, baseURL: string, owner: app.OwnerCredentials): Promise<LoadRun> {
  // A new context every time: empty cache, no service worker, nothing remembered.
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 1440, height: 900 },
    serviceWorkers: 'block',
    locale: 'en-US',
    timezoneId: 'UTC',
  })
  const guard = new NetworkGuard(baseURL)
  await guard.attach(context)
  await app.signIn(context, owner)
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  await cdp.send('Network.enable')
  if (cpuSlowdown > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuSlowdown })
  const kinds = new Map<string, string>()
  const byKind: LoadRun['byKind'] = {}
  cdp.on('Network.responseReceived', (e) => kinds.set(e.requestId, e.type))
  cdp.on('Network.loadingFinished', (e) => {
    const kind = kinds.get(e.requestId) ?? 'Other'
    byKind[kind] ??= { requests: 0, bytes: 0 }
    byKind[kind].requests++
    byKind[kind].bytes += e.encodedDataLength
  })

  // Passed as text on purpose: this file runs under tsx, whose function wrappers do not exist inside the page.
  await page.addInitScript({
    content: `(() => {
      const selector = ${JSON.stringify(app.CSS.launcher)};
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
  await page.waitForFunction(
    () => (window as unknown as { __firstLauncher?: number }).__firstLauncher !== undefined,
    undefined,
    { timeout: 30_000 },
  )
  await page.waitForLoadState('networkidle')
  const timing = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming
    const w = window as unknown as { __firstLauncher: number; __fcp?: number }
    return {
      launcher: w.__firstLauncher,
      fcp: w.__fcp ?? null,
      dcl: nav.domContentLoadedEventEnd,
      load: nav.loadEventEnd,
    }
  })
  if (guard.blocked.length)
    throw new Error(
      `The page tried to reach outside addresses while loading: ${guard.blocked.map((b) => b.url).join(', ')}`,
    )
  await context.close()

  const total = Object.values(byKind).reduce(
    (a, k) => ({ requests: a.requests + k.requests, bytes: a.bytes + k.bytes }),
    { requests: 0, bytes: 0 },
  )
  const bundle = ['Document', 'Script', 'Stylesheet'].reduce((n, k) => n + (byKind[k]?.bytes ?? 0), 0)
  return {
    firstInteractiveLauncherMs: Math.round(timing.launcher),
    firstContentfulPaintMs: timing.fcp === null ? null : Math.round(timing.fcp),
    domContentLoadedMs: Math.round(timing.dcl),
    loadEventMs: Math.round(timing.load),
    requests: total.requests,
    transferredBytes: total.bytes,
    bundleBytes: bundle,
    byKind,
  }
}

async function measureIdle(browser: Browser, baseURL: string, owner: app.OwnerCredentials, seconds: number) {
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 1440, height: 900 },
    serviceWorkers: 'block',
    locale: 'en-US',
    timezoneId: 'UTC',
  })
  const guard = new NetworkGuard(baseURL)
  await guard.attach(context)
  await app.signIn(context, owner)
  const page = await context.newPage()
  await app.openDashboard(page)
  await page.waitForLoadState('networkidle')
  // Start counting only once loading has gone quiet.
  const seen: Record<string, number> = {}
  let bytes = 0
  page.on('requestfinished', async (req) => {
    const key = `${req.method()} ${new URL(req.url()).pathname}`
    seen[key] = (seen[key] ?? 0) + 1
    bytes += (await req.sizes().catch(() => null))?.responseBodySize ?? 0
  })
  await page.waitForTimeout(seconds * 1000)
  const blocked = guard.blocked.length
  await context.close()
  const requests = Object.values(seen).reduce((a, b) => a + b, 0)
  return {
    seconds,
    requests,
    requestsPerMinute: Math.round((requests / seconds) * 600) / 10,
    responseBodyBytes: bytes,
    byRequest: seen,
    blockedOutsideRequests: blocked,
  }
}

/**
 * Size of the built interface on disk: what would be sent uncompressed, what gzip would make of it,
 * and, where the build wrote compressed copies beside the files (`.br`, `.gz`), the size of those.
 * The compressed copies are not counted as files of their own.
 */
function bundleOnDisk(dir: string) {
  const out = {
    files: 0,
    bytes: 0,
    gzipBytes: 0,
    scriptsAndStyles: { files: 0, bytes: 0, gzipBytes: 0, brotliCopyBytes: 0, gzipCopyBytes: 0 },
    precompressedCopies: 0,
    largest: [] as { file: string; bytes: number; gzipBytes: number; brotliCopyBytes: number | null }[],
  }
  const sizeOf = (file: string) => (fs.existsSync(file) ? fs.statSync(file).size : null)
  const walk = (d: string) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const file = path.join(d, entry.name)
      if (entry.isDirectory()) walk(file)
      else if (/\.(br|gz)$/.test(entry.name) && fs.existsSync(file.replace(/\.(br|gz)$/, ''))) out.precompressedCopies++
      else {
        const buf = fs.readFileSync(file)
        const gz = zlib.gzipSync(buf).length
        out.files++
        out.bytes += buf.length
        out.gzipBytes += gz
        if (/\.(js|css)$/.test(entry.name)) {
          out.scriptsAndStyles.files++
          out.scriptsAndStyles.bytes += buf.length
          out.scriptsAndStyles.gzipBytes += gz
          // A file too small to be worth compressing has no copy and is sent as it is.
          out.scriptsAndStyles.brotliCopyBytes += sizeOf(`${file}.br`) ?? buf.length
          out.scriptsAndStyles.gzipCopyBytes += sizeOf(`${file}.gz`) ?? buf.length
          out.largest.push({
            file: path.relative(dir, file),
            bytes: buf.length,
            gzipBytes: gz,
            brotliCopyBytes: sizeOf(`${file}.br`),
          })
        }
      }
    }
  }
  walk(dir)
  out.largest = out.largest.sort((a, b) => b.bytes - a.bytes).slice(0, 6)
  return out
}

/**
 * What the server actually sends for the page, the largest script and the largest stylesheet, asked for
 * the way different clients ask: no compression, gzip, brotli, and what a browser sends.
 */
async function whatIsServed(baseURL: string, dir: string) {
  const assets = path.join(dir, 'assets')
  const largest = (ext: string) =>
    fs
      .readdirSync(assets)
      .filter((f) => f.endsWith(ext))
      .map((f) => ({ f, size: fs.statSync(path.join(assets, f)).size }))
      .sort((a, b) => b.size - a.size)[0]?.f
  const paths = ['/', `/assets/${largest('.js')}`, `/assets/${largest('.css')}`, '/api/session']
  const out: { path: string; acceptEncoding: string; status: number; contentEncoding: string; bytes: number; vary: string }[] = [] // biome-ignore format: one row
  for (const p of paths)
    for (const acceptEncoding of ['identity', 'gzip', 'br', 'gzip, deflate, br, zstd']) {
      const body: Buffer[] = []
      const res = await new Promise<http.IncomingMessage>((resolve, reject) =>
        http.get(baseURL + p, { headers: { 'accept-encoding': acceptEncoding } }, resolve).on('error', reject),
      )
      for await (const chunk of res) body.push(chunk as Buffer)
      out.push({
        path: p.replace(/-[A-Za-z0-9_-]{8}\./, '-<hash>.'),
        acceptEncoding,
        status: res.statusCode ?? 0,
        contentEncoding: String(res.headers['content-encoding'] ?? 'none'),
        // The bytes on the wire: node's http does not decompress.
        bytes: Buffer.concat(body).length,
        vary: String(res.headers.vary ?? ''),
      })
    }
  return out
}

const port = await claimAny(RANGES.scripts)
const server = await startServer({ port, root })
const browser = await chromium.launch()
try {
  const api = await request.newContext({ baseURL: server.baseURL })
  const owner = await app.claimOwner(api, server)
  await app.signInApi(api, owner)

  const results: Record<string, unknown> = {}
  for (const name of wanted) {
    if (name === 'built-in') await app.showBuiltInExample(api)
    else await app.replaceLayouts(api, [layouts[name]()])
    const applications =
      name === 'built-in' ? 'the product’s own example layout' : `${layouts[name]().apps.length} applications`
    process.stderr.write(
      `Measuring "${name}" (${applications}): ${runs} cold loads${idleSeconds > 0 ? `, then ${idleSeconds}s idle` : ''}...\n`,
    )
    const loads: LoadRun[] = []
    for (let i = 0; i < runs; i++) loads.push(await measureLoad(browser, server.baseURL, owner))
    const idle = idleSeconds > 0 ? await measureIdle(browser, server.baseURL, owner, idleSeconds) : null
    results[name] = {
      applications,
      load: {
        runs,
        firstInteractiveLauncherMs: {
          median: median(loads.map((l) => l.firstInteractiveLauncherMs)),
          all: loads.map((l) => l.firstInteractiveLauncherMs),
        },
        firstContentfulPaintMs: { median: median(loads.map((l) => l.firstContentfulPaintMs ?? 0)) },
        domContentLoadedMs: { median: median(loads.map((l) => l.domContentLoadedMs)) },
        loadEventMs: { median: median(loads.map((l) => l.loadEventMs)) },
        requests: median(loads.map((l) => l.requests)),
        transferredBytes: median(loads.map((l) => l.transferredBytes)),
        bundleBytes: median(loads.map((l) => l.bundleBytes)),
        byKind: loads[0].byKind,
      },
      idle,
    }
  }
  await api.dispose()

  const report = {
    label,
    measuredAt: new Date().toISOString(),
    machine: {
      platform: `${os.platform()} ${os.arch()}`,
      cpus: os.cpus().length,
      node: process.version,
      browser: `chromium ${browser.version()} (headless)`,
    },
    conditions: `Server and browser on the same machine over 127.0.0.1, no network throttling, processor ${cpuSlowdown > 1 ? `slowed ${cpuSlowdown}×` : 'at full speed'}, cold browser cache for every load, signed in as the owner, window 1440×900.`,
    serverEgressAttempts: server.egress().length,
    builtInterfaceOnDisk: bundleOnDisk(path.join(root, app.WEB_DIR)),
    served: await whatIsServed(server.baseURL, path.join(root, app.WEB_DIR)),
    layouts: results,
  }
  fs.mkdirSync(path.dirname(outFile), { recursive: true })
  fs.writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`)

  const kb = (n: number) => `${(n / 1024).toFixed(1)} KB`
  console.log(`\nFOCUS Home load and idle measurement: ${label}\n${report.conditions}\n`)
  console.log(
    '| Layout | First interactive launcher | First paint | Requests to load | Transferred | Interface bundle (page, scripts, styles) | Idle requests |',
  )
  console.log('| --- | --- | --- | --- | --- | --- | --- |')
  for (const [name, r] of Object.entries<any>(results)) {
    console.log(
      `| ${name} (${r.applications}) | ${r.load.firstInteractiveLauncherMs.median} ms (runs: ${r.load.firstInteractiveLauncherMs.all.join(', ')}) | ${r.load.firstContentfulPaintMs.median} ms | ${r.load.requests} | ${kb(r.load.transferredBytes)} | ${kb(r.load.bundleBytes)} | ${
        r.idle
          ? `${r.idle.requests} in ${r.idle.seconds} s (${
              Object.entries(r.idle.byRequest)
                .map(([k, v]) => `${v}× ${k}`)
                .join(', ') || 'none'
            })`
          : 'not measured'
      } |`,
    )
  }
  const disk = report.builtInterfaceOnDisk
  console.log(
    `\nBuilt interface on disk: ${disk.files} files, ${kb(disk.bytes)}; scripts and styles ${kb(disk.scriptsAndStyles.bytes)} (${kb(disk.scriptsAndStyles.gzipBytes)} if gzipped${
      disk.precompressedCopies
        ? `; the build's own copies: ${kb(disk.scriptsAndStyles.brotliCopyBytes)} brotli, ${kb(disk.scriptsAndStyles.gzipCopyBytes)} gzip`
        : '; the build wrote no compressed copies'
    }).`,
  )
  console.log('\nWhat the server sends:\n\n| Path | Accept-Encoding | Status | Content-Encoding | Bytes on the wire |')
  console.log('| --- | --- | --- | --- | --- |')
  for (const r of report.served)
    console.log(`| ${r.path} | ${r.acceptEncoding} | ${r.status} | ${r.contentEncoding} | ${r.bytes} |`)
  console.log(`Saved to ${outFile}`)
} finally {
  await browser.close()
  await server.stop()
}
