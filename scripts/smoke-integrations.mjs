#!/usr/bin/env node
// Operator-run smoke test for the TrueNAS and UniFi integrations.
//
// It runs ONE read-only poll of one provider against a device you name and prints which figures
// came back. It exists because these providers are tested against fixtures only: this is how an
// owner confirms them on real hardware and reports the version that worked.
//
//   node scripts/smoke-integrations.mjs --provider truenas --i-understand-this-contacts-my-device
//
// The address and the key are read from the environment, or asked for when missing. They are never
// taken from the command line (which other users of the machine can see) and never printed.
//
//   FOCUS_SMOKE_URL           address of the device, for example https://nas.home.example
//   FOCUS_SMOKE_API_KEY       the API key
//   FOCUS_SMOKE_USERNAME      TrueNAS only: the user the API key belongs to. Needed from TrueNAS 28 on,
//                             and recommended on 27 (it selects the sign-in that will remain)
//   FOCUS_SMOKE_SITE          UniFi only: site name, when the console has more than one
//   FOCUS_SMOKE_CA_FILE       optional PEM file with the certificate authority that signed the device's certificate
//   FOCUS_SMOKE_CERT_SHA256   optional SHA-256 fingerprint of the device's own certificate (for a self-signed one)
//   FOCUS_SMOKE_TIMEOUT_MS    optional upper limit for each request
//
// Certificate checking is never switched off. Every request goes through the server's own outbound
// layer (server/outbound). Only reads are made (GET requests; on TrueNAS 25.04 or later, sign-in and
// read calls over its JSON-RPC WebSocket at /api/current), only to the address given, and redirects
// are not followed. Values and the address are left out of the output unless
// --show-values is given. Needs Node 22.18 or later, run from a source checkout.
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { isIP } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const CONSENT = '--i-understand-this-contacts-my-device'
const PROVIDERS = ['truenas', 'unifi']

const out = (line = '') => process.stdout.write(`${line}\n`)
const fail = (line, code = 1) => {
  process.stderr.write(`${line}\n`)
  process.exit(code)
}

const usage = `Usage: node scripts/smoke-integrations.mjs --provider <${PROVIDERS.join('|')}> ${CONSENT} [--show-values]

Runs one read-only poll against your own device and prints which figures came back.
The address and key come from FOCUS_SMOKE_URL and FOCUS_SMOKE_API_KEY, or are asked for.
They are never accepted as arguments. See the top of this file and docs/COMPATIBILITY.md.`

// ── arguments ────────────────────────────────────────────────────────────────────────────────
const args = process.argv.slice(2)
if (args.includes('--help') || args.includes('-h')) {
  out(usage)
  process.exit(0)
}
let provider = null
let showValues = false
let consent = false
for (let i = 0; i < args.length; i++) {
  const a = args[i]
  if (a === CONSENT) consent = true
  else if (a === '--show-values') showValues = true
  else if (a === '--provider') provider = args[++i] ?? null
  else if (a.startsWith('--provider=')) provider = a.slice('--provider='.length)
  else {
    // Anything else might be an address or a key typed by mistake: do not repeat it.
    fail(`Argument ${i + 1} was not understood. The address and the key are never given as arguments.\n\n${usage}`, 2)
  }
}
if (!consent) {
  fail(
    `Nothing was contacted.\n\nThis test sends requests, with your API key, to a device on your network. Run it again with\n  ${CONSENT}\nonce you have read what it does.\n\n${usage}`,
    2,
  )
}
if (!PROVIDERS.includes(provider)) fail(`Choose a provider with --provider: ${PROVIDERS.join(' or ')}.\n\n${usage}`, 2)

// ── input: environment first, then a prompt ──────────────────────────────────────────────────
function ask(question, { hidden = false } = {}) {
  if (!process.stdin.isTTY) {
    fail(`${question.trim()} is not set and there is no terminal to ask on. Set the environment variable instead.`, 2)
  }
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true })
    if (hidden) {
      // Show the question, then nothing of what is typed.
      rl._writeToOutput = (text) => {
        if (text.includes(question)) process.stdout.write(question)
      }
    }
    rl.question(question, (answer) => {
      rl.close()
      if (hidden) process.stdout.write('\n')
      resolve(answer.trim())
    })
  })
}
const fromEnv = (name) => (process.env[name] ?? '').trim()

