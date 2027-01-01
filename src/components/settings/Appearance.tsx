import { Check, ImagePlus, Plus, X } from 'lucide-react'
import { useRef } from 'react'
import type { ThemeId } from '../../../shared/types.ts'
import { api } from '../../api.ts'
import { fileToBase64 } from '../../lib.ts'
import { useStore } from '../../store.ts'
import { Row, Segmented } from '../ui.tsx'
import { Section, Slider } from './parts.tsx'

const THEMES: { id: ThemeId; name: string; bg: string; accent: string }[] = [
  { id: 'graphite', name: 'Graphite', bg: '#1b1c20', accent: '#8fa8ff' },
  { id: 'midnight', name: 'Midnight', bg: '#15142b', accent: '#9d8cff' },
  { id: 'obsidian', name: 'Obsidian', bg: '#0c0c0b', accent: '#e9b872' },
  { id: 'arctic', name: 'Arctic', bg: '#14202b', accent: '#6fd0f2' },
  { id: 'forest', name: 'Forest', bg: '#13211c', accent: '#63cf9b' },
]
const ACCENTS: [string, string][] = [
  ['', 'From the theme'],
  ['#8fa8ff', 'Blue'],
  ['#9d8cff', 'Violet'],
  ['#f472b6', 'Pink'],
  ['#fb7185', 'Rose'],
  ['#e9b872', 'Sand'],
  ['#63cf9b', 'Green'],
  ['#6fd0f2', 'Sky'],
]

