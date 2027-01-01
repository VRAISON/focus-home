// The layout on screen. Changes are applied at once and saved shortly after, one save at a time.
//
// Three things are kept beside the layout itself:
//   - the revision the server last gave for it, sent back with every save, so that a layout changed
//     somewhere else in the meantime is never overwritten without asking (`conflict`);
//   - the steps that Undo and Redo walk through: the applications and groups as they were before each
//     named change. They are dropped when another layout is loaded;
//   - a change that could not be saved because the sign-in had ended.
import type { AppEntry, Profile } from '../../shared/types.ts'
import { ApiError, api } from '../api.ts'
import { uid } from '../lib.ts'
import {
  chooseLayout,
  chosenLayout,
  deviceSettings,
  recallState,
  rememberLook,
  rememberState,
  saveDeviceSettings,
} from './device.ts'
import type { LayoutShape, LayoutSlice, Slice } from './types.ts'

const SAVE_DELAY = 450
/** How many steps Undo can go back. */
const MAX_STEPS = 60

let saveTimer: ReturnType<typeof setTimeout> | null = null

/** A change that could not be saved because the sign-in had ended. It is saved after the owner signs in again. */
let unsaved: Profile | null = null
export function takeUnsaved(): Profile | null {
  const p = unsaved
  unsaved = null
  return p
}

/** The revision of the layout on screen, as the server last reported it. */
let revision: string | undefined
/** Counts changes, to tell whether what was just saved is still what is on screen. */
let changeNo = 0
let savedNo = 0
/** The save that is on its way, if any: saves never overlap. */
let running: Promise<boolean> | null = null

interface Step {
  label: string
  shape: LayoutShape
}
let undoSteps: Step[] = []
let redoSteps: Step[] = []

/**
 * The layout, asked for the moment the server has said that someone is signed in, while the page is still
 * learning who that is. `load` picks it up instead of asking again. It is never started before that answer.
 */
let primed: { wanted: string | undefined; answer: ReturnType<typeof api.state> } | null = null
export function primeState() {
  const wanted = chosenLayout()
  const answer = api.state(wanted)
  // A refusal is dealt with by whoever picks the answer up; until then it must not count as unhandled.
  answer.catch(() => {})
  primed = { wanted, answer }
}
export function dropPrimed() {
  primed = null
}
/** An early request that named a layout only stands for the person who chose that layout on this device. */
export function dropPrimedChoice() {
  if (primed?.wanted !== undefined) primed = null
}
export function peekUnsaved(): boolean {
  return unsaved !== null
}

export function dropUnsaved() {
  unsaved = null
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = null
  undoSteps = []
  redoSteps = []
}

const shapeOf = (p: LayoutShape): LayoutShape => structuredClone({ apps: p.apps, categories: p.categories })
const sameShape = (a: LayoutShape, b: LayoutShape) =>
  JSON.stringify([a.apps, a.categories]) === JSON.stringify([b.apps, b.categories])
const historyNow = () => ({
  undo: undoSteps[undoSteps.length - 1]?.label ?? null,
  redo: redoSteps[redoSteps.length - 1]?.label ?? null,
})

/** What changing an application is called in the list of steps. */
function changeLabel(before: AppEntry | undefined, after: AppEntry): string {
  if (!before) return `Added ${after.name}`
  if (!!before.hidden !== !!after.hidden) return after.hidden ? `Hid ${after.name}` : `Showed ${after.name} again`
  if (before.name !== after.name) return `Renamed ${before.name} to ${after.name}`
  return `Changed ${after.name}`
}

