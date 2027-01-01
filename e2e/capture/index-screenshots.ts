// Writes e2e/screenshots/<set>/INDEX.md from the files that are there.
//
//   npx tsx e2e/capture/index-screenshots.ts before "v0.1.0 (tag v0.1.0, commit 8469de1)"
//   npx tsx e2e/capture/index-screenshots.ts after "release candidate"
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const set = process.argv[2] || 'before'
const what = process.argv[3] || set
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../screenshots', set)
if (!fs.existsSync(root)) {
  console.error(`No screenshots in ${root}.`)
  process.exit(1)
}

/** What each picture shows. A name missing here is still listed, without a description. */
const ABOUT: Record<string, string> = {
  dashboard: 'The example layout as the signed-in owner sees it, top of the page',
  'dashboard-full-page': 'The same, whole page',
  'favourites-row': 'Just the favourites row',
  'infrastructure-strip': 'Just the infrastructure strip (example numbers)',
  'group-first': 'The first group of applications',
  'visitor-dashboard':
    'The example layout without a sign-in (v0.1.0 only: the release candidate shows nothing before sign-in)',
  'search-open-suggestions': 'Search opened with the keyboard shortcut, nothing typed yet',
  'search-results': 'Search for "net", second result chosen with the arrow key',
  'search-no-match': 'Search text that matches no application',
  'context-menu': 'The menu of actions for one application (right-click)',
  'card-keyboard-focus': 'A group with keyboard focus on one application',
  'edit-mode': 'Edit mode',
  'add-application-empty': 'Add application, as it opens',
  'add-application-filled': 'Add application, filled in',
  'add-application-more-options': 'Add application with "More options" open',
  'add-application-more-options-scrolled': 'The same, scrolled to the extra options',
  'add-application-more-details': 'Add application with "More details" open (description, tags, icon)',
  'add-application-check-on': 'Add application with the check switched on: what would be contacted, once approved',
  'example-banner': 'The strip that marks a layout as example data',
  'health-drawer': 'The health drawer, opened from the status pill',
  'health-drawer-states-explained': 'The health drawer with "What the states mean" open',
  'health-application-example': 'Health and history of one application (an example state, marked as one)',
  'sign-in-household-member': 'Sign-in screen, household member chosen',
  setup: 'First run: the setup screen asking for the setup code',
  'setup-wrong-code': 'First run: a wrong setup code refused',
  'welcome-choices': 'First run: start empty, explore the example, or import',
  recovery: 'An installation that was claimed before but has no database: recovery steps, no setup',
  'settings-household': 'Settings: Household access',
  'settings-assistant': 'Settings: Assistant access',
  'settings-diagnostics': 'Settings: Diagnostics',
  'edit-application': 'Editing an existing application',
  'settings-appearance': 'Settings: Appearance',
  'settings-dashboard': 'Settings: Dashboard',
  'settings-apps': 'Settings: Applications',
  'settings-monitoring': 'Settings: Monitoring',
  'settings-layouts': 'Settings: Layouts',
  'settings-security': 'Settings: Security',
  'import-step-1': 'Import wizard, step 1',
  'import-step-2-review': 'Import wizard, review step, with five fictional addresses (one repeated)',
  'sign-in': 'Sign-in screen (v0.1.0: a dialog over the dashboard)',
  'sign-in-wrong-password': 'Sign-in after a wrong password',
  'focus-mode': 'Focus mode (clock only)',
  'mode-light': 'Light mode',
  'mode-light-settings': 'Light mode with Settings open',
  'theme-graphite': 'Theme: Graphite (the default)',
  'theme-midnight': 'Theme: Midnight',
  'theme-obsidian': 'Theme: Obsidian',
  'theme-arctic': 'Theme: Arctic',
  'theme-forest': 'Theme: Forest',
  'cards-compact': 'Card style: compact',
  'cards-compact-full-page': 'Card style: compact, whole page',
  'cards-standard': 'Card style: standard (the default)',
  'cards-detailed': 'Card style: detailed',
  'cards-detailed-full-page': 'Card style: detailed, whole page',
  'empty-layout': 'A layout with no applications, as the owner',
  'empty-layout-visitor': 'A layout with no applications, without a sign-in (v0.1.0 only)',
  'small-fixture': 'The 12-application fixture, no example data (nothing is being checked)',
  'large-250': 'The 250-application fixture, top of the page',
  'large-250-full-page': 'The 250-application fixture, whole page',
  'large-250-favourites-row': 'Favourites row of the 250-application fixture (long names)',
  'large-250-search': 'Search for "storage" in the 250-application fixture',
  'large-250-cards-compact': 'The 250-application fixture, compact cards',
  'large-250-cards-detailed': 'The 250-application fixture, detailed cards',
  'zoom-200-dashboard': 'The example layout at 200% zoom (window at half width)',
  'zoom-200-settings': 'Settings at 200% zoom',
}

