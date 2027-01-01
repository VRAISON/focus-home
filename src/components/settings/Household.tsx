// Settings, Household access (owner only): who else may look at the dashboard, and at which layouts.
import { Ban, Check, Clock, Plus, UserRound, X } from 'lucide-react'
import { useCallback, useEffect, useId, useState } from 'react'
import type { ProfileSummary, Viewer } from '../../../shared/types.ts'
import { ApiError, api, type ViewerWithCode } from '../../api.ts'
import { useStore } from '../../store.ts'
import { ago, CopyLine, PasswordInput, Problem, problemText, TextInput, when } from '../access/parts.tsx'
import { ConfirmButton, Switch } from '../ui.tsx'

/** What the owner is told after making a person or resetting their sign-in. A code is shown only here, once. */
interface Handover {
  name: string
  code?: string
  codeExpiresAt?: string
}

function viewerProblem(err: unknown): string {
  if (err instanceof ApiError)
    switch (err.code) {
      case 'name_taken':
        return 'Someone already has that name. Choose another.'
      case 'bad_name':
        return 'Give the person a name of up to 40 characters.'
      case 'unknown_layout':
      case 'bad_layouts':
        return 'One of the chosen layouts no longer exists. Close Settings, open it again and choose once more.'
      case 'too_many_viewers':
        return 'There are already as many people as FOCUS Home allows. Remove one first.'
      case 'viewer_disabled':
        return 'This person is switched off. Switch them on first.'
      case 'no_such_viewer':
        return 'This person no longer exists.'
    }
  return problemText(err, 'password')
}

function HandoverNote({ handover, onDone }: { handover: Handover; onDone: () => void }) {
  return (
    <div className="mt-2 rounded-[12px] border border-line-2 bg-surface p-3" data-handover="">
      {handover.code ? (
        <>
          <p className="text-[12.5px] font-medium text-fg">One-time code for {handover.name}</p>
          <div className="mt-2">
            <CopyLine text={handover.code} label="Copy the code" big />
          </div>
          <p className="mt-2 text-[12.5px] leading-relaxed text-fg-2">
            Write it down or copy it now: it is not shown again. {handover.name} opens this address, chooses Household
            member, types the name <span className="font-medium text-fg">{handover.name}</span> and this code, and then
            picks a password of their own. The code works once
            {handover.codeExpiresAt ? `, until ${when(handover.codeExpiresAt)}` : ''}.
          </p>
        </>
      ) : (
        <p className="text-[12.5px] leading-relaxed text-fg-2">
          <span className="font-medium text-fg">{handover.name}</span> can now sign in as Household member with that
          name and the temporary password you typed. They are asked to choose their own password straight away.
        </p>
      )}
      <button type="button" className="btn mt-2.5" onClick={onDone}>
        Done
      </button>
    </div>
  )
}

function LayoutChoices({
  layouts,
  chosen,
  onChange,
}: {
  layouts: ProfileSummary[]
  chosen: string[]
  onChange: (ids: string[]) => void
}) {
  return (
    <fieldset>
      <legend className="label">May see these layouts</legend>
      <div className="rounded-[11px] border border-line px-3 py-1">
        {layouts.map((l) => (
          <label key={l.id} className="check-row">
            <input
              type="checkbox"
              checked={chosen.includes(l.id)}
              onChange={(e) => onChange(e.target.checked ? [...chosen, l.id] : chosen.filter((x) => x !== l.id))}
            />
            <span className="min-w-0 break-words">{l.name}</span>
          </label>
        ))}
      </div>
      {chosen.length === 0 && (
        <p className="mt-1 text-[11.5px] leading-snug text-mute">
          With no layout chosen they can sign in but see nothing.
        </p>
      )}
    </fieldset>
  )
}

function MetricsSwitch({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <div className="text-[12.5px] font-medium text-fg">Show system figures</div>
        <div className="mt-0.5 text-[11.5px] leading-snug text-mute">
          Processor, memory, storage and the other tiles in the infrastructure strip.
        </div>
      </div>
      <Switch checked={on} onChange={onChange} label="Show system figures" />
    </div>
  )
}

