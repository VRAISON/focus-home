// Turns configuration the user already has into candidate dashboard entries.
// Nothing here touches the network: every parser works on text the administrator supplied.
import YAML from 'yaml'
import { slug } from '../shared/defaults.ts'
import { validateLaunchLink } from '../shared/launch.ts'
import { suggest, urlKey } from '../shared/suggest.ts'
import type { AppEntry, Category, ImportCandidate, ImportResult } from '../shared/types.ts'

export type ImportKind =
  'auto' | 'bookmarks' | 'homepage' | 'compose' | 'proxy' | 'dns' | 'urls' | 'csv' | 'json' | 'yaml'

export interface ImportOptions {
  /** Host name used for Docker Compose port mappings, for example "nas.home.example". */
  baseHost?: string
  existing?: AppEntry[]
  categories?: Category[]
  /** Extra link schemes the owner allowed (FOCUS_LINK_SCHEMES), beyond http and https. */
  linkSchemes?: string[]
}

interface Raw {
  name: string
  url: string
  description?: string
  icon?: string
  category?: string
  tags?: string[]
  note?: string
}

export function detectKind(content: string, filename = ''): Exclude<ImportKind, 'auto'> {
  const head = content.slice(0, 4000),
    f = filename.toLowerCase()
  if (/NETSCAPE-Bookmark-file|<DT><A\s+HREF/i.test(head)) return 'bookmarks'
  if (f.endsWith('.csv')) return 'csv'
  const t = content.trim()
  if (t.startsWith('{') || t.startsWith('[')) {
    try {
      JSON.parse(t)
      return 'json'
    } catch {
      /* not JSON */
    }
  }
  if (/^\s*server\s*\{|server_name\s+/m.test(content) || /^\S+\s*\{\s*$[\s\S]*reverse_proxy/m.test(content))
    return 'proxy'
  if (/^\s*services\s*:/m.test(content) && /^\s+(image|build|ports|container_name)\s*:/m.test(content)) return 'compose'
  if (/^\s*-\s+[^:\n]+:\s*\n\s+-\s+[^:\n]+:\s*\n\s+(href|icon|description|abbr)\s*:/m.test(content)) return 'homepage'
  if (/\s(IN\s+)?(A|AAAA|CNAME)\s+\S+/.test(head) && !/https?:\/\//.test(head)) return 'dns'
  if (/^[^,\n]*\b(name|title)\b[^,\n]*,[^\n]*\burl\b/i.test(t.split('\n')[0] ?? '')) return 'csv'
  if (f.endsWith('.yaml') || f.endsWith('.yml')) return 'yaml'
  if (/^\s*(profiles|apps|categories)\s*:/m.test(content) || /^\s*-\s+(name|url)\s*:/m.test(content)) return 'yaml'
  return 'urls'
}

export function parseImport(
  content: string,
  kind: ImportKind = 'auto',
  opts: ImportOptions = {},
  filename = '',
): ImportResult {
  const k = kind === 'auto' ? detectKind(content, filename) : kind
  const warnings: string[] = []
  let raw: Raw[] = []
  try {
    raw = (
      {
        bookmarks,
        homepage,
        compose: (c: string) => compose(c, opts.baseHost, warnings),
        proxy,
        dns,
        urls,
        csv,
        json: (c: string) => fromData(JSON.parse(c), opts, warnings),
        yaml: (c: string) => fromData(YAML.parse(c), opts, warnings),
      } as Record<string, (c: string) => Raw[]>
    )[k](content)
  } catch (err: any) {
    warnings.push(`Could not read this as ${k}: ${err?.message ?? err}`)
  }
  return { kind: k, candidates: finish(raw, k, opts), warnings }
}

function finish(raw: Raw[], source: string, opts: ImportOptions): ImportCandidate[] {
  const cats = opts.categories ?? []
  const existing = new Map((opts.existing ?? []).map((a) => [urlKey(a.url), a.id]))
  const seen = new Map<string, string>()
  const out: ImportCandidate[] = []
  for (const r of raw) {
    const written = String(r.url ?? '').trim()
    if (!written) continue
    // A link is taken as a web address where it can be, and otherwise exactly as written. Either
    // way it must pass the one rule for launch links. One that does not is still listed, with the
    // reason, so the owner sees that it was in the file and why it is left out.
    const url = normalizeUrl(written) || written
    const checked = validateLaunchLink(url, { extraSchemes: opts.linkSchemes })
    if (!checked.ok) {
      out.push({
        name: r.name?.trim() || 'Unnamed entry',
        url: written,
        source,
        note: r.note,
        problem: { code: checked.code, reason: checked.reason },
        importable: false,
      })
      continue
    }
    const s = suggest(r.name, url)
    const key = urlKey(url)
    // A folder or group name from the source wins when it matches an existing category.
    const named = r.category
      ? cats.find((c) => c.name.toLowerCase() === r.category!.toLowerCase() || c.id === slug(r.category!))
      : undefined
    const categoryId = named?.id ?? (r.category && !isGenericFolder(r.category) ? slug(r.category) : s.categoryId)
    const categoryName =
      named?.name ??
      cats.find((c) => c.id === categoryId)?.name ??
      (r.category && !isGenericFolder(r.category) ? r.category : undefined)
    out.push({
      name: s.name,
      url,
      description: r.description?.trim() || undefined,
      icon: r.icon || s.icon || undefined,
      categoryId,
      categoryName,
      tags: [...new Set([...(r.tags ?? []), ...s.tags])].filter(Boolean),
      source,
      note: r.note,
      duplicateOf: existing.get(key) ?? seen.get(key),
    })
    if (!seen.has(key)) seen.set(key, url)
  }
  return out
}

const isGenericFolder = (n: string) =>
  /^(bookmarks( bar| menu)?|other bookmarks|favorites( bar)?|imported|mobile bookmarks|toolbar|unsorted bookmarks)$/i.test(
    n.trim(),
  )

export function normalizeUrl(input: string): string {
  let u = String(input ?? '').trim()
  if (!u || /^(javascript|data|file|chrome|about|edge|place):/i.test(u)) return ''
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(u))
    u = (/^(localhost|[\d.]+|[^/]*\.(lan|local|home|internal))(:\d+)?(\/|$)/i.test(u) ? 'http://' : 'https://') + u
  try {
    const p = new URL(u)
    return p.protocol === 'http:' || p.protocol === 'https:' ? p.toString() : ''
  } catch {
    return ''
  }
}

// ---- Browser bookmark export (Netscape format, written by every major browser) ----
function bookmarks(html: string): Raw[] {
  const out: Raw[] = []
  const stack: string[] = []
  const re = /<DT><H3[^>]*>([^<]*)<\/H3>|<\/DL>|<DT><A\s+([^>]*)>([^<]*)<\/A>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(html))) {
    if (m[1] !== undefined) stack.push(decode(m[1]))
    else if (m[0].toUpperCase() === '</DL>') stack.pop()
    else {
      const href = /HREF="([^"]*)"/i.exec(m[2])?.[1] ?? ''
      const tags = /TAGS="([^"]*)"/i.exec(m[2])?.[1]
      const folder = [...stack].reverse().find((f) => !isGenericFolder(f))
      out.push({
        name: decode(m[3]),
        url: decode(href),
        category: folder,
        tags: tags ? tags.split(',').map((t) => t.trim()) : undefined,
      })
    }
  }
  return out
}
const decode = (s: string) =>
  s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim()