const ORDER = [
  'chromium/mobile',
  'chromium/tablet',
  'chromium/desktop',
  'chromium/ultrawide',
  'firefox/desktop',
  'webkit/desktop',
]
const SIZES: Record<string, string> = {
  mobile: '390×844',
  tablet: '820×1180',
  desktop: '1440×900',
  ultrawide: '2560×1080',
}
const folders: string[] = []
for (const engine of fs.readdirSync(root)) {
  const dir = path.join(root, engine)
  if (!fs.statSync(dir).isDirectory()) continue
  for (const viewport of fs.readdirSync(dir))
    if (fs.statSync(path.join(dir, viewport)).isDirectory()) folders.push(`${engine}/${viewport}`)
}
folders.sort((a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99))
const names = new Set<string>()
const has = new Map<string, Set<string>>()
let total = 0
let bytes = 0
for (const folder of folders) {
  const files = fs.readdirSync(path.join(root, folder)).filter((f) => f.endsWith('.png'))
  has.set(folder, new Set(files.map((f) => f.replace(/\.png$/, ''))))
  for (const f of files) {
    names.add(f.replace(/\.png$/, ''))
    total++
    bytes += fs.statSync(path.join(root, folder, f)).size
  }
}
const known = Object.keys(ABOUT)
const ordered = [...names].sort(
  (a, b) => (known.indexOf(a) + 1 || 999) - (known.indexOf(b) + 1 || 999) || a.localeCompare(b),
)

const lines: string[] = []
lines.push(`# Screenshots: ${set}`, '')
lines.push(`What is shown: ${what}.`, '')
lines.push(
  `${total} pictures, ${(bytes / 1024 / 1024).toFixed(0)} MB. Path: \`e2e/screenshots/${set}/<engine>/<window>/<name>.png\`.`,
  '',
)
lines.push('| Folder | Engine | Window |', '| --- | --- | --- |')
for (const folder of folders) {
  const [engine, viewport] = folder.split('/')
  lines.push(
    `| \`${folder}/\` | ${engine} | ${viewport} ${SIZES[viewport] ?? ''}${viewport === 'mobile' || viewport === 'tablet' ? ', touch' : ''} |`,
  )
}
lines.push(
  '',
  'How they were made: `e2e/capture/screens.capture.ts` (and the two `zoom-200-*` pictures by `e2e/capture/audit.capture.ts`), with the date pinned to Friday 15 January 2027, 9:41 in the morning, UTC, dark colour scheme, and every request outside the test server blocked. See `e2e/README.md` to make them again.',
  '',
  'Only fictional data is shown: the product’s own example layout (addresses under `home.example`, and a few public web addresses that the example ships with) and the fixtures in `e2e/fixtures/layouts.ts`. Processor, memory and uptime figures outside the example layout are fixed numbers supplied by the harness, not this machine’s.',
  '',
  'These are browser engines driven by Playwright on a desktop computer. "mobile" and "tablet" are window sizes with touch switched on, not a physical phone or tablet, and "webkit" is not Safari on a real device.',
  '',
  'The pictures are stored with a 256-colour palette to keep the set small. They are for comparing by eye, not pixel by pixel.',
  '',
)
lines.push(
  `| Name | What it shows | ${folders.map((f) => f.replace('/', ' ')).join(' | ')} |`,
  `| --- | --- | ${folders.map(() => ':-:').join(' | ')} |`,
)
for (const name of ordered)
  lines.push(
    `| \`${name}\` | ${ABOUT[name] ?? ''} | ${folders.map((f) => (has.get(f)?.has(name) ? `[✓](${f}/${name}.png)` : '')).join(' | ')} |`,
  )
lines.push('')
fs.writeFileSync(path.join(root, 'INDEX.md'), lines.join('\n'))
console.log(`Wrote ${path.join(root, 'INDEX.md')} (${total} pictures).`)
