// The samples are put together at run time so that this file itself holds nothing the scan reports.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { globToRegExp, loadPublicIgnore, reportMarkdown, runScan } from '../scripts/privacy-scan.mjs'

const j = (...parts: string[]) => parts.join('')
const EMAIL = j('casey', '@', 'harbour-family', '.', 'net')
const TEN = j('10', '.', '20', '.', '30', '.', '40')
const TEN_RANGE = j('10', '.', '0', '.', '0', '.', '0', '/', '8')
const HOST = j('media', '.', 'attic', '.', 'lan')
const HOME = j('/', 'Users', '/', 'casey', '/', 'projects')
const AWS = j('AK', 'IA', 'ABCDEFGHIJKLMNOP')
const JWT = j('ey', 'JhbGciOiJIUzI1NiJ9', '.', 'ey', 'JzdWIiOiJkZW1vLXVzZXIifQ', '.', 'c2lnbmF0dXJlLXBhcnQtaGVyZQ')
const PEM = j('-----BEGIN ', 'PRIVATE KEY', '-----')
const RANDOM = 'q7Zp2LmX9vB4nR8sT1wY6cD3fG5hJ0kK'
const TERM = 'Greywater Cottage'

function tarEntry(name: string, body: Buffer): Buffer {
  const h = Buffer.alloc(512)
  h.write(name, 0, 100, 'utf8')
  h.write('0000644\0', 100)
  h.write('0000000\0', 108)
  h.write('0000000\0', 116)
  h.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124)
  h.write('00000000000\0', 136)
  h.write('        ', 148)
  h.write('0', 156)
  h.write('ustar\0', 257)
  h.write('00', 263)
  let sum = 0
  for (const b of h) sum += b
  h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148)
  return Buffer.concat([h, body, Buffer.alloc((512 - (body.length % 512)) % 512)])
}
const tar = (files: [string, string | Buffer][]) =>
  Buffer.concat([...files.map(([n, b]) => tarEntry(n, Buffer.isBuffer(b) ? b : Buffer.from(b))), Buffer.alloc(1024)])

