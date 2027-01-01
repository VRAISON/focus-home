// The interface files travel compressed when the other end can take it, and plain when it cannot.
// (v0.1.0 sent everything as it was on disk: 576 KB for the page, its scripts and its styles.)
import http from 'node:http'
import { expect, test } from '../support/fixtures.ts'

interface Answer {
  status: number
  encoding: string
  vary: string
  type: string
  /** Bytes as they crossed the wire: node's http does not decompress. */
  bytes: number
}

function ask(url: string, acceptEncoding: string): Promise<Answer> {
  return new Promise((resolve, reject) => {
    http
      .get(url, { headers: { 'accept-encoding': acceptEncoding } }, (res) => {
        let bytes = 0
        res.on('data', (chunk: Buffer) => {
          bytes += chunk.length
        })
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            encoding: String(res.headers['content-encoding'] ?? ''),
            vary: String(res.headers.vary ?? ''),
            type: String(res.headers['content-type'] ?? ''),
            bytes,
          }),
        )
        res.on('error', reject)
      })
      .on('error', reject)
  })
}

/** The script and the stylesheet the page itself names, so the test follows whatever the build called them. */
async function mainFiles(baseURL: string): Promise<{ script: string; style: string }> {
  const html = await (await fetch(baseURL)).text()
  const script = /<script[^>]+src="([^"]+\.js)"/.exec(html)?.[1]
  const style = /<link[^>]+rel="stylesheet"[^>]+href="([^"]+\.css)"/.exec(html)?.[1]
  expect(script, 'the page names its main script').toBeTruthy()
  expect(style, 'the page names its stylesheet').toBeTruthy()
  return { script: new URL(script as string, baseURL).href, style: new URL(style as string, baseURL).href }
}

test.describe('compressed interface files', () => {
  test('the main script and the stylesheet are compressed on request, and plain otherwise', async ({
    server,
  }, info) => {
    const files = await mainFiles(server.baseURL)
    for (const [what, url] of Object.entries(files)) {
      const plain = await ask(url, 'identity')
      const gzip = await ask(url, 'gzip')
      const brotli = await ask(url, 'br')
      const browser = await ask(url, 'gzip, deflate, br, zstd')
      info.annotations.push({
        type: 'bytes-on-the-wire',
        description: `${what}: plain ${plain.bytes}, gzip ${gzip.bytes}, brotli ${brotli.bytes}`,
      })

      for (const answer of [plain, gzip, brotli, browser]) expect(answer.status, what).toBe(200)
      // Asked for nothing: nothing applied, so a client that cannot decompress still gets a working file.
      expect(plain.encoding, `${what}, asked plain`).toBe('')
      expect(gzip.encoding, `${what}, asked for gzip`).toBe('gzip')
      expect(brotli.encoding, `${what}, asked for brotli`).toBe('br')
      // A browser offers several; the smallest the server has is sent.
      expect(browser.encoding, `${what}, asked as a browser asks`).toBe('br')
      // Still labelled as what it is, not as a compressed file.
      expect(brotli.type, what).toMatch(what === 'script' ? /javascript/ : /text\/css/)
      // Caches between the server and the browser must keep the two kinds apart.
      for (const answer of [plain, gzip, brotli]) expect(answer.vary.toLowerCase(), what).toContain('accept-encoding')

      // Worth it: well under half, and brotli no larger than gzip.
      expect(gzip.bytes, `${what}, gzip`).toBeLessThan(plain.bytes * 0.5)
      expect(brotli.bytes, `${what}, brotli`).toBeLessThanOrEqual(gzip.bytes)
    }
  })

  test('the browser receives the script compressed and the page still works', async ({ page, app }) => {
    await app.openDashboard(page)
    const sizes = await page.evaluate(() =>
      (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
        .filter((e) => /\/assets\/index-[^/]+\.(js|css)$/.test(new URL(e.name).pathname))
        .map((e) => ({ file: new URL(e.name).pathname, sent: e.encodedBodySize, unpacked: e.decodedBodySize })),
    )
    expect(sizes.length, 'the main script and stylesheet were loaded').toBeGreaterThanOrEqual(2)
    for (const s of sizes) expect(s.sent, `${s.file}: bytes sent against bytes unpacked`).toBeLessThan(s.unpacked * 0.5)
  })

  test('answers of the interface itself (/api) are sent plain', async ({ server }) => {
    // Small, private and never cached: the server does not spend time compressing them.
    const session = await ask(`${server.baseURL}/api/session`, 'gzip, deflate, br, zstd')
    expect(session.status).toBe(200)
    expect(session.encoding).toBe('')
  })
})
