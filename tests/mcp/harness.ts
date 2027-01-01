// Helpers that run the built bridge (mcp/dist/focus-mcp.js) as a real subprocess.
// Every run gets its own throwaway home folder, so nothing on this computer is read or changed.

import { type ChildProcessWithoutNullStreams, execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { type CallToolResult, Client, type JSONRPCMessage } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'

const here = path.dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = path.resolve(here, '..', '..')
export const BRIDGE = path.join(REPO_ROOT, 'mcp', 'dist', 'focus-mcp.js')

/** Ports reserved for these tests (see .release/PLAN.md). */
export const PORTS = {
  mock: 18160,
  hang: 18161,
  closed: 18162,
  cliMock: 18163,
  mockExtra: 18164,
  tlsMock: 18165,
  redirectTarget: 18166,
} as const

function newestChange(paths: string[]): number {
  let newest = 0
  for (const entry of paths) {
    const stat = fs.statSync(entry)
    const inside = stat.isDirectory() ? newestChange(fs.readdirSync(entry).map((name) => path.join(entry, name))) : 0
    newest = Math.max(newest, stat.isDirectory() ? inside : stat.mtimeMs)
  }
  return newest
}

/** Build the bridge if its source is newer than the bundle, so the tests always run the current code. */
export function buildBridge(): void {
  const sources = ['mcp/src', 'mcp/build.mjs', 'shared/assistant-api.ts', 'shared/health.ts', 'package.json']
  const built = fs.existsSync(BRIDGE) ? fs.statSync(BRIDGE).mtimeMs : 0
  if (built > newestChange(sources.map((entry) => path.join(REPO_ROOT, entry)))) return
  execFileSync(process.execPath, [path.join(REPO_ROOT, 'mcp', 'build.mjs')], { cwd: REPO_ROOT, stdio: 'pipe' })
}

export interface Sandbox {
  dir: string
  credentialFile: string
  env: Record<string, string>
  cleanup(): void
}

/** A throwaway home folder with, optionally, a stored credential (file mode 0600). */
export function makeSandbox(origin: string, credential?: string, extraEnv: Record<string, string> = {}): Sandbox {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'focus-mcp-'))
  const credentialFile = path.join(dir, 'config', 'focus-home', 'credential')
  if (credential !== undefined) {
    fs.mkdirSync(path.dirname(credentialFile), { recursive: true, mode: 0o700 })
    fs.writeFileSync(credentialFile, `${credential}\n`, { mode: 0o600 })
  }
  return {
    dir,
    credentialFile,
    env: {
      PATH: process.env.PATH ?? '',
      HOME: dir,
      XDG_CONFIG_HOME: path.join(dir, 'config'),
      FOCUS_URL: origin,
      FOCUS_ALLOW_LOOPBACK_HTTP: '1',
      FOCUS_CREDENTIAL_FILE: credentialFile,
      ...extraEnv,
    },
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  }
}

export interface TranscriptEntry {
  from: 'client' | 'server'
  message: JSONRPCMessage
}

export interface Session {
  client: Client
  sandbox: Sandbox
  /** Every protocol message in both directions, in order. */
  transcript: TranscriptEntry[]
  /** Anything the client transport could not read as a protocol message. Must stay empty. */
  protocolErrors: Error[]
  stderr(): string
  call(name: string, args?: Record<string, unknown>): Promise<CallToolResult>
  close(): Promise<void>
}

export interface SessionOptions {
  origin: string
  credential?: string
  env?: Record<string, string>
  /** 'auto' (default) asks the bridge for protocol revision 2026-07-28; 'legacy' opens with `initialize`. */
  negotiation?: 'auto' | 'legacy'
}