/** How the person gets in the first time (or again after a reset): a code made by the server, or a password the owner types. */
function FirstSignIn({
  way,
  setWay,
  password,
  setPassword,
  min,
}: {
  way: 'code' | 'password'
  setWay: (w: 'code' | 'password') => void
  password: string
  setPassword: (p: string) => void
  min: number
}) {
  return (
    <div>
      <div className="label">How they sign in the first time</div>
      {/* biome-ignore lint/a11y/useSemanticElements: a fieldset cannot be laid out as this two-button row */}
      <div role="group" aria-label="How they sign in the first time" className="pick">
        <button type="button" aria-pressed={way === 'code'} onClick={() => setWay('code')}>
          One-time code
        </button>
        <button type="button" aria-pressed={way === 'password'} onClick={() => setWay('password')}>
          Temporary password
        </button>
      </div>
      {way === 'code' ? (
        <p className="mt-1.5 text-[11.5px] leading-snug text-mute">
          FOCUS Home makes a short code and shows it to you once. It works one time, for a day.
        </p>
      ) : (
        <div className="mt-2">
          <PasswordInput
            label="Temporary password"
            name="temporary-password"
            autoComplete="new-password"
            value={password}
            onChange={setPassword}
            help={`At least ${min} characters. You tell it to them; they must replace it when they sign in.`}
          />
        </div>
      )}
    </div>
  )
}

