import { useMemo } from 'react'
import type { AppEntry, Metric } from '../../shared/types.ts'
import { statusOf, useStore } from '../store.ts'
import { FavoriteTile } from './Cards.tsx'
import { useEvenColumns } from './ui.tsx'

/** Finds the live figure an application has asked to show on its card, if an integration is reporting it. */
export function useMetricLookup() {
  const metrics = useStore((s) => s.metrics)
  return useMemo(() => {
    const map = new Map<string, Metric>()
    for (const r of metrics) if (r.state === 'live') for (const m of r.metrics) map.set(`${r.id}:${m.key}`, m)
    return (app: AppEntry) =>
      app.metric
        ? map.get(`${app.metric.integration}:${app.metric.key}`) && {
            ...map.get(`${app.metric.integration}:${app.metric.key}`)!,
            label: app.metric.label || map.get(`${app.metric.integration}:${app.metric.key}`)!.label,
          }
        : undefined
  }, [metrics])
}

/** Favourite tiles are between these widths. Rows are filled evenly; a handful of favourites on a very
 *  wide screen stay tile-sized and aligned to the start instead of stretching. */
const TILE = { min: 100, max: 340, gap: 8 } as const

export function Favorites() {
  const profile = useStore((s) => s.profile)!
  const status = useStore((s) => s.status)
  const metricOf = useMetricLookup()
  const favs = profile.apps.filter((a) => a.favorite && !a.hidden)
  const { ref, cols } = useEvenColumns<HTMLDivElement>(favs.length, TILE)
  if (!profile.settings.showFavorites || favs.length === 0) return null
  const now = Date.now()
  return (
    <section aria-label="Favorites">
      <h2 className="sr-only">Favorites</h2>
      <div ref={ref} className="even-grid" style={{ '--cols': cols } as React.CSSProperties}>
        {favs.map((app) => (
          <FavoriteTile
            key={app.id}
            app={app}
            status={statusOf(app, status, profile.settings.demo, now)}
            metric={metricOf(app)}
            newTab={profile.settings.launch === 'new'}
          />
        ))}
      </div>
    </section>
  )
}
