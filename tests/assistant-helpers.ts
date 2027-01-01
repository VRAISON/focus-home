// A real server with an owner, fictional layouts and a few hours of recorded health, for the
// assistant, proposal and recipe tests and for the end-to-end MCP test.
//
// Nothing here is real and nothing is contacted: the health checks run on a clock moved by hand
// and a scripted probe, through the real scheduler and the real SQLite repository.
//
//   layout "home"   Media Player (up, was down for a while), Photo Library (up), File Share (down),
//                   DNS Filter (warning), Printer (no check), Hidden Cupboard (hidden by the owner)
//   layout "lab"    Private Lab Console (down). No credential below may see this layout.
//   layout "spare"  empty
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { AppOptions } from '../server/app.ts'
import { ManualClock } from '../server/health/clock.ts'
import type { AssistantScope } from '../shared/assistant-api.ts'
import type { Profile } from '../shared/types.ts'
import { claim, H, start } from './access-helpers.ts'
import { ok, ScriptedProbe } from './health-helpers.ts'

const HOUR = 3_600_000
const DAY = 24 * HOUR
/** "Now" once the server is seeded. */
export const SEEDED_NOW = Date.parse('2027-01-01T04:00:00.000Z')
const T0 = SEEDED_NOW - 4 * HOUR
export const ALL_SCOPES: AssistantScope[] = ['status', 'catalog', 'history', 'links', 'propose']

/** Words that belong to what no credential may see. None of them may ever appear in an answer. */
export const PRIVATE_WORDS = [
  'Private Lab Console',
  'lab.home.example',
  'Hidden Cupboard',
  'cupboard.home.example',
  '"Lab"',
  'lab-console',
]
/** Parts of the File Share address that must never be handed out. */
export const LINK_SECRETS = ['sam:', 'hunter2', 'token=abc123', 'private-part']
/** A link with sign-in details in it, as only an older version could have stored. It is never handed out. */
export const SIGNED_IN_LINK = 'https://sam:hunter2@printer.home.example/'

/** An address as an older version could have stored it: with sign-in details, a query and a fragment. */
export const LEGACY_LINK = 'https://files.home.example/browse?token=abc123#private-part'

export function homeLayout(): Partial<Profile> {
  return {
    categories: [
      { id: 'media', name: 'Media', icon: 'lucide:clapperboard' },
      { id: 'storage', name: 'Storage', icon: 'lucide:hard-drive' },
      { id: 'network', name: 'Network', icon: 'lucide:network' },
    ],
    apps: [
      {
        id: 'media-player',
        name: 'Media Player',
        url: 'https://media.home.example/',
        categoryId: 'media',
        icon: 'di:plex',
        tags: ['video', 'living room'],
        favorite: true,
        health: { enabled: true },
      },
      {
        id: 'photo-library',
        name: 'Photo Library',
        url: 'https://photos.home.example/',
        categoryId: 'media',
        icon: 'file:0123456789abcdef0123.png',
        health: { enabled: true },
      },
      {
        id: 'file-share',
        name: 'File Share',
        description: 'Shared folders for the household',
        url: 'https://files.home.example/browse?token=abc123#private-part',
        categoryId: 'storage',
        tags: ['documents'],
        health: { enabled: true, url: 'https://files.home.example/healthz', timeoutMs: 900 },
        metric: { integration: 'host', key: 'cpu' },
      },
      {
        id: 'dns-filter',
        name: 'DNS Filter',
        url: 'https://dns.home.example/admin',
        categoryId: 'network',
        health: { enabled: true },
      },
      { id: 'printer', name: 'Printer', url: 'https://printer.home.example/', categoryId: 'network' },
      {
        id: 'cupboard',
        name: 'Hidden Cupboard',
        url: 'https://cupboard.home.example/',
        categoryId: 'storage',
        hidden: true,
        health: { enabled: true },
      },
    ],
  }
}

