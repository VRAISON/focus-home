// What this browser keeps between visits, and how it is forgotten.
//
// Everything about a person's dashboard (the saved copy for offline use, the chosen layout, launch
// history, collapsed groups) lives under keys that start with "focus." and is removed when they sign
// out, change their password, or someone else signs in here. Three things are kept on purpose,
// because they say nothing about anyone's dashboard:
//
//   focus.look        theme and colour mode last shown, so the sign-in screen matches the dashboard
//   focus.signin      whether the sign-in form last showed "Owner" or "Household member"
//   focus.device.*    a household member's own appearance choices for this device
import type { Account, Profile, ProfileSummary, Session, Settings } from '../../shared/types.ts'
import type { DeviceSettings } from './types.ts'

const STATE = 'focus.state'
const PERSON = 'focus.person'
export const CHOSEN_LAYOUT = 'focus.profile'
const LOOK = 'focus.look'
const SIGNIN_KIND = 'focus.signin'
const DEVICE = 'focus.device.'
const KEPT = (key: string) => key === LOOK || key === SIGNIN_KIND || key.startsWith(DEVICE)

function read<T>(key: string): T | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') as T | null
  } catch {
    return null
  }
}
function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* storage full or blocked */
  }
}
function remove(key: string) {
  try {
    localStorage.removeItem(key)
  } catch {
    /* blocked */
  }
}

/** The saved copy of the dashboard, shown (read-only) when the server cannot be reached. */
export interface SavedState {
  account: Account
  session: Session
  profiles: ProfileSummary[]
  profile: Profile
}

export function rememberState(state: SavedState) {
  write(STATE, state)
}
export function recallState(): SavedState | null {
  const s = read<SavedState>(STATE)
  return s?.profile && s.account ? s : null
}
export function forgetState() {
  remove(STATE)
}

/** Removes everything this browser holds about the person who was using the dashboard. */
export function forgetPerson() {
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith('focus') && !KEPT(key)) localStorage.removeItem(key)
    for (const key of Object.keys(sessionStorage)) if (key.startsWith('focus')) sessionStorage.removeItem(key)
  } catch {
    /* blocked */
  }
}

/**
 * Notes who is using this browser now. When it is someone else than last time, what the last
 * person left behind is removed first.
 */
/** The account that last used the dashboard in this browser, if it is known. */
export function lastPersonHere(): string | null {
  try {
    return localStorage.getItem(PERSON)
  } catch {
    return null
  }
}

export function claimDevice(accountId: string) {
  let last: string | null = null
  try {
    last = localStorage.getItem(PERSON)
  } catch {
    /* blocked */
  }
  if (last !== accountId) forgetPerson()
  try {
    localStorage.setItem(PERSON, accountId)
  } catch {
    /* blocked */
  }
}

export function chosenLayout(): string | undefined {
  try {
    return localStorage.getItem(CHOSEN_LAYOUT) ?? undefined
  } catch {
    return undefined
  }
}
export function chooseLayout(id: string) {
  try {
    localStorage.setItem(CHOSEN_LAYOUT, id)
  } catch {
    /* blocked */
  }
}

// ---- The look of the screens shown before sign-in ----

type Look = Pick<Settings, 'theme' | 'mode' | 'accent' | 'motion'>

export function rememberLook(s: Settings) {
  write(LOOK, { theme: s.theme, mode: s.mode, accent: s.accent, motion: s.motion } satisfies Look)
}

/** Applies the last look to the page before anything is drawn. Without one, the page follows the device. */
export function applyRememberedLook() {
  const look = read<Look>(LOOK)
  const root = document.documentElement
  const dark = window.matchMedia('(prefers-color-scheme: dark)').matches
  const mode = look?.mode && look.mode !== 'auto' ? look.mode : dark ? 'dark' : 'light'
  if (look?.theme && /^[a-z]+$/.test(look.theme)) root.dataset.theme = look.theme
  root.dataset.mode = mode
  if (look?.motion === 'reduced' || look?.motion === 'full') root.dataset.motion = look.motion
  if (look?.accent && /^#[0-9a-f]{3,8}$/i.test(look.accent)) root.style.setProperty('--accent', look.accent)
  else if (look?.theme) root.style.setProperty('--accent', 'var(--accent-d)')
}

// ---- Sign-in form ----

export type SignInKind = 'owner' | 'member'
export function lastSignInKind(): SignInKind {
  return read<string>(SIGNIN_KIND) === 'member' ? 'member' : 'owner'
}
export function rememberSignInKind(kind: SignInKind) {
  write(SIGNIN_KIND, kind)
}

// ---- A household member's own appearance, on this device ----

export function deviceSettings(accountId: string): DeviceSettings {
  return read<DeviceSettings>(DEVICE + accountId) ?? {}
}
export function saveDeviceSettings(accountId: string, settings: DeviceSettings) {
  write(DEVICE + accountId, settings)
}
