// Uploads through the real route: what is stored is always a re-encoded picture under a name made
// from its content, served as a picture and nothing else, and only to someone who may see it.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { addViewer, H } from './access-helpers.ts'
import { appEntry, claim, monitored, practiceService, saveLayout } from './monitoring-helpers.ts'

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64')
const png = (colour: string, size = 48) =>
  sharp({ create: { width: size, height: size, channels: 4, background: colour } })
    .png()
    .toBuffer()
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" onload="alert(1)">
  <script>alert(document.cookie)</script>
  <image href="https://tracker.home.example/pixel.png" width="1" height="1"/>
  <rect width="40" height="40" fill="#3366cc"/>
</svg>`

const PLAIN_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#3366cc"/></svg>'

async function server() {
  const m = await monitored()
  const owner = await claim(m.app, m.dataDir)
  const o = m.as(owner)
  const upload = async (data: Buffer | string, extra: object = {}) =>
    o.post('/api/icons', { data: b64(data), ...extra })
  const files = () => fs.readdirSync(path.join(m.dataDir, 'icons')).sort()
  return { ...m, owner, o, upload, files }
}

describe('uploading a picture', () => {
  it('stores a re-encoded copy under the hash of its content, and the same picture once', async () => {
    const s = await server()
    const original = await png('#cc3344')
    const first = await s.upload(original, { mime: 'text/html', name: '../../evil.html' })
    expect(first.statusCode, first.body).toBe(200)
    const icon = first.json().icon as string
    expect(icon).toMatch(/^file:[a-f0-9]{32}\.png$/)
    const name = icon.slice(5)
    const stored = fs.readFileSync(path.join(s.dataDir, 'icons', name))
    expect(name.startsWith(crypto.createHash('sha256').update(stored).digest('hex').slice(0, 32))).toBe(true)
    expect((await sharp(stored).metadata()).format).toBe('png')
    // Uploading it again gives the same name and no second file.
    expect((await s.upload(original)).json().icon).toBe(icon)
    expect(s.files()).toEqual([name])

    const served = await s.o.get(`/api/icons/${name}`)
    expect(served.statusCode).toBe(200)
    expect(served.headers['content-type']).toBe('image/png')
    expect(served.headers['x-content-type-options']).toBe('nosniff')
    expect(served.headers['content-security-policy']).toContain("default-src 'none'")
    expect(served.headers['content-security-policy']).toContain('sandbox')
    expect(served.headers['cache-control']).toContain('private')
    expect(served.rawPayload.equals(stored)).toBe(true)
    await s.app.close()
  })

  it('draws an SVG to pixels, and refuses one that carries a script or points elsewhere', async () => {
    const s = await server()
    const unsafe = await s.upload(SVG, { mime: 'image/svg+xml' })
    expect(unsafe.statusCode).toBe(400)
    expect(unsafe.json().code).toBe('image_unsafe_svg')
    expect(fs.existsSync(path.join(s.dataDir, 'icons')) ? s.files() : []).toEqual([])

    const res = await s.upload(PLAIN_SVG, { mime: 'image/svg+xml' })
    expect(res.statusCode, res.body).toBe(200)
    const name = res.json().icon.slice(5)
    expect(name).toMatch(/^[a-f0-9]{32}\.png$/)
    const stored = fs.readFileSync(path.join(s.dataDir, 'icons', name))
    expect(stored.subarray(1, 4).toString()).toBe('PNG')
    for (const word of ['<svg', 'rect', 'xmlns']) expect(stored.toString('latin1')).not.toContain(word)
    expect(s.files().some((f) => f.endsWith('.svg'))).toBe(false)
    // Nobody was asked for anything while it was drawn.
    expect(s.lookups).toEqual([])
    expect(s.health.client.outboundStats().total).toBe(0)
    await s.app.close()
  })

  it('refuses what is not a picture, whatever it claims to be, and stores nothing', async () => {
    const s = await server()
    const cases: [string, Buffer | string][] = [
      ['a web page', '<!doctype html><script>alert(1)</script>'],
      ['a program', Buffer.concat([Buffer.from('MZ'), Buffer.alloc(200)])],
      ['nothing', ''],
      ['a broken picture', Buffer.concat([(await png('#112233')).subarray(0, 30), Buffer.alloc(40, 7)])],
      ['an icon that is too large', Buffer.alloc(600 * 1024, 1)],
    ]
    for (const [what, data] of cases) {
      const res = await s.upload(data, { mime: 'image/png' })
      expect(res.statusCode, what).toBe(400)
      expect(res.json().code, what).toMatch(/^image_/)
      expect(res.json().error, what).toBeTruthy()
    }
    expect(fs.existsSync(path.join(s.dataDir, 'icons')) ? s.files() : []).toEqual([])
    // A viewer, and someone who is not signed in, cannot upload at all.
    const sam = await addViewer(s.app, s.owner, 'Sam', ['home'])
    expect((await s.as(sam.headers).post('/api/icons', { data: b64(await png('#445566')) })).statusCode).toBe(403)
    expect((await s.app.inject({ method: 'POST', url: '/api/icons', headers: H, payload: {} })).statusCode).toBe(401)
    await s.app.close()
  })

  it('keeps a background larger than an icon, and shrinks an icon', async () => {
    const s = await server()
    const big = await sharp({ create: { width: 1600, height: 900, channels: 3, background: '#224466' } })
      .jpeg()
      .toBuffer()
    const icon = (await s.upload(big)).json().icon.slice(5)
    const wall = (await s.upload(big, { background: true })).json().icon.slice(5)
    const size = async (n: string) => {
      const m = await sharp(fs.readFileSync(path.join(s.dataDir, 'icons', n))).metadata()
      return Math.max(m.width ?? 0, m.height ?? 0)
    }
    expect(await size(icon)).toBeLessThanOrEqual(256)
    expect(await size(wall)).toBe(1600)
    await s.app.close()
  })
})

describe('serving uploads', () => {
  it('serves a file to a viewer only when one of their layouts shows it', async () => {
    const s = await server()
    const shown = (await s.upload(await png('#aa0000'))).json().icon as string
    const other = (await s.upload(await png('#00aa00'))).json().icon as string
    await saveLayout(s.app, s.owner, 'family', 'Family', [
      appEntry('films', 'https://films.home.example/', { icon: shown }),
    ])
    await saveLayout(s.app, s.owner, 'lab', 'Lab', [
      appEntry('router', 'https://router.home.example/', { icon: other }),
    ])
    const sam = await addViewer(s.app, s.owner, 'Sam', ['family'])
    const v = s.as(sam.headers)
    expect((await v.get(`/api/icons/${shown.slice(5)}`)).statusCode).toBe(200)
    const hidden = await v.get(`/api/icons/${other.slice(5)}`)
    const missing = await v.get(`/api/icons/${'0'.repeat(32)}.png`)
    expect(hidden.statusCode).toBe(404)
    expect(hidden.body).toBe(missing.body)
    expect((await s.app.inject({ url: `/api/icons/${shown.slice(5)}` })).statusCode).toBe(401)
    for (const name of ['..%2Ffocus-home.db', 'focus-home.db', `${'a'.repeat(32)}.svg`, `${'a'.repeat(32)}.png.html`])
      expect((await s.o.get(`/api/icons/${name}`)).statusCode, name).toBe(404)
    await s.app.close()
  })

  it('still serves a file stored by 0.1.0, as a picture that cannot run anything', async () => {
    const s = await server()
    const dir = path.join(s.dataDir, 'icons')
    fs.mkdirSync(dir, { recursive: true })
    const legacySvg = `${'ab'.repeat(10)}.svg`
    const legacyPng = `${'cd'.repeat(10)}.png`
    fs.writeFileSync(path.join(dir, legacySvg), SVG)
    fs.writeFileSync(path.join(dir, legacyPng), await png('#123456'))
    await saveLayout(s.app, s.owner, 'home', 'Home', [
      appEntry('films', 'https://films.home.example/', { icon: `file:${legacySvg}` }),
      appEntry('music', 'https://music.home.example/', { icon: `file:${legacyPng}` }),
    ])
    const svg = await s.o.get(`/api/icons/${legacySvg}`)
    expect(svg.statusCode).toBe(200)
    expect(svg.headers['content-type']).toBe('image/svg+xml')
    expect(svg.headers['content-security-policy']).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox",
    )
    expect(svg.headers['x-content-type-options']).toBe('nosniff')
    const old = await s.o.get(`/api/icons/${legacyPng}`)
    expect(old.statusCode).toBe(200)
    expect(old.headers['content-type']).toBe('image/png')
    await s.app.close()
  })
})

describe('fetching an icon from an address', () => {
  it('contacts nothing until the owner agreed to that exact destination in the same request', async () => {
    const svc = await practiceService()
    const s = await server()
    const url = `${svc.origin}/logo.png`
    const port = Number(new URL(svc.origin).port)
    svc.state.body = await png('#778899', 64)
    // Approved as a destination or not, the address alone is not enough.
    await s.o.post('/api/targets', { destinations: [svc.origin] })
    const asked = await s.o.post('/api/icons/fetch', { url })
    expect(asked.statusCode).toBe(409)
    expect(asked.json()).toMatchObject({
      code: 'confirm_destination',
      destination: svc.origin,
      scheme: 'http',
      host: '127.0.0.1',
      port,
      approved: true,
    })
    // Agreeing to something else than what the address leads to is not agreeing.
    for (const destination of [
      `http://127.0.0.1:${port + 1}`,
      `https://127.0.0.1:${port}`,
      `http://localhost:${port}`,
      'http://films.home.example:80',
      '',
      true,
      { scheme: 'http', host: '127.0.0.1', port },
    ]) {
      const res = await s.o.post('/api/icons/fetch', { url, destination })
      expect(res.statusCode, JSON.stringify(destination)).toBe(409)
      expect(res.json()).toMatchObject({ code: 'confirm_destination', destination: svc.origin })
    }
    expect(svc.seen).toEqual([])
    expect(s.lookups).toEqual([])

    const fetched = await s.o.post('/api/icons/fetch', { url, destination: svc.origin })
    expect(fetched.statusCode, fetched.body).toBe(200)
    expect(fetched.json()).toMatchObject({
      icon: expect.stringMatching(/^file:[a-f0-9]{32}\.png$/),
      destination: svc.origin,
    })
    expect(svc.seen).toEqual(['GET /logo.png'])
    await s.app.close()
  })

  it('agreeing does not replace the outbound rules: home addresses need approval, refused ones stay refused', async () => {
    const svc = await practiceService()
    const s = await server()
    const url = `${svc.origin}/logo.png`
    // Agreed to, but not an approved destination: an address on this network is not fetched.
    const refused = await s.o.post('/api/icons/fetch', { url, destination: svc.origin })
    expect(refused.statusCode).toBe(400)
    expect(refused.json().code).toBe('not_approved')
    // These are refused outright, with or without an agreement, and never ask for one.
    for (const [bad, destination] of [
      ['http://169.254.169.254/latest/meta-data', 'http://169.254.169.254:80'],
      ['file:///etc/passwd', 'file:///etc/passwd'],
      ['https://user:pw@films.home.example/x.png', 'https://films.home.example:443'],
      ['not an address', 'https://films.home.example:443'],
    ]) {
      for (const body of [{ url: bad }, { url: bad, destination }]) {
        const res = await s.o.post('/api/icons/fetch', body)
        expect(res.statusCode, bad).toBe(400)
        expect(res.body).not.toContain('pw@')
      }
    }
    expect(svc.seen).toEqual([])
    expect(s.lookups).toEqual([])
    await s.app.close()
  })

  it('does not follow a redirect, so only the agreed destination is ever contacted', async () => {
    const svc = await practiceService()
    const elsewhere = await practiceService()
    const s = await server()
    await s.o.post('/api/targets', { destinations: [svc.origin, elsewhere.origin] })
    elsewhere.state.body = await png('#778899', 64)
    svc.state.status = 302
    svc.state.headers = { location: `${elsewhere.origin}/logo.png` }
    const res = await s.o.post('/api/icons/fetch', { url: `${svc.origin}/logo.png`, destination: svc.origin })
    expect(res.statusCode).toBe(400)
    expect(res.json().code).toBe('redirect')
    expect(svc.seen).toEqual(['GET /logo.png'])
    // Not even to a destination that is approved, and not to the same one either.
    expect(elsewhere.seen).toEqual([])
    svc.state.headers = { location: '/other.png' }
    expect(
      (await s.o.post('/api/icons/fetch', { url: `${svc.origin}/logo.png`, destination: svc.origin })).statusCode,
    ).toBe(400)
    expect(svc.seen).toEqual(['GET /logo.png', 'GET /logo.png'])
    expect(s.files()).toHaveLength(0)
    await s.app.close()
  })

  it('keeps a re-encoded copy of a picture, and nothing of an answer that is not one', async () => {
    const svc = await practiceService()
    const s = await server()
    svc.state.body = await png('#778899', 64)
    svc.state.headers = { 'content-type': 'application/octet-stream' }
    await s.o.post('/api/targets', { destinations: [svc.origin] })
    const fetched = await s.o.post('/api/icons/fetch', { url: `${svc.origin}/logo.png`, destination: svc.origin })
    expect(fetched.statusCode, fetched.body).toBe(200)
    expect(fetched.json().icon).toMatch(/^file:[a-f0-9]{32}\.png$/)
    svc.state.body = '<html><script>alert(1)</script></html>'
    const page = await s.o.post('/api/icons/fetch', { url: `${svc.origin}/page`, destination: svc.origin })
    expect(page.statusCode).toBe(400)
    expect(s.files()).toHaveLength(1)
    await s.app.close()
  })
})
