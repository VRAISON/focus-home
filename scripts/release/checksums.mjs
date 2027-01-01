// Writes or checks SHA-256 checksums for the files of a release folder, in the format the
// `sha256sum` and `shasum -a 256` tools read.
//
//   node scripts/release/checksums.mjs <folder>            write <folder>/SHA256SUMS
//   node scripts/release/checksums.mjs <folder> --check    compare the files with <folder>/SHA256SUMS
//
// Files are listed in name order, folders included, so the same files always give the same list.
// The same check without this script:  (cd <folder> && sha256sum -c SHA256SUMS)
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const NAME = 'SHA256SUMS'
const args = process.argv.slice(2)
const check = args.includes('--check')
const dir = args.find((a) => !a.startsWith('--'))
if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
  console.error('usage: checksums.mjs <folder> [--check]')
  process.exit(2)
}

function hash(file) {
  const h = crypto.createHash('sha256')
  const fd = fs.openSync(file, 'r')
  try {
    const buf = Buffer.alloc(1 << 20)
    for (let n = fs.readSync(fd, buf); n > 0; n = fs.readSync(fd, buf)) h.update(buf.subarray(0, n))
  } finally {
    fs.closeSync(fd)
  }
  return h.digest('hex')
}
function files(root, rel = '') {
  const out = []
  for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name
    if (e.isDirectory()) out.push(...files(root, r))
    else if (e.isFile() && r !== NAME) out.push(r)
  }
  return out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

const listFile = path.join(dir, NAME)
if (!check) {
  const names = files(dir)
  if (!names.length) {
    console.error(`checksums: ${dir} holds no files`)
    process.exit(1)
  }
  fs.writeFileSync(listFile, names.map((n) => `${hash(path.join(dir, n))}  ${n}\n`).join(''))
  console.log(`checksums: ${names.length} files listed in ${listFile}`)
  process.exit(0)
}

if (!fs.existsSync(listFile)) {
  console.error(`checksums: there is no ${listFile}`)
  process.exit(2)
}
const expected = new Map()
for (const line of fs.readFileSync(listFile, 'utf8').split('\n')) {
  const m = /^([0-9a-f]{64}) [ *](.+)$/.exec(line)
  if (m) expected.set(m[2], m[1])
}
const problems = []
for (const [name, sum] of expected) {
  const file = path.join(dir, name)
  // A name that climbs out of the folder is never opened.
  if (path.relative(dir, file).startsWith('..') || path.isAbsolute(name))
    problems.push(`${name}: not inside the folder`)
  else if (!fs.existsSync(file)) problems.push(`${name}: missing`)
  else if (hash(file) !== sum) problems.push(`${name}: does not match`)
}
for (const name of files(dir)) if (!expected.has(name)) problems.push(`${name}: not in the list`)
for (const p of problems) console.error(`checksums: ${p}`)
console.log(`checksums: ${expected.size} listed, ${problems.length} problems`)
process.exit(problems.length ? 1 : 0)
