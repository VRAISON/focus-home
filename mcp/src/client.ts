// The only code in the bridge that opens a network connection.
// It can reach exactly one place: the configured FOCUS origin, under /api/assistant/v1.

import type * as z from 'zod'
import {
  ASSISTANT_API_PREFIX,
  type AssistantErrorCode,
  type AssistantScope,
  ErrorBodySchema,
} from '../../shared/assistant-api.ts'
import type { BridgeConfig } from './config.ts'
import { CredentialError, type CredentialSource } from './credential.ts'
import { log } from './log.ts'

/** Error codes a tool can report: the server's, plus the ones only the bridge can see. */
export type BridgeErrorCode =
  | AssistantErrorCode
  /** No usable credential on this computer. */
  | 'not_configured'
  /** The server did not answer in time. */
  | 'timeout'
  /** The caller cancelled the request. */
  | 'cancelled'
  /** The answer did not match the agreed format. */
  | 'bad_response'

const MAX_RESPONSE_BYTES = 1024 * 1024

/** Fixed, safe wording for each code. Text sent by the server is never passed on. */
function messageFor(code: BridgeErrorCode, extra: { scope?: AssistantScope; reason?: string; retry?: number }): string {
  switch (code) {
    case 'unauthorized':
      return 'FOCUS did not accept the credential. Create a new one in Settings, Assistant access, then run "focus-mcp login".'
    case 'expired':
      return 'The credential has expired. Ask the owner to create a new one in Settings, Assistant access, then run "focus-mcp login".'
    case 'revoked':
      return 'The credential was revoked by the owner. A new one is needed before this connection works again.'
    case 'disabled':
      return 'Assistant access is switched off on this FOCUS server. The owner can switch it on in Settings, Assistant access.'
    case 'forbidden_scope':
      return extra.scope
        ? `This credential is not allowed to do that. It needs the "${extra.scope}" permission, which the owner can grant in Settings, Assistant access.`
        : 'This credential is not allowed to do that. The owner can grant more in Settings, Assistant access.'
    case 'not_found':
      return 'Nothing with that ID is available to this credential.'
    case 'invalid_request':
      return 'FOCUS did not accept the request. Check the IDs, times and limits.'
    case 'conflict':
      if (extra.reason === 'duplicate_request')
        return 'A proposal with this request ID already exists. Nothing new was created. Use a new request ID for a new proposal.'
      if (extra.reason === 'stale_revision')
        return 'The layout changed since it was read. Call focus_list_layouts for the current revision and try again.'
      return 'The request conflicts with the current state: the layout changed, or the request ID was already used.'
    case 'rate_limited':
      return extra.retry
        ? `Too many requests. Wait ${extra.retry} seconds and try again.`
        : 'Too many requests. Wait a little and try again.'
    case 'unavailable':
      return 'The FOCUS server could not be reached or cannot answer right now.'
    case 'not_configured':
      return 'No credential is stored on this computer. Run "focus-mcp login".'
    case 'timeout':
      return 'The FOCUS server did not answer in time.'
    case 'cancelled':
      return 'The request was cancelled.'
    case 'bad_response':
      return 'The FOCUS server sent an answer this bridge does not understand. The two may be different versions.'
  }
}

export class FocusError extends Error {
  readonly code: BridgeErrorCode
  constructor(
    code: BridgeErrorCode,
    extra: { scope?: AssistantScope; reason?: string; retry?: number; message?: string } = {},
  ) {
    super(extra.message ?? messageFor(code, extra))
    this.code = code
  }
}

export type Query = Record<string, string | number | undefined>

export interface Backend {
  readonly origin: string
  get<S extends z.ZodType>(schema: S, path: string, query?: Query, signal?: AbortSignal): Promise<z.output<S>>
  post<S extends z.ZodType>(schema: S, path: string, body: unknown, signal?: AbortSignal): Promise<z.output<S>>
}

