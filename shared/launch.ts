// Launch links: the addresses a browser opens when someone clicks an application tile.
// This file is pure (no Node, no network), so the server and the interface use the same rule.
// Nothing here contacts anything. The only question is whether the link is safe to put in a page.
// A link is either accepted exactly as written or refused with a reason; it is never repaired.

export type LaunchRefusal = 'empty' | 'too_long' | 'whitespace' | 'not_a_link' | 'scheme' | 'credentials' | 'no_host'

export type LaunchLinkResult =
  { ok: true; url: string; scheme: string; host: string } | { ok: false; code: LaunchRefusal; reason: string }

export interface LaunchLinkOptions {
  /** Extra schemes the owner chose to allow, such as "ssh" or "vnc". http and https are always
   *  allowed. Schemes that can run code or read local files can never be added. */
  extraSchemes?: string[]
}

const MAX_LENGTH = 2048
/** Never allowed, whatever is configured: these run script, carry content inline or open local files. */
const NEVER = new Set([
  'javascript',
  'data',
  'vbscript',
  'file',
  'blob',
  'about',
  'view-source',
  'filesystem',
  'jar',
  'resource',
  'chrome',
  'chrome-extension',
  'moz-extension',
  'ms-appx',
  'wyciwyg',
  'livescript',
  'mhtml',
  'intent',
])

/** Every kind of link a tile may open here: http and https, and the extra ones the owner allowed
 *  that can be allowed at all. Lower case, without the colon. */
export function allowedLaunchSchemes(extraSchemes: string[] = []): string[] {
  const extra = extraSchemes.map((s) => s.toLowerCase().replace(/:$/, '')).filter((s) => s && !NEVER.has(s))
  return [...new Set(['http', 'https', ...extra])]
}

export function validateLaunchLink(input: unknown, options: LaunchLinkOptions = {}): LaunchLinkResult {
  if (typeof input !== 'string' || input.length === 0) {
    return { ok: false, code: 'empty', reason: 'Enter a link, for example https://photos.home.example' }
  }
  if (input.length > MAX_LENGTH) return { ok: false, code: 'too_long', reason: 'The link is too long.' }
  // Browsers drop tabs and line breaks inside a link, which is how "java\nscript:" gets through filters.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are exactly what is refused here
  if (/[\u0000-\u0020\u007f-\u009f\u2028\u2029\ufeff]/.test(input)) {
    return {
      ok: false,
      code: 'whitespace',
      reason: 'The link contains spaces or hidden characters. Remove them and try again.',
    }
  }
  if (input.includes('\\')) {
    return { ok: false, code: 'not_a_link', reason: 'The link contains a backslash. Use forward slashes.' }
  }
  const m = /^([a-z][a-z0-9+.-]*):/i.exec(input)
  if (!m) {
    return {
      ok: false,
      code: 'not_a_link',
      reason: 'The link has to start with http:// or https://',
    }
  }
  const scheme = m[1].toLowerCase()
  const web = scheme === 'http' || scheme === 'https'
  const extra = (options.extraSchemes ?? []).map((s) => s.toLowerCase().replace(/:$/, ''))
  if (NEVER.has(scheme) || (!web && !extra.includes(scheme))) {
    return {
      ok: false,
      code: 'scheme',
      reason: `Links that start with "${scheme}:" are not allowed. Use http:// or https://`,
    }
  }
  let url: URL
  try {
    url = new URL(input)
  } catch {
    return { ok: false, code: 'not_a_link', reason: 'That is not a complete link.' }
  }
  if (url.protocol !== `${scheme}:`) return { ok: false, code: 'not_a_link', reason: 'That is not a complete link.' }
  if (web && !/^https?:\/\/[^/]/i.test(input)) {
    return { ok: false, code: 'not_a_link', reason: 'The link has to start with http:// or https://' }
  }
  if (url.username !== '' || url.password !== '' || (web && /^[a-z]+:\/\/[^/?#]*@/i.test(input))) {
    return {
      ok: false,
      code: 'credentials',
      reason:
        'The link contains a user name or password. Remove them: links are shown on the page and kept in history.',
    }
  }
  if (web && !url.hostname) return { ok: false, code: 'no_host', reason: 'The link has no host name.' }
  return { ok: true, url: input, scheme, host: url.hostname.toLowerCase() }
}
