import { MoreHorizontal, Star } from 'lucide-react'
import { type CSSProperties, type MouseEvent, memo, useId } from 'react'
import type { AppEntry, DisplayMode, Metric } from '../../shared/types.ts'
import { AppIcon } from '../icons/AppIcon.tsx'
import { formatMetric, hostLabel, recordLaunch, tintOf } from '../lib.ts'
import { type AppHealthView, useStore } from '../store.ts'
import { useMenu } from './ContextMenu.tsx'
import { cardTipHandlers, TIP_ID, useTipFor } from './health/CardTip.tsx'
import { clock, latencyText, reasonText, shortState, stateSentence } from './health/text.ts'
import { StatusBadge, StatusLabel, useMediaQuery } from './ui.tsx'

const ICON = {
  small: { compact: 34, standard: 28, detailed: 34 },
  medium: { compact: 40, standard: 34, detailed: 40 },
  large: { compact: 48, standard: 40, detailed: 46 },
} as const

export interface CardProps {
  app: AppEntry
  /** The application's health, from `statusOf`. */
  status: AppHealthView
  mode: DisplayMode
  size: 'small' | 'medium' | 'large'
  metric?: Metric
  newTab: boolean
  admin: boolean
  /** In edit mode a card is not a link: clicking opens its editor and it can be dragged. */
  editing?: boolean
  dragging?: boolean
}

/** The address without anything that could be private in it: host and path, no sign-in part and no query. */
export function safeAddress(url: string): string {
  try {
    const u = new URL(url)
    return u.host.replace(/^www\./, '') + (u.pathname.length > 1 ? u.pathname.replace(/\/$/, '') : '')
  } catch {
    return ''
  }
}

const metricText = (m: Metric) => {
  const f = formatMetric(m.value, m.unit)
  return `${m.label} ${f.text}${f.unit}`
}

