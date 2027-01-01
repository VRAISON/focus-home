// A household member's own look for the dashboard. It is kept on this device only: a household
// member cannot change the layout itself, so nothing here is sent to the server.
import type { ThemeId } from '../../../shared/types.ts'
import { useStore } from '../../store.ts'
import { Row, Segmented } from '../ui.tsx'
import { Section } from './parts.tsx'

const THEMES: { id: ThemeId; name: string }[] = [
  { id: 'graphite', name: 'Graphite' },
  { id: 'midnight', name: 'Midnight' },
  { id: 'obsidian', name: 'Obsidian' },
  { id: 'arctic', name: 'Arctic' },
  { id: 'forest', name: 'Forest' },
]

export function DeviceAppearance() {
  const s = useStore((st) => st.profile!.settings)
  const set = useStore((st) => st.setDeviceSettings)
  return (
    <div className="roomy">
      <p className="mb-3 text-[12.5px] leading-relaxed text-fg-2">
        These choices change how the dashboard looks on this device only. They are kept in this browser and are not sent
        anywhere. The applications and their order are set by the owner.
      </p>
      <Section title="Colour">
        <Row title="Theme">
          <select
            className="field !w-40"
            aria-label="Theme"
            value={s.theme}
            // The owner's accent belongs to the owner's theme, so another theme brings its own.
            onChange={(e) => set({ theme: e.target.value as ThemeId, accent: '' })}
          >
            {THEMES.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </Row>
        <Row title="Mode" help="Auto follows this device.">
          <Segmented
            label="Mode"
            value={s.mode}
            onChange={(mode) => set({ mode })}
            options={[
              { value: 'dark', label: 'Dark' },
              { value: 'light', label: 'Light' },
              { value: 'auto', label: 'Auto' },
            ]}
          />
        </Row>
      </Section>
      <Section title="Cards">
        <Row title="Style">
          <Segmented
            label="Card style"
            value={s.displayMode}
            onChange={(displayMode) => set({ displayMode })}
            options={[
              { value: 'compact', label: 'Compact' },
              { value: 'standard', label: 'Standard' },
              { value: 'detailed', label: 'Detailed' },
            ]}
          />
        </Row>
        <Row title="Spacing">
          <Segmented
            label="Spacing"
            value={s.density}
            onChange={(density) => set({ density })}
            options={[
              { value: 'cozy', label: 'Tight' },
              { value: 'comfortable', label: 'Normal' },
              { value: 'spacious', label: 'Roomy' },
            ]}
          />
        </Row>
      </Section>
      <Section title="Behaviour">
        <Row title="Open applications in">
          <Segmented
            label="Open applications in"
            value={s.launch}
            onChange={(launch) => set({ launch })}
            options={[
              { value: 'same', label: 'This tab' },
              { value: 'new', label: 'A new tab' },
            ]}
          />
        </Row>
        <Row title="Movement" help="Auto follows this device's reduced-motion setting.">
          <Segmented
            label="Movement"
            value={s.motion}
            onChange={(motion) => set({ motion })}
            options={[
              { value: 'auto', label: 'Auto' },
              { value: 'reduced', label: 'Less' },
              { value: 'full', label: 'Full' },
            ]}
          />
        </Row>
      </Section>
    </div>
  )
}
