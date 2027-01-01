// Maintains the optional brand logo pack in assets/logo-pack and reviews every logo in it.
//
//   node scripts/gen-icons.mjs                    rebuild the single-colour logos from the installed
//                                                 simple-icons package, review every logo, and write
//                                                 assets/logo-pack/pack.json and shared/icon-ids.generated.ts
//   node scripts/gen-icons.mjs --check            change nothing; fail if the files above are out of date
//   node scripts/gen-icons.mjs --refresh-upstream also ask GitHub (anonymous, public data only) which
//                                                 full-colour files match dashboard-icons and which brands
//                                                 simple-icons has removed; saves scripts/legal/logo-upstream.json
//
// Where the logos come from:
//   di/  full-colour logos copied by hand from https://github.com/homarr-labs/dashboard-icons (svg/).
//        No version was recorded when they were first copied; --refresh-upstream compares every file
//        with the upstream repository and records the commit they match.
//   si/  single-colour marks written from the paths in the simple-icons npm package (version in
//        package-lock.json), for the short list below.
//
// Review status of a logo (see docs/legal/ASSETS.md):
//   cleared     the collection's licence allows redistribution and upstream flags nothing for the brand
//   restricted  upstream flags it: brand guidelines, a licence with conditions, or the brand was removed
//   unresolved  its origin could not be confirmed
// A collection licence never clears a third party's trademark. "cleared" means "nothing known against it".
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PACK_DIR, writeGenerated } from './logo-pack.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const at = (...p) => path.join(ROOT, ...p)
const args = new Set(process.argv.slice(2))
const CHECK = args.has('--check')
const UPSTREAM_FILE = at('scripts/legal/logo-upstream.json')
const BRANDS_FILE = at('scripts/legal/logo-brands.json')
const DI_REPO = 'homarr-labs/dashboard-icons'
const SI_REPO = 'simple-icons/simple-icons'

// The single-colour marks the pack offers. Names that simple-icons no longer has are skipped.
const SI = `timescale temporal letsencrypt blogger googlecalendar gmail wordpress hashicorp anthropic claude apple
  nodedotjs sqlite python react suno elevenlabs coinbase robinhood huggingface auth0 amazonwebservices backblaze
  syncthing vmware codeberg raspberrypi ubuntu linux kubernetes terraform ansible cloudflare mqtt zigbee homebridge
  sonos philipshue steam twitch obsstudio blender davinciresolve audacity adobe canva shopify squarespace namecheap
  godaddy digitalocean hetzner linode vultr flydotio railway render firebase mongodb mysql mariadb clickhouse duckdb
  apachekafka rabbitmq nats sentry datadog newrelic pagerduty statuspage jira confluence trello asana clickup
  obsidian evernote todoist proton protonmail fastmail icloud zoho quickbooks paypal wise plaid buffer distrokid
  soundcloud bandcamp applemusic youtubemusic tidal lastdotfm musicbrainz imdb letterboxd goodreads audible kindle
  pocketcasts overcast rss feedly mastodon bluesky threads instagram facebook tiktok pinterest medium substack ghost
  hashnode devdotto stackoverflow npm pnpm yarn bun deno rust go typescript javascript tailwindcss vite fastify
  postman insomnia swagger openapiinitiative graphql trpc prisma drizzle lucid miro excalidraw draw.io
  diagramsdotnet meshy openwrt opnsense pfsense mikrotik tplink netgear synology qnap unraid proxmox esphome
  nodered frigate zwave tesla garmin strava fitbit perplexity mistralai googlegemini ollama langchain openrouter
  replicate runpod lightning weightsandbiases mlflow tensorflow pytorch jupyter anaconda kaggle arxiv wikipedia
  duckduckgo brave kagi startpage firefox googlechrome safari 1password lastpass keepassxc yubico okta keycloak
  authelia authentik wireguard openvpn tailscale zerotier nordvpn mullvad alpinelinux debian fedora archlinux
  nixos macos android ios`
  .split(/\s+/)
  .filter(Boolean)

// Licences under which a logo file may be passed on unchanged with, at most, a credit line.
const PLAIN_LICENCE = /^(CC0-1\.0|MIT|ISC|Apache-2\.0|BSD-[23]-Clause|Unlicense|0BSD|MPL-2\.0|OFL-1\.1|CC-BY-\d\.\d)$/

