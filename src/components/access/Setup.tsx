// First-run setup: the installation is claimed by whoever can read the one-time code on the server.
import { useState } from 'react'
import { ApiError } from '../../api.ts'
import { useStore } from '../../store.ts'
import {
  AccessShell,
  CopyLine,
  isRateLimit,
  NeedsHttps,
  PasswordInput,
  Problem,
  problemText,
  TextInput,
  useNeedsHttps,
  useWait,
  WaitNotice,
} from './parts.tsx'

export const SETUP_COMMAND = 'docker exec <container> focus-admin setup-token'

/** What was typed, shown the way the code is printed: capitals in groups of four. Spaces, dashes and case do not matter. */
export function tidyCode(raw: string): string {
  const clean = raw.toUpperCase().replace(/[^0-9A-Z]/g, '')
  return clean.replace(/(.{4})(?=.)/g, '$1-')
}

export function Setup() {
  const { claim, boot } = useStore()
  const min = useStore((s) => s.session.passwordMinLength)
  const needsHttps = useNeedsHttps()
  const [code, setCode] = useState('')
  const [password, setPassword] = useState('')
  const [again, setAgain] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ text: string; field?: 'code' | 'password' | 'again'; claimed?: boolean } | null>(
    null,
  )
  const [wait, setWait] = useWait()

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (busy || wait) return
    if (!code.trim()) return setError({ text: 'Type the setup code from the server.', field: 'code' })
    if (password.length < min)
      return setError({ text: `Choose a password of at least ${min} characters.`, field: 'password' })
    if (password !== again) return setError({ text: 'The two passwords are not the same.', field: 'again' })
    setBusy(true)
    setError(null)
    try {
      await claim(code, password)
    } catch (err) {
      if (isRateLimit(err)) setWait(err.retryAfter ?? 60)
      else {
        const c = err instanceof ApiError ? err.code : ''
        setError({
          text: problemText(err, 'setup'),
          field: c === 'bad_setup_code' ? 'code' : c === 'weak_password' ? 'password' : undefined,
          claimed: c === 'already_claimed',
        })
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <AccessShell
      name="setup"
      width={520}
      title="Set up FOCUS Home"
      lead={
        <p>
          This FOCUS Home has no owner yet. To make sure its owner is the person who runs it, setup asks for a one-time
          code that only someone with access to the server can read.
        </p>
      }
    >
      <section className="mt-5" aria-labelledby="setup-step-1">
        <h2 id="setup-step-1" className="text-[13px] font-semibold">
          1. Get the setup code
        </h2>
        <p className="mb-2 mt-1 text-[12.5px] leading-relaxed text-fg-2">On the machine that runs FOCUS Home, run:</p>
        <CopyLine text={SETUP_COMMAND} label="Copy the command" />
        <p className="mt-2 text-[12px] leading-relaxed text-mute">
          Put the name of your FOCUS Home container in place of <span className="num">&lt;container&gt;</span> (
          <span className="num">docker ps</span> lists the names). Not using Docker? In the FOCUS Home folder, run{' '}
          <span className="num">node dist/server/cli.js setup-token</span>. The code works once; if it has expired, the
          same command gives a new one.
        </p>
      </section>

      <section className="mt-5" aria-labelledby="setup-step-2">
        <h2 id="setup-step-2" className="text-[13px] font-semibold">
          2. Enter the code and choose your password
        </h2>
        {needsHttps ? (
          <NeedsHttps onRetry={() => void boot()} />
        ) : (
          <form onSubmit={submit} className="mt-3 space-y-3.5" noValidate>
            {/* Lets a password manager file the new password under a name. */}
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
            <TextInput
              label="Setup code"
              name="setup-code"
              mono
              value={code}
              onChange={(e) => setCode(e.target.value)}
              onBlur={() => setCode((c) => tidyCode(c))}
              autoComplete="off"
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              inputMode="text"
              enterKeyHint="next"
              invalid={error?.field === 'code'}
              describedBy={error?.field === 'code' ? 'setup-problem' : undefined}
              help="Capitals, spaces and dashes do not matter."
            />
            <PasswordInput
              label="New password"
              name="new-password"
              autoComplete="new-password"
              value={password}
              onChange={setPassword}
              invalid={error?.field === 'password'}
              describedBy={error?.field === 'password' ? 'setup-problem' : undefined}
              help={`At least ${min} characters. A few unrelated words are easy to remember and hard to guess.`}
            />
            <PasswordInput
              label="Repeat the password"
              name="repeat-password"
              autoComplete="new-password"
              value={again}
              onChange={setAgain}
              invalid={error?.field === 'again'}
              describedBy={error?.field === 'again' ? 'setup-problem' : undefined}
            />
            {wait > 0 ? (
              <WaitNotice seconds={wait} />
            ) : (
              error && (
                <Problem id="setup-problem">
                  {error.text}
                  {error.claimed && (
                    <>
                      {' '}
                      <button type="button" className="linkish" onClick={() => void boot()}>
                        Go to sign-in
                      </button>
                    </>
                  )}
                </Problem>
              )
            )}
            <button type="submit" className="btn primary w-full" disabled={busy || wait > 0}>
              {busy ? 'Setting up…' : 'Finish setup'}
            </button>
          </form>
        )}
      </section>
    </AccessShell>
  )
}