export const layoutSlice: Slice<LayoutSlice> = (set, get) => {
  const schedule = () => {
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => void save(), SAVE_DELAY)
  }

  /** Puts a new layout on screen and marks it as waiting to be saved. */
  const put = (next: Profile) => {
    changeNo++
    const waiting = !!get().conflict
    set({ profile: next, saving: waiting ? 'conflict' : 'pending', history: historyNow() })
    // While the owner decides about a newer version on the server, nothing is sent.
    if (!waiting) schedule()
  }

  const remember = (step: Step) => {
    undoSteps.push(step)
    if (undoSteps.length > MAX_STEPS) undoSteps.shift()
    redoSteps = []
  }

  const failed = (message: string) => {
    set({ saving: 'error' })
    get().toast(message, 'error', { label: 'Retry', run: () => void get().flush() })
  }

  /** Sends the layout on screen to the server. Resolves true when what is on screen is stored. */
  const save = async (): Promise<boolean> => {
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = null
    while (running) await running
    const st = get()
    if (!st.profile || !st.account || !st.session.admin || st.conflict) return false
    if (savedNo === changeNo && st.saving !== 'error') return true
    const sending = st.profile
    const sendingNo = changeNo
    if (st.saving !== 'pending') set({ saving: 'pending' })
    running = (async () => {
      try {
        const r = await api.saveProfile(sending, revision)
        revision = r.revision ?? revision
        savedNo = sendingNo
        const now = get()
        // Something changed while this save was on its way: it is still waiting, and its own save follows.
        set(changeNo === sendingNo ? { saving: 'saved', profiles: r.profiles } : { profiles: r.profiles })
        if (now.profile && now.account) {
          rememberState({ account: now.account, session: now.session, profiles: r.profiles, profile: now.profile })
          rememberLook(now.profile.settings)
        }
        void get().poll()
        return changeNo === sendingNo
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          // The sign-in screen is already showing. Keep the change and save it once the owner is back.
          unsaved = sending
          get().toast('Your sign-in has ended. Sign in again and your last change will be saved.', 'error')
          return false
        }
        if (err instanceof ApiError && err.status === 409 && err.code === 'layout_changed' && err.data?.profile) {
          // Never overwrite silently: keep what is on screen and ask.
          set({
            saving: 'conflict',
            conflict: { theirs: err.data.profile as Profile, revision: err.data.revision as string | undefined },
          })
          return false
        }
        // A link the server will not store: its own sentence says which one and why.
        if (err instanceof ApiError && err.code === 'invalid_link') failed(err.message)
        else failed('Could not save. Your change is still here; try again.')
        return false
      }
    })()
    try {
      return await running
    } finally {
      running = null
    }
  }

  return {
    ready: false,
    offline: false,
    profiles: [],
    profile: null,
    saving: 'idle',
    deviceSettings: {},
    history: { undo: null, redo: null },
    conflict: null,

    // Only called once someone is signed in (see `boot` in session.ts).
    async load(profileId) {
      const account = get().account
      if (!account) return
      const wanted = profileId ?? chosenLayout()
      try {
        const early = primed
        primed = null
        const s = await (early && early.wanted === wanted ? early.answer : api.state(wanted))
        // The copy kept for offline use is what the server sent, before any choice made on this device.
        rememberState({ account, session: s.session, profiles: s.profiles, profile: s.profile })
        const mine = account.role === 'viewer' ? deviceSettings(account.id) : {}
        const profile = { ...s.profile, settings: { ...s.profile.settings, ...mine } }
        rememberLook(profile.settings)
        // A layout read from the server starts clean: nothing to save, nothing to undo.
        revision = s.revision
        savedNo = changeNo
        undoSteps = []
        redoSteps = []
        set((st) => ({
          ready: true,
          offline: false,
          session: s.session,
          profiles: s.profiles,
          profile,
          deviceSettings: mine,
          saving: 'idle',
          conflict: null,
          history: historyNow(),
          gate: st.gate === 'welcome' ? 'welcome' : 'app',
        }))
        void get().poll()
      } catch (err) {
        if (err instanceof ApiError && !err.unreachable) {
          // Signed in, but there is nothing to show: a household member who has no layout yet.
          if (err.code === 'no_layout') set({ ready: true, gate: 'no-layout', profile: null, profiles: [] })
          // Any other refusal (the sign-in ended meanwhile) has been reported and handled already.
          return
        }
        // The server cannot be reached: fall back to the last layout this browser saw, so launching still works.
        const cached = recallState()
        if (cached && cached.account.id === account.id) {
          set({
            ready: true,
            offline: true,
            gate: 'app',
            session: { ...cached.session, admin: false },
            profiles: cached.profiles,
            profile: cached.profile,
          })
          return
        }
        if (get().profile) set({ ready: true, offline: true, gate: 'app' })
        else set({ ready: true, offline: false, gate: 'unreachable' })
      }
    },

    change(fn, label) {
      const { profile, session } = get()
      if (!profile || !session.admin) return
      const next = structuredClone(profile)
      fn(next)
      if (label) {
        // A named change that changed nothing is not a step.
        if (sameShape(profile, next)) return
        remember({ label, shape: shapeOf(profile) })
      }
      put(next)
      if (label) get().toast(label, 'info', { label: 'Undo', run: () => void get().undo() })
    },

    snapshot() {
      const p = get().profile
      return p ? shapeOf(p) : null
    },
    record(before, label) {
      const p = get().profile
      if (!p || sameShape(before, p)) return
      remember({ label, shape: shapeOf(before) })
      set({ history: historyNow() })
      get().toast(label, 'info', { label: 'Undo', run: () => void get().undo() })
    },
    undo() {
      const { profile, session } = get()
      const step = undoSteps[undoSteps.length - 1]
      if (!profile || !session.admin || !step) return null
      undoSteps.pop()
      redoSteps.push({ label: step.label, shape: shapeOf(profile) })
      put({ ...profile, ...shapeOf(step.shape) })
      get().toast(`Undone: ${step.label}`, 'info', { label: 'Redo', run: () => void get().redo() })
      return step.label
    },
    redo() {
      const { profile, session } = get()
      const step = redoSteps[redoSteps.length - 1]
      if (!profile || !session.admin || !step) return null
      redoSteps.pop()
      undoSteps.push({ label: step.label, shape: shapeOf(profile) })
      put({ ...profile, ...shapeOf(step.shape) })
      get().toast(`Done again: ${step.label}`, 'info', { label: 'Undo', run: () => void get().undo() })
      return step.label
    },

    flush: () => save(),

    checkSaved(appId, saved) {
      const profile = get().profile
      if (!profile) return
      // Only when this page was level with the server before that save; otherwise something else
      // changed too, and the next save should ask.
      if (saved.revision && saved.previousRevision === revision) revision = saved.revision
      if (!('health' in saved)) return
      const withCheck = (p: Profile): Profile => ({
        ...p,
        apps: p.apps.map((a) => {
          if (a.id !== appId) return a
          const { health: _old, ...rest } = a
          return saved.health ? { ...rest, health: saved.health } : rest
        }),
      })
      // Not a change of the owner's to save or to undo: the server already holds it.
      set({ profile: withCheck(profile) })
      if (unsaved) unsaved = withCheck(unsaved)
    },

    async resolveConflict(choice) {
      const { conflict, profile } = get()
      if (!conflict || !profile) return
      if (choice === 'theirs') {
        await get().load(profile.id)
        get().toast('Loaded the newer version. The changes made here were dropped.')
        return
      }
      // Keep mine: these changes now start from the newer version, and are saved over it.
      revision = conflict.revision
      changeNo++
      set({ conflict: null, saving: 'pending' })
      if (await save()) get().toast('Saved your version.')
    },

    setSettings(patch) {
      get().change((p) => {
        p.settings = { ...p.settings, ...patch }
      })
    },
    upsertApp(app) {
      const before = get().profile?.apps.find((a) => a.id === app.id)
      get().change(
        (p) => {
          const i = p.apps.findIndex((a) => a.id === app.id)
          if (i >= 0) p.apps[i] = app
          else p.apps.push({ ...app, id: app.id || uid('app') })
        },
        changeLabel(before, app),
      )
    },
    removeApp(id) {
      const app = get().profile?.apps.find((a) => a.id === id)
      if (!app) return
      get().change((p) => {
        p.apps = p.apps.filter((a) => a.id !== id)
      }, `Deleted ${app.name}`)
    },
    toggleFavorite(id) {
      const app = get().profile?.apps.find((a) => a.id === id)
      if (!app) return
      get().change(
        (p) => {
          const a = p.apps.find((x) => x.id === id)
          if (a) a.favorite = !a.favorite || undefined
        },
        app.favorite ? `Removed ${app.name} from favorites` : `Added ${app.name} to favorites`,
      )
    },
    addCategory(name) {
      const id = uid('cat')
      get().change((p) => {
        p.categories.push({ id, name })
      }, `Added the group ${name}`)
      return id
    },
    updateCategory(id, patch) {
      const c = get().profile?.categories.find((x) => x.id === id)
      if (!c) return
      get().change(
        (p) => {
          const found = p.categories.find((x) => x.id === id)
          if (found) Object.assign(found, patch)
        },
        patch.name && patch.name !== c.name ? `Renamed ${c.name} to ${patch.name}` : `Changed the group ${c.name}`,
      )
    },
    removeCategory(id, moveTo) {
      const profile = get().profile
      const c = profile?.categories.find((x) => x.id === id)
      if (!profile || !c) return
      const target = moveTo ? profile.categories.find((x) => x.id === moveTo && x.id !== id) : undefined
      const count = profile.apps.filter((a) => a.categoryId === id).length
      const what = count === 1 ? 'its application' : `its ${count} applications`
      get().change(
        (p) => {
          p.categories = p.categories.filter((x) => x.id !== id)
          if (target) {
            // The moved applications go to the end of their new group, in the order they had.
            const moved = p.apps.filter((a) => a.categoryId === id).map((a) => ({ ...a, categoryId: target.id }))
            p.apps = [...p.apps.filter((a) => a.categoryId !== id), ...moved]
          } else p.apps = p.apps.filter((a) => a.categoryId !== id)
        },
        !count
          ? `Deleted the group ${c.name}`
          : target
            ? `Deleted the group ${c.name} and moved ${what} to ${target.name}`
            : `Deleted the group ${c.name} with ${what}`,
      )
    },

    async switchProfile(id) {
      // A change made a moment ago belongs to the layout that is about to leave the screen.
      if (get().saving === 'pending') await save()
      chooseLayout(id)
      set({ status: {}, weather: null })
      await get().load(id)
    },
    setProfiles(list) {
      set({ profiles: list })
    },

    setDeviceSettings(patch) {
      const { account, profile } = get()
      if (!account || !profile) return
      const mine = { ...get().deviceSettings, ...patch }
      saveDeviceSettings(account.id, mine)
      const settings = { ...profile.settings, ...patch }
      rememberLook(settings)
      set({ deviceSettings: mine, profile: { ...profile, settings } })
    },
  }
}