export function Appearance() {
  const s = useStore((st) => st.profile!.settings)
  const { setSettings, toast } = useStore()
  const file = useRef<HTMLInputElement>(null)
  const upload = async (f?: File) => {
    if (!f) return
    try {
      setSettings({
        background: { ...s.background, image: (await api.uploadImage(await fileToBase64(f), f.type, true)).icon },
      })
    } catch (e: any) {
      toast(e?.message ?? 'The image could not be saved.', 'error')
    }
  }
  return (
    <>
      <section className="mb-5">
        <h3 className="eyebrow mb-2">Theme</h3>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(92px,1fr))] gap-2">
          {THEMES.map((t) => (
            <button
              type="button"
              key={t.id}
              onClick={() => setSettings({ theme: t.id })}
              aria-pressed={s.theme === t.id}
              className={`rounded-[12px] border p-1.5 text-left transition-colors ${s.theme === t.id ? 'border-accent' : 'border-line hover:border-line-2'}`}
            >
              <span className="relative block h-12 overflow-hidden rounded-[8px]" style={{ background: t.bg }}>
                <span
                  className="absolute -left-3 -top-4 h-12 w-16 rounded-full opacity-40 blur-lg"
                  style={{ background: t.accent }}
                />
                <span className="absolute bottom-1.5 left-1.5 h-1.5 w-6 rounded-full bg-white/25" />
                <span
                  className="absolute bottom-1.5 right-1.5 h-1.5 w-1.5 rounded-full"
                  style={{ background: t.accent }}
                />
              </span>
              <span className="mt-1.5 block px-0.5 text-[11.5px] font-medium">{t.name}</span>
            </button>
          ))}
        </div>
      </section>
      <Section title="Colour">
        <Row title="Mode" help="Auto follows this device.">
          <Segmented
            label="Mode"
            value={s.mode}
            onChange={(mode) => setSettings({ mode })}
            options={[
              { value: 'dark', label: 'Dark' },
              { value: 'light', label: 'Light' },
              { value: 'auto', label: 'Auto' },
            ]}
          />
        </Row>
        <Row title="Accent">
          <div className="flex flex-wrap items-center">
            {ACCENTS.map(([c, label]) => (
              <button
                type="button"
                key={c || 'theme'}
                title={label}
                aria-label={label}
                aria-pressed={s.accent === c}
                onClick={() => setSettings({ accent: c })}
                className="grid h-8 w-8 place-items-center rounded-full [@media(max-width:639.98px),(pointer:coarse)]:h-11 [@media(max-width:639.98px),(pointer:coarse)]:w-11"
              >
                <span
                  className={`grid h-[22px] w-[22px] place-items-center rounded-full border-2 ${s.accent === c ? 'border-fg' : 'border-line-2'}`}
                  style={{ background: c || 'var(--accent-d)' }}
                >
                  {s.accent === c && <Check size={11} color="#000" strokeWidth={3} aria-hidden />}
                </span>
              </button>
            ))}
            <label
              className="relative grid h-8 w-8 cursor-pointer place-items-center rounded-full text-fg-2 [@media(max-width:639.98px),(pointer:coarse)]:h-11 [@media(max-width:639.98px),(pointer:coarse)]:w-11"
              title="Pick any colour"
            >
              <span className="grid h-[22px] w-[22px] place-items-center rounded-full border border-dashed border-line-2">
                <Plus size={11} aria-hidden />
              </span>
              <input
                type="color"
                className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                value={s.accent || '#8fa8ff'}
                onChange={(e) => setSettings({ accent: e.target.value })}
                aria-label="Custom accent colour"
              />
            </label>
          </div>
        </Row>
      </Section>
      <Section title="Background">
        <Row title="Wallpaper" help="Stored on this server. JPEG, PNG or WebP up to 8 MB.">
          <div className="flex flex-wrap items-center gap-1.5">
            <button type="button" className="btn" onClick={() => file.current?.click()}>
              <ImagePlus size={13} aria-hidden />
              {s.background.image ? 'Replace' : 'Choose image'}
            </button>
            {s.background.image && (
              <button
                type="button"
                className="btn ghost icon"
                title="Remove the wallpaper"
                aria-label="Remove the wallpaper"
                onClick={() => setSettings({ background: { ...s.background, image: '' } })}
              >
                <X size={14} aria-hidden />
              </button>
            )}
            <input
              ref={file}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              hidden
              onChange={(e) => {
                void upload(e.target.files?.[0])
                e.target.value = ''
              }}
            />
          </div>
        </Row>
        {s.background.image && (
          <>
            <Row title="Blur">
              <Slider
                label="Blur"
                min={0}
                max={40}
                value={s.background.blur}
                onChange={(blur) => setSettings({ background: { ...s.background, blur } })}
              />
            </Row>
            <Row title="Dim">
              <Slider
                label="Dim"
                min={0}
                max={90}
                value={s.background.dim}
                onChange={(dim) => setSettings({ background: { ...s.background, dim } })}
              />
            </Row>
          </>
        )}
      </Section>
      <Section title="Cards">
        <Row title="Display" help="Compact shows icons, Detailed adds the description and response history.">
          <Segmented
            label="Display"
            value={s.displayMode}
            onChange={(displayMode) => setSettings({ displayMode })}
            options={[
              { value: 'compact', label: 'Compact' },
              { value: 'standard', label: 'Standard' },
              { value: 'detailed', label: 'Detailed' },
            ]}
          />
        </Row>
        <Row title="Size">
          <Segmented
            label="Size"
            value={s.cardSize}
            onChange={(cardSize) => setSettings({ cardSize })}
            options={[
              { value: 'small', label: 'Small' },
              { value: 'medium', label: 'Medium' },
              { value: 'large', label: 'Large' },
            ]}
          />
        </Row>
        <Row title="Spacing">
          <Segmented
            label="Spacing"
            value={s.density}
            onChange={(density) => setSettings({ density })}
            options={[
              { value: 'cozy', label: 'Tight' },
              { value: 'comfortable', label: 'Regular' },
              { value: 'spacious', label: 'Roomy' },
            ]}
          />
        </Row>
        <Row title="Motion" help="Auto follows this device's reduced-motion setting.">
          <Segmented
            label="Motion"
            value={s.motion}
            onChange={(motion) => setSettings({ motion })}
            options={[
              { value: 'auto', label: 'Auto' },
              { value: 'reduced', label: 'Reduced' },
              { value: 'full', label: 'Full' },
            ]}
          />
        </Row>
      </Section>
    </>
  )
}
