// Connecting an assistant: name it, choose what it may see, then the credential, shown once, with the
// exact next steps and a line that says when the assistant's first connection test got through.
import { Check, Clock, TriangleAlert } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import type { ProfileSummary } from '../../../shared/types.ts'
import { type AssistantOverview, api, type CredentialWithSecret } from '../../api.ts'
import { CopyLine, Problem, TextInput, when } from '../access/parts.tsx'
import { Modal, UnsavedChangesPrompt, useUnsavedChangesGuard } from '../ui.tsx'
import { Outside } from './parts.tsx'
import { assistantProblem, PERMISSIONS, type PermissionText } from './text.ts'

const PROGRAM = '<path-to>/focus-home/mcp/dist/focus-mcp.js'

/** The commands for the computer that runs the assistant, with this server's own address filled in. */
function commands() {
  const origin = window.location.origin
  const loopback = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(origin)
  const plainHttp = origin.startsWith('http://') && !loopback
  const address = plainHttp ? 'https://<your-focus-address>' : origin
  return {
    plainHttp,
    loopback,
    login: `node ${PROGRAM} login`,
    register: `claude mcp add --env FOCUS_URL=${address}${loopback ? ' --env FOCUS_ALLOW_LOOPBACK_HTTP=1' : ''} --transport stdio focus-home -- node ${PROGRAM}`,
    test: `FOCUS_URL=${address}${loopback ? ' FOCUS_ALLOW_LOOPBACK_HTTP=1' : ''} node ${PROGRAM} test`,
  }
}

/** Tick boxes for what a connection may see or do. "Whether things are up" is always on. */
export function PermissionChoices({
  scopes,
  chosen,
  onChange,
}: {
  scopes: AssistantOverview['scopes']
  chosen: string[]
  onChange: (ids: string[]) => void
}) {
  const base = useId()
  return (
    <fieldset>
      <legend className="label">What it may see or do</legend>
      <div className="divide-y divide-line rounded-[11px] border border-line px-3">
        {scopes.map((s) => {
          const text: PermissionText = PERMISSIONS[s.id] ?? { label: s.id, reveals: s.description }
          const on = s.always || chosen.includes(s.id)
          return (
            <label key={s.id} className="check-row !items-start py-2">
              <input
                type="checkbox"
                className="mt-[3px]"
                checked={on}
                disabled={s.always}
                aria-describedby={`${base}-${s.id}`}
                onChange={(e) => onChange(e.target.checked ? [...chosen, s.id] : chosen.filter((x) => x !== s.id))}
              />
              <span className="min-w-0">
                <span className="block font-medium">
                  {text.label}
                  {s.always && <span className="font-normal text-fg-2"> (always)</span>}
                </span>
                <span id={`${base}-${s.id}`} className="mt-0.5 block text-[11.5px] leading-snug text-fg-2">
                  {text.reveals}
                </span>
              </span>
            </label>
          )
        })}
      </div>
    </fieldset>
  )
}

export function LayoutChoices({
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
      <legend className="label">In these layouts</legend>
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
      <p className="mt-1 text-[11.5px] leading-snug text-fg-2">
        Apps in any other layout are never counted, listed or found by this connection.
      </p>
    </fieldset>
  )
}

/**
 * The credential, shown this once, and what to do with it. The last line changes by itself when the
 * server records a connection test made with this credential.
 */
