// Turns the numbers written by audit.capture.ts into a readable summary (Markdown on standard output).
//
//   npx tsx e2e/capture/audit-summary.ts before
//   npx tsx e2e/capture/audit-summary.ts after
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const set = process.argv[2] || 'before'
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../audit', set)
if (!fs.existsSync(root)) {
  console.error(`No audit data in ${root}. Run the capture first (see e2e/README.md).`)
  process.exit(1)
}
const ORDER = [
  'chromium-mobile',
  'chromium-tablet',
  'chromium-desktop',
  'chromium-ultrawide',
  'firefox-desktop',
  'webkit-desktop',
]
const projects = fs.readdirSync(root).sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b))
const read = (project: string, check: string): any => {
  const file = path.join(root, project, `${check}.json`)
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null
}
const table = (head: string[], rows: (string | number)[][]) => {
  console.log(`| ${head.join(' | ')} |`)
  console.log(`| ${head.map(() => '---').join(' | ')} |`)
  for (const r of rows) console.log(`| ${r.join(' | ')} |`)
  console.log()
}

console.log(`## Accessibility scan (axe, WCAG 2.0 to 2.2 A and AA), set "${set}"\n`)
console.log('Elements found per rule, added up over every screen scanned in that browser and window size.\n')
interface RuleTotals {
  impact: string
  help: string
  counts: Record<string, number>
  screens: Set<string>
  worst?: number
}
const perRule = new Map<string, RuleTotals>()
const perScreen = new Map<string, Record<string, number>>()
for (const project of projects) {
  for (const check of ['axe-example-layout', 'axe-sign-in', 'axe-first-run', 'axe-empty-layout', 'axe-large-250']) {
    const data = read(project, check)
    if (!data) continue
    for (const [screen, violations] of Object.entries<any[]>(data)) {
      const s = perScreen.get(screen) ?? {}
      s[project] = violations.reduce((n, v) => n + v.elements, 0)
      perScreen.set(screen, s)
      for (const v of violations) {
        const r: RuleTotals = perRule.get(v.rule) ?? {
          impact: v.impact,
          help: v.help,
          counts: {},
          screens: new Set<string>(),
        }
        r.counts[project] = (r.counts[project] ?? 0) + v.elements
        r.screens.add(screen)
        if (typeof v.worstContrast === 'number') r.worst = Math.min(r.worst ?? 99, v.worstContrast)
        perRule.set(v.rule, r)
      }
    }
  }
}
table(
  ['Rule', 'Impact', ...projects, 'Screens', 'What it means'],
  [...perRule].sort((a, b) => Object.values(b[1].counts).reduce((x, y) => x + y, 0) - Object.values(a[1].counts).reduce((x, y) => x + y, 0)).map(([rule, r]) => [
    `\`${rule}\``, r.impact, ...projects.map((p) => r.counts[p] ?? 0), r.screens.size, r.help + (r.worst !== undefined ? ` (lowest ratio measured ${r.worst}:1)` : ''),
  ]), // biome-ignore format: table
)
console.log('Elements found per screen:\n')
table(['Screen', ...projects], [...perScreen].map(([screen, s]) => [screen, ...projects.map((p) => s[p] ?? '–')])) // biome-ignore format: table

console.log('## Contrast of secondary text (measured from the rendered page)\n')
console.log(
  'Lowest ratio found across the five themes, per kind of text. WCAG AA asks for 4.5:1 for text this small.\n',
)
{
  const worst = new Map<string, Record<string, { ratio: number; where: string; size: string }>>()
  for (const p of projects) {
    const data = read(p, 'contrast')
    if (!data) continue
    for (const [where, samples] of Object.entries<any[]>(data)) {
      const mode = where.split(' / ')[0]
      for (const sample of samples) {
        const row = worst.get(sample.name) ?? {}
        const key = `${p} ${mode}`
        if (!row[key] || sample.ratio < row[key].ratio) row[key] = { ratio: sample.ratio, where, size: sample.size }
        worst.set(sample.name, row)
      }
    }
  }
  const cols = projects.filter((p) => read(p, 'contrast')).flatMap((p) => [`${p} dark`, `${p} light`])
  const shown = cols.filter(
    (c) =>
      c.startsWith('chromium-desktop') ||
      c.startsWith('chromium-mobile') ||
      c.startsWith('webkit') ||
      c.startsWith('firefox'),
  )
  table(['Text', 'Size / weight', ...shown], [...worst].map(([name, row]) => [name, Object.values(row)[0]?.size ?? '', ...shown.map((c) => (row[c] ? `${row[c].ratio}:1${row[c].ratio < 4.5 ? ' ✗' : ''}` : '–'))])) // biome-ignore format: table
}

