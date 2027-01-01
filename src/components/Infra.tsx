import {
  Activity,
  ArrowDown,
  ArrowUp,
  Box,
  ChevronDown,
  Clock,
  Cpu,
  Database,
  Gauge,
  Globe,
  HardDrive,
  MemoryStick,
  MonitorSmartphone,
  Plug,
  Server,
  TriangleAlert,
  Zap,
} from 'lucide-react'
import { type CSSProperties, type ReactNode, useEffect, useState } from 'react'
import type { IntegrationReport, Metric } from '../../shared/types.ts'
import { demoWave, formatMetric } from '../lib.ts'
import { summarize, useStore } from '../store.ts'
import { Meter, Sparkline, StatusLabel, useEvenColumns } from './ui.tsx'

interface Slot {
  key: string
  label: string
  icon: ReactNode
  unit?: string
  kind: 'value' | 'meter' | 'state'
}
const SLOTS: Slot[] = [
  { key: 'internet.up', label: 'Internet', icon: <Globe size={12} />, kind: 'state' },
  { key: 'wan.down', label: 'Download', icon: <ArrowDown size={12} />, unit: 'bps', kind: 'value' },
  { key: 'wan.up', label: 'Upload', icon: <ArrowUp size={12} />, unit: 'bps', kind: 'value' },
  { key: 'internet.latency', label: 'Latency', icon: <Zap size={12} />, unit: 'ms', kind: 'value' },
  { key: 'clients.count', label: 'Devices', icon: <MonitorSmartphone size={12} />, kind: 'value' },
  { key: 'cpu', label: 'CPU', icon: <Cpu size={12} />, unit: '%', kind: 'meter' },
  { key: 'memory', label: 'Memory', icon: <MemoryStick size={12} />, unit: '%', kind: 'meter' },
  { key: 'storage', label: 'Storage', icon: <HardDrive size={12} />, unit: '%', kind: 'meter' },
  { key: 'gpu.util', label: 'GPU', icon: <Gauge size={12} />, unit: '%', kind: 'meter' },
  { key: 'gpu.memory', label: 'GPU memory', icon: <Database size={12} />, unit: '%', kind: 'meter' },
  { key: 'uptime', label: 'Uptime', icon: <Clock size={12} />, unit: 's', kind: 'value' },
  { key: 'containers.running', label: 'Containers', icon: <Box size={12} />, kind: 'value' },
]
/** Integrations that describe one machine get a tile of their own instead of feeding the shared tiles. */
const isMachine = (r: IntegrationReport) => r.type === 'prometheus' || r.type === 'http-json'

/** Where a tile's number comes from. Every tile says which: a live source by name, or "Example". */
type Source = { kind: 'live'; name: string } | { kind: 'example' }

/** A tile is at least this wide, which is enough for the longest label on one line. */
const TILE = { min: 150, gap: 8 } as const

function Tile({
  label,
  icon,
  children,
  source,
  tone,
  span,
}: {
  label: string
  icon: ReactNode
  children: ReactNode
  source: Source
  tone?: string
  /** How many columns the tile takes. */
  span?: number
}) {
  return (
    <div
      className="infra-tile rounded-[12px]"
      // Each tile asks for its share of a row of --cols and grows, so a shorter last row still fills the width.
      style={
        {
          flex: `${span ?? 1} 1 calc((100% - (var(--cols) - 1) * 8px) / var(--cols) * ${span ?? 1} + ${((span ?? 1) - 1) * 8}px)`,
        } as CSSProperties
      }
      data-source={source.kind}
    >
      {/* The label has the line to itself, so it is never cut. */}
      <div className="infra-label">
        <span className="flex-none" style={{ color: tone }} aria-hidden>
          {icon}
        </span>
        <span className="min-w-0 [overflow-wrap:anywhere]" data-infra-label="">
          {label}
        </span>
      </div>
      {children}
      <div className="infra-source" data-infra-label="">
        {source.kind === 'example' ? (
          'Example, not a real reading'
        ) : (
          <>
            <span className="sr-only">Live </span>from {source.name}
          </>
        )}
      </div>
    </div>
  )
}

function Value({ m, unit }: { m: Metric; unit?: string }) {
  const f = formatMetric(m.value, m.unit ?? unit)
  return (
    <span className="flex items-baseline gap-1 whitespace-nowrap">
      <span className="num text-[18px] font-medium leading-none tracking-tight">{f.text}</span>
      {f.unit && <span className="text-[10.5px] font-medium text-mute">{f.unit}</span>}
    </span>
  )
}