/** Start the bridge and connect the SDK's own MCP client to it over stdio. */
export async function openSession(options: SessionOptions): Promise<Session> {
  const sandbox = makeSandbox(options.origin, options.credential, options.env)
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [BRIDGE],
    env: sandbox.env,
    stderr: 'pipe',
    cwd: sandbox.dir,
  })

  const transcript: TranscriptEntry[] = []
  const protocolErrors: Error[] = []
  let stderr = ''
  transport.stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8')
  })

  // Record what travels in each direction without changing it.
  const send = transport.send.bind(transport)
  transport.send = (message) => {
    transcript.push({ from: 'client', message })
    return send(message)
  }
  let deliver: ((message: JSONRPCMessage, extra?: any) => void) | undefined
  Object.defineProperty(transport, 'onmessage', {
    configurable: true,
    // Undefined until the client installs its handler: the client chains to whatever it finds here.
    get: () =>
      deliver &&
      ((message: JSONRPCMessage, extra?: any) => {
        transcript.push({ from: 'server', message })
        deliver?.(message, extra)
      }),
    set: (handler) => {
      deliver = handler
    },
  })

  const client = new Client(
    { name: 'focus-mcp-test-client', version: '1.0.0' },
    { versionNegotiation: { mode: options.negotiation ?? 'auto' } },
  )
  client.onerror = (error) => protocolErrors.push(error)
  await client.connect(transport)

  return {
    client,
    sandbox,
    transcript,
    protocolErrors,
    stderr: () => stderr,
    call: async (name, args = {}) => (await client.callTool({ name, arguments: args })) as CallToolResult,
    close: async () => {
      await client.close()
      sandbox.cleanup()
    },
  }
}

/** The text fallback of a tool result. */
export function textOf(result: CallToolResult): string {
  return result.content.map((part) => (part.type === 'text' ? part.text : '')).join('\n')
}

/** The typed code of a failed tool result, or null when the call succeeded. */
export function errorCode(result: CallToolResult): string | null {
  if (!result.isError) return null
  const meta = result._meta?.['focus-home/error'] as { code?: string } | undefined
  return meta?.code ?? /^FOCUS error \(([a-z_]+)\)/.exec(textOf(result))?.[1] ?? 'unknown'
}

export interface RawProcess {
  child: ChildProcessWithoutNullStreams
  stdout(): string
  stderr(): string
  send(message: unknown): void
  /** Wait until this many complete lines have arrived on stdout. */
  lines(count: number, timeoutMs?: number): Promise<string[]>
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>
}

/** Start the bridge without a client library, to look at the exact bytes it writes. */
export function spawnRaw(env: Record<string, string>, args: string[] = []): RawProcess {
  const child = spawn(process.execPath, [BRIDGE, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (chunk: Buffer) => {
    stdout += chunk.toString('utf8')
  })
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8')
  })
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.on('exit', (code, signal) => resolve({ code, signal }))
  })
  const completeLines = () => stdout.split('\n').slice(0, -1)
  return {
    child,
    stdout: () => stdout,
    stderr: () => stderr,
    send: (message) => child.stdin.write(`${JSON.stringify(message)}\n`),
    lines: async (count, timeoutMs = 5000) => {
      await waitFor(() => completeLines().length >= count, timeoutMs)
      return completeLines()
    },
    exited,
  }
}

/** Run a one-shot command such as `focus-mcp test` and collect what it printed. */
export function runCli(
  env: Record<string, string>,
  args: string[],
  input?: string,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const raw = spawnRaw(env, args)
  raw.child.stdin.end(input ?? '')
  return raw.exited.then(({ code }) => ({ code, stdout: raw.stdout(), stderr: raw.stderr() }))
}

export async function waitFor(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for a condition')
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
}

export interface HangServer {
  origin: string
  opened: number
  closed: number
  close(): Promise<void>
}

/** Accepts connections and never answers: stands in for a server that has stopped responding. */
export async function startHangServer(port: number): Promise<HangServer> {
  const sockets = new Set<net.Socket>()
  const state: HangServer = {
    origin: `http://127.0.0.1:${port}`,
    opened: 0,
    closed: 0,
    close: () =>
      new Promise((resolve) => {
        for (const socket of sockets) socket.destroy()
        server.close(() => resolve())
      }),
  }
  const server = net.createServer((socket) => {
    state.opened += 1
    sockets.add(socket)
    socket.on('error', () => {})
    // Read and discard what arrives. A socket that never reads does not notice that the other end
    // has closed (on Linux it never does), and "closed" would then depend on the platform.
    socket.resume()
    socket.on('close', () => {
      state.closed += 1
      sockets.delete(socket)
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', resolve)
  })
  return state
}
