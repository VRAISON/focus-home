// Copies the packages the bundled server still loads from node_modules at run time, and everything
// they depend on, into a folder of their own. Used by the Dockerfile so the image holds only these.
//
//   node scripts/release/runtime-modules.mjs <folder with node_modules> <output folder> <package>...
//
// The server, focus-admin and focus-mcp are each bundled into one file. Only packages marked
// "--external" in the build (today: sharp, which loads a prebuilt image library for the machine it
// runs on) are left out of the bundles. Their files are copied unchanged, licence files included.
// A platform package that is not installed (another operating system or processor) is skipped.
import fs from 'node:fs'
import path from 'node:path'

const [from, out, ...roots] = process.argv.slice(2)
if (!from || !out || !roots.length) {
  console.error('usage: runtime-modules.mjs <folder with node_modules> <output folder> <package>...')
  process.exit(2)
}
const modules = path.join(path.resolve(from), 'node_modules')

/** Finds a package the way Node does: beside the package that asks for it, then further up. */
function find(name, fromDir) {
  for (let dir = fromDir; dir.startsWith(modules); dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'node_modules', name)
    if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate
  }
  const top = path.join(modules, name)
  return fs.existsSync(path.join(top, 'package.json')) ? top : null
}

const seen = new Map()
const queue = roots.map((name) => ({ name, fromDir: modules, optional: false, by: '(asked for)' }))
while (queue.length) {
  const { name, fromDir, optional, by } = queue.shift()
  const dir = find(name, fromDir)
  if (!dir) {
    if (optional) continue
    console.error(`runtime-modules: ${name} (needed by ${by}) is not installed`)
    process.exit(1)
  }
  if (seen.has(dir)) continue
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
  seen.set(dir, pkg)
  for (const dep of Object.keys(pkg.dependencies ?? {}))
    queue.push({ name: dep, fromDir: dir, optional: dep in (pkg.optionalDependencies ?? {}), by: pkg.name })
  for (const dep of Object.keys(pkg.optionalDependencies ?? {}))
    queue.push({ name: dep, fromDir: dir, optional: true, by: pkg.name })
}

const target = path.join(path.resolve(out), 'node_modules')
fs.mkdirSync(target, { recursive: true })
const list = []
for (const [dir, pkg] of [...seen].sort(([a], [b]) => (a < b ? -1 : 1))) {
  const rel = path.relative(modules, dir)
  fs.cpSync(dir, path.join(target, rel), { recursive: true, verbatimSymlinks: true })
  list.push({ name: pkg.name, version: pkg.version, license: pkg.license ?? null, path: `node_modules/${rel}` })
}
// A record of what was copied, kept in the image for anyone who needs to know what is inside.
fs.writeFileSync(path.join(path.resolve(out), 'runtime-modules.json'), `${JSON.stringify(list, null, 2)}\n`)
for (const p of list) console.log(`${p.name}@${p.version}  ${p.license ?? 'no licence field'}`)
