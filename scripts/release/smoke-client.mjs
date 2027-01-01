// The part of the image smoke test that talks to a running FOCUS Home over HTTP, the way a browser
// would. It is driven by scripts/release/smoke-image.sh; see that file for the whole sequence.
//
//   node scripts/release/smoke-client.mjs <command> --base http://127.0.0.1:<port> --state <file.json>
//
// Commands for the release candidate:
//   wait            until /api/health answers
//   claim           claim a fresh installation with the setup code in FOCUS_SMOKE_SETUP_CODE
//   seed            make a layout with applications, favourites, settings and two uploaded pictures
//   verify          sign in again with the stored password and compare everything with what was seeded
//   verify-owner    sign in again with the stored password, nothing else
//   verify-session  check that the session made earlier still works (after a restart on the same data)
// Commands for the upgrade proof:
//   wait-v010       until a 0.1.0 server answers
//   v010-setup      set up a 0.1.0 server the 0.1.0 way and fill it (FOCUS_SMOKE_CHECK_URL = an address
//                   a health check is switched on for)
//   v010-verify     sign in to a 0.1.0 server and compare with what v010-setup stored (used for rollback)
//   verify-upgrade  sign in to the new server with the 0.1.0 password and compare
//
// Everything is synthetic. The password is random, lives only in the state file (readable by its
// owner only, removed by the shell script) and is never printed.
import crypto from 'node:crypto'
import fs from 'node:fs'
import zlib from 'node:zlib'

const [command, ...rest] = process.argv.slice(2)
const option = (name) => {
  const i = rest.indexOf(name)
  return i >= 0 ? rest[i + 1] : undefined
}
const BASE = (option('--base') ?? '').replace(/\/$/, '')
const STATE_FILE = option('--state')
if (!command || !BASE || !STATE_FILE) {
  console.error('usage: smoke-client.mjs <command> --base <address> --state <file>')
  process.exit(2)
}

const state = fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) : {}
const save = () => fs.writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 })
/** A random password that is not the owner's. */
const anotherPassword = () => `other-${crypto.randomUUID()}`
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex')

let passed = 0
const failures = []
function check(what, ok, detail = '') {
  if (ok) {
    passed++
    console.log(`  ok    ${what}`)
  } else {
    failures.push(what)
    console.log(`  FAIL  ${what}${detail ? `: ${detail}` : ''}`)
  }
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// ---- a very small browser: one cookie jar, the headers the page sends ------------------------------
let cookies = {}
async function call(method, path, body, { raw = false } = {}) {
  const headers = { accept: 'application/json' }
  if (method !== 'GET') Object.assign(headers, { 'x-focus': '1', origin: BASE, 'content-type': 'application/json' })
  const jar = Object.entries(cookies)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ')
  if (jar) headers.cookie = jar
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    redirect: 'manual',
    signal: AbortSignal.timeout(30_000),
  })
  for (const line of res.headers.getSetCookie()) {
    const [pair] = line.split(';')
    const at = pair.indexOf('=')
    const name = pair.slice(0, at).trim()
    const value = pair.slice(at + 1).trim()
    if (value === '' || /max-age=0|expires=thu, 01 jan 1970/i.test(line)) delete cookies[name]
    else cookies[name] = value
  }
  if (raw) return { status: res.status, headers: res.headers, bytes: Buffer.from(await res.arrayBuffer()) }
  const text = await res.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    // Not JSON: the caller sees the status.
  }
  return { status: res.status, headers: res.headers, json, text }
}
/** Never prints a body: an answer could hold something private. Status and error code only. */
const brief = (r) =>
  `HTTP ${r.status}${r.json?.code ? ` (${r.json.code})` : ''}${r.json?.error ? ` ${r.json.error}` : ''}`

// ---- synthetic pictures ------------------------------------------------------------------------------
function png(size, seed) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const out = Buffer.alloc(8 + data.length + 4)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(zlib.crc32(body) >>> 0, 8 + data.length)
    return out
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(size, 0)
  head.writeUInt32BE(size, 4)
  head.set([8, 6, 0, 0, 0], 8) // 8 bits, RGBA
  const rows = Buffer.alloc(size * (1 + size * 4))
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const o = y * (1 + size * 4) + 1 + x * 4
      rows[o] = (x * 4 + seed) & 255
      rows[o + 1] = (y * 4 + seed * 3) & 255
      rows[o + 2] = ((x + y) * 2) & 255
      rows[o + 3] = 255
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', head),
    // A text note, as a camera or editor would leave. The new server must not keep it.
    chunk('tEXt', Buffer.from('Comment\0smoke-test-metadata-marker', 'latin1')),
    chunk('IDAT', zlib.deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
const SVG = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="12" fill="#2b6cb0"/>' +
    '<circle cx="32" cy="32" r="18" fill="#fbd38d"/></svg>',
)
const SVG_WITH_SCRIPT = Buffer.from(SVG.toString().replace('</svg>', '<script>/* must never be kept */</script></svg>'))

