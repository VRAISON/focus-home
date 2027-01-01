// Uploaded pictures: icons and wallpapers.
//
// Nothing a person uploads is ever stored or served as it arrived. Every upload is
//   1. recognised by its own bytes (the declared type and the file name are ignored),
//   2. checked against size and dimension limits before it is decoded,
//   3. decoded and written again as a fresh PNG, WebP or JPEG with all metadata removed,
//   4. named after the hash of the new file.
// SVG is drawn to pixels and never kept as SVG. ICO is converted. Anything else is refused.
import crypto from 'node:crypto'
import sharp from 'sharp'

export type ImageKind = 'icon' | 'wallpaper'
export type ImageExt = 'png' | 'webp' | 'jpg'
export type SourceFormat = 'png' | 'jpeg' | 'webp' | 'gif' | 'ico' | 'svg'

export type ImageErrorCode =
  'empty' | 'too_large' | 'unsupported' | 'unsafe_svg' | 'too_many_pixels' | 'damaged' | 'too_slow'

/** A refusal with a message written for the person who uploaded the file. */
export class ImageError extends Error {
  readonly code: ImageErrorCode
  constructor(code: ImageErrorCode, message: string) {
    super(message)
    this.name = 'ImageError'
    this.code = code
  }
}

export interface ProcessedImage {
  /** The re-encoded picture. This is the only thing to store. */
  data: Buffer
  ext: ImageExt
  width: number
  height: number
  /** SHA-256 of `data`, lower-case hex. */
  sha256: string
  /** `<first 32 hex digits of sha256>.<ext>`: the name to store and serve it under. */
  filename: string
  contentType: string
  /** What the upload turned out to be. */
  source: SourceFormat
}

export interface ImageLimits {
  /** Largest upload in bytes. */
  maxBytes: number
  /** Largest SVG upload in bytes. */
  maxSvgBytes: number
  /** Most pixels (width × height) an upload may claim. */
  maxPixels: number
  /** Longest edge of the stored picture. */
  maxEdge: number
}

export const IMAGE_LIMITS: Record<ImageKind, ImageLimits> = {
  icon: { maxBytes: 512 * 1024, maxSvgBytes: 256 * 1024, maxPixels: 4096 * 4096, maxEdge: 256 },
  wallpaper: { maxBytes: 8 * 1024 * 1024, maxSvgBytes: 256 * 1024, maxPixels: 50_000_000, maxEdge: 3840 },
}
export const IMAGE_CONTENT_TYPES: Record<ImageExt, string> = {
  png: 'image/png',
  webp: 'image/webp',
  jpg: 'image/jpeg',
}
/** Matches every file name processImage produces, and nothing else. */
export const IMAGE_FILENAME_PATTERN = /^[a-f0-9]{32}\.(png|webp|jpg)$/

const ACCEPTED = 'Use a PNG, JPEG, WebP, GIF, ICO or SVG picture.'
const DECODE_SECONDS = 10

// ---------- Recognising the upload ----------

const startsWith = (buf: Buffer, bytes: number[], at = 0) =>
  buf.length >= at + bytes.length && bytes.every((b, i) => buf[at + i] === b)

/** Reads the start of an SVG document. Returns the text when the upload is SVG, otherwise null. */
function svgText(buf: Buffer): string | null {
  // Text only: SVG is never binary, and a NUL byte would hide content from the checks below.
  const head = buf.subarray(0, 4096)
  if (head.includes(0)) return null
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf)
  } catch {
    return null
  }
  let rest = text.replace(/^\uFEFF/, '')
  for (;;) {
    rest = rest.replace(/^\s+/, '')
    if (rest.startsWith('<?xml')) {
      const end = rest.indexOf('?>')
      if (end === -1) return null
      rest = rest.slice(end + 2)
    } else if (rest.startsWith('<!--')) {
      const end = rest.indexOf('-->')
      if (end === -1) return null
      rest = rest.slice(end + 3)
    } else if (/^<!doctype\s/i.test(rest)) {
      // A document type with its own definitions ("[...]") is recognised here and refused later.
      const plain = rest.indexOf('>')
      const subset = rest.indexOf('[')
      const end = subset !== -1 && subset < plain ? rest.indexOf(']>') + 1 : plain
      if (plain === -1 || end <= 0) return null
      rest = rest.slice(end + 1)
    } else break
  }
  return /^<svg[\s>/]/i.test(rest) ? text : null
}

