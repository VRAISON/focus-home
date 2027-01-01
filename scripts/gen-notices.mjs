// Writes THIRD-PARTY-NOTICES.md: every third-party package that ends up in something FOCUS Home ships
// (the server bundle, the browser bundle, the MCP bridge), with its licence text, followed by the
// bundled assets from docs/legal/assets.json.
//
//   node scripts/gen-notices.mjs           write the file
//   node scripts/gen-notices.mjs --check   change nothing; fail if the file is out of date or a licence
//                                          outside the plain list has no written explanation
//
// How the list is made: the packages imported by server/, src/, mcp/ and shared/ (plus everything under
// "dependencies" in package.json, which is declared as needed at run time) are followed through
// package-lock.json to everything they depend on. Build tools and test tools are not listed: they are
// not shipped. Platform builds of native packages (one per operating system and processor) are listed
// from the lock file without a licence text, because only one of them is installed on any machine.
// What is inside the prebuilt image library is kept in scripts/legal/libvips-components.json, copied
// from the installed package; --refresh-libvips rewrites it after an upgrade.
// The output is the same on every machine for the same lock file.
import fs from 'node:fs'
import { builtinModules } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeGenerated } from './logo-pack.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const at = (...p) => path.join(ROOT, ...p)
const CHECK = process.argv.includes('--check')
// --assets <file> and --out <file> let the public export write notices for the logos it holds.
const option = (name, fallback) => {
  const i = process.argv.indexOf(name)
  return i > 0 && process.argv[i + 1] ? path.resolve(process.argv[i + 1]) : fallback
}
const OUT = option('--out', at('THIRD-PARTY-NOTICES.md'))

const lock = JSON.parse(fs.readFileSync(at('package-lock.json'), 'utf8'))
const manifest = JSON.parse(fs.readFileSync(at('package.json'), 'utf8'))
const packages = lock.packages

/** Licences that need nothing beyond keeping the notice. Anything else is flagged and must be explained. */
const PLAIN = new Set([
  'MIT',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Apache-2.0',
  '0BSD',
  'CC0-1.0',
  'Unlicense',
  'BlueOak-1.0.0',
])
/** Written explanations for licences outside the plain list. A flagged package without one fails --check. */
const EXPLAINED = [
  {
    test: (name) => /^@img\/sharp-libvips-/.test(name),
    note: 'Prebuilt libvips image library and the libraries built into it, as one shared library file per platform (LGPL-3.0-or-later as a whole). See "Image library (sharp and libvips)" below.',
  },
  {
    test: (name) => /^@img\/sharp-(win32|wasm32)/.test(name),
    note: 'Windows and WebAssembly builds of sharp that contain libvips. Not used by the Linux container image or by macOS development. See "Image library (sharp and libvips)" below.',
  },
  {
    test: (name) => /^@fontsource(-variable)?\//.test(name),
    note: 'Font files under the SIL Open Font License 1.1. Fonts may be bundled with software and redistributed with their notice; they may not be sold on their own. See docs/legal/ASSETS.md.',
  },
]

// --- which packages ship ----------------------------------------------------------------------------

const BUILTIN = new Set(builtinModules)
function importsOf(dir) {
  const found = new Set()
  const walk = (d) => {
    if (!fs.existsSync(d)) return
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.name === 'node_modules' || e.name === 'dist' || e.name.startsWith('.')) continue
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (/\.(m?[jt]sx?|css)$/.test(e.name) && !/\.(test|spec)\./.test(e.name)) {
        const text = fs.readFileSync(p, 'utf8')
        const re = /(?:from\s+|import\s*\(\s*|import\s+|require\s*\(\s*|@import\s+)['"]([^'"\n]+)['"]/g
        for (const m of text.matchAll(re)) {
          const spec = m[1]
          if (/^[./]/.test(spec) || /^[a-z]+:/.test(spec) || BUILTIN.has(spec.split('/')[0])) continue
          found.add(spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0])
        }
      }
    }
  }
  walk(at(dir))
  return found
}

/** Finds the lock entry a package at `fromKey` gets when it asks for `name` (nearest node_modules wins). */
function resolve(fromKey, name) {
  let base = fromKey
  for (;;) {
    const key = `${base ? `${base}/` : ''}node_modules/${name}`
    if (packages[key]) return key
    if (!base) return null
    const i = base.lastIndexOf('/node_modules/')
    base = i < 0 ? '' : base.slice(0, i)
  }
}

