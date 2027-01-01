// Fictional layouts for the browser tests. Everything here is invented: every address ends in
// `.home.example`, which can never resolve, and no name refers to a real installation.
// The shapes are deliberately neutral (groups, apps, a few options); `e2e/support/app.ts` turns them
// into whatever the server under test stores.

export interface FixtureGroup {
  id: string
  name: string
  /** A line-icon hint such as "server". The adapter decides how (and whether) to use it. */
  icon?: string
}

export interface FixtureApp {
  id: string
  name: string
  url: string
  /** Id of the group it belongs to. */
  group: string
  description?: string
  tags?: string[]
  /** A line-icon hint. Left empty, the app shows its letter tile. No brand logos are used in fixtures. */
  icon?: string
  favourite?: boolean
  hidden?: boolean
}

export interface FixtureOptions {
  /** Name used in the greeting. */
  ownerName?: string
  /** Show the built-in, clearly labelled example statuses and numbers instead of live ones. */
  exampleData?: boolean
  theme?: string
  mode?: 'dark' | 'light'
  /** Card style: icons only, the normal row, or the large card. */
  cards?: 'compact' | 'standard' | 'detailed'
  /** Where a launched application opens. */
  openIn?: 'same' | 'new'
  /** Offer "search the web" as the last search result. */
  webSearch?: boolean
}

export interface FixtureLayout {
  id: string
  name: string
  groups: FixtureGroup[]
  apps: FixtureApp[]
  options?: FixtureOptions
}

const DOMAIN = 'home.example'

