// The choices offered right after setup, and again from Settings, Layouts: start with an empty layout,
// look around the example, or import what already exists.
import { ArrowRight, FlaskConical, Import, SquareDashed } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { api } from '../../api.ts'
import { useStore } from '../../store.ts'
import { AccessShell, Problem, problemText } from './parts.tsx'

/** The id the server gives the example layout it creates on a fresh installation. */
const EXAMPLE_ID = 'demo'

type Way = 'empty' | 'example' | 'import'

function Choice({
  icon,
  title,
  children,
  onClick,
  disabled,
  tag,
}: {
  icon: ReactNode
  title: string
  children: ReactNode
  onClick: () => void
  disabled: boolean
  tag?: string
}) {
  return (
    <button type="button" className="choice" onClick={onClick} disabled={disabled}>
      <span className="mt-0.5 grid h-8 w-8 flex-none place-items-center rounded-[9px] bg-surface-3 text-fg-2">
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13.5px] font-semibold text-fg">
          {title}
          {tag && <span className="chip demo">{tag}</span>}
        </span>
        <span className="mt-0.5 block text-[12.5px] leading-relaxed text-fg-2">{children}</span>
      </span>
      <ArrowRight size={15} className="mt-2 flex-none text-mute" aria-hidden />
    </button>
  )
}

export function Welcome() {
  const { profiles, firstRun, setProfiles, switchProfile, setGate, setUI } = useStore()
  const [busy, setBusy] = useState<Way | null>(null)
  const [error, setError] = useState('')

  /** An empty layout to start in: one that is already there, or a new one. */
  const emptyLayout = async (): Promise<string> => {
    const existing = profiles.find((p) => p.apps === 0 && p.id !== EXAMPLE_ID)
    if (existing) return existing.id
    const made = await api.createProfile('Home')
    setProfiles(made.profiles)
    return made.profile.id
  }

  const go = async (way: Way) => {
    setBusy(way)
    setError('')
    try {
      if (way === 'example') {
        let id = profiles.find((p) => p.id === EXAMPLE_ID)?.id
        if (!id) {
          const made = await api.createProfile('Example', 'demo')
          setProfiles(made.profiles)
          id = made.profile.id
        }
        await switchProfile(id)
      } else {
        const id = await emptyLayout()
        // On a fresh installation the empty layout becomes the one every device opens first.
        if (firstRun) setProfiles((await api.makeDefault(id)).profiles)
        await switchProfile(id)
      }
      setGate('app')
      if (way === 'import') setUI({ importer: true })
    } catch (err) {
      setError(problemText(err))
    } finally {
      setBusy(null)
    }
  }

  return (
    <AccessShell
      name="welcome"
      width={560}
      title={firstRun ? 'You are the owner. How do you want to start?' : 'Ways to start'}
      lead={
        <p>
          {firstRun
            ? 'Setup is done and you are signed in. Nobody else can open this FOCUS Home until you let them. Pick a starting point; you can change your mind later in Settings, Layouts.'
            : 'Each of these opens a layout. Nothing you already have is changed or removed.'}
        </p>
      }
    >
      <div className="mt-4 space-y-2.5">
        <Choice
          icon={<SquareDashed size={16} aria-hidden />}
          title="Start empty"
          onClick={() => void go('empty')}
          disabled={!!busy}
        >
          A blank layout that asks for your first application. Add them one at a time, at your own pace. Adding one
          contacts nothing.
        </Choice>
        <Choice
          icon={<FlaskConical size={16} aria-hidden />}
          title="Explore the example"
          tag="Example data"
          onClick={() => void go('example')}
          disabled={!!busy}
        >
          A made-up household with invented applications, statuses and numbers, all marked as examples. It is a layout
          of its own: it never mixes with yours, and a “Remove the example” button stays at its top.
        </Choice>
        <Choice
          icon={<Import size={16} aria-hidden />}
          title="Import"
          onClick={() => void go('import')}
          disabled={!!busy}
        >
          Bring in what you already have: browser bookmarks, a list of addresses, or a file from another dashboard. You
          review everything before it is added, and none of it is contacted.
        </Choice>
      </div>
      {error && (
        <div className="mt-3">
          <Problem>{error}</Problem>
        </div>
      )}
      <p className="mt-4 text-[12.5px] leading-relaxed text-fg-2">
        One thing to remember: everything lives in one data folder on the server. Back it up now and then with{' '}
        <span className="num text-[12px]">focus-admin backup</span>.
      </p>
      {!firstRun && (
        <button type="button" className="btn ghost mt-3" onClick={() => setGate('app')} disabled={!!busy}>
          Back to the dashboard
        </button>
      )}
    </AccessShell>
  )
}
