import crypto from 'node:crypto'
import zlib from 'node:zlib'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import {
  IMAGE_FILENAME_PATTERN,
  IMAGE_LIMITS,
  ImageError,
  type ImageErrorCode,
  processImage,
  sniffImage,
} from '../server/images.ts'

const solid = (width: number, height: number, alpha = false) =>
  sharp({
    create: {
      width,
      height,
      channels: alpha ? 4 : 3,
      background: alpha ? { r: 20, g: 120, b: 220, alpha: 0.5 } : { r: 20, g: 120, b: 220 },
    },
  })

/** A picture with enough detail that it does not compress to nothing. */
const noisy = (width: number, height: number) => {
  const raw = Buffer.alloc(width * height * 3)
  let seed = 42
  for (let i = 0; i < raw.length; i++) {
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    raw[i] = seed & 0xff
  }
  return sharp(raw, { raw: { width, height, channels: 3 } })
}

const refused = async (p: Promise<unknown>): Promise<ImageErrorCode> => {
  try {
    await p
  } catch (err) {
    if (err instanceof ImageError) {
      // Messages are for people: a sentence, no stack or library names.
      expect(err.message).toMatch(/^[A-Z].*\.$/s)
      expect(err.message).not.toMatch(/sharp|vips|libpng|Error:/i)
      return err.code
    }
    throw err
  }
  throw new Error('expected the upload to be refused')
}

const crc32 = (buf: Buffer) => zlib.crc32(buf) >>> 0
const pngChunk = (type: string, data: Buffer) => {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const out = Buffer.alloc(8 + data.length + 4)
  out.writeUInt32BE(data.length, 0)
  body.copy(out, 4)
  out.writeUInt32BE(crc32(body), 8 + data.length)
  return out
}
/** Inserts a chunk right after the PNG header chunk. */
const withPngChunk = (png: Buffer, chunk: Buffer) => Buffer.concat([png.subarray(0, 33), chunk, png.subarray(33)])

/** Wraps pictures in an ICO container. */
const ico = (entries: { width: number; height: number; bits: number; data: Buffer }[]) => {
  const header = Buffer.alloc(6 + entries.length * 16)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(entries.length, 4)
  let offset = header.length
  entries.forEach((e, i) => {
    const at = 6 + i * 16
    header[at] = e.width === 256 ? 0 : e.width
    header[at + 1] = e.height === 256 ? 0 : e.height
    header.writeUInt16LE(1, at + 4)
    header.writeUInt16LE(e.bits, at + 6)
    header.writeUInt32LE(e.data.length, at + 8)
    header.writeUInt32LE(offset, at + 12)
    offset += e.data.length
  })
  return Buffer.concat([header, ...entries.map((e) => e.data)])
}
/** The classic bitmap form of an icon: header, optional palette, pixels bottom-up, one-bit mask. */
const icoBitmap = (
  width: number,
  height: number,
  bits: number,
  pixel: (x: number, y: number) => number[],
  palette?: number[][],
) => {
  const header = Buffer.alloc(40)
  header.writeUInt32LE(40, 0)
  header.writeInt32LE(width, 4)
  header.writeInt32LE(height * 2, 8)
  header.writeUInt16LE(1, 12)
  header.writeUInt16LE(bits, 14)
  const stride = ((width * bits + 31) >> 5) * 4
  const maskStride = ((width + 31) >> 5) * 4
  const pixels = Buffer.alloc(stride * height)
  const mask = Buffer.alloc(maskStride * height)
  for (let y = 0; y < height; y++) {
    const row = (height - 1 - y) * stride
    for (let x = 0; x < width; x++) {
      const p = pixel(x, y)
      if (bits === 32) pixels.set([p[2], p[1], p[0], p[3]], row + x * 4)
      else if (bits === 24) pixels.set([p[2], p[1], p[0]], row + x * 3)
      else if (bits === 8) pixels[row + x] = p[0]
      else if (bits === 1) pixels[row + (x >> 3)] |= p[0] << (7 - (x & 7))
      if (bits !== 32 && p[p.length - 1] === -1) mask[(height - 1 - y) * maskStride + (x >> 3)] |= 1 << (7 - (x & 7))
    }
  }
  const table = Buffer.concat((palette ?? []).map(([r, g, b]) => Buffer.from([b, g, r, 0])))
  return Buffer.concat([header, table, pixels, mask])
}

