// Icons and backgrounds, kept on this server.
//
// Nothing a person uploads is stored as it arrived: every picture goes through `processImage`
// (recognised by its bytes, size- and dimension-limited, re-encoded with metadata removed, SVG
// drawn to pixels) and is stored under the hash of the new file. Files are served only to a
// signed-in person who may see them, as a picture and nothing else.
import fs from 'node:fs'
import path from 'node:path'
import type { RoutePlugin } from '../context.ts'
import { ICON_DIR } from '../db/index.ts'
import { IMAGE_CONTENT_TYPES, IMAGE_FILENAME_PATTERN, IMAGE_LIMITS, ImageError, processImage } from '../images.ts'
import { destinationFrom, destinationOf } from '../monitoring/index.ts'
import { OutboundError } from '../outbound/index.ts'

/** Files stored by 0.1.0, before uploads were re-encoded. They are still served, under the same
 *  strict rules; a new upload never gets such a name. */
const LEGACY_NAME = /^[a-f0-9]{20}\.(svg|png|jpg|webp|ico|gif)$/
const LEGACY_TYPES: Record<string, string> = {
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  ico: 'image/x-icon',
  gif: 'image/gif',
}
/** No script, no styles from elsewhere, no requests, no plugins, and a unique origin of its own:
 *  even a stored SVG from an older version can only ever be a picture. */
const UPLOAD_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox"

export const iconRoutes: RoutePlugin = async (app, { ctx }) => {
  const iconDir = path.join(ctx.options.dataDir, ICON_DIR)

  const store = async (buf: Buffer, background: boolean): Promise<string> => {
    const image = await processImage(buf, { kind: background ? 'wallpaper' : 'icon' })
    fs.mkdirSync(iconDir, { recursive: true })
    const file = path.join(iconDir, image.filename)
    // The name is the hash of the content, so a file that is already there is the same picture.
    if (!fs.existsSync(file)) {
      const tmp = `${file}.${process.pid}.tmp`
      fs.writeFileSync(tmp, image.data, { mode: 0o600 })
      fs.renameSync(tmp, file)
    }
    return image.filename
  }
  const imageRefused = (reply: import('fastify').FastifyReply, err: unknown) => {
    if (err instanceof ImageError) return reply.code(400).send({ error: err.message, code: `image_${err.code}` })
    throw err
  }

  // Body: { data: <base64>, background?: boolean }. The declared type and any file name are ignored.
  app.post('/api/icons', async (req, reply) => {
    const b = (req.body ?? {}) as { data?: unknown; background?: unknown }
    const kind = b.background ? 'wallpaper' : 'icon'
    const text = typeof b.data === 'string' ? b.data : ''
    // Refused before decoding when it cannot fit: base64 is four characters for three bytes.
    if (text.length > Math.ceil((IMAGE_LIMITS[kind].maxBytes * 4) / 3) + 8)
      return reply.code(400).send({
        error: `The picture is larger than ${Math.round(IMAGE_LIMITS[kind].maxBytes / 1024)} KB.`,
        code: 'image_too_large',
      })
    try {
      return { icon: `file:${await store(Buffer.from(text, 'base64'), !!b.background)}` }
    } catch (err) {
      return imageRefused(reply, err)
    }
  })

  // Fetches a picture from an address the owner typed, once, and keeps a re-encoded copy here.
  // THIS CONTACTS THAT ADDRESS, which then sees this server's address and the time. So it happens
  // only when the owner agreed to that exact destination in this very request:
  //
  //   Body: { url, destination }
  //
  // `destination` is the scheme, host and port the address leads to ("https://films.home.example:443"),
  // as the owner was shown it. Without it, or when it is not exactly the destination of `url`, the
  // answer is 409 `confirm_destination` with the destination to show, and nothing is contacted or
  // looked up. With it, the request goes through the same outbound rules as every other: refused
  // addresses stay refused, an address on the home network must also be an approved destination,
  // and a redirect is not followed, so no other destination is ever contacted.
  app.post('/api/icons/fetch', async (req, reply) => {
    const b = (req.body ?? {}) as { url?: unknown; destination?: unknown }
    const url = String(b.url ?? '')
    const target = destinationOf(url)
    if (!target.ok) return reply.code(400).send({ error: target.reason, code: target.code })
    if (!ctx.health.canApprove(target))
      return reply
        .code(400)
        .send({ error: `${target.destination} is an address that is not contacted.`, code: 'denied_address' })
    const agreed = typeof b.destination === 'string' ? destinationFrom(b.destination) : null
    if (!agreed?.ok || agreed.destination !== target.destination)
      return reply.code(409).send({
        error: `Fetching this picture contacts ${target.destination}. Nothing was contacted.`,
        code: 'confirm_destination',
        destination: target.destination,
        scheme: target.scheme,
        host: target.host,
        port: target.port,
        // A name or a public address needs only this agreement. An address on the home network is
        // fetched only when it is also an approved destination (Settings, Monitoring).
        addressKind: target.addressKind,
        approved: !!ctx.health.targets.get(target.scheme, target.host, target.port),
      })
    try {
      const res = await ctx.health.client.fetch(url, {
        purpose: 'icon',
        timeoutMs: 8000,
        maxBytes: IMAGE_LIMITS.icon.maxBytes,
        headers: { accept: 'image/*' },
        redirect: 'manual',
      })
      if (res.status >= 300 && res.status < 400)
        return reply.code(400).send({
          error: `${target.destination} sent the request on to another address, which is not followed. Use the address of the picture itself.`,
          code: 'redirect',
        })
      if (!res.ok) return reply.code(400).send({ error: `The address answered ${res.status}.`, code: 'fetch_failed' })
      return { icon: `file:${await store(res.body, false)}`, destination: target.destination }
    } catch (err) {
      if (err instanceof OutboundError) return reply.code(400).send({ error: err.message, code: err.code })
      return imageRefused(reply, err)
    }
  })

  // Uploaded images need a sign-in. A viewer gets only images their own layouts use; any other
  // name answers "not found", whether or not the file exists.
  app.get('/api/icons/:name', { config: { access: 'session' } }, async (req, reply) => {
    const name = path.basename(String((req.params as { name: string }).name))
    const current = IMAGE_FILENAME_PATTERN.test(name)
    const file = path.join(iconDir, name)
    if ((!current && !LEGACY_NAME.test(name)) || !ctx.canSeeUpload(req, name) || !fs.existsSync(file))
      return reply.code(404).send()
    const ext = name.split('.').pop()!
    // "private": the browser of the signed-in person may keep it; nothing shared in between may.
    reply.header('Cache-Control', 'private, max-age=31536000, immutable')
    reply.header('Vary', 'Cookie')
    reply.header('Content-Security-Policy', UPLOAD_CSP)
    reply.header('X-Content-Type-Options', 'nosniff')
    reply.header('Content-Disposition', 'inline')
    reply.header('Cross-Origin-Resource-Policy', 'same-origin')
    reply.type(current ? IMAGE_CONTENT_TYPES[ext as keyof typeof IMAGE_CONTENT_TYPES] : LEGACY_TYPES[ext])
    return fs.readFileSync(file)
  })
}
