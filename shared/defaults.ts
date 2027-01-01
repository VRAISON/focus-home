import type { AppEntry, Category, Profile, Settings } from './types.ts'

export const DEFAULT_SETTINGS: Settings = {
  ownerName: '',
  theme: 'graphite',
  mode: 'dark',
  accent: '',
  background: { image: '', blur: 24, dim: 55 },
  displayMode: 'standard',
  cardSize: 'medium',
  density: 'comfortable',
  clock: { hour12: true, seconds: false, dateStyle: 'long' },
  motion: 'auto',
  weather: { enabled: false, label: '', latitude: null, longitude: null, unit: 'F' },
  // Off until someone switches it on: a web search sends what was typed to the chosen search site.
  search: { web: false, engine: 'duckduckgo', customUrl: '' },
  launch: 'new',
  showFavorites: true,
  showInfrastructure: true,
  infrastructureCollapsed: false,
  demo: false,
}

export const DEFAULT_CATEGORIES: Category[] = [
  { id: 'network', name: 'Network & Infrastructure', icon: 'lucide:network' },
  { id: 'compute', name: 'Compute & Servers', icon: 'lucide:server' },
  { id: 'ai', name: 'AI & Machine Learning', icon: 'lucide:sparkles' },
  { id: 'dev', name: 'Development', icon: 'lucide:code' },
  { id: 'storage', name: 'Storage & Files', icon: 'lucide:hard-drive' },
  { id: 'media', name: 'Media & Creative', icon: 'lucide:clapperboard' },
  { id: 'security', name: 'Security', icon: 'lucide:shield' },
  { id: 'projects', name: 'Projects', icon: 'lucide:rocket' },
  { id: 'external', name: 'External Services', icon: 'lucide:globe' },
]

/** The groups of the example household. They belong to the example only; a new layout starts with DEFAULT_CATEGORIES. */
const EXAMPLE_CATEGORIES: Category[] = [
  { id: 'network', name: 'Network', icon: 'lucide:network' },
  { id: 'servers', name: 'Servers', icon: 'lucide:server' },
  { id: 'storage', name: 'Storage & Files', icon: 'lucide:hard-drive' },
  { id: 'media', name: 'Media', icon: 'lucide:clapperboard' },
  { id: 'workshop', name: 'Workshop', icon: 'lucide:code' },
  { id: 'security', name: 'Security', icon: 'lucide:shield' },
  { id: 'household', name: 'Household', icon: 'lucide:home' },
]

let n = 0
const d = (
  categoryId: string,
  name: string,
  host: string,
  icon: string,
  description: string,
  extra: Partial<AppEntry> = {},
): AppEntry => ({
  id: `demo-${++n}`,
  name,
  url: `https://${host}.home.example`,
  categoryId,
  icon: `lucide:${icon}`,
  description,
  demo: true,
  ...extra,
})

/**
 * The example dashboard: an invented household. Every name is a role ("Router", "Film Library"), every
 * address ends in .home.example, which can never exist, and every picture is a plain line icon.
 * Every entry is marked as an example and is never health-checked.
 * (The ids keep their old "demo" spelling, so installations that already hold this layout keep working.)
 */
export function demoProfile(): Profile {
  n = 0
  const apps: AppEntry[] = [
    d('network', 'Router', 'router', 'router', 'Gateway and firewall', { favorite: true, tags: ['wan', 'lan'] }),
    d('network', 'Wireless Controller', 'wifi', 'wifi', 'Access points and clients', { tags: ['wifi'] }),
    d('network', 'Name Server', 'dns', 'globe', 'Local names and filtering', { tags: ['dns'] }),
    d('network', 'Reverse Proxy', 'proxy', 'share', 'Host names and certificates', { tags: ['proxy'] }),
    d('network', 'Status Page', 'status', 'activity', 'Uptime checks and alerts'),
    d('network', 'Home Automation', 'automation', 'lightbulb', 'Lights, climate and sensors', { favorite: true }),

    d('servers', 'Workstation', 'workstation', 'monitor', 'Remote desktop'),
    d('servers', 'Compute Node', 'compute', 'cpu', 'The machine for heavy jobs', { tags: ['compute'] }),
    d('servers', 'Virtual Machines', 'vms', 'layers', 'Hypervisor and guests'),
    d('servers', 'Container Console', 'containers', 'container', 'Containers and stacks', { favorite: true }),
    d('servers', 'Container Logs', 'logs', 'terminal', 'Live container logs'),

    d('storage', 'Storage Box', 'storage', 'hard-drive', 'Pools and shares', { favorite: true, tags: ['nas'] }),
    d('storage', 'File Browser', 'files', 'folder', 'Browse shared folders'),
    d('storage', 'Backup Jobs', 'backup', 'archive', 'Backup jobs and history', { tags: ['backup'] }),
    d('storage', 'Document Archive', 'documents', 'file', 'Scanned paperwork'),

    d('media', 'Film Library', 'films', 'film', 'Films and series', { favorite: true, tags: ['video'] }),
    d('media', 'Music Room', 'music', 'music', 'Streaming from the storage box', { tags: ['audio'] }),
    d('media', 'Photo Album', 'photos', 'image', 'Photos and albums', { favorite: true, tags: ['pictures'] }),
    d('media', 'Film Requests', 'requests', 'tv', 'Ask for a film', { tags: ['video'] }),
    d('media', 'Video Rendering', 'rendering', 'video', 'Encoding queue'),
    d('media', 'Audiobook Shelf', 'audiobooks', 'headphones', 'Audiobooks and podcasts', { tags: ['audio'] }),

    d('workshop', 'Code Host', 'git', 'git-branch', 'Repositories kept at home', { favorite: true }),
    d('workshop', 'Build Pipelines', 'ci', 'workflow', 'Builds and deployments'),
    d('workshop', 'Browser Editor', 'code', 'code', 'An editor in the browser'),
    d('workshop', 'Database Console', 'db', 'database', 'Query and browse databases'),
    d('workshop', 'Notebook Server', 'notebooks', 'flask-conical', 'Experiments and notes'),

    d('security', 'Password Safe', 'safe', 'key', 'Shared passwords', { favorite: true, tags: ['security'] }),
    d('security', 'Sign-in Portal', 'auth', 'lock', 'One sign-in for the house'),
    d('security', 'Certificate Desk', 'certs', 'shield', 'Certificates and renewals'),

    d('household', 'Recipe Box', 'recipes', 'book', 'Family recipes', { favorite: true }),
    d('household', 'Garden Log', 'garden', 'line-chart', 'Soil moisture and harvest notes'),
    d('household', 'Chore Board', 'chores', 'grid', 'Who does what this week'),
    d('household', 'Weather Station', 'weather', 'thermometer', 'Backyard sensors'),
    d('household', 'Budget Book', 'budget', 'wallet', 'Household spending'),
  ]
  return {
    id: 'demo',
    name: 'Example',
    settings: { ...DEFAULT_SETTINGS, demo: true, weather: { ...DEFAULT_SETTINGS.weather } },
    categories: EXAMPLE_CATEGORIES.map((c) => ({ ...c })),
    apps,
    widgets: [],
  }
}

