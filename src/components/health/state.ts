// What the health views have open. Nothing here is saved.
import { create } from 'zustand'

interface HealthUI {
  /** The "since your last visit" drawer. */
  drawer: boolean
  /** The application whose health and history are showing (its id in the layout on screen), or null. */
  appId: string | null
  openDrawer(): void
  closeDrawer(): void
  openApp(appId: string): void
  closeApp(): void
  closeAll(): void
}

export const useHealthUI = create<HealthUI>((set) => ({
  drawer: false,
  appId: null,
  openDrawer: () => set({ drawer: true }),
  closeDrawer: () => set({ drawer: false }),
  openApp: (appId) => set({ appId }),
  closeApp: () => set({ appId: null }),
  closeAll: () => set({ drawer: false, appId: null }),
}))
