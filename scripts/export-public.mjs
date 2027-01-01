// Produces the public source tree from this private repository, into a new folder. Nothing is changed
// in place and no git history is carried over.
//
//   node scripts/export-public.mjs --out <folder> [--logos full|cleared|none] [--with-untracked]
//
//   --out <folder>     where to write; it must not exist yet or be empty, and must be outside this
//                      checkout (the ignored folder .release/out/ is the one exception)
//   --logos <mode>     which part of the brand logo pack to include (default: cleared)
//                        full     every logo
//                        cleared  only logos with the review status "cleared"
//                        none     no logos; the folder assets/logo-pack is left out
//   --with-untracked   also take files that git neither tracks nor ignores. For rehearsals before a
//                      commit; a real release is made from committed files only.
//   --terms <file>     deny-list for the privacy scan (default: .release/private-terms.txt)
//
// What is copied: the files git tracks, as they are on disk, except .release/, anything matched by
// .publicignore, and anything under data/ (finding a tracked file there stops the export).
// Afterwards the asset inventory is rewritten inside the export to match the logos it holds, the
// privacy scan runs on the result, and a manifest with a checksum for every file is written next to
// the folder (<folder>.manifest.json).
// Exit code: 0 ready for review, 1 the privacy scan found something, 2 the export could not be made.
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { DEFAULT_MODE, inMode, PACK_DIR, parseMode } from './logo-pack.mjs'
import { gitFiles, loadPublicIgnore, runScan } from './privacy-scan.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex')

function parseArgs(argv) {
  const opts = { logos: DEFAULT_MODE, withUntracked: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const value = () => {
      if (argv[i + 1] === undefined) throw new Error(`${a} needs a value`)
      return argv[++i]
    }
    if (a === '--out') opts.out = value()
    else if (a === '--logos') opts.logos = parseMode(value())
    else if (a === '--terms') opts.terms = value()
    else if (a === '--with-untracked') opts.withUntracked = true
    else throw new Error(`unknown option ${a}`)
  }
  if (!opts.out) throw new Error('say where to write the export: --out <folder>')
  return opts
}

function checkTarget(out) {
  const rel = path.relative(ROOT, out)
  const inside = !rel.startsWith('..') && !path.isAbsolute(rel)
  if (rel === '') throw new Error('the export cannot be written over the repository itself')
  if (inside && !rel.split(path.sep).join('/').startsWith('.release/out/'))
    throw new Error('write the export outside this checkout (or under .release/out/, which git ignores)')
  if (fs.existsSync(out) && fs.readdirSync(out).length) throw new Error(`${out} is not empty`)
}

