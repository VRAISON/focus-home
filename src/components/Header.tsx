import {
  Check,
  Cloud,
  CloudDrizzle,
  CloudFog,
  CloudLightning,
  CloudRain,
  CloudSnow,
  CloudSun,
  Maximize2,
  Moon,
  PencilRuler,
  Settings2,
  Sun,
  WifiOff,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import type { Weather } from '../../shared/types.ts'
import { formatDate, formatTime, greeting } from '../lib.ts'
import { summarize, useStore } from '../store.ts'
import { useHealthUI } from './health/state.ts'
import { countsSentence, overallState, overallText } from './health/text.ts'
import { StatusBadge } from './ui.tsx'

export function Logo({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <rect width="64" height="64" rx="16" fill="var(--surface-2)" stroke="var(--line-2)" />
      <circle cx="32" cy="32" r="15.5" fill="none" stroke="var(--fg)" strokeOpacity=".3" strokeWidth="2.6" />
      <path
        d="M32 12v9M32 43v9M12 32h9M43 32h9"
        stroke="var(--fg)"
        strokeOpacity=".6"
        strokeWidth="2.6"
        strokeLinecap="round"
      />
      <circle cx="32" cy="32" r="5.6" fill="var(--accent)" />
    </svg>
  )
}

function useNow(everySecond: boolean) {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>
    const tick = () => {
      setNow(new Date())
      t = setTimeout(tick, everySecond ? 1000 - (Date.now() % 1000) : 60000 - (Date.now() % 60000))
    }
    t = setTimeout(tick, everySecond ? 1000 - (Date.now() % 1000) : 60000 - (Date.now() % 60000))
    return () => clearTimeout(t)
  }, [everySecond])
  return now
}

function WeatherIcon({ w }: { w: Weather }) {
  const p = { size: 17, strokeWidth: 1.7 }
  const c = w.code
  if (c === 0) return w.isDay ? <Sun {...p} /> : <Moon {...p} />
  if (c <= 2) return <CloudSun {...p} />
  if (c === 3) return <Cloud {...p} />
  if (c <= 48) return <CloudFog {...p} />
  if (c <= 57) return <CloudDrizzle {...p} />
  if (c <= 67 || (c >= 80 && c <= 82)) return <CloudRain {...p} />
  if (c <= 77 || c <= 86) return <CloudSnow {...p} />
  return <CloudLightning {...p} />
}

/** The overall health of the layout on screen, in the header at every width. It opens the health drawer. */
function HealthPill() {
  const profile = useStore((s) => s.profile)!
  const summary = useStore((s) => s.summary)
  const offline = useStore((s) => s.offline)
  const unread = useStore((s) => s.changes?.unread ?? 0)
  const more = useStore((s) => !!s.changes?.truncated)
  const open = useHealthUI((s) => s.openDrawer)
  const demo = profile.settings.demo
  const sum = summarize({ profile, summary }, Date.now())
  // Until the server has answered there is nothing to say, and nothing is said: never "all normal" by default.
  const text = offline ? 'Server unreachable' : sum ? overallText(sum) : 'Loading status…'
  const detail = offline
    ? 'The states of the applications are not known while the server cannot be reached.'
    : sum
      ? countsSentence(sum)
      : ''
  const news = !demo && unread > 0 ? `${unread}${more ? '+' : ''} new` : ''
  return (
    <button
      type="button"
      className="health-pill"
      data-overall={offline ? 'offline' : (sum?.overall ?? 'loading')}
      onClick={open}
      title={`${detail}${news ? ` ${news} since your last visit.` : ''} Open the details.`.trim()}
      aria-haspopup="dialog"
    >
      {offline ? (
        <WifiOff size={13} className="text-bad" aria-hidden />
      ) : (
        // A monitoring problem takes the warning triangle: the checker itself needs attention.
        <StatusBadge
          state={sum ? (sum.overall === 'monitoring_problem' ? 'warning' : overallState(sum)) : 'checking'}
          pulse
          decorative
          size={11}
        />
      )}
      <span>
        <span className="sr-only">Health: </span>
        {text}
      </span>
      {news && (
        <span className="unread">
          {news}
          <span className="sr-only"> since your last visit</span>
        </span>
      )}
      {demo && !offline && <span className="chip demo">Example</span>}
    </button>
  )
}

