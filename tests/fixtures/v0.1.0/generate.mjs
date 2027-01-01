// Rebuilds this fixture: a data directory written by the real FOCUS Home 0.1.0 server.
//
//   node tests/fixtures/v0.1.0/generate.mjs
//
// It unpacks the `v0.1.0` tag into a temporary folder, starts that server on 127.0.0.1:18101 with an
// empty data directory, and uses its own HTTP API to set a password, save a layout, upload two
// images and store an integration (switched off, so nothing is contacted). Everything is synthetic.
// The result (focus-home.db, focus.yaml, icons/) replaces the files beside this script.
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '../../..')
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'focus-w1-v010-'))
const src = path.join(work, 'src')
const data = path.join(work, 'store')
fs.mkdirSync(src)
fs.mkdirSync(data)
const tar = execFileSync('git', ['-C', repo, 'archive', '--format=tar', 'v0.1.0'], { maxBuffer: 1 << 30 })
execFileSync('tar', ['-x', '-C', src], { input: tar })
fs.symlinkSync(path.join(repo, 'node_modules'), path.join(src, 'node_modules'))

const PORT = 18101
const base = `http://127.0.0.1:${PORT}`
const server = spawn(path.join(repo, 'node_modules/.bin/tsx'), ['server/main.ts'], {
  cwd: src,
  env: {
    PATH: process.env.PATH,
    FOCUS_DATA_DIR: data,
    PORT: String(PORT),
    HOST: '127.0.0.1',
    FOCUS_WEB_DIR: path.join(work, 'none'),
  },
  stdio: 'inherit',
})
const H = { 'x-focus': '1', 'content-type': 'application/json' }
const call = async (method, url, body, headers = H) => {
  const res = await fetch(base + url, { method, headers, body: body ? JSON.stringify(body) : undefined })
  if (!res.ok) throw new Error(`${method} ${url} answered ${res.status}: ${await res.text()}`)
  return res
}
try {
  for (let i = 0; ; i++) {
    try {
      await fetch(`${base}/api/session`)
      break
    } catch (err) {
      if (i > 100) throw err
      await new Promise((r) => setTimeout(r, 100))
    }
  }
  const setup = await call('POST', '/api/setup', { password: 'correct horse battery' })
  const auth = { ...H, cookie: setup.headers.get('set-cookie').split(';')[0] }

  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
  )
  const svg = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><circle cx="4" cy="4" r="3" fill="#7dd3fc"/></svg>',
  )
  const icon = async (buf, mime) =>
    (await (await call('POST', '/api/icons', { data: buf.toString('base64'), mime }, auth)).json()).icon
  const pngIcon = await icon(png, 'image/png')
  const svgIcon = await icon(svg, 'image/svg+xml')

  const home = (await (await call('GET', '/api/state?profile=home', undefined, auth)).json()).profile
  home.settings = {
    ...home.settings,
    ownerName: 'Robin',
    accent: '#7dd3fc',
    density: 'cozy',
    cardSize: 'small',
    launch: 'new',
  }
  home.categories = [
    { id: 'media', name: 'Media' },
    { id: 'storage', name: 'Storage', collapsed: true },
    { id: 'tools', name: 'Tools' },
  ]
  // The order of this list is the order on screen; the test checks it survives the upgrade.
  home.apps = [
    {
      id: 'films',
      name: 'Films',
      url: 'https://films.home.example',
      categoryId: 'media',
      favorite: true,
      icon: pngIcon,
      tags: ['video'],
    },
    { id: 'files', name: 'Files', url: 'http://192.0.2.10:8080', categoryId: 'storage', favorite: true, icon: svgIcon },
    { id: 'music', name: 'Music', url: 'https://music.home.example', categoryId: 'media' },
    {
      id: 'notes',
      name: 'Notes',
      url: 'https://notes.home.example/app',
      categoryId: 'tools',
      favorite: true,
      color: '#f0abfc',
    },
    { id: 'router', name: 'Router', url: 'http://192.0.2.1', categoryId: 'tools', hidden: true },
  ]
  await call('PUT', '/api/profiles/home', home, auth)
  await call('POST', '/api/profiles', { name: 'Workshop', from: 'home' }, auth)
  await call('POST', '/api/profiles/home/default', {}, auth)
  await call(
    'PUT',
    '/api/integrations/metrics',
    {
      type: 'prometheus',
      name: 'Example metrics',
      enabled: false,
      config: { url: 'http://metrics.home.example:9090', token: 'synthetic-token-not-a-secret' },
    },
    auth,
  )
} finally {
  server.kill('SIGTERM')
  await new Promise((r) => server.once('exit', r))
}

for (const f of ['focus-home.db', 'focus.yaml', 'icons'])
  fs.rmSync(path.join(here, f), { recursive: true, force: true })
const left = fs.readdirSync(data)
if (left.some((f) => /-wal$|-shm$/.test(f))) throw new Error('The 0.1.0 server did not close its database cleanly.')
fs.cpSync(path.join(data, 'focus-home.db'), path.join(here, 'focus-home.db'))
fs.cpSync(path.join(data, 'focus.yaml'), path.join(here, 'focus.yaml'))
fs.cpSync(path.join(data, 'icons'), path.join(here, 'icons'), { recursive: true })
fs.rmSync(work, { recursive: true, force: true })
console.log('Fixture written:', fs.readdirSync(here).join(', '))