function demoMetric(slot: Slot, t: number): Metric {
  const ranges: Record<string, [number, number]> = {
    'wan.down': [18e6, 420e6],
    'wan.up': [4e6, 38e6],
    'internet.latency': [9, 24],
    'clients.count': [41, 47],
    cpu: [8, 46],
    memory: [52, 61],
    storage: [63.5, 63.9],
    'gpu.util': [22, 94],
    'gpu.memory': [48, 71],
    uptime: [2211840, 2211840],
    'containers.running': [23, 23],
    'internet.up': [1, 1],
  }
  const [a, b] = ranges[slot.key] ?? [0, 100]
  const at = (time: number) => {
    const v = demoWave(slot.key, time, a, b)
    return slot.key === 'clients.count' || slot.key === 'containers.running'
      ? Math.round(v)
      : slot.unit === '%' || slot.unit === 'ms'
        ? Math.round(v * 10) / 10
        : v
  }
  return {
    key: slot.key,
    label: slot.label,
    unit: slot.unit,
    max: slot.kind === 'meter' ? 100 : undefined,
    value: slot.key === 'uptime' ? 2211840 + (Math.floor(t / 1000) % 3600) : at(t),
    history: Array.from({ length: 30 }, (_, i) => at(t - (30 - i) * 20000)),
  }
}

export function Infrastructure() {
  const profile = useStore((s) => s.profile)!
  const { metrics, session, ui, setSettings, setUI } = useStore()
  const serverSummary = useStore((s) => s.summary)
  const s = profile.settings
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!s.demo) return
    const t = setInterval(() => setNow(Date.now()), 4000)
    return () => clearInterval(t)
  }, [s.demo])

  const sum = summarize({ profile, summary: serverSummary }, now)
  const live = metrics.filter((r) => r.state === 'live')
  // Shared tiles take their number from the first source that has it; "This server" is the last resort.
  const shared = [...live.filter((r) => !isMachine(r) && r.type !== 'host'), ...live.filter((r) => r.type === 'host')]
  const find = (key: string): { m: Metric; source: Source } | null => {
    for (const r of shared) {
      const m = r.metrics.find((x) => x.key === key)
      if (m && m.value !== null) return { m, source: { kind: 'live', name: r.name } }
    }
    return null
  }
  const example: Source = { kind: 'example' }
  const tiles = SLOTS.map((slot) => ({
    slot,
    hit: s.demo ? { m: demoMetric(slot, now), source: example } : find(slot.key),
  }))
  // A tile with no source is not drawn: there is no empty or invented number anywhere on the strip.
  const shown = tiles.filter((t) => t.hit)
  const missing = tiles.length - shown.length
  const machines = s.demo ? [demoMachine(now)] : live.filter(isMachine)
  const errors = s.demo ? [] : metrics.filter((r) => r.state === 'error')
  const services = !!sum && sum.monitored > 0
  const collapsed = s.infrastructureCollapsed
  const units = (services ? 1 : 0) + shown.length + machines.length * 2
  const { ref, cols } = useEvenColumns<HTMLDivElement>(units, TILE)

  if (!s.showInfrastructure) return null
  // Nothing is connected and nothing is monitored: the strip stays away. While editing, the owner is
  // offered the one thing that would fill it.
  if (units === 0 && errors.length === 0) {
    if (!session.admin || !ui.edit) return null
    return (
      <section id="infrastructure" aria-label="Infrastructure">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[12px] border border-dashed border-line-2 px-3 py-2 text-[12px] text-mute">
          <Activity size={13} aria-hidden />
          <span className="flex-1">
            Nothing is connected to the infrastructure strip yet, so it is not shown on the dashboard.
          </span>
          <button type="button" className="btn" onClick={() => setUI({ settings: 'monitoring' })}>
            <Plug size={13} aria-hidden />
            Connect an integration
          </button>
        </div>
      </section>
    )
  }

  const heading = (
    <>
      <Activity size={13} className="text-mute" strokeWidth={2} aria-hidden />
      <span className="eyebrow !text-fg-2">Infrastructure</span>
      {s.demo ? (
        <span className="chip demo">Example data</span>
      ) : shown.length + machines.length > 0 ? (
        <span className="chip live">Live</span>
      ) : null}
      {errors.length > 0 && (
        <span
          className="flex items-center gap-1 text-[11px] text-[var(--bad-ink)]"
          title={session.admin ? errors.map((e) => `${e.name}: ${e.error}`).join('\n') : undefined}
        >
          <TriangleAlert size={12} aria-hidden />
          {errors.length} integration{errors.length === 1 ? '' : 's'} not answering
        </span>
      )}
      <span className="ml-1 h-px flex-1 bg-line" />
    </>
  )

  return (
    <section id="infrastructure" aria-label="Infrastructure">
      <div className="mb-2 flex items-center gap-2 px-0.5">
        <h2 className="flex min-w-0 flex-1">
          {session.admin ? (
            <button
              type="button"
              className="group flex min-h-[24px] flex-1 items-center gap-2 text-left [@media(pointer:coarse)]:min-h-[44px]"
              onClick={() => setSettings({ infrastructureCollapsed: !collapsed })}
              aria-expanded={!collapsed}
            >
              {heading}
              <ChevronDown
                size={13}
                aria-hidden
                className={`text-mute transition-transform duration-200 group-hover:text-fg-2 ${collapsed ? '-rotate-90' : ''}`}
              />
            </button>
          ) : (
            <span className="flex flex-1 items-center gap-2">{heading}</span>
          )}
        </h2>
        {session.admin && ui.edit && !s.demo && missing > 0 && (
          <button
            type="button"
            className="btn ghost !h-7 !text-[11.5px]"
            onClick={() => setUI({ settings: 'monitoring' })}
          >
            <Plug size={12} aria-hidden />
            Connect more
          </button>
        )}
      </div>
      {!collapsed && units > 0 && (
        <div ref={ref} className="flex flex-wrap gap-2" style={{ '--cols': cols } as CSSProperties}>
          {services && sum && (
            <Tile
              label="Services"
              icon={<Server size={12} />}
              source={s.demo ? example : { kind: 'live', name: `health checks, as seen from ${sum.observer}` }}
            >
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <span className="flex items-baseline gap-1 whitespace-nowrap">
                  <span className="num text-[18px] font-medium leading-none tracking-tight">{sum.up}</span>
                  <span className="text-[10.5px] font-medium text-mute">of {sum.monitored} up</span>
                </span>
                {sum.down > 0 && (
                  <StatusLabel state="down" className="text-[10.5px] font-semibold" size={9}>
                    {sum.down} down
                  </StatusLabel>
                )}
                {sum.warning > 0 && (
                  <StatusLabel state="warning" className="text-[10.5px] font-semibold" size={9}>
                    {sum.warning} warning
                  </StatusLabel>
                )}
                {sum.stale > 0 && (
                  <StatusLabel state="stale" className="text-[10.5px] font-semibold" size={9}>
                    {sum.stale} stale
                  </StatusLabel>
                )}
              </div>
            </Tile>
          )}
          {shown.map(({ slot, hit }) => {
            const m = hit!.m,
              v = typeof m.value === 'number' ? m.value : 0
            if (slot.kind === 'state')
              return (
                <Tile
                  key={slot.key}
                  label={slot.label}
                  icon={slot.icon}
                  source={hit!.source}
                  tone={v ? 'var(--ok)' : 'var(--bad)'}
                >
                  <StatusLabel state={v ? 'up' : 'down'} className="text-[14px] font-medium leading-none !text-fg">
                    {v ? 'Connected' : 'Not connected'}
                  </StatusLabel>
                </Tile>
              )
            return (
              <Tile key={slot.key} label={slot.label} icon={slot.icon} source={hit!.source}>
                <div className="flex items-end justify-between gap-2">
                  <Value m={m} unit={slot.unit} />
                  {slot.kind === 'value' && m.history && m.history.length > 2 && slot.key !== 'uptime' && (
                    <Sparkline data={m.history} width={46} height={18} />
                  )}
                </div>
                {slot.kind === 'meter' && <Meter value={v} max={m.max ?? 100} />}
              </Tile>
            )
          })}
          {machines.map((r) => (
            <Machine
              key={r.id}
              report={r}
              source={s.demo ? example : { kind: 'live', name: r.name }}
              span={Math.min(2, cols)}
            />
          ))}
        </div>
      )}
    </section>
  )
}

