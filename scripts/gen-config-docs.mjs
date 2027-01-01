// Keeps the table of environment variables in docs/CONFIGURATION.md in step with the code.
//
//   node scripts/gen-config-docs.mjs           rewrite the table
//   node scripts/gen-config-docs.mjs --check   change nothing; exit 1 when the table is out of date
//
// The table is built from ENV_VARS in server/config.ts, the one place the server reads its
// settings. Only the part of the page between the two marker comments is replaced; the rest of the
// page is written by hand.
//
// The script imports a TypeScript file directly, which needs Node.js 24 or later.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const DOC = path.join(root, 'docs', 'CONFIGURATION.md')
export const BEGIN = '<!-- BEGIN GENERATED: environment variables (node scripts/gen-config-docs.mjs) -->'
export const END = '<!-- END GENERATED: environment variables -->'

const cell = (text) => String(text).replaceAll('|', '\\|').replaceAll('\n', ' ')
const code = (text) => (text === '' ? 'not set' : `\`${cell(text)}\``)

/** How a variable appears in the diagnostics report. */
function inDiagnostics(v) {
  if (v.shows === 'secret' || v.secret) return 'Only "set" or "not set"'
  if (v.shows === 'private' || v.private) return 'Hidden unless you ask for private details'
  return 'Shown'
}

/** The Markdown table for a list of variables shaped like ENV_VARS. */
export function renderTable(vars) {
  const rows = vars.map((v) => `| \`${v.name}\` | ${code(v.default)} | ${cell(v.about)} | ${inDiagnostics(v)} |`)
  return [
    '| Variable | Default | What it does | In the diagnostics report |',
    '| --- | --- | --- | --- |',
    ...rows,
  ].join('\n')
}

/** The page with the generated part replaced. Throws when the markers are missing. */
export function withTable(page, table) {
  const from = page.indexOf(BEGIN)
  const to = page.indexOf(END)
  if (from < 0 || to < from)
    throw new Error(`docs/CONFIGURATION.md must contain the two marker comments:\n${BEGIN}\n${END}`)
  return `${page.slice(0, from + BEGIN.length)}\n\n${table}\n\n${page.slice(to)}`
}

export async function loadEnvVars() {
  try {
    return (await import(pathToFileURL(path.join(root, 'server', 'config.ts')).href)).ENV_VARS
  } catch (err) {
    if (err?.code === 'ERR_UNKNOWN_FILE_EXTENSION')
      throw new Error('This script reads server/config.ts directly and needs Node.js 24 or later.')
    throw err
  }
}

/** Returns true when the page on disk is up to date. With `write`, brings it up to date first. */
export async function run({ write }) {
  const current = fs.readFileSync(DOC, 'utf8')
  const wanted = withTable(current, renderTable(await loadEnvVars()))
  if (wanted === current) return true
  if (write) fs.writeFileSync(DOC, wanted)
  return write
}

const invoked = process.argv[1] ? path.resolve(process.argv[1]) : ''
if (invoked === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check')
  const unknown = process.argv.slice(2).filter((a) => a !== '--check')
  if (unknown.length) {
    console.error(`Unknown option ${unknown[0]}. Usage: node scripts/gen-config-docs.mjs [--check]`)
    process.exit(2)
  }
  try {
    const before = fs.readFileSync(DOC, 'utf8')
    const ok = await run({ write: !check })
    if (!ok) {
      console.error('docs/CONFIGURATION.md is out of date with server/config.ts. Run: node scripts/gen-config-docs.mjs')
      process.exit(1)
    }
    const changed = !check && fs.readFileSync(DOC, 'utf8') !== before
    console.log(
      check
        ? 'docs/CONFIGURATION.md matches server/config.ts.'
        : changed
          ? 'docs/CONFIGURATION.md was updated.'
          : 'docs/CONFIGURATION.md was already up to date.',
    )
  } catch (err) {
    console.error(err?.message ?? err)
    process.exit(1)
  }
}
