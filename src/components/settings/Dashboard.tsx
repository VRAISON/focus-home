import { useState } from 'react'
import type { Settings as S } from '../../../shared/types.ts'
import { useStore } from '../../store.ts'
import { webSearchOn, webSearchTarget } from '../Search.tsx'
import { Field, Row, Segmented, Switch } from '../ui.tsx'
import { Section } from './parts.tsx'

export function Dashboard() {
  const s = useStore((st) => st.profile!.settings)
  const { setSettings } = useStore()
  const set = <K extends keyof S>(k: K, patch: Partial<S[K]>) =>
    setSettings({ [k]: { ...(s[k] as object), ...patch } } as Partial<S>)
  const [locating, setLocating] = useState('')
  const webOn = webSearchOn(s.search)
  const target = webSearchTarget(s.search)
  const here = () => {
    setLocating('Asking this device…')
    navigator.geolocation?.getCurrentPosition(
      (p) => {
        set('weather', {
          latitude: Math.round(p.coords.latitude * 100) / 100,
          longitude: Math.round(p.coords.longitude * 100) / 100,
        })
        setLocating('')
      },
      () => setLocating('This device did not share a location. Type the coordinates instead.'),
    )
  }
  return (
    <>
      <Section title="Greeting and clock">
        <Row title="Your name">
          <input
            className="field !w-44 max-w-full"
            value={s.ownerName}
            onChange={(e) => setSettings({ ownerName: e.target.value })}
            aria-label="Your name"
          />
        </Row>
        <Row title="Clock">
          <Segmented
            label="Clock"
            value={s.clock.hour12 ? '12' : '24'}
            onChange={(v) => set('clock', { hour12: v === '12' })}
            options={[
              { value: '12', label: '12-hour' },
              { value: '24', label: '24-hour' },
            ]}
          />
        </Row>
        <Row title="Show seconds">
          <Switch checked={s.clock.seconds} onChange={(seconds) => set('clock', { seconds })} label="Show seconds" />
        </Row>
        <Row title="Date">
          <Segmented
            label="Date"
            value={s.clock.dateStyle}
            onChange={(dateStyle) => set('clock', { dateStyle })}
            options={[
              { value: 'long', label: 'Thursday, December 31' },
              { value: 'short', label: 'Dec 31' },
              { value: 'iso', label: '2026-12-31' },
            ]}
          />
        </Row>
      </Section>
      <Section title="Sections">
        <Row title="Favorites row">
          <Switch
            checked={s.showFavorites}
            onChange={(showFavorites) => setSettings({ showFavorites })}
            label="Favorites row"
          />
        </Row>
        <Row
          title="Infrastructure overview"
          help="Only shows figures that come from an integration or the health checks."
        >
          <Switch
            checked={s.showInfrastructure}
            onChange={(showInfrastructure) => setSettings({ showInfrastructure })}
            label="Infrastructure overview"
          />
        </Row>
        <Row title="Open applications in">
          <Segmented
            label="Open applications in"
            value={s.launch}
            onChange={(launch) => setSettings({ launch })}
            options={[
              { value: 'new', label: 'New tab' },
              { value: 'same', label: 'Same tab' },
            ]}
          />
        </Row>
      </Section>
      <Section
        title="Search"
        note="Search looks through your applications in this browser. What you type goes nowhere unless you switch on a web search here and then pick that result."
      >
        <Row
          title="Offer a web search"
          help={
            webOn
              ? `A last result offers to search the web. Picking it sends what you typed to ${target.host || target.name}. Pressing Enter without picking it sends nothing.`
              : 'Off. What you type in search never leaves this device.'
          }
        >
          <Switch checked={webOn} onChange={(web) => set('search', { web, optedIn: web })} label="Offer a web search" />
        </Row>
        {webOn && (
          <Row title="Search with">
            <select
              className="field !w-44 max-w-full"
              value={s.search.engine}
              onChange={(e) => set('search', { engine: e.target.value as S['search']['engine'] })}
              aria-label="Search engine"
            >
              <option value="duckduckgo">DuckDuckGo</option>
              <option value="google">Google</option>
              <option value="brave">Brave</option>
              <option value="kagi">Kagi</option>
              <option value="custom">Custom address</option>
            </select>
          </Row>
        )}
        {webOn && s.search.engine === 'custom' && (
          <div className="py-2.5">
            <Field label="Custom search address" help="Use %s where the search words go.">
              <input
                className="field num !text-[12px]"
                value={s.search.customUrl}
                onChange={(e) => set('search', { customUrl: e.target.value })}
                placeholder="https://search.home.example/?q=%s"
                spellCheck={false}
                autoCapitalize="none"
              />
            </Field>
          </div>
        )}
      </Section>
      <Section
        title="Weather"
        note="Off by default. When on, this server asks Open-Meteo (a free public service, no account) for the forecast at the coordinates below. Nothing else is sent."
      >
        <Row title="Show the weather">
          <Switch
            checked={s.weather.enabled}
            onChange={(enabled) => set('weather', { enabled })}
            label="Show the weather"
          />
        </Row>
        {s.weather.enabled && (
          <>
            <div className="grid grid-cols-1 gap-2 py-2.5 sm:grid-cols-3">
              <Field label="Place name">
                <input
                  className="field"
                  value={s.weather.label}
                  onChange={(e) => set('weather', { label: e.target.value })}
                  placeholder="Home"
                />
              </Field>
              <Field label="Latitude">
                <input
                  className="field"
                  type="number"
                  step="0.01"
                  value={s.weather.latitude ?? ''}
                  onChange={(e) => set('weather', { latitude: e.target.value === '' ? null : Number(e.target.value) })}
                />
              </Field>
              <Field label="Longitude">
                <input
                  className="field"
                  type="number"
                  step="0.01"
                  value={s.weather.longitude ?? ''}
                  onChange={(e) => set('weather', { longitude: e.target.value === '' ? null : Number(e.target.value) })}
                />
              </Field>
            </div>
            <Row title="Units" help={locating || undefined}>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className="btn" onClick={here}>
                  Use this device's location
                </button>
                <Segmented
                  label="Temperature units"
                  value={s.weather.unit}
                  onChange={(unit) => set('weather', { unit })}
                  options={[
                    { value: 'F', label: '°F' },
                    { value: 'C', label: '°C' },
                  ]}
                />
              </div>
            </Row>
          </>
        )}
      </Section>
    </>
  )
}