const pixelAt = async (png: Buffer, x: number, y: number) => {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const o = (y * info.width + x) * 4
  return [data[o], data[o + 1], data[o + 2], data[o + 3]]
}

describe('recognising uploads by content', () => {
  it('accepts PNG, JPEG, WebP and GIF whatever they were called', async () => {
    const inputs = {
      png: await solid(64, 48).png().toBuffer(),
      jpeg: await solid(64, 48).jpeg().toBuffer(),
      webp: await solid(64, 48).webp().toBuffer(),
      gif: await solid(64, 48).gif().toBuffer(),
    }
    for (const [format, buffer] of Object.entries(inputs)) {
      expect(sniffImage(buffer)).toBe(format)
      const out = await processImage(buffer, { kind: 'icon' })
      expect(out).toMatchObject({ ext: 'png', width: 64, height: 48, source: format, contentType: 'image/png' })
      expect((await sharp(out.data).metadata()).format).toBe('png')
    }
  })

  it.each([
    ['HTML', Buffer.from('<!DOCTYPE html><html><body><script>alert(1)</script></body></html>')],
    ['HTML that mentions svg later', Buffer.from('<html><body><svg onload="alert(1)"></svg></body></html>')],
    ['plain text', Buffer.from('just some words')],
    ['a script', Buffer.from('#!/bin/sh\necho hello\n')],
    ['a PDF', Buffer.from('%PDF-1.7\n1 0 obj\n')],
    ['a ZIP archive', Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0, 0, 0, 0, 0])],
    ['a Windows program', Buffer.from('MZ\x90\x00\x03\x00\x00\x00', 'latin1')],
    ['a BMP picture', Buffer.from('BM\x36\x00\x00\x00\x00\x00\x00\x00', 'latin1')],
    ['compressed SVG', zlib.gzipSync('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>')],
    ['UTF-16 SVG', Buffer.from('\ufeff<svg xmlns="http://www.w3.org/2000/svg"/>', 'utf16le')],
  ])('refuses %s', async (_label, buffer) => {
    expect(sniffImage(buffer)).toBeNull()
    expect(await refused(processImage(buffer, { kind: 'icon' }))).toBe('unsupported')
  })

  it('refuses HTML that only claims to be a PNG', async () => {
    // What the old route trusted: a declared type of image/png. The content says otherwise.
    const disguised = Buffer.from('<html><script>fetch("/api/state")</script></html>')
    expect(await refused(processImage(disguised, { kind: 'icon' }))).toBe('unsupported')
    // A PNG signature followed by HTML is not a PNG either.
    const fakeHeader = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), disguised])
    expect(await refused(processImage(fakeHeader, { kind: 'icon' }))).toBe('damaged')
    expect(await refused(processImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0]), { kind: 'icon' }))).toBe(
      'damaged',
    )
  })

  it('drops anything hidden after or inside a real picture', async () => {
    const png = await solid(32, 32).png().toBuffer()
    const payload = '<script>alert("polyglot")</script>'
    const trailing = Buffer.concat([png, Buffer.from(payload)])
    const inside = withPngChunk(png, pngChunk('tEXt', Buffer.from(`Comment\0${payload}`, 'latin1')))
    for (const upload of [trailing, inside]) {
      const out = await processImage(upload, { kind: 'icon' })
      expect(out.data.includes('polyglot')).toBe(false)
      expect(out.data.includes('<script')).toBe(false)
      expect(out.data.includes('tEXt')).toBe(false)
    }
    const jpeg = Buffer.concat([await solid(32, 32).jpeg().toBuffer(), Buffer.from(payload)])
    expect((await processImage(jpeg, { kind: 'wallpaper' })).data.includes('polyglot')).toBe(false)
  })

  it('refuses empty and truncated files', async () => {
    expect(await refused(processImage(Buffer.alloc(0), { kind: 'icon' }))).toBe('empty')
    const png = await noisy(200, 200).png().toBuffer()
    expect(await refused(processImage(png.subarray(0, png.length >> 1), { kind: 'icon' }))).toBe('damaged')
    const jpeg = await noisy(200, 200).jpeg().toBuffer()
    expect(await refused(processImage(jpeg.subarray(0, jpeg.length >> 1), { kind: 'icon' }))).toBe('damaged')
    const webp = await noisy(200, 200).webp().toBuffer()
    expect(await refused(processImage(webp.subarray(0, webp.length >> 1), { kind: 'icon' }))).toBe('damaged')
    expect(await refused(processImage(png.subarray(0, 20), { kind: 'icon' }))).toBe('damaged')
  })

  it('refuses an unknown kind', async () => {
    const png = await solid(8, 8).png().toBuffer()
    expect(await refused(processImage(png, { kind: 'banner' as any }))).toBe('unsupported')
  })
})

