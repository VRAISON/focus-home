// One store for the whole dashboard, assembled from one file per area.
import { create } from 'zustand'
import { layoutSlice } from './layout.ts'
import { monitoringSlice } from './monitoring.ts'
import { sessionSlice } from './session.ts'
import type { Store } from './types.ts'
import { uiSlice } from './ui.ts'

export const useStore = create<Store>()((...a) => ({
  ...sessionSlice(...a),
  ...layoutSlice(...a),
  ...monitoringSlice(...a),
  ...uiSlice(...a),
}))

export { type AppHealthView, exampleSummary, startMonitoring, statusOf, summarize } from './monitoring.ts'
export type { DeviceSettings, Gate, SettingsTab, SignInNotice, Store, Toast, UI } from './types.ts'
