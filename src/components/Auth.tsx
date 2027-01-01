// The gate in front of the dashboard. It shows exactly one of: first-run setup, sign-in, a demanded
// password change, the recovery notice, "cannot reach the server", "nothing shared yet", the choices
// after setup, or the dashboard itself (its children). The screens live in ./access/.
import type { ReactNode } from 'react'
import { useStore } from '../store.ts'
import { ChangePasswordScreen } from './access/ChangePassword.tsx'
import { Setup } from './access/Setup.tsx'
import { SignInScreen } from './access/SignInScreen.tsx'
import { NoLayoutScreen, RecoveryScreen, UnreachableScreen } from './access/States.tsx'
import { Welcome } from './access/Welcome.tsx'

export function AccessGate({ children }: { children: ReactNode }) {
  const gate = useStore((s) => s.gate)
  const hasLayout = useStore((s) => !!s.profile)
  switch (gate) {
    case 'loading':
      // Nothing is drawn for the moment it takes the server to say who this is.
      return (
        <div className="sr-only" role="status">
          Loading FOCUS Home
        </div>
      )
    case 'setup':
      return <Setup />
    case 'signin':
      return <SignInScreen />
    case 'change-password':
      return <ChangePasswordScreen />
    case 'recovery':
      return <RecoveryScreen />
    case 'unreachable':
      return <UnreachableScreen />
    case 'no-layout':
      return <NoLayoutScreen />
    case 'welcome':
      return <Welcome />
    default:
      return hasLayout ? children : <UnreachableScreen />
  }
}