export const AppCard = memo(function AppCard({
  app,
  status,
  mode,
  size,
  metric,
  newTab,
  admin,
  editing,
  dragging,
}: CardProps) {
  const openMenu = useMenu((s) => s.open)
  const toggleFavorite = useStore((s) => s.toggleFavorite)
  const setUI = useStore((s) => s.setUI)
  const stateId = useId()
  const tipOn = useTipFor(app.id)
  // One menu button per card, never two: the hover one with a mouse, the finger-sized one on a touch screen.
  const noHover = useMediaQuery('(hover: none)')
  const tint = tintOf(app)
  const icon = ICON[size][mode]
  const now = Date.now()
  const short = shortState(status, now)
  const sentence = stateSentence(status, now)
  const host = hostLabel(app.url)
  const menu = (e: MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    openMenu(app, e.clientX, e.clientY)
  }
  const kebab = (e: MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    openMenu(app, r.left, r.bottom + 4)
  }
  const star = (e: MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    toggleFavorite(app.id)
  }
  const title = `${app.name}${app.description ? ` — ${app.description}` : ''}\n${safeAddress(app.url)}\n${sentence}${status.example ? '\nExample entry: this state is not real' : ''}`
  const tip = cardTipHandlers({ id: app.id, name: app.name, host: safeAddress(app.url), state: sentence })
  const cover = editing ? (
    <button
      type="button"
      className="absolute inset-0 z-[1] cursor-grab rounded-[inherit] active:cursor-grabbing"
      aria-label={`Edit ${app.name}`}
      onClick={() => setUI({ editor: { app } })}
      onContextMenu={menu}
    />
  ) : (
    <a
      className="absolute inset-0 z-[1] rounded-[inherit]"
      href={app.url}
      target={newTab ? '_blank' : undefined}
      rel="noopener noreferrer"
      aria-describedby={tipOn ? `${stateId} ${TIP_ID}` : stateId}
      onClick={() => recordLaunch(app.id)}
      onContextMenu={menu}
      {...tip}
    >
      <span className="sr-only">Open {app.name}</span>
    </a>
  )
  // With a mouse the buttons float over the right edge on hover, so they never take room from the name.
  const actions = !editing && !noHover && (
    <span
      className={`reveal z-[2] flex items-center rounded-[8px] bg-[var(--panel-solid)] shadow-sm ring-1 ring-[var(--line)] ${mode === 'detailed' ? 'relative' : 'absolute right-1.5 top-1/2 -translate-y-1/2'}`}
    >
      {admin && (
        <button
          type="button"
          className="grid h-6 w-6 place-items-center rounded-md text-mute hover:text-fg"
          onClick={star}
          onContextMenu={menu}
          aria-label={`${app.favorite ? 'Remove from favorites' : 'Add to favorites'}: ${app.name}`}
          aria-pressed={!!app.favorite}
          title={app.favorite ? 'Remove from favorites' : 'Add to favorites'}
        >
          <Star
            size={13}
            fill={app.favorite ? 'currentColor' : 'none'}
            style={app.favorite ? { color: 'var(--warn)' } : undefined}
          />
        </button>
      )}
      <button
        type="button"
        className="grid h-6 w-6 place-items-center rounded-md text-mute hover:text-fg"
        onClick={kebab}
        onContextMenu={menu}
        aria-label={`More actions for ${app.name}`}
        aria-haspopup="menu"
        title="More"
      >
        <MoreHorizontal size={14} />
      </button>
    </span>
  )
  // On a touch screen there is no hover: one menu button of a finger's size sits beside the text instead.
  const touchMenu = !editing && noHover && (
    <button
      type="button"
      className="touch-menu relative z-[2] -my-1 -mr-1.5 h-11 w-11 flex-none place-items-center rounded-[10px] text-mute"
      onClick={kebab}
      aria-label={`More actions for ${app.name}`}
      aria-haspopup="menu"
    >
      <MoreHorizontal size={16} />
    </button>
  )
  const style = { '--tint': tint, opacity: dragging ? 0.35 : undefined } as CSSProperties
  // While the layout is being arranged a card shows its picture and its name only: the two buttons need
  // the room, and the name is what the card is found by. A name then wraps between words, never inside one.
  const nameWrap = editing ? 'edit-name' : 'clamp-2'

  if (mode === 'compact')
    return (
      <div
        className="card tile flex-col justify-start gap-1.5 px-1.5 pb-2 pt-2.5 text-center"
        style={style}
        title={title}
        data-state={status.state}
      >
        {cover}
        <AppIcon app={app} size={icon} />
        <span
          className={`${nameWrap} w-full text-[11px] font-medium leading-[1.2] text-fg-2`}
          data-clip=""
          data-card-name=""
        >
          {app.name}
        </span>
        {!editing && (
          <StatusLabel
            state={status.state}
            className="max-w-full !items-start !gap-1 !whitespace-normal text-left text-[10px] leading-[1.15]"
            size={9}
          >
            <span id={stateId}>{short}</span>
          </StatusLabel>
        )}
      </div>
    )

  if (mode === 'detailed')
    return (
      <div className="card flex-col items-stretch gap-2.5 p-3" style={style} title={title} data-state={status.state}>
        {cover}
        <div className="flex items-center gap-3">
          <AppIcon app={app} size={icon} />
          <div className="min-w-0 flex-1">
            <div
              className={`${nameWrap} text-[13.5px] font-semibold leading-tight tracking-tight`}
              data-clip=""
              data-card-name=""
            >
              {app.name}
            </div>
            {!editing && (
              <div className="clamp-2 mt-0.5 text-[11.5px] leading-[1.3] text-mute" data-clip="">
                {host}
              </div>
            )}
          </div>
          {actions}
          {touchMenu}
        </div>
        {app.description && <p className="line-clamp-2 text-[12px] leading-snug text-fg-2">{app.description}</p>}
        <div id={stateId} className="border-t border-line pt-2 text-[11.5px] leading-snug" hidden={editing}>
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
            <StatusLabel state={status.state} className="!whitespace-normal font-medium">
              {short}
            </StatusLabel>
            {status.latencyMs !== null && <span className="num text-[11px] text-mute">{latencyText(status)}</span>}
          </div>
          <div className="mt-0.5 text-[11px] text-mute">
            {status.state === 'warning' || status.state === 'down' || status.state === 'stale'
              ? reasonText(status.reason) || 'No result to explain it.'
              : status.state === 'unmonitored'
                ? status.needs
                  ? 'Nothing is contacted until then.'
                  : 'No check is switched on.'
                : status.lastCheckedAt
                  ? `Checked ${clock(status.lastCheckedAt, now)}${status.observer ? `, as seen from ${status.observer}` : ''}`
                  : status.unknown
                    ? 'Waiting for the server.'
                    : 'Waiting for the first result.'}
            {metric && <span className="num"> · {metricText(metric)}</span>}
            {status.example && ' · example'}
          </div>
        </div>
      </div>
    )

  return (
    <div className="card gap-2.5 py-[7px] pl-[9px] pr-2" style={style} title={title} data-state={status.state}>
      {cover}
      <AppIcon app={app} size={icon} />
      <div className="min-w-0 flex-1">
        <div
          className={`${nameWrap} text-[13px] font-medium leading-tight tracking-tight`}
          data-clip=""
          data-card-name=""
        >
          {app.name}
        </div>
        {/* The state, then the address. A long address moves to a line of its own and wraps instead of being cut. */}
        <div
          className="mt-[3px] flex flex-wrap items-baseline gap-x-2 text-[11px] leading-[1.3] text-mute"
          hidden={editing}
        >
          <StatusLabel state={status.state} size={9}>
            <span id={stateId}>{short}</span>
          </StatusLabel>
          <span className="clamp-2 min-w-0" data-clip="">
            {metric ? <span className="num">{metricText(metric)}</span> : host}
          </span>
        </div>
      </div>
      {actions}
      {touchMenu}
    </div>
  )
})

