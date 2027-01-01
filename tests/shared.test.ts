import { describe, expect, it } from 'vitest'
import { detectKind, normalizeUrl, parseCsv, parseImport } from '../server/importers.ts'
import { demoProfile, emptyProfile, normalizeProfile } from '../shared/defaults.ts'
import { fuzzyScore, scoreEntry, search } from '../shared/fuzzy.ts'
import { suggest, urlKey } from '../shared/suggest.ts'

describe('search', () => {
  const apps = [
    {
      name: 'Portainer',
      description: 'Containers and stacks',
      host: 'portainer.home.example',
      category: 'Compute',
      tags: ['docker'],
    },
    { name: 'Plex', description: 'Films and series', host: 'plex.home.example', category: 'Media' },
    {
      name: 'Grafana',
      description: 'Dashboards',
      host: 'grafana.home.example',
      category: 'Network',
      tags: ['metrics'],
    },
    {
      name: 'Nginx Proxy Manager',
      description: 'Hostnames and certificates',
      host: 'npm.home.example',
      category: 'Network',
      tags: ['proxy'],
    },
  ]
  const names = (q: string) => search(q, apps, (a) => a).map((r) => r.item.name)
  it('ranks a prefix above a scattered match', () => {
    expect(fuzzyScore('pl', 'Plex')).toBeGreaterThan(fuzzyScore('pl', 'Apple'))
    expect(names('p')[0]).toMatch(/^P/)
    expect(names('plex')).toEqual(['Plex'])
  })
  it('finds by tag, host, category and description', () => {
    expect(names('docker')).toEqual(['Portainer'])
    expect(names('npm')).toEqual(['Nginx Proxy Manager'])
    expect(names('media')).toEqual(['Plex'])
    expect(names('certificates')).toEqual(['Nginx Proxy Manager'])
  })
  it('tolerates skipped letters and needs every word to match', () => {
    expect(names('grfna')).toEqual(['Grafana'])
    expect(names('ngx mgr')).toEqual(['Nginx Proxy Manager'])
    expect(scoreEntry('plex zzz', apps[1])).toBe(0)
    expect(names('')).toEqual([])
  })
})

describe('suggestions', () => {
  it('recognises common self-hosted apps by address', () => {
    expect(suggest('', 'https://portainer.home.example')).toMatchObject({
      name: 'Portainer',
      icon: 'di:portainer',
      categoryId: 'compute',
    })
    expect(suggest('', 'https://git.corp.example')).toMatchObject({ icon: 'di:gitea', categoryId: 'dev' })
    expect(suggest('My Films', 'http://192.168.1.5:32400/web').name).toBe('My Films')
    expect(suggest('ix-plex-plex-1', 'http://nas:32400')).toMatchObject({ name: 'Plex', icon: 'di:plex' })
  })
  it('puts unknown local addresses under network and public ones under external', () => {
    expect(suggest('', 'http://192.168.1.40:8080').categoryId).toBe('network')
  })
  it('suggests no name for a bare address, unless the path gives a word', () => {
    expect(suggest('', 'http://192.0.2.10:8080').name).toBe('')
    expect(suggest('', 'http://127.0.0.1:18098/healthz').name).toBe('')
    expect(suggest('', 'http://192.168.1.20/admin/login').name).toBe('')
    expect(suggest('', 'http://[2001:db8::1]:8080/').name).toBe('')
    expect(suggest('', 'http://192.168.1.20:8080/recipes/').name).toBe('Recipes')
    expect(suggest('', 'http://192.168.1.20/garden-log/index.html').name).toBe('Garden Log')
    // A name that was given is kept, and a host name still gives one.
    expect(suggest('Pantry', 'http://192.168.1.20').name).toBe('Pantry')
    expect(suggest('', 'http://pantry.home.example').name).toBe('Pantry')
    expect(suggest('', 'http://192.168.1.40:8080').categoryId).toBe('network')
    expect(suggest('', 'https://example.org').categoryId).toBe('external')
  })
  it('treats scheme, www and a trailing slash as the same address', () => {
    expect(urlKey('https://www.Example.com/')).toBe(urlKey('http://example.com'))
    expect(urlKey('https://example.com/a')).not.toBe(urlKey('https://example.com/b'))
  })
})

describe('profiles', () => {
  it('marks every demo entry and fills missing settings', () => {
    const demo = demoProfile()
    expect(demo.apps.length).toBe(34)
    expect(demo.apps.every((a) => a.demo)).toBe(true)
    expect(demo.settings.demo).toBe(true)
    const p = normalizeProfile({
      name: 'X',
      apps: [
        { name: 'A', url: 'https://a', category: 'Tools' },
        { name: 'A', url: 'https://b', category: 'Tools' },
      ],
    })
    expect(p.settings.theme).toBe('graphite')
    expect(p.categories).toMatchObject([{ id: 'tools', name: 'Tools' }])
    expect(new Set(p.apps.map((a) => a.id)).size).toBe(2)
  })
})

