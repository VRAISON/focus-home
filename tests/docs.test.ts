// Keeps the documents honest: the layout-file schema accepts what the project ships and what the
// server writes, the settings table matches the code, every setting and every focus-admin command
// is documented, and no page links to a page or heading that is not there.
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import YAML from 'yaml'
import { z } from 'zod'
import { checkPage, pages, slug } from '../scripts/check-doc-links.mjs'
import { BEGIN, END, renderTable, run, withTable } from '../scripts/gen-config-docs.mjs'
import { COMMANDS } from '../server/cli.ts'
import { ENV_VARS } from '../server/config.ts'
import { start } from './access-helpers.ts'

const root = path.resolve(import.meta.dirname, '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')
const yaml = (rel: string) => YAML.parse(read(rel))

const schemaJson = JSON.parse(read('config/focus.schema.json'))
const schema = z.fromJSONSchema(schemaJson)
const problems = (doc: unknown) => {
  const r = schema.safeParse(doc)
  return r.success ? [] : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`)
}

describe('the layout file schema (config/focus.schema.json)', () => {
  it('is a JSON Schema for version 1 of the file', () => {
    expect(schemaJson.$schema).toBe('https://json-schema.org/draft/2020-12/schema')
    expect(schemaJson.properties.version.const).toBe(1)
    expect(schemaJson.required).toContain('profiles')
  })

  it('accepts the example file', () => {
    expect(problems(yaml('config/examples/focus.yaml'))).toEqual([])
  })

  it('accepts the file a new server writes (the empty Home layout and the example layout)', async () => {
    const { app, dataDir } = await start()
    const written = YAML.parse(fs.readFileSync(path.join(dataDir, 'focus.yaml'), 'utf8'))
    await app.close()
    expect(written.profiles.map((p: { id: string }) => p.id).sort()).toEqual(['demo', 'home'])
    expect(problems(written)).toEqual([])
  })

  it('accepts a file written by version 0.1.0', () => {
    expect(problems(yaml('tests/fixtures/v0.1.0/focus.yaml'))).toEqual([])
  })

  it('refuses a wrong value, a value out of range, an unknown key and a missing list of layouts', () => {
    const good = () => yaml('config/examples/focus.yaml')
    const withTheme = good()
    withTheme.profiles[0].settings = { ...withTheme.profiles[0].settings, theme: 'neon' }
    expect(problems(withTheme)).not.toEqual([])

    const tooOften = good()
    tooOften.profiles[0].apps[0].health = { enabled: true, intervalSec: 5 }
    expect(problems(tooOften)).not.toEqual([])

    const unknownKey = good()
    unknownKey.profiles[0].apps[0].pasword = 'x'
    expect(problems(unknownKey)).not.toEqual([])

    expect(problems({ version: 1 })).not.toEqual([])
    expect(problems({ version: 2, profiles: [] })).not.toEqual([])
  })

  it('is the schema the example file and the documents point to', () => {
    expect(read('config/examples/focus.yaml')).toContain('focus.schema.json')
    expect(read('docs/CONFIGURATION.md')).toContain('config/focus.schema.json')
  })
})

describe('the settings reference (docs/CONFIGURATION.md)', () => {
  it('has a generated table that matches server/config.ts', async () => {
    // The same check as `node scripts/gen-config-docs.mjs --check`.
    expect(await run({ write: false }), 'run: node scripts/gen-config-docs.mjs').toBe(true)
  })

  it('lists every setting once, and marks secret and private ones', () => {
    const page = read('docs/CONFIGURATION.md')
    const table = page.slice(page.indexOf(BEGIN), page.indexOf(END))
    for (const v of ENV_VARS) expect(table.split(`| \`${v.name}\` |`).length, v.name).toBe(2)
    expect(withTable(page, renderTable(ENV_VARS))).toBe(page)
  })
})

describe('focus-admin in the documents', () => {
  const operatorPages = ['INSTALL', 'UPGRADE', 'BACKUP', 'RECOVERY', 'TROUBLESHOOTING'].map((n) => `docs/${n}.md`)
  const text = operatorPages.map(read).join('\n')

  it('every command is described somewhere an operator will look', () => {
    expect(COMMANDS.length).toBeGreaterThan(5)
    for (const c of COMMANDS) expect(text, `focus-admin ${c.name}`).toContain(`focus-admin ${c.name}`)
  })

  it('no document mentions a command that does not exist', () => {
    const names = new Set(COMMANDS.map((c) => c.name))
    const all = pages().map(read).join('\n')
    const mentioned = new Set([...all.matchAll(/focus-admin ([a-z][a-z-]+)/g)].map((m) => m[1]))
    // Words that follow "focus-admin" in running text and are not commands.
    for (const word of ['command', 'commands', 'and', 'is', 'in', 'on', 'with', 'from']) mentioned.delete(word)
    for (const name of mentioned) expect(names.has(name) || name === 'help', `focus-admin ${name}`).toBe(true)
  })
})

describe('links between the documents', () => {
  it('turns a heading into the anchor a Markdown viewer gives it', () => {
    expect(slug('First start: the setup code')).toBe('first-start-the-setup-code')
    expect(slug('The layout file (`focus.yaml`)')).toBe('the-layout-file-focusyaml')
    expect(slug('"Too many attempts"')).toBe('too-many-attempts')
  })

  it('every relative link points at a page and a heading that exist', () => {
    const list = pages()
    expect(list).toContain('README.md')
    expect(list).toContain('docs/INSTALL.md')
    expect(list.some((p) => p.startsWith('.release/') || p.includes('node_modules/'))).toBe(false)
    const broken = list
      .flatMap((rel) => checkPage(rel).problems)
      .map((p) => `${p.rel}:${p.line} ${p.target} (${p.why})`)
    expect(broken).toEqual([])
  })

  it('the README links to every document in docs/ and to every community file', () => {
    const readme = read('README.md')
    const wanted = [
      ...fs
        .readdirSync(path.join(root, 'docs'))
        .filter((f) => f.endsWith('.md'))
        .map((f) => `docs/${f}`),
      'CHANGELOG.md',
      'CONTRIBUTING.md',
      'SECURITY.md',
      'SUPPORT.md',
      'CODE_OF_CONDUCT.md',
      'THIRD-PARTY-NOTICES.md',
    ]
    for (const file of wanted) expect(readme, file).toContain(`](${file}`)
  })

  it('the README does not claim a licence while none has been chosen', () => {
    const chosen = fs.existsSync(path.join(root, 'LICENSE')) || fs.existsSync(path.join(root, 'LICENSE.md'))
    if (!chosen) expect(read('README.md')).toContain('No licence has been chosen yet')
  })
})
