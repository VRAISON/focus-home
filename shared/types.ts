// The data model shared by the server and the browser.

export type Status = 'online' | 'degraded' | 'offline' | 'unknown'
export type DisplayMode = 'compact' | 'standard' | 'detailed'
export type ThemeId = 'graphite' | 'midnight' | 'obsidian' | 'arctic' | 'forest'

/** Icon reference: "di:plex" and "si:gmail" are bundled logos, "lucide:server" a line icon,
 *  "file:abc.png" an uploaded or cached image, "" a letter tile. */
export type IconRef = string

/**
 * The health check of one application, as kept in the layout. Switching it on is a request: the
 * check only runs once the owner has approved its destination (scheme, host and port), which is a
 * separate record (`/api/targets`). Expected status codes and thresholds are per-check settings
 * (`/api/apps/:id/check`), not part of the layout.
 */
export interface HealthCheck {
  enabled: boolean
  /** Checked instead of the launch URL when set. */
  url?: string
  method?: 'GET' | 'HEAD'
  intervalSec?: number
  timeoutMs?: number
  /**
   * @deprecated Ignored. Certificates are always verified. A check that had this set in 0.1.0 waits,
   * after its destination is approved, until the owner pins its certificate (or adds their own
   * certificate authority to `<data>/ca`). Kept so old layouts and exports still load.
   */
  insecureTls?: boolean
  /** Slower than this counts as degraded. */
  slowMs?: number
}

export interface MetricRef {
  /** Integration instance id. */
  integration: string
  /** Metric key inside that integration, for example "containers.running". */
  key: string
  label?: string
}

export interface AppEntry {
  id: string
  name: string
  description?: string
  url: string
  categoryId: string
  icon?: IconRef
  /** Glow colour. Derived from the icon when empty. */
  color?: string
  tags?: string[]
  favorite?: boolean
  hidden?: boolean
  health?: HealthCheck
  metric?: MetricRef
  /** An example entry that is not a real service. Shown with an "Example" mark and never checked. */
  demo?: boolean
  /**
   * Set by the server, never stored: the launch link was withheld because it is not safe to open
   * (for example a "javascript:" link in a layout from an older version). `url` is then empty.
   */
  linkProblem?: string
  /** Set by the server for the owner only, never stored: the link that was withheld, as text to
   *  read and correct. It must never be used as a link. */
  withheldLink?: string
}

export interface Category {
  id: string
  name: string
  icon?: string
  collapsed?: boolean
}

export interface WidgetConfig {
  id: string
  /** Built-in tile kinds, each bound to one integration metric. */
  kind: 'stat' | 'meter' | 'spark' | 'compute'
  title: string
  metric?: MetricRef
  /** For "compute": the integration whose whole metric set is shown (for example a GPU server). */
  integration?: string
}

export interface Settings {
  ownerName: string
  theme: ThemeId
  mode: 'dark' | 'light' | 'auto'
  accent: string
  background: { image: string; blur: number; dim: number }
  displayMode: DisplayMode
  cardSize: 'small' | 'medium' | 'large'
  density: 'cozy' | 'comfortable' | 'spacious'
  clock: { hour12: boolean; seconds: boolean; dateStyle: 'long' | 'short' | 'iso' }
  motion: 'auto' | 'reduced' | 'full'
  weather: { enabled: boolean; label: string; latitude: number | null; longitude: number | null; unit: 'F' | 'C' }
  search: {
    web: boolean
    engine: 'duckduckgo' | 'google' | 'kagi' | 'brave' | 'custom'
    customUrl: string
    /**
     * True once the owner has switched web search on in Settings, knowing that what is typed then
     * leaves this device. `web` alone is not enough: it was on by default in 0.1.0, which was never
     * anyone's choice, so the interface offers a web search only when both are true.
     */
    optedIn?: boolean
  }
  /** Where a launched application opens. */
  launch: 'same' | 'new'
  showFavorites: boolean
  showInfrastructure: boolean
  infrastructureCollapsed: boolean
  /** When true the dashboard shows labelled example statuses and metrics instead of live ones. */
  demo: boolean
}

/** One dashboard layout. Several can exist; one is the default everyone sees. */
export interface Profile {
  id: string
  name: string
  settings: Settings
  categories: Category[]
  apps: AppEntry[]
  widgets: WidgetConfig[]
}

/**
 * The revision of a layout, for example "r12". It changes whenever the layout's name or content
 * changes, and a number is never used twice. `GET /api/state` gives it to the owner as `revision`.
 */
export type LayoutRevision = string

/** What `PUT /api/profiles/:id` accepts: the layout, and optionally the revision the edit started from. */
export type SaveLayoutRequest = Profile & {
  /** When given and no longer current, nothing is saved and the answer is 409 `LayoutChangedError`. */
  baseRevision?: LayoutRevision
}

/** The answer to a successful save. */
export interface SaveLayoutResponse {
  profile: Profile
  profiles: ProfileSummary[]
  /** The layout's revision after this save. Send it as `baseRevision` with the next one. */
  revision: LayoutRevision
}

/** 409 from `PUT /api/profiles/:id`: the layout was changed after `baseRevision`. Nothing was saved. */
export interface LayoutChangedError {
  error: string
  code: 'layout_changed'
  /** The current revision. */
  revision: LayoutRevision
  /** The layout as it is stored now. */
  profile: Profile
}