export function CredentialHandover({ made, onTested }: { made: CredentialWithSecret; onTested?: () => void }) {
  const c = commands()
  const before = made.credential.lastConnectionTestAt
  const [testedAt, setTestedAt] = useState<string | null>(null)
  const told = useRef(onTested)
  useEffect(() => {
    told.current = onTested
  })
  useEffect(() => {
    if (testedAt) return
    let stopped = false
    const look = async () => {
      try {
        const now = (await api.assistant()).credentials.find((x) => x.id === made.credential.id)
        if (!stopped && now?.lastConnectionTestAt && now.lastConnectionTestAt !== before) {
          setTestedAt(now.lastConnectionTestAt)
          told.current?.()
        }
      } catch {
        /* asked again in a moment */
      }
    }
    const t = setInterval(() => {
      if (!document.hidden) void look()
    }, 3000)
    return () => {
      stopped = true
      clearInterval(t)
    }
  }, [made.credential.id, before, testedAt])

  return (
    <div className="space-y-4" data-handover="">
      <div>
        <p className="text-[12.5px] font-medium text-fg">Credential for {made.credential.name}</p>
        <div className="mt-2">
          <CopyLine text={made.secret} label="Copy the credential" />
        </div>
        <p className="mt-2 text-[12.5px] leading-relaxed text-fg-2">
          Copy it now: it is not shown again. FOCUS Home keeps only a fingerprint of it. Treat it like a password and
          never put it in a command line or a shared file.
        </p>
      </div>

      {c.plainHttp && (
        <div className="access-note warn">
          <TriangleAlert size={15} className="mt-[1px] flex-none" aria-hidden />
          <div className="min-w-0">
            An assistant connects over https only, and this page was opened over plain http. In the commands below,
            replace <span className="num text-[12px]">https://&lt;your-focus-address&gt;</span> with the https address
            of this FOCUS Home.
          </div>
        </div>
      )}

      <div>
        <h3 className="text-[13px] font-semibold">Next, on the computer that runs the assistant</h3>
        <ol className="mt-2 space-y-3 text-[12.5px] leading-relaxed text-fg-2">
          <li>
            <p>
              <span className="font-medium text-fg">1. Save the credential.</span> Run this, paste the credential and
              press Return. It is not shown as you paste.
            </p>
            <div className="mt-1.5">
              <CopyLine text={c.login} label="Copy the command that saves the credential" />
            </div>
          </li>
          <li>
            <p>
              <span className="font-medium text-fg">2. Tell Claude Code about FOCUS Home.</span>
            </p>
            <div className="mt-1.5">
              <CopyLine text={c.register} label="Copy the command that registers with Claude Code" />
            </div>
          </li>
          <li>
            <p>
              <span className="font-medium text-fg">3. Test the connection.</span>
            </p>
            <div className="mt-1.5">
              <CopyLine text={c.test} label="Copy the command that tests the connection" />
            </div>
          </li>
        </ol>
        <p className="mt-2 text-[11.5px] leading-snug text-fg-2">
          Replace <span className="num">&lt;path-to&gt;</span> with the folder that holds your copy of FOCUS Home. The
          guide “Connect an assistant” (docs/MCP.md) explains how to build <span className="num">focus-mcp</span>.
          {c.loopback && ' This address is on this computer only, so the commands allow plain http for it.'}
        </p>
      </div>

      <div className={`access-note ${testedAt ? 'ok' : ''}`} role="status" data-connection-test={testedAt ? 'ok' : ''}>
        {testedAt ? (
          <Check size={15} className="mt-[1px] flex-none" aria-hidden />
        ) : (
          <Clock size={15} className="mt-[1px] flex-none text-mute" aria-hidden />
        )}
        <div className="min-w-0">
          {testedAt ? (
            <>
              <span className="font-medium text-fg">Connection test passed.</span> The assistant reached FOCUS Home with
              this credential ({when(testedAt)}).
            </>
          ) : (
            <>
              <span className="font-medium text-fg">Waiting for a connection test.</span> This line changes by itself
              when step 3 gets through. You can also close this and look at the connection in the list later.
            </>
          )}
        </div>
      </div>
    </div>
  )
}

/** Asked before a credential that was shown once is put away for good. */
function ClosePrompt({ open, onStay, onClose }: { open: boolean; onStay: () => void; onClose: () => void }) {
  return (
    <Modal
      open={open}
      onClose={onStay}
      role="alertdialog"
      presentation="dialog"
      width={400}
      title="Have you copied the credential?"
      closeLabel="Go back"
      footer={
        <div className="roomy contents">
          <button type="button" className="btn ghost" onClick={onStay} data-autofocus="">
            Go back
          </button>
          <button type="button" className="btn" onClick={onClose}>
            Yes, close
          </button>
        </div>
      }
    >
      <p className="text-[12.5px] leading-relaxed text-fg-2">
        It is not shown again. If you have not saved it, go back and copy it, or revoke this connection and make a new
        one.
      </p>
    </Modal>
  )
}

const EXPIRY_CHOICES = [7, 30, 90, 365]
const expiryLabel = (days: number) => (days === 365 ? '1 year' : `${days} days`)

