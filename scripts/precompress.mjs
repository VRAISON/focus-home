// Writes .br and .gz copies beside the built interface files, so the server can send a compressed
// copy without compressing on every request and without another dependency.
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

const root = path.resolve(process.argv[2] ?? 'dist/web')
const wanted = /\.(js|css|html|svg|json|webmanifest|txt)$/
let files = 0
let before = 0
let after = 0

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(file)
    else if (wanted.test(entry.name)) compress(file)
  }
}

function compress(file) {
  const data = fs.readFileSync(file)
  if (data.length < 1024) return
  const br = zlib.brotliCompressSync(data, {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: data.length },
  })
  const gz = zlib.gzipSync(data, { level: 9 })
  fs.writeFileSync(`${file}.br`, br)
  fs.writeFileSync(`${file}.gz`, gz)
  files += 1
  before += data.length
  after += br.length
}

if (!fs.existsSync(root)) {
  console.error(`precompress: ${root} does not exist`)
  process.exit(1)
}
walk(root)
console.log(`precompress: ${files} files, ${before} bytes, ${after} bytes with brotli`)