export async function exportPublic(opts) {
  const out = path.resolve(opts.out)
  checkTarget(out)
  const { tracked, untracked } = gitFiles(ROOT)
  const isPrivate = loadPublicIgnore(ROOT)
  const packPrefix = `${PACK_DIR}/`
  const pack = fs.existsSync(path.join(ROOT, PACK_DIR, 'pack.json'))
    ? JSON.parse(fs.readFileSync(path.join(ROOT, PACK_DIR, 'pack.json'), 'utf8'))
    : null
  const keepLogo = new Map((pack?.icons ?? []).map((i) => [`${packPrefix}${i.file}`, inMode(i.status, opts.logos)]))

  const left = { private: 0, logos: 0, other: [] }
  const files = []
  for (const rel of [...tracked, ...(opts.withUntracked ? untracked : [])].sort()) {
    if (rel === 'data' || rel.startsWith('data/'))
      throw new Error('a file under data/ is tracked by git; the export stops here. Remove it from git first.')
    if (isPrivate(rel)) {
      left.private++
      continue
    }
    if (rel.startsWith(packPrefix)) {
      // The pack goes in whole, in part, or not at all. A file the manifest does not know is left out.
      const known = keepLogo.get(rel)
      const isManifest = rel === `${packPrefix}pack.json`
      const isReadme = rel === `${packPrefix}README.md`
      if (opts.logos === 'none' || !pack || (!isManifest && !isReadme && !known)) {
        left.logos++
        continue
      }
    }
    const abs = path.join(ROOT, rel)
    let st
    try {
      st = fs.lstatSync(abs)
    } catch {
      left.other.push(`${rel} (tracked but not on disk)`)
      continue
    }
    if (!st.isFile()) {
      left.other.push(`${rel} (not a regular file)`)
      continue
    }
    files.push({ rel, abs, mode: st.mode })
  }

  fs.mkdirSync(out, { recursive: true })
  for (const f of files) {
    const to = path.join(out, f.rel)
    fs.mkdirSync(path.dirname(to), { recursive: true })
    if (f.rel === `${packPrefix}pack.json` && opts.logos !== 'full') {
      // The manifest that is published lists only the logos that are published with it.
      const icons = pack.icons.filter((i) => inMode(i.status, opts.logos))
      const count = (s) => icons.filter((i) => i.status === s).length
      const slim = {
        ...pack,
        about: `${pack.about} This copy holds only the logos with the status "cleared".`,
        // Tells scripts/gen-icons.mjs that this is a part of the pack: the review is kept where the whole pack is.
        partial: opts.logos,
        counts: {
          total: icons.length,
          cleared: count('cleared'),
          restricted: count('restricted'),
          unresolved: count('unresolved'),
        },
        icons,
      }
      fs.writeFileSync(to, `${JSON.stringify(slim, null, 2)}\n`)
    } else fs.copyFileSync(f.abs, to)
    fs.chmodSync(to, f.mode & 0o111 ? 0o755 : 0o644)
  }

  // Rewrite the inventory and the notices inside the export so that they describe exactly the logos
  // that are there. The notices need the installed packages, which only this checkout has.
  const run = (args, cwd) => execFileSync(process.execPath, args, { cwd, stdio: 'ignore' })
  const regenerated = []
  if (fs.existsSync(path.join(out, 'scripts/gen-assets.mjs')) && fs.existsSync(path.join(out, 'package-lock.json'))) {
    run([path.join(out, 'scripts/gen-assets.mjs')], out)
    regenerated.push('docs/legal/assets.json', 'docs/legal/ASSETS.md')
    if (fs.existsSync(path.join(out, 'THIRD-PARTY-NOTICES.md')) && fs.existsSync(path.join(ROOT, 'node_modules'))) {
      run(
        [
          path.join(ROOT, 'scripts/gen-notices.mjs'),
          '--assets',
          path.join(out, 'docs/legal/assets.json'),
          '--out',
          path.join(out, 'THIRD-PARTY-NOTICES.md'),
        ],
        ROOT,
      )
      regenerated.push('THIRD-PARTY-NOTICES.md')
    }
    // Lay the rewritten files out with the project's formatter, so the export passes its own format check.
    const biome = path.join(ROOT, 'node_modules/@biomejs/biome/bin/biome')
    if (fs.existsSync(biome) && fs.existsSync(path.join(out, 'biome.json'))) {
      try {
        run([biome, 'format', '--write', ...regenerated], out)
      } catch {
        // The files are complete either way.
      }
    }
  }
  const scan = await runScan({
    root: out,
    plain: true,
    terms: opts.terms ?? path.join(ROOT, '.release/private-terms.txt'),
    allow: path.join(ROOT, 'scripts/privacy-allow.json'),
  })

  const list = []
  const walk = (dir, rel = '') => {
    for (const e of fs
      .readdirSync(path.join(dir, rel), { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const r = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) walk(dir, r)
      else {
        const buf = fs.readFileSync(path.join(dir, r))
        list.push({ path: r, bytes: buf.length, sha256: sha256(buf) })
      }
    }
  }
  walk(out)
  let sourceCommit = null
  let sourceClean = false
  try {
    sourceCommit = execFileSync('git', ['-C', ROOT, 'rev-parse', 'HEAD'], { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim()
    sourceClean =
      execFileSync('git', ['-C', ROOT, 'status', '--porcelain'], { stdio: ['ignore', 'pipe', 'ignore'] })
        .toString()
        .trim() === ''
  } catch {
    /* not a git checkout */
  }
  const manifest = {
    schema: 1,
    about:
      'Contents of a FOCUS Home public source export. Private record: it names the private commit it was made from.',
    sourceCommit,
    sourceClean,
    withUntracked: opts.withUntracked,
    logos: opts.logos,
    logoFiles: list.filter((f) => f.path.startsWith(packPrefix) && f.path.endsWith('.svg')).length,
    leftOut: { private: left.private, logos: left.logos, other: left.other },
    regenerated,
    privacyScan: {
      passed: scan.findings.length === 0,
      findings: scan.findings.length,
      allowed: scan.allowed.length,
      denyListTerms: scan.stats.terms,
      filesScanned: scan.stats.tracked + scan.stats.built,
    },
    files: list.length,
    bytes: list.reduce((n, f) => n + f.bytes, 0),
    // One checksum for the whole tree: the SHA-256 of the "checksum  path" lines below, in order.
    treeSha256: sha256(list.map((f) => `${f.sha256}  ${f.path}\n`).join('')),
    fileList: list,
  }
  const manifestFile = `${out.replace(/[\\/]+$/, '')}.manifest.json`
  fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 1)}\n`)
  return {
    out,
    manifestFile,
    manifest,
    scan,
    untrackedLeft: opts.withUntracked ? 0 : untracked.filter((f) => !isPrivate(f)).length,
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  const { out, manifestFile, manifest, scan, untrackedLeft } = await exportPublic(opts)
  console.log(`export: ${manifest.files} files, ${(manifest.bytes / 1024).toFixed(0)} KB -> ${out}`)
  console.log(
    `logos: ${manifest.logos} (${manifest.logoFiles} files); left out: ${manifest.leftOut.private} private, ${manifest.leftOut.logos} logo files`,
  )
  for (const o of manifest.leftOut.other) console.log(`skipped: ${o}`)
  if (untrackedLeft)
    console.log(
      `note: ${untrackedLeft} files are not tracked by git and were not exported (use --with-untracked for a rehearsal)`,
    )
  if (!manifest.sourceClean)
    console.log('note: the checkout has uncommitted changes; a release export should come from a clean commit')
  if (scan.stats.terms === null) console.log('warning: no deny-list was loaded, so the private-term check did not run')
  console.log(`manifest: ${manifestFile} (tree ${manifest.treeSha256.slice(0, 16)}…)`)
  if (scan.findings.length) {
    console.log(`\nprivacy scan: ${scan.findings.length} findings. NOT READY TO PUBLISH.`)
    for (const f of scan.findings.slice(0, 200))
      console.log(`  ${f.path}${f.line ? `:${f.line}` : ''}  ${f.kind}  ${f.fp}${f.note ? `  ${f.note}` : ''}`)
    process.exit(1)
  }
  console.log(`privacy scan: clean (${scan.allowed.length} allowed by a written rule)`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(`export failed: ${err.message}`)
    process.exit(2)
  })
}