const address = fromEnv('FOCUS_SMOKE_URL') || (await ask('Device address (FOCUS_SMOKE_URL): '))
const apiKey =
  fromEnv('FOCUS_SMOKE_API_KEY') || (await ask('API key (FOCUS_SMOKE_API_KEY, not shown): ', { hidden: true }))
const site = fromEnv('FOCUS_SMOKE_SITE')
const username = fromEnv('FOCUS_SMOKE_USERNAME')
if (!address || !apiKey) fail('An address and a key are both needed. Nothing was contacted.', 2)

let target
try {
  target = new URL(address)
} catch {
  fail('The address is not a complete address. It should look like https://nas.home.example. Nothing was contacted.', 2)
}
if (target.username || target.password)
  fail('Leave user names and passwords out of the address. Nothing was contacted.', 2)

/** Replaces the address and the key wherever they might appear in text that is about to be printed. */
const redact = (textToPrint) => {
  let s = String(textToPrint)
  for (const secret of [apiKey, address, target.host, target.hostname, username]) {
    if (secret && secret.length > 2) s = s.split(secret).join('[not shown]')
  }
  return s
}

// ── the one destination this run may contact, and how its certificate is trusted ─────────────
// Everything goes through the same outbound layer the server uses (server/outbound): certificates
// are always verified, redirects are never followed, answers are bounded in size and time, and
// nothing but the approved destination can be reached.
const major = Number(process.versions.node.split('.')[0])
if (major < 22) fail(`This test needs Node 22.18 or later (found ${process.versions.node}).`, 2)
const load = (file) =>
  import(file).catch((err) =>
    fail(
      `The server code could not be loaded. Run this from a source checkout with Node 22.18 or later. (${err?.code ?? 'load error'})`,
      2,
    ),
  )
const outbound = await load('../server/outbound/index.ts')
const { outboundContext } = await load('../server/integrations/index.ts')

if (target.protocol !== 'https:' && target.protocol !== 'http:')
  fail(
    'The address must start with https:// (or http:// for a practice device on this machine). Nothing was contacted.',
    2,
  )
const caFile = fromEnv('FOCUS_SMOKE_CA_FILE')
const pin = fromEnv('FOCUS_SMOKE_CERT_SHA256')
  .replace(/[^0-9a-f]/gi, '')
  .toLowerCase()
let caDir
if (caFile) {
  // The outbound layer reads authorities from a folder: give it one holding only this file.
  try {
    caDir = mkdtempSync(join(tmpdir(), 'focus-smoke-ca-'))
    copyFileSync(caFile, join(caDir, 'authority.pem'))
  } catch {
    fail('The file named in FOCUS_SMOKE_CA_FILE could not be read. Nothing was contacted.', 2)
  }
}
const cleanUp = () => {
  if (caDir) rmSync(caDir, { recursive: true, force: true })
}
process.on('exit', cleanUp)
if (pin) {
  if (pin.length !== 64)
    fail('FOCUS_SMOKE_CERT_SHA256 must be a SHA-256 fingerprint (64 hex digits). Nothing was contacted.', 2)
  if (target.protocol !== 'https:') fail('A certificate fingerprint only makes sense with an https:// address.', 2)
}

// This machine itself is contacted only when the address given is this machine (the practice
// device in tests/fixtures/integrations/server.ts). For any other address it stays refused.
const bareHost = target.hostname.replace(/^\[|\]$/g, '')
const onThisMachine = isIP(bareHost) !== 0 && outbound.classifyAddress(bareHost).class === 'loopback'
let approval
try {
  approval = outbound.createApproval({
    scheme: target.protocol.slice(0, -1),
    host: target.hostname,
    port: Number(target.port) || (target.protocol === 'https:' ? 443 : 80),
    // Running this against your own device is the approval, for this run and this destination only.
    allowPrivate: true,
    ...(onThisMachine ? { allowLoopback: true } : {}),
    ...(pin ? { tlsPinSha256: pin } : {}),
    approvedBy: 'smoke test',
  })
} catch (err) {
  fail(`${redact(err?.message ?? 'The address cannot be used.')} Nothing was contacted.`, 2)
}
const client = outbound.createOutboundClient({
  allowLoopback: onThisMachine,
  approvals: new outbound.MemoryApprovalStore([approval]),
  caDir,
})

