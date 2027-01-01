// Markdown tables from the JSON report of a test run, for the release evidence.
//
//   npx playwright test                                   (writes e2e/.results/report.json)
//   npx tsx e2e/capture/run-summary.ts [report.json]      tables on standard output
//
// What it prints: passed, failed, flaky and skipped per project; every skip reason with how often it
// was used; the accessibility sweep (tests/a11y-sweep.spec.ts) added up per project, mode and rule;
// the window each 200% zoom check used; and the key-to-paint times of the 250-application search.
// Every number is read from the report: nothing is typed in by hand.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const file = path.resolve(process.argv[2] ?? path.join(here, '../.results/report.json'))
if (!fs.existsSync(file)) {
  console.error(`No report at ${file}. Run the tests first.`)
  process.exit(1)
}

interface Annotation {
  type: string
  description?: string
}
interface Result {
  status: string
  duration: number
  annotations?: Annotation[]
}
interface Test {
  projectName: string
  status: 'expected' | 'unexpected' | 'flaky' | 'skipped'
  annotations: Annotation[]
  results: Result[]
}
interface Spec {
  title: string
  file: string
  line: number
  tests: Test[]
}
interface Suite {
  title: string
  suites?: Suite[]
  specs?: Spec[]
}
const report = JSON.parse(fs.readFileSync(file, 'utf8')) as {
  suites: Suite[]
  stats: { startTime: string; duration: number; expected: number; unexpected: number; flaky: number; skipped: number }
  config: { workers?: number; metadata?: { actualWorkers?: number } }
}

const all: { spec: Spec; test: Test }[] = []
const walk = (s: Suite) => {
  for (const child of s.suites ?? []) walk(child)
  for (const spec of s.specs ?? []) for (const test of spec.tests) all.push({ spec, test })
}
for (const s of report.suites) walk(s)