/** A larger launcher for the favorites row. */
export const FavoriteTile = memo(function FavoriteTile({
  app,
  status,
  metric,
  newTab,
}: {
  app: AppEntry
  status: AppHealthView
  metric?: Metric
  newTab: boolean
}) {
  const openMenu = useMenu((s) => s.open)
  const tipOn = useTipFor(`fav:${app.id}`)
  const tint = tintOf(app)
  const now = Date.now()
  const sentence = stateSentence(status, now)
  // One short line under the name: the state in a word, then the live figure or the response time when there is one.
  const word = status.unknown
    ? 'No status yet'
    : status.state === 'checking'
      ? 'Checking…'
      : status.state === 'unmonitored' && status.needs
        ? 'Needs approval'
        : undefined
  const extra = metric
    ? `${formatMetric(metric.value, metric.unit).text}${formatMetric(metric.value, metric.unit).unit}`
    : status.state === 'up' && status.latencyMs !== null
      ? `${Math.round(status.latencyMs)} ms`
      : ''
  return (
    <a
      className="card tile min-h-[112px] flex-col justify-start gap-2 px-2 pb-2 pt-3 text-center"
      style={{ '--tint': tint } as CSSProperties}
      href={app.url}
      target={newTab ? '_blank' : undefined}
      rel="noopener noreferrer"
      data-state={status.state}
      aria-describedby={tipOn ? TIP_ID : undefined}
      onClick={() => recordLaunch(app.id)}
      onContextMenu={(e) => {
        e.preventDefault()
        openMenu(app, e.clientX, e.clientY)
      }}
      title={`${app.name}\n${safeAddress(app.url)}\n${sentence}`}
      {...cardTipHandlers({ id: `fav:${app.id}`, name: app.name, host: safeAddress(app.url), state: sentence })}
    >
      <AppIcon app={app} size={44} />
      <span className="w-full">
        <span className="flex min-h-[28px] items-center justify-center">
          <span className="clamp-2 text-[11.5px] font-medium leading-[1.2]" data-clip="">
            {app.name}
          </span>
        </span>
        <span className="mt-1 flex items-center justify-center gap-1 text-[10.5px] leading-[1.15] text-mute">
          <StatusBadge state={status.state} decorative size={9} />
          <span className="min-w-0">
            <span
              className={
                status.state === 'down'
                  ? 'text-[var(--bad-ink)]'
                  : status.state === 'warning'
                    ? 'text-[var(--warn-ink)]'
                    : ''
              }
            >
              {word ??
                (status.state === 'unmonitored' ? 'Not monitored' : shortState(status, now).replace(/ since.*$/, ''))}
            </span>
            {extra && <span className="num"> · {extra}</span>}
          </span>
        </span>
      </span>
    </a>
  )
})
