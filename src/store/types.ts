// The shape of the dashboard's one store, split by area. Each area lives in its own file beside this one.
import type { StateCreator } from 'zustand'
import type { AppHealth, HealthChanges, HealthSummary } from '../../shared/health.ts'
import type {
  Account,
  AppEntry,
  Category,
  IntegrationReport,
  Profile,
  ProfileSummary,
  Session,
  Settings,
  Weather,
} from '../../shared/types.ts'
import type { Credentials } from '../api.ts'
import type { SettingsTab } from '../components/settings/registry.tsx'

export type { SettingsTab }

export interface Toast {
  text: string
  kind: 'info' | 'error'
  action?: { label: string; run: () => void }
}

/** What is open on screen. Nothing here is saved. */
export interface UI {
  edit: boolean
  settings: SettingsTab | null
  editor: { app?: AppEntry; categoryId?: string } | null
  importer: boolean
  /** The assistant's draft layout being reviewed (its id), or null. */
  proposal: string | null
  focusMode: boolean
  toast: Toast | null
}

/**
 * Which screen the person is on before (or instead of) the dashboard.
 * `loading` until the server has said who this is; `app` is the dashboard itself.
 */
export type Gate =
  | 'loading'
  /** Nobody owns this installation yet. */
  | 'setup'
  | 'signin'
  /** Signed in with a temporary password or a one-time code: a new password comes first. */
  | 'change-password'
  /** The server has locked itself and says how to repair it. */
  | 'recovery'
  /** The server cannot be reached and this device holds no saved copy of the dashboard. */
  | 'unreachable'
  /** Signed in as a household member who has not been given a layout yet. */
  | 'no-layout'
  /** The choices offered right after setup (and again from Settings): start empty, example, import. */
  | 'welcome'
  | 'app'

/** Why the sign-in screen is showing, when it is not simply the first visit. */
export type SignInNotice = '' | 'ended' | 'signed-out' | 'signed-out-everywhere'

/** The few settings a household member may change, kept on their own device only. */
export type DeviceSettings = Partial<
  Pick<Settings, 'theme' | 'mode' | 'accent' | 'motion' | 'displayMode' | 'density' | 'launch'>
>

/** Who is signed in, and the steps before the dashboard. */
export interface SessionSlice {
  gate: Gate
  session: Session
  /** The signed-in person's own account; null when nobody is signed in. */
  account: Account | null
  signInNotice: SignInNotice
  /** True from the moment this browser claimed the installation until the first choice is made. */
  firstRun: boolean
  /** Asks the server who this is and shows the right screen. Called once at start, and again to "check again". */
  boot(opts?: { quiet?: boolean }): Promise<void>
  /** Claims a fresh installation with the setup code and the owner's new password. */
  claim(code: string, password: string): Promise<void>
  signIn(credentials: Credentials): Promise<void>
  /** Changes the signed-in person's own password. The current one is not needed when a new one was demanded. */
  changePassword(current: string, next: string): Promise<void>
  signOut(): Promise<void>
  signOutEverywhere(): Promise<void>
  /** The server said the sign-in is over (expired, revoked, account disabled): back to the sign-in screen. */
  sessionEnded(): void
  setGate(gate: Gate): void
}

/** The layout on screen, the list of layouts, and saving changes to them. */
export interface LayoutSlice {
  ready: boolean
  offline: boolean
  profiles: ProfileSummary[]
  profile: Profile | null
  /**
   * `pending`: a change waits to be saved or is being saved. `error`: the last save failed and can be
   * tried again. `conflict`: the layout was changed somewhere else, and the owner has to choose.
   */
  saving: 'idle' | 'pending' | 'saved' | 'error' | 'conflict'
  load(profileId?: string): Promise<void>
  /**
   * Applies a change to the layout and schedules a save. Does nothing for a viewer.
   * With a `label` ("Moved Grafana to Media") the change becomes one step that Undo takes back.
   */
  change(fn: (p: Profile) => void, label?: string): void
  /** What Undo and Redo would do next, as words; null when there is nothing. Cleared when the layout is switched. */
  history: { undo: string | null; redo: string | null }
  /** The applications and groups as they are now, to hand to `record` after a change made in several parts (a drag). */
  snapshot(): LayoutShape | null
  /** Makes everything changed since `before` one step that Undo takes back. Does nothing if nothing changed. */
  record(before: LayoutShape, label: string): void
  /** Takes back the last step and returns what it was, or null. */
  undo(): string | null
  redo(): string | null
  /** Saves now instead of shortly. Resolves true once the layout on screen is stored. */
  flush(): Promise<boolean>
  /**
   * Takes in the answer of a check that was saved on its own (`PUT /api/apps/:id/check`): the app's
   * check settings go into the layout on screen and the layout's revision moves on with the server's,
   * so the next save of the layout neither undoes the check nor looks like a conflict.
   */
  checkSaved(appId: string, saved: { health?: AppEntry['health']; previousRevision?: string; revision?: string }): void
  /** Set while the server holds a newer version than the one these changes started from. */
  conflict: { theirs: Profile; revision?: string } | null
  /** `theirs` loads the newer version and drops the changes made here; `mine` saves these over it. */
  resolveConflict(choice: 'theirs' | 'mine'): Promise<void>
  setSettings(patch: Partial<Settings>): void
  upsertApp(app: AppEntry): void
  removeApp(id: string): void
  toggleFavorite(id: string): void
  addCategory(name: string): string
  updateCategory(id: string, patch: Partial<Category>): void
  /** Deletes a group. Its applications move to `moveTo` when given; otherwise they are deleted with it. */
  removeCategory(id: string, moveTo?: string): void
  switchProfile(id: string): Promise<void>
  setProfiles(list: ProfileSummary[]): void
  /** A household member's own look for this device. Nothing is sent to the server. */
  deviceSettings: DeviceSettings
  setDeviceSettings(patch: DeviceSettings): void
}

/** The part of a layout that editing rearranges, and that Undo puts back. */
export type LayoutShape = Pick<Profile, 'apps' | 'categories'>

/** What the server last reported: health checks, integration figures and the weather. */
export interface MonitoringSlice {
  /** Health of the applications in the layout on screen, by application id. Read it with `statusOf`. */
  status: Record<string, AppHealth>
  /** The server's own counts for the layout on screen. Null until it has answered. */
  summary: HealthSummary | null
  /** The named place the checks run from. */
  observer: string
  /** What changed since this person last pressed "Mark as seen". Null until it has been read. */
  changes: HealthChanges | null
  metrics: IntegrationReport[]
  weather: Weather | null
  /** Reads health, figures and weather once, now. */
  poll(): Promise<void>
  refreshStatus(): Promise<void>
  refreshMetrics(): Promise<void>
  refreshWeather(): Promise<void>
  refreshChanges(): Promise<void>
  /** Marks everything in `changes` as seen, for this person on every device. */
  markChangesSeen(): Promise<void>
}

export interface UISlice {
  ui: UI
  setUI(patch: Partial<UI>): void
  toast(text: string, kind?: 'info' | 'error', action?: Toast['action']): void
}

export type Store = SessionSlice & LayoutSlice & MonitoringSlice & UISlice
export type Slice<T> = StateCreator<Store, [], [], T>
