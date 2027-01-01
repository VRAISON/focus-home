// Settings, Security: the signed-in person's own password and devices. The owner also sees the recent
// security events and how to get back in from the server if the password is lost.
import { Check, Lock, LockOpen, LogOut, MonitorSmartphone } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import type { AuditEvent, SessionInfo } from '../../../shared/types.ts'
import { ApiError, api } from '../../api.ts'
import { useStore } from '../../store.ts'
import {
  ago,
  CopyLine,
  isRateLimit,
  PasswordInput,
  Problem,
  problemText,
  useWait,
  WaitNotice,
  when,
} from '../access/parts.tsx'
import { ConfirmButton } from '../ui.tsx'

/** "Firefox on Windows": what a person would call the device, from what its browser says about itself. */
export function deviceName(userAgent: string): string {
  const ua = userAgent || ''
  if (!ua) return 'A program (not a browser)'
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /OPR\//.test(ua)
      ? 'Opera'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Chrome\//.test(ua)
          ? 'Chrome'
          : /Safari\//.test(ua)
            ? 'Safari'
            : ''
  const system = /iPhone/.test(ua)
    ? 'iPhone'
    : /iPad/.test(ua)
      ? 'iPad'
      : /Android/.test(ua)
        ? 'Android'
        : /Mac OS X|Macintosh/.test(ua)
          ? 'Mac'
          : /Windows/.test(ua)
            ? 'Windows'
            : /CrOS/.test(ua)
              ? 'Chromebook'
              : /Linux/.test(ua)
                ? 'Linux'
                : ''
  if (browser && system) return `${browser} on ${system}`
  return browser || system || ua.split(/[ /]/)[0].slice(0, 24) || 'Unknown device'
}

/** One line of the security log in plain words. Unknown kinds are shown as the server named them. */
export function eventText(e: AuditEvent): string {
  const who = e.accountName ?? 'Someone'
  const d = e.detail ?? {}
  const n = typeof d.sessions === 'number' ? d.sessions : typeof d.sessionsEnded === 'number' ? d.sessionsEnded : null
  const devices = (count: number) => `${count} device${count === 1 ? '' : 's'}`
  switch (e.event) {
    case 'setup.code_created':
      return 'A setup code was made on the server'
    case 'setup.failure':
      return 'A wrong setup code was tried'
    case 'setup.claimed':
      return 'Setup was completed and the owner account was created'
    case 'owner.reset':
      return 'The owner password was reset on the server; every device was signed out'
    case 'signin.success':
      return `${who} signed in${d.with === 'one-time code' ? ' with a one-time code' : ''}`
    case 'signin.failure':
      return e.accountName ? `A sign-in as ${e.accountName} failed` : 'A sign-in failed'
    case 'signout':
      return `${who} signed out`
    case 'sessions.revoked':
      return `${who}: ${n === null ? 'devices' : devices(n)} signed out${typeof d.why === 'string' ? ` (${d.why})` : ''}`
    case 'password.changed':
      return `${who} changed their password`
    case 'password.change_refused':
      return `A password change for ${who} was refused: the current password was wrong`
    case 'viewer.created':
      return `${who} was added as a household member`
    case 'viewer.updated':
      return `What ${who} may see was changed`
    case 'viewer.disabled':
      return `${who} was switched off`
    case 'viewer.enabled':
      return `${who} was switched back on`
    case 'viewer.removed':
      return `${who} was removed`
    case 'viewer.password_set':
      return `A temporary password was set for ${who}`
    case 'viewer.code_created':
      return `A one-time sign-in code was made for ${who}`
    default:
      return e.event
  }
}

function Connection() {
  const mode = useStore((s) => s.session.cookieMode)
  const https = window.location.protocol === 'https:'
  return (
    <section className="mb-5" aria-labelledby="sec-connection">
      <h3 id="sec-connection" className="eyebrow mb-2">
        Connection
      </h3>
      <div className="rounded-[12px] border border-line px-3 py-2.5">
        {mode === 'secure' ? (
          <>
            <span className="state ok">
              <Lock size={12} aria-hidden />
              Secure
            </span>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-fg-2">
              Signing in only works over https, and the sign-in cookie is never sent over plain http.
            </p>
          </>
        ) : (
          <>
            <span className="state warn">
              <LockOpen size={12} aria-hidden />
              Plain http allowed
            </span>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-fg-2">
              The server was started with <span className="num text-[12px]">FOCUS_INSECURE_LOCAL=1</span>, so signing in
              works without https. That is fine on a home network you trust
              {https
                ? '; this page itself is open over https.'
                : ', and unsafe anywhere else: passwords cross the network unprotected.'}{' '}
              To require https, remove that setting and put FOCUS Home behind a reverse proxy.
            </p>
          </>
        )}
      </div>
    </section>
  )
}