export interface ProfileSummary {
  id: string
  name: string
  isDefault: boolean
  apps: number
  updatedAt: string
}

export interface AppStatus {
  status: Status
  ms?: number
  code?: number
  error?: string
  checkedAt?: string
  /** Recent response times, oldest first; null where the check failed. */
  history?: (number | null)[]
}

export interface StatusReport {
  at: string
  apps: Record<string, AppStatus>
}

export interface Metric {
  key: string
  label: string
  value: number | string | null
  unit?: string
  /** Upper bound, when the value is a share of something (for a meter). */
  max?: number
  history?: number[]
}

export interface IntegrationField {
  key: string
  label: string
  type: 'text' | 'url' | 'secret' | 'number' | 'boolean'
  help?: string
  required?: boolean
  placeholder?: string
}

export interface IntegrationType {
  type: string
  name: string
  description: string
  fields: IntegrationField[]
  /** Metric keys this integration can produce, for the widget picker. */
  provides: { key: string; label: string; unit?: string }[]
}

export interface IntegrationInstance {
  id: string
  type: string
  name: string
  enabled: boolean
  /** Secrets are never sent to the browser: they arrive as "" with hasSecret set. */
  config: Record<string, string | number | boolean>
  hasSecret?: Record<string, boolean>
  /** Set when stored secrets cannot be decrypted: the key file is missing, is another key, or the value is damaged. */
  secretsProblem?: 'key-missing' | 'wrong-key' | 'damaged'
}

export interface IntegrationReport {
  id: string
  type: string
  name: string
  state: 'live' | 'error' | 'disabled' | 'waiting'
  error?: string
  at?: string
  metrics: Metric[]
}

export type Role = 'owner' | 'viewer'

/** What `GET /api/session` tells anyone who asks. It holds no names and nothing about the layouts. */
export interface Session {
  /** `setup`: nobody owns this installation yet. `ready`: normal. `recovery`: locked until repaired on the server. */
  state: 'setup' | 'ready' | 'recovery'
  /** True once an owner exists. */
  claimed: boolean
  /** Who is signed in on this browser, or null. */
  role: Role | null
  version: string
  /** `secure`: sign-in only works over https. `insecure-local`: plain http is allowed (FOCUS_INSECURE_LOCAL=1). */
  cookieMode: 'secure' | 'insecure-local'
  passwordMinLength: number
  /** True when the signed-in person must choose a new password before anything else. */
  mustChangePassword?: boolean
  /** Only for the signed-in owner: the kinds of link a tile may open ("http", "https" and any the
   *  installation adds with FOCUS_LINK_SCHEMES), so the form can check a link the way the server will. */
  linkSchemes?: string[]
  /** Only in the `recovery` state: what is wrong and what to do about it. */
  recovery?: { reason: 'database-missing' | 'database-damaged' | 'no-owner'; message: string; steps: string[] }
  /** Deprecated names used by the 0.1.0 interface: the same as `claimed` and `role === 'owner'`. */
  configured: boolean
  admin: boolean
}

/** The signed-in person's own account (`GET /api/account`). */
export interface Account {
  id: string
  role: Role
  name: string
  /** Layout ids a viewer may see. The owner sees all of them. */
  layouts: string[] | 'all'
  showMetrics: boolean
  mustChangePassword: boolean
}

/** A household account as the owner sees it (`/api/viewers`). */
export interface Viewer {
  id: string
  name: string
  layouts: string[]
  /** May this viewer see system metrics (the infrastructure strip and metric tiles)? */
  showMetrics: boolean
  disabled: boolean
  hasPassword: boolean
  mustChangePassword: boolean
  /** When an unused one-time sign-in code expires, if there is one. */
  codeExpiresAt: string | null
  createdAt: string
  lastSeenAt: string | null
  sessions: number
}

export interface SessionInfo {
  id: string
  current: boolean
  createdAt: string
  lastSeenAt: string
  expiresAt: string
  ip: string
  userAgent: string
}

export interface AuditEvent {
  id: number
  at: string
  event: string
  accountId: string | null
  accountName: string | null
  ip: string | null
  detail: Record<string, unknown> | null
  /** How many times this happened in a row (repeated failures are counted, not listed one by one). */
  count: number
}

export interface ImportCandidate {
  name: string
  url: string
  description?: string
  icon?: IconRef
  categoryId?: string
  categoryName?: string
  tags?: string[]
  source: string
  /** Id or URL of an existing or earlier entry this one repeats. */
  duplicateOf?: string
  /** Set when the entry looks unusable (for example a record that is not a web address). */
  note?: string
  /** Set when the link cannot be used as a launch link. `url` is then the text exactly as it was
   *  written in the file, to read and correct; it must never be used as a link. */
  problem?: { code: string; reason: string }
  /** `false` when the entry can never be imported as it is (it has a `problem`). Left out otherwise. */
  importable?: false
}

export interface ImportResult {
  kind: string
  candidates: ImportCandidate[]
  warnings: string[]
}

export interface Weather {
  label: string
  temperature: number
  unit: 'F' | 'C'
  code: number
  summary: string
  isDay: boolean
  at: string
  /** The outside service the forecast came from. The interface says so next to the weather. */
  provider?: string
}
