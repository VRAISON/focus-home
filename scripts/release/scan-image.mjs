// Privacy scan of a container image. A thin front for `scripts/privacy-scan.mjs --image-tar --image-only`,
// which holds the rules; this file only prints the result the way the release checks read it.
//
//   docker save <image> -o image.tar
//   node scripts/release/scan-image.mjs image.tar [--terms <deny-list>] [--json <file>]
//
// What the scanner does with an image (see the notes at the top of scripts/privacy-scan.mjs):
//   1. Files this project adds (/app, /data, the focus-admin and focus-mcp commands, home and temp
//      folders, and the image's own description) are scanned like source files. The allow-list applies
//      under the path a file has in the source tree (/app/dist/server/main.js is dist/server/main.js),
//      and a value that a rule allows in a source file is allowed where a built file repeats it.
//   2. Everything else is the operating system and Node from the pinned base image, or an installed
//      third-party package. Matches there are counted by kind and are not failures, with one
//      exception: a word from the private deny-list fails wherever it is found.
//
// Fails (exit 1) when anything is found in the files this project adds, or a deny-list word is
// anywhere in the image. Exit 2: the scan could not run. Findings are reported by place and kind
// only, never by content.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runScan } from '../privacy-scan.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const argv = process.argv.slice(2)
const take = (name) => {
  const i = argv.indexOf(name)
  if (i < 0) return undefined
  const [, v] = argv.splice(i, 2)
  return v
}
const termsArg = take('--terms')
const jsonOut = take('--json')
const [tar] = argv
if (!tar || !fs.existsSync(tar)) {
  console.error('usage: scan-image.mjs <image.tar from "docker save"> [--terms <file>] [--json <file>]')
  process.exit(2)
}

try {
  const defaultTerms = path.join(ROOT, '.release/private-terms.txt')
  const terms = termsArg ?? (fs.existsSync(defaultTerms) ? defaultTerms : undefined)
  // The source tree is read as well, but only so that the scanner learns which values its rules allow.
  const result = await runScan({ root: ROOT, imageTars: [tar], imageOnly: true, terms })
  const inImage = (f) => f.path.split(':').slice(3).join(':')
  const denied = result.findings.filter((f) => f.kind === 'private-term')
  const ours = result.findings.filter((f) => f.kind !== 'private-term')
  const byKind = (counts) =>
    Object.entries(counts)
      .sort()
      .map(([k, n]) => `${k} ${n}`)
      .join(', ')
  const tally = (list) => {
    const m = {}
    for (const f of list) m[f.kind] = (m[f.kind] ?? 0) + 1
    return byKind(m)
  }
  const inherited = result.allowed.filter((f) => f.inherited).length

  console.log(`image scan: ${result.stats.image} files in ${result.stats.layers} layers`)
  console.log(
    result.stats.terms === null
      ? 'deny-list: NOT LOADED, so the private-word check did not run (give --terms <file>)'
      : `deny-list: ${result.stats.terms} terms`,
  )
  console.log(`files this project adds: ${ours.length} findings${ours.length ? ` (${tally(ours)})` : ''}`)
  for (const f of ours)
    console.log(`  ${inImage(f)}${f.line ? `:${f.line}` : ''}  ${f.kind}  ${f.fp}${f.note ? `  ${f.note}` : ''}`)
  console.log(
    `allowed by a written rule: ${result.allowed.length - inherited}; allowed in built files because the source file is allowed: ${inherited}`,
  )
  console.log(
    `base image files and installed packages (not written by this project): ${result.base.matches} matches in ${result.base.files} files, not failures${result.base.matches ? ` (${byKind(result.base.byKind)})` : ''}`,
  )
  console.log(`deny-list words anywhere in the image: ${denied.length}`)
  for (const f of denied) console.log(`  ${inImage(f)}${f.line ? `:${f.line}` : ''}  ${f.kind}  ${f.fp}`)
  if (jsonOut) {
    const strip = ({ hint, ...f }) => ({ ...f, path: inImage(f) })
    fs.writeFileSync(
      jsonOut,
      `${JSON.stringify({ stats: result.stats, ours: ours.map(strip), baseByKind: byKind(result.base.byKind), denied: denied.map(strip), allowed: result.allowed.length }, null, 1)}\n`,
    )
  }
  const failed = ours.length + denied.length
  console.log(failed ? `RESULT: ${failed} to fix` : 'RESULT: clean')
  process.exitCode = failed ? 1 : 0
} catch (error) {
  console.error(`image scan could not run: ${error.message}`)
  process.exitCode = 2
}
