// Pieces shared by the screens shown before the dashboard (setup, sign-in, password change, recovery)
// and by the Security and Household settings.
import { Check, Copy, Eye, EyeOff, TriangleAlert } from 'lucide-react'
import { type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { ApiError } from '../../api.ts'
import { useStore } from '../../store.ts'
import { Logo } from '../Header.tsx'

/** The frame of every screen shown in place of the dashboard: the logo, one card, one heading. */
export function AccessShell({
  title,
  lead,
  children,
  width = 440,
  name,
}: {
  title: string
  lead?: ReactNode
  children?: ReactNode
  width?: number
  /** A stable name for tests and styles, for example "setup". */
  name: string
}) {
  const version = useStore((s) => s.session.version)
  const heading = useRef<HTMLHeadingElement>(null)
  // A new screen announces itself: focus moves to its heading, and Tab then reaches its first control.
  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
  }, [])
  return (
    <main className="access relative z-10 flex min-h-full flex-col items-center px-4 py-8 sm:py-12" data-screen={name}>
      <div className="my-auto w-full" style={{ maxWidth: width }}>
        <div className="mb-4 flex items-center gap-2.5 px-1">
          <Logo size={28} />
          <div className="leading-none">
            <span className="text-[13px] font-bold tracking-[0.14em]">FOCUS</span>
            <span className="ml-1.5 text-[13px] font-medium text-fg-2">Home</span>
          </div>
        </div>
        <div className="access-card">
          <h1
            ref={heading}
            tabIndex={-1}
            data-focus-ring="none"
            className="text-[19px] font-semibold leading-tight tracking-tight"
          >
            {title}
          </h1>
          {lead && <div className="mt-2 text-[13px] leading-relaxed text-fg-2">{lead}</div>}
          {children}
        </div>
        {version && <p className="mt-3 px-1 text-[11.5px] text-mute">FOCUS Home {version}</p>}
      </div>
    </main>
  )
}

/** A message that something went wrong, read out when it appears. The icon means the colour is not the only signal. */
export function Problem({ children, id }: { children: ReactNode; id?: string }) {
  return (
    <div id={id} role="alert" className="access-note bad">
      <TriangleAlert size={15} className="mt-[1px] flex-none" aria-hidden />
      <div className="min-w-0">{children}</div>
    </div>
  )
}

/** A calm note: something to know, not something wrong. */
export function Note({ children, icon }: { children: ReactNode; icon?: ReactNode }) {
  return (
    <div className="access-note">
      {icon}
      <div className="min-w-0">{children}</div>
    </div>
  )
}

/** Copies text, also where the browser offers no clipboard (a page opened over plain http). */
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    /* fall through to the older way */
  }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    return ok
  } catch {
    return false
  }
}