for (const [check, title] of [
  ['layout-example', 'Example layout'],
  ['layout-large-250', 'Large layout (250 applications)'],
] as const) {
  // biome-ignore format: compact
  console.log(`## Layout measurements: ${title}\n`)
  table(
    [
      'Project',
      'Window',
      'Content width',
      'Favourites row ends at',
      'Favourite tiles',
      'Infrastructure tiles per row',
      'Cut-off labels (favourites / infrastructure / groups / header)',
      'Targets under 44px',
      'Under 24px',
      'Status dots with colour only',
      'Sideways scroll',
    ],
    projects.map((p) => {
      const d = read(p, check)
      if (!d) return [p, '–', '–', '–', '–', '–', '–', '–', '–', '–', '–']
      const f = d.favouritesRow
      const c = d.cutOff.byRegion
      return [
        p, `${d.window.width}×${d.window.height}`, `${d.content.width}px (${d.content.left} to ${d.content.right})`,
        f ? `${f.lastRowRight}px (${Math.round(((f.lastRowRight - d.content.left) / d.content.width) * 100)}% of the content width)` : 'no row',
        f ? `${f.tiles} × ${f.tileWidths.join('/')}px` : '–',
        d.infrastructureTiles ? d.infrastructureTiles.perRow.join(' + ') : '–',
        `${d.cutOff.total} (${c.favourites ?? 0} / ${c.infrastructure ?? 0} / ${c.groups ?? 0} / ${c.header ?? 0})`,
        `${d.targets.under44} of ${d.targets.total}`, d.targets.under24, `${d.statusDots.colourOnly} of ${d.statusDots.total}`, d.sidewaysScroll ? 'yes' : 'no',
      ]
    }), // biome-ignore format: table
  )
  const sample = read(projects.includes('chromium-desktop') ? 'chromium-desktop' : projects[0], check)
  if (sample) {
    const texts = [
      ...new Set(
        (sample.cutOff.examples as any[]).map(
          (e) => `${e.region}: "${e.text}" (${e.shown}px shown, ${e.needed}px needed)`,
        ),
      ),
    ].slice(0, 12)
    console.log(`Examples of cut-off text at desktop width:\n\n${texts.map((t) => `- ${t}`).join('\n')}\n`)
    const small = (sample.targets.smallest as any[]).map((s) => `${s.name || '(no name)'} ${s.w}×${s.h}px`).slice(0, 8)
    console.log(`Smallest targets at desktop width: ${small.join('; ')}\n`)
  }
}

console.log('## Dialogs: focus\n')
const yes = (v: unknown) => (v ? 'yes' : 'no')
const dialogRows: (string | number)[][] = []
for (const p of projects) {
  // v0.1.0 signed people in with a dialog; the release candidate has a sign-in screen, listed further down.
  const signIn = read(p, 'dialog-sign-in') ?? {}
  const oldSignInDialog = signIn['sign-in']?.isAScreenNotADialog ? {} : signIn
  for (const [name, r] of Object.entries<any>({ ...(read(p, 'dialogs') ?? {}), ...oldSignInDialog }))
    dialogRows.push([
      p,
      name,
      yes(r.focusMovesInOnOpen),
      yes(r.tabFromLastStaysInside),
      yes(r.shiftTabFromFirstStaysInside),
      yes(r.pageBehindIsInert),
      yes(r.hasName),
      yes(r.escapeCloses),
      r.focusReturnsToOpener
        ? 'yes'
        : `no (${r.openerStillThere ? `lands on ${r.focusAfterClose}` : 'the opener is gone'})`,
    ])
}
table(
  [
    'Project',
    'Dialog',
    'Focus moves in on open',
    'Tab from the last control stays inside',
    'Shift+Tab from the first stays inside',
    'Page behind is inert',
    'Has a name',
    'Escape closes',
    'Focus returns to the opener',
  ],
  dialogRows,
)

const signInRows = projects
  .map((p) => [p, read(p, 'dialog-sign-in')?.['sign-in']] as const)
  .filter(([, r]) => r?.isAScreenNotADialog)
  .map(([p, r]) => [p, r.heading, r.focusOnOpen, yes(r.tabStaysOnTheScreen), r.tabStops.slice(0, 5).join(' → ')])
if (signInRows.length) {
  console.log('## Sign-in screen: where the keyboard starts\n')
  table(['Project', 'Heading', 'Focus when it opens', 'Tab stays on the screen', 'First five stops'], signInRows)
}

console.log('## Keyboard\n')
table(
  [
    'Project',
    'Skip link',
    'Of the first 24 stops, without a visible focus ring',
    'Long name still cut off on focus',
    'First five stops',
  ],
  projects.map((p) => {
    const k = read(p, 'keyboard')
    return k ? [p, k.skipLink ? 'yes' : 'no', k.stopsWithoutVisibleRing, k.focusOnLongName.labelStillCut === null ? '–' : k.focusOnLongName.labelStillCut ? 'yes' : 'no', k.firstStops.slice(0, 5).map((s: any) => s.name.split('\n')[0] || s.tag).join(' → ')] : [p, '–', '–', '–', '–']
  }), // biome-ignore format: table
)

console.log('## 200% zoom (window at half width)\n')
table(
  [
    'Project',
    'Equivalent window',
    'Sideways scroll',
    'Cut-off labels',
    'Settings: elements past the panel edge',
    'Settings: areas that scroll sideways',
  ],
  projects.map((p) => {
    const z = read(p, 'zoom-200')
    return z
      ? [
          p,
          `${z.equivalentWindow.width}×${z.equivalentWindow.height}`,
          z.sidewaysScroll ? 'yes' : 'no',
          z.cutOff,
          z.settings.elementsPastPanelEdge,
          z.settings.scrollingSideways,
        ]
      : [p, '–', '–', '–', '–', '–']
  }),
)

console.log('## Reduced motion (device asks for less motion)\n')
table(
  ['Project', 'Settings panel kept moving for', 'Endless animations still running', 'Card transition time'],
  projects.map((p) => {
    const m = read(p, 'reduced-motion')
    return m
      ? [
          p,
          `${m.settingsPanelSlide.movedForMs} ms (${m.settingsPanelSlide.framesStillMoving} frames)`,
          m.css.endlessAnimationsRunning,
          m.css.cardTransitionDuration,
        ]
      : [p, '–', '–', '–']
  }),
)
