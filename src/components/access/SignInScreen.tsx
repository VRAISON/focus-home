// Sign-in for the owner (a password) and for a household member (a name with a password, or with the
// one-time code the owner handed over). One real form, so password managers can fill and save it.
import { KeyRound, Users } from 'lucide-react'
import { useState } from 'react'
import { lastSignInKind, rememberSignInKind, type SignInKind } from '../../store/device.ts'
import { useStore } from '../../store.ts'
import {
  AccessShell,
  isRateLimit,
  NeedsHttps,
  Note,
  PasswordInput,
  Problem,
  problemText,
  TextInput,
  useNeedsHttps,
  useWait,
  WaitNotice,
} from './parts.tsx'

const NOTICES = {
  '': '',
  ended: 'Your sign-in has ended. Sign in again to carry on where you were.',
  'signed-out': 'You are signed out.',
  'signed-out-everywhere': 'You are signed out on every device.',
} as const

export function SignInScreen() {
  const { signIn, boot } = useStore()
  const notice = useStore((s) => s.signInNotice)
  const needsHttps = useNeedsHttps()
  const [kind, setKind] = useState<SignInKind>(lastSignInKind)
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [withCode, setWithCode] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [wait, setWait] = useWait()

  const choose = (k: SignInKind) => {
    setKind(k)
    setError('')
    rememberSignInKind(k)
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (busy || wait) return
    const member = kind === 'member'
    if (member && !name.trim()) return setError('Type your name.')
    if (member && withCode ? !code.trim() : !password)
      return setError(member && withCode ? 'Type the one-time code.' : 'Type your password.')
    setBusy(true)
    setError('')
    try {
      await signIn(
        member ? (withCode ? { name: name.trim(), code: code.trim() } : { name: name.trim(), password }) : { password },
      )
    } catch (err) {
      // What was typed stays in place, apart from the secret itself.
      setPassword('')
      if (isRateLimit(err)) setWait(err.retryAfter ?? 60)
      else setError(problemText(err, 'signin'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <AccessShell name="sign-in" title="Sign in" lead={<p>This FOCUS Home is private. Sign in to open it.</p>}>
      {notice && (
        <div className="mt-4">
          <Note>{NOTICES[notice]}</Note>
        </div>
      )}
      {needsHttps ? (
        <NeedsHttps onRetry={() => void boot()} />
      ) : (
        <form onSubmit={submit} className="mt-4 space-y-3.5" noValidate>
          {/* biome-ignore lint/a11y/useSemanticElements: a fieldset cannot be laid out as this two-button row */}
          <div role="group" aria-label="Who is signing in" className="pick">
            <button type="button" aria-pressed={kind === 'owner'} onClick={() => choose('owner')}>
              <KeyRound size={14} aria-hidden />
              Owner
            </button>
            <button type="button" aria-pressed={kind === 'member'} onClick={() => choose('member')}>
              <Users size={14} aria-hidden />
              Household member
            </button>
          </div>

          {kind === 'owner' ? (
            // Lets a password manager find the owner's saved password under one name.
            <input
              className="sr-only"
              type="text"
              name="username"
              autoComplete="username"
              value="owner"
              readOnly
              tabIndex={-1}
              aria-hidden="true"
            />
          ) : (
            <TextInput
              label="Your name"
              name="username"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="next"
              help="The name the owner gave your account."
            />
          )}

          {kind === 'member' && withCode ? (
            <TextInput
              label="One-time code"
              name="one-time-code"
              mono
              value={code}
              onChange={(e) => setCode(e.target.value)}
              autoComplete="one-time-code"
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="go"
              help="The owner gives you this code. It works once; you then choose your own password."
            />
          ) : (
            <PasswordInput
              label="Password"
              name="password"
              autoComplete="current-password"
              value={password}
              onChange={setPassword}
            />
          )}

          {kind === 'member' && (
            <button
              type="button"
              className="linkish"
              onClick={() => {
                setWithCode((v) => !v)
                setError('')
              }}
            >
              {withCode ? 'Use my password instead' : 'I have a one-time code instead'}
            </button>
          )}

          {wait > 0 ? <WaitNotice seconds={wait} /> : error && <Problem>{error}</Problem>}

          <button type="submit" className="btn primary w-full" disabled={busy || wait > 0}>
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      )}

      <details className="mt-4 text-[12.5px] text-fg-2">
        <summary className="linkish inline-flex cursor-pointer items-center">Forgot the password?</summary>
        <div className="mt-2 space-y-1.5 leading-relaxed">
          <p>
            <span className="font-medium text-fg">Household member:</span> ask the owner to set a new one for you in
            Settings, Household access.
          </p>
          <p>
            <span className="font-medium text-fg">Owner:</span> a password cannot be reset from a browser. On the
            machine that runs FOCUS Home, run{' '}
            <span className="num text-[12px]">docker exec -it &lt;container&gt; focus-admin reset-owner</span>. It asks
            for a new password and signs every device out.
          </p>
        </div>
      </details>
    </AccessShell>
  )
}