let dir = ''
const write = (rel: string, text: string | Buffer) => {
  const p = path.join(dir, rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, text)
}
const scan = (extra: Record<string, unknown> = {}) =>
  runScan({
    root: path.join(dir, 'tree'),
    plain: true,
    terms: path.join(dir, 'terms.txt'),
    allow: path.join(dir, 'allow.json'),
    ...extra,
  })

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'focus-assets-scan-'))
  write('terms.txt', `# private\n${TERM}\nre:attic-[0-9]+\n`)
  write(
    'allow.json',
    JSON.stringify({
      domains: [{ suffix: 'example', reason: 'reserved' }],
      networks: [{ cidr: '192.0.2.0/24', reason: 'documentation' }],
      pathNames: [{ name: 'node', reason: 'container user' }],
      entries: [{ path: 'docs/allowed.md', kind: 'email', reason: 'test' }],
    }),
  )
  write(
    'tree/notes.md',
    [
      `mail ${EMAIL}`,
      `address ${TEN} and the range ${TEN_RANGE}`,
      `open http://${HOST}:8096/`,
      `saved in ${HOME}`,
      `key ${AWS}`,
      `session ${JWT}`,
      PEM,
      `api_key = "${RANDOM}"`,
      `url ${j('https://admin', ':', 'hunter2secret', '@')}nas.home.example/`,
      `welcome to ${TERM.toUpperCase()}, host attic-42`,
    ].join('\n'),
  )
  write(
    'tree/clean.md',
    [
      'mail owner@home.example and logo@2x.png',
      'address 192.0.2.10 and 192.0.2.77, public 8.8.8.8',
      'open https://nas.home.example/ then this.local = options.internal',
      'saved in /home/node/app',
      'checksum sha256: 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
      'alphabet ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_',
      'see https://github.com/example/project/blob/0123456789abcdef0123456789abcdef01234567/docs/file.md',
    ].join('\n'),
  )
  write('tree/docs/allowed.md', `contact ${EMAIL}`)
  write('tree/.env', 'PORT=8090\n')
  write('tree/.env.example', 'PORT=8090\n')
  write('tree/state/store.sqlite3', 'x')
  write('tree/state/renamed.bin', Buffer.concat([Buffer.from('SQLite format 3\0'), Buffer.alloc(64)]))
  write('tree/old/home-backup.tgz', 'x')
  write('tree/server/backup.ts', 'export const x = 1\n')
  write('tree/data/secret.txt', `never read ${EMAIL}`)
})
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('privacy scan', () => {
  it('reports each kind of sensitive data by place and kind', async () => {
    const r = await scan()
    const kinds = (file: string) => r.findings.filter((f) => f.path === file).map((f) => f.kind)
    expect(kinds('notes.md').sort()).toEqual(
      [
        'email',
        'private-ip',
        'private-domain',
        'local-path',
        'key-prefix',
        'jwt',
        'private-key',
        'high-entropy',
        'url-credentials',
        'private-term',
        'private-term',
      ].sort(),
    )
    expect(kinds('.env')).toEqual(['env-file'])
    expect(kinds('.env.example')).toEqual([])
    expect(kinds('state/store.sqlite3')).toEqual(['database-file'])
    expect(kinds('state/renamed.bin')).toEqual(['database-file'])
    expect(kinds('old/home-backup.tgz')).toEqual(['backup-file'])
    expect(kinds('server/backup.ts')).toEqual([])
  })

  it('stays quiet about documentation values, checksums and ordinary code', async () => {
    const r = await scan()
    expect(r.findings.filter((f) => f.path === 'clean.md')).toEqual([])
  })

  it('never opens the data folder and reports that it would be published', async () => {
    const r = await scan()
    const data = r.findings.filter((f) => f.path.startsWith('data'))
    expect(data.map((f) => f.kind)).toEqual(['data-dir'])
  })

  it('honours the allow-list and names rules that match nothing', async () => {
    const r = await scan()
    expect(r.findings.some((f) => f.path === 'docs/allowed.md')).toBe(false)
    expect(r.allowed.map((f) => `${f.path}:${f.kind}`)).toEqual(['docs/allowed.md:email'])
    write('allow2.json', JSON.stringify({ entries: [{ path: 'nothing/**', kind: 'email', reason: 'stale' }] }))
    const r2 = await scan({ allow: path.join(dir, 'allow2.json') })
    expect(r2.unusedRules).toEqual(['nothing/** [email]'])
    write('allow3.json', JSON.stringify({ entries: [{ path: 'x', kind: 'email' }] }))
    await expect(scan({ allow: path.join(dir, 'allow3.json') })).rejects.toThrow(/reason/)
  })

  it('never puts the matched text into its results or report', async () => {
    const r = await scan()
    const everything = JSON.stringify(r.findings) + reportMarkdown(r)
    for (const secret of [EMAIL, TEN, HOST, AWS, JWT, RANDOM, TERM, TERM.toUpperCase(), 'hunter2secret']) {
      expect(everything.includes(secret), secret.slice(0, 3)).toBe(false)
    }
    expect(reportMarkdown(r)).toContain('| `notes.md:1` | email |')
  })

  it('says when no deny-list was loaded', async () => {
    const r = await scan({ terms: path.join(dir, 'missing.txt') })
    expect(r.termsFile).toBeNull()
    expect(r.findings.some((f) => f.kind === 'private-term')).toBe(false)
  })

  it('lets a built file repeat a value that a rule allows in its source file, and nothing else', async () => {
    const root = path.join(dir, 'built')
    const put = (rel: string, text: string) => write(`built/${rel}`, text)
    put('server/rules.ts', `const refuse = '${TEN}' // named in order to refuse it\n`)
    put('server/other.ts', `export const x = 1\n`)
    put('dist/server/main.js', `var refuse = "${TEN}";\nvar leak = "${EMAIL}";\n`)
    put('mcp/dist/focus-mcp.js', `var again = "${TEN}";\n`)
    put('docs/copy.md', `the same address ${TEN} in a file that is neither allowed nor built\n`)
    write(
      'allow-built.json',
      JSON.stringify({ entries: [{ path: 'server/rules.ts', kind: 'private-ip', reason: 'the rule names it' }] }),
    )
    const r = await runScan({
      root,
      plain: true,
      terms: path.join(dir, 'terms.txt'),
      allow: path.join(dir, 'allow-built.json'),
    })
    expect(r.findings.map((f) => `${f.path} ${f.kind}`).sort()).toEqual([
      'dist/server/main.js email',
      'docs/copy.md private-ip',
    ])
    const inherited = r.allowed.filter((f) => f.inherited)
    expect(inherited.map((f) => `${f.path} <- ${f.inherited}`).sort()).toEqual([
      'dist/server/main.js <- server/rules.ts',
      'mcp/dist/focus-mcp.js <- server/rules.ts',
    ])
    expect(inherited[0].note).toBe('allowed, inherited from server/rules.ts')
    // Without the rule for the source file nothing is inherited: every copy is a finding.
    write('allow-none.json', JSON.stringify({ entries: [] }))
    const strict = await runScan({
      root,
      plain: true,
      terms: path.join(dir, 'terms.txt'),
      allow: path.join(dir, 'allow-none.json'),
    })
    expect(
      strict.findings
        .filter((f) => f.kind === 'private-ip')
        .map((f) => f.path)
        .sort(),
    ).toEqual(['dist/server/main.js', 'docs/copy.md', 'mcp/dist/focus-mcp.js', 'server/rules.ts'])
  })

  it('scans what the project adds to an image strictly and only counts what came with the base image', async () => {
    const layer = tar([
      [
        'app/dist/server/main.js',
        `var refuse = "${TEN}";\nconst owner = "${j('robin', '@', 'harbour-family', '.', 'net')}"\n`,
      ],
      ['app/legal/THIRD-PARTY-NOTICES.md', `Copyright someone ${EMAIL}\n`],
      ['app/.env', 'TOKEN=x\n'],
      ['app/node_modules/pkg/package.json', `{"author":"${EMAIL}"}\n`],
      ['usr/local/bin/focus-admin', `#!/bin/sh\n# written on ${HOME}\n`],
      ['usr/share/doc/base-files/copyright', `maintainer ${EMAIL}\nhost ${HOST}\n`],
      ['etc/ssl/private/snakeoil.key', `${PEM}\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n`],
      ['usr/lib/node_modules/npm/AUTHORS', `someone ${EMAIL}\nvisit ${TERM}\n`],
    ])
    const flat = path.join(dir, 'flat.tar')
    fs.writeFileSync(flat, layer)
    const saved = path.join(dir, 'saved.tar')
    fs.writeFileSync(
      saved,
      tar([
        ['manifest.json', '[]'],
        [`blobs/sha256/${'a'.repeat(64)}`, zlib.gzipSync(layer)],
      ]),
    )
    // The source tree the image was built from: one rule allows the address in a source file, another
    // the notices. Both must hold for the copies inside the image.
    write('img-src/server/rules.ts', `const refuse = '${TEN}'\n`)
    write('img-src/THIRD-PARTY-NOTICES.md', `Copyright someone ${EMAIL}\n`)
    write('img-src/docs/unfixed.md', `still to fix ${HOST}\n`)
    write(
      'allow-image.json',
      JSON.stringify({
        entries: [
          { path: 'server/rules.ts', kind: 'private-ip', reason: 'the rule names it' },
          { path: 'THIRD-PARTY-NOTICES.md', kind: 'email', reason: 'licence texts' },
        ],
      }),
    )
    for (const file of [flat, saved]) {
      const r = await runScan({
        root: path.join(dir, 'img-src'),
        plain: true,
        terms: path.join(dir, 'terms.txt'),
        allow: path.join(dir, 'allow-image.json'),
        imageTars: [file],
        imageOnly: true,
      })
      // Source findings are not part of an image-only report.
      expect(r.findings.every((f) => f.path.startsWith('image:'))).toBe(true)
      const image = r.findings.map((f) => `${f.path.split(':').pop()} ${f.kind}`)
      expect(image.sort()).toEqual(
        [
          'app/.env env-file',
          'app/dist/server/main.js email',
          'usr/local/bin/focus-admin local-path',
          'usr/lib/node_modules/npm/AUTHORS private-term',
        ].sort(),
      )
      const ok = r.allowed.map((f) => `${f.path.split(':').pop()} ${f.kind} ${f.inherited ?? 'rule'}`)
      expect(ok.sort()).toEqual([
        'app/dist/server/main.js private-ip server/rules.ts',
        'app/legal/THIRD-PARTY-NOTICES.md email rule',
      ])
      expect(r.base.byKind).toEqual({ email: 3, 'private-domain': 1, 'private-key': 1, 'key-file': 1 })
      expect(r.base.files).toBe(4)
    }
    // Without --image-only the source tree is reported as well.
    const both = await runScan({
      root: path.join(dir, 'img-src'),
      plain: true,
      terms: path.join(dir, 'terms.txt'),
      allow: path.join(dir, 'allow-image.json'),
      imageTars: [flat],
    })
    expect(both.findings.some((f) => f.path === 'docs/unfixed.md')).toBe(true)
  })
})

describe('path patterns', () => {
  it('match like .gitignore patterns', () => {
    expect(globToRegExp('*.db').test('a/b/c.db')).toBe(true)
    expect(globToRegExp('docs/**').test('docs/legal/a.md')).toBe(true)
    expect(globToRegExp('docs/*.md').test('docs/legal/a.md')).toBe(false)
    expect(globToRegExp('e2e/audit/').test('e2e/audit/before/x.png')).toBe(true)
    expect(globToRegExp('e2e/audit/').test('e2e/auditor.ts')).toBe(false)
    expect(globToRegExp('CLAUDE.md').test('sub/CLAUDE.md')).toBe(true)
    expect(globToRegExp('/README.md').test('sub/README.md')).toBe(false)
  })
  it('always keeps .release private', () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'focus-assets-ign-'))
    try {
      expect(loadPublicIgnore(empty)('.release/PLAN.md')).toBe(true)
      expect(loadPublicIgnore(empty)('src/App.tsx')).toBe(false)
    } finally {
      fs.rmSync(empty, { recursive: true, force: true })
    }
  })
})