const readJson = (file, fallback) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback)
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex')
/** The id git gives a file's content, so local files can be compared with an upstream tree listing. */
const gitBlob = (buf) => crypto.createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex')
/** Brand names compared loosely: "Disney+", "disney-plus" and "disneyplus" are the same brand. */
const norm = (s) =>
  s
    .toLowerCase()
    .replace(/\+/g, 'plus')
    .replace(/&/g, 'and')
    .normalize('NFD')
    .replace(/[^a-z0-9]/g, '')

function dominant(svg) {
  const counts = new Map()
  for (const m of svg.matchAll(/(?:fill|stop-color|stroke)\s*[:=]\s*["']?\s*(#[0-9a-fA-F]{3,8})/g)) {
    let h = m[1].toLowerCase()
    if (h.length === 4) h = `#${[...h.slice(1)].map((c) => c + c).join('')}`
    h = h.slice(0, 7)
    if (h.length !== 7) continue
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
    const max = Math.max(r, g, b)
    const min = Math.min(r, g, b)
    const sat = max === 0 ? 0 : (max - min) / max
    counts.set(h, (counts.get(h) || 0) + 1 + sat * 3 + (max > 60 && max < 250 ? 0.5 : 0) - (sat < 0.15 ? 2.5 : 0))
  }
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]
  return best && best[1] > 0 ? best[0] : '#8a93a6'
}
const title = (s) =>
  s
    .split('-')
    .map((w) => (w.length <= 3 && !['pi', 'web', 'ai'].includes(w) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1)))
    .join(' ')

// --- upstream facts -------------------------------------------------------------------------------

async function github(pathname) {
  const res = await fetch(`https://api.github.com/${pathname}`, {
    headers: { 'user-agent': 'logo-pack-review', accept: 'application/vnd.github+json' },
  })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${pathname}`)
  return res.json()
}

const decode = (s) =>
  s
    .replace(/&amp;/g, '&')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .trim()

/** The brands listed under "Removed icons" in the notes of one simple-icons major release. */
function removedIn(body, release) {
  const lines = body.split(/\r?\n/)
  const start = lines.findIndex((l) => /^#{1,3}\s*(\d+\s+)?removed icons?\s*$/i.test(l))
  if (start < 0) return []
  const out = []
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,3}\s/.test(line)) break
    const renamed = /^\s+[-*]\s*Renamed to\s+(.+?)(?:\s+\(#\d+\).*)?$/.exec(line)
    if (renamed && out.length) {
      out[out.length - 1].renamedTo = decode(renamed[1])
      continue
    }
    const item = /^[-*]\s+(.+?)(?:\s+\(#\d+\).*)?$/.exec(line)
    if (item) out.push({ title: decode(item[1]), release, renamedTo: null })
  }
  return out
}

async function refreshUpstream(localBlobs, siMajor) {
  const checkedOn = new Date().toISOString().slice(0, 10)
  const head = (await github(`repos/${DI_REPO}/commits?per_page=1`))[0]
  const tree = await github(`repos/${DI_REPO}/git/trees/${head.sha}?recursive=1`)
  if (tree.truncated) throw new Error('The dashboard-icons file listing was cut short; nothing was saved.')
  const upstream = new Map(tree.tree.filter((e) => e.path.startsWith('svg/')).map((e) => [e.path.slice(4), e.sha]))
  const matching = Object.keys(localBlobs)
    .filter((f) => upstream.get(f) === localBlobs[f])
    .sort()
  const entries = []
  const releases = []
  for (let major = 6; major <= siMajor; major++) {
    const rel = await github(`repos/${SI_REPO}/releases/tags/${major}.0.0`)
    if (!rel) continue
    releases.push(`${major}.0.0`)
    entries.push(...removedIn(rel.body ?? '', `${major}.0.0`))
  }
  const facts = {
    about:
      'Facts read from the upstream projects by "node scripts/gen-icons.mjs --refresh-upstream". Do not edit by hand.',
    dashboardIcons: {
      repository: `https://github.com/${DI_REPO}`,
      commit: head.sha,
      commitDate: head.commit.committer.date,
      checkedOn,
      // Local files whose content is byte-for-byte the file at that commit.
      matching: Object.fromEntries(matching.map((f) => [f, localBlobs[f]])),
    },
    simpleIconsRemoved: {
      source: `https://github.com/${SI_REPO}/releases`,
      releasesRead: releases,
      checkedOn,
      entries,
    },
  }
  writeGenerated(ROOT, [[UPSTREAM_FILE, `${JSON.stringify(facts, null, 2)}\n`]])
  console.log(
    `upstream: ${matching.length}/${Object.keys(localBlobs).length} full-colour files match dashboard-icons ${head.sha.slice(0, 7)}; ${entries.length} removed brands read from ${releases.length} simple-icons releases`,
  )
  return facts
}

