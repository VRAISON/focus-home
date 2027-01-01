// Settings, Assistant access (owner only): whether an AI assistant may read this dashboard at all,
// which connections exist and what each may see, which launch links may be given out, and the
// drafts assistants have made.
import { Ban, Bot, Check, Clock, Plus, TriangleAlert, X } from 'lucide-react'
import { useCallback, useEffect, useId, useState } from 'react'
import type { ProfileSummary } from '../../../shared/types.ts'
import {
  type AssistantCredential,
  type AssistantLinkChoice,
  type AssistantOverview,
  api,
  type CredentialWithSecret,
} from '../../api.ts'
import { useStore } from '../../store.ts'
import { ago, Problem, problemText, TextInput, when } from '../access/parts.tsx'
import { ConnectDialog, LayoutChoices, PermissionChoices, RotatedDialog } from '../assistant/ConnectDialog.tsx'
import { ProposalList } from '../assistant/ProposalList.tsx'
import { useAssistant } from '../assistant/state.ts'
import { assistantProblem, lastAsked, permissionLabel, plural } from '../assistant/text.ts'
import { ConfirmButton, Switch } from '../ui.tsx'

function StatusLabel({ credential, off }: { credential: AssistantCredential; off: boolean }) {
  if (credential.status === 'revoked')
    return (
      <span className="state off">
        <Ban size={11} aria-hidden />
        Revoked
      </span>
    )
  if (credential.status === 'expired')
    return (
      <span className="state warn">
        <Clock size={11} aria-hidden />
        Expired
      </span>
    )
  if (off)
    return (
      <span className="state off">
        <Ban size={11} aria-hidden />
        Paused: assistant access is off
      </span>
    )
  return (
    <span className="state ok">
      <Check size={11} aria-hidden />
      Works
    </span>
  )
}