function closure(roots) {
  const seen = new Set()
  const queue = []
  for (const name of [...roots].sort()) {
    const key = resolve('', name)
    if (key) queue.push(key)
  }
  while (queue.length) {
    const key = queue.shift()
    if (seen.has(key)) continue
    seen.add(key)
    const p = packages[key]
    // Peer dependencies are followed only when the package is really there (they are provided by the app).
    const names = [
      ...Object.keys(p.dependencies ?? {}),
      ...Object.keys(p.optionalDependencies ?? {}),
      ...Object.keys(p.peerDependencies ?? {}),
    ]
    for (const name of names.sort()) {
      const k = resolve(key, name)
      if (k && !packages[k].dev) queue.push(k)
      else if (k && packages[k].dev && roots.has(name)) queue.push(k)
    }
  }
  return seen
}

const shared = importsOf('shared')
const uses = {
  server: closure(new Set([...importsOf('server'), ...shared, ...Object.keys(manifest.dependencies ?? {})])),
  browser: closureDev(new Set([...importsOf('src'), ...shared])),
  mcp: closure(new Set([...importsOf('mcp'), ...shared])),
}
// The browser bundle is built from development dependencies, so its closure follows those too.
function closureDev(roots) {
  const seen = new Set()
  const queue = [...roots]
    .sort()
    .map((n) => resolve('', n))
    .filter(Boolean)
  while (queue.length) {
    const key = queue.shift()
    if (seen.has(key)) continue
    seen.add(key)
    const p = packages[key]
    for (const name of [...Object.keys(p.dependencies ?? {}), ...Object.keys(p.optionalDependencies ?? {})].sort()) {
      const k = resolve(key, name)
      if (k) queue.push(k)
    }
  }
  return seen
}

// --- licence of each package ------------------------------------------------------------------------

/** True when an SPDX expression can be satisfied with plain licences only. */
function isPlain(expr) {
  if (!expr) return false
  const e = expr.replace(/[()]/g, ' ').trim()
  if (/\sOR\s/.test(e)) return e.split(/\sOR\s/).some((part) => isPlain(part))
  return e.split(/\sAND\s/).every((id) => PLAIN.has(id.trim()))
}

function licenceFiles(dir) {
  if (!fs.existsSync(dir)) return null
  return fs
    .readdirSync(dir)
    .filter((f) => /^(licen[cs]e|copying|notice)([-.].*)?$/i.test(f) && fs.statSync(path.join(dir, f)).isFile())
    .sort()
    .map((f) => ({ file: f, text: fs.readFileSync(path.join(dir, f), 'utf8').replace(/\r\n/g, '\n').trim() }))
}

const keys = [...new Set([...uses.server, ...uses.browser, ...uses.mcp])]
const rows = keys
  .map((key) => {
    const name = key.slice(key.lastIndexOf('node_modules/') + 13)
    const p = packages[key]
    const dir = at(key)
    // A platform build is described from the lock file only, so the output does not depend on the machine.
    const platform = !!(p.os || p.cpu)
    const installed = !platform && fs.existsSync(path.join(dir, 'package.json'))
    const meta = installed ? JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) : {}
    const licence = p.license ?? (typeof meta.license === 'string' ? meta.license : null)
    const repo = typeof meta.repository === 'string' ? meta.repository : (meta.repository?.url ?? '')
    const explained = EXPLAINED.find((e) => e.test(name))?.note ?? null
    return {
      name,
      version: p.version,
      licence: licence ?? 'not stated',
      plain: isPlain(licence),
      explained,
      installed,
      platform,
      url:
        repo
          .replace(/^git\+/, '')
          .replace(/^git:\/\//, 'https://')
          .replace(/^git@github\.com:/, 'https://github.com/')
          .replace(/^github:/, 'https://github.com/')
          .replace(/\.git$/, '') || `https://www.npmjs.com/package/${name}`,
      in: ['server', 'browser', 'mcp'].filter((u) => uses[u].has(key)),
      files: installed ? licenceFiles(dir) : null,
    }
  })
  .sort((a, b) => (a.name === b.name ? (a.version < b.version ? -1 : 1) : a.name < b.name ? -1 : 1))

const flagged = rows.filter((r) => !r.plain)
const unexplained = flagged.filter((r) => !r.explained)

// --- the document -----------------------------------------------------------------------------------