export function emptyProfile(id: string, name: string): Profile {
  return {
    id,
    name,
    settings: structuredClone(DEFAULT_SETTINGS),
    categories: DEFAULT_CATEGORIES.map((c) => ({ ...c })),
    apps: [],
    widgets: [],
  }
}

/** Fills in anything a stored or imported profile leaves out, so old files keep working. */
export function normalizeProfile(raw: any, fallbackId = 'home'): Profile {
  const s = raw?.settings ?? {}
  const settings: Settings = {
    ...DEFAULT_SETTINGS,
    ...s,
    background: { ...DEFAULT_SETTINGS.background, ...(s.background ?? {}) },
    clock: { ...DEFAULT_SETTINGS.clock, ...(s.clock ?? {}) },
    weather: { ...DEFAULT_SETTINGS.weather, ...(s.weather ?? {}) },
    search: { ...DEFAULT_SETTINGS.search, ...(s.search ?? {}) },
  }
  const categories: Category[] = (Array.isArray(raw?.categories) ? raw.categories : [])
    .filter((c: any) => c?.name)
    .map((c: any, i: number) => ({
      id: String(c.id ?? slug(c.name) ?? `cat-${i}`),
      name: String(c.name),
      icon: c.icon,
      collapsed: !!c.collapsed,
    }))
  const ids = new Set(categories.map((c) => c.id))
  const seen = new Set<string>()
  const apps: AppEntry[] = []
  for (const [i, a] of (Array.isArray(raw?.apps) ? raw.apps : []).entries()) {
    if (!a?.name) continue
    let categoryId = String(a.categoryId ?? a.category ?? '')
    if (!ids.has(categoryId)) {
      const byName = categories.find((c) => c.name.toLowerCase() === categoryId.toLowerCase())
      if (byName) categoryId = byName.id
      else {
        categoryId = categoryId ? slug(categoryId) : 'other'
        if (!ids.has(categoryId)) {
          categories.push({ id: categoryId, name: a.category ?? 'Other' })
          ids.add(categoryId)
        }
      }
    }
    let id = String(a.id ?? slug(a.name) ?? `app-${i}`)
    while (seen.has(id)) id += '-2'
    seen.add(id)
    apps.push({
      id,
      name: String(a.name),
      url: String(a.url ?? ''),
      categoryId,
      description: a.description || undefined,
      icon: a.icon || undefined,
      color: a.color || undefined,
      tags: Array.isArray(a.tags) && a.tags.length ? a.tags.map(String) : undefined,
      favorite: a.favorite || undefined,
      hidden: a.hidden || undefined,
      demo: a.demo || undefined,
      health: a.health ? { enabled: !!a.health.enabled, ...a.health } : undefined,
      metric: a.metric?.integration && a.metric?.key ? a.metric : undefined,
    })
  }
  return {
    id: String(raw?.id ?? fallbackId),
    name: String(raw?.name ?? 'Home'),
    settings,
    categories,
    apps,
    widgets: Array.isArray(raw?.widgets) ? raw.widgets.filter((w: any) => w?.id && w.kind) : [],
  }
}

export function slug(s: string): string {
  return String(s)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
}

export function hostOf(url: string): string {
  try {
    const u = new URL(url)
    return u.host
  } catch {
    return ''
  }
}
