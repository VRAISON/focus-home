// A small reader and writer for gzip-compressed tar archives, using only what Node provides.
// It handles exactly what a FOCUS Home backup needs: ordinary files with short relative names.
// Anything else in an archive (links, devices, absolute or climbing paths) is refused.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import zlib from 'node:zlib'

const BLOCK = 512

export interface TarSource {
  /** Name inside the archive, with forward slashes. */
  name: string
  /** The bytes, or the path of a file to read them from. */
  data: Buffer | { file: string }
}

export interface TarEntry {
  name: string
  size: number
  sha256: string
}

/** A name is safe when it is relative, stays inside the archive root and uses plain characters. */
export function safeName(name: string): boolean {
  if (!name || name.length > 200 || name.startsWith('/') || name.includes('\\') || name.includes('\0')) return false
  const parts = name.split('/')
  return parts.length <= 4 && parts.every((p) => p !== '' && p !== '.' && p !== '..' && /^[\w.@+ -]+$/.test(p))
}

function header(name: string, size: number, mtime: number): Buffer {
  let base = name
  let prefix = ''
  if (Buffer.byteLength(base) > 100) {
    const cut = name.lastIndexOf('/')
    prefix = name.slice(0, cut)
    base = name.slice(cut + 1)
  }
  if (Buffer.byteLength(base) > 100 || Buffer.byteLength(prefix) > 155 || size >= 8 ** 11)
    throw new Error(`"${name}" cannot be stored in the archive (name too long or file too large).`)
  const h = Buffer.alloc(BLOCK)
  h.write(base, 0, 100)
  h.write('0000600\0', 100)
  h.write('0000000\0', 108)
  h.write('0000000\0', 116)
  h.write(`${size.toString(8).padStart(11, '0')}\0`, 124)
  h.write(`${Math.floor(mtime).toString(8).padStart(11, '0')}\0`, 136)
  h.write('        ', 148)
  h.write('0', 156)
  h.write('ustar\0', 257)
  h.write('00', 263)
  h.write(prefix, 345, 155)
  let sum = 0
  for (const b of h) sum += b
  h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148)
  return h
}

const padding = (size: number) => Buffer.alloc((BLOCK - (size % BLOCK)) % BLOCK)

/**
 * Writes `sources` to a new gzip-compressed tar at `file` (which must not exist; it is created
 * readable by its owner only). A source may be a function: it is called with the entries written so
 * far, which is how a manifest listing their hashes is added last. Returns every entry as written.
 */
export async function writeTarGz(
  file: string,
  sources: Iterable<TarSource | ((written: TarEntry[]) => TarSource)>,
  mtime = Date.now() / 1000,
): Promise<TarEntry[]> {
  const written: TarEntry[] = []
  async function* blocks() {
    for (const item of sources) {
      const src = typeof item === 'function' ? item([...written]) : item
      if (!safeName(src.name)) throw new Error(`"${src.name}" is not a name that can go in a backup.`)
      const hash = crypto.createHash('sha256')
      let size: number
      if (Buffer.isBuffer(src.data)) {
        size = src.data.length
        yield header(src.name, size, mtime)
        hash.update(src.data)
        yield src.data
      } else {
        size = fs.statSync(src.data.file).size
        yield header(src.name, size, mtime)
        let seen = 0
        for await (const chunk of fs.createReadStream(src.data.file)) {
          seen += chunk.length
          hash.update(chunk)
          yield chunk as Buffer
        }
        if (seen !== size) throw new Error(`"${src.name}" changed while it was being copied.`)
      }
      yield padding(size)
      written.push({ name: src.name, size, sha256: hash.digest('hex') })
    }
    yield Buffer.alloc(BLOCK * 2)
  }
  await pipeline(Readable.from(blocks()), zlib.createGzip(), fs.createWriteStream(file, { flags: 'wx', mode: 0o600 }))
  return written
}