// ---- synthetic layout --------------------------------------------------------------------------------
const CATEGORIES = [
  { id: 'smoke-media', name: 'Media' },
  { id: 'smoke-tools', name: 'Tools' },
]
function apps(iconRef, checkUrl) {
  const list = [
    {
      id: 'smoke-films',
      name: 'Film Library',
      url: 'https://films.home.example/',
      categoryId: 'smoke-media',
      favorite: true,
      tags: ['video'],
      icon: iconRef,
    },
    {
      id: 'smoke-music',
      name: 'Music Shelf',
      url: 'https://music.home.example/',
      categoryId: 'smoke-media',
      favorite: false,
      tags: [],
    },
    {
      id: 'smoke-photos',
      name: 'Photo Album',
      url: 'https://photos.home.example/album',
      categoryId: 'smoke-media',
      favorite: true,
      tags: ['family'],
    },
    {
      id: 'smoke-router',
      name: 'Router',
      url: 'http://192.168.50.1/',
      categoryId: 'smoke-tools',
      favorite: false,
      tags: ['network'],
    },
    {
      id: 'smoke-notes',
      name: 'Notes With A Rather Long Name For Testing',
      url: 'https://notes.home.example/',
      categoryId: 'smoke-tools',
      favorite: true,
      tags: [],
    },
  ]
  if (checkUrl)
    list.push({
      id: 'smoke-checked',
      name: 'Checked Service',
      url: checkUrl,
      categoryId: 'smoke-tools',
      favorite: false,
      tags: [],
      health: { enabled: true, intervalSec: 15 },
    })
  return list
}
/** What must survive: the order of groups and applications, and for each application these fields. */
const essence = (profile) => ({
  name: profile.name,
  categories: profile.categories.map((c) => ({ id: c.id, name: c.name })),
  apps: profile.apps.map((a) => ({
    id: a.id,
    name: a.name,
    url: a.url,
    categoryId: a.categoryId,
    favorite: !!a.favorite,
    tags: a.tags ?? [],
    icon: a.icon ?? '',
  })),
  favourites: profile.apps.filter((a) => a.favorite).map((a) => a.id),
})
/** Every setting the old version knew must still have its value. New settings may have been added. */
function settingsKept(before, after, at = 'settings') {
  const lost = []
  for (const [k, v] of Object.entries(before ?? {})) {
    if (v && typeof v === 'object' && !Array.isArray(v)) lost.push(...settingsKept(v, after?.[k] ?? {}, `${at}.${k}`))
    else if (!same(v, after?.[k])) lost.push(`${at}.${k}`)
  }
  return lost
}

async function getLayout(id) {
  const r = await call('GET', `/api/state?profile=${encodeURIComponent(id)}`)
  if (r.status !== 200) throw new Error(`could not read the layout: ${brief(r)}`)
  return r.json
}
async function pictureChecks(name, expected, label) {
  const r = await call('GET', `/api/icons/${encodeURIComponent(name)}`, undefined, { raw: true })
  check(`${label} is served (${r.headers.get('content-type')})`, r.status === 200, `HTTP ${r.status}`)
  check(`${label} has the same bytes as before`, r.status === 200 && sha256(r.bytes) === expected)
  return r
}

