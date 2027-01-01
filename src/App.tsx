import { AnimatePresence, MotionConfig, motion } from 'motion/react'
import { type CSSProperties, useEffect } from 'react'
import { AppEditor } from './components/AppEditor.tsx'
import { AccessGate } from './components/Auth.tsx'
import { DraftsNotice } from './components/assistant/DraftsNotice.tsx'
import { ProposalReview } from './components/assistant/ProposalReview.tsx'
import { ContextMenu } from './components/ContextMenu.tsx'
import { EmptyLayout, ExampleBanner } from './components/EmptyStates.tsx'
import { Favorites } from './components/Favorites.tsx'
import { FocusMode } from './components/FocusMode.tsx'
import { Groups } from './components/Groups.tsx'
import { Header } from './components/Header.tsx'
import { HealthLayer } from './components/health/HealthLayer.tsx'
import { ImportWizard } from './components/ImportWizard.tsx'
import { Infrastructure } from './components/Infra.tsx'
import { isTyping, Search } from './components/Search.tsx'
import { SettingsDrawer } from './components/settings/SettingsDrawer.tsx'
import { Toasts } from './components/Toasts.tsx'
import { dialogOpen } from './components/ui.tsx'
import { startMonitoring, useStore } from './store.ts'

function useTheme() {
  const settings = useStore((s) => s.profile?.settings)
  useEffect(() => {
    if (!settings) return
    const root = document.documentElement
    const dark = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      root.dataset.theme = settings.theme
      root.dataset.mode = settings.mode === 'auto' ? (dark.matches ? 'dark' : 'light') : settings.mode
      root.dataset.motion = settings.motion === 'auto' ? '' : settings.motion
      root.style.setProperty('--accent', settings.accent || `var(--accent-d)`)
      root.style.setProperty('--wall-blur', `${settings.background.blur}px`)
      root.style.setProperty('--wall-dim', String(settings.background.dim / 100))
      document
        .querySelector('meta[name="theme-color"]')
        ?.setAttribute('content', getComputedStyle(root).getPropertyValue('--bg').trim() || '#17181b')
    }
    apply()
    dark.addEventListener('change', apply)
    return () => dark.removeEventListener('change', apply)
  }, [settings])
}

export function App() {
  const { profile, profiles, ui, session, offline } = useStore()
  const { boot, setUI, switchProfile } = useStore()
  // The owner decides, person by person, whether a household member sees system figures.
  const showFigures = useStore((s) => s.session.admin || s.account?.showMetrics !== false)
  useTheme()

  useEffect(() => {
    // First the server says who this is; the dashboard is only asked for once someone is signed in.
    void boot()
  }, [boot])
  // Monitoring refreshes quietly, only while the dashboard is showing and the tab is visible (see store/monitoring.ts).
  useEffect(() => startMonitoring(useStore), [])
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return
      const st = useStore.getState()
      // The shortcuts belong to the dashboard, not to the screens before it.
      if (st.gate !== 'app' || !st.profile) return
      if (st.ui.focusMode) {
        // Escape is handled by focus mode itself, as for any layer.
        if (e.key === 'f') setUI({ focusMode: false })
        return
      }
      // Single-key shortcuts wait while a dialog is open.
      if (dialogOpen()) return
      if (e.key === 'f') setUI({ focusMode: true })
      else if (e.key === 'e' && st.session.admin) setUI({ edit: !st.ui.edit })
      else if (e.key === ',' && st.session.role && !st.offline)
        setUI({ settings: st.session.admin ? 'appearance' : 'device' })
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [setUI])

  const bg = profile?.settings.background.image
  const wallpaper = bg ? (bg.startsWith('file:') ? `/api/icons/${bg.slice(5)}` : bg) : ''

  const motionSetting = profile?.settings.motion ?? 'auto'

  return (
    // Movement made in script follows the same rule as movement made in CSS: the layout's Motion setting, or the device's.
    <MotionConfig reducedMotion={motionSetting === 'reduced' ? 'always' : motionSetting === 'full' ? 'never' : 'user'}>
      {wallpaper ? (
        <>
          <div
            className="wallpaper"
            style={
              { backgroundImage: `url("${wallpaper}")`, filter: ui.focusMode ? 'none' : undefined } as CSSProperties
            }
          />
          <div className="wallpaper-dim" style={ui.focusMode ? { opacity: 0.25 } : undefined} />
        </>
      ) : (
        <div className="atmosphere" />
      )}
      <div className="grain" />
      <AccessGate>
        {profile && (
          <>
            <AnimatePresence>{ui.focusMode && <FocusMode />}</AnimatePresence>
            {/* The page itself. It is made inert while a dialog, drawer or focus mode is in front of it. */}
            <motion.div
              data-app-background=""
              className="relative z-10 mx-auto flex min-h-full w-full max-w-[1760px] flex-col gap-[18px] px-4 pb-10 pt-4 sm:px-6 sm:pt-5 lg:px-8"
              animate={{ opacity: ui.focusMode ? 0 : 1 }}
              style={{ pointerEvents: ui.focusMode ? 'none' : undefined }}
              transition={{ duration: 0.25 }}
            >
              <Header />
              <DraftsNotice />
              <ExampleBanner />
              <Search />
              {offline && (
                // The header's status pill is hidden on narrow screens, so the saved copy is named here too.
                <p className="access-note warn lg:hidden">
                  Server unreachable. This is the copy saved on this device; it cannot be changed until the server
                  answers.
                </p>
              )}
              <main className="flex flex-col gap-[18px]">
                <Favorites />
                {showFigures && <Infrastructure />}
                <Groups />
                {profile.apps.length === 0 && !ui.edit && <EmptyLayout />}
              </main>
              <footer className="mt-auto flex items-center justify-between pt-6 text-[11px] text-faint">
                <span>
                  FOCUS Home {session.version}
                  {profile.settings.demo ? ' · Example layout: statuses and numbers are examples' : ''}
                </span>
                {profiles.length > 1 ? (
                  <label className="flex items-center gap-1.5">
                    Layout
                    <select
                      className="cursor-pointer rounded-md border border-line bg-transparent px-1.5 py-0.5 text-[11px] text-mute hover:text-fg-2"
                      value={profile.id}
                      onChange={(e) => void switchProfile(e.target.value)}
                    >
                      {profiles.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <span>{profile.name}</span>
                )}
              </footer>
            </motion.div>
            <ContextMenu />
            <SettingsDrawer />
            <AppEditor />
            <ImportWizard />
            <ProposalReview />
            <HealthLayer />
          </>
        )}
      </AccessGate>
      <Toasts />
    </MotionConfig>
  )
}