// --- build ----------------------------------------------------------------------------------------

const si = await import('simple-icons')
const siVersion = readJson(at('node_modules/simple-icons/package.json')).version
const siAll = Object.values(si).filter((i) => i && typeof i === 'object' && i.slug)
const siBySlug = new Map(siAll.map((i) => [i.slug, i]))
const siByName = new Map(siAll.map((i) => [norm(i.title), i]))

const diDir = at(PACK_DIR, 'di')
const siDir = at(PACK_DIR, 'si')
const diFiles = fs.existsSync(diDir)
  ? fs
      .readdirSync(diDir)
      .filter((f) => f.endsWith('.svg'))
      .sort()
  : []
const diBlobs = Object.fromEntries(diFiles.map((f) => [f, gitBlob(fs.readFileSync(path.join(diDir, f)))]))

// A public export may hold only part of the pack. Its review was done where the whole pack is kept,
// so there is nothing to rebuild or to check here.
const existing = readJson(at(PACK_DIR, 'pack.json'), null)
if (existing?.partial && !args.has('--force')) {
  console.log(
    `logos: this tree holds part of the pack ("${existing.partial}", ${existing.icons.length} logos). Nothing to do; the review is kept with the whole pack.`,
  )
  process.exit(0)
}
if (!existing && !diFiles.length && !args.has('--force')) {
  console.log('logos: this tree has no logo pack. Nothing to do.')
  process.exit(0)
}

let upstream = readJson(UPSTREAM_FILE, null)
if (args.has('--refresh-upstream')) upstream = await refreshUpstream(diBlobs, Number(siVersion.split('.')[0]))
const brands = readJson(BRANDS_FILE, { brands: {}, overrides: {} })
// A brand counts as removed when a major release dropped it, it was not renamed, and it has not come back.
const removed = new Map()
for (const e of upstream?.simpleIconsRemoved.entries ?? []) {
  if (e.renamedTo || siByName.has(norm(e.title))) continue
  removed.set(norm(e.title), e)
}

/** Reviews one logo against what the upstream projects say about its brand. */
function review({ id, originOk, originNote, names, record }) {
  const reasons = []
  let status = 'cleared'
  if (!originOk) {
    status = 'unresolved'
    reasons.push(originNote)
  }
  const gone = names.map((n) => removed.get(norm(n))).find(Boolean)
  if (gone) reasons.push(`simple-icons removed the brand "${gone.title}" in release ${gone.release}`)
  const licence = record?.license?.type
  if (licence && !PLAIN_LICENCE.test(licence)) {
    reasons.push(
      licence === 'custom'
        ? 'the brand publishes its own licence terms for this logo'
        : `the brand's logo licence (${licence}) carries conditions`,
    )
  }
  if (record?.guidelines) reasons.push('the brand publishes usage guidelines that must be followed')
  if (status === 'cleared' && reasons.length) status = 'restricted'
  const override = brands.overrides?.[id]
  if (override) {
    if (!override.reason) throw new Error(`The override for ${id} needs a reason.`)
    status = override.status
    reasons.push(`set by hand: ${override.reason}`)
  }
  return { status, reasons }
}

const brandFields = (record, fallbackName) => ({
  brand: record?.title ?? fallbackName,
  brandLicence: record?.license?.type ?? null,
  brandLicenceUrl: record?.license?.url ?? null,
  guidelines: record?.guidelines ?? null,
  brandSource: record?.source ?? null,
})

const icons = []
const seen = new Set()
for (const f of diFiles) {
  const slug = f.replace(/\.svg$/, '')
  const buf = fs.readFileSync(path.join(diDir, f))
  const base = slug.replace(/-(light|dark|alt)$/, '')
  const names = brands.brands[slug] ?? brands.brands[base] ?? [base]
  const record = names.map((n) => siBySlug.get(n.replace(/-/g, '')) ?? siByName.get(norm(n))).find(Boolean)
  const originOk = upstream?.dashboardIcons.matching[f] === diBlobs[f]
  const { status, reasons } = review({
    id: `di:${slug}`,
    originOk,
    originNote: upstream
      ? 'the file does not match any file in the dashboard-icons repository at the recorded commit'
      : 'the file has not been compared with the dashboard-icons repository yet',
    names,
    record,
  })
  icons.push({
    id: `di:${slug}`,
    file: `di/${f}`,
    title: title(slug),
    color: dominant(buf.toString('utf8')),
    status,
    reasons,
    collection: 'dashboard-icons',
    origin: `https://github.com/${DI_REPO}/blob/${upstream?.dashboardIcons.commit ?? 'main'}/svg/${f}`,
    ...brandFields(record, names[0] ?? title(base)),
    brandRecord: record ? 'simple-icons' : 'none',
    sha256: sha256(buf),
  })
  seen.add(slug.replace(/-/g, ''))
}

