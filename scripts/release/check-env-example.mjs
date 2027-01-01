// Checks that .env.example names every setting the server reads (the ENV_VARS table in
// server/config.ts) and no setting the server does not know, and that every line in it is
// switched off, so copying the file changes nothing.
//
//   node scripts/release/check-env-example.mjs
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const config = fs.readFileSync(path.join(ROOT, 'server/config.ts'), 'utf8')
const table = config.slice(config.indexOf('export const ENV_VARS'), config.indexOf('] as const'))
const known = [...table.matchAll(/name: '([A-Z][A-Z0-9_]*)'/g)].map((m) => m[1])
/** Read by the Compose files, not by the server. */
const COMPOSE_ONLY = [
  'FOCUS_PUBLISH',
  'FOCUS_LOGO_PACK',
  'FOCUS_PUBLIC_ORIGIN',
  'FOCUS_HTTPS_PUBLISH',
  'FOCUS_HTTP_PUBLISH',
  'FOCUS_CADDYFILE',
]

const lines = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8').split(/\r?\n/)
const listed = lines.map((l) => /^#([A-Z][A-Z0-9_]*)=/.exec(l)?.[1]).filter(Boolean)
const active = lines.filter((l) => /^[A-Z][A-Z0-9_]*=/.test(l))
const problems = [
  ...known.filter((n) => !listed.includes(n)).map((n) => `${n} is read by the server but is not in .env.example`),
  ...listed
    .filter((n) => !known.includes(n) && !COMPOSE_ONLY.includes(n))
    .map((n) => `${n} is in .env.example but the server does not read it`),
  ...active.map((l) => `"${l.split('=')[0]}" is switched on in .env.example; every line must start with "#"`),
]
if (known.length === 0) problems.push('the ENV_VARS table in server/config.ts could not be read')
for (const p of problems) console.error(`env example: ${p}`)
console.log(
  `env example: ${known.length} server settings, ${listed.length} lines in .env.example, ${problems.length} problems`,
)
process.exit(problems.length ? 1 : 0)
