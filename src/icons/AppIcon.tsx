import { type CSSProperties, useState } from 'react'
import type { AppEntry } from '../../shared/types.ts'
import { luminance, tintOf } from '../lib.ts'
import { hasLogo, logoColor } from './logos.ts'
import { LUCIDE } from './lucide.ts'

/** The rounded tile with an application's logo, lit in the logo's own colour. */
export function AppIcon({ app, size = 34 }: { app: Pick<AppEntry, 'name' | 'icon' | 'color'>; size?: number }) {
  const tint = tintOf(app)
  return (
    <span className="icon-tile" style={{ '--tint': tint, width: size, height: size } as CSSProperties}>
      <IconGlyph icon={app.icon} name={app.name} size={Math.round(size * 0.6)} tint={tint} />
    </span>
  )
}

export function IconGlyph({ icon, name, size, tint }: { icon?: string; name: string; size: number; tint?: string }) {
  const [raw, value] = splitRef(icon)
  // A logo that cannot be loaded falls back to the letter tile instead of a broken image.
  const [failed, setFailed] = useState('')
  // Brand logos are an optional part of a build. One that is not included gets the letter tile too.
  const missing = (raw === 'di' || raw === 'si') && !hasLogo(icon)
  const kind = failed === icon || missing ? '' : raw
  if (kind === 'di')
    return (
      <img
        src={`/icons/di/${value}.svg`}
        width={size}
        height={size}
        alt=""
        loading="lazy"
        draggable={false}
        onError={() => setFailed(icon!)}
        style={{ objectFit: 'contain' }}
      />
    )
  if (kind === 'file')
    return (
      <img
        src={`/api/icons/${value}`}
        width={size}
        height={size}
        alt=""
        loading="lazy"
        draggable={false}
        onError={() => setFailed(icon!)}
        style={{ objectFit: 'contain', borderRadius: 4 }}
      />
    )
  if (kind === 'si') {
    // Single-colour marks take the brand colour, unless it would vanish against the tile.
    const brand = logoColor(icon!)
    const l = brand ? luminance(brand) : 0.5
    const ink = brand && l > 0.1 && l < 0.85 ? brand : 'var(--icon-ink)'
    return (
      <span
        className="icon-mask"
        style={{ '--src': `url(/icons/si/${value}.svg)`, '--ink': ink, width: size, height: size } as CSSProperties}
      />
    )
  }
  if (kind === 'lucide') {
    const L = LUCIDE[value]
    if (L) return <L size={size} strokeWidth={1.7} style={{ color: tint ?? 'var(--fg-2)' }} />
  }
  const initials =
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0])
      .join('')
      .toUpperCase() || '?'
  return (
    <span
      style={{
        fontSize: size * (initials.length > 1 ? 0.62 : 0.8),
        fontWeight: 650,
        letterSpacing: '-0.03em',
        // On a light tile the tint alone is too pale to read, so there it is darkened towards the ink colour.
        color: tint ? `color-mix(in oklch, ${tint} var(--letter-tint, 100%), var(--icon-ink))` : 'var(--fg-2)',
        lineHeight: 1,
      }}
    >
      {initials}
    </span>
  )
}

export function splitRef(icon?: string): [string, string] {
  if (!icon) return ['', '']
  const i = icon.indexOf(':')
  return i < 0 ? ['', icon] : [icon.slice(0, i), icon.slice(i + 1)]
}