/** The dialog behind "Connect an assistant". */
export function ConnectDialog({
  open,
  overview,
  layouts,
  onClose,
  onChanged,
}: {
  open: boolean
  overview: AssistantOverview
  layouts: ProfileSummary[]
  onClose: () => void
  /** Called whenever the list of connections should be read again. */
  onChanged: () => void
}) {
  const [name, setName] = useState('')
  const [scopes, setScopes] = useState<string[]>(overview.defaults.scopes)
  const [chosen, setChosen] = useState<string[]>([])
  const [days, setDays] = useState(overview.defaults.expiresInDays)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [made, setMade] = useState<CredentialWithSecret | null>(null)
  const [tested, setTested] = useState(false)
  const [asking, setAsking] = useState(false)

  // Every opening starts clean: status only, and a layout ticked only when there is just one to choose.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the dialog opens, so a refresh behind it resets nothing
  useEffect(() => {
    if (!open) return
    setName('')
    setScopes(overview.defaults.scopes)
    setChosen(layouts.length === 1 ? [layouts[0].id] : [])
    setDays(overview.defaults.expiresInDays)
    setError('')
    setMade(null)
    setTested(false)
    setAsking(false)
  }, [open])

  const body = useRef<HTMLDivElement>(null)
  const credentialId = made?.credential.id
  // The form is replaced by the credential: focus goes to its Copy button.
  useEffect(() => {
    if (credentialId) body.current?.querySelector<HTMLElement>('[data-handover] button')?.focus()
  }, [credentialId])
  const guard = useUnsavedChangesGuard(!made && name.trim() !== '', onClose)
  const requestClose = () => {
    if (made && !tested) setAsking(true)
    else if (made) onClose()
    else guard.requestClose()
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (busy) return
    if (!name.trim()) return setError('Give the connection a name, for example "Laptop".')
    if (chosen.length === 0) return setError('Choose at least one layout this connection may see.')
    setBusy(true)
    setError('')
    try {
      setMade(await api.createCredential({ name: name.trim(), scopes, layouts: chosen, expiresInDays: days }))
      onChanged()
    } catch (err) {
      setError(assistantProblem(err))
    } finally {
      setBusy(false)
    }
  }

  const expiry = [...new Set([...EXPIRY_CHOICES, overview.defaults.expiresInDays])]
    .filter((d) => d <= overview.defaults.maxExpiresInDays)
    .sort((a, b) => a - b)
  const formId = useId()
  const expiryId = useId()

  return (
    <Outside>
      <Modal
        open={open}
        onClose={requestClose}
        title={made ? 'Credential created' : 'Connect an assistant'}
        subtitle={made ? 'Shown once. Copy it before you close this.' : 'Choose what this assistant may see.'}
        width={600}
        footer={
          <div className="roomy contents">
            {made ? (
              <button type="button" className="btn primary" onClick={requestClose}>
                Done
              </button>
            ) : (
              <>
                <button type="button" className="btn ghost" onClick={requestClose}>
                  Cancel
                </button>
                <button type="submit" form={formId} className="btn primary" disabled={busy}>
                  {busy ? 'Creating…' : 'Create the credential'}
                </button>
              </>
            )}
          </div>
        }
      >
        <div ref={body} className="roomy">
          {made ? (
            <CredentialHandover
              made={made}
              onTested={() => {
                setTested(true)
                onChanged()
              }}
            />
          ) : (
            <form id={formId} onSubmit={submit} className="space-y-4" noValidate>
              <TextInput
                label="Name"
                name="assistant-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={80}
                autoComplete="off"
                data-autofocus=""
                help="So you recognise it later, for example “Laptop, Claude Code”."
              />
              <PermissionChoices scopes={overview.scopes} chosen={scopes} onChange={setScopes} />
              <LayoutChoices layouts={layouts} chosen={chosen} onChange={setChosen} />
              <div>
                <label className="label" htmlFor={expiryId}>
                  Stops working after
                </label>
                <select id={expiryId} className="field" value={days} onChange={(e) => setDays(Number(e.target.value))}>
                  {expiry.map((d) => (
                    <option key={d} value={d}>
                      {expiryLabel(d)}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-[11.5px] leading-snug text-fg-2">
                  You can revoke it sooner at any time. Whatever the assistant reads is sent to the company that runs
                  it.
                </p>
              </div>
              {error && <Problem>{error}</Problem>}
            </form>
          )}
        </div>
      </Modal>
      <UnsavedChangesPrompt
        guard={guard}
        title="Stop connecting this assistant?"
        message="Nothing has been created yet. What you filled in will be lost."
      />
      <ClosePrompt
        open={asking}
        onStay={() => setAsking(false)}
        onClose={() => {
          setAsking(false)
          onClose()
        }}
      />
    </Outside>
  )
}

/** After "Replace the credential": the new one, shown once. The old one has already stopped working. */
export function RotatedDialog({
  made,
  onClose,
  onChanged,
}: {
  made: CredentialWithSecret | null
  onClose: () => void
  onChanged: () => void
}) {
  const [tested, setTested] = useState(false)
  const [asking, setAsking] = useState(false)
  const [shown, setShown] = useState<CredentialWithSecret | null>(made)
  // Keep the last one while the dialog fades out.
  useEffect(() => {
    if (made) {
      setShown(made)
      setTested(false)
    }
  }, [made])
  const requestClose = () => (tested ? onClose() : setAsking(true))
  return (
    <Outside>
      <Modal
        open={!!made}
        onClose={requestClose}
        title="New credential"
        subtitle="The old one has stopped working. This one is shown once."
        width={600}
        footer={
          <div className="roomy contents">
            <button type="button" className="btn primary" onClick={requestClose}>
              Done
            </button>
          </div>
        }
      >
        <div className="roomy">
          {shown && (
            <CredentialHandover
              made={shown}
              onTested={() => {
                setTested(true)
                onChanged()
              }}
            />
          )}
        </div>
      </Modal>
      <ClosePrompt
        open={asking}
        onStay={() => setAsking(false)}
        onClose={() => {
          setAsking(false)
          onClose()
        }}
      />
    </Outside>
  )
}
