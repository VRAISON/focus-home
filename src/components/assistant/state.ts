// How many drafts from assistants are waiting for the owner. Kept apart from the dashboard's store:
// nothing else needs it, and it is only ever asked for while the owner is signed in.
import { create } from 'zustand'
import { api } from '../../api.ts'

interface AssistantState {
  /** Whether assistant access is switched on; null until the server has said. */
  enabled: boolean | null
  /** Drafts waiting for a decision. */
  waiting: number
  /** Asks the server again. Quiet on failure: the count simply stays as it was. */
  refresh(): Promise<void>
  set(patch: { enabled?: boolean; waiting?: number }): void
  clear(): void
}

export const useAssistant = create<AssistantState>()((set) => ({
  enabled: null,
  waiting: 0,
  async refresh() {
    try {
      const o = await api.assistant()
      set({ enabled: o.enabled, waiting: o.openProposals })
    } catch {
      /* not the owner any more, or the server is away: nothing to show */
    }
  },
  set: (patch) => set(patch),
  clear: () => set({ enabled: null, waiting: 0 }),
}))