function AddPerson({
  layouts,
  onAdded,
  onCancel,
}: {
  layouts: ProfileSummary[]
  onAdded: (r: ViewerWithCode) => void
  onCancel: () => void
}) {
  const min = useStore((s) => s.session.passwordMinLength)
  const [name, setName] = useState('')
  const [chosen, setChosen] = useState<string[]>([])
  const [metrics, setMetrics] = useState(false)
  const [way, setWay] = useState<'code' | 'password'>('code')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (busy) return
    if (!name.trim()) return setError('Give the person a name.')
    if (way === 'password' && password.length < min)
      return setError(`The temporary password needs at least ${min} characters.`)
    setBusy(true)
    setError('')
    try {
      onAdded(
        await api.createViewer({
          name: name.trim(),
          layouts: chosen,
          showMetrics: metrics,
          ...(way === 'password' ? { password } : {}),
        }),
      )
    } catch (err) {
      setError(viewerProblem(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      onSubmit={submit}
      className="mt-3 space-y-3.5 rounded-[12px] border border-line-2 p-3"
      aria-label="Add a person"
      noValidate
    >
      <TextInput
        label="Name"
        name="household-name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        maxLength={40}
        autoComplete="off"
        data-autofocus=""
        help="They type this name to sign in. Capitals do not matter."
      />
      <LayoutChoices layouts={layouts} chosen={chosen} onChange={setChosen} />
      <MetricsSwitch on={metrics} onChange={setMetrics} />
      <FirstSignIn way={way} setWay={setWay} password={password} setPassword={setPassword} min={min} />
      {error && <Problem>{error}</Problem>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="btn primary" disabled={busy}>
          {busy ? 'Adding…' : 'Add person'}
        </button>
        <button type="button" className="btn ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  )
}

function Person({
  viewer,
  layouts,
  onChanged,
  onRemoved,
}: {
  viewer: Viewer
  layouts: ProfileSummary[]
  onChanged: (v: Viewer) => void
  onRemoved: (list: Viewer[]) => void
}) {
  const toast = useStore((s) => s.toast)
  const min = useStore((s) => s.session.passwordMinLength)
  const headingId = useId()
  const [panel, setPanel] = useState<'none' | 'edit' | 'reset'>('none')
  const [name, setName] = useState(viewer.name)
  const [chosen, setChosen] = useState(viewer.layouts)
  const [metrics, setMetrics] = useState(viewer.showMetrics)
  const [way, setWay] = useState<'code' | 'password'>('code')
  const [password, setPassword] = useState('')
  const [handover, setHandover] = useState<Handover | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const open = (p: 'edit' | 'reset') => {
    setName(viewer.name)
    setChosen(viewer.layouts)
    setMetrics(viewer.showMetrics)
    setPassword('')
    setError('')
    setHandover(null)
    setPanel((now) => (now === p ? 'none' : p))
  }
  const act = async (fn: () => Promise<void>) => {
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (err) {
      setError(viewerProblem(err))
    } finally {
      setBusy(false)
    }
  }
  const save = (e: React.FormEvent) => {
    e.preventDefault()
    void act(async () => {
      onChanged(
        (await api.updateViewer(viewer.id, { name: name.trim(), layouts: chosen, showMetrics: metrics })).viewer,
      )
      setPanel('none')
      toast(`Saved what ${name.trim()} may see.`)
    })
  }
  const reset = (e: React.FormEvent) => {
    e.preventDefault()
    if (way === 'password' && password.length < min)
      return setError(`The temporary password needs at least ${min} characters.`)
    void act(async () => {
      if (way === 'password') {
        onChanged((await api.setViewerPassword(viewer.id, password)).viewer)
        setHandover({ name: viewer.name })
      } else {
        const r = await api.newViewerCode(viewer.id)
        onChanged(r.viewer)
        setHandover({ name: viewer.name, code: r.code, codeExpiresAt: r.codeExpiresAt })
      }
      setPassword('')
    })
  }
  const toggle = () =>
    void act(async () => {
      const v = (await api.updateViewer(viewer.id, { disabled: !viewer.disabled })).viewer
      onChanged(v)
      toast(v.disabled ? `${v.name} is switched off and signed out everywhere.` : `${v.name} can sign in again.`)
    })
  const signOutDevices = () =>
    void act(async () => {
      const r = await api.revokeViewerSessions(viewer.id)
      onChanged({ ...viewer, sessions: 0 })
      toast(`${viewer.name} was signed out on ${r.revoked} device${r.revoked === 1 ? '' : 's'}.`)
    })
  const remove = () =>
    void act(async () => {
      onRemoved((await api.removeViewer(viewer.id)).viewers)
      toast(`${viewer.name} was removed.`)
    })

  const seen = layouts.filter((l) => viewer.layouts.includes(l.id)).map((l) => l.name)
  const waiting = !viewer.lastSeenAt || viewer.mustChangePassword

  return (
    <li className="px-3 py-3" aria-labelledby={headingId} data-person={viewer.name}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <UserRound size={15} className="flex-none text-mute" aria-hidden />
        <h4 id={headingId} className="min-w-0 break-words text-[13px] font-semibold">
          {viewer.name}
        </h4>
        {viewer.disabled ? (
          <span className="state off">
            <Ban size={11} aria-hidden />
            Switched off
          </span>
        ) : waiting ? (
          <span className="state warn">
            <Clock size={11} aria-hidden />
            {viewer.codeExpiresAt ? 'Waiting for first sign-in (code)' : 'Waiting to choose a password'}
          </span>
        ) : (
          <span className="state ok">
            <Check size={11} aria-hidden />
            Can sign in
          </span>
        )}
      </div>
      <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-[12px] leading-snug">
        <dt className="text-mute">Sees</dt>
        <dd className="min-w-0 break-words text-fg-2">{seen.length ? seen.join(', ') : 'No layout yet: nothing'}</dd>
        <dt className="text-mute">System figures</dt>
        <dd className="text-fg-2">{viewer.showMetrics ? 'Shown' : 'Hidden'}</dd>
        <dt className="text-mute">Last seen</dt>
        <dd className="text-fg-2">
          {ago(viewer.lastSeenAt)}
          {viewer.sessions > 0 && ` · signed in on ${viewer.sessions} device${viewer.sessions === 1 ? '' : 's'}`}
        </dd>
        {viewer.codeExpiresAt && !viewer.disabled && (
          <>
            <dt className="text-mute">Code</dt>
            <dd className="text-fg-2">An unused one-time code works until {when(viewer.codeExpiresAt)}</dd>
          </>
        )}
      </dl>
      <div className="mt-2.5 flex flex-wrap gap-1.5">
        <button type="button" className="btn" aria-expanded={panel === 'edit'} onClick={() => open('edit')}>
          Change what they see
        </button>
        <button
          type="button"
          className="btn"
          aria-expanded={panel === 'reset'}
          onClick={() => open('reset')}
          disabled={viewer.disabled}
          title={viewer.disabled ? 'Switch them on first' : undefined}
        >
          Reset sign-in
        </button>
        <button type="button" className="btn" onClick={toggle} disabled={busy}>
          {viewer.disabled ? 'Switch on' : 'Switch off'}
        </button>
        {viewer.sessions > 0 && (
          <button type="button" className="btn" onClick={signOutDevices} disabled={busy}>
            Sign out their devices
          </button>
        )}
        <ConfirmButton
          className="btn danger"
          label={`Remove ${viewer.name}`}
          confirmLabel={`Yes, remove ${viewer.name}`}
          onConfirm={remove}
          disabled={busy}
        >
          Remove
        </ConfirmButton>
      </div>

      {panel === 'edit' && (
        <form onSubmit={save} className="mt-3 space-y-3.5 rounded-[12px] border border-line-2 p-3" noValidate>
          <TextInput
            label="Name"
            name="household-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={40}
            autoComplete="off"
          />
          <LayoutChoices layouts={layouts} chosen={chosen} onChange={setChosen} />
          <MetricsSwitch on={metrics} onChange={setMetrics} />
          <div className="flex flex-wrap gap-2">
            <button type="submit" className="btn primary" disabled={busy || !name.trim()}>
              Save
            </button>
            <button type="button" className="btn ghost" onClick={() => setPanel('none')}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {panel === 'reset' &&
        (handover ? (
          <HandoverNote
            handover={handover}
            onDone={() => {
              setHandover(null)
              setPanel('none')
            }}
          />
        ) : (
          <form onSubmit={reset} className="mt-3 space-y-3.5 rounded-[12px] border border-line-2 p-3" noValidate>
            <p className="text-[12.5px] leading-relaxed text-fg-2">
              Use this when {viewer.name} has forgotten their password or never signed in. A temporary password signs
              them out everywhere; either way they choose a new password of their own.
            </p>
            <FirstSignIn way={way} setWay={setWay} password={password} setPassword={setPassword} min={min} />
            <div className="flex flex-wrap gap-2">
              <button type="submit" className="btn primary" disabled={busy}>
                {way === 'code' ? 'Make a code' : 'Set the temporary password'}
              </button>
              <button type="button" className="btn ghost" onClick={() => setPanel('none')}>
                Cancel
              </button>
            </div>
          </form>
        ))}
      {error && (
        <div className="mt-2">
          <Problem>{error}</Problem>
        </div>
      )}
    </li>
  )
}

export function Household() {
  const layouts = useStore((s) => s.profiles)
  const [viewers, setViewers] = useState<Viewer[] | null>(null)
  const [error, setError] = useState('')
  const [adding, setAdding] = useState(false)
  const [handover, setHandover] = useState<Handover | null>(null)
  const load = useCallback(async () => {
    try {
      setViewers((await api.viewers()).viewers)
      setError('')
    } catch (err) {
      setError(problemText(err))
    }
  }, [])
  useEffect(() => {
    void load()
  }, [load])

  return (
    <div className="roomy">
      <p className="text-[12.5px] leading-relaxed text-fg-2">
        Only you can open this FOCUS Home. Here you can let people in your household look at the layouts you choose for
        them. You can switch a person off or remove them at any time.
      </p>
      <div className="mb-4 mt-3 grid gap-3 rounded-[12px] border border-line p-3 sm:grid-cols-2">
        <div>
          <h3 className="flex items-center gap-1.5 text-[12.5px] font-semibold">
            <Check size={13} className="text-ok" aria-hidden />A household member can
          </h3>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-[12px] leading-snug text-fg-2">
            <li>open the layouts you pick and launch what is on them</li>
            <li>see whether those applications are up</li>
            <li>change how the dashboard looks on their own device</li>
            <li>change their own password</li>
          </ul>
        </div>
        <div>
          <h3 className="flex items-center gap-1.5 text-[12.5px] font-semibold">
            <X size={13} className="text-bad" aria-hidden />
            They cannot
          </h3>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-[12px] leading-snug text-fg-2">
            <li>change, add or remove anything</li>
            <li>see your other layouts, or applications you have hidden</li>
            <li>see settings, integrations, keys, imports or other people</li>
            <li>see system figures, unless you allow it for them</li>
          </ul>
        </div>
      </div>

      <h3 className="eyebrow mb-1.5">People</h3>
      {error && <Problem>{error}</Problem>}
      {!viewers && !error && <p className="text-[12.5px] text-fg-2">Loading…</p>}
      {viewers && viewers.length === 0 && !adding && !handover && (
        <div className="rounded-[12px] border border-dashed border-line-2 px-4 py-5 text-center" data-empty="">
          <p className="text-[13px] font-medium text-fg">Nobody else can open this dashboard</p>
          <p className="mx-auto mt-1 max-w-sm text-[12.5px] leading-relaxed text-fg-2">
            That is how FOCUS Home starts, and it is fine to leave it this way. Add a person only when someone else at
            home should see a layout.
          </p>
        </div>
      )}
      {viewers && viewers.length > 0 && (
        <ul
          className="divide-y divide-line rounded-[12px] border border-line"
          aria-label="People with household access"
        >
          {viewers.map((v) => (
            <Person
              key={v.id}
              viewer={v}
              layouts={layouts}
              onChanged={(next) => setViewers((list) => (list ?? []).map((x) => (x.id === next.id ? next : x)))}
              onRemoved={setViewers}
            />
          ))}
        </ul>
      )}

      {handover && <HandoverNote handover={handover} onDone={() => setHandover(null)} />}
      {adding ? (
        <AddPerson
          layouts={layouts}
          onCancel={() => setAdding(false)}
          onAdded={(r) => {
            setAdding(false)
            setHandover({ name: r.viewer.name, code: r.code, codeExpiresAt: r.codeExpiresAt })
            void load()
          }}
        />
      ) : (
        !handover && (
          <button type="button" className="btn mt-3" onClick={() => setAdding(true)}>
            <Plus size={13} aria-hidden />
            Add a person
          </button>
        )
      )}
    </div>
  )
}
