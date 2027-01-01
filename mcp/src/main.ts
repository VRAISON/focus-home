// focus-mcp: the bridge between an assistant (over stdio) and one FOCUS Home server (over HTTPS).
//
//   focus-mcp            start the server on stdin/stdout (this is what an MCP client runs)
//   focus-mcp login      store the credential (read from piped input, or typed without being shown)
//   focus-mcp test       check the connection and show what the credential may do
//   focus-mcp logout     remove the stored credential from this computer

import { WhoamiResponseSchema } from '../../shared/assistant-api.ts'
import { createBackend, FocusError } from './client.ts'
import { ConfigError, loadConfig, loadStoreConfig } from './config.ts'
import {
  CredentialError,
  credentialSource,
  deleteCredentialFile,
  deleteKeychain,
  normalizeCredential,
  promptHidden,
  readPiped,
  storeKeychainInteractive,
  writeCredentialFile,
} from './credential.ts'
import { protect, redact } from './log.ts'
import { serve } from './server.ts'
import { cleanText } from './text.ts'

declare const __FOCUS_MCP_VERSION__: string
const VERSION = typeof __FOCUS_MCP_VERSION__ === 'string' ? __FOCUS_MCP_VERSION__ : '0.0.0-dev'

const USAGE = `focus-mcp ${VERSION}: connects an assistant to one FOCUS Home server.

Usage:
  focus-mcp            Start the MCP server on stdin/stdout. An MCP client runs this for you.
  focus-mcp login      Store the credential. Paste it when asked, or pipe it in.
  focus-mcp test       Check the connection and show what the credential may do.
  focus-mcp logout     Remove the stored credential from this computer.
  focus-mcp --version
  focus-mcp --help

Settings (environment variables):
  FOCUS_URL                   Address of the FOCUS server, for example https://focus.home.example
  FOCUS_CREDENTIAL_FILE       Where the credential is kept. Default: ~/.config/focus-home/credential
  FOCUS_CREDENTIAL_STORE      "file" (default) or "keychain" (macOS)
  FOCUS_ALLOW_LOOPBACK_HTTP   Set to 1 to allow http://127.0.0.1 or http://localhost (development only)
  FOCUS_TIMEOUT_MS            How long to wait for the server. Default: 10000

The credential is never given as an argument or an environment variable.
`

const out = (line: string) => process.stdout.write(`${redact(line)}\n`)
const err = (line: string) => process.stderr.write(`${redact(line)}\n`)

async function login(): Promise<number> {
  const store = loadStoreConfig()
  if (store.store === 'keychain') {
    const { origin } = loadConfig()
    if (!process.stdin.isTTY) {
      err('Storing in the Keychain needs a terminal, because macOS asks for the credential itself.')
      return 1
    }
    err('macOS will now ask for the credential. Paste it and press Return. It is not shown.')
    if (!(await storeKeychainInteractive(origin))) {
      err('The credential was not stored.')
      return 1
    }
    out('Stored in the Keychain. Run "focus-mcp test" to check the connection.')
    return 0
  }
  const raw = process.stdin.isTTY
    ? await promptHidden('Paste the credential from Settings, Assistant access, then press Return (it is not shown): ')
    : await readPiped()
  const credential = normalizeCredential(raw)
  protect(credential)
  writeCredentialFile(store.credentialFile, credential)
  out(`Stored in ${store.credentialFile} (readable only by you). Run "focus-mcp test" to check the connection.`)
  return 0
}

async function logout(): Promise<number> {
  const store = loadStoreConfig()
  const removed =
    store.store === 'keychain' ? await deleteKeychain(loadConfig().origin) : deleteCredentialFile(store.credentialFile)
  out(removed ? 'The stored credential was removed from this computer.' : 'No stored credential was found.')
  out('This does not revoke it on the server. To do that, use Settings, Assistant access in FOCUS.')
  return 0
}

async function test(): Promise<number> {
  const config = loadConfig()
  const backend = createBackend(config, credentialSource(config), VERSION)
  try {
    const who = await backend.get(WhoamiResponseSchema, '/whoami')
    const days = Math.floor((Date.parse(who.credential.expiresAt) - Date.now()) / 86_400_000)
    out(
      `Connected to ${cleanText(who.server.name, 60)} ${cleanText(who.server.version, 40)} (assistant API v${who.apiVersion}).`,
    )
    out(`Credential name: ${JSON.stringify(cleanText(who.credential.name, 80))}`)
    out(`May read or do:  ${who.credential.scopes.join(', ')}`)
    out(`Layouts:         ${who.credential.layouts.length}`)
    out(`Expires:         ${who.credential.expiresAt} (${days < 1 ? 'in less than a day' : `in ${days} days`})`)
    out(`Checks run from: ${JSON.stringify(cleanText(who.observer, 80))}`)
    return 0
  } catch (error) {
    if (error instanceof FocusError) {
      err(`Not connected (${error.code}): ${error.message}`)
      return 1
    }
    throw error
  }
}

async function main(): Promise<number | null> {
  const args = process.argv.slice(2)
  const command = args[0] ?? 'serve'
  if (args.length > 1) {
    err('focus-mcp takes one command and no other arguments. The credential is never given as an argument.')
    return 2
  }
  switch (command) {
    case 'serve':
      await serve(loadConfig(), VERSION)
      return null
    case 'login':
      return login()
    case 'logout':
      return logout()
    case 'test':
      return test()
    case '--version':
    case '-v':
    case 'version':
      out(VERSION)
      return 0
    case '--help':
    case '-h':
    case 'help':
      out(USAGE)
      return 0
    default:
      err('Unknown command. Run "focus-mcp --help".')
      return 2
  }
}

main().then(
  (code) => {
    if (code !== null) process.exitCode = code
  },
  (error) => {
    if (error instanceof ConfigError || error instanceof CredentialError) err(`focus-mcp: ${error.message}`)
    else err(`focus-mcp: unexpected error (${error instanceof Error ? error.name : 'unknown'})`)
    process.exitCode = 1
  },
)