const HOSTS = ['media', 'photos', 'files', 'dns', 'cupboard', 'lab'].map((h) => `${h}.home.example`)

export interface MadeCredential {
  id: string
  secret: string
}

export async function seeded(extra: Partial<AppOptions> = {}) {
  // Two days early, so that a credential made now has expired by the time the tests run.
  const clock = new ManualClock(T0 - 2 * DAY)
  const probe = new ScriptedProbe(clock)
  // A directory of our own, kept until `stop`: one seeded server serves a whole test file.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'focus-assistant-'))
  const built = await start(
    {
      clock,
      probe: probe.probe,
      now: () => clock.now(),
      health: { random: () => 0.5, startupSpreadMs: 0, tickMs: 5000 },
      observerName: 'FOCUS on test-box',
      ...extra,
    },
    dir,
  )
  const { app, dataDir, health, ctx } = built
  const owner = await claim(app, dataDir)
  const send = async (method: string, url: string, payload?: unknown, headers: Record<string, string> = owner) => {
    const { 'content-type': _type, ...bare } = headers
    const res = await app.inject({
      method: method as 'GET',
      url,
      headers: payload === undefined ? bare : headers,
      payload: payload === undefined ? undefined : (payload as object),
    })
    return { status: res.statusCode, body: res.body, json: () => res.json(), headers: res.headers }
  }
  const must = async (method: string, url: string, payload?: unknown) => {
    const res = await send(method, url, payload)
    if (res.status >= 300) throw new Error(`${method} ${url} answered ${res.status}: ${res.body}`)
    return res.json()
  }

  const layout = async (id: string, name: string, fill: Partial<Profile>) => {
    const existing = (await must('GET', `/api/state?profile=${id}`)).profile as Profile
    let base = existing.id === id ? existing : undefined
    if (!base) base = (await must('POST', '/api/profiles', { name })).profile as Profile
    if (base.id !== id) throw new Error(`expected the layout id ${id}, got ${base.id}`)
    await must('PUT', `/api/profiles/${id}`, { ...base, name, ...fill })
  }
  await layout('home', 'Home', homeLayout())
  await layout('lab', 'Lab', {
    apps: [
      {
        id: 'lab-console',
        name: 'Private Lab Console',
        url: 'https://lab.home.example/',
        categoryId: 'network',
        health: { enabled: true },
      },
    ],
  })
  await layout('spare', 'Spare', { apps: [] })
  // The interface refuses a link with a user name and password. A layout written by an older
  // version, or by hand in the YAML file, can still hold one, so one is put there directly.
  const home = built.store.getProfile('home')!
  home.apps.find((a) => a.id === 'file-share')!.url = LEGACY_LINK
  home.apps.find((a) => a.id === 'printer')!.url = SIGNED_IN_LINK
  built.store.saveProfile(home)
  await must('POST', '/api/profiles/home/default', {})

  const credential = async (
    name: string,
    scopes: AssistantScope[],
    layouts: string[],
    more: Record<string, unknown> = {},
  ): Promise<MadeCredential> => {
    const made = await must('POST', '/api/assistant/credentials', { name, scopes, layouts, ...more })
    return { id: made.credential.id, secret: made.secret }
  }
  const expired = await credential('Old laptop', ALL_SCOPES, ['home'], { expiresInDays: 1 })
  clock.advance(2 * DAY)

  // The owner approves what the checks contact; then four hours pass.
  for (const host of HOSTS)
    health.targets.approve({ scheme: 'https', host, port: 443, allowPrivate: false, approvedBy: 'owner' })
  const at = (hours: number) => T0 + hours * HOUR
  const between = (from: number, to: number) => clock.now() >= from && clock.now() < to
  probe.set('media-player', () =>
    between(at(1), at(1) + 10 * 60_000) ? { kind: 'failure', reason: 'refused' } : ok(42),
  )
  probe.set('file-share', () => (clock.now() >= at(2) ? { kind: 'failure', reason: 'timeout' } : ok(35)))
  probe.set('lab-console', () => (clock.now() >= at(2.5) ? { kind: 'failure', reason: 'refused' } : ok(20)))
  probe.set('dns-filter', () =>
    clock.now() >= at(4) - 45_000 ? { kind: 'response', statusCode: 500, latencyMs: 12 } : ok(9),
  )
  health.sync()
  health.start()
  const run = async (ms: number) => {
    await health.scheduler.whenIdle()
    for (let passed = 0; passed < ms; passed += 5000) {
      clock.advance(Math.min(5000, ms - passed))
      await health.scheduler.whenIdle()
    }
  }
  await run(4 * HOUR)

  await must('PUT', '/api/assistant', { enabled: true })
  await must('PUT', '/api/assistant/links', { layoutId: 'home', approve: ['file-share'] })
  const revoked = await credential('Lost laptop', ALL_SCOPES, ['home'])
  await must('POST', `/api/assistant/credentials/${revoked.id}/revoke`, {})
  const credentials = {
    full: await credential('Test laptop (full)', ALL_SCOPES, ['home']),
    statusOnly: await credential('Test laptop (status only)', ['status'], ['home']),
    catalogOnly: await credential('Test laptop (names)', ['status', 'catalog'], ['home']),
    empty: await credential('Test laptop (empty layout)', ALL_SCOPES, ['spare']),
    expired,
    revoked,
    revocable: await credential('Shared tablet', ALL_SCOPES, ['home']),
  }

  const publicId = ctx.assistant.store.publicId.bind(ctx.assistant.store)
  const ids = {
    layout: publicId('lay', 'home'),
    layoutRevision: `r${ctx.assistant.catalog.revisionOf('home')}`,
    emptyLayout: publicId('lay', 'spare'),
    hiddenLayout: publicId('lay', 'lab'),
    upApp: publicId('app', 'home', 'media-player'),
    photosApp: publicId('app', 'home', 'photo-library'),
    downApp: publicId('app', 'home', 'file-share'),
    warningApp: publicId('app', 'home', 'dns-filter'),
    unmonitoredApp: publicId('app', 'home', 'printer'),
    /** Hidden by the owner inside a layout the credentials may see. */
    cupboardApp: publicId('app', 'home', 'cupboard'),
    /** In a layout the credentials may not see. */
    hiddenApp: publicId('app', 'lab', 'lab-console'),
    storageGroup: publicId('grp', 'home', 'storage'),
  }

  /** A request to the assistant API with a credential and nothing else (no cookie, no `x-focus`). */
  const api = async (secret: string | undefined, path: string, body?: unknown) => {
    const res = await app.inject({
      method: body === undefined ? 'GET' : 'POST',
      url: `/api/assistant/v1${path}`,
      headers: {
        ...(secret === undefined ? {} : { authorization: `Bearer ${secret}` }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      payload: body === undefined ? undefined : (body as object),
    })
    return { status: res.statusCode, body: res.body, json: () => res.json(), headers: res.headers }
  }

  const stop = async () => {
    await app.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
  /** The YAML copy of the layouts kept beside the database. */
  const layoutFileText = () => fs.readFileSync(path.join(dir, 'focus.yaml'), 'utf8')
  return { ...built, owner, clock, probe, run, send, must, credential, credentials, ids, api, H, stop, layoutFileText }
}

export type Seeded = Awaited<ReturnType<typeof seeded>>

/** The body of a proposal that moves the app that is down into a view of its own. */
export function troubleshootingRequest(s: Seeded, requestId: string, extra: Record<string, unknown> = {}) {
  return {
    requestId,
    baseLayoutId: s.ids.layout,
    baseRevision: s.ids.layoutRevision,
    title: 'Troubleshooting',
    groups: [{ title: 'Still down', appIds: [s.ids.downApp] }],
    favorites: [s.ids.downApp],
    note: 'Services that were still down this morning.',
    ...extra,
  }
}