// ── the PollContext: the server's own, limited to reads ───────────────────────────────────────
const limitMs = Number(fromEnv('FOCUS_SMOKE_TIMEOUT_MS')) || 0
const limited = (ms, fallback) => (limitMs > 0 ? Math.min(ms ?? fallback, limitMs) : (ms ?? fallback))
let requests = 0
let rpcCalls = 0
const inner = outboundContext(client, {})
/** The JSON-RPC methods a provider may call here: signing in, and reading. */
const RPC_READS = /^(auth\.login_ex|auth\.login_with_api_key|[a-z_.]+\.(info|query|get_instance|config))$/
const ctx = {
  memory: inner.memory,
  getText: (url, o = {}) => {
    if (o.method && o.method !== 'GET')
      throw new Error('The provider tried to make a request that is not a read. Refused.')
    requests++
    return inner.getText(url, { ...o, method: 'GET', body: undefined, timeoutMs: limited(o.timeoutMs, 8000) })
  },
  getJson: async (url, o = {}) =>
    JSON.parse(await ctx.getText(url, { ...o, headers: { accept: 'application/json', ...(o.headers ?? {}) } })),
  jsonRpc: (url, calls, o = {}) => {
    for (const call of calls) {
      if (!RPC_READS.test(call.method))
        throw new Error('The provider tried to make a call that is not a read. Refused.')
    }
    requests++
    rpcCalls += calls.length
    return inner.jsonRpc(url, calls, { timeoutMs: limited(o.timeoutMs, 8000) })
  },
}

// ── one poll ─────────────────────────────────────────────────────────────────────────────────
const mod = await load(`../server/integrations/${provider}.ts`)
const integration = mod[provider]
const config = { url: address, apiKey, ...(site ? { site } : {}), ...(username ? { username } : {}) }

out(`FOCUS Home integration smoke test: ${integration.name}`)
out(`Address: ${showValues ? target.origin : '[not shown]'}   Key: [not shown]`)
out('One read-only poll: GET requests, and on TrueNAS 25.04 or later read calls over its WebSocket API.')
out()

const via = () => (rpcCalls ? ` (JSON-RPC over WebSocket, ${rpcCalls} calls)` : '')
const started = Date.now()
let metrics
try {
  metrics = await integration.poll(config, ctx)
} catch (err) {
  const version = ctx.memory.productVersion
  out('Result: FAILED')
  out(`Kind: ${err?.kind ?? 'error'}`)
  out(`Message: ${redact(err?.message ?? 'Unknown error')}`)
  out(`Detected version: ${typeof version === 'string' ? redact(version) : 'not detected'}`)
  out(`Requests made: ${requests}${via()}, in ${Date.now() - started} ms`)
  process.exit(1)
}

const version = ctx.memory.productVersion
const present = metrics.filter((m) => m.value !== null && m.value !== undefined)
out(`Result: OK (${present.length} of ${metrics.length} figures present)`)
out(`Detected version: ${typeof version === 'string' ? redact(version) : 'not detected'}`)
out(`Requests made: ${requests}${via()}, in ${Date.now() - started} ms`)
out()
for (const m of metrics) {
  const has = m.value !== null && m.value !== undefined
  const shown = showValues && has ? `  ${m.value}${m.unit ? ` ${m.unit}` : ''}` : ''
  out(`  ${m.key.padEnd(18)} ${has ? 'present' : 'MISSING'}${shown}`)
}
const undeclared = integration.provides.filter((p) => !metrics.some((m) => m.key === p.key))
for (const p of undeclared) out(`  ${p.key.padEnd(18)} NOT RETURNED`)
out()
out('To report this result, copy the lines above (they contain no address and no key unless you')
out('used --show-values) together with the device model. See docs/COMPATIBILITY.md.')
