import { type SettingsTab, useStore } from '../../store.ts'
import { Drawer } from '../ui.tsx'
import { SETTINGS_TABS, type SettingsTabDef } from './registry.tsx'

/** The settings drawer: a list of tabs on the left and the chosen tab on the right. The tabs come from registry.tsx. */
const ROOMY_HERE = new Set(['appearance', 'dashboard', 'apps', 'layouts'])

export function SettingsDrawer() {
  const tab = useStore((s) => s.ui.settings)
  const role = useStore((s) => s.session.role)
  const hasProfile = useStore((s) => !!s.profile)
  const setUI = useStore((s) => s.setUI)
  // The owner gets every tab; a household member only the ones marked for them.
  const tabs = (SETTINGS_TABS as readonly SettingsTabDef[]).filter((t) =>
    role === 'owner' ? t.for !== 'viewer' : t.for === 'viewer' || t.for === 'everyone',
  )
  const current = tabs.find((t) => t.id === tab)
  const open = !!current && !!role && hasProfile
  return (
    <Drawer
      open={open}
      onClose={() => setUI({ settings: null })}
      width={644}
      title="Settings"
      closeLabel="Close settings"
    >
      {/* On a narrow screen the sections are a block of buttons above the chosen one, all in view at once,
          and the whole panel scrolls as one. From 640px up they are a list on the left. */}
      <div className="scroll flex min-h-0 flex-1 flex-col overflow-y-auto sm:flex-row sm:overflow-visible">
        <nav
          className="flex flex-none flex-wrap gap-1 border-b border-line p-2 sm:w-[172px] sm:flex-col sm:flex-nowrap sm:gap-0.5 sm:border-b-0 sm:border-r"
          aria-label="Settings sections"
        >
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setUI({ settings: t.id as SettingsTab })}
              aria-current={tab === t.id ? 'page' : undefined}
              className={`flex min-h-[44px] flex-none items-center gap-2 rounded-[9px] px-2.5 py-[7px] text-left text-[12.5px] font-medium transition-colors max-sm:border sm:min-h-0 ${tab === t.id ? 'border-line-2 bg-surface-3 text-fg' : 'border-line text-fg-2 hover:bg-surface hover:text-fg sm:text-mute'}`}
            >
              <t.icon size={14} className="flex-none max-sm:hidden" aria-hidden />
              {t.label}
            </button>
          ))}
        </nav>
        <div className="scroll min-w-0 flex-1 px-4 py-4 sm:overflow-y-auto sm:px-5" data-settings-content="">
          {/* These sections get their touch sizes here. The others set their own, inside. */}
          {current &&
            (ROOMY_HERE.has(current.id) ? (
              <div className="roomy">
                <current.Component />
              </div>
            ) : (
              <current.Component />
            ))}
        </div>
      </div>
    </Drawer>
  )
}
