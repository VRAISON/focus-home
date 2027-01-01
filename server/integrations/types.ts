import type { IntegrationField, Metric } from '../../shared/types.ts'

export type Config = Record<string, string | number | boolean>

/** What a provider may ask of one request. Certificates are always verified: a device with a
 *  certificate of its own is reached through the owner's certificate authorities (`<data>/ca`) or
 *  a certificate pinned when its destination was approved, never by switching verification off. */
export interface RequestOptions {
  method?: string
  headers?: Record<string, string>
  timeoutMs?: number
  body?: string
}

/** One JSON-RPC 2.0 call. */
export interface JsonRpcCall {
  method: string
  params?: unknown[]
  /** Leave this call out when the earlier call at this position (counted from 0) returned a result.
   *  For "sign in the new way, or else the old way" without a second connection. */
  unlessOk?: number
}

/** The `error` member of a JSON-RPC 2.0 answer. */
export interface JsonRpcError {
  code: number
  message?: string | null
  data?: { error?: number; errname?: string; reason?: string } | null
}

/** What became of one call: its result, the error the far end answered with, or left out (`skipped`). */
export type JsonRpcOutcome = { ok: true; result: unknown } | { ok: false; skipped?: boolean; error?: JsonRpcError }

export interface PollContext {
  /** GET a JSON document. Refuses addresses the owner has not approved and does not follow redirects.
   *  An answer outside 200 to 299 is thrown as an error with a numeric `status`. */
  getJson<T = any>(url: string, options?: RequestOptions): Promise<T>
  getText(url: string, options?: RequestOptions): Promise<string>
  /** Optional: JSON-RPC 2.0 over WebSocket. Opens one connection to `wsUrl` (wss://), sends the calls
   *  one after another on it (no batches), closes it, and resolves with one outcome per call, in order.
   *  A call the far end answers with an error is an outcome, not an exception, and later calls are
   *  still sent. It rejects only when the connection itself fails (refused address, no connection,
   *  certificate, time limit, a non-JSON frame), with the same kinds of error as getJson. Signing in is
   *  just the first call(s); nothing is kept between invocations. The server supplies it; a test may leave it out. */
  jsonRpc?(wsUrl: string, calls: JsonRpcCall[], options?: Pick<RequestOptions, 'timeoutMs'>): Promise<JsonRpcOutcome[]>
  /** Values kept between polls of the same instance (for example the previous byte counter). */
  memory: Record<string, any>
}

/** A monitoring provider. Add one by writing a file like the others in this folder and
 *  listing it in index.ts. See docs/INTEGRATIONS.md. */
export interface Integration {
  type: string
  name: string
  description: string
  fields: IntegrationField[]
  provides: { key: string; label: string; unit?: string }[]
  /** Seconds between polls. */
  intervalSec?: number
  poll(config: Config, ctx: PollContext): Promise<Metric[]>
}

export const baseUrl = (c: Config) => String(c.url ?? '').replace(/\/+$/, '')
export const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0)
