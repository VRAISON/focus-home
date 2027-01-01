// Starts and stops one isolated FOCUS Home server for the browser tests. Generic process handling
// only: what to run and how to seed it comes from the adapter (`app.ts`).
import { type ChildProcess, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { FixtureLayout } from '../fixtures/layouts.ts'
import { assertBuilt, launchSpec, prepareDataDir, type ServerHandle } from './app.ts'
import { HOST } from './ports.ts'

const here = path.dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = path.resolve(here, '../..')
const TMP_PREFIX = 'focus-e2e-'

/** The built checkout to test. Defaults to this repository; set FOCUS_E2E_ROOT to test another one (for example a worktree of a tag). */
export function targetRoot(): string {
  return path.resolve(process.env.FOCUS_E2E_ROOT || REPO_ROOT)
}

export interface EgressAttempt {
  at: string
  kind: 'connect' | 'lookup'
  host: string
  port: number | null
}

export interface RunningServer extends ServerHandle {
  /** The last lines the server wrote, for failure reports. */
  output(): string
  /** Every attempt the server made to reach something other than this machine (all were refused). */
  egress(): EgressAttempt[]
  stop(): Promise<void>
}

export interface StartOptions {
  port: number
  /** Built checkout to run. Defaults to `targetRoot()`. */
  root?: string
  /** Layouts written to the data directory before the first start. None means the server's own first-run content. */
  layouts?: FixtureLayout[]
  /** Milliseconds to wait for the server to answer. */
  timeoutMs?: number
  /** Extra environment for this server, on top of what the adapter sets (for example to switch plain http off). */
  env?: Record<string, string>
  /** Called with the new, empty data directory before the server starts, to put files in it. */
  seed?: (dataDir: string) => void
}

export async function startServer(opts: StartOptions): Promise<RunningServer> {
  const root = opts.root ?? targetRoot()
  assertBuilt(root)
  // A brand-new directory under the system temp folder for every server: nothing is ever reused,
  // and nothing is ever written inside the repository.
  const home = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), TMP_PREFIX))
  const dataDir = path.join(home, 'data')
  fs.mkdirSync(dataDir, { mode: 0o700 })
  const egressLog = path.join(home, 'egress.log')
  const handle: ServerHandle = { root, dataDir, port: opts.port, baseURL: `http://${HOST}:${opts.port}` }
  prepareDataDir(handle, opts.layouts)
  opts.seed?.(dataDir)

  const spec = launchSpec(handle)
  const guard = path.join(here, 'no-egress.mjs')
  const lines: string[] = []
  const child: ChildProcess = spawn(spec.command, spec.args, {
    cwd: spec.cwd,
    // Deliberately not the parent environment: a FOCUS_* or proxy variable from the shell must not leak in.
    env: {
      PATH: process.env.PATH ?? '',
      HOME: home,
      TMPDIR: home,
      ...spec.env,
      ...opts.env,
      NODE_OPTIONS: `--import=${JSON.stringify(`file://${guard}`)}`,
      FOCUS_E2E_EGRESS_LOG: egressLog,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const keep = (chunk: Buffer) => {
    lines.push(...chunk.toString('utf8').split('\n').filter(Boolean))
    if (lines.length > 200) lines.splice(0, lines.length - 200)
  }
  child.stdout?.on('data', keep)
  child.stderr?.on('data', keep)
  let exited: number | null | undefined
  child.once('exit', (code) => {
    exited = code
  })

  const stop = async () => {
    if (exited === undefined) {
      const gone = new Promise<void>((resolve) => child.once('exit', () => resolve()))
      child.kill('SIGTERM')
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000)
      await gone
      clearTimeout(timer)
    }
    // Only ever delete the directory this function created.
    if (path.basename(home).startsWith(TMP_PREFIX)) fs.rmSync(home, { recursive: true, force: true })
  }

  const deadline = Date.now() + (opts.timeoutMs ?? 20_000)
  for (;;) {
    if (exited !== undefined) {
      await stop()
      throw new Error(`The test server stopped while starting (exit ${exited}).\n${lines.join('\n')}`)
    }
    try {
      const res = await fetch(handle.baseURL + spec.readyPath, { signal: AbortSignal.timeout(1000) })
      await res.arrayBuffer()
      if (res.ok) break
    } catch {
      // not listening yet
    }
    if (Date.now() > deadline) {
      await stop()
      throw new Error(`The test server did not answer on ${handle.baseURL} in time.\n${lines.join('\n')}`)
    }
    await new Promise((r) => setTimeout(r, 100))
  }

  return {
    ...handle,
    output: () => lines.join('\n'),
    egress: () => {
      try {
        return fs
          .readFileSync(egressLog, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l) as EgressAttempt)
      } catch {
        return []
      }
    },
    stop,
  }
}
