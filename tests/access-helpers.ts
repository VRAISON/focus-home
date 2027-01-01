// Shared by the tests that need a running server with an owner: start one on a throwaway
// directory, claim it with the setup code, and sign people in.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach } from 'vitest'
import { type AppOptions, buildApp } from '../server/app.ts'
import { SETUP_TOKEN_FILE } from '../server/auth/index.ts'

export const H = { 'x-focus': '1', 'content-type': 'application/json' }
export const OWNER_PASSWORD = 'correct horse battery'

const dirs: string[] = []
export const tmpDir = (name = 'focus-w2-') => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), name))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

/** The options every test server gets: plain http allowed (tests do not speak https) and no request limit. */
export const testOptions = (dataDir: string, extra: Partial<AppOptions> = {}): AppOptions => ({
  dataDir,
  configFile: path.join(dataDir, 'focus.yaml'),
  // Health checks answer 200 without any network. Nothing is checked until a test approves a
  // destination, and then only when the test ticks the scheduler (`health.scheduler.tick()`).
  probe: async () => ({ kind: 'response', statusCode: 200, latencyMs: 12 }),
  health: { startupSpreadMs: 0 },
  insecureLocal: true,
  rateLimitMax: 100_000,
  ...extra,
})

export async function start(extra: Partial<AppOptions> = {}, dataDir = tmpDir()) {
  const built = await buildApp(testOptions(dataDir, extra))
  return { ...built, dataDir }
}

/** The setup code as the operator would read it with `focus-admin setup-token`. */
export const setupCode = (dataDir: string) => fs.readFileSync(path.join(dataDir, SETUP_TOKEN_FILE), 'utf8').trim()

/** The `name=value` part of the session cookie a response set. */
export const cookieOf = (res: { headers: Record<string, unknown> }) => {
  const raw = res.headers['set-cookie']
  return String(Array.isArray(raw) ? raw[0] : raw).split(';')[0]
}

/** Claims a fresh installation and returns headers that carry the owner's session. */
export async function claim(app: any, dataDir: string, password = OWNER_PASSWORD) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/setup',
    headers: H,
    payload: { code: setupCode(dataDir), password },
  })
  if (res.statusCode !== 200) throw new Error(`setup answered ${res.statusCode}: ${res.body}`)
  return { ...H, cookie: cookieOf(res) }
}

/** Signs in and returns headers that carry the session. Throws when sign-in is refused. */
export async function signIn(app: any, body: { name?: string; password?: string; code?: string }) {
  const res = await app.inject({ method: 'POST', url: '/api/login', headers: H, payload: body })
  if (res.statusCode !== 200) throw new Error(`sign-in answered ${res.statusCode}: ${res.body}`)
  return { ...H, cookie: cookieOf(res) }
}

/** Creates a viewer with a one-time code, signs them in and gives them a password of their own. */
export async function addViewer(
  app: any,
  owner: Record<string, string>,
  name: string,
  layouts: string[],
  extra: Record<string, unknown> = {},
) {
  const made = await app.inject({
    method: 'POST',
    url: '/api/viewers',
    headers: owner,
    payload: { name, layouts, ...extra },
  })
  if (made.statusCode !== 201) throw new Error(`creating a viewer answered ${made.statusCode}: ${made.body}`)
  const { viewer, code } = made.json()
  const first = await signIn(app, { name, code })
  const password = `${name} has a password`
  const changed = await app.inject({
    method: 'POST',
    url: '/api/password',
    headers: first,
    payload: { newPassword: password },
  })
  if (changed.statusCode !== 200)
    throw new Error(`setting the password answered ${changed.statusCode}: ${changed.body}`)
  return { id: viewer.id as string, name, password, headers: { ...H, cookie: cookieOf(changed) } }
}

/** A DELETE request. It has no body, so it must not claim to carry JSON. */
export const del = (app: any, url: string, headers: Record<string, string>) => {
  const { 'content-type': _none, ...rest } = headers
  return app.inject({ method: 'DELETE', url, headers: rest })
}