function PasswordForm() {
  const { changePassword, toast } = useStore()
  const min = useStore((s) => s.session.passwordMinLength)
  const account = useStore((s) => s.account)
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [again, setAgain] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ text: string; field?: 'current' | 'next' | 'again' } | null>(null)
  const [wait, setWait] = useWait()
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (busy || wait) return
    if (!current) return setError({ text: 'Type your current password.', field: 'current' })
    if (next.length < min) return setError({ text: `Choose a password of at least ${min} characters.`, field: 'next' })
    if (next !== again) return setError({ text: 'The two new passwords are not the same.', field: 'again' })
    setBusy(true)
    setError(null)
    try {
      await changePassword(current, next)
      setCurrent('')
      setNext('')
      setAgain('')
      toast('Password changed. Every other device was signed out.')
    } catch (err) {
      if (isRateLimit(err)) setWait(err.retryAfter ?? 60)
      else {
        const code = err instanceof ApiError ? err.code : ''
        setError({
          text: problemText(err, 'password'),
          field: code === 'wrong_password' ? 'current' : code === 'weak_password' ? 'next' : undefined,
        })
      }
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="mb-5" aria-labelledby="sec-password">
      <h3 id="sec-password" className="eyebrow mb-1.5">
        Change your password
      </h3>
      <p className="mb-2.5 text-[12px] leading-snug text-mute">
        Changing it signs you out on every other device. This one stays signed in.
      </p>
      <form onSubmit={submit} className="space-y-3" noValidate>
        <input
          className="sr-only"
          type="text"
          name="username"
          autoComplete="username"
          value={account?.role === 'viewer' ? account.name : 'owner'}
          readOnly
          tabIndex={-1}
          aria-hidden="true"
        />
        <PasswordInput
          label="Current password"
          name="current-password"
          autoComplete="current-password"
          value={current}
          onChange={setCurrent}
          invalid={error?.field === 'current'}
          describedBy={error?.field === 'current' ? 'sec-password-problem' : undefined}
        />
        <div className="grid gap-3 sm:grid-cols-2">
          <PasswordInput
            label="New password"
            name="new-password"
            autoComplete="new-password"
            value={next}
            onChange={setNext}
            invalid={error?.field === 'next'}
            describedBy={error?.field === 'next' ? 'sec-password-problem' : undefined}
            help={`At least ${min} characters.`}
          />
          <PasswordInput
            label="Repeat the new password"
            name="repeat-password"
            autoComplete="new-password"
            value={again}
            onChange={setAgain}
            invalid={error?.field === 'again'}
            describedBy={error?.field === 'again' ? 'sec-password-problem' : undefined}
          />
        </div>
        {wait > 0 ? <WaitNotice seconds={wait} /> : error && <Problem id="sec-password-problem">{error.text}</Problem>}
        <button type="submit" className="btn" disabled={busy || wait > 0}>
          {busy ? 'Changing…' : 'Change password'}
        </button>
      </form>
    </section>
  )
}