describe('limits', () => {
  it('refuses uploads over the byte limit for their kind', async () => {
    const big = await noisy(700, 700).png().toBuffer()
    expect(big.length).toBeGreaterThan(IMAGE_LIMITS.icon.maxBytes)
    expect(await refused(processImage(big, { kind: 'icon' }))).toBe('too_large')
    expect((await processImage(big, { kind: 'wallpaper' })).ext).toBe('jpg')
    const huge = Buffer.concat([await solid(8, 8).png().toBuffer(), Buffer.alloc(IMAGE_LIMITS.wallpaper.maxBytes)])
    expect(await refused(processImage(huge, { kind: 'wallpaper' }))).toBe('too_large')
  })

  it('refuses a small file that claims enormous dimensions, without decoding it', async () => {
    // A valid 1×1 PNG whose header is rewritten to claim 60000 × 60000 pixels.
    const png = await solid(1, 1).png().toBuffer()
    const header = Buffer.from(png.subarray(16, 29))
    header.writeUInt32BE(60000, 0)
    header.writeUInt32BE(60000, 4)
    const bomb = Buffer.concat([png.subarray(0, 8), pngChunk('IHDR', header), png.subarray(33)])
    expect((await sharp(bomb, { limitInputPixels: false }).metadata()).width).toBe(60000)
    const started = Date.now()
    expect(await refused(processImage(bomb, { kind: 'icon' }))).toBe('too_many_pixels')
    expect(await refused(processImage(bomb, { kind: 'wallpaper' }))).toBe('too_many_pixels')
    expect(Date.now() - started).toBeLessThan(2000)
  })

  it('refuses a real picture with more pixels than allowed', async () => {
    // 5000 × 4000 of one colour is 20 megapixels in a few kilobytes.
    const flat = await solid(5000, 4000).png({ compressionLevel: 9 }).toBuffer()
    expect(flat.length).toBeLessThan(IMAGE_LIMITS.icon.maxBytes)
    expect(await refused(processImage(flat, { kind: 'icon' }))).toBe('too_many_pixels')
    const out = await processImage(flat, { kind: 'wallpaper' })
    expect([out.width, out.height]).toEqual([3840, 3072])
    const gif = await solid(9000, 8000).gif().toBuffer()
    expect(await refused(processImage(gif, { kind: 'wallpaper' }))).toBe('too_many_pixels')
  })

  it('scales down to the largest stored size and never scales up', async () => {
    const wide = await processImage(await solid(1024, 512).png().toBuffer(), { kind: 'icon' })
    expect([wide.width, wide.height]).toEqual([256, 128])
    const tall = await processImage(await solid(300, 900).jpeg().toBuffer(), { kind: 'icon' })
    expect([tall.width, tall.height]).toEqual([85, 256])
    const small = await processImage(await solid(16, 16).png().toBuffer(), { kind: 'icon' })
    expect([small.width, small.height]).toEqual([16, 16])
    const wallpaper = await processImage(await solid(4000, 1000).jpeg().toBuffer(), { kind: 'wallpaper' })
    expect([wallpaper.width, wallpaper.height]).toEqual([3840, 960])
  })

  it('keeps only the first frame of an animation', async () => {
    const frames = 40
    const strip = await noisy(32, 32 * frames)
      .raw()
      .toBuffer()
    const animated = await sharp(strip, { raw: { width: 32, height: 32 * frames, channels: 3, pageHeight: 32 } as any })
      .gif({ loop: 0, delay: Array(frames).fill(20) })
      .toBuffer()
    expect((await sharp(animated).metadata()).pages).toBe(frames)
    const out = await processImage(animated, { kind: 'icon' })
    const meta = await sharp(out.data).metadata()
    expect([out.width, out.height, meta.pages ?? 1]).toEqual([32, 32, 1])
    const animatedWebp = await sharp(animated, { animated: true }).webp().toBuffer()
    const still = await processImage(animatedWebp, { kind: 'icon' })
    expect([still.width, still.height]).toEqual([32, 32])
  })
})

