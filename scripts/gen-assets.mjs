// Writes the asset inventory: docs/legal/assets.json (for tools) and docs/legal/ASSETS.md (for people).
// It lists everything that is not the project's own code or text: logos, fonts, line icons, the
// application's own icon, example files and wallpapers, each with origin, version, licence, the credit
// it needs and any brand restriction.
//
//   node scripts/gen-assets.mjs           write both files
//   node scripts/gen-assets.mjs --check   change nothing; fail if they are out of date
//
// Inputs: assets/logo-pack/pack.json (from scripts/gen-icons.mjs) and package-lock.json. The output is
// the same for the same inputs. It needs no node_modules.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_MODE, inMode, MODES, PACK_DIR, readPack, writeGenerated } from './logo-pack.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const at = (...p) => path.join(ROOT, ...p)
const CHECK = process.argv.includes('--check')
const lock = JSON.parse(fs.readFileSync(at('package-lock.json'), 'utf8'))
const version = (name) => lock.packages[`node_modules/${name}`]?.version ?? 'not installed'
const pack = readPack(ROOT)

const BRAND_NOTE =
  'A trademark of its owner. It is shown only so that people recognise their own service and implies no endorsement. The collection licence covers the drawing, not the mark.'

const assets = [
  {
    id: 'font:inter',
    kind: 'font',
    name: 'Inter (variable)',
    files: ['node_modules/@fontsource-variable/inter (bundled into the web build as .woff2)'],
    origin: 'https://github.com/rsms/inter',
    packagedBy: 'https://github.com/fontsource/font-files (npm: @fontsource-variable/inter)',
    version: version('@fontsource-variable/inter'),
    licence: 'OFL-1.1',
    attribution: 'Copyright 2020 The Inter Project Authors (https://github.com/rsms/inter)',
    restrictions:
      'SIL Open Font License 1.1: the font may be bundled and redistributed with software, must keep its copyright notice and licence, and may not be sold on its own. The licence file names no Reserved Font Name.',
    status: 'cleared',
  },
  {
    id: 'font:geist-mono',
    kind: 'font',
    name: 'Geist Mono (variable)',
    files: ['node_modules/@fontsource-variable/geist-mono (bundled into the web build as .woff2)'],
    origin: 'https://github.com/vercel/geist-font',
    packagedBy: 'https://github.com/fontsource/font-files (npm: @fontsource-variable/geist-mono)',
    version: version('@fontsource-variable/geist-mono'),
    licence: 'OFL-1.1',
    attribution: 'Copyright 2024 The Geist Project Authors (https://github.com/vercel/geist-font.git)',
    restrictions:
      'SIL Open Font License 1.1, as for Inter. "Geist" is also a product name of Vercel; the font is used as a typeface only and the name is not used to describe this project.',
    status: 'cleared',
  },
  {
    id: 'icons:lucide',
    kind: 'line-icons',
    name: 'Lucide (line icons)',
    files: ['node_modules/lucide-react (the icons named in src/icons/lucide.ts and those used by the interface)'],
    origin: 'https://github.com/lucide-icons/lucide',
    version: version('lucide-react'),
    licence: 'ISC (icons derived from Feather: MIT)',
    attribution:
      'Copyright (c) Lucide Icons and Contributors. Icons derived from Feather: Copyright (c) 2013-present Cole Bemis.',
    restrictions: 'None known. These are neutral drawings, not brand marks.',
    status: 'cleared',
  },
  {
    id: 'app-icon',
    kind: 'app-icon',
    name: 'FOCUS Home icon',
    files: ['public/icon.svg', 'public/icon-192.png', 'public/icon-512.png'],
    origin: 'Drawn for this project. No third-party source is recorded in the repository.',
    version: null,
    licence: 'Apache-2.0, same as the project',
    attribution: null,
    restrictions: 'The project licence does not grant use of the project name or icon as a trademark.',
    status: 'cleared',
  },
  {
    id: 'examples',
    kind: 'example',
    name: 'Example configuration and import files',
    files: fs
      .readdirSync(at('config/examples'))
      .sort()
      .map((f) => `config/examples/${f}`),
    origin: 'Written for this project with made-up names and addresses.',
    version: null,
    licence: 'Apache-2.0, same as the project',
    attribution: null,
    restrictions: 'They name well-known products as examples and refer to logos by id only; they contain no artwork.',
    status: 'cleared',
  },
  {
    id: 'wallpapers',
    kind: 'wallpaper',
    name: 'Wallpapers',
    files: [],
    origin: 'None are shipped. A wallpaper is an image the owner uploads; it stays in the data folder.',
    version: null,
    licence: null,
    attribution: null,
    restrictions: null,
    status: 'cleared',
  },
]

