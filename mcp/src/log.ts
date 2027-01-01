// Diagnostics go to stderr only. stdout carries the protocol and nothing else.
// Every line passes through `redact`, so a credential can never be written by accident.

import { CREDENTIAL_PREFIX } from '../../shared/assistant-api.ts'

const secrets = new Set<string>()

/** Remember a secret value so it is removed from anything written later. */
export function protect(secret: string): void {
  if (secret.length >= 8) secrets.add(secret)
}

const TOKEN_SHAPE = new RegExp(`${CREDENTIAL_PREFIX}[A-Za-z0-9_-]{8,}`, 'g')

export function redact(text: string): string {
  let out = text
  for (const secret of secrets) out = out.split(secret).join('[credential]')
  return out.replace(TOKEN_SHAPE, '[credential]').replace(/(bearer\s+)[^\s"']+/gi, '$1[credential]')
}

export function log(message: string): void {
  process.stderr.write(`focus-mcp: ${redact(message)}\n`)
}

/** Anything a library prints with `console.log` would corrupt the protocol stream. Send it to stderr. */
export function keepStdoutClean(): void {
  const toStderr = (...parts: unknown[]) => log(parts.map((p) => (typeof p === 'string' ? p : String(p))).join(' '))
  console.log = toStderr
  console.info = toStderr
  console.debug = toStderr
  console.warn = toStderr
  console.error = toStderr
}
