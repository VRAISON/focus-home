// Pieces shared by the settings tabs.
import type { ReactNode } from 'react'

/** A titled block of rows inside a settings tab. */
export function Section({ title, children, note }: { title: string; children: ReactNode; note?: string }) {
  return (
    <section className="mb-5">
      <h3 className="eyebrow mb-1.5">{title}</h3>
      {note && <p className="mb-2 text-[11.5px] leading-snug text-mute">{note}</p>}
      <div className="divide-y divide-line rounded-[12px] border border-line px-3">{children}</div>
    </section>
  )
}

export function Slider({
  value,
  min,
  max,
  onChange,
  label,
}: {
  value: number
  min: number
  max: number
  onChange: (v: number) => void
  label: string
}) {
  return (
    <div className="flex items-center gap-2">
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-32 accent-[var(--accent)]"
      />
      <span className="num w-7 text-right text-[11px] text-mute">{value}</span>
    </div>
  )
}