/** A command or a code on its own line, with a button that copies it. */
export function CopyLine({ text, label, big }: { text: string; label: string; big?: boolean }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  useEffect(() => {
    if (state === 'idle') return
    const t = setTimeout(() => setState('idle'), 2500)
    return () => clearTimeout(t)
  }, [state])
  return (
    <div className="copy-line">
      <code
        className={`num min-w-0 flex-1 select-all break-words ${big ? 'text-[17px] tracking-[0.06em]' : 'text-[12px]'}`}
      >
        {text}
      </code>
      <button
        type="button"
        className="btn flex-none"
        onClick={async () => setState((await copyText(text)) ? 'copied' : 'failed')}
        aria-label={label}
      >
        {state === 'copied' ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
        {state === 'copied' ? 'Copied' : 'Copy'}
      </button>
      <span className="sr-only" aria-live="polite">
        {state === 'copied'
          ? 'Copied.'
          : state === 'failed'
            ? 'Could not copy. Select the text and copy it by hand.'
            : ''}
      </span>
      {state === 'failed' && (
        <span className="basis-full text-[11.5px] text-fg-2">Could not copy. Select the text and copy it by hand.</span>
      )}
    </div>
  )
}

/** A password box with a button that shows what was typed. */
export function PasswordInput({
  label,
  value,
  onChange,
  autoComplete,
  help,
  name,
  invalid,
  describedBy,
  autoFocus,
}: {
  label: string
  value: string
  onChange: (v: string) => void
  autoComplete: 'current-password' | 'new-password'
  help?: ReactNode
  name: string
  invalid?: boolean
  /** The id of a message that explains what is wrong with this field. */
  describedBy?: string
  autoFocus?: boolean
}) {
  const id = useId()
  const [shown, setShown] = useState(false)
  const describes = [help ? `${id}-help` : '', describedBy ?? ''].filter(Boolean).join(' ') || undefined
  return (
    <div>
      <label className="label" htmlFor={id}>
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          name={name}
          className="field !pr-11"
          type={shown ? 'text' : 'password'}
          autoComplete={autoComplete}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={invalid || undefined}
          aria-describedby={describes}
          data-autofocus={autoFocus ? '' : undefined}
        />
        <button
          type="button"
          className="peek"
          onClick={() => setShown((s) => !s)}
          aria-pressed={shown}
          aria-label={`Show ${label.toLowerCase()}`}
          title={shown ? 'Hide' : 'Show'}
        >
          {shown ? <EyeOff size={15} aria-hidden /> : <Eye size={15} aria-hidden />}
        </button>
      </div>
      {help && (
        <p id={`${id}-help`} className="mt-1 text-[11.5px] leading-snug text-mute">
          {help}
        </p>
      )}
    </div>
  )
}

/** A labelled text box for the access screens (the shared `Field` cannot carry these attributes through). */
export function TextInput({
  label,
  help,
  invalid,
  describedBy,
  mono,
  ...input
}: {
  label: string
  help?: ReactNode
  invalid?: boolean
  describedBy?: string
  mono?: boolean
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'className' | 'id'>) {
  const id = useId()
  const describes = [help ? `${id}-help` : '', describedBy ?? ''].filter(Boolean).join(' ') || undefined
  return (
    <div>
      <label className="label" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        className={`field${mono ? ' num !text-[14px] !tracking-[0.04em]' : ''}`}
        aria-invalid={invalid || undefined}
        aria-describedby={describes}
        {...input}
      />
      {help && (
        <p id={`${id}-help`} className="mt-1 text-[11.5px] leading-snug text-mute">
          {help}
        </p>
      )}
    </div>
  )
}

/** Counts down the seconds the server asked for before another try. Zero means "go ahead". */
export function useWait(): [number, (seconds: number | undefined) => void] {
  const [until, setUntil] = useState(0)
  const [left, setLeft] = useState(0)
  useEffect(() => {
    if (!until) return
    const tick = () => {
      const s = Math.max(0, Math.ceil((until - performance.now()) / 1000))
      setLeft(s)
      if (s === 0) setUntil(0)
    }
    tick()
    const t = setInterval(tick, 250)
    return () => clearInterval(t)
  }, [until])
  return [left, (seconds) => setUntil(seconds && seconds > 0 ? performance.now() + seconds * 1000 : 0)]
}

export function clock(seconds: number): string {
  const m = Math.floor(seconds / 60)
  return `${m}:${String(seconds % 60).padStart(2, '0')}`
}

/** "Too many attempts": said once for a screen reader, with a clock that runs down for the eye. */
export function WaitNotice({ seconds }: { seconds: number }) {
  // The sentence a screen reader hears is fixed when the wait starts, so it is not read again every second.
  const [spoken] = useState(() => (seconds < 90 ? `${seconds} seconds` : `${Math.ceil(seconds / 60)} minutes`))
  return (
    <div className="access-note bad">
      <TriangleAlert size={15} className="mt-[1px] flex-none" aria-hidden />
      <div className="min-w-0">
        <span role="alert" className="sr-only">
          Too many attempts. You can try again in {spoken}.
        </span>
        <span aria-hidden>
          Too many attempts. You can try again in <span className="num font-medium">{clock(seconds)}</span>.
        </span>
      </div>
    </div>
  )
}

/** What to tell the person for each refusal the server can give on the access screens. */
export function problemText(err: unknown, where: 'setup' | 'signin' | 'password' | 'other' = 'other'): string {
  if (!(err instanceof ApiError)) return 'Something went wrong. Try again.'
  if (err.unreachable)
    return 'FOCUS Home cannot reach its server. Check that it is running and that this device is on the same network, then try again.'
  switch (err.code) {
    case 'bad_setup_code':
      return 'That setup code is not right, or it has expired. Run the command again to see the current code.'
    case 'already_claimed':
      return 'This FOCUS Home already has an owner. Sign in instead.'
    case 'invalid_credentials':
      // The same words whatever was wrong, so nothing is learned from a guess.
      return where === 'signin'
        ? 'That did not match. Check what you typed and try again.'
        : 'That is not right. Check what you typed and try again.'
    case 'wrong_password':
      return 'The current password is not right.'
    case 'weak_password':
      return `That password cannot be used. ${err.message}`
    case 'insecure_connection':
      return 'This page was opened over plain http, so signing in is switched off. Open FOCUS Home over https.'
    case 'bad_origin':
      return 'This address is not one FOCUS Home accepts changes from. The person who runs the server can add it to FOCUS_TRUSTED_ORIGINS.'
    case 'missing_header':
      return 'The request was not complete. Reload the page and try again.'
    case 'recovery_needed':
      return 'FOCUS Home has locked itself and needs repair on the server.'
    case 'not_signed_in':
      return 'Your sign-in has ended. Sign in again.'
    case 'owner_only':
    case 'read_only':
      return 'Only the owner can do that.'
    case 'too_many_attempts':
    case 'too_many_requests':
      return 'Too many attempts. Wait a little and try again.'
    default:
      return err.message || 'Something went wrong. Try again.'
  }
}

export const isRateLimit = (err: unknown): err is ApiError =>
  err instanceof ApiError &&
  (err.status === 429 || err.code === 'too_many_attempts' || err.code === 'too_many_requests')

/** True when sign-in cannot work from this page: the server insists on https and the page came over http. */
export function useNeedsHttps(): boolean {
  const mode = useStore((s) => s.session.cookieMode)
  return mode === 'secure' && window.location.protocol === 'http:'
}

/** Said before anyone types a password into a page that cannot accept it. */
export function NeedsHttps({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="mt-4">
      <div className="access-note warn">
        <TriangleAlert size={15} className="mt-[1px] flex-none" aria-hidden />
        <div className="min-w-0">
          <p className="font-medium text-fg">Signing in needs a secure connection (https)</p>
          <p className="mt-1">
            This page was opened over plain http. FOCUS Home will not accept a password this way, because anyone on the
            network between this device and the server could read it.
          </p>
        </div>
      </div>
      <h2 className="mt-4 text-[13px] font-semibold">What to do</h2>
      <ul className="mt-1.5 list-disc space-y-1.5 pl-5 text-[12.5px] leading-relaxed text-fg-2">
        <li>
          Open FOCUS Home through its <span className="num text-[12px]">https://</span> address, if it has one.
        </li>
        <li>
          Or, if you only use it on a home network you trust, the person who runs the server can allow plain http: set{' '}
          <span className="num text-[12px]">FOCUS_INSECURE_LOCAL=1</span> and restart FOCUS Home.
        </li>
      </ul>
      <button type="button" className="btn mt-4" onClick={onRetry}>
        Check again
      </button>
    </div>
  )
}

/** Date and time in the person's own format, for lists of devices and events. */
export function when(iso: string | null | undefined): string {
  if (!iso) return 'never'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return 'unknown'
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(d)
}

/** "3 minutes ago", "yesterday": for "last seen". Falls back to the date for anything older than a week. */
export function ago(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return 'never'
  const t = new Date(iso).getTime()
  if (Number.isNaN(t)) return 'unknown'
  const s = Math.max(0, Math.round((now - t) / 1000))
  if (s < 90) return 'just now'
  const rel = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })
  if (s < 3600) return rel.format(-Math.round(s / 60), 'minute')
  if (s < 86_400) return rel.format(-Math.round(s / 3600), 'hour')
  if (s < 7 * 86_400) return rel.format(-Math.round(s / 86_400), 'day')
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(t)
}