// ---- Homepage (gethomepage.dev) services.yaml and bookmarks.yaml ----
function homepage(text: string): Raw[] {
  const doc = YAML.parse(text)
  const out: Raw[] = []
  for (const group of Array.isArray(doc) ? doc : [])
    for (const [groupName, items] of Object.entries(group ?? {})) {
      for (const item of Array.isArray(items) ? items : [])
        for (const [name, body] of Object.entries(item ?? {})) {
          const b: any = Array.isArray(body) ? body[0] : body
          if (!b || typeof b !== 'object') continue
          if (!b.href && Array.isArray(body) === false && Object.values(b).every((v) => Array.isArray(v))) continue
          out.push({
            name,
            url: b.href ?? '',
            description: b.description,
            icon: homepageIcon(b.icon),
            category: groupName,
          })
        }
    }
  return out
}
function homepageIcon(icon?: string): string | undefined {
  if (!icon || /^https?:|^\//.test(icon)) return undefined
  const base = icon.replace(/\.(png|svg|webp)$/i, '')
  if (base.startsWith('si-')) return `si:${base.slice(3).split('-#')[0]}`
  if (base.startsWith('mdi-')) return undefined
  return `di:${base}`
}

// ---- Docker Compose ----
function compose(text: string, baseHost = 'localhost', warnings: string[]): Raw[] {
  const doc = YAML.parse(text)
  const out: Raw[] = []
  for (const [svc, def] of Object.entries<any>(doc?.services ?? {})) {
    const labels = labelMap(def?.labels)
    const name = labels['homepage.name'] ?? def?.container_name ?? svc
    const description = labels['homepage.description']
    let url = labels['homepage.href'] ?? ''
    if (!url) {
      // A reverse-proxy rule in the labels is the address people actually use.
      const rule = Object.entries(labels).find(([k]) => /^traefik\.http\.routers\..*\.rule$/.test(k))?.[1]
      const host = rule && /Host\(\s*`([^`]+)`/.exec(rule)?.[1]
      if (host) url = `https://${host}`
      else if (labels.caddy) url = `https://${labels.caddy.split(/[\s,]+/)[0]}`
    }
    if (!url) {
      const port = firstWebPort(def?.ports)
      if (port) url = `${port.https ? 'https' : 'http'}://${baseHost}:${port.host}`
    }
    if (!url) {
      warnings.push(`"${svc}" publishes no port and has no address label, so it was skipped.`)
      continue
    }
    out.push({
      name,
      url,
      description,
      icon: homepageIcon(labels['homepage.icon']),
      category: labels['homepage.group'],
      tags: ['docker'],
    })
  }
  return out
}
function labelMap(labels: unknown): Record<string, string> {
  if (Array.isArray(labels))
    return Object.fromEntries(
      labels.map((l) => {
        const s = String(l)
        const i = s.indexOf('=')
        return i < 0 ? [s, ''] : [s.slice(0, i), s.slice(i + 1)]
      }),
    )
  return labels && typeof labels === 'object'
    ? Object.fromEntries(Object.entries(labels as object).map(([k, v]) => [k, String(v)]))
    : {}
}
const NON_WEB = new Set([22, 25, 53, 110, 143, 465, 587, 993, 995, 1883, 3306, 5432, 6379, 27017, 9092, 11211, 2222])
function firstWebPort(ports: unknown): { host: number; https: boolean } | null {
  for (const p of Array.isArray(ports) ? ports : []) {
    let host: number | undefined, container: number | undefined
    if (typeof p === 'object' && p) {
      host = Number((p as any).published)
      container = Number((p as any).target)
    } else {
      const parts = String(p).split('/')[0].split(':')
      if (parts.length < 2) continue // a container-only port is not reachable from the network
      host = Number(parts[parts.length - 2].split('-')[0])
      container = Number(parts[parts.length - 1].split('-')[0])
    }
    if (!host || NON_WEB.has(container ?? 0) || NON_WEB.has(host)) continue
    return { host, https: container === 443 || container === 8443 || host === 443 || host === 8443 }
  }
  return null
}