/** Build the request address and prove it stays on the fixed origin and under the API prefix. */
export function buildUrl(origin: string, path: string, query: Query = {}): URL {
  const url = new URL(ASSISTANT_API_PREFIX + path, origin)
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) url.searchParams.set(key, String(value))
  }
  if (url.origin !== origin || !url.pathname.startsWith(`${ASSISTANT_API_PREFIX}/`) || url.pathname.includes('..')) {
    throw new FocusError('invalid_request')
  }
  return url
}

async function readLimited(response: Response): Promise<string> {
  if (!response.body) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => {})
      throw new FocusError('bad_response')
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function errorFromResponse(status: number, text: string): FocusError {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    parsed = undefined
  }
  const body = ErrorBodySchema.safeParse(parsed)
  if (body.success) {
    const { code, scope, reason, retryAfterSeconds } = body.data.error
    return new FocusError(code, { scope, reason, retry: retryAfterSeconds })
  }
  // No typed body: most likely a proxy or a different server answered.
  if (status === 401) return new FocusError('unauthorized')
  if (status === 429) return new FocusError('rate_limited')
  return new FocusError('unavailable')
}

export function createBackend(
  config: BridgeConfig,
  credentials: CredentialSource,
  version: string,
  shutdown?: AbortSignal,
): Backend {
  async function call<S extends z.ZodType>(
    schema: S,
    method: 'GET' | 'POST',
    path: string,
    query: Query | undefined,
    body: unknown,
    signal: AbortSignal | undefined,
  ): Promise<z.output<S>> {
    const url = buildUrl(config.origin, path, query)

    let credential: string
    try {
      credential = await credentials.get()
    } catch (error) {
      throw new FocusError('not_configured', {
        message: error instanceof CredentialError ? error.message : undefined,
      })
    }

    const timeout = AbortSignal.timeout(config.timeoutMs)
    const signals = [timeout, signal, shutdown].filter((s): s is AbortSignal => s !== undefined)

    let status: number
    let text: string
    try {
      const response = await fetch(url, {
        method,
        headers: {
          authorization: `Bearer ${credential}`,
          accept: 'application/json',
          'user-agent': `focus-mcp/${version}`,
          ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
        },
        body: method === 'POST' ? JSON.stringify(body) : undefined,
        // A redirect could carry the credential to another host. Never follow one.
        redirect: 'error',
        signal: AbortSignal.any(signals),
      })
      status = response.status
      text = await readLimited(response)
    } catch (error) {
      if (error instanceof FocusError) throw error
      if (signal?.aborted || shutdown?.aborted) throw new FocusError('cancelled')
      if (timeout.aborted) {
        log(`${method} request timed out`)
        throw new FocusError('timeout')
      }
      log(`${method} request failed: the server could not be reached`)
      throw new FocusError('unavailable')
    }

    if (status < 200 || status > 299) {
      const failure = errorFromResponse(status, text)
      if (failure.code === 'unauthorized' || failure.code === 'expired' || failure.code === 'revoked') {
        credentials.forget()
      }
      log(`${method} request refused: ${failure.code} (HTTP ${status})`)
      throw failure
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      log(`${method} answer was not JSON (HTTP ${status})`)
      throw new FocusError('bad_response')
    }
    const result = schema.safeParse(parsed)
    if (!result.success) {
      const where = result.error.issues
        .slice(0, 3)
        .map((issue) => issue.path.map((part) => (typeof part === 'number' ? '[]' : String(part))).join('.'))
        .join(', ')
      log(`${method} answer did not match the agreed format (at: ${where || 'top level'})`)
      throw new FocusError('bad_response')
    }
    return result.data
  }

  return {
    origin: config.origin,
    get: (schema, path, query, signal) => call(schema, 'GET', path, query, undefined, signal),
    post: (schema, path, body, signal) => call(schema, 'POST', path, undefined, body, signal),
  }
}
