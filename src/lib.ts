import type { AppEntry, Settings } from '../shared/types.ts'
import { logoColor } from './icons/logos.ts'

export function greeting(name: string, now = new Date()): string {
  const h = now.getHours()
  const part = h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'
  return name ? `${part}, ${name}` : part
}

export function formatTime(now: Date, c: Settings['clock']) {
  const parts = new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit',
    second: c.seconds ? '2-digit' : undefined,
    hour12: c.hour12,
  }).formatToParts(now)
  const period = parts.find((p) => p.type === 'dayPeriod')?.value ?? ''
  const time = parts
    .filter((p) => p.type !== 'dayPeriod')
    .map((p) => p.value)
    .join('')
    .trim()
  return { time, period }
}
export function formatDate(now: Date, style: Settings['clock']['dateStyle']) {
  if (style === 'iso')
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  if (style === 'short')
    return new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' }).format(now)
  return new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' }).format(now)
}

export function hostLabel(url: string): string {
  try {
    const u = new URL(url)
    return (
      u.host.replace(/^www\./, '') +
      (u.pathname.length > 1 && u.pathname.length < 14 ? u.pathname.replace(/\/$/, '') : '')
    )
  } catch {
    return url
  }
}

/** A stable colour for an entry without a logo, from its name. */
export function nameColor(name: string): string {
  let h = 0
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 360
  return `oklch(0.72 0.12 ${h})`
}

export function tintOf(app: Pick<AppEntry, 'name' | 'icon' | 'color'>): string {
  if (app.color) return app.color
  const c = app.icon ? logoColor(app.icon) : undefined
  if (c) {
    const l = luminance(c)
    if (l > 0.06 && l < 0.93) return c
  }
  return nameColor(app.name)
}

export function luminance(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex)
  if (!m) return 0.5
  const [r, g, b] = [0, 2, 4]
    .map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export function formatMetric(value: number | string | null | undefined, unit?: string): { text: string; unit: string } {
  if (value === null || value === undefined || value === '') return { text: '–', unit: '' }
  if (typeof value === 'string') return { text: value, unit: unit ?? '' }
  if (unit === 'bps') {
    if (value >= 1e9) return { text: (value / 1e9).toFixed(2), unit: 'Gb/s' }
    if (value >= 1e6) return { text: (value / 1e6).toFixed(value >= 1e8 ? 0 : 1), unit: 'Mb/s' }
    if (value >= 1e3) return { text: (value / 1e3).toFixed(0), unit: 'kb/s' }
    return { text: String(Math.round(value)), unit: 'b/s' }
  }
  if (unit === 'B') {
    const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']
    let v = value,
      i = 0
    while (v >= 1024 && i < units.length - 1) {
      v /= 1024
      i++
    }
    return { text: v >= 100 ? v.toFixed(0) : v.toFixed(1), unit: units[i] }
  }
  if (unit === 's') {
    const d = Math.floor(value / 86400),
      h = Math.floor((value % 86400) / 3600),
      m = Math.floor((value % 3600) / 60)
    return d > 0
      ? { text: `${d}d ${h}h`, unit: '' }
      : h > 0
        ? { text: `${h}h ${m}m`, unit: '' }
        : { text: `${m}m`, unit: '' }
  }
  const text = Math.abs(value) >= 100 || Number.isInteger(value) ? String(Math.round(value)) : value.toFixed(1)
  return { text, unit: unit ?? '' }
}

// ---- Launch history, kept on this device only ----
const KEY = 'focus.launches'
interface Launch {
  n: number
  at: number
}
export function launches(): Record<string, Launch> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}')
  } catch {
    return {}
  }
}
export function recordLaunch(id: string) {
  const all = launches()
  all[id] = { n: (all[id]?.n ?? 0) + 1, at: Date.now() }
  try {
    localStorage.setItem(KEY, JSON.stringify(all))
  } catch {
    /* storage full or blocked */
  }
}

export function webSearchUrl(q: string, s: Settings['search']): string {
  const e = encodeURIComponent(q)
  if (s.engine === 'custom' && s.customUrl)
    return s.customUrl.includes('%s') ? s.customUrl.replace('%s', e) : s.customUrl + e
  return (
    (
      {
        duckduckgo: 'https://duckduckgo.com/?q=',
        google: 'https://www.google.com/search?q=',
        kagi: 'https://kagi.com/search?q=',
        brave: 'https://search.brave.com/search?q=',
        custom: 'https://duckduckgo.com/?q=',
      } as const
    )[s.engine] + e
  )
}

export const uid = (prefix = 'id') =>
  `${prefix}-${Math.random().toString(36).slice(2, 8)}${Date.now().toString(36).slice(-3)}`

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '')
    r.onerror = () => reject(r.error)
    r.readAsDataURL(file)
  })
}

/** Deterministic pretend numbers for demo mode, so the demo looks alive without inventing a real reading. */
export function demoWave(seed: string, t: number, min: number, max: number): number {
  let h = 0
  for (const ch of seed) h = (h * 33 + ch.charCodeAt(0)) % 9973
  const x = t / 9000 + h
  const v = (Math.sin(x) + Math.sin(x * 2.3 + 1.7) * 0.5 + Math.sin(x * 0.37 + h) * 0.8 + 2.3) / 4.6
  return min + (max - min) * Math.max(0, Math.min(1, v))
}