// ---- Reverse proxy configuration: nginx (and Nginx Proxy Manager's files) or a Caddyfile ----
function proxy(text: string): Raw[] {
  const out: Raw[] = []
  if (/server_name\s+/.test(text)) {
    for (const block of text.split(/(?=^\s*server\s*\{)/m)) {
      const names = /server_name\s+([^;]+);/.exec(block)?.[1]?.trim().split(/\s+/) ?? []
      const https = /listen\s+[^;]*443/.test(block)
      for (const n of names) {
        if (!n || n === '_' || n.includes('*') || n.startsWith('~')) continue
        out.push({ name: n, url: `${https ? 'https' : 'http'}://${n}`, tags: ['proxy'] })
      }
    }
    return out
  }
  // Caddyfile: "host.example, other.example {" site blocks.
  for (const m of text.matchAll(/^([^\s#{][^{\n]*)\{\s*$/gm)) {
    for (const site of m[1]
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)) {
      if (site.startsWith('(') || site.startsWith(':') || site.includes('*')) continue
      out.push({
        name: site.replace(/^https?:\/\//, ''),
        url: /^http:\/\//.test(site) ? site : `https://${site.replace(/^https:\/\//, '')}`,
        tags: ['proxy'],
      })
    }
  }
  return out
}

// ---- DNS records the user pasted: zone file lines, "name TYPE value" tables, or AWS Route 53 JSON ----
function dns(text: string): Raw[] {
  const out: Raw[] = []
  for (const line of text.split('\n')) {
    const l = line.replace(/;.*$/, '').trim()
    if (!l) continue
    const m = /^(\S+)\s+(?:\d+\s+)?(?:IN\s+)?(A|AAAA|CNAME|ALIAS)\s+(\S+)/i.exec(l)
    if (!m) continue
    const r = dnsRecord(m[1], m[2], m[3])
    if (r) out.push(r)
  }
  return dedupeBy(out, (r) => r.url)
}
function dnsRecord(name: string, type: string, value: string): Raw | null {
  const n = name.replace(/\\052/g, '*').replace(/\.$/, '')
  if (
    !n.includes('.') ||
    n.includes('*') ||
    n.startsWith('_') ||
    /_domainkey|acm-validations|dkim|^(mail|smtp|imap|autodiscover)\./.test(n)
  )
    return null
  return {
    name: n,
    url: `https://${n}`,
    tags: ['dns'],
    note: `From a DNS ${type.toUpperCase()} record pointing to ${value.replace(/\.$/, '')}. Check that it is a web page.`,
  }
}

// ---- Plain list of addresses ----
function urls(text: string): Raw[] {
  const out: Raw[] = []
  for (const line of text.split('\n')) {
    const l = line.trim()
    if (!l || l.startsWith('#')) continue
    const m = /(https?:\/\/\S+)/.exec(l)
    if (m) {
      out.push({
        name: l
          .replace(m[1], '')
          .replace(/[\s\-–—|,:\t]+$/, '')
          .replace(/^[\s\-–—|,:\t]+/, ''),
        url: m[1].replace(/[),.;]+$/, ''),
      })
      continue
    }
    // A line that is some other kind of link ("javascript:...", "file:///...", "ssh://host") is
    // passed on as written. The one rule for launch links then accepts it or lists it as refused
    // with the reason; it is never dropped without a word.
    const found = /(?:^|[\s,|])([a-z][a-z0-9+.-]*:\S+)/i.exec(l)?.[1]
    const other = found && !/^[a-z0-9.-]+:\d+(\/\S*)?$/i.test(found) ? found : undefined
    if (other) {
      out.push({
        name: l
          .replace(other, '')
          .replace(/[\s\-–—|,:\t]+$/, '')
          .replace(/^[\s\-–—|,:\t]+/, ''),
        url: other,
      })
      continue
    }
    const parts = l.split(/\s*[,|\t]\s*/)
    const addr = parts.find(
      (p) =>
        /^[a-z0-9.-]+\.[a-z]{2,}(:\d+)?(\/\S*)?$/i.test(p) ||
        /^[\d.]+(:\d+)?(\/\S*)?$/.test(p) ||
        /^localhost(:\d+)?/.test(p),
    )
    if (addr) out.push({ name: parts.filter((p) => p !== addr).join(' '), url: addr })
  }
  return out
}

// ---- CSV with a header row: name,url[,description,category,tags,icon] ----
function csv(text: string): Raw[] {
  const rows = parseCsv(text)
  if (rows.length < 2) return []
  const head = rows[0].map((h) => h.trim().toLowerCase())
  const col = (...names: string[]) => head.findIndex((h) => names.includes(h))
  const iName = col('name', 'title', 'app', 'service'),
    iUrl = col('url', 'href', 'address', 'link'),
    iDesc = col('description', 'desc', 'notes'),
    iCat = col('category', 'group', 'folder'),
    iTags = col('tags', 'labels'),
    iIcon = col('icon')
  if (iUrl < 0) throw new Error('the file needs a column named "url"')
  return rows
    .slice(1)
    .filter((r) => r[iUrl])
    .map((r) => ({
      name: iName >= 0 ? (r[iName] ?? '') : '',
      url: r[iUrl],
      description: iDesc >= 0 ? r[iDesc] : undefined,
      category: iCat >= 0 ? r[iCat] || undefined : undefined,
      tags:
        iTags >= 0 && r[iTags]
          ? r[iTags]
              .split(/[;|]/)
              .map((t) => t.trim())
              .filter(Boolean)
          : undefined,
      icon: iIcon >= 0 ? r[iIcon] || undefined : undefined,
    }))
}
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = [],
    cell = '',
    quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"'
          i++
        } else quoted = false
      } else cell += c
    } else if (c === '"') quoted = true
    else if (c === ',') {
      row.push(cell)
      cell = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(cell)
      cell = ''
      if (row.some((x) => x.trim())) rows.push(row)
      row = []
    } else cell += c
  }
  row.push(cell)
  if (row.some((x) => x.trim())) rows.push(row)
  return rows
}

