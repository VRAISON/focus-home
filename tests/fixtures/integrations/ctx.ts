// A stand-in for the PollContext the server gives a provider. It answers from a table of
// path -> reply and records every request, so tests can prove that only read-only GETs to the
// configured address were made. Nothing here opens a network connection.
import type { JsonRpcCall, JsonRpcError, JsonRpcOutcome, PollContext } from '../../../server/integrations/types.ts'

/** A reply is a JSON value, raw text (for a body that is not JSON), or an error to throw. */
export type Reply = { json: unknown } | { text: string } | { status: number } | { error: Error }

export interface Seen {
  url: string
  path: string
  method: string
  headers: Record<string, string>
  timeoutMs?: number
}

export const json = (value: unknown): Reply => ({ json: value })
export const text = (value: string): Reply => ({ text: value })
/** The answer the current network layer gives for a non-2xx status. */
export const status = (code: number): Reply => ({ status: code })
export const fails = (error: Error): Reply => ({ error })

export function timeoutError(): Error {
  const e = new Error('The operation was aborted due to timeout')
  e.name = 'TimeoutError'
  return e
}
export function connectError(code = 'ECONNREFUSED'): Error {
  const e = new TypeError('fetch failed') as Error & { cause?: unknown }
  e.cause = Object.assign(new Error(`connect ${code}`), { code })
  return e
}

export function fakeCtx(routes: Record<string, Reply>, memory: Record<string, any> = {}) {
  const seen: Seen[] = []
  const find = (url: string, o: any): Reply => {
    const u = new URL(url)
    const path = u.pathname + u.search
    seen.push({ url, path, method: o?.method ?? 'GET', headers: { ...(o?.headers ?? {}) }, timeoutMs: o?.timeoutMs })
    const reply = routes[path] ?? routes[u.pathname]
    if (!reply) return { status: 404 }
    return reply
  }
  const raw = (url: string, o: any): string => {
    const r = find(url, o)
    if ('error' in r) throw r.error
    if ('status' in r) throw new Error(`HTTP ${r.status} from ${new URL(url).host}`)
    return 'text' in r ? r.text : JSON.stringify(r.json)
  }
  const ctx: PollContext = {
    memory,
    // JSON.parse throws the same SyntaxError a real response body does when it is not JSON.
    getJson: async (url, o) => JSON.parse(raw(url, o)),
    getText: async (url, o) => raw(url, o),
  }
  return { ctx, seen }
}

// ── JSON-RPC stand-in ────────────────────────────────────────────────────────────────────────

/** What a method answers: a result, or `rpcError(...)`. A method that is not listed does not exist. */
export type RpcAnswer = { result: unknown } | { error: JsonRpcError }
export const result = (value: unknown): RpcAnswer => ({ result: value })
/** A "method call error" (-32001) with the errno name TrueNAS puts in error.data. */
export const rpcError = (errname: string, errno: number, reason = 'fixture'): RpcAnswer => ({
  error: { code: -32001, message: 'Method call error', data: { error: errno, errname, reason } },
})

/** A PollContext.jsonRpc that follows the contract in types.ts: one outcome per call, in order,
 *  `unlessOk` honoured, errors from the far end as outcomes. `connection` makes the connection itself fail. */
export function fakeRpc(methods: Record<string, RpcAnswer>, connection?: Error) {
  const sessions: { url: string; calls: JsonRpcCall[]; sent: string[]; timeoutMs?: number }[] = []
  const jsonRpc = async (url: string, calls: JsonRpcCall[], o?: { timeoutMs?: number }): Promise<JsonRpcOutcome[]> => {
    const sent: string[] = []
    sessions.push({ url, calls, sent, timeoutMs: o?.timeoutMs })
    if (connection) throw connection
    const outcomes: JsonRpcOutcome[] = []
    for (const call of calls) {
      if (call.unlessOk !== undefined && outcomes[call.unlessOk]?.ok) {
        outcomes.push({ ok: false, skipped: true })
        continue
      }
      sent.push(call.method)
      const a = methods[call.method]
      if (!a) outcomes.push({ ok: false, error: { code: -32601, message: 'Method does not exist' } })
      else if ('error' in a) outcomes.push({ ok: false, error: a.error })
      else outcomes.push({ ok: true, result: a.result })
    }
    return outcomes
  }
  return { jsonRpc, sessions }
}
