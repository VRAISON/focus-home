// JSON-RPC 2.0 over an outbound WebSocket, for integrations whose only interface is a socket.
// One call at a time per message (no batches), every call has a time limit, and message size is
// bounded by the socket underneath. The connection itself is made by ./client.ts under the
// outbound policy; nothing here opens a connection of its own.
import { getDefaultOutboundClient, type OutboundClient, type OutboundWebSocketOptions } from './client.ts'
import { OutboundError } from './errors.ts'

/** An error the far end reported for one call. `message` is the far end's own text, shortened:
 *  treat it as untrusted and do not show it without care. */
export class JsonRpcError extends Error {
  readonly code: number
  readonly data?: unknown
  constructor(code: number, message: string, data?: unknown) {
    super(message)
    this.name = 'JsonRpcError'
    this.code = code
    this.data = data
  }
}

export interface JsonRpcSessionOptions extends OutboundWebSocketOptions {
  /** Limit for each call to be answered. Default 10 seconds. */
  callTimeoutMs?: number
  /** Calls allowed to be waiting for an answer at once. Default 16. */
  maxPending?: number
}

export interface JsonRpcSession {
  readonly destination: string
  readonly remoteAddress: string
  readonly closed: boolean
  /** Sends one request and waits for its answer. Rejects with JsonRpcError when the far end
   *  reports an error, and with OutboundError for a timeout, a lost connection or a bad answer. */
  call<T = unknown>(method: string, params?: unknown, options?: { timeoutMs?: number }): Promise<T>
  close(): Promise<void>
}

interface Pending {
  resolve: (value: any) => void
  reject: (err: Error) => void
  timer: NodeJS.Timeout
}

const MAX_CALL_TIMEOUT_MS = 60_000

export async function jsonRpcSession(
  url: string | URL,
  options: JsonRpcSessionOptions,
  client: OutboundClient = getDefaultOutboundClient(),
): Promise<JsonRpcSession> {
  const { callTimeoutMs, maxPending, ...socketOptions } = options
  const defaultTimeout = Math.min(MAX_CALL_TIMEOUT_MS, Math.max(1, Math.floor(callTimeoutMs ?? 10_000)))
  const pendingLimit = Math.min(256, Math.max(1, Math.floor(maxPending ?? 16)))
  const socket = await client.webSocket(url, socketOptions)
  const destination = socket.destination
  const pending = new Map<number, Pending>()
  let nextId = 1

  const failAll = (err: Error) => {
    for (const p of pending.values()) {
      clearTimeout(p.timer)
      p.reject(err)
    }
    pending.clear()
  }
  const lost = () => new OutboundError('connect', `The connection to ${destination} is closed.`, { destination })
  const broken = (why: string) => {
    const err = new OutboundError('protocol', `${destination} sent an answer that could not be read (${why}).`, {
      destination,
    })
    failAll(err)
    void socket.close()
  }

  socket.onClose((reason) => failAll(reason ?? lost()))
  socket.onMessage((text) => {
    let message: any
    try {
      message = JSON.parse(text)
    } catch {
      return broken('not JSON')
    }
    if (Array.isArray(message)) return broken('a batch')
    if (message === null || typeof message !== 'object' || message.jsonrpc !== '2.0') return broken('not JSON-RPC 2.0')
    // A message with a method is a notification or a request from the far end: not used, ignored.
    if (typeof message.method === 'string') return
    const entry = typeof message.id === 'number' ? pending.get(message.id) : undefined
    // An answer to a call that already timed out, or to nothing we asked: ignored.
    if (!entry) return
    pending.delete(message.id)
    clearTimeout(entry.timer)
    if (message.error !== undefined && message.error !== null) {
      const e = message.error
      const code = typeof e?.code === 'number' ? e.code : -32000
      const words = typeof e?.message === 'string' ? e.message.slice(0, 300) : 'The request was refused.'
      entry.reject(new JsonRpcError(code, words, e?.data))
    } else if ('result' in message) {
      entry.resolve(message.result)
    } else {
      entry.reject(
        new OutboundError('protocol', `${destination} sent an answer that could not be read (no result).`, {
          destination,
        }),
      )
    }
  })

  return {
    destination,
    get remoteAddress() {
      return socket.remoteAddress
    },
    get closed() {
      return socket.closed
    },
    call<T>(method: string, params?: unknown, callOptions: { timeoutMs?: number } = {}): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        if (typeof method !== 'string' || method.length === 0 || method.length > 200) {
          return reject(new OutboundError('invalid_request', 'A call needs a method name.', { destination }))
        }
        if (params !== undefined && (params === null || typeof params !== 'object')) {
          return reject(new OutboundError('invalid_request', 'Call parameters must be a list or an object.'))
        }
        if (pending.size >= pendingLimit) {
          return reject(
            new OutboundError('busy', `Too many calls to ${destination} are already waiting.`, { destination }),
          )
        }
        const id = nextId++
        const limit = Math.min(MAX_CALL_TIMEOUT_MS, Math.max(1, Math.floor(callOptions.timeoutMs ?? defaultTimeout)))
        try {
          socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) }))
        } catch (err) {
          return reject(err as Error)
        }
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(
            new OutboundError(
              'timeout',
              `${destination} did not answer within ${Math.round(limit / 100) / 10} seconds.`,
              {
                destination,
              },
            ),
          )
        }, limit)
        pending.set(id, { resolve, reject, timer })
      })
    },
    async close() {
      failAll(lost())
      await socket.close()
    },
  }
}