describe('import', () => {
  // The groups a new, empty layout starts with.
  const cats = emptyProfile('home', 'Home').categories

  it('reads a browser bookmark export with folders and flags duplicates', () => {
    const html = `<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><p><DT><H3>Bookmarks bar</H3><DL><p>
      <DT><H3>Media &amp; Creative</H3><DL><p><DT><A HREF="http://nas.home.example:32400/web" ADD_DATE="1">Plex</A></DL><p>
      <DT><A HREF="https://github.com/">GitHub</A><DT><A HREF="https://www.github.com">GitHub again</A>
      <DT><A HREF="javascript:void(0)">Bookmarklet</A></DL><p></DL>`
    const r = parseImport(html, 'auto', { categories: cats })
    expect(r.kind).toBe('bookmarks')
    expect(r.candidates.map((c) => c.name)).toEqual(['Plex', 'GitHub', 'GitHub again', 'Bookmarklet'])
    // A link that cannot be opened safely is listed with the reason and can never be imported.
    expect(r.candidates[3]).toMatchObject({
      url: 'javascript:void(0)',
      importable: false,
      problem: { code: 'scheme' },
    })
    expect(r.candidates[0]).toMatchObject({ categoryId: 'media', icon: 'di:plex' })
    expect(r.candidates[1].duplicateOf).toBeUndefined()
    expect(r.candidates[2].duplicateOf).toBe('https://github.com/')
  })

  it('flags entries the dashboard already has', () => {
    const r = parseImport('https://plex.home.example', 'urls', {
      existing: [{ id: 'plex', name: 'Plex', url: 'https://plex.home.example/', categoryId: 'media' }],
    })
    expect(r.candidates[0].duplicateOf).toBe('plex')
  })

  it('reads Homepage services.yaml', () => {
    const y = `- Media:\n    - Plex:\n        href: http://plex.home.example\n        description: Films\n        icon: plex.png\n- Infra:\n    - Portainer:\n        href: https://portainer.home.example\n        icon: si-portainer\n`
    const r = parseImport(y)
    expect(r.kind).toBe('homepage')
    expect(r.candidates).toHaveLength(2)
    expect(r.candidates[0]).toMatchObject({
      name: 'Plex',
      url: 'http://plex.home.example/',
      description: 'Films',
      icon: 'di:plex',
    })
  })

  it('reads Docker Compose ports and proxy labels, and skips databases', () => {
    const y = `services:\n  grafana:\n    image: grafana/grafana\n    ports: ["3000:3000"]\n  db:\n    image: postgres:17\n    ports: ["5432:5432"]\n  app:\n    image: x\n    labels:\n      - traefik.http.routers.app.rule=Host(\`app.home.example\`)\n  worker:\n    image: y\n`
    const r = parseImport(y, 'auto', { baseHost: 'nas.home.example' })
    expect(r.kind).toBe('compose')
    expect(r.candidates.map((c) => c.url)).toEqual(['http://nas.home.example:3000/', 'https://app.home.example/'])
    expect(r.warnings.join(' ')).toContain('worker')
  })

  it('reads nginx server blocks and Nginx Proxy Manager exports', () => {
    const conf = `server {\n listen 80;\n listen 443 ssl;\n server_name git.home.example;\n}\nserver {\n listen 80;\n server_name old.home.example *.wild.example;\n}`
    expect(parseImport(conf).candidates.map((c) => c.url)).toEqual([
      'https://git.home.example/',
      'http://old.home.example/',
    ])
    const npm = JSON.stringify([
      { domain_names: ['n8n.home.example'], forward_host: '192.168.1.2', forward_port: 5678, certificate_id: 3 },
    ])
    expect(parseImport(npm).candidates[0]).toMatchObject({ url: 'https://n8n.home.example/', icon: 'di:n8n' })
  })

  it('reads DNS records and skips wildcards, mail and verification records', () => {
    const zone = `home.example. 300 IN A 192.168.1.1\n*.home.example. 300 IN A 192.168.1.1\nplex.home.example. IN CNAME nas.home.example.\nabc._domainkey.home.example. IN CNAME x.example.\nmail.home.example. A 192.168.1.9\nhome.lan. IN MX 10 mail.home.example.`
    const r = parseImport(zone)
    expect(r.kind).toBe('dns')
    expect(r.candidates.map((c) => c.url)).toEqual(['https://home.example/', 'https://plex.home.example/'])
    expect(r.candidates[0].note).toContain('Check that it is a web page')
  })

  it('reads CSV, URL lists and plain JSON', () => {
    expect(parseCsv('a,"b, c",d\n"x ""y""",,z')).toEqual([
      ['a', 'b, c', 'd'],
      ['x "y"', '', 'z'],
    ])
    const csv = parseImport(
      'name,url,category,tags\nNAS,"https://nas.home.example",Storage & Files,nas;zfs\n',
      'auto',
      { categories: cats },
      'apps.csv',
    )
    expect(csv.candidates[0]).toMatchObject({ name: 'NAS', categoryId: 'storage', tags: ['nas', 'zfs'] })
    // A bare name on a home-network suffix (.lan here, on purpose) is read as http; any other as https.
    const list = parseImport('Router - http://192.168.1.1\nnas.home.lan:8443\n# comment\nhttps://claude.ai\n')
    expect(list.kind).toBe('urls')
    expect(list.candidates.map((c) => c.url)).toEqual([
      'http://192.168.1.1/',
      'http://nas.home.lan:8443/',
      'https://claude.ai/',
    ])
    expect(list.candidates[0].name).toBe('Router')
    expect(parseImport('[{"title":"Wiki","href":"https://wiki.home.example"}]').candidates[0]).toMatchObject({
      name: 'Wiki',
      url: 'https://wiki.home.example/',
    })
  })

  it('never produces entries for addresses a browser cannot open', () => {
    expect(normalizeUrl('javascript:alert(1)')).toBe('')
    expect(normalizeUrl('file:///etc/passwd')).toBe('')
    expect(normalizeUrl('ssh://nas')).toBe('')
    expect(detectKind('not much here')).toBe('urls')
  })
})