describe('re-encoding', () => {
  it('strips EXIF, location, colour profile and comments', async () => {
    const jpeg = await noisy(120, 80)
      .withExif({
        IFD0: { Copyright: 'Fictional Person', Artist: 'Secret Author', Software: 'CameraApp 9' },
        IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '51/1 30/1 0/1', GPSLongitudeRef: 'W', GPSLongitude: '0/1 7/1 0/1' },
      })
      .withIccProfile('p3')
      .jpeg()
      .toBuffer()
    const before = await sharp(jpeg).metadata()
    expect(before.exif).toBeDefined()
    expect(before.icc).toBeDefined()
    expect(jpeg.includes('Secret Author')).toBe(true)
    for (const kind of ['icon', 'wallpaper'] as const) {
      const out = await processImage(jpeg, { kind })
      const after = await sharp(out.data).metadata()
      expect(after.exif).toBeUndefined()
      expect(after.icc).toBeUndefined()
      expect(after.xmp).toBeUndefined()
      expect(after.iptc).toBeUndefined()
      for (const text of ['Secret Author', 'Fictional Person', 'CameraApp', 'GPS', 'Exif']) {
        expect(out.data.includes(text)).toBe(false)
      }
    }
  })

  it('strips PNG text chunks', async () => {
    const png = withPngChunk(
      await solid(32, 32).png().toBuffer(),
      pngChunk('tEXt', Buffer.from('Author\0Secret Author', 'latin1')),
    )
    expect(png.includes('Secret Author')).toBe(true)
    const out = await processImage(png, { kind: 'icon' })
    expect(out.data.includes('Secret Author')).toBe(false)
    expect(out.data.includes('tEXt')).toBe(false)
  })

  it('turns the picture the right way up before dropping the orientation note', async () => {
    const sideways = await solid(60, 20).withMetadata({ orientation: 6 }).jpeg().toBuffer()
    const out = await processImage(sideways, { kind: 'icon' })
    expect([out.width, out.height]).toEqual([20, 60])
    expect((await sharp(out.data).metadata()).orientation).toBeUndefined()
  })

  it('writes icons as PNG, and wallpapers as JPEG or as WebP when they have transparency', async () => {
    expect((await processImage(await solid(64, 64, true).webp().toBuffer(), { kind: 'icon' })).ext).toBe('png')
    const opaque = await processImage(await solid(640, 360).png().toBuffer(), { kind: 'wallpaper' })
    expect(opaque).toMatchObject({ ext: 'jpg', contentType: 'image/jpeg' })
    expect((await sharp(opaque.data).metadata()).format).toBe('jpeg')
    const seeThrough = await processImage(await solid(640, 360, true).png().toBuffer(), { kind: 'wallpaper' })
    expect(seeThrough).toMatchObject({ ext: 'webp', contentType: 'image/webp' })
    expect((await sharp(seeThrough.data).metadata()).hasAlpha).toBe(true)
  })

  it('keeps transparency in icons', async () => {
    const out = await processImage(await solid(32, 32, true).png().toBuffer(), { kind: 'icon' })
    const px = await pixelAt(out.data, 5, 5)
    expect(px[3]).toBeGreaterThan(100)
    expect(px[3]).toBeLessThan(160)
  })

  it('gives the same bytes and the same name every time', async () => {
    const jpeg = await noisy(300, 200).jpeg().toBuffer()
    const a = await processImage(jpeg, { kind: 'wallpaper' })
    const b = await processImage(new Uint8Array(jpeg), { kind: 'wallpaper' })
    expect(a.data.equals(b.data)).toBe(true)
    expect(a.filename).toBe(b.filename)
    expect(a.sha256).toBe(crypto.createHash('sha256').update(a.data).digest('hex'))
    expect(a.filename).toBe(`${a.sha256.slice(0, 32)}.jpg`)
    expect(a.filename).toMatch(IMAGE_FILENAME_PATTERN)
    const icon = await processImage(jpeg, { kind: 'icon' })
    expect(icon.filename).toMatch(IMAGE_FILENAME_PATTERN)
    expect(icon.filename).not.toBe(a.filename)
    for (const bad of ['../../etc/passwd', 'a.svg', `${'a'.repeat(32)}.html`, `${'a'.repeat(32)}.png/..`]) {
      expect(bad).not.toMatch(IMAGE_FILENAME_PATTERN)
    }
  })
})