export function Header() {
  const profile = useStore((s) => s.profile)!
  const { session, weather, ui, offline } = useStore()
  const setUI = useStore((s) => s.setUI)
  const s = profile.settings
  const now = useNow(s.clock.seconds)
  const { time, period } = formatTime(now, s.clock)
  // In an example layout the weather is an example too, and says so.
  const demoWeather: Weather | null =
    s.demo && !weather
      ? {
          label: 'Example',
          temperature: 68,
          unit: 'F',
          code: 2,
          summary: 'Partly cloudy',
          isDay: now.getHours() > 6 && now.getHours() < 19,
          at: '',
        }
      : null
  const w = weather ?? demoWeather

  return (
    <header className="flex flex-wrap items-center gap-x-5 gap-y-3">
      <div className="flex items-center gap-2.5">
        <Logo />
        <div className="leading-none">
          <span className="text-[13px] font-bold tracking-[0.14em]">FOCUS</span>
          <span className="ml-1.5 text-[13px] font-medium text-mute">Home</span>
        </div>
      </div>
      <div className="hidden h-7 w-px bg-line sm:block" />
      <div className="min-w-[min(100%,11rem)] flex-1">
        {/* The greeting is never cut: it wraps, and on a narrow screen the whole block takes a row of its own. */}
        <h1 className="text-[17px] font-semibold leading-tight tracking-tight [overflow-wrap:anywhere]">
          {greeting(s.ownerName, now)}
        </h1>
        <p className="mt-px text-[12px] text-mute">{formatDate(now, s.clock.dateStyle)}</p>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {w && (
          <div
            className="hidden items-center gap-2 text-fg-2 md:flex"
            title={`${w.summary}${w.label ? `, ${w.label}` : ''}${w.provider ? `. Forecast from ${w.provider}` : ''}`}
          >
            <WeatherIcon w={w} />
            <div className="leading-tight">
              <span className="sr-only">Weather: </span>
              <div className="num text-[13px] font-medium text-fg">
                {w.temperature}°{w.unit}
              </div>
              <div className="text-[10.5px] text-mute">
                {w.summary}
                {demoWeather ? ' · example' : ''}
                {w.provider && <span className="sr-only">. Forecast from {w.provider}</span>}
              </div>
            </div>
          </div>
        )}
        <HealthPill />
        <div className="flex items-baseline gap-1.5 pl-1">
          <span className="sr-only">Current time</span>
          <span className="clock text-[32px] font-light leading-none tracking-[-0.035em]">{time}</span>
          {period && <span className="text-[11px] font-semibold uppercase tracking-wider text-mute">{period}</span>}
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            className="btn ghost icon"
            title="Focus mode: hide everything but the wallpaper and clock (F)"
            aria-label="Focus mode"
            onClick={() => setUI({ focusMode: true })}
          >
            <Maximize2 size={14} />
          </button>
          {session.admin ? (
            <>
              <button
                type="button"
                className={`btn ${ui.edit ? 'on' : 'ghost'}`}
                onClick={() => setUI({ edit: !ui.edit })}
                title="Edit layout (E)"
                aria-pressed={ui.edit}
              >
                {ui.edit ? <Check size={14} /> : <PencilRuler size={14} />}
                <span className="sr-only sm:not-sr-only">{ui.edit ? 'Done' : 'Edit'}</span>
              </button>
              <button
                type="button"
                className="btn ghost icon"
                onClick={() => setUI({ settings: 'appearance' })}
                title="Settings (,)"
                aria-label="Settings"
              >
                <Settings2 size={15} />
              </button>
            </>
          ) : (
            // A household member can only look: no editing, and settings limited to this device and their own sign-in.
            session.role === 'viewer' &&
            !offline && (
              <button
                type="button"
                className="btn ghost icon"
                onClick={() => setUI({ settings: 'device' })}
                title="Settings (,)"
                aria-label="Settings"
              >
                <Settings2 size={15} />
              </button>
            )
          )}
        </div>
      </div>
    </header>
  )
}