function Devices() {
  const { toast, signOutEverywhere, sessionEnded } = useStore()
  const [sessions, setSessions] = useState<SessionInfo[] | null>(null)
  const [error, setError] = useState('')
  const load = useCallback(async () => {
    try {
      setSessions((await api.sessions()).sessions)
      setError('')
    } catch (err) {
      setError(problemText(err))
    }
  }, [])
  useEffect(() => {
    void load()
  }, [load])
  const revoke = async (s: SessionInfo) => {
    try {
      const r = await api.revokeSession(s.id)
      if (s.current) sessionEnded()
      else {
        setSessions(r.sessions)
        toast(`${deviceName(s.userAgent)} was signed out.`)
      }
    } catch (err) {
      toast(problemText(err), 'error')
      void load()
    }
  }
  return (
    <section className="mb-5" aria-labelledby="sec-devices">
      <h3 id="sec-devices" className="eyebrow mb-1.5">
        Signed-in devices
      </h3>
      <p className="mb-2 text-[12px] leading-snug text-mute">
        Every browser that is signed in to your account. A device that is not used for a while is signed out by itself.
      </p>
      {error && <Problem>{error}</Problem>}
      {!sessions && !error && <p className="text-[12.5px] text-fg-2">Loading…</p>}
      {sessions && (
        <ul className="divide-y divide-line rounded-[12px] border border-line" aria-label="Signed-in devices">
          {sessions.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2.5">
              <MonitorSmartphone size={15} className="flex-none text-mute" aria-hidden />
              <div className="min-w-0 flex-1 basis-40">
                <div className="flex flex-wrap items-center gap-1.5 text-[12.5px] font-medium">
                  <span className="break-words">{deviceName(s.userAgent)}</span>
                  {s.current && (
                    <span className="state ok">
                      <Check size={11} aria-hidden />
                      This device
                    </span>
                  )}
                </div>
                <div className="mt-0.5 text-[11.5px] leading-snug text-mute">
                  Last used {ago(s.lastSeenAt)} · signed in {when(s.createdAt)}
                  {s.ip ? (
                    <>
                      {' '}
                      · from <span className="num">{s.ip}</span>
                    </>
                  ) : null}
                </div>
              </div>
              {!s.current && (
                <button
                  type="button"
                  className="btn flex-none"
                  onClick={() => void revoke(s)}
                  aria-label={`Sign out ${deviceName(s.userAgent)}, last used ${ago(s.lastSeenAt)}`}
                >
                  Sign out
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <ConfirmButton
          className="btn"
          confirmLabel="Yes, sign out everywhere"
          onConfirm={() => {
            signOutEverywhere().catch((err) => toast(problemText(err), 'error'))
          }}
        >
          Sign out everywhere
        </ConfirmButton>
        <span className="text-[11.5px] text-mute">Every device, this one included.</span>
      </div>
    </section>
  )
}

function Events() {
  const [events, setEvents] = useState<AuditEvent[] | null>(null)
  const [next, setNext] = useState<number | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const load = useCallback(async (before?: number) => {
    setBusy(true)
    try {
      const r = await api.audit(before, before ? 30 : 12)
      setEvents((old) => (before && old ? [...old, ...r.events] : r.events))
      setNext(r.nextBefore)
      setError('')
    } catch (err) {
      setError(problemText(err))
    } finally {
      setBusy(false)
    }
  }, [])
  useEffect(() => {
    void load()
  }, [load])
  return (
    <section className="mb-5" aria-labelledby="sec-events">
      <h3 id="sec-events" className="eyebrow mb-1.5">
        Recent security events
      </h3>
      <p className="mb-2 text-[12px] leading-snug text-mute">
        Sign-ins, password changes and changes to household access, newest first. Passwords and codes are never
        recorded.
      </p>
      {error && <Problem>{error}</Problem>}
      {!events && !error && <p className="text-[12.5px] text-fg-2">Loading…</p>}
      {events && events.length === 0 && <p className="text-[12.5px] text-fg-2">Nothing has been recorded yet.</p>}
      {events && events.length > 0 && (
        <ul className="divide-y divide-line rounded-[12px] border border-line" aria-label="Recent security events">
          {events.map((e) => (
            <li key={e.id} className="px-3 py-2">
              <div className="break-words text-[12.5px] text-fg">
                {eventText(e)}
                {e.count > 1 && <span className="text-fg-2"> ({e.count} times)</span>}
              </div>
              <div className="mt-0.5 text-[11.5px] text-mute">
                {when(e.at)}
                {e.ip ? (
                  <>
                    {' '}
                    · from <span className="num">{e.ip}</span>
                  </>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
      {next !== null && (
        <button type="button" className="btn mt-2" disabled={busy} onClick={() => void load(next)}>
          {busy ? 'Loading…' : 'Show older events'}
        </button>
      )}
    </section>
  )
}

function LockedOut({ owner }: { owner: boolean }) {
  return (
    <section className="mb-5" aria-labelledby="sec-locked-out">
      <h3 id="sec-locked-out" className="eyebrow mb-1.5">
        If you are locked out
      </h3>
      {owner ? (
        <div className="space-y-2.5 text-[12.5px] leading-relaxed text-fg-2">
          <p>
            The owner password cannot be reset from a browser, so nobody on the network can take this FOCUS Home over.
            If you lose it, run this on the machine that runs FOCUS Home:
          </p>
          <CopyLine text="docker exec -it <container> focus-admin reset-owner" label="Copy the reset command" />
          <p>
            It asks for a new password, then signs out every device, household members included. Your layouts and
            settings are not touched.
          </p>
          <p>
            <span className="font-medium text-fg">About the setup code.</span> It only exists before first setup, in a
            file called <span className="num text-[12px]">setup-token</span> in the data folder, and was removed when
            you became the owner. A file called <span className="num text-[12px]">claimed</span> in the same folder
            keeps setup closed for good, even if the database is lost: FOCUS Home then asks for a repair on the server
            instead of letting a visitor start over.
          </p>
        </div>
      ) : (
        <p className="text-[12.5px] leading-relaxed text-fg-2">
          If you forget your password, ask the owner to set a new one for you. They give you a temporary password or a
          one-time code, and you choose your own again when you sign in.
        </p>
      )}
    </section>
  )
}

export function Security() {
  const { signOut } = useStore()
  const account = useStore((s) => s.account)
  const owner = account?.role === 'owner'
  return (
    <div className="roomy">
      <section className="mb-5" aria-labelledby="sec-who">
        <h3 id="sec-who" className="eyebrow mb-1.5">
          Who you are
        </h3>
        <p className="text-[12.5px] leading-relaxed text-fg-2">
          {owner ? (
            <>
              You are signed in as the <span className="font-medium text-fg">owner</span>. Only you can change this
              dashboard and its settings. Nobody can open it without signing in; who else may look is set under
              Household access.
            </>
          ) : (
            <>
              You are signed in as <span className="font-medium text-fg">{account?.name ?? 'a household member'}</span>.
              You can open the layouts the owner shared with you and launch their applications. You cannot change them.
            </>
          )}
        </p>
      </section>
      <PasswordForm />
      <Devices />
      {owner && <Events />}
      <Connection />
      <LockedOut owner={owner} />
      <button type="button" className="btn" onClick={() => void signOut()}>
        <LogOut size={13} aria-hidden />
        Sign out
      </button>
    </div>
  )
}