function Connection({
  credential,
  overview,
  layouts,
  onChanged,
  onRotated,
}: {
  credential: AssistantCredential
  overview: AssistantOverview
  layouts: ProfileSummary[]
  onChanged: () => void
  onRotated: (made: CredentialWithSecret) => void
}) {
  const toast = useStore((s) => s.toast)
  const headingId = useId()
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(credential.name)
  const [scopes, setScopes] = useState(credential.scopes)
  const [chosen, setChosen] = useState(credential.layouts)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const active = credential.status === 'active'

  const act = async (fn: () => Promise<void>) => {
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (err) {
      setError(assistantProblem(err))
    } finally {
      setBusy(false)
    }
  }
  const openEdit = () => {
    setName(credential.name)
    setScopes(credential.scopes)
    setChosen(credential.layouts)
    setError('')
    setEditing((v) => !v)
  }
  const save = (e: React.FormEvent) => {
    e.preventDefault()
    if (chosen.length === 0) return setError('Choose at least one layout this connection may see.')
    void act(async () => {
      await api.updateCredential(credential.id, { name: name.trim(), scopes, layouts: chosen })
      setEditing(false)
      toast(`Saved what ${name.trim()} may see. It applies from its next request.`)
      onChanged()
    })
  }
  const revoke = () =>
    void act(async () => {
      await api.revokeCredential(credential.id)
      setEditing(false)
      toast(`${credential.name} was revoked. It stops working on its next request.`)
      onChanged()
    })
  const rotate = () =>
    void act(async () => {
      onRotated(await api.rotateCredential(credential.id))
      onChanged()
    })
  const remove = () =>
    void act(async () => {
      await api.removeCredential(credential.id)
      toast(`${credential.name} was removed.`)
      onChanged()
    })

  const seen = layouts.filter((l) => credential.layouts.includes(l.id)).map((l) => l.name)

  return (
    <li className="px-3 py-3" aria-labelledby={headingId} data-connection={credential.name}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Bot size={15} className="flex-none text-mute" aria-hidden />
        <h4 id={headingId} className="min-w-0 break-words text-[13px] font-semibold">
          {credential.name}
        </h4>
        <StatusLabel credential={credential} off={!overview.enabled} />
      </div>
      <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-[12px] leading-snug">
        <dt className="text-mute">May see or do</dt>
        <dd className="min-w-0 break-words text-fg-2">{credential.scopes.map(permissionLabel).join(', ')}</dd>
        <dt className="text-mute">Layouts</dt>
        <dd className="min-w-0 break-words text-fg-2">{seen.length ? seen.join(', ') : 'None left: sees nothing'}</dd>
        <dt className="text-mute">{credential.status === 'expired' ? 'Expired' : 'Expires'}</dt>
        <dd className="text-fg-2">{when(credential.expiresAt)}</dd>
        <dt className="text-mute">Last used</dt>
        <dd className="min-w-0 break-words text-fg-2">
          {credential.lastUsedAt
            ? `${ago(credential.lastUsedAt)} · ${lastAsked(credential.lastUsedRoute)}`
            : 'Never used'}
        </dd>
        <dt className="text-mute">Used</dt>
        <dd className="text-fg-2">{plural(credential.useCount, 'time')}</dd>
        <dt className="text-mute">Connection test</dt>
        <dd className="text-fg-2" data-last-test="">
          {credential.lastConnectionTestAt
            ? `Passed ${ago(credential.lastConnectionTestAt)}`
            : active
              ? 'Not run yet. On the assistant’s computer: focus-mcp test'
              : 'Not run yet'}
        </dd>
      </dl>
      <div className="mt-2.5 flex flex-wrap gap-1.5">
        {active && (
          <>
            <button type="button" className="btn" aria-expanded={editing} onClick={openEdit}>
              Change what it sees
            </button>
            <ConfirmButton
              className="btn"
              confirmClassName="btn on"
              label={`Replace the credential of ${credential.name}`}
              title="Makes a new credential and stops the old one at once"
              confirmLabel="Yes, stop the old one now"
              onConfirm={rotate}
              disabled={busy}
            >
              Replace the credential
            </ConfirmButton>
            <ConfirmButton
              className="btn danger"
              label={`Revoke ${credential.name}`}
              confirmLabel={`Yes, revoke ${credential.name}`}
              onConfirm={revoke}
              disabled={busy}
            >
              Revoke
            </ConfirmButton>
          </>
        )}
        {!active && (
          <ConfirmButton
            className="btn danger"
            label={`Remove from the list: ${credential.name}`}
            confirmLabel={`Yes, remove ${credential.name}`}
            onConfirm={remove}
            disabled={busy}
          >
            Remove from the list
          </ConfirmButton>
        )}
      </div>
      {editing && (
        <form onSubmit={save} className="mt-3 space-y-3.5 rounded-[12px] border border-line-2 p-3" noValidate>
          <TextInput
            label="Name"
            name="assistant-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={80}
            autoComplete="off"
          />
          <PermissionChoices scopes={overview.scopes} chosen={scopes} onChange={setScopes} />
          <LayoutChoices layouts={layouts} chosen={chosen} onChange={setChosen} />
          <div className="flex flex-wrap gap-2">
            <button type="submit" className="btn primary" disabled={busy || !name.trim()}>
              Save
            </button>
            <button type="button" className="btn ghost" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {error && (
        <div className="mt-2">
          <Problem>{error}</Problem>
        </div>
      )}
    </li>
  )
}

/** Which apps' addresses may be handed to an assistant that has the "Launch links" permission. */
function LaunchLinks({ layouts, inUse }: { layouts: ProfileSummary[]; inUse: boolean }) {
  const current = useStore((s) => s.profile?.id)
  const [layoutId, setLayoutId] = useState(() => layouts.find((l) => l.id === current)?.id ?? layouts[0]?.id ?? '')
  const [apps, setApps] = useState<AssistantLinkChoice[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const selectId = useId()
  useEffect(() => {
    if (!layoutId) return
    let stale = false
    setApps(null)
    setError('')
    api
      .assistantLinks(layoutId)
      .then((r) => {
        if (!stale) setApps(r.apps)
      })
      .catch((err) => {
        if (!stale) setError(assistantProblem(err))
      })
    return () => {
      stale = true
    }
  }, [layoutId])

  const set = async (app: AssistantLinkChoice, approve: boolean) => {
    setBusy(app.appId)
    setError('')
    // The tick shows at once; the server's answer then says how things really are.
    setApps((list) => (list ?? []).map((a) => (a.appId === app.appId ? { ...a, approved: approve } : a)))
    try {
      setApps(
        (await api.setAssistantLinks(layoutId, approve ? { approve: [app.appId] } : { revoke: [app.appId] })).apps,
      )
    } catch (err) {
      setApps((list) => (list ?? []).map((a) => (a.appId === app.appId ? { ...a, approved: app.approved } : a)))
      setError(assistantProblem(err))
    } finally {
      setBusy('')
    }
  }

  return (
    <section className="mt-5" aria-label="Launch links">
      <h3 className="eyebrow mb-1.5">Launch links</h3>
      <p className="mb-2 text-[12px] leading-snug text-fg-2">
        A connection with the “Launch links” permission is given the address of an app only if you tick it here. The
        address is sent exactly as shown: sign-in details, and anything after a “?” or “#”, are always removed.
        {!inUse && ' No connection has that permission at the moment, so nothing is given out.'}
      </p>
      {layouts.length > 1 && (
        <div className="mb-2">
          <label className="label" htmlFor={selectId}>
            Layout
          </label>
          <select id={selectId} className="field" value={layoutId} onChange={(e) => setLayoutId(e.target.value)}>
            {layouts.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </div>
      )}
      {error && <Problem>{error}</Problem>}
      {!apps && !error && <p className="text-[12.5px] text-fg-2">Loading…</p>}
      {apps && apps.length === 0 && <p className="text-[12.5px] text-fg-2">This layout has no apps.</p>}
      {apps && apps.length > 0 && (
        <ul className="divide-y divide-line rounded-[12px] border border-line px-3" aria-label="Apps and their links">
          {apps.map((a) => (
            <li key={a.appId} data-link-app={a.name}>
              <label className={`check-row !items-start py-2 ${a.link ? '' : '!cursor-default'}`}>
                <input
                  type="checkbox"
                  className="mt-[3px]"
                  checked={a.approved}
                  disabled={!a.link}
                  onChange={(e) => busy !== a.appId && void set(a, e.target.checked)}
                />
                <span className="min-w-0">
                  <span className="block break-words font-medium">{a.name}</span>
                  {a.link ? (
                    <span className="num mt-0.5 block break-all text-[11.5px] text-fg-2">{a.link}</span>
                  ) : (
                    <span className="mt-0.5 block text-[11.5px] text-fg-2">
                      No web address that can be shared, so there is nothing to approve.
                    </span>
                  )}
                  {a.addressChanged && (
                    <span className="mt-1 flex items-start gap-1.5 text-[11.5px] leading-snug text-fg">
                      <TriangleAlert size={13} className="mt-[1px] flex-none text-warn" aria-hidden />
                      The address changed after you approved it, so it is no longer given out. Tick it to approve the
                      new address.
                    </span>
                  )}
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

export function Assistant() {
  const layouts = useStore((s) => s.profiles)
  const toast = useStore((s) => s.toast)
  const [overview, setOverview] = useState<AssistantOverview | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [rotated, setRotated] = useState<CredentialWithSecret | null>(null)
  const load = useCallback(async () => {
    try {
      const o = await api.assistant()
      setOverview(o)
      useAssistant.getState().set({ enabled: o.enabled, waiting: o.openProposals })
      setError('')
    } catch (err) {
      setError(problemText(err))
    }
  }, [])
  useEffect(() => {
    void load()
  }, [load])

  const toggle = async (enabled: boolean) => {
    setBusy(true)
    try {
      const o = await api.setAssistantEnabled(enabled)
      setOverview(o)
      useAssistant.getState().set({ enabled: o.enabled, waiting: o.openProposals })
      toast(
        enabled ? 'Assistant access is on.' : 'Assistant access is off. No connection works until you switch it on.',
      )
    } catch (err) {
      setError(assistantProblem(err))
    } finally {
      setBusy(false)
    }
  }

  const on = !!overview?.enabled
  const credentials = overview?.credentials ?? []

  return (
    <div className="roomy" data-assistant={overview ? (on ? 'on' : 'off') : 'loading'}>
      <p className="text-[12.5px] leading-relaxed text-fg-2">
        An assistant here is a program such as Claude Code, running on your own computer, that reads this dashboard
        through a small helper called <span className="num text-[12px]">focus-mcp</span>. It is optional, and off until
        you switch it on. FOCUS Home works the same without it.
      </p>
      <div className="mb-4 mt-3 grid gap-3 rounded-[12px] border border-line p-3 sm:grid-cols-2">
        <div>
          <h3 className="flex items-center gap-1.5 text-[12.5px] font-semibold">
            <Check size={13} className="text-ok" aria-hidden />
            An assistant can
          </h3>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-[12px] leading-snug text-fg-2">
            <li>read what you allow, in the layouts you choose, and nothing else</li>
            <li>draft a layout for you to look at, if you allow that</li>
          </ul>
        </div>
        <div>
          <h3 className="flex items-center gap-1.5 text-[12.5px] font-semibold">
            <X size={13} className="text-bad" aria-hidden />
            It cannot
          </h3>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-[12px] leading-snug text-fg-2">
            <li>change anything: a draft waits until you approve it here</li>
            <li>open a link, start a check or contact your services</li>
            <li>read a password, a key or its own credential</li>
          </ul>
        </div>
        <p className="flex items-start gap-1.5 text-[12px] leading-snug text-fg sm:col-span-2">
          <TriangleAlert size={13} className="mt-[2px] flex-none text-warn" aria-hidden />
          <span>
            <span className="font-medium">What it reads leaves this server.</span> It goes to the assistant on your
            computer and from there, usually, to the company that runs the assistant, which may keep it under its own
            terms. Allow only what you are comfortable sharing.
          </span>
        </p>
      </div>

      {error && <Problem>{error}</Problem>}
      {!overview && !error && <p className="text-[12.5px] text-fg-2">Loading…</p>}

      {overview && (
        <>
          <div className="flex items-center justify-between gap-4 rounded-[12px] border border-line px-3 py-2.5">
            <div className="min-w-0">
              <div className="text-[13px] font-medium text-fg">Let assistants connect</div>
              <div className="mt-0.5 text-[11.5px] leading-snug text-fg-2" data-assistant-state="">
                {on
                  ? 'On. Each connection below sees only what you gave it.'
                  : 'Off. Nothing can be read by an assistant.'}
              </div>
            </div>
            <Switch checked={on} onChange={(v) => !busy && void toggle(v)} label="Let assistants connect" />
          </div>

          {(on || credentials.length > 0) && (
            <>
              <h3 className="eyebrow mb-1.5 mt-5">Connections</h3>
              {credentials.length === 0 ? (
                <div className="rounded-[12px] border border-dashed border-line-2 px-4 py-5 text-center" data-empty="">
                  <p className="text-[13px] font-medium text-fg">No assistant is connected</p>
                  <p className="mx-auto mt-1 max-w-sm text-[12.5px] leading-relaxed text-fg-2">
                    Connect one when you want to ask an assistant about your services. You choose what it may see, and
                    you can revoke it at any time.
                  </p>
                </div>
              ) : (
                <ul
                  className="divide-y divide-line rounded-[12px] border border-line"
                  aria-label="Assistant connections"
                >
                  {[
                    ...credentials.filter((c) => c.status === 'active'),
                    ...credentials.filter((c) => c.status !== 'active'),
                  ].map((c) => (
                    <Connection
                      key={c.id}
                      credential={c}
                      overview={overview}
                      layouts={layouts}
                      onChanged={load}
                      onRotated={setRotated}
                    />
                  ))}
                </ul>
              )}
              {on && (
                <button type="button" className="btn mt-3" onClick={() => setConnecting(true)}>
                  <Plus size={13} aria-hidden />
                  Connect an assistant
                </button>
              )}
            </>
          )}

          <ProposalList waiting={overview.openProposals} onChanged={load} />

          {on && layouts.length > 0 && (
            <LaunchLinks
              layouts={layouts}
              inUse={credentials.some((c) => c.status === 'active' && c.scopes.includes('links'))}
            />
          )}

          <ConnectDialog
            open={connecting}
            overview={overview}
            layouts={layouts}
            onClose={() => setConnecting(false)}
            onChanged={load}
          />
          <RotatedDialog made={rotated} onClose={() => setRotated(null)} onChanged={load} />
        </>
      )}
    </div>
  )
}