describe('SVG', () => {
  const svg = (inner: string, attrs = 'width="24" height="24" viewBox="0 0 24 24"') =>
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ${attrs}>${inner}</svg>`,
    )
  const circle = '<circle cx="12" cy="12" r="10" fill="#e11d48"/>'

  it('draws a harmless SVG to a PNG and never returns SVG', async () => {
    const out = await processImage(svg(circle), { kind: 'icon' })
    expect(out).toMatchObject({ ext: 'png', width: 256, height: 256, source: 'svg' })
    expect(sniffImage(out.data)).toBe('png')
    expect(out.data.includes('<svg')).toBe(false)
    expect(await pixelAt(out.data, 128, 128)).toEqual([225, 29, 72, 255])
    expect((await pixelAt(out.data, 2, 2))[3]).toBe(0)
  })

  it('accepts the usual harmless extras', async () => {
    const withProlog = Buffer.from(
      `\ufeff<?xml version="1.0" encoding="UTF-8"?>\n<!-- made by hand -->\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n${svg(circle).toString()}`,
    )
    expect((await processImage(withProlog, { kind: 'icon' })).width).toBe(256)
    const gradient = svg(
      '<defs><linearGradient id="g"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#000"/></linearGradient><path id="p" d="M2 2h20v20H2z"/></defs><use href="#p" fill="url(#g)"/><use xlink:href="#p" style="fill:url(\'#g\')" opacity=".5"/>',
    )
    expect((await processImage(gradient, { kind: 'icon' })).height).toBe(256)
    const dot = (await solid(2, 2).png().toBuffer()).toString('base64')
    const inline = svg(`<image width="24" height="24" href="data:image/png;base64,${dot}"/>`)
    expect((await processImage(inline, { kind: 'icon' })).source).toBe('svg')
    const wide = await processImage(svg(circle, 'viewBox="0 0 48 24"'), { kind: 'icon' })
    expect([wide.width, wide.height]).toEqual([256, 128])
    const wallpaper = await processImage(svg(circle, 'width="1920" height="1080" viewBox="0 0 24 24"'), {
      kind: 'wallpaper',
    })
    expect(wallpaper).toMatchObject({ ext: 'webp', width: 3840, height: 2160 })
  })

  it.each([
    ['a script', '<script>alert(1)</script>'],
    ['a script with attributes', '<script type="text/javascript" href="#x"/>'],
    ['a namespaced script', '<svg:script xmlns:svg="http://www.w3.org/2000/svg">alert(1)</svg:script>'],
    ['an upper-case script', '<SCRIPT>alert(1)</SCRIPT>'],
    ['an event handler on a shape', '<circle r="5" onclick="alert(1)"/>'],
    ['an event handler after a quote', '<circle r="5"onmouseover=alert(1) />'],
    [
      'foreignObject',
      '<foreignObject width="10" height="10"><body xmlns="http://www.w3.org/1999/xhtml">x</body></foreignObject>',
    ],
    ['an external picture', '<image href="https://tracker.example.org/pixel.png" width="1" height="1"/>'],
    ['an external picture via xlink', '<image xlink:href="http://192.168.50.10/admin" width="1" height="1"/>'],
    ['a local file', '<image href="file:///etc/passwd" width="1" height="1"/>'],
    ['a relative file', '<image href="../secret.png" width="1" height="1"/>'],
    ['a protocol-relative link', '<image href="//tracker.example.org/p.png" width="1" height="1"/>'],
    ['an unquoted external link', '<image href=https://tracker.example.org/p.png width="1" height="1"/>'],
    ['an external use', '<use href="https://tracker.example.org/sprite.svg#a"/>'],
    ['a javascript link', '<a href="javascript:alert(1)"><circle r="5"/></a>'],
    ['an encoded javascript link', '<a href="&#106;avascript:alert(1)"><circle r="5"/></a>'],
    ['an inline SVG picture', '<image href="data:image/svg+xml;base64,PHN2Zy8+" width="1" height="1"/>'],
    ['an inline HTML page', '<image href="data:text/html,hello" width="1" height="1"/>'],
    ['an external fill', '<rect width="5" height="5" fill="url(https://tracker.example.org/f.svg#g)"/>'],
    [
      'an external style url',
      '<style>rect{fill:url("https://tracker.example.org/f.svg#g")}</style><rect width="5" height="5"/>',
    ],
    ['a style import', '<style>@import url(#x);</style>'],
    ['an external font', '<style>@font-face{font-family:x;src:url(https://tracker.example.org/f.woff)}</style>'],
    [
      'encoded characters in a style',
      '<rect width="5" height="5" style="fill:&#117;rl(https://tracker.example.org/)"/>',
    ],
    ['an iframe', '<iframe src="#x"/>'],
    ['an animation that rewrites a link', '<a href="#x"><animate attributeName="href" to="#y"/><circle r="5"/></a>'],
    ['a set element', '<set attributeName="fill" to="red"/>'],
  ])('refuses SVG with %s', async (_label, inner) => {
    expect(await refused(processImage(svg(inner), { kind: 'icon' }))).toBe('unsafe_svg')
    expect(await refused(processImage(svg(inner), { kind: 'wallpaper' }))).toBe('unsafe_svg')
  })

  it('refuses an event handler on the root element', async () => {
    expect(await refused(processImage(svg(circle, 'onload="alert(1)" width="24" height="24"'), { kind: 'icon' }))).toBe(
      'unsafe_svg',
    )
    expect(
      await refused(processImage(svg(circle, 'width="24" height="24"\nONLOAD = "alert(1)"'), { kind: 'icon' })),
    ).toBe('unsafe_svg')
  })

  it('refuses entity tricks', async () => {
    const entities = Buffer.from(
      '<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;">]><svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><text>&b;</text></svg>',
    )
    expect(await refused(processImage(entities, { kind: 'icon' }))).toBe('unsafe_svg')
    const external = Buffer.from(
      '<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><text>&xxe;</text></svg>',
    )
    expect(await refused(processImage(external, { kind: 'icon' }))).toBe('unsafe_svg')
    expect(
      await refused(
        processImage(Buffer.from('<?xml-stylesheet href="#s"?><svg xmlns="http://www.w3.org/2000/svg"/>'), {
          kind: 'icon',
        }),
      ),
    ).toBe('unsafe_svg')
  })

  it('refuses SVG that is too big in bytes or in claimed size', async () => {
    const padded = svg(`${circle}<!-- ${'x'.repeat(IMAGE_LIMITS.icon.maxSvgBytes)} -->`)
    expect(await refused(processImage(padded, { kind: 'icon' }))).toBe('too_large')
    const enormous = svg(circle, 'width="200000" height="200000"')
    expect(await refused(processImage(enormous, { kind: 'icon' }))).toBe('too_many_pixels')
    expect(await refused(processImage(enormous, { kind: 'wallpaper' }))).toBe('too_many_pixels')
  })

  it('refuses SVG that is not well formed', async () => {
    expect(
      await refused(processImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><circle'), { kind: 'icon' })),
    ).toBe('damaged')
  })
})

describe('ICO', () => {
  const red = [220, 30, 40]

  it('converts an icon that holds PNG pictures, choosing the largest', async () => {
    const small = await solid(16, 16).png().toBuffer()
    const large = await sharp({
      create: { width: 64, height: 64, channels: 4, background: { r: 220, g: 30, b: 40, alpha: 1 } },
    })
      .png()
      .toBuffer()
    const file = ico([
      { width: 16, height: 16, bits: 32, data: small },
      { width: 64, height: 64, bits: 32, data: large },
    ])
    expect(sniffImage(file)).toBe('ico')
    const out = await processImage(file, { kind: 'icon' })
    expect(out).toMatchObject({ ext: 'png', width: 64, height: 64, source: 'ico' })
    expect(await pixelAt(out.data, 10, 10)).toEqual([...red, 255])
  })

  it('converts 32-bit bitmap icons with their transparency', async () => {
    const data = icoBitmap(16, 16, 32, (x, y) => (x < 8 ? [...red, 255] : [0, 0, 255, y < 8 ? 128 : 0]))
    const out = await processImage(ico([{ width: 16, height: 16, bits: 32, data }]), { kind: 'icon' })
    expect([out.width, out.height]).toEqual([16, 16])
    expect(await pixelAt(out.data, 2, 2)).toEqual([...red, 255])
    expect(await pixelAt(out.data, 12, 2)).toEqual([0, 0, 255, 128])
    expect((await pixelAt(out.data, 12, 12))[3]).toBe(0)
  })

  it('converts 24-bit, 8-bit and 1-bit bitmap icons using the mask for transparency', async () => {
    // Top-left pixel red and visible; the right half is masked out. Rows are checked for being the right way up.
    const rgb = icoBitmap(20, 10, 24, (x, y) => (x >= 10 ? [0, 0, 0, -1] : y === 0 ? [...red, 0] : [0, 200, 0, 0]))
    const a = await processImage(ico([{ width: 20, height: 10, bits: 24, data: rgb }]), { kind: 'icon' })
    expect([a.width, a.height]).toEqual([20, 10])
    expect(await pixelAt(a.data, 0, 0)).toEqual([...red, 255])
    expect(await pixelAt(a.data, 0, 9)).toEqual([0, 200, 0, 255])
    expect((await pixelAt(a.data, 15, 5))[3]).toBe(0)

    const palette = [[0, 0, 0], red, [0, 200, 0]]
    const indexed = icoBitmap(8, 8, 8, (x, y) => [y < 4 ? 1 : 2, x === 7 ? -1 : 0], [
      ...palette,
      ...Array(253).fill([0, 0, 0]),
    ])
    const b = await processImage(ico([{ width: 8, height: 8, bits: 8, data: indexed }]), { kind: 'icon' })
    expect(await pixelAt(b.data, 0, 0)).toEqual([...red, 255])
    expect(await pixelAt(b.data, 0, 7)).toEqual([0, 200, 0, 255])
    expect((await pixelAt(b.data, 7, 3))[3]).toBe(0)

    const mono = icoBitmap(9, 4, 1, (x) => [x % 2, 0], [[255, 255, 255], red])
    const c = await processImage(ico([{ width: 9, height: 4, bits: 1, data: mono }]), { kind: 'icon' })
    expect(await pixelAt(c.data, 1, 0)).toEqual([...red, 255])
    expect(await pixelAt(c.data, 8, 3)).toEqual([255, 255, 255, 255])
  })

  it('refuses damaged icon files', async () => {
    const data = icoBitmap(16, 16, 32, () => [1, 2, 3, 255])
    const good = ico([{ width: 16, height: 16, bits: 32, data }])
    expect(await refused(processImage(good.subarray(0, good.length - 600), { kind: 'icon' }))).toBe('damaged')
    const lies = Buffer.from(good)
    lies.writeUInt32LE(0x7fffffff, 6 + 8) // claims two gigabytes of picture
    expect(await refused(processImage(lies, { kind: 'icon' }))).toBe('damaged')
    const wrongOffset = Buffer.from(good)
    wrongOffset.writeUInt32LE(2, 6 + 12) // picture claimed to start inside the header
    expect(await refused(processImage(wrongOffset, { kind: 'icon' }))).toBe('damaged')
    const hugeClaim = Buffer.from(good)
    hugeClaim.writeInt32LE(100000, 22 + 4) // bitmap header claims to be 100000 wide
    expect(await refused(processImage(hugeClaim, { kind: 'icon' }))).toBe('damaged')
    const compressed = Buffer.from(good)
    compressed.writeUInt32LE(1, 22 + 16)
    expect(await refused(processImage(compressed, { kind: 'icon' }))).toBe('unsupported')
    const cursor = Buffer.from(good)
    cursor.writeUInt16LE(2, 2)
    expect(await refused(processImage(cursor, { kind: 'icon' }))).toBe('unsupported')
    const html = ico([{ width: 16, height: 16, bits: 32, data: Buffer.from('<html><script>alert(1)</script></html>') }])
    expect(await refused(processImage(html, { kind: 'icon' }))).toBe('damaged')
  })
})
