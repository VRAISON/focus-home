// The tabs of the settings drawer, in the order they are listed.
// To add a tab: write its component in a file beside this one and add one line here.

import {
  Activity,
  Bot,
  Copy,
  KeyRound,
  Layers,
  LayoutGrid,
  type LucideIcon,
  Palette,
  Stethoscope,
  Users,
} from 'lucide-react'
import type { ComponentType } from 'react'
import { Appearance } from './Appearance.tsx'
import { Applications } from './Applications.tsx'
import { Assistant } from './Assistant.tsx'
import { Dashboard } from './Dashboard.tsx'
import { DeviceAppearance } from './DeviceAppearance.tsx'
import { Diagnostics } from './Diagnostics.tsx'
import { Household } from './Household.tsx'
import { Layouts } from './Layouts.tsx'
import { Monitoring } from './Monitoring.tsx'
import { Security } from './Security.tsx'

export interface SettingsTabDef {
  /** Used in `setUI({ settings: id })` to open the drawer on this tab. */
  id: string
  label: string
  icon: LucideIcon
  Component: ComponentType
  /** Who sees this tab. Left out: the owner only, like everything that changes the dashboard. */
  for?: 'owner' | 'viewer' | 'everyone'
}

export const SETTINGS_TABS = [
  { id: 'appearance', label: 'Appearance', icon: Palette, Component: Appearance },
  { id: 'dashboard', label: 'Dashboard', icon: LayoutGrid, Component: Dashboard },
  { id: 'apps', label: 'Applications', icon: Layers, Component: Applications },
  { id: 'monitoring', label: 'Monitoring', icon: Activity, Component: Monitoring },
  { id: 'layouts', label: 'Layouts', icon: Copy, Component: Layouts },
  { id: 'household', label: 'Household access', icon: Users, Component: Household },
  { id: 'assistant', label: 'Assistant access', icon: Bot, Component: Assistant },
  { id: 'diagnostics', label: 'Diagnostics', icon: Stethoscope, Component: Diagnostics },
  // A household member's own look, kept on their device: the only appearance settings they have.
  { id: 'device', label: 'Appearance', icon: Palette, Component: DeviceAppearance, for: 'viewer' },
  { id: 'security', label: 'Security', icon: KeyRound, Component: Security, for: 'everyone' },
] as const satisfies readonly SettingsTabDef[]

export type SettingsTab = (typeof SETTINGS_TABS)[number]['id']