function demoMachine(t: number): IntegrationReport {
  const m = (key: string, label: string, a: number, b: number, unit = '%'): Metric => ({
    key,
    label,
    unit,
    max: 100,
    value: Math.round(demoWave(`machine${key}`, t, a, b) * 10) / 10,
    history: Array.from({ length: 30 }, (_, i) => demoWave(`machine${key}`, t - (30 - i) * 20000, a, b)),
  })
  return {
    id: 'example-machine',
    type: 'prometheus',
    name: 'Compute node',
    state: 'live',
    metrics: [
      m('gpu.util', 'GPU', 30, 97),
      m('gpu.memory', 'GPU memory', 52, 78),
      m('cpu', 'CPU', 6, 38),
      m('gpu.temp', 'Temperature', 54, 71, '°C'),
    ],
  }
}

/** One machine's numbers together, for example a GPU server. Each number keeps its whole label under it. */
function Machine({ report, source, span }: { report: IntegrationReport; source: Source; span: number }) {
  return (
    <Tile label={report.name} icon={<Cpu size={12} style={{ color: '#76b900' }} />} source={source} span={span}>
      <div className="grid gap-x-3 gap-y-1.5" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(68px, 1fr))' }}>
        {report.metrics.slice(0, 4).map((m) => {
          const f = formatMetric(m.value, m.unit)
          return (
            <div key={m.key} className="min-w-0">
              <div className="flex items-baseline gap-0.5 whitespace-nowrap">
                <span className="num text-[15px] font-medium leading-none">{f.text}</span>
                <span className="text-[10.5px] text-mute">{f.unit}</span>
              </div>
              <div
                className="mt-0.5 text-[10.5px] leading-tight text-mute [overflow-wrap:anywhere]"
                data-infra-label=""
              >
                {m.label}
              </div>
              {m.max && typeof m.value === 'number' ? (
                <div className="mt-1">
                  <Meter value={m.value} max={m.max} color={m.key.startsWith('gpu') ? '#76b900' : undefined} />
                </div>
              ) : null}
            </div>
          )
        })}
      </div>
    </Tile>
  )
}