// ---- JSON or YAML data in one of several known shapes ----
function fromData(doc: any, opts: ImportOptions, warnings: string[]): Raw[] {
  if (!doc) return []
  // A FOCUS Home export: one profile or several.
  const profiles = Array.isArray(doc.profiles) ? doc.profiles : doc.apps && doc.categories ? [doc] : null
  if (profiles)
    return profiles.flatMap((p: any) =>
      (p.apps ?? [])
        .filter((a: any) => !a.demo)
        .map((a: any) => ({
          name: a.name,
          url: a.url,
          description: a.description,
          icon: a.icon,
          tags: a.tags,
          category: (p.categories ?? []).find((c: any) => c.id === (a.categoryId ?? a.category))?.name ?? a.category,
        })),
    )
  // Docker Compose or Homepage that arrived as YAML.
  if (doc.services && typeof doc.services === 'object' && !Array.isArray(doc.services))
    return compose(YAML.stringify(doc), opts.baseHost, warnings)
  // AWS Route 53 "list-resource-record-sets" output.
  if (Array.isArray(doc.ResourceRecordSets))
    return dedupeBy(
      doc.ResourceRecordSets.filter((r: any) => ['A', 'AAAA', 'CNAME'].includes(r.Type))
        .map((r: any) =>
          dnsRecord(
            r.Name,
            r.AliasTarget ? 'ALIAS' : r.Type,
            r.AliasTarget?.DNSName ?? r.ResourceRecords?.[0]?.Value ?? '',
          ),
        )
        .filter(Boolean) as Raw[],
      (r) => r.url,
    )
  // Chrome's own "Bookmarks" file.
  if (doc.roots) {
    const out: Raw[] = []
    const walk = (n: any, folder?: string) => {
      if (n?.type === 'url') out.push({ name: n.name, url: n.url, category: folder })
      for (const c of n?.children ?? []) walk(c, n.name && !isGenericFolder(n.name) ? n.name : folder)
    }
    for (const r of Object.values(doc.roots)) walk(r)
    return out
  }
  const list: any[] = Array.isArray(doc)
    ? doc
    : Array.isArray(doc.items)
      ? doc.items
      : Array.isArray(doc.services)
        ? doc.services
        : Array.isArray(doc.apps)
          ? doc.apps
          : []
  if (!list.length && Array.isArray(doc) === false) {
    // A simple map of name -> address.
    const pairs = Object.entries(doc).filter(
      ([, v]) => typeof v === 'string' && /^(https?:\/\/|[\w.-]+\.[a-z]{2,})/i.test(v as string),
    )
    if (pairs.length) return pairs.map(([name, url]) => ({ name, url: url as string }))
  }
  // Homepage's nested list, if it was given as JSON or unusual YAML.
  if (
    list.length &&
    list.every((i) => i && typeof i === 'object' && Object.keys(i).length === 1 && Array.isArray(Object.values(i)[0]))
  )
    return homepage(YAML.stringify(list))
  return list.flatMap((i: any): Raw[] => {
    if (typeof i === 'string') return [{ name: '', url: i }]
    if (!i || typeof i !== 'object') return []
    // Nginx Proxy Manager's proxy host list.
    if (Array.isArray(i.domain_names))
      return i.domain_names.map((d: string) => ({
        name: d,
        url: `${i.certificate_id || i.ssl_forced ? 'https' : 'http'}://${d}`,
        tags: ['proxy'],
      }))
    const url = i.url ?? i.href ?? i.link ?? i.address ?? i.uri
    if (!url) return []
    return [
      {
        name: i.name ?? i.title ?? i.label ?? '',
        url,
        description: i.description ?? i.desc,
        icon: i.icon,
        category: i.category ?? i.group ?? i.folder,
        tags: Array.isArray(i.tags) ? i.tags : undefined,
      },
    ]
  })
}

function dedupeBy<T>(items: T[], key: (t: T) => string): T[] {
  const seen = new Set<string>()
  return items.filter((i) => {
    const k = key(i)
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}
