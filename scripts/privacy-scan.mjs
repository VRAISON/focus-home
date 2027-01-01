// Pre-release privacy scan. Looks for kinds of data that must not be published and reports each
// finding by place and kind only. The matched text is never printed.
//
//   node scripts/privacy-scan.mjs                      scan tracked files, files git does not ignore,
//                                                      and the built output in dist/ when it exists
//   node scripts/privacy-scan.mjs --root <dir>         scan every file of a folder that is not a git
//                                                      checkout (for example an exported source tree)
//   node scripts/privacy-scan.mjs --image-tar <file>   also scan an image saved with "docker save" or a
//                                                      container filesystem saved with "docker export"
//   --image-only          with --image-tar: report on the image only. The source tree is still read,
//                         but only to learn which values its allow-list rules cover (see below).
//   --terms <file>        deny-list to use (default: .release/private-terms.txt, which git ignores)
//   --allow <file>        allow-list to use (default: scripts/privacy-allow.json)
//   --include-private     also scan what the public export leaves out (.release/ and .publicignore)
//   --report <file.md>    write the findings as a table (place and kind only)
//   --json <file>         write the findings as JSON
//   --hint                add a masked hint (first and last characters) to each finding, for the owner
//
// Kinds: email, private-domain, private-ip, local-path, private-key, certificate, jwt, key-prefix,
// url-credentials, high-entropy, database-file, backup-file, env-file, key-file, private-term,
// data-dir.
// Exit code: 0 nothing to fix, 1 findings that are not on the allow-list, 2 the scan could not run.
//
// Built files. A bundle (dist/**, mcp/dist/**, and /app/dist, /app/mcp/dist inside an image) repeats
// values from the source files it was built from. A value that a written rule allows in a source file
// is allowed in a bundle too, and listed as "inherited from <source file>". Anything else in a bundle
// is a finding like any other: a value with no allowed origin in the source still fails.
//
// Images. Files the project adds (/app and the other places in PROJECT_ZONE below) are scanned like
// source files; the allow-list applies to them under the path they have in the source tree
// (/app/dist/server/main.js is dist/server/main.js). Everything else came with the base image or is
// an installed third-party package: matches there are counted by kind and are not failures, except a
// word from the private deny-list, which fails wherever it is.
//
// The folder data/ holds the owner's own layout. This script never opens anything inside it; it only
// checks that git ignores it.
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import zlib from 'node:zlib'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const MAX_TEXT = 6 * 1024 * 1024 // larger files are checked by name and for deny-list terms only
const MAX_TERMS = 64 * 1024 * 1024

// --- small helpers shared with scripts/export-public.mjs ---------------------------------------------

/** Turns a path pattern ("docs/**", "*.db", "tests/fixtures/") into a test for repository paths. */
export function globToRegExp(glob) {
  let g = glob.trim()
  const anchored = g.startsWith('/')
  if (anchored) g = g.slice(1)
  const dir = g.endsWith('/')
  if (dir) g = g.slice(0, -1)
  let re = ''
  for (let i = 0; i < g.length; i++) {
    const c = g[i]
    if (c === '*' && g[i + 1] === '*') {
      if (g[i + 2] === '/') {
        re += '(?:.*/)?'
        i += 2
      } else {
        re += '.*'
        i += 1
      }
    } else if (c === '*') re += '[^/]*'
    else if (c === '?') re += '[^/]'
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  // Like .gitignore: a pattern without a slash matches at any depth.
  const prefix = anchored || g.includes('/') ? '^' : '^(?:.*/)?'
  return new RegExp(`${prefix}${re}${dir ? '(?:/.*)?$' : '(?:/.*)?$'}`)
}

/** Reads .publicignore: one pattern per line, "#" starts a comment. Returns a test for paths. */
export function loadPublicIgnore(root) {
  const file = path.join(root, '.publicignore')
  const patterns = fs.existsSync(file)
    ? fs
        .readFileSync(file, 'utf8')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('#'))
    : []
  const tests = ['.release/', ...patterns].map(globToRegExp)
  return (p) => tests.some((t) => t.test(p))
}