const ENGINES = ['chromium', 'firefox', 'webkit']
const SIZES = ['mobile', 'tablet', 'desktop', 'ultrawide']
const projects = [...new Set(all.map((a) => a.test.projectName))].sort(
  (a, b) =>
    ENGINES.indexOf(a.split('-')[0]) - ENGINES.indexOf(b.split('-')[0]) ||
    SIZES.indexOf(a.split('-')[1]) - SIZES.indexOf(b.split('-')[1]),
)
// The report lists an annotation on the test and again on the result that made it: count each once.
function annotationsOf(t: Test): Annotation[] {
  const seen = new Set<string>()
  return [...t.annotations, ...t.results.flatMap((r) => r.annotations ?? [])].filter((n) => {
    const key = `${n.type}\n${n.description ?? ''}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
function table(head: string[], rows: (string | number)[][]): void {
  console.log(`| ${head.join(' | ')} |`)
  console.log(`| ${head.map(() => '---').join(' | ')} |`)
  for (const r of rows) console.log(`| ${r.join(' | ')} |`)
  console.log()
}

// ---- Counts ----
const s = report.stats
console.log(
  `Run started ${s.startTime}, took ${(s.duration / 60000).toFixed(1)} minutes${report.config.metadata?.actualWorkers ? ` with ${report.config.metadata.actualWorkers} workers` : ''}. ` +
    `${all.length} tests in ${new Set(all.map((a) => a.spec.file)).size} files: ${s.expected} passed, ${s.unexpected} failed, ${s.flaky} flaky, ${s.skipped} skipped.\n`,
)
console.log('## Per project\n')
table(
  ['Project', 'Passed', 'Failed', 'Flaky', 'Skipped', 'Total'],
  projects.map((p) => {
    const mine = all.filter((a) => a.test.projectName === p)
    const n = (status: string) => mine.filter((a) => a.test.status === status).length
    return [p, n('expected'), n('unexpected'), n('flaky'), n('skipped'), mine.length]
  }),
)

const failed = all.filter((a) => a.test.status === 'unexpected' || a.test.status === 'flaky')
if (failed.length) {
  console.log('## Failed or flaky\n')
  table(
    ['Project', 'Test', 'Result'],
    failed.map((a) => [a.test.projectName, `${a.spec.file}:${a.spec.line} ${a.spec.title}`, a.test.status]),
  )
}

// ---- Skips ----
console.log('## Skipped tests, by stated reason\n')
const reasons = new Map<string, { perProject: Map<string, number>; tests: Set<string> }>()
for (const a of all.filter((x) => x.test.status === 'skipped')) {
  const why =
    annotationsOf(a.test)
      .filter((n) => n.type === 'skip' || n.type === 'fixme')
      .map((n) => n.description ?? '(no reason given)')
      .at(-1) ?? '(no reason given)'
  const entry = reasons.get(why) ?? { perProject: new Map(), tests: new Set() }
  entry.perProject.set(a.test.projectName, (entry.perProject.get(a.test.projectName) ?? 0) + 1)
  entry.tests.add(`${a.spec.file}:${a.spec.line}`)
  reasons.set(why, entry)
}
table(
  ['Reason given in the test', 'Different tests', 'Skips in all', 'Where it was skipped'],
  [...reasons]
    .sort((a, b) => b[1].tests.size - a[1].tests.size)
    .map(([why, e]) => {
      const total = [...e.perProject.values()].reduce((x, y) => x + y, 0)
      const where = e.perProject.size === projects.length ? 'every project' : [...e.perProject.keys()].join(', ')
      return [why, e.tests.size, total, where]
    }),
)

// ---- The accessibility sweep ----
interface Scan {
  screen: string
  mode: string
  rulesPassed: number
  violations: { rule: string; impact: string; elements: number; example: string }[]
  unsure: number
}
const scans: { project: string; scan: Scan }[] = []
for (const a of all)
  for (const n of annotationsOf(a.test))
    if (n.type === 'axe' && n.description) scans.push({ project: a.test.projectName, scan: JSON.parse(n.description) })

if (scans.length) {
  console.log('## Accessibility sweep (axe, WCAG 2.0 to 2.2, A and AA)\n')
  console.log(
    'Scans are one screen or dialog in one mode. "Findings" counts elements, over every rule and impact. ' +
      '"Could not be judged" is text over a gradient or a see-through panel that axe lists for review instead of passing or failing.\n',
  )
  table(
    [
      'Project',
      'Screens',
      'Scans, dark',
      'Scans, light',
      'Findings: critical',
      'serious',
      'moderate',
      'minor',
      'Contrast could not be judged (elements)',
    ],
    projects
      .filter((p) => scans.some((x) => x.project === p))
      .map((p) => {
        const mine = scans.filter((x) => x.project === p).map((x) => x.scan)
        const count = (impact: string) =>
          mine.flatMap((m) => m.violations.filter((v) => v.impact === impact)).reduce((n, v) => n + v.elements, 0)
        return [
          p,
          new Set(mine.map((m) => m.screen)).size,
          mine.filter((m) => m.mode === 'dark').length,
          mine.filter((m) => m.mode === 'light').length,
          count('critical'),
          count('serious'),
          count('moderate'),
          count('minor'),
          mine.reduce((n, m) => n + m.unsure, 0),
        ]
      }),
  )
  const byRule = new Map<string, { impact: string; elements: number; screens: Set<string>; projects: Set<string> }>()
  for (const { project, scan } of scans)
    for (const v of scan.violations) {
      const e = byRule.get(v.rule) ?? { impact: v.impact, elements: 0, screens: new Set(), projects: new Set() }
      e.elements += v.elements
      e.screens.add(`${scan.screen} (${scan.mode})`)
      e.projects.add(project)
      byRule.set(v.rule, e)
    }
  if (byRule.size)
    table(
      ['Rule', 'Impact', 'Elements, all projects', 'Screens', 'Projects'],
      [...byRule].map(([rule, e]) => [
        `\`${rule}\``,
        e.impact,
        e.elements,
        [...e.screens].slice(0, 6).join('; '),
        e.projects.size,
      ]),
    )
  else console.log('No rule was violated on any screen, in either mode, in any project.\n')
  const screens = [...new Set(scans.map((x) => x.scan.screen))]
  console.log(`The ${screens.length} screens and dialogs scanned: ${screens.join('; ')}.\n`)
}

// ---- Zoom ----
const zoom = all.flatMap((a) =>
  annotationsOf(a.test)
    .filter((n) => n.type === 'zoom-window')
    .map((n) => [a.test.projectName, n.description ?? '', a.test.status === 'expected' ? 'passed' : a.test.status]),
)
if (zoom.length) {
  console.log('## 200% zoom: the window each project used\n')
  table(['Project', 'Window', 'Result'], zoom)
}

// ---- Search ----
const keys = all.flatMap((a) =>
  annotationsOf(a.test)
    .filter((n) => n.type === 'keystroke-to-paint')
    .map((n) => {
      const m =
        /median ([\d.]+) ms, worst ([\d.]+) ms \(quietest of (\d) rounds?; all rounds, median\/worst: ([^)]+)\)/.exec(
          n.description ?? '',
        )
      return [a.test.projectName, m?.[1] ?? '?', m?.[2] ?? '?', m?.[3] ?? '?', m?.[4] ?? n.description ?? '']
    }),
)
if (keys.length) {
  console.log('## Search over 250 applications: from a key going down to the results being drawn\n')
  table(
    ['Project', 'Median, ms', 'Worst key, ms', 'Rounds needed', 'Every round, median/worst'],
    keys.sort((a, b) => projects.indexOf(String(a[0])) - projects.indexOf(String(b[0]))),
  )
}
