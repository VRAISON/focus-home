// Checks the links between the project's own Markdown pages.
//
//   node scripts/check-doc-links.mjs              every page (see SKIP below for what is left out)
//   node scripts/check-doc-links.mjs README.md docs/INSTALL.md
//
// For each relative link it checks that the file exists and, when the link names a heading
// ("docs/BACKUP.md#restore"), that the page has that heading. Links to other sites are not
// opened: this script contacts nothing. A picture under docs/images/ that does not exist yet is
// listed as a screenshot still to be made, not as an error (the release screenshots are made
// last, from made-up data); pass --strict-images to make those errors too.
//
// Exit code: 0 when every link is good, 1 otherwise.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** Folders and pages that are not the project's own writing, or are private working notes. */
const SKIP = [
  /^node_modules\//,
  /^dist\//,
  /^data\//,
  /^\.git\//,
  /^\.release\//,
  /^e2e\/(audit|screenshots|\.report|\.results)\//,
  /^docs\/legal\/licences\//,
  /^THIRD-PARTY-NOTICES\.md$/,
  /(^|\/)node_modules\//,
]
const PENDING_IMAGES = /^docs\/images\/[^/]+\.(png|jpg|webp|svg)$/

/** Every Markdown page of the project itself, as paths from the repository root. */
export function pages(dir = root, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    const rel = path.relative(root, full).split(path.sep).join('/')
    if (SKIP.some((re) => re.test(e.isDirectory() ? `${rel}/` : rel))) continue
    if (e.isDirectory()) pages(full, out)
    else if (e.name.endsWith('.md')) out.push(rel)
  }
  return out.sort()
}

/** The text without fenced code blocks and inline code, with line breaks kept so line numbers hold. */
function withoutCode(text) {
  let inFence = false
  return text
    .split('\n')
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) {
        inFence = !inFence
        return ''
      }
      return inFence ? '' : line.replace(/`[^`\n]*`/g, '')
    })
    .join('\n')
}

/** The anchor a heading gets on GitHub and in most Markdown viewers. */
export function slug(heading) {
  return heading
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[`*_~]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s/g, '-')
}

const anchorCache = new Map()
function anchorsOf(rel) {
  if (anchorCache.has(rel)) return anchorCache.get(rel)
  const seen = new Map()
  const out = new Set()
  let inFence = false
  for (const line of fs.readFileSync(path.join(root, rel), 'utf8').split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence
    if (inFence) continue
    const m = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line)
    if (m) {
      const base = slug(m[1])
      const n = seen.get(base) ?? 0
      seen.set(base, n + 1)
      out.add(n ? `${base}-${n}` : base)
    }
    for (const a of line.matchAll(/<a\s+(?:id|name)="([^"]+)"/g)) out.add(a[1])
  }
  anchorCache.set(rel, out)
  return out
}

/** Checks one page. Returns its broken links and the screenshots it waits for. */
export function checkPage(rel, { strictImages = false } = {}) {
  const problems = []
  const pending = []
  const text = withoutCode(fs.readFileSync(path.join(root, rel), 'utf8'))
  const lines = text.split('\n')
  lines.forEach((line, i) => {
    const targets = [
      ...[...line.matchAll(/!?\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)].map((m) => m[1]),
      ...[...line.matchAll(/^\s*\[[^\]]+\]:\s*<?(\S+?)>?(?:\s|$)/g)].map((m) => m[1]),
      ...[...line.matchAll(/<(?:img|a)\s[^>]*?(?:src|href)="([^"]+)"/g)].map((m) => m[1]),
    ]
    for (const target of targets) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//')) continue
      const [file, anchor] = target.split('#')
      let dest = rel
      if (file) {
        const decoded = decodeURIComponent(file)
        dest = path.posix.normalize(
          decoded.startsWith('/') ? decoded.slice(1) : path.posix.join(path.posix.dirname(rel), decoded),
        )
        if (dest.startsWith('..')) {
          problems.push({ rel, line: i + 1, target, why: 'points outside the repository' })
          continue
        }
        if (!fs.existsSync(path.join(root, dest))) {
          if (!strictImages && PENDING_IMAGES.test(dest)) pending.push({ rel, line: i + 1, target: dest })
          else problems.push({ rel, line: i + 1, target, why: 'no such file' })
          continue
        }
      }
      if (anchor && dest.endsWith('.md') && !anchorsOf(dest).has(decodeURIComponent(anchor).toLowerCase()))
        problems.push({ rel, line: i + 1, target, why: `no heading "#${anchor}" in ${dest}` })
    }
  })
  return { problems, pending }
}

const invoked = process.argv[1] ? path.resolve(process.argv[1]) : ''
if (invoked === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const strictImages = args.includes('--strict-images')
  const named = args.filter((a) => !a.startsWith('--'))
  const list = named.length ? named.map((f) => path.relative(root, path.resolve(f)).split(path.sep).join('/')) : pages()
  const problems = []
  const pending = []
  for (const rel of list) {
    if (!fs.existsSync(path.join(root, rel))) {
      problems.push({ rel, line: 0, target: rel, why: 'no such page' })
      continue
    }
    const r = checkPage(rel, { strictImages })
    problems.push(...r.problems)
    pending.push(...r.pending)
  }
  for (const p of problems) console.error(`${p.rel}:${p.line}  ${p.target}  (${p.why})`)
  const waiting = [...new Set(pending.map((p) => p.target))].sort()
  if (waiting.length)
    console.log(`Screenshots still to be made (${waiting.length}):\n${waiting.map((w) => `  ${w}`).join('\n')}`)
  console.log(`${list.length} pages checked, ${problems.length} broken link${problems.length === 1 ? '' : 's'}.`)
  process.exit(problems.length ? 1 : 0)
}
