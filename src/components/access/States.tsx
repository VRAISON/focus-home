// The screens that explain why there is no dashboard: the server needs repair, the server cannot be
// reached, or nothing has been shared with this person yet.
import { useState } from 'react'
import { useStore } from '../../store.ts'
import { AccessShell } from './parts.tsx'

function CheckAgain({ label = 'Check again' }: { label?: string }) {
  const boot = useStore((s) => s.boot)
  const [busy, setBusy] = useState(false)
  return (
    <button
      type="button"
      className="btn"
      disabled={busy}
      onClick={async () => {
        setBusy(true)
        await boot({ quiet: true })
        setBusy(false)
      }}
    >
      {busy ? 'Checking…' : label}
    </button>
  )
}

/** The server locked itself rather than start over. It says what is wrong and what to do; this screen repeats it. */
export function RecoveryScreen() {
  const recovery = useStore((s) => s.session.recovery)
  return (
    <AccessShell
      name="recovery"
      width={560}
      title="FOCUS Home needs repair on the server"
      lead={
        <p>
          {recovery?.message ??
            'This FOCUS Home was set up before, but it cannot confirm its owner right now. Nothing was reset.'}
        </p>
      }
    >
      <h2 className="mt-5 text-[13px] font-semibold">What to do</h2>
      <ol className="mt-2 list-decimal space-y-2 pl-5 text-[12.5px] leading-relaxed text-fg-2">
        {(recovery?.steps ?? ['Look at the server log for the reason, then restart FOCUS Home.']).map((step) => (
          <li key={step} className="break-words">
            {step}
          </li>
        ))}
      </ol>
      <p className="mt-4 text-[12.5px] leading-relaxed text-fg-2">
        This cannot be done from a browser, on purpose: only someone with access to the machine can repair it. Your
        links and settings are not shown until then.
      </p>
      <div className="mt-4">
        <CheckAgain />
      </div>
    </AccessShell>
  )
}

/** No answer from the server, and this device holds no saved copy to show instead. */
export function UnreachableScreen() {
  return (
    <AccessShell
      name="unreachable"
      title="FOCUS Home cannot reach its server"
      lead={
        <p>
          There is no saved copy of the dashboard on this device. Check that the server is running and that this device
          is on the same network, then try again.
        </p>
      }
    >
      <div className="mt-4">
        <CheckAgain label="Try again" />
      </div>
    </AccessShell>
  )
}

/** A household member whose account has no layout yet. */
export function NoLayoutScreen() {
  const signOut = useStore((s) => s.signOut)
  const name = useStore((s) => s.account?.name)
  return (
    <AccessShell
      name="no-layout"
      title="Nothing has been shared with you yet"
      lead={
        <p>
          {name ? `${name}, you` : 'You'} are signed in, but the owner has not chosen a layout for you to see. Ask them
          to pick one in Settings, Household access.
        </p>
      }
    >
      <div className="mt-4 flex flex-wrap gap-2">
        <CheckAgain />
        <button type="button" className="btn ghost" onClick={() => void signOut()}>
          Sign out
        </button>
      </div>
    </AccessShell>
  )
}