import { allowListPermits, parseAllowList } from '../server/outbound/index.ts'
import { ICON_IDS } from '../shared/icon-ids.generated.ts'
import { LUCIDE } from '../src/icons/lucide.ts'

describe('demo layout', () => {
  it('only uses icons that are bundled', () => {
    const known = new Set<string>(ICON_IDS)
    const missing = demoProfile()
      .apps.filter((a) => a.icon && !(a.icon.startsWith('lucide:') ? a.icon.slice(7) in LUCIDE : known.has(a.icon)))
      .map((a) => `${a.name}: ${a.icon}`)
    expect(missing).toEqual([])
  })
  it('is an invented household: role names, addresses that cannot exist, line icons only', () => {
    const p = demoProfile()
    expect(p.name).toBe('Example')
    expect(p.categories.map((c) => c.name)).toEqual([
      'Network',
      'Servers',
      'Storage & Files',
      'Media',
      'Workshop',
      'Security',
      'Household',
    ])
    expect(p.apps.filter((a) => !/^https:\/\/[a-z-]+\.home\.example$/.test(a.url)).map((a) => a.url)).toEqual([])
    expect(p.apps.filter((a) => !a.icon?.startsWith('lucide:')).map((a) => a.name)).toEqual([])
    expect(p.apps.filter((a) => a.favorite).length).toBe(9)
    expect(new Set(p.apps.map((a) => a.name)).size).toBe(34)
    expect(p.apps.every((a) => p.categories.some((c) => c.id === a.categoryId))).toBe(true)
  })
  it('marks every entry as an example', () => {
    const p = demoProfile()
    expect(p.settings.demo).toBe(true)
    expect(p.apps.every((a) => a.demo)).toBe(true)
  })
})

describe('allowed hosts', () => {
  const permits = (host: string, allow: string[]) => allowListPermits(parseAllowList(allow), host)
  it('understands IPv4 ranges', () => {
    expect(permits('10.1.5.6', ['10.1.0.0/16'])).toBe(true)
    expect(permits('10.2.0.1', ['10.1.0.0/16'])).toBe(false)
    expect(permits('192.168.1.20', ['192.168.1.0/24'])).toBe(true)
    expect(permits('192.168.2.20', ['192.168.1.0/24'])).toBe(false)
    expect(permits('nas.home.example', ['10.1.0.0/16'])).toBe(false)
  })
  it('combines names, wildcards and ranges', () => {
    const allow = ['*.home.example', '10.1.0.0/16', 'example.org']
    expect(permits('nas.home.example', allow)).toBe(true)
    expect(permits('10.1.2.3', allow)).toBe(true)
    expect(permits('example.org', allow)).toBe(true)
    expect(permits('evil.example.org', allow)).toBe(false)
    expect(permits('anything', [])).toBe(true)
  })
})

import { memoryUsed } from '../server/integrations/host.ts'

describe('this server', () => {
  it('counts reclaimable cache as free memory', () => {
    expect(memoryUsed('MemTotal:       16000000 kB\nMemFree:          200000 kB\nMemAvailable:   12000000 kB\n')).toBe(
      25,
    )
  })
  it('reports nothing when the system does not say', () => {
    expect(memoryUsed('')).toBeNull()
  })
})