const logos = (pack?.icons ?? []).map((i) => {
  const c = pack.collections[i.collection]
  const credit = []
  if (c.copyright) credit.push(`${c.name}: ${c.copyright} (${c.licence})`)
  else credit.push(`${c.name} (${c.licence})`)
  if (i.brandLicence && /^CC-BY/.test(i.brandLicence)) credit.push(`logo by ${i.brand}, ${i.brandLicence}`)
  return {
    id: i.id,
    kind: 'logo',
    name: i.title,
    files: [`${PACK_DIR}/${i.file}`],
    brand: i.brand,
    collection: i.collection,
    origin: i.origin,
    version: c.version,
    licence: c.licence,
    brandLicence: i.brandLicence,
    brandLicenceUrl: i.brandLicenceUrl,
    brandGuidelines: i.guidelines,
    brandRecord: i.brandRecord,
    attribution: credit.join('; '),
    restrictions: BRAND_NOTE,
    status: i.status,
    reasons: i.reasons,
    includedIn: MODES.filter((m) => inMode(i.status, m)),
    sha256: i.sha256,
  }
})

const inventory = {
  schema: 1,
  about: 'Inventory of third-party and bundled assets in FOCUS Home. Generated by scripts/gen-assets.mjs; do not edit.',
  statuses: {
    cleared: 'The licence allows redistribution and nothing is known against it.',
    restricted:
      'An upstream project flags it: the brand publishes usage rules or its own licence, or the brand was removed from simple-icons.',
    unresolved: 'Its origin or its owner has not been established.',
  },
  logoPack: pack
    ? {
        folder: PACK_DIR,
        switch: 'FOCUS_LOGO_PACK',
        modes: Object.fromEntries(MODES.map((m) => [m, logos.filter((l) => l.includedIn.includes(m)).length])),
        defaultMode: DEFAULT_MODE,
        collections: pack.collections,
        counts: pack.counts,
      }
    : null,
  assets: [...assets, ...logos],
}

// --- the readable version ---------------------------------------------------------------------------

