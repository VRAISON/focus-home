// Loaded into the server under test with `node --import`. It makes sure a test server can never open
// a connection to anything but this machine: every attempt to reach another host is refused before any
// packet or name lookup leaves the process, and is written to a log the test harness reads.
// It knows nothing about FOCUS Home; it only patches Node's own networking.
import dns from 'node:dns'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import net from 'node:net'

const logFile = process.env.FOCUS_E2E_EGRESS_LOG

function isLoopback(host) {
  const h = String(host ?? '')
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
  return h === '' || h === 'localhost' || h === '::1' || h === '::ffff:127.0.0.1' || /^127\.\d+\.\d+\.\d+$/.test(h)
}

function record(kind, host, port) {
  if (!logFile) return
  try {
    fs.appendFileSync(
      logFile,
      `${JSON.stringify({ at: new Date().toISOString(), kind, host: String(host), port: port ?? null })}\n`,
    )
  } catch {
    // The log is evidence, not a dependency: never break the server because it could not be written.
  }
}

function refusal(host, port) {
  return Object.assign(
    new Error(`Blocked by the test harness: the server tried to reach ${host}${port ? `:${port}` : ''}`),
    {
      code: 'ECONNREFUSED',
      blockedByHarness: true,
    },
  )
}

const connect = net.Socket.prototype.connect
net.Socket.prototype.connect = function patchedConnect(...args) {
  // Node passes either (options, cb), (port, host, cb), (path, cb) or one pre-normalised [options, cb] array.
  let first = args[0]
  if (Array.isArray(first)) first = first[0]
  let host
  let port
  if (first && typeof first === 'object') {
    if (first.path) return connect.apply(this, args)
    host = first.host
    port = first.port
  } else if (typeof first === 'number' || /^\d+$/.test(String(first))) {
    port = Number(first)
    host = typeof args[1] === 'string' ? args[1] : undefined
  } else {
    return connect.apply(this, args)
  }
  if (isLoopback(host)) return connect.apply(this, args)
  record('connect', host, port)
  process.nextTick(() => this.destroy(refusal(host, port)))
  return this
}

const lookup = dns.lookup
dns.lookup = function patchedLookup(hostname, options, callback) {
  const cb = typeof options === 'function' ? options : callback
  if (isLoopback(hostname)) return lookup.call(dns, hostname, options, callback)
  record('lookup', hostname)
  const err = Object.assign(refusal(hostname), { code: 'ENOTFOUND', hostname })
  process.nextTick(() => cb?.(err))
  return {}
}
const lookupPromise = dns.promises.lookup
dns.promises.lookup = async function patchedLookupPromise(hostname, options) {
  if (isLoopback(hostname)) return lookupPromise.call(dns.promises, hostname, options)
  record('lookup', hostname)
  throw Object.assign(refusal(hostname), { code: 'ENOTFOUND', hostname })
}

syncBuiltinESMExports()