/** A small deterministic generator, so fixtures are identical on every run and machine. */
function prng(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function slug(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

const app = (group: string, name: string, host: string, extra: Partial<FixtureApp> = {}): FixtureApp => ({
  id: slug(name),
  name,
  url: `https://${host}.${DOMAIN}`,
  group,
  ...extra,
})

/** A layout with groups but no applications: the first thing a new owner sees. */
export function emptyLayout(): FixtureLayout {
  return {
    id: 'empty',
    name: 'Empty',
    groups: [
      { id: 'network', name: 'Network', icon: 'network' },
      { id: 'media', name: 'Media', icon: 'clapperboard' },
    ],
    apps: [],
  }
}

/** Twelve applications in three groups. The default for tests that do not care about scale. */
export function smallLayout(): FixtureLayout {
  return {
    id: 'small',
    name: 'Small',
    groups: [
      { id: 'network', name: 'Network', icon: 'network' },
      { id: 'media', name: 'Media', icon: 'clapperboard' },
      { id: 'household', name: 'Household', icon: 'book' },
    ],
    apps: [
      app('network', 'Router', 'router', {
        description: 'Gateway and firewall',
        tags: ['wan', 'lan'],
        favourite: true,
      }),
      app('network', 'Name Server', 'dns', { description: 'Local names and filtering', tags: ['dns'] }),
      app('network', 'Storage Box', 'storage', { description: 'Pools and shares', tags: ['nas'], favourite: true }),
      app('network', 'Status Page', 'status', { description: 'Uptime checks' }),
      app('media', 'Film Library', 'films', { description: 'Films and series', tags: ['video'], favourite: true }),
      app('media', 'Music Room', 'music', { description: 'Streaming from the storage box', tags: ['audio'] }),
      app('media', 'Photo Album', 'photos', { description: 'Photos and albums', tags: ['pictures'] }),
      app('media', 'Film Requests', 'requests', { description: 'Ask for a film', tags: ['video'] }),
      app('household', 'Recipe Box', 'recipes', { description: 'Family recipes', favourite: true }),
      app('household', 'Garden Log', 'garden', { description: 'Soil moisture and harvest notes' }),
      app('household', 'Chore Board', 'chores', { description: 'Who does what this week' }),
      app('household', 'Password Safe', 'safe', { description: 'Shared passwords', tags: ['security'] }),
    ],
    options: { ownerName: 'Robin' },
  }
}

const DEMO_GROUPS: { group: FixtureGroup; apps: [name: string, host: string, description: string][] }[] = [
  {
    group: { id: 'network', name: 'Network & Infrastructure', icon: 'network' },
    apps: [
      ['Router', 'router', 'Gateway and firewall'],
      ['Wireless Controller', 'wifi', 'Access points and clients'],
      ['Name Server', 'dns', 'Local names and filtering'],
      ['Reverse Proxy', 'proxy', 'Hostnames and certificates'],
      ['Status Page', 'status', 'Uptime checks and alerts'],
      ['Home Automation', 'automation', 'Lights, climate and sensors'],
    ],
  },
  {
    group: { id: 'compute', name: 'Compute & Servers', icon: 'server' },
    apps: [
      ['Workstation', 'workstation', 'Remote desktop'],
      ['Compute Node', 'compute', 'Graphics compute node'],
      ['Virtual Machines', 'vms', 'Hypervisor and guests'],
      ['Container Console', 'containers', 'Containers and stacks'],
      ['Container Logs', 'logs', 'Live container logs'],
    ],
  },
  {
    group: { id: 'storage', name: 'Storage & Files', icon: 'hard-drive' },
    apps: [
      ['Storage Box', 'storage', 'Pools and shares'],
      ['File Browser', 'files', 'Browse shared folders'],
      ['Backup Jobs', 'backup', 'Backup jobs and history'],
      ['Document Archive', 'documents', 'Scanned paperwork'],
    ],
  },
  {
    group: { id: 'media', name: 'Media & Creative', icon: 'clapperboard' },
    apps: [
      ['Film Library', 'films', 'Films and series'],
      ['Music Room', 'music', 'Streaming from the storage box'],
      ['Photo Album', 'photos', 'Photos and albums'],
      ['Film Requests', 'requests', 'Requests and library'],
      ['Video Rendering', 'rendering', 'Encoding queue'],
      ['Audiobook Shelf', 'audiobooks', 'Audiobooks and podcasts'],
    ],
  },
  {
    group: { id: 'dev', name: 'Development', icon: 'code' },
    apps: [
      ['Code Host', 'git', 'Self-hosted repositories'],
      ['Build Pipelines', 'ci', 'Builds and deployments'],
      ['Browser Editor', 'code', 'Editor in the browser'],
      ['Database Console', 'db', 'Query and browse databases'],
      ['Image Registry', 'registry', 'Private container images'],
    ],
  },
  {
    group: { id: 'security', name: 'Security', icon: 'shield' },
    apps: [
      ['Password Safe', 'safe', 'Shared passwords'],
      ['Sign-in Portal', 'auth', 'Single sign-on'],
      ['Certificate Desk', 'certs', 'Certificates and renewals'],
    ],
  },
  {
    group: { id: 'household', name: 'Household', icon: 'book' },
    apps: [
      ['Recipe Box', 'recipes', 'Family recipes'],
      ['Garden Log', 'garden', 'Soil moisture and harvest notes'],
      ['Chore Board', 'chores', 'Who does what this week'],
      ['Weather Station', 'weather', 'Backyard sensors'],
      ['Budget Book', 'budget', 'Household spending'],
    ],
  },
]
const DEMO_FAVOURITES = new Set([
  'Router',
  'Storage Box',
  'Home Automation',
  'Film Library',
  'Container Console',
  'Code Host',
  'Password Safe',
  'Recipe Box',
  'Photo Album',
])

/** A believable household: 34 applications in seven groups, with example statuses and numbers switched on. */
export function demoLayout(): FixtureLayout {
  return {
    id: 'fixture-demo',
    name: 'Example household',
    groups: DEMO_GROUPS.map((g) => g.group),
    apps: DEMO_GROUPS.flatMap((g) =>
      g.apps.map(([name, host, description]) =>
        app(g.group.id, name, host, { description, favourite: DEMO_FAVOURITES.has(name) || undefined }),
      ),
    ),
    options: { ownerName: 'Robin', exampleData: true },
  }
}

export const LARGE_APP_COUNT = 250
export const LARGE_GROUP_COUNT = 12

// How many applications each of the twelve groups holds: deliberately uneven, from 3 to 52. Adds up to 250.
const LARGE_SIZES = [52, 41, 34, 28, 24, 19, 16, 13, 9, 7, 4, 3]
const LARGE_GROUPS: { name: string; icon: string; things: string[] }[] = [
  {
    name: 'Media Library and Streaming Services',
    icon: 'clapperboard',
    things: [
      'Film Library',
      'Music Room',
      'Photo Album',
      'Audiobook Shelf',
      'Film Requests',
      'Subtitle Fetcher',
      'Transcoding Queue',
      'Television Guide',
    ],
  },
  {
    name: 'Network & Infrastructure',
    icon: 'network',
    things: [
      'Router',
      'Wireless Controller',
      'Name Server',
      'Reverse Proxy',
      'Switch Console',
      'Address Plan',
      'Time Server',
    ],
  },
  {
    name: 'Compute & Servers',
    icon: 'server',
    things: [
      'Virtual Machines',
      'Container Console',
      'Container Logs',
      'Compute Node',
      'Remote Desktop',
      'Power Monitor',
    ],
  },
  {
    name: 'Development',
    icon: 'code',
    things: [
      'Code Host',
      'Build Pipelines',
      'Browser Editor',
      'Database Console',
      'Image Registry',
      'Interface Reference',
    ],
  },
  {
    name: 'Storage, Files and Long-Term Archives',
    icon: 'hard-drive',
    things: ['Storage Box', 'File Browser', 'Backup Jobs', 'Document Archive', 'Snapshot Browser'],
  },
  {
    name: 'Home Automation',
    icon: 'sparkles',
    things: ['Lighting Scenes', 'Heating Schedule', 'Door Sensors', 'Energy Meter', 'Irrigation Timer'],
  },
  { name: 'Monitoring', icon: 'globe', things: ['Status Page', 'Metrics Explorer', 'Log Search', 'Alert Rules'] },
  {
    name: 'Security',
    icon: 'shield',
    things: ['Password Safe', 'Sign-in Portal', 'Certificate Desk', 'Camera Recorder'],
  },
  { name: 'Household', icon: 'book', things: ['Recipe Box', 'Chore Board', 'Budget Book', 'Shopping List'] },
  {
    name: 'Learning and Experiments in the Workshop',
    icon: 'rocket',
    things: ['Notebook Server', 'Model Runner', 'Robot Arm Console'],
  },
  { name: 'Garden', icon: 'globe', things: ['Garden Log', 'Weather Station'] },
  { name: 'Guests', icon: 'globe', things: ['Guest Wireless Voucher Printer', 'House Manual'] },
]
const PLACES = [
  '',
  'Basement Rack',
  'Garage',
  'Upstairs Office',
  'Attic Cabinet Two',
  'Garden Shed Outbuilding',
  'Staging',
  'Previous Version Kept for Reference',
  'Kitchen Display',
  'Guest Room',
  'Workshop Bench North Wall',
  'Test Instance Do Not Rely On It',
]
const NOTES = ['', '', 'Primary', 'Replica', 'Read Only', 'Nightly Copy']

/** Exactly 250 applications in 12 groups, with long names and long host names. Used for layout and scale tests. */
export function largeLayout(): FixtureLayout {
  const rand = prng(250)
  const groups: FixtureGroup[] = LARGE_GROUPS.map((g) => ({ id: slug(g.name), name: g.name, icon: g.icon }))
  const apps: FixtureApp[] = []
  const names = new Set<string>()
  LARGE_GROUPS.forEach((g, gi) => {
    let made = 0
    for (let n = 0; made < LARGE_SIZES[gi]; n++) {
      const thing = g.things[n % g.things.length]
      const round = Math.floor(n / g.things.length)
      const place = PLACES[(round + gi) % PLACES.length]
      const note =
        round >= PLACES.length
          ? `${NOTES[2 + (n % 4)]} ${Math.floor(round / PLACES.length) + 1}`
          : NOTES[Math.floor(rand() * NOTES.length)]
      const name = [thing, place && `(${place})`, note].filter(Boolean).join(' ')
      if (names.has(name)) continue
      names.add(name)
      // Host names grow with the name: service.place.group.home.example, some with a port and a path.
      const labels = [slug([thing, note].filter(Boolean).join(' ')), slug(place), slug(g.name).slice(0, 40)].filter(
        Boolean,
      )
      const port = rand() < 0.25 ? `:${8000 + Math.floor(rand() * 1999)}` : ''
      const path = rand() < 0.2 ? '/dashboard/overview' : ''
      apps.push({
        id: `app-${String(apps.length + 1).padStart(3, '0')}`,
        name,
        url: `https://${labels.join('.')}.${DOMAIN}${port}${path}`,
        group: groups[gi].id,
        description: `${thing} for the ${place ? place.toLowerCase() : 'whole house'}`,
        tags: [slug(thing).split('-')[0], place ? slug(place).split('-')[0] : 'house'],
        icon: rand() < 0.35 ? g.icon : undefined,
        favourite: made === 0 || (gi < 3 && made === 5) || undefined,
      })
      made++
    }
  })
  // One name with no spaces at all, to show what happens when a label cannot wrap.
  apps[7] = {
    ...apps[7],
    name: 'ReplicationCoordinatorForTheNetworkAttachedStorageSnapshotsAndOffsiteCopies',
    url: `https://replication-coordinator-for-the-network-attached-storage-snapshots.offsite-copies.${DOMAIN}:8443/status`,
  }
  if (apps.length !== LARGE_APP_COUNT)
    throw new Error(`The large fixture has ${apps.length} applications, expected ${LARGE_APP_COUNT}.`)
  return { id: 'large', name: 'Large (250 applications)', groups, apps, options: { ownerName: 'Robin' } }
}

export const layouts = { empty: emptyLayout, small: smallLayout, demo: demoLayout, large: largeLayout }
export type LayoutName = keyof typeof layouts