export interface ExtractOptions {
  maxEntries?: number
  /** Upper limit for the unpacked size, so a damaged or hostile archive cannot fill the disk. */
  maxBytes?: number
}

const text = (b: Buffer, from: number, len: number) => {
  const s = b.subarray(from, from + len)
  const end = s.indexOf(0)
  return s.subarray(0, end < 0 ? len : end).toString('utf8')
}

/**
 * Unpacks a gzip-compressed tar into `destDir` (which must exist). Throws on anything unexpected;
 * the caller owns `destDir` and removes it on failure. Returns the size and SHA-256 of every file.
 */
export async function extractTarGz(file: string, destDir: string, opts: ExtractOptions = {}): Promise<TarEntry[]> {
  const maxEntries = opts.maxEntries ?? 20_000
  const maxBytes = opts.maxBytes ?? 8 * 1024 ** 3
  const entries: TarEntry[] = []
  const seen = new Set<string>()
  let total = 0
  let buf: Buffer = Buffer.alloc(0)
  let current: { name: string; left: number; pad: number; fd: number; hash: crypto.Hash; size: number } | undefined
  let finished = false

  const consume = (chunk: Buffer) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk
    while (!finished) {
      if (current) {
        if (current.left > 0) {
          if (!buf.length) return
          const part = buf.subarray(0, Math.min(current.left, buf.length))
          fs.writeSync(current.fd, part)
          current.hash.update(part)
          current.left -= part.length
          buf = buf.subarray(part.length)
          continue
        }
        if (buf.length < current.pad) return
        buf = buf.subarray(current.pad)
        fs.closeSync(current.fd)
        entries.push({ name: current.name, size: current.size, sha256: current.hash.digest('hex') })
        current = undefined
        continue
      }
      if (buf.length < BLOCK) return
      const h = buf.subarray(0, BLOCK)
      buf = buf.subarray(BLOCK)
      if (h.every((b) => b === 0)) {
        finished = true
        return
      }
      const want = Number.parseInt(text(h, 148, 8).trim(), 8)
      let sum = 0
      for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : h[i]
      if (!Number.isFinite(want) || want !== sum) throw new Error('The archive is damaged (a header does not add up).')
      const type = String.fromCharCode(h[156] || 48)
      const prefix = text(h, 345, 155)
      const name = (prefix ? `${prefix}/` : '') + text(h, 0, 100)
      const size = Number.parseInt(text(h, 124, 12).trim() || '0', 8)
      if (type === '5' && size === 0) continue
      if (type !== '0') throw new Error(`The archive holds something that is not a plain file ("${name}").`)
      if (!safeName(name)) throw new Error(`The archive holds a file with an unsafe name ("${name}").`)
      if (seen.has(name)) throw new Error(`The archive holds "${name}" twice.`)
      if (!Number.isFinite(size) || size < 0) throw new Error('The archive is damaged (a file size is unreadable).')
      total += size
      if (entries.length + 1 > maxEntries || total > maxBytes)
        throw new Error('The archive is larger than a backup can be.')
      seen.add(name)
      const target = path.join(destDir, ...name.split('/'))
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 })
      current = {
        name,
        left: size,
        pad: (BLOCK - (size % BLOCK)) % BLOCK,
        fd: fs.openSync(target, 'wx', 0o600),
        hash: crypto.createHash('sha256'),
        size,
      }
    }
  }

  try {
    await pipeline(fs.createReadStream(file), zlib.createGunzip(), async (source: AsyncIterable<Buffer>) => {
      for await (const chunk of source) consume(chunk)
    })
  } catch (err: any) {
    const reason = /^The archive/.test(err?.message ?? '')
      ? err.message
      : 'The archive is damaged or is not a backup file.'
    throw new Error(reason)
  } finally {
    const open = current as { fd: number } | undefined
    if (open) fs.closeSync(open.fd)
  }
  if (current || !finished) throw new Error('The archive ends early; it is incomplete.')
  return entries
}
