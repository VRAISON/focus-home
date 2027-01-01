// Vite plugin for the optional brand logo pack (assets/logo-pack).
//
// One switch decides what a web build contains: FOCUS_LOGO_PACK=full | cleared | none (default: cleared).
//   full     every logo in the pack
//   cleared  only logos whose review status is "cleared" (see docs/legal/ASSETS.md)
//   none     no brand logos; applications show a line icon or their initials
// A source tree without the pack always builds as "none".
//
// The plugin serves the chosen logos under /icons/ while developing, copies them into the build, and
// provides two modules: a small colour index (needed to draw tiles at once) and the full catalogue
// (names for the icon picker, loaded only when the picker opens).
import fs from 'node:fs'
import { resolveLogoPack } from './logo-pack.mjs'

const INDEX = 'virtual:focus-logo-pack/index'
const CATALOG = 'virtual:focus-logo-pack/catalog'

export function logoPack(options = {}) {
  let pack
  const load = () => {
    pack = resolveLogoPack({ root: options.root, mode: options.mode })
    return pack
  }
  return {
    name: 'focus-logo-pack',
    buildStart() {
      load()
      const { requested, mode, present, icons, left } = pack
      const skipped = left.restricted + left.unresolved
      const note = !present
        ? 'this source tree has no logo pack'
        : requested === 'none'
          ? 'switched off'
          : `${icons.length} logos${skipped ? `, ${skipped} left out (not cleared)` : ''}${left.missing ? `, ${left.missing} files missing` : ''}`
      this.info?.(`logo pack: ${mode} (${note})`)
    },
    resolveId(id) {
      if (id === INDEX || id === CATALOG) return `\0${id}`
    },
    load(id) {
      if (id !== `\0${INDEX}` && id !== `\0${CATALOG}`) return
      const { mode, icons } = pack ?? load()
      if (id === `\0${INDEX}`) {
        const colors = Object.fromEntries(icons.map((i) => [i.id, i.color]))
        return `export const LOGO_PACK_MODE = ${JSON.stringify(mode)}\nexport const LOGO_COLORS = ${JSON.stringify(colors)}\n`
      }
      const list = icons.map((i) => ({ id: i.id, title: i.title, color: i.color }))
      return `export const CATALOG = ${JSON.stringify(list)}\n`
    },
    configureServer(server) {
      // While developing, logos come straight from the pack. Anything else under /icons/ is "not found",
      // never the page itself.
      server.middlewares.use((req, res, next) => {
        const m = /^\/icons\/((?:di|si)\/[a-z0-9][a-z0-9._-]*\.svg)(?:\?.*)?$/.exec(req.url ?? '')
        if (!m) return (req.url ?? '').startsWith('/icons/') ? notFound(res) : next()
        const icon = (pack ?? load()).icons.find((i) => i.file === m[1])
        if (!icon) return notFound(res)
        res.setHeader('content-type', 'image/svg+xml')
        res.setHeader('cache-control', 'no-cache')
        res.end(fs.readFileSync(icon.abs))
      })
    },
    generateBundle() {
      for (const icon of (pack ?? load()).icons) {
        this.emitFile({ type: 'asset', fileName: `icons/${icon.file}`, source: fs.readFileSync(icon.abs) })
      }
    },
  }
}

function notFound(res) {
  res.statusCode = 404
  res.end()
}
