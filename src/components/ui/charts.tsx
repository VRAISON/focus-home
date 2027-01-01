import { useId } from 'react'

export function Sparkline({
  data,
  width = 64,
  height = 20,
  color = 'var(--accent)',
  fill = true,
}: {
  data: (number | null)[]
  width?: number
  height?: number
  color?: string
  fill?: boolean
}) {
  const id = useId()
  const pts = data.map((v, i) => ({ v, i })).filter((p) => p.v !== null) as { v: number; i: number }[]
  if (pts.length < 2) return <svg width={width} height={height} aria-hidden />
  const min = Math.min(...pts.map((p) => p.v)),
    max = Math.max(...pts.map((p) => p.v))
  const span = max - min || 1,
    n = Math.max(1, data.length - 1)
  const x = (i: number) => (i / n) * (width - 2) + 1,
    y = (v: number) => height - 2 - ((v - min) / span) * (height - 5)
  const line = pts.map((p, k) => `${k ? 'L' : 'M'}${x(p.i).toFixed(1)} ${y(p.v).toFixed(1)}`).join(' ')
  const last = pts[pts.length - 1]
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden style={{ overflow: 'visible' }}>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={color} stopOpacity=".28" />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      {fill && (
        <path
          d={`${line} L${x(last.i).toFixed(1)} ${height} L${x(pts[0].i).toFixed(1)} ${height} Z`}
          fill={`url(#${id})`}
        />
      )}
      <path d={line} fill="none" stroke={color} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={x(last.i)} cy={y(last.v)} r="1.8" fill={color} />
    </svg>
  )
}

export function Meter({ value, max = 100, color }: { value: number; max?: number; color?: string }) {
  const pct = Math.max(0, Math.min(100, (value / (max || 100)) * 100))
  const c = color ?? (pct > 90 ? 'var(--bad)' : pct > 75 ? 'var(--warn)' : 'var(--accent)')
  return (
    <div className="h-[3px] w-full overflow-hidden rounded-full bg-surface-3">
      <div
        className="h-full rounded-full transition-[width] duration-700 ease-out"
        style={{ width: `${pct}%`, background: c }}
      />
    </div>
  )
}