/** Works out what the upload is from its content. The declared type plays no part. */
export function sniffImage(buf: Buffer): SourceFormat | null {
  if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png'
  if (startsWith(buf, [0xff, 0xd8, 0xff])) return 'jpeg'
  if (startsWith(buf, [0x47, 0x49, 0x46, 0x38]) && (buf[4] === 0x37 || buf[4] === 0x39) && buf[5] === 0x61) {
    return 'gif'
  }
  if (startsWith(buf, [0x52, 0x49, 0x46, 0x46]) && startsWith(buf, [0x57, 0x45, 0x42, 0x50], 8)) return 'webp'
  if (startsWith(buf, [0x00, 0x00, 0x01, 0x00]) && buf.length >= 22 && buf.readUInt16LE(4) > 0) return 'ico'
  if (svgText(buf) !== null) return 'svg'
  return null
}

// ---------- SVG ----------

/** Refuses SVG that could do anything other than draw. The picture is drawn to pixels afterwards,
 *  so nothing in it ever reaches a browser; these checks keep the drawing step itself from being
 *  asked to run code, read files or fetch anything. */
function checkSvg(text: string): void {
  const unsafe = (what: string) =>
    new ImageError(
      'unsafe_svg',
      `This SVG contains ${what}, which is not allowed. Save it as a plain picture (PNG) and upload that.`,
    )
  const lower = text.toLowerCase()
  if (lower.includes('<!entity') || /<!doctype[^>]*\[/i.test(text)) throw unsafe('document type definitions')
  if (/<\s*(?:[\w-]+:)?script[\s>/]/i.test(text)) throw unsafe('a script')
  if (/[\s"'/]on[a-z]+\s*=/i.test(text)) throw unsafe('event handlers (such as onload)')
  if (lower.includes('foreignobject')) throw unsafe('embedded web content (foreignObject)')
  if (/<\s*(?:[\w-]+:)?(iframe|embed|object|audio|video|link|meta|handler|listener|set|animate\w*)[\s>/]/i.test(text)) {
    throw unsafe('embedded or animated content')
  }
  if (lower.includes('<?xml-stylesheet') || lower.includes('@import')) throw unsafe('a linked style sheet')
  if (/javascript\s*:|vbscript\s*:|expression\s*\(/i.test(text)) throw unsafe('a script')
  const inlinePicture = /^data:image\/(png|jpeg|jpg|gif|webp);base64,[a-z0-9+/=\s]*$/i
  // Every link must point inside the same file ("#name") or be a small inline raster picture.
  const links = /(?:[\s"'/]|^)(?:[\w-]+:)?(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]*))/gi
  for (const m of text.matchAll(links)) {
    const value = (m[1] ?? m[2] ?? m[3] ?? '').trim()
    if (value.startsWith('#') || inlinePicture.test(value)) continue
    throw unsafe('a link to something outside the file')
  }
  for (const m of text.matchAll(/url\s*\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi)) {
    const value = (m[1] ?? m[2] ?? m[3] ?? '').trim().replace(/^&quot;|&quot;$/g, '')
    if (value.startsWith('#')) continue
    throw unsafe('a link to something outside the file')
  }
  // Character references could spell any of the above inside a style or attribute.
  if (/&#(?:x[0-9a-f]+|\d+);?/i.test(text) && /<style|style\s*=/i.test(text)) {
    throw unsafe('encoded characters inside styles')
  }
}

// ---------- ICO ----------

interface IcoEntry {
  width: number
  height: number
  bits: number
  data: Buffer
}

/** Picks the best picture inside an ICO file: the largest, then the most colours. */
function bestIcoEntry(buf: Buffer): IcoEntry {
  const damaged = () => new ImageError('damaged', 'This icon file is damaged or incomplete.')
  const count = buf.readUInt16LE(4)
  if (count < 1 || count > 64 || buf.length < 6 + count * 16) throw damaged()
  const entries: IcoEntry[] = []
  for (let i = 0; i < count; i++) {
    const at = 6 + i * 16
    const size = buf.readUInt32LE(at + 8)
    const offset = buf.readUInt32LE(at + 12)
    if (size < 24 || offset < 6 + count * 16 || offset + size > buf.length) throw damaged()
    entries.push({
      width: buf[at] || 256,
      height: buf[at + 1] || 256,
      bits: buf.readUInt16LE(at + 6),
      data: buf.subarray(offset, offset + size),
    })
  }
  entries.sort((a, b) => b.width * b.height - a.width * a.height || b.bits - a.bits)
  return entries[0]
}

/** Decodes the classic bitmap form of an icon into plain RGBA pixels. */
function decodeIcoBitmap(data: Buffer): { raw: Buffer; width: number; height: number } {
  const damaged = () => new ImageError('damaged', 'This icon file is damaged or incomplete.')
  const unsupported = () =>
    new ImageError('unsupported', 'This icon file uses a format that cannot be read. Save it as PNG and upload that.')
  if (data.length < 40) throw damaged()
  const headerSize = data.readUInt32LE(0)
  if (headerSize < 40 || headerSize > 124 || headerSize > data.length) throw damaged()
  const width = data.readInt32LE(4)
  const fullHeight = data.readInt32LE(8)
  const bits = data.readUInt16LE(14)
  const compression = data.readUInt32LE(16)
  // An icon bitmap stores the picture and a one-bit mask on top of each other, so height is doubled.
  const height = Math.abs(fullHeight) >> 1
  if (width < 1 || width > 256 || height < 1 || height > 256 || fullHeight < 0) throw damaged()
  if (compression !== 0 || ![1, 4, 8, 24, 32].includes(bits)) throw unsupported()
  let at = headerSize
  let palette: Buffer | null = null
  if (bits <= 8) {
    const colours = data.readUInt32LE(32) || 1 << bits
    if (colours > 1 << bits || at + colours * 4 > data.length) throw damaged()
    palette = data.subarray(at, at + colours * 4)
    at += colours * 4
  }
  const stride = ((width * bits + 31) >> 5) * 4
  const maskStride = ((width + 31) >> 5) * 4
  if (at + stride * height > data.length) throw damaged()
  const pixels = data.subarray(at, at + stride * height)
  const maskAt = at + stride * height
  const mask = maskAt + maskStride * height <= data.length ? data.subarray(maskAt, maskAt + maskStride * height) : null
  const raw = Buffer.alloc(width * height * 4)
  let anyAlpha = false
  for (let y = 0; y < height; y++) {
    const row = (height - 1 - y) * stride // rows are stored bottom-up
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4
      if (bits === 32) {
        const p = row + x * 4
        raw[o] = pixels[p + 2]
        raw[o + 1] = pixels[p + 1]
        raw[o + 2] = pixels[p]
        raw[o + 3] = pixels[p + 3]
        if (pixels[p + 3] !== 0) anyAlpha = true
      } else if (bits === 24) {
        const p = row + x * 3
        raw[o] = pixels[p + 2]
        raw[o + 1] = pixels[p + 1]
        raw[o + 2] = pixels[p]
        raw[o + 3] = 255
      } else {
        const byte = pixels[row + ((x * bits) >> 3)]
        const shift = 8 - bits - ((x * bits) & 7)
        const index = (byte >> shift) & ((1 << bits) - 1)
        const p = index * 4
        if (!palette || p + 3 > palette.length) throw damaged()
        raw[o] = palette[p + 2]
        raw[o + 1] = palette[p + 1]
        raw[o + 2] = palette[p]
        raw[o + 3] = 255
      }
    }
  }
  // Transparency comes from the alpha channel when there is one, otherwise from the mask.
  if (bits !== 32 || !anyAlpha) {
    for (let y = 0; y < height; y++) {
      const row = (height - 1 - y) * maskStride
      for (let x = 0; x < width; x++) {
        const hidden = mask ? (mask[row + (x >> 3)] >> (7 - (x & 7))) & 1 : 0
        raw[(y * width + x) * 4 + 3] = hidden ? 0 : 255
      }
    }
  }
  return { raw, width, height }
}

// ---------- Decoding and writing again ----------

function readError(err: unknown, limits: ImageLimits): ImageError {
  if (err instanceof ImageError) return err
  const text = String((err as Error)?.message ?? err).toLowerCase()
  if (text.includes('pixel limit') || text.includes('too large')) return tooManyPixels(limits)
  if (text.includes('timeout')) {
    return new ImageError('too_slow', 'This picture took too long to read. Try a simpler or smaller one.')
  }
  return new ImageError('damaged', 'This picture is damaged or incomplete and could not be read.')
}

function tooManyPixels(limits: ImageLimits): ImageError {
  const megapixels = Math.round(limits.maxPixels / 1_000_000)
  return new ImageError(
    'too_many_pixels',
    `This picture has too many pixels. The most allowed is about ${megapixels} megapixels.`,
  )
}

const kb = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${Math.round(bytes / 1024 / 1024)} MB` : `${Math.round(bytes / 1024)} KB`

/** Checks an upload and writes it again as a clean picture. Throws ImageError with a message
 *  that can be shown as it is. The result is the same bytes every time for the same upload. */
export async function processImage(input: Buffer | Uint8Array, options: { kind: ImageKind }): Promise<ProcessedImage> {
  const limits = IMAGE_LIMITS[options?.kind]
  if (!limits) throw new ImageError('unsupported', 'Unknown kind of picture.')
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input.buffer, input.byteOffset, input.byteLength)
  if (buffer.length === 0) throw new ImageError('empty', 'The file is empty.')
  if (buffer.length > limits.maxBytes) {
    throw new ImageError('too_large', `The file is larger than ${kb(limits.maxBytes)}.`)
  }
  const source = sniffImage(buffer)
  if (!source) throw new ImageError('unsupported', `This file is not a picture that can be used here. ${ACCEPTED}`)

  try {
    let image: ReturnType<typeof sharp>
    let hasAlpha: boolean
    const common = { limitInputPixels: limits.maxPixels, failOn: 'warning', sequentialRead: true } as const

    if (source === 'svg') {
      if (buffer.length > limits.maxSvgBytes) {
        throw new ImageError('too_large', `The SVG file is larger than ${kb(limits.maxSvgBytes)}.`)
      }
      checkSvg(svgText(buffer) ?? '')
      // Size at the default 72 dots per inch, read from the header without drawing anything.
      const meta = await sharp(buffer, { ...common, limitInputPixels: false, density: 72 }).metadata()
      if (meta.format !== 'svg' || !meta.width || !meta.height) throw new Error('not an svg')
      if (meta.width * meta.height > limits.maxPixels * 4) throw tooManyPixels(limits)
      // Draw it at the size it will be stored at, so small vector icons stay sharp.
      const scale = limits.maxEdge / Math.max(meta.width, meta.height)
      const density = Math.min(2400, Math.max(1, 72 * scale))
      if (meta.width * meta.height * (density / 72) ** 2 > limits.maxPixels) throw tooManyPixels(limits)
      image = sharp(buffer, { ...common, density })
      hasAlpha = true
    } else if (source === 'ico') {
      const entry = bestIcoEntry(buffer)
      if (sniffImage(entry.data) === 'png') {
        const meta = await sharp(entry.data, { ...common, limitInputPixels: false }).metadata()
        if (meta.format !== 'png' || !meta.width || !meta.height) throw new Error('not a png')
        if (meta.width * meta.height > limits.maxPixels) throw tooManyPixels(limits)
        image = sharp(entry.data, common)
      } else {
        const { raw, width, height } = decodeIcoBitmap(entry.data)
        image = sharp(raw, { raw: { width, height, channels: 4 }, limitInputPixels: limits.maxPixels })
      }
      hasAlpha = true
    } else {
      // Header only: nothing is decoded until the claimed size has been checked.
      const meta = await sharp(buffer, { ...common, limitInputPixels: false, pages: 1 }).metadata()
      if (meta.format !== source) {
        throw new ImageError('unsupported', `This file is not a picture that can be used here. ${ACCEPTED}`)
      }
      const height = meta.pageHeight ?? meta.height
      if (!meta.width || !height) throw new Error('no size')
      if (meta.width * height > limits.maxPixels) throw tooManyPixels(limits)
      // First frame only: an animation is stored as a still picture.
      image = sharp(buffer, { ...common, pages: 1, page: 0, animated: false })
      hasAlpha = meta.hasAlpha === true
    }

    // rotate() applies the camera's orientation note to the pixels; the note itself, and every other
    // piece of metadata (EXIF, location, colour profile, comments, text chunks), is not written out.
    let out = image
      .rotate()
      .resize({ width: limits.maxEdge, height: limits.maxEdge, fit: 'inside', withoutEnlargement: true })
      .toColourspace('srgb')
      .timeout({ seconds: DECODE_SECONDS })

    let ext: ImageExt
    if (options.kind === 'icon') {
      ext = 'png'
      out = out.png({ compressionLevel: 9, palette: false })
    } else if (hasAlpha) {
      ext = 'webp'
      out = out.webp({ quality: 86, alphaQuality: 90, effort: 4 })
    } else {
      ext = 'jpg'
      out = out.jpeg({ quality: 86, mozjpeg: true })
    }
    const { data, info } = await out.toBuffer({ resolveWithObject: true })
    const sha256 = crypto.createHash('sha256').update(data).digest('hex')
    return {
      data,
      ext,
      width: info.width,
      height: info.height,
      sha256,
      filename: `${sha256.slice(0, 32)}.${ext}`,
      contentType: IMAGE_CONTENT_TYPES[ext],
      source,
    }
  } catch (err) {
    throw readError(err, limits)
  }
}
