// Shown right after signing in with a temporary password or a one-time code: nothing else is
// available until the person has chosen a password of their own.
import { useState } from 'react'
import { ApiError } from '../../api.ts'
import { useStore } from '../../store.ts'
import { AccessShell, isRateLimit, PasswordInput, Problem, problemText, useWait, WaitNotice } from './parts.tsx'

export function ChangePasswordScreen() {
  const { changePassword, signOut } = useStore()
  const account = useStore((s) => s.account)
  const min = useStore((s) => s.session.passwordMinLength)
  const [password, setPassword] = useState('')
  const [again, setAgain] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ text: string; field?: 'password' | 'again' } | null>(null)
  const [wait, setWait] = useWait()

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (busy || wait) return
    if (password.length < min)
      return setError({ text: `Choose a password of at least ${min} characters.`, field: 'password' })
    if (password !== again) return setError({ text: 'The two passwords are not the same.', field: 'again' })
    setBusy(true)
    setError(null)
    try {
      // The current password is not asked for: the server already knows a new one is owed.
      await changePassword('', password)
    } catch (err) {
      if (isRateLimit(err)) setWait(err.retryAfter ?? 60)
      else
        setError({
          text: problemText(err, 'password'),
          field: err instanceof ApiError && err.code === 'weak_password' ? 'password' : undefined,
        })
    } finally {
      setBusy(false)
    }
  }

  return (
    <AccessShell
      name="change-password"
      title="Choose your own password"
      lead={
        <p>
          {account?.name ? `${account.name}, you` : 'You'} signed in with a temporary password or a one-time code.
          Choose a password that only you know. You will use it from now on.
        </p>
      }
    >
      <form onSubmit={submit} className="mt-4 space-y-3.5" noValidate>
        <input
          className="sr-only"
          type="text"
          name="username"
          autoComplete="username"
          value={account?.role === 'owner' ? 'owner' : (account?.name ?? '')}
          readOnly
          tabIndex={-1}
          aria-hidden="true"
        />
        <PasswordInput
          label="New password"
          name="new-password"
          autoComplete="new-password"
          value={password}
          onChange={setPassword}
          invalid={error?.field === 'password'}
          describedBy={error?.field === 'password' ? 'change-problem' : undefined}
          help={`At least ${min} characters. A few unrelated words are easy to remember and hard to guess.`}
        />
        <PasswordInput
          label="Repeat the password"
          name="repeat-password"
          autoComplete="new-password"
          value={again}
          onChange={setAgain}
          invalid={error?.field === 'again'}
          describedBy={error?.field === 'again' ? 'change-problem' : undefined}
        />
        {wait > 0 ? <WaitNotice seconds={wait} /> : error && <Problem id="change-problem">{error.text}</Problem>}
        <div className="flex flex-col gap-2 sm:flex-row-reverse">
          <button type="submit" className="btn primary sm:flex-1" disabled={busy || wait > 0}>
            {busy ? 'Saving…' : 'Save and continue'}
          </button>
          <button type="button" className="btn ghost" onClick={() => void signOut()}>
            Sign out
          </button>
        </div>
      </form>
    </AccessShell>
  )
}
