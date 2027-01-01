// What is open on screen, and the one message shown in the corner.
import type { Slice, UISlice } from './types.ts'

let toastTimer: ReturnType<typeof setTimeout> | null = null

export const uiSlice: Slice<UISlice> = (set) => ({
  ui: { edit: false, settings: null, editor: null, importer: false, proposal: null, focusMode: false, toast: null },

  setUI(patch) {
    set((s) => ({ ui: { ...s.ui, ...patch } }))
  },
  toast(text, kind = 'info', action) {
    set((s) => ({ ui: { ...s.ui, toast: { text, kind, action } } }))
    if (toastTimer) clearTimeout(toastTimer)
    // A message with a button stays longer so there is time to reach it.
    toastTimer = setTimeout(() => set((s) => ({ ui: { ...s.ui, toast: null } })), action ? 7000 : 3600)
  },
})