const assetsFile = option('--assets', at('docs/legal/assets.json'))
const inventory = fs.existsSync(assetsFile) ? JSON.parse(fs.readFileSync(assetsFile, 'utf8')) : null
const libvipsRow = rows.find((r) => /^@img\/sharp-libvips-/.test(r.name))
const LIBVIPS_FILE = at('scripts/legal/libvips-components.json')
if (process.argv.includes('--refresh-libvips')) {
  const dir = fs.existsSync(at('node_modules/@img'))
    ? fs.readdirSync(at('node_modules/@img')).find((d) => d.startsWith('sharp-libvips-'))
    : null
  if (!dir) throw new Error('No @img/sharp-libvips-* package is installed; run npm ci first.')
  const base = at('node_modules/@img', dir)
  const readme = fs.readFileSync(path.join(base, 'README.md'), 'utf8')
  const components = readme
    .split('\n')
    .filter((l) => l.startsWith('|') && !/^\|\s*(Library|-+)\s*\|/.test(l))
    .map((l) => l.split('|').map((c) => c.trim()))
    .map((c) => ({ library: c[1], terms: c[2] }))
  const data = {
    about:
      'What the prebuilt image library contains, copied from the README and versions.json of the package named below by "node scripts/gen-notices.mjs --refresh-libvips". Do not edit by hand.',
    readFrom: `@img/${dir}`,
    version: JSON.parse(fs.readFileSync(path.join(base, 'package.json'), 'utf8')).version,
    components,
    versions: JSON.parse(fs.readFileSync(path.join(base, 'versions.json'), 'utf8')),
  }
  writeGenerated(ROOT, [[LIBVIPS_FILE, `${JSON.stringify(data, null, 2)}\n`]])
}
const libvipsData = fs.existsSync(LIBVIPS_FILE) ? JSON.parse(fs.readFileSync(LIBVIPS_FILE, 'utf8')) : null
// The record must describe the version in the lock file; otherwise it is left out and --check fails.
const libvips = libvipsRow && libvipsData?.version === libvipsRow.version ? libvipsData : null
const libvipsStale = !!libvipsRow && !libvips

const esc = (s) => String(s ?? '').replace(/\|/g, '\\|')
const md = []
md.push(
  '# Third-party notices',
  '',
  '<!-- Generated by scripts/gen-notices.mjs. Do not edit by hand; run `node scripts/gen-notices.mjs`. -->',
  '',
  'FOCUS Home includes the software and assets listed here. Each keeps its own licence. This file lists what ends',
  'up in the things the project ships: the server, the pages sent to the browser, and the MCP bridge. Tools used',
  'only to build or test are not listed because they are not shipped.',
  '',
  `${rows.length} packages. ${flagged.length} have a licence outside the plain list (${[...PLAIN].join(', ')}); they are`,
  'explained in the next section.',
  '',
  '## Licences that need attention',
  '',
)
if (!flagged.length) md.push('None.', '')
else {
  md.push('| Package | Version | Licence | Used in | What it means |', '|---|---|---|---|---|')
  for (const r of flagged) {
    md.push(
      `| ${r.name} | ${r.version} | ${esc(r.licence)} | ${r.in.join(', ')} | ${esc(r.explained ?? 'NOT EXPLAINED YET: review before release.')} |`,
    )
  }
  md.push('')
}
if (libvips) {
  const lgpl = libvips.components.filter((c) => /LGPL/.test(c.terms)).map((c) => c.library)
  md.push(
    '### Image library (sharp and libvips)',
    '',
    'Uploaded images are checked and re-encoded with `sharp`. What that brings with it:',
    '',
    '- `sharp` itself and its small native add-on (`@img/sharp-<platform>`) are Apache-2.0.',
    '- The add-on loads a separate shared library, `@img/sharp-libvips-<platform>`, prebuilt by the sharp project from',
    `  https://github.com/lovell/sharp-libvips (version ${libvips.version}). The package as a whole is LGPL-3.0-or-later. It contains`,
    `  libvips and these LGPL-3.0 libraries: ${lgpl.join(', ')}; cairo under MPL-1.1; and others under MIT- and BSD-style`,
    '  terms (table below).',
    '- FOCUS Home does not change these libraries and does not link them into its own code: the library stays a',
    '  separate file inside `node_modules/@img/`, loaded at run time, and can be replaced by another build.',
    '- A container image or any other binary distribution of FOCUS Home passes that library on. Under the LGPL the',
    '  distributor must then: keep this notice and the licence texts, say that the library is used and that it is',
    '  under the LGPL, and make the matching source available. The sources and build scripts are published by the',
    '  sharp project at the repository above; the exact library versions are listed below. Whether a link to that',
    '  repository is enough for a given release is a decision for the maintainer.',
    '- The public **source** tree contains none of these binaries; `npm ci` downloads the one for the platform.',
    '- On Linux containers the `linux-*` or `linuxmusl-*` (Alpine) build is used. Windows and WebAssembly builds',
    '  are listed by the lock file but are not part of any image the project builds.',
    '',
    `Libraries inside the prebuilt library, as stated by the README of \`${libvips.readFrom}\` ${libvips.version}`,
    '(builds for other platforms may differ slightly):',
    '',
    '| Library | Used under the terms of |',
    '|---|---|',
    ...libvips.components.map((c) => `| ${c.library} | ${esc(c.terms)} |`),
    '',
    `Versions: ${Object.entries(libvips.versions)
      .map(([k, v]) => `${k} ${v}`)
      .join(', ')}.`,
    '',
    'Licence texts kept in this repository for these libraries: `docs/legal/licences/LGPL-3.0.txt`,',
    '`docs/legal/licences/GPL-3.0.txt` (the LGPL builds on it) and `docs/legal/licences/MPL-1.1.txt` (cairo).',
    '',
  )
} else if (libvipsRow) {
  md.push(
    '### Image library (sharp and libvips)',
    '',
    'The record of what the prebuilt image library contains is missing or describes another version.',
    'Run `node scripts/gen-notices.mjs --refresh-libvips`.',
    '',
  )
}

