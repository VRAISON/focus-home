// Who is signed in, and the screens that come before the dashboard (setup, sign-in, a demanded
// password change, recovery). Nothing about the dashboard is asked of the server until it has said
// that someone is signed in.
import type { Session } from '../../shared/types.ts'
import { ApiError, api, listenForAccessEvents } from '../api.ts'
import { claimDevice, forgetPerson, forgetState, lastPersonHere, recallState } from './device.ts'
import { dropPrimed, dropPrimedChoice, dropUnsaved, peekUnsaved, primeState, takeUnsaved } from './layout.ts'
import type { Gate, SessionSlice, Slice, Store } from './types.ts'

const NOBODY: Session = {
  state: 'ready',
  claimed: false,
  role: null,
  version: '',
  cookieMode: 'secure',
  passwordMinLength: 10,
  configured: false,
  admin: false,
}

/** What is emptied when nobody is signed in any more: the layout, what monitoring reported, and anything open. */
const emptied = (s: Store): Partial<Store> => ({
  account: null,
  profiles: [],
  profile: null,
  status: {},
  metrics: [],
  weather: null,
  saving: 'idle',
  offline: false,
  deviceSettings: {},
  ui: { ...s.ui, edit: false, settings: null, editor: null, importer: false, focusMode: false },
})

const signedOut = (session: Session): Session => ({
  ...session,
  role: null,
  admin: false,
  mustChangePassword: undefined,
})

export const sessionSlice: Slice<SessionSlice> = (set, get) => {
  /** Shows the screen that fits what the server said about this browser. */
  const enter = async (session: Session, after: { welcome?: boolean } = {}) => {
    if (session.state === 'recovery') {
      set((s) => ({ ...emptied(s), ready: true, gate: 'recovery', session }))
      return
    }
    if (session.state === 'setup') {
      forgetState()
      set((s) => ({ ...emptied(s), ready: true, gate: 'setup', session }))
      return
    }
    if (!session.role) {
      forgetState()
      dropUnsaved()
      set((s) => ({ ...emptied(s), ready: true, gate: 'signin', session }))
      return
    }
    // Signed in. Learn who this is, and meanwhile ask for the layout, so the two do not wait for each
    // other. The layout is not asked for early when something must happen first: a demanded password
    // change, or a change from before the sign-in ended that has to be saved before reading.
    const lastPerson = lastPersonHere()
    if (!session.mustChangePassword && !peekUnsaved()) primeState()
    let account = null
    try {
      account = (await api.account()).account
    } catch (err) {
      dropPrimed()
      if (err instanceof ApiError && err.unreachable) return unreachable()
      // A refusal here (the sign-in ended in between) has already been reported and handled.
      if (get().gate === 'loading') set({ ready: true, gate: 'signin', session: signedOut(session) })
      return
    }
    // The early request named the layout the last person on this device chose. For anyone else it is thrown away.
    if (lastPerson !== account.id) dropPrimedChoice()
    claimDevice(account.id)
    if (session.mustChangePassword || account.mustChangePassword) {
      dropPrimed()
      set((s) => ({ ...emptied(s), ready: true, gate: 'change-password', session, account, signInNotice: '' }))
      return
    }
    set({ session, account, signInNotice: '' })
    // A change made just before the sign-in ended is saved now, so it is not lost.
    const unsaved = takeUnsaved()
    if (unsaved && account.role === 'owner') {
      try {
        await api.saveProfile(unsaved)
        get().toast('Your last change was saved.')
      } catch {
        get().toast('Your last change could not be saved.', 'error')
      }
    }
    await get().load()
    // The layout was refused because the sign-in ended in between: that is the sign-in screen, not an endless wait.
    if (get().gate === 'loading')
      set((s) => ({ ...emptied(s), ready: true, gate: 'signin', session: signedOut(session) }))
    if (after.welcome && get().gate === 'app') set({ gate: 'welcome' })
  }

  /** The server gave no answer: show the saved copy of the dashboard if this device has one. */
  const unreachable = () => {
    const saved = recallState()
    if (saved)
      set({
        ready: true,
        gate: 'app',
        offline: true,
        // Nothing can be changed without the server, so nobody is treated as the owner meanwhile.
        session: { ...saved.session, admin: false },
        account: saved.account,
        profiles: saved.profiles,
        profile: saved.profile,
      })
    else set((s) => ({ ...emptied(s), ready: true, gate: 'unreachable' }))
  }

  const WITH_SESSION: Gate[] = ['app', 'welcome', 'no-layout', 'change-password']

  // Any call may find that the sign-in is over; the server says so with a code, and it lands here.
  listenForAccessEvents((event) => {
    const { gate } = get()
    if (event === 'signed-out') {
      if (WITH_SESSION.includes(gate)) get().sessionEnded()
    } else if (event === 'password-change-required') {
      if (gate === 'app' || gate === 'welcome' || gate === 'no-layout')
        set((s) => ({ ...emptied(s), account: s.account, gate: 'change-password' }))
    } else if (gate !== 'recovery') void get().boot({ quiet: true })
  })

  return {
    gate: 'loading',
    // Until the server answers, nobody is signed in.
    session: NOBODY,
    account: null,
    signInNotice: '',
    firstRun: false,

    async boot(opts = {}) {
      if (!opts.quiet) set({ gate: 'loading', ready: false })
      try {
        await enter(await api.session())
      } catch (err) {
        if (err instanceof ApiError && err.unreachable) unreachable()
        else set((s) => ({ ...emptied(s), ready: true, gate: 'unreachable' }))
      }
    },

    async claim(code, password) {
      const session = await api.setup(code, password)
      set({ firstRun: true })
      await enter(session, { welcome: true })
    },

    async signIn(credentials) {
      const session = await api.login(credentials)
      await enter(session)
    },

    async changePassword(current, next) {
      await api.password(current, next)
      // The server ended every session of this account and started a new one here. What this
      // device kept is dropped and read again.
      forgetPerson()
      await enter(await api.session())
    },

    async signOut() {
      await api.logout().catch(() => {})
      forgetPerson()
      dropUnsaved()
      set((s) => ({ ...emptied(s), gate: 'signin', session: signedOut(s.session), signInNotice: 'signed-out' }))
    },

    async signOutEverywhere() {
      await api.logoutEverywhere()
      forgetPerson()
      dropUnsaved()
      set((s) => ({
        ...emptied(s),
        gate: 'signin',
        session: signedOut(s.session),
        signInNotice: 'signed-out-everywhere',
      }))
    },

    sessionEnded() {
      // The saved copy goes at once. The rest of what this device keeps stays until it is known who
      // signs in next: the same person keeps it, anyone else starts clean (see `claimDevice`).
      forgetState()
      set((s) => ({ ...emptied(s), gate: 'signin', session: signedOut(s.session), signInNotice: 'ended' }))
    },

    setGate(gate) {
      set(gate === 'app' ? { gate, firstRun: false } : { gate })
    },
  }
}