/** Files git tracks, and files it neither tracks nor ignores. Nothing under data/ is ever returned. */
export function gitFiles(root) {
  const list = (args) =>
    execFileSync('git', ['-C', root, 'ls-files', '-z', ...args], { maxBuffer: 256 * 1024 * 1024 })
      .toString('utf8')
      .split('\0')
      .filter(Boolean)
  return { tracked: list([]), untracked: list(['--others', '--exclude-standard']) }
}

const fingerprint = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 8)
const mask = (s) => (s.length <= 6 ? `${s[0]}…` : `${s.slice(0, 2)}…${s.slice(-2)} (${s.length})`)

function entropy(s) {
  const n = new Map()
  for (const ch of s) n.set(ch, (n.get(ch) ?? 0) + 1)
  let h = 0
  for (const c of n.values()) h -= (c / s.length) * Math.log2(c / s.length)
  return h
}

function ipToInt(ip) {
  const p = ip.split('.').map(Number)
  if (p.length !== 4 || p.some((x) => !(x >= 0 && x <= 255))) return null
  return ((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0
}
function inCidr(ip, cidr) {
  const [base, bits] = cidr.split('/')
  const a = ipToInt(ip)
  const b = ipToInt(base)
  if (a === null || b === null) return false
  const m = Number(bits) === 0 ? 0 : (~0 << (32 - Number(bits))) >>> 0
  return (a & m) >>> 0 === (b & m) >>> 0
}

// --- what counts as a finding ------------------------------------------------------------------------

const PRIVATE_NETS = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10', '169.254.0.0/16']
const PRIVATE_SUFFIX = 'lan|local|home|internal|intranet|corp|private|localdomain|home\\.arpa'
const KEY_PREFIXES = [
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bASIA[0-9A-Z]{16}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{40,}\b/g,
  /\bglpat-[A-Za-z0-9_-]{20,}\b/g,
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{24,}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bhv[sb]\.[A-Za-z0-9_-]{20,}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\bnpm_[A-Za-z0-9]{36}\b/g,
  /\bSG\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\b/g,
  /\b[spr]k_live_[A-Za-z0-9]{16,}\b/g,
  /\bptr_[A-Za-z0-9+/=]{30,}/g,
  /\bdop_v1_[a-f0-9]{40,}\b/g,
  /\btskey-[a-z]+-[A-Za-z0-9-]{16,}\b/g,
]
// A name that says "this is a secret", directly before the value: token: "...", API_KEY=..., Bearer ...
const SECRET_NAME =
  /(?:(?:pass(?:word|wd)?|secret|token|api[_-]?key|authorization|credentials?|private[_-]?key|access[_-]?key)["'`]?\s*[:=]\s*["'`]?|bearer\s+)$/i
const NOT_A_TLD = new Set(['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'css', 'js', 'ts', 'json', 'md', 'map', 'woff'])

function fileNameKinds(p) {
  const base = path.posix.basename(p).toLowerCase()
  const kinds = []
  if (/\.(db|sqlite3?|db-wal|db-shm|mdb)$/.test(base)) kinds.push('database-file')
  // An archive or dump, or a file named "backup" that is not source code or a document.
  const source = /\.(m?[jt]sx?|md|json|ya?ml|sh|txt|html|css)$/.test(base)
  if (
    /\.(bak|backup|dump|sql|sql\.gz|tgz|tar|tar\.gz|zip|7z)$/.test(base) ||
    (!source && /(^|[._-])backups?([._-]|$)/.test(base))
  )
    kinds.push('backup-file')
  if (/^\.env(\..+)?$/.test(base) && !/\.(example|sample|template)$/.test(base)) kinds.push('env-file')
  if (/\.(pem|key|p12|pfx|jks|kdbx)$/.test(base) || /^id_(rsa|dsa|ecdsa|ed25519)$/.test(base)) kinds.push('key-file')
  return kinds
}

/** Finds sensitive-looking text in one file's content. `only` limits the kinds that are looked for. */
function scanText(text, ctx, add) {
  const { allow, terms, only } = ctx
  const want = (kind) => !only || only.has(kind)
  const lower = terms.length ? text.toLowerCase() : ''
  if (want('private-term')) {
    for (const t of terms) {
      if (t.re) {
        for (const m of text.matchAll(t.re)) add('private-term', lineOf(text, m.index), m[0], `term #${t.n}`)
      } else {
        for (let i = lower.indexOf(t.text); i >= 0; i = lower.indexOf(t.text, i + t.text.length))
          add('private-term', lineOf(text, i), t.text, `term #${t.n}`)
      }
    }
  }
  if (only && only.size === 1 && only.has('private-term')) return
  const lines = text.split('\n')
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n]
    if (line.length < 6) continue
    const at = n + 1
    if (want('email') && line.includes('@')) {
      for (const m of line.matchAll(/[A-Za-z0-9._%+-]+@((?:[A-Za-z0-9-]+\.)+([A-Za-z]{2,}))/g)) {
        const domain = m[1].toLowerCase()
        if (NOT_A_TLD.has(m[2].toLowerCase()) || m[0].startsWith('git@')) continue
        if (allow.domains.some((d) => domain === d || domain.endsWith(`.${d}`))) continue
        add('email', at, m[0])
      }
    }
    if (want('private-ip') && /\d\.\d/.test(line)) {
      for (const m of line.matchAll(/(?<![\d.])(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})(?![\d.]*\d)(\/\d{1,2})?/g)) {
        const ip = m[1]
        if (!PRIVATE_NETS.some((c) => inCidr(ip, c))) continue
        // A network written as a range ("10.0.0.0/8") names the range, not a machine.
        if (m[2] && PRIVATE_NETS.includes(`${ip}${m[2]}`)) continue
        if (allow.networks.some((c) => inCidr(ip, c))) continue
        add('private-ip', at, ip)
      }
    }
    if (want('private-domain')) {
      const re = new RegExp(
        `(?:(://|@)((?:[a-z0-9-]+\\.)+(?:${PRIVATE_SUFFIX}))|(?<![\\w.-])((?:[a-z0-9-]+\\.){2,}(?:${PRIVATE_SUFFIX})))(?![\\w-]|\\.[a-z]|\\s*[(=])`,
        'gi',
      )
      for (const m of line.matchAll(re)) {
        // Outside an address, a name with capitals is code (settings.leftOut.private), not a host.
        if (m[3] && /[A-Z]/.test(m[3])) continue
        const host = (m[2] ?? m[3]).toLowerCase()
        if (allow.domains.some((d) => host === d || host.endsWith(`.${d}`))) continue
        add('private-domain', at, host)
      }
    }
    if (want('local-path')) {
      for (const m of line.matchAll(
        /(?:\/(Users|home|mnt)\/([A-Za-z0-9._-]+)|[A-Za-z]:\\(Users)\\([A-Za-z0-9._-]+))/g,
      )) {
        const name = (m[2] ?? m[4]).toLowerCase()
        if (allow.pathNames.includes(name)) continue
        add('local-path', at, m[0])
      }
    }
    if (want('private-key') && line.includes('-----BEGIN')) {
      for (const m of line.matchAll(/-----BEGIN ([A-Z0-9 ]*)-----/g)) {
        // The fingerprint takes in the start of the key or certificate itself, without the layout
        // around it, so that the same block has the same fingerprint in a source file and in a bundle.
        const body = (line.slice(m.index + m[0].length) + (lines[n + 1] ?? ''))
          .replace(/[^A-Za-z0-9+/=]/g, '')
          .slice(0, 48)
        if (/PRIVATE KEY/.test(m[1])) add('private-key', at, m[0] + body)
        else if (/CERTIFICATE/.test(m[1])) add('certificate', at, m[0] + body)
      }
    }
    if (want('jwt') && line.includes('eyJ')) {
      for (const m of line.matchAll(/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g))
        add('jwt', at, m[0])
    }
    if (want('key-prefix')) {
      for (const re of KEY_PREFIXES) for (const m of line.matchAll(re)) add('key-prefix', at, m[0])
    }
    if (want('url-credentials') && line.includes('://')) {
      for (const m of line.matchAll(/[a-z][a-z0-9+.-]*:\/\/[^\s/:@'"`<>]+:([^\s/@'"`<>]{3,})@[^\s/'"`<>]+/gi)) {
        if (/^(\$\{?[A-Za-z_]|<|%|\*+$|x+$|password$|pass$|secret$|changeme$)/i.test(m[1])) continue
        add('url-credentials', at, m[0])
      }
    }
    if (want('high-entropy')) {
      for (const m of line.matchAll(/[A-Za-z0-9+/_-]{24,}={0,2}/g)) {
        const s = m[0]
        // Too long to be a key: embedded images and the like.
        if (s.length > 512) continue
        const before = line.slice(Math.max(0, m.index - 48), m.index)
        if (/(sha(1|256|384|512)|integrity|digest|checksum|hash|blob|commit)\W{0,6}$/i.test(before)) continue
        if (/base64,$/.test(before)) continue
        // An alphabet constant ("ABC…xyz0123…"), not a key.
        if (/abcdefghij|ABCDEFGHIJ|0123456789/.test(s)) continue
        const hex = /^[0-9a-fA-F]+$/.test(s)
        const keyed = SECRET_NAME.test(before)
        // Part of an address or a file path, not a key.
        if (!keyed && (/[a-z][a-z0-9+.-]*:\/\/\S*$/i.test(before) || (s.match(/\//g)?.length ?? 0) >= 2)) continue
        const mixed = /[a-z]/.test(s) && /[A-Z]/.test(s) && /\d/.test(s)
        const h = entropy(s)
        // Either it sits right after a word like "token" or "secret", or it is long and looks random.
        if (keyed ? h >= (hex ? 3 : 3.6) : !hex && mixed && s.length >= 40 && h >= 4.7 && !ctx.minified) {
          add('high-entropy', at, s)
        }
      }
    }
  }
}

function lineOf(text, index) {
  let n = 1
  for (let i = text.indexOf('\n'); i >= 0 && i < index; i = text.indexOf('\n', i + 1)) n++
  return n
}

// --- allow-list and deny-list ------------------------------------------------------------------------

function loadAllow(file) {
  const empty = { domains: [], networks: [], pathNames: [], entries: [] }
  if (!file || !fs.existsSync(file)) return empty
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  const need = (list, key, what) =>
    (list ?? []).map((e) => {
      if (!e[key] || !e.reason) throw new Error(`${file}: every ${what} needs "${key}" and a "reason"`)
      return e
    })
  return {
    domains: need(raw.domains, 'suffix', 'allowed domain').map((e) => e.suffix.toLowerCase()),
    networks: need(raw.networks, 'cidr', 'allowed network').map((e) => e.cidr),
    pathNames: need(raw.pathNames, 'name', 'allowed path name').map((e) => e.name.toLowerCase()),
    entries: need(raw.entries, 'path', 'entry').map((e) => {
      if (!e.kind) throw new Error(`${file}: the entry for ${e.path} needs a "kind"`)
      return { ...e, test: globToRegExp(e.path), kinds: [].concat(e.kind), used: 0 }
    }),
  }
}

function loadTerms(file) {
  if (!file || !fs.existsSync(file)) return null
  let n = 0
  return fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => {
      n++
      if (l.startsWith('re:')) return { n, re: new RegExp(l.slice(3), 'gi') }
      return { n, text: l.toLowerCase() }
    })
    .filter((t) => t.re || t.text.length >= 3)
}

// --- scanning ----------------------------------------------------------------------------------------

/** Built files: they repeat values from the source files they were made from. */
const BUNDLE = /^(dist|mcp\/dist)\//
/** Files the project adds to a container image. Everything else came with the base image. */
const PROJECT_ZONE = /^(app|data|home|root|tmp|srv|mnt)(\/|$)|^usr\/local\/bin\/focus-/
/** Third-party packages installed into the image: public files the project did not write. */
const IMAGE_PACKAGES = /(^|\/)node_modules\//
/** Where the image build puts files of the source tree (see the Dockerfile). */
const IMAGE_PLACES = [
  [/^app\/dist\//, 'dist/'],
  [/^app\/mcp\/dist\//, 'mcp/dist/'],
  [/^app\/legal\/THIRD-PARTY-NOTICES\.md$/, 'THIRD-PARTY-NOTICES.md'],
  [/^app\/legal\//, 'docs/legal/'],
]
/** The path a file in an image has in the source tree, or its path in the image when it has none. */
export function sourcePathInImage(p) {
  for (const [from, to] of IMAGE_PLACES) if (from.test(p)) return p.replace(from, to)
  return p
}

function makeScan({ allow, terms }) {
  const findings = []
  const allowed = []
  // "kind:fingerprint" of every value a rule allowed in a source file, with the first file it was in.
  const origins = new Map()
  const base = { files: 0, matches: 0, byKind: {} }
  let quiet = false
  /**
   * Notes one match. `as` is the path the allow-list sees (for an image file: its source-tree path),
   * `zone` is "own" or "base".
   */
  const record = (place, kind, line, match, note, { as = place, zone = 'own' } = {}) => {
    const f = { path: place, line, kind, fp: fingerprint(match), note: note ?? null, hint: mask(match) }
    if (zone === 'base' && kind !== 'private-term') {
      base.matches++
      base.byKind[kind] = (base.byKind[kind] ?? 0) + 1
      return
    }
    const bundle = BUNDLE.test(as)
    const rule = allow.entries.find(
      (e) => e.kinds.includes(kind) && e.test.test(as) && (!e.fingerprints || e.fingerprints.includes(f.fp)),
    )
    if (rule) {
      rule.used++
      if (!bundle && zone === 'own' && !origins.has(`${kind}:${f.fp}`)) origins.set(`${kind}:${f.fp}`, as)
      if (!quiet) allowed.push(f)
      return
    }
    const origin = bundle ? origins.get(`${kind}:${f.fp}`) : undefined
    if (origin) {
      if (!quiet) allowed.push({ ...f, inherited: origin, note: `allowed, inherited from ${origin}` })
      return
    }
    if (!quiet) findings.push(f)
  }
  /** Scans one file given its display path and a way to read it. */
  const file = (place, size, read, { zone = 'own', as = place } = {}) => {
    const where = { as, zone }
    if (zone === 'base') base.files++
    const lowerPlace = as.toLowerCase()
    for (const t of terms ?? []) {
      if (t.re ? new RegExp(t.re.source, 'i').test(as) : lowerPlace.includes(t.text))
        record(place, 'private-term', 0, as, `term #${t.n} in the file name`, where)
    }
    for (const kind of fileNameKinds(as)) record(place, kind, 0, as, null, where)
    if (size === 0 || size > MAX_TERMS) return
    const buf = read()
    const binary = buf.subarray(0, 8192).includes(0)
    if (buf.subarray(0, 16).toString('latin1') === 'SQLite format 3\0')
      record(place, 'database-file', 0, as, 'content is an SQLite database', where)
    const termsOnly = binary || size > MAX_TEXT
    if (termsOnly && !terms?.length) return
    const text = buf.toString(binary ? 'latin1' : 'utf8')
    const minified = /\.(js|css|mjs|map)$/.test(as) && text.length / (text.split('\n').length || 1) > 2000
    scanText(
      text,
      { allow, terms: terms ?? [], only: termsOnly ? new Set(['private-term']) : null, minified },
      (kind, line, match, note) => record(place, kind, line, match, note, where),
    )
  }
  return {
    findings,
    allowed,
    base,
    file,
    /** While quiet, matches are not reported; allowed values in source files are still learned. */
    setQuiet: (q) => {
      quiet = q
    },
  }
}

function walk(dir, rel = '') {
  const out = []
  for (const e of fs
    .readdirSync(path.join(dir, rel), { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const r = rel ? `${rel}/${e.name}` : e.name
    if (e.isDirectory()) {
      if (e.name === '.git' || e.name === 'node_modules') continue
      // Never look inside the owner's data folder; its presence is reported as a finding instead.
      if (!rel && e.name === 'data') {
        out.push('data')
        continue
      }
      out.push(...walk(dir, r))
    } else if (e.isFile()) out.push(r)
  }
  return out
}

// A tar reader that is enough for "docker save" and "docker export" archives.
function* tarEntries(fd) {
  const header = Buffer.alloc(512)
  let pos = 0
  let longName = null
  let pax = {}
  const str = (from, len) => {
    const end = header.indexOf(0, from)
    return header.toString('utf8', from, end < 0 || end > from + len ? from + len : end)
  }
  for (;;) {
    if (fs.readSync(fd, header, 0, 512, pos) < 512) return
    pos += 512
    if (header.every((b) => b === 0)) return
    let size = header[124] & 0x80 ? Number(header.readBigUInt64BE(128)) : parseInt(str(124, 12).trim() || '0', 8)
    const type = String.fromCharCode(header[156] || 48)
    const start = pos
    if (type === 'L' || type === 'x' || type === 'g') {
      const data = Buffer.alloc(size)
      fs.readSync(fd, data, 0, size, start)
      pos += Math.ceil(size / 512) * 512
      if (type === 'L') longName = data.toString('utf8').replace(/\0+$/, '')
      else if (type === 'x') {
        for (const m of data.toString('utf8').matchAll(/\d+ ([^=]+)=([^\n]*)\n/g)) pax[m[1]] = m[2]
      }
      continue
    }
    if (pax.size) size = Number(pax.size)
    const prefix = str(257, 5) === 'ustar' ? str(345, 155) : ''
    const name = pax.path ?? longName ?? (prefix ? `${prefix}/${str(0, 100)}` : str(0, 100))
    pos += Math.ceil(size / 512) * 512
    longName = null
    pax = {}
    yield { name: name.replace(/^\.\//, ''), size, type, start }
  }
}

async function scanTar(tarPath, label, scan, stats, depth = 0) {
  const fd = fs.openSync(tarPath, 'r')
  try {
    for (const e of tarEntries(fd)) {
      if (e.type !== '0' && e.type !== '\0' && e.type !== '7') continue
      const read = (len = e.size) => {
        const b = Buffer.alloc(Math.min(len, e.size))
        fs.readSync(fd, b, 0, b.length, e.start)
        return b
      }
      const head = read(512)
      const gz = head[0] === 0x1f && head[1] === 0x8b
      const innerTar = head.length >= 263 && head.toString('latin1', 257, 262) === 'ustar'
      const layerLike =
        depth === 0 && (/(^|\/)layer\.tar$/.test(e.name) || /^blobs\/sha256\/[0-9a-f]{64}$/.test(e.name))
      if (layerLike && (gz || innerTar)) {
        // A layer of the image: unpack it next to the system's temporary files and look inside.
        const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'privacy-scan-')), 'layer.tar')
        try {
          const src = fs.createReadStream(tarPath, { start: e.start, end: e.start + e.size - 1 })
          if (gz) await pipeline(src, zlib.createGunzip(), fs.createWriteStream(tmp))
          else await pipeline(src, fs.createWriteStream(tmp))
          stats.layers++
          await scanTar(tmp, `${label}${path.posix.basename(e.name).slice(0, 12)}:`, scan, stats, depth + 1)
        } finally {
          fs.rmSync(path.dirname(tmp), { recursive: true, force: true })
        }
        continue
      }
      stats.image++
      // The description of a saved image (its settings, build steps and labels) is the project's own.
      const about =
        depth === 0 &&
        /^(manifest\.json|index\.json|oci-layout|repositories|blobs\/sha256\/[0-9a-f]{64}|[0-9a-f]{64}(\.json|\/json))$/.test(
          e.name,
        )
      const ours = about || (PROJECT_ZONE.test(e.name) && !IMAGE_PACKAGES.test(e.name))
      scan.file(`${label}${e.name}`, e.size, () => read(), {
        zone: ours ? 'own' : 'base',
        as: ours ? sourcePathInImage(e.name) : e.name,
      })
    }
  } finally {
    fs.closeSync(fd)
  }
}

export async function runScan(opts) {
  const root = path.resolve(opts.root ?? path.join(HERE, '..'))
  const allow = loadAllow(opts.allow ?? path.join(HERE, 'privacy-allow.json'))
  const termsFile = opts.terms ?? path.join(root, '.release/private-terms.txt')
  const terms = loadTerms(termsFile)
  const scan = makeScan({ allow, terms })
  const stats = { tracked: 0, untracked: 0, built: 0, image: 0, layers: 0, private: 0, terms: terms?.length ?? null }
  const isPrivate = opts.includePrivate ? () => false : loadPublicIgnore(root)
  const isGit = !opts.plain && fs.existsSync(path.join(root, '.git'))

  // With --image-only the source tree is read only to learn what its rules allow.
  const imageOnly = !!opts.imageOnly && (opts.imageTars ?? []).length > 0
  scan.setQuiet(imageOnly)
  const one = (rel, bucket) => {
    // The owner's data folder is never opened. Finding it among the files to publish is itself a finding.
    if (rel === 'data' || rel.startsWith('data/')) {
      if (imageOnly) return
      scan.findings.push({
        path: rel,
        line: 0,
        kind: 'data-dir',
        fp: fingerprint(rel),
        note: 'a file under data/ would be published',
        hint: '',
      })
      return
    }
    if (isPrivate(rel)) {
      stats.private++
      return
    }
    const abs = path.join(root, rel)
    let st
    try {
      st = fs.lstatSync(abs)
    } catch {
      return // removed while scanning (other work is going on in this checkout)
    }
    if (!st.isFile()) return
    stats[bucket]++
    scan.file(rel, st.size, () => fs.readFileSync(abs))
  }

  if (isGit) {
    const { tracked, untracked } = gitFiles(root)
    for (const f of tracked) one(f, 'tracked')
    for (const f of untracked) one(f, 'untracked')
    try {
      execFileSync('git', ['-C', root, 'check-ignore', '-q', 'data'], { stdio: 'ignore' })
    } catch {
      if (!imageOnly)
        scan.findings.push({
          path: 'data',
          line: 0,
          kind: 'data-dir',
          fp: fingerprint('data'),
          note: 'git does not ignore data/',
          hint: '',
        })
    }
    // Built files come last, so that every source file has been seen before a bundle repeats its values.
    const done = new Set([...tracked, ...untracked])
    for (const dir of ['dist', 'mcp/dist']) {
      if (!fs.existsSync(path.join(root, dir))) continue
      for (const f of walk(path.join(root, dir))) if (!done.has(`${dir}/${f}`)) one(`${dir}/${f}`, 'built')
    }
  } else {
    const all = walk(root)
    for (const f of all.filter((f) => !BUNDLE.test(f))) one(f, 'tracked')
    for (const f of all.filter((f) => BUNDLE.test(f))) one(f, 'built')
  }
  scan.setQuiet(false)
  for (const tar of opts.imageTars ?? []) await scanTar(path.resolve(tar), `image:${path.basename(tar)}:`, scan, stats)

  const order = (a, b) => (a.path === b.path ? a.line - b.line : a.path < b.path ? -1 : 1)
  return {
    root,
    stats,
    termsFile: terms ? termsFile : null,
    imageOnly,
    findings: scan.findings.sort(order),
    allowed: scan.allowed.sort(order),
    // Matches in files that came with a base image or an installed package: counted, not failures.
    base: scan.base,
    unusedRules: allow.entries.filter((e) => !e.used).map((e) => `${e.path} [${e.kinds.join(', ')}]`),
  }
}

export function reportMarkdown(result) {
  const byKind = new Map()
  for (const f of result.findings) byKind.set(f.kind, (byKind.get(f.kind) ?? 0) + 1)
  const out = [
    '# Privacy scan findings',
    '',
    'Written by `node scripts/privacy-scan.mjs --report`. Place and kind only; the matched text is never shown.',
    'The fingerprint lets you tell equal values apart and allow-list one value in `scripts/privacy-allow.json`.',
    '',
    `Files scanned: ${result.stats.tracked} tracked, ${result.stats.untracked} not tracked, ${result.stats.built} built, ${result.stats.image} in images.`,
    `Deny-list: ${result.termsFile ? `${result.stats.terms} terms` : 'NOT LOADED (the private-term check did not run)'}.`,
    `Findings: ${result.findings.length}. Allowed by a written rule: ${result.allowed.length}.`,
    '',
  ]
  if (byKind.size) {
    out.push('| Kind | Findings |', '|---|---|')
    for (const [k, n] of [...byKind].sort()) out.push(`| ${k} | ${n} |`)
    out.push('', '| Place | Kind | Fingerprint | Note |', '|---|---|---|---|')
    for (const f of result.findings) {
      out.push(`| \`${f.path}${f.line ? `:${f.line}` : ''}\` | ${f.kind} | ${f.fp} | ${f.note ?? ''} |`)
    }
    out.push('')
  }
  return out.join('\n')
}

async function main() {
  const argv = process.argv.slice(2)
  const opts = { imageTars: [] }
  const value = (i) => {
    if (argv[i + 1] === undefined) throw new Error(`${argv[i]} needs a value`)
    return argv[i + 1]
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--image-tar') opts.imageTars.push(value(i++))
    else if (a === '--root') {
      opts.root = value(i++)
      opts.plain = true
    } else if (a === '--terms') opts.terms = value(i++)
    else if (a === '--allow') opts.allow = value(i++)
    else if (a === '--report') opts.report = value(i++)
    else if (a === '--json') opts.json = value(i++)
    else if (a === '--include-private') opts.includePrivate = true
    else if (a === '--image-only') opts.imageOnly = true
    else if (a === '--hint') opts.hint = true
    else throw new Error(`unknown option ${a}`)
  }
  const result = await runScan(opts)
  const { stats, findings, allowed } = result
  console.log(
    `privacy scan: ${stats.tracked} tracked, ${stats.untracked} not tracked, ${stats.built} built${stats.image ? `, ${stats.image} image files in ${stats.layers} layers` : ''}; ${stats.private} private files left out`,
  )
  if (!result.termsFile) console.log('warning: no deny-list was loaded, so the private-term check did not run')
  else console.log(`deny-list: ${stats.terms} terms`)
  if (findings.length) {
    console.log(`\nFINDINGS: ${findings.length}`)
    const w = Math.min(70, Math.max(...findings.map((f) => f.path.length + 6)))
    for (const f of findings) {
      const place = `${f.path}${f.line ? `:${f.line}` : ''}`
      console.log(
        `  ${place.padEnd(w)}  ${f.kind.padEnd(16)} ${f.fp}${f.note ? `  ${f.note}` : ''}${opts.hint && f.hint ? `  ${f.hint}` : ''}`,
      )
    }
  }
  const inherited = allowed.filter((f) => f.inherited).length
  console.log(
    `\nfindings: ${findings.length}; allowed by a written rule: ${allowed.length - inherited}; allowed in built files because the source file is allowed: ${inherited}`,
  )
  if (stats.image) {
    const kinds = Object.entries(result.base.byKind)
      .sort()
      .map(([k, n]) => `${k} ${n}`)
      .join(', ')
    console.log(
      `base image and installed packages: ${result.base.files} files, ${result.base.matches} matches counted, not failures${kinds ? ` (${kinds})` : ''}`,
    )
  }
  if (!result.imageOnly)
    for (const r of result.unusedRules) console.log(`note: allow-list rule no longer matches anything: ${r}`)
  if (opts.report) fs.writeFileSync(opts.report, reportMarkdown(result))
  if (opts.json) {
    const strip = ({ hint, ...f }) => f
    fs.writeFileSync(
      opts.json,
      `${JSON.stringify({ stats, findings: findings.map(strip), allowed: allowed.map(strip), base: result.base }, null, 1)}\n`,
    )
  }
  process.exit(findings.length ? 1 : 0)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(`privacy scan could not run: ${err.message}`)
    process.exit(2)
  })
}