for (const s of SI) {
  const icon = si[`si${s[0].toUpperCase()}${s.slice(1).replace(/[^a-z0-9]/gi, '')}`]
  if (!icon || seen.has(icon.slug) || icons.some((i) => i.id === `si:${icon.slug}`)) continue
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="${icon.path}"/></svg>`
  const file = path.join(siDir, `${icon.slug}.svg`)
  if (!CHECK) {
    fs.mkdirSync(siDir, { recursive: true })
    if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== svg) fs.writeFileSync(file, svg)
  }
  const { status, reasons } = review({
    id: `si:${icon.slug}`,
    originOk: fs.existsSync(file) && fs.readFileSync(file, 'utf8') === svg,
    originNote: 'the file differs from the path in the installed simple-icons package',
    names: [icon.title],
    record: icon,
  })
  icons.push({
    id: `si:${icon.slug}`,
    file: `si/${icon.slug}.svg`,
    title: icon.title,
    color: `#${icon.hex}`,
    status,
    reasons,
    collection: 'simple-icons',
    origin: `https://github.com/${SI_REPO}/blob/${siVersion}/icons/${icon.slug}.svg`,
    ...brandFields(icon, icon.title),
    brandRecord: 'simple-icons',
    sha256: sha256(Buffer.from(svg)),
  })
}

const count = (status) => icons.filter((i) => i.status === status).length
const pack = {
  schema: 1,
  about:
    'Optional brand logo pack for FOCUS Home. Generated by scripts/gen-icons.mjs; do not edit. See docs/legal/ASSETS.md.',
  collections: {
    'dashboard-icons': {
      name: 'Dashboard Icons',
      repository: `https://github.com/${DI_REPO}`,
      version: upstream ? `commit ${upstream.dashboardIcons.commit}` : 'not recorded',
      versionDate: upstream?.dashboardIcons.commitDate ?? null,
      checkedOn: upstream?.dashboardIcons.checkedOn ?? null,
      licence: 'Apache-2.0',
      copyright: 'Copyright (c) 2024 Bjorn Lammers, Meier Lukas, Thomas Camlong and Homarr Labs',
      folder: 'di',
    },
    'simple-icons': {
      name: 'Simple Icons',
      repository: `https://github.com/${SI_REPO}`,
      version: siVersion,
      licence: 'CC0-1.0',
      copyright: null,
      folder: 'si',
      removedBrandsCheckedOn: upstream?.simpleIconsRemoved.checkedOn ?? null,
    },
  },
  counts: {
    total: icons.length,
    cleared: count('cleared'),
    restricted: count('restricted'),
    unresolved: count('unresolved'),
  },
  icons,
}

// The ids the server may suggest for a new application. Names only, no artwork: the browser shows a
// letter tile when the matching logo is not part of the build.
const idsFile = at('shared/icon-ids.generated.ts')
const idsText = `// Generated by scripts/gen-icons.mjs. Do not edit.\nexport const ICON_IDS: string[] = ${JSON.stringify(icons.map((o) => o.id))}\n`
const stale = writeGenerated(
  ROOT,
  [
    [at(PACK_DIR, 'pack.json'), `${JSON.stringify(pack, null, 2)}\n`],
    [idsFile, idsText],
  ],
  { check: CHECK },
)
// Single-colour files that no longer belong to the list are reported, never deleted.
const expected = new Set(icons.filter((i) => i.file.startsWith('si/')).map((i) => i.file.slice(3)))
const extra = fs.existsSync(siDir) ? fs.readdirSync(siDir).filter((f) => f.endsWith('.svg') && !expected.has(f)) : []
if (extra.length)
  console.error(`not in the list (remove by hand if unwanted): ${extra.map((f) => `si/${f}`).join(', ')}`)

console.log(
  `logos: ${icons.length} (full colour ${diFiles.length}, single colour ${icons.length - diFiles.length}); cleared ${pack.counts.cleared}, restricted ${pack.counts.restricted}, unresolved ${pack.counts.unresolved}`,
)
if (CHECK && (stale || extra.length)) process.exit(1)