md.push('## Packages', '', '| Package | Version | Licence | Used in | Source |', '|---|---|---|---|---|')
for (const r of rows) {
  md.push(
    `| ${r.name} | ${r.version} | ${esc(r.licence)} | ${r.in.join(', ')}${r.platform ? ' (platform build)' : ''} | ${r.url} |`,
  )
}
md.push('')

if (inventory) {
  const plainAssets = inventory.assets.filter((a) => a.kind !== 'logo' && a.attribution)
  md.push('## Fonts and line icons', '', '| Asset | Version | Licence | Credit |', '|---|---|---|---|')
  for (const a of plainAssets)
    md.push(`| ${esc(a.name)} | ${esc(a.version)} | ${esc(a.licence)} | ${esc(a.attribution)} |`)
  md.push('')
  if (inventory.logoPack) {
    const lp = inventory.logoPack
    md.push(
      '## Brand logos (optional logo pack)',
      '',
      `This section applies only when the folder \`${lp.folder}\` is present and the build includes logos`,
      `(\`${lp.switch}\`, default \`${lp.defaultMode}\`).`,
      '',
    )
    for (const c of Object.values(lp.collections)) {
      md.push(`- **${c.name}**, ${c.version}, ${c.licence}. ${c.copyright ? `${c.copyright}. ` : ''}${c.repository}`)
    }
    md.push(
      '',
      'All product names, logos and brands are the property of their owners. They are shown only so that people',
      'recognise their own services; no endorsement is implied. The collection licences cover the drawings, not',
      'the trademarks. The logo-by-logo record, including credits some brands ask for, is in `docs/legal/ASSETS.md`.',
      '',
    )
    const credits = inventory.assets.filter((a) => a.kind === 'logo' && a.brandLicence && /^CC-BY/.test(a.brandLicence))
    if (credits.length) {
      md.push('Logos whose brand asks for a credit:', '')
      for (const a of credits) {
        md.push(`- ${a.brand}: ${a.brandLicence}${a.brandLicenceUrl ? ` (${a.brandLicenceUrl})` : ''} [${a.status}]`)
      }
      md.push('')
    }
  }
}

// Licence texts, each printed once and followed by the packages that use exactly that text.
md.push('## Licence texts', '')
const texts = new Map()
const missing = []
for (const r of rows) {
  if (!r.files) {
    missing.push(r)
    continue
  }
  if (!r.files.length) {
    missing.push(r)
    continue
  }
  for (const f of r.files) {
    const entry = texts.get(f.text) ?? { who: [] }
    entry.who.push(`${r.name} ${r.version}${r.files.length > 1 ? ` (${f.file})` : ''}`)
    texts.set(f.text, entry)
  }
}
const blocks = [...texts.entries()]
  .map(([text, e]) => ({ text, who: e.who }))
  .sort((a, b) => (a.who[0] < b.who[0] ? -1 : 1))
for (const b of blocks) {
  const fence = b.text.includes('```') ? '~~~~' : '```'
  md.push(`### ${b.who.join(', ')}`, '', `${fence}text`, b.text, fence, '')
}
if (missing.length) {
  md.push(
    '### Packages without a licence file to copy',
    '',
    'These state their licence in their package data. They either ship no licence file or are builds for one',
    'operating system and processor, of which only one is ever installed:',
    '',
  )
  for (const r of missing) md.push(`- ${r.name} ${r.version}: ${r.licence}${r.platform ? ' (platform build)' : ''}`)
  md.push('')
}

const failed = writeGenerated(ROOT, [[OUT, md.join('\n')]], { check: CHECK }) > 0
console.log(
  `notices: ${rows.length} packages (server ${uses.server.size}, browser ${uses.browser.size}, mcp ${uses.mcp.size}); outside the plain list: ${flagged.length}; unexplained: ${unexplained.length}`,
)
for (const r of unexplained) console.error(`needs review: ${r.name} ${r.version} (${r.licence})`)
if (libvipsStale) console.error('needs refresh: scripts/legal/libvips-components.json (run with --refresh-libvips)')
if (CHECK && (failed || unexplained.length || libvipsStale)) process.exit(1)