// ---- commands ------------------------------------------------------------------------------------------
const commands = {
  async wait() {
    const until = Date.now() + 90_000
    for (;;) {
      try {
        const r = await call('GET', '/api/health')
        if (r.status === 200 && r.json?.ok === true) break
      } catch {
        // Not listening yet.
      }
      if (Date.now() > until) throw new Error('the server did not answer /api/health within 90 seconds')
      await new Promise((r) => setTimeout(r, 500))
    }
    check('/api/health answers {"ok":true} without a sign-in', true)
  },

  async claim() {
    const code = (process.env.FOCUS_SMOKE_SETUP_CODE ?? '').trim()
    if (!code) throw new Error('FOCUS_SMOKE_SETUP_CODE is empty')
    const before = await call('GET', '/api/session')
    check(
      'a fresh server says it has no owner',
      before.json?.claimed === false || before.json?.configured === false,
      JSON.stringify(Object.keys(before.json ?? {})),
    )
    const locked = await call('GET', '/api/state')
    check(
      'the layout cannot be read before anyone has signed in',
      locked.status === 401 || locked.status === 403,
      `HTTP ${locked.status}`,
    )
    const password = `smoke-${crypto.randomBytes(18).toString('base64url')}`
    const wrong = await call('POST', '/api/setup', { code: 'not-the-code-000000', password })
    check('a wrong setup code is refused', wrong.status >= 400 && wrong.status < 500, `HTTP ${wrong.status}`)
    const r = await call('POST', '/api/setup', { code, password })
    check('the setup code from "focus-admin setup-token" claims the installation', r.status === 200, brief(r))
    state.password = password
    state.cookies = cookies
    save()
    const again = await call('POST', '/api/setup', { code, password: `${password}-2` })
    check('the same code cannot be used a second time', again.status >= 400, `HTTP ${again.status}`)
    const me = await call('GET', '/api/session')
    check('the session is the owner', me.json?.role === 'owner' || me.json?.admin === true)
  },

  async seed() {
    cookies = state.cookies ?? {}
    const made = await call('POST', '/api/profiles', { name: 'Smoke Test Layout' })
    check('a layout is created', made.status === 200 && !!made.json?.profile?.id, brief(made))
    const id = made.json.profile.id
    const up = await call('POST', '/api/icons', { data: png(96, 7).toString('base64') })
    check(
      'a PNG upload is accepted (re-encoded by sharp in the image)',
      up.status === 200 && /^file:/.test(up.json?.icon ?? ''),
      brief(up),
    )
    const vector = await call('POST', '/api/icons', { data: SVG.toString('base64') })
    check(
      'an SVG upload is accepted and drawn to pixels',
      vector.status === 200 && /^file:.+\.(png|webp)$/.test(vector.json?.icon ?? ''),
      brief(vector),
    )
    const active = await call('POST', '/api/icons', { data: SVG_WITH_SCRIPT.toString('base64') })
    check('an SVG that holds a script is refused', active.status === 400, `HTTP ${active.status}`)
    const junk = await call('POST', '/api/icons', {
      data: Buffer.from('<html><script>1</script></html>').toString('base64'),
    })
    check('a file that is not a picture is refused', junk.status === 400, `HTTP ${junk.status}`)
    const wall = await call('POST', '/api/icons', { data: png(640, 91).toString('base64'), background: true })
    check('a wallpaper upload is accepted', wall.status === 200, brief(wall))

    const iconName = up.json.icon.slice(5)
    const stored = await call('GET', `/api/icons/${iconName}`, undefined, { raw: true })
    check(
      'the stored picture is served as an image',
      stored.status === 200 && /^image\//.test(stored.headers.get('content-type') ?? ''),
    )
    check(
      'the stored picture is not the uploaded file (metadata note removed)',
      !stored.bytes.includes('smoke-test-metadata-marker'),
    )
    const svgName = vector.json.icon.slice(5)
    const svgStored = await call('GET', `/api/icons/${svgName}`, undefined, { raw: true })
    check('the stored SVG upload is pixels, not SVG', svgStored.status === 200 && !svgStored.bytes.includes('<svg'))

    const profile = made.json.profile
    profile.categories = CATEGORIES
    profile.apps = apps(up.json.icon)
    profile.apps[1].icon = vector.json.icon
    profile.settings = { ...profile.settings, accent: '#c05621', ownerName: 'Smoke Tester' }
    if (profile.settings.background)
      profile.settings.background = { ...profile.settings.background, image: wall.json.icon }
    const put = await call('PUT', `/api/profiles/${encodeURIComponent(id)}`, profile)
    check('the layout is saved with five applications in two groups', put.status === 200, brief(put))
    const def = await call('POST', `/api/profiles/${encodeURIComponent(id)}/default`)
    check('the layout is made the default', def.status === 200, brief(def))

    const now = await getLayout(id)
    state.layoutId = id
    state.essence = essence(now.profile)
    state.settings = now.profile.settings
    state.pictures = {
      [iconName]: sha256(stored.bytes),
      [svgName]: sha256(svgStored.bytes),
    }
    state.cookies = cookies
    save()
    check(
      'reading it back gives what was saved',
      same(
        essence(now.profile).apps.map((a) => a.id),
        profile.apps.map((a) => a.id),
      ),
    )
  },

  async verify() {
    const anonymous = await call('GET', `/api/state?profile=${encodeURIComponent(state.layoutId)}`)
    check(
      'without a sign-in the layout is not shown',
      anonymous.status === 401 || anonymous.status === 403,
      `HTTP ${anonymous.status}`,
    )
    const session = await call('GET', '/api/session')
    check(
      'the server knows it has an owner (setup is not offered again)',
      session.json?.claimed === true || session.json?.configured === true,
    )
    const setup = await call('POST', '/api/setup', { code: 'anything-at-all-000', password: anotherPassword() })
    check('a second claim is refused', setup.status >= 400, `HTTP ${setup.status}`)
    const bad = await call('POST', '/api/login', { password: anotherPassword() })
    check(
      'a wrong password is refused',
      bad.status === 401 || bad.status === 400 || bad.status === 429,
      `HTTP ${bad.status}`,
    )
    const login = await call('POST', '/api/login', { password: state.password })
    check('the owner signs in with the same password', login.status === 200, brief(login))
    const now = await getLayout(state.layoutId)
    check(
      'the layout, its groups, applications, order and favourites are the same',
      same(essence(now.profile), state.essence),
    )
    check('the settings are the same', same(now.profile.settings, state.settings))
    check('it is still the default layout', now.profiles?.find((p) => p.id === state.layoutId)?.isDefault === true)
    for (const [name, hash] of Object.entries(state.pictures))
      await pictureChecks(name, hash, `uploaded picture ${name.slice(0, 8)}…`)
    state.cookies = cookies
    save()
  },

  async 'verify-owner'() {
    const session = await call('GET', '/api/session')
    check('the server has an owner', session.json?.claimed === true)
    const login = await call('POST', '/api/login', { password: state.password })
    check('the owner signs in with the same password', login.status === 200, brief(login))
  },

  async 'verify-session'() {
    cookies = state.cookies ?? {}
    const me = await call('GET', '/api/session')
    check(
      'the session from before the restart is still the owner',
      me.json?.role === 'owner' || me.json?.admin === true,
    )
    const now = await getLayout(state.layoutId)
    check('the layout is the same after the restart', same(essence(now.profile), state.essence))
    for (const [name, hash] of Object.entries(state.pictures))
      await pictureChecks(name, hash, `uploaded picture ${name.slice(0, 8)}…`)
  },

  // ---- 0.1.0 ----
  async 'wait-v010'() {
    // 0.1.0 has no /api/health; its own container check reads /api/session.
    const until = Date.now() + 90_000
    for (;;) {
      try {
        const r = await call('GET', '/api/session')
        if (r.status === 200 && r.json?.version === '0.1.0') break
      } catch {
        // Not listening yet.
      }
      if (Date.now() > until) throw new Error('0.1.0 did not answer within 90 seconds')
      await new Promise((r) => setTimeout(r, 500))
    }
    check('0.1.0 is running (it reports version 0.1.0)', true)
  },
  async 'v010-setup'() {
    const checkUrl = process.env.FOCUS_SMOKE_CHECK_URL
    const password = `smoke-${crypto.randomBytes(18).toString('base64url')}`
    const open = await call('GET', '/api/session')
    check('0.1.0: a fresh server is not configured', open.json?.configured === false)
    const r = await call('POST', '/api/setup', { password })
    check('0.1.0: the first visitor sets the administrator password (the old way)', r.status === 200, brief(r))
    state.password = password
    save()
    const made = await call('POST', '/api/profiles', { name: 'Smoke Test Layout' })
    check('0.1.0: a layout is created', made.status === 200, brief(made))
    const id = made.json.profile.id
    const picture = png(96, 33)
    const up = await call('POST', '/api/icons', { data: picture.toString('base64'), mime: 'image/png' })
    check('0.1.0: an icon is uploaded', up.status === 200 && /^file:/.test(up.json?.icon ?? ''), brief(up))
    const profile = made.json.profile
    profile.categories = CATEGORIES
    profile.apps = apps(up.json.icon, checkUrl)
    profile.settings = {
      ...profile.settings,
      accent: '#c05621',
      ownerName: 'Smoke Tester',
      cardSize: 'large',
      clock: { ...profile.settings.clock, seconds: true },
    }
    const put = await call('PUT', `/api/profiles/${encodeURIComponent(id)}`, profile)
    check(
      '0.1.0: the layout is saved (six applications, three favourites, one health check on)',
      put.status === 200,
      brief(put),
    )
    const def = await call('POST', `/api/profiles/${encodeURIComponent(id)}/default`)
    check('0.1.0: the layout is made the default', def.status === 200, brief(def))
    const now = await getLayout(id)
    const iconName = up.json.icon.slice(5)
    const stored = await call('GET', `/api/icons/${iconName}`, undefined, { raw: true })
    check(
      '0.1.0: the icon is stored exactly as uploaded',
      stored.status === 200 && sha256(stored.bytes) === sha256(picture),
    )
    state.layoutId = id
    state.profile = now.profile
    state.essence = essence(now.profile)
    state.settings = now.profile.settings
    state.pictures = { [iconName]: sha256(stored.bytes) }
    state.checkedApp = checkUrl ? 'smoke-checked' : null
    state.layouts = now.profiles.map((p) => ({ id: p.id, name: p.name, isDefault: p.isDefault, apps: p.apps }))
    save()
  },

  async 'v010-verify'() {
    const login = await call('POST', '/api/login', { password: state.password })
    check('0.1.0: the password signs in', login.status === 200, brief(login))
    const now = await getLayout(state.layoutId)
    check('0.1.0: the layout is exactly what 0.1.0 stored', same(now.profile, state.profile))
    check(
      '0.1.0: the same layouts exist, with the same default',
      same(
        now.profiles.map((p) => ({ id: p.id, name: p.name, isDefault: p.isDefault, apps: p.apps })),
        state.layouts,
      ),
    )
    for (const [name, hash] of Object.entries(state.pictures))
      await pictureChecks(name, hash, '0.1.0: the uploaded icon')
  },

  async 'verify-upgrade'() {
    const session = await call('GET', '/api/session')
    check(
      'after the upgrade the server has an owner; setup is not offered',
      session.json?.claimed === true || session.json?.configured === true,
    )
    const anonymous = await call('GET', '/api/state')
    check(
      'after the upgrade nothing is shown without a sign-in',
      anonymous.status === 401 || anonymous.status === 403,
      `HTTP ${anonymous.status}`,
    )
    const old = await call('POST', '/api/setup', { password: anotherPassword() })
    check('the 0.1.0 way of claiming is refused', old.status >= 400, `HTTP ${old.status}`)
    const login = await call('POST', '/api/login', { password: state.password })
    check('the 0.1.0 password signs the owner in', login.status === 200, brief(login))
    const now = await getLayout(state.layoutId)
    check(
      'groups, applications, their order and favourites are what 0.1.0 had',
      same(essence(now.profile), state.essence),
    )
    const lost = settingsKept(state.settings, now.profile.settings)
    check('every setting 0.1.0 had keeps its value', lost.length === 0, lost.join(', '))
    check(
      'the same layouts exist, with the same default',
      same(
        now.profiles.map((p) => ({ id: p.id, name: p.name, isDefault: p.isDefault, apps: p.apps })),
        state.layouts,
      ),
    )
    for (const [name, hash] of Object.entries(state.pictures))
      await pictureChecks(name, hash, 'the icon uploaded to 0.1.0')

    const targets = await call('GET', '/api/targets')
    check('the list of approved destinations can be read', targets.status === 200, brief(targets))
    const t = targets.json ?? {}
    check(
      'no destination is approved after the upgrade',
      Array.isArray(t.targets) && t.targets.length === 0,
      `approved: ${t.targets?.length}`,
    )
    if (state.checkedApp) {
      check(
        'the check that was on in 0.1.0 waits for approval',
        (t.upgrade?.pending ?? 0) >= 1,
        `pending from upgrade: ${t.upgrade?.pending}`,
      )
      const status = await call('GET', `/api/status?profile=${encodeURIComponent(state.layoutId)}`)
      const entry = status.json?.apps?.[state.checkedApp]
      const word = entry?.state ?? entry?.status
      console.log(
        `        (status of the check that was on: ${JSON.stringify(word)}${entry?.reason ? `, reason ${JSON.stringify(entry.reason)}` : ''})`,
      )
      check(
        'that check reports no result (not "up", not "down")',
        status.status === 200 && !['up', 'down', 'warning', 'online', 'offline', 'degraded'].includes(word),
        `state ${word}`,
      )
    }
  },
}

if (!commands[command]) {
  console.error(`unknown command ${command}`)
  process.exit(2)
}
try {
  await commands[command]()
} catch (error) {
  failures.push(error.message)
  console.log(`  FAIL  ${error.message}`)
}
console.log(`  ${command}: ${passed} passed, ${failures.length} failed`)
process.exit(failures.length ? 1 : 0)