const esc = (s) => String(s ?? '').replace(/\|/g, '\\|')
const md = []
md.push('# Asset inventory', '')
md.push(
  '<!-- Generated by scripts/gen-assets.mjs. Do not edit by hand; run `node scripts/gen-assets.mjs`. -->',
  '',
  "Everything in FOCUS Home that is not the project's own code or text: fonts, line icons, the application icon,",
  'example files, wallpapers and the optional brand logo pack. The same data, for tools, is in `assets.json`.',
  'Licences of code dependencies are in `THIRD-PARTY-NOTICES.md` at the top of the repository.',
  '',
  'This is a record of what was checked, not legal advice.',
  '',
  '## Fonts, icons and other files',
  '',
  '| Asset | Where | Origin | Version | Licence | Credit needed | Restrictions |',
  '|---|---|---|---|---|---|---|',
)
for (const a of assets) {
  md.push(
    `| ${esc(a.name)} | ${esc(a.files.join(', ') || 'none')} | ${esc(a.origin)} | ${esc(a.version ?? 'n/a')} | ${esc(a.licence ?? 'n/a')} | ${esc(a.attribution ?? 'none')} | ${esc(a.restrictions ?? 'none')} |`,
  )
}
md.push('')
if (pack) {
  const di = pack.collections['dashboard-icons']
  const si = pack.collections['simple-icons']
  const n = (f) => logos.filter(f).length
  md.push(
    '## The brand logo pack',
    '',
    `The ${pack.counts.total} brand logos live in \`${PACK_DIR}\`, outside the files that are always shipped. One build switch,`,
    '`FOCUS_LOGO_PACK`, decides what a web build contains:',
    '',
    '| Value | Logos in the build | Meaning |',
    '|---|---|---|',
    `| \`full\` | ${inventory.logoPack.modes.full} | every logo in the pack |`,
    `| \`cleared\`${DEFAULT_MODE === 'cleared' ? ' (default)' : ''} | ${inventory.logoPack.modes.cleared} | only logos with the status "cleared" |`,
    '| `none` | 0 | no brand logos; applications show a line icon or their initials |',
    '',
    'A source tree that does not contain the pack always builds as `none`. Nothing else changes: an application',
    'whose logo is not in the build shows its initials on a tinted tile, and the icon picker offers what is there.',
    '',
    '### Where the logos come from',
    '',
    '| Folder | Collection | Version | Collection licence | How the files were made |',
    '|---|---|---|---|---|',
    `| \`di/\` (${n((l) => l.collection === 'dashboard-icons')} full-colour logos) | [${di.name}](${di.repository}) | ${di.version}${di.versionDate ? ` (${di.versionDate.slice(0, 10)})` : ''} | ${di.licence}. ${di.copyright} | Copied unchanged. No version was recorded when they were first copied; on ${di.checkedOn ?? 'no date yet'} every file was compared with the upstream repository and is byte-for-byte the file at that commit. |`,
    `| \`si/\` (${n((l) => l.collection === 'simple-icons')} single-colour marks) | [${si.name}](${si.repository}) | ${si.version} (npm package \`simple-icons\`) | ${si.licence} for the collection; some brands state their own licence | Written by \`scripts/gen-icons.mjs\` from the path data in the installed package, one \`<path>\` per file. |`,
    '',
    '### What the upstream projects say',
    '',
    `- **${di.name}** is offered under Apache-2.0. Its README adds: "All product names, trademarks, and registered`,
    '  trademarks are the property of their respective owners. Icons are used for identification purposes only and',
    '  do not imply endorsement."',
    `- **${si.name}** is released under CC0-1.0, and its disclaimer says this does "not imply that all icons within the`,
    '  project are also CC0"; it records a licence and a link to brand guidelines for some brands, asks users to',
    '  follow them, and removes brands on request. It "cannot be held responsible for any legal activity raised by a',
    '  brand".',
    '- Neither licence gives any right to a trademark. A collection licence covers the drawing at most.',
    '',
    '### How each logo was reviewed',
    '',
    '`scripts/gen-icons.mjs` gives every logo one of three statuses, from facts it reads upstream:',
    '',
    '| Status | Logos | Rule |',
    '|---|---|---|',
    `| cleared | ${pack.counts.cleared} | The origin is confirmed, the collection licence allows redistribution, and upstream flags nothing for the brand. |`,
    `| restricted | ${pack.counts.restricted} | simple-icons lists brand guidelines for it (${n((l) => l.brandGuidelines)}), states a licence with conditions or the brand's own terms (${n((l) => l.reasons.some((r) => /licence/.test(r)))}), or removed the brand in a major release (${n((l) => l.reasons.some((r) => /removed the brand/.test(r)))}). |`,
    `| unresolved | ${pack.counts.unresolved} | The origin or the owner has not been established. |`,
    '',
    'Limits of this review, stated plainly:',
    '',
    '- "cleared" means nothing is known against the logo. It is not a statement that the brand owner agrees.',
    `- ${n((l) => l.status === 'cleared' && l.brandRecord === 'none')} cleared full-colour logos have no brand record in simple-icons at all (mostly logos of open-source projects).`,
    '  For those, the status rests only on the collection licence. They are marked "no brand record" below.',
    '- simple-icons says the absence of guidelines or licence data does not mean a brand has none.',
    `- The list of removed brands was read from the notes of simple-icons major releases on ${si.removedBrandsCheckedOn ?? 'no date yet'}.`,
    "  A removal can also mean the brand no longer met the collection's popularity rule; the notes do not say which.",
    '- To change a status by hand, add an entry with a reason under `overrides` in `scripts/legal/logo-brands.json`',
    '  and run `node scripts/gen-icons.mjs`.',
    '',
    '### Every logo',
    '',
    '| Id | Brand | Collection | Status | Why | Brand licence | Brand guidelines |',
    '|---|---|---|---|---|---|---|',
  )
  for (const l of logos) {
    const why = l.reasons.length ? l.reasons.join('; ') : l.brandRecord === 'none' ? 'no brand record upstream' : ''
    md.push(
      `| \`${l.id}\` | ${esc(l.brand)} | ${l.collection} | ${l.status} | ${esc(why)} | ${esc(l.brandLicence ?? '')} | ${l.brandGuidelines ? `[link](${l.brandGuidelines.replace(/\)/g, '%29')})` : ''} |`,
    )
  }
  md.push('')
} else {
  md.push(
    '## The brand logo pack',
    '',
    'This source tree was produced without the optional brand logo pack. Applications show a line icon or their',
    'initials.',
    '',
  )
}

const stale = writeGenerated(
  ROOT,
  [
    [at('docs/legal/assets.json'), `${JSON.stringify(inventory, null, 2)}\n`],
    [at('docs/legal/ASSETS.md'), md.join('\n')],
  ],
  { check: CHECK },
)
console.log(`assets: ${inventory.assets.length} entries (${logos.length} logos)`)
if (stale) process.exit(1)
