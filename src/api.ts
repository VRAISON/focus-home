// Calls to the FOCUS Home server. Every change carries the header the server requires.
//
// Refusals arrive as `{ error, code }`. `ApiError.code` is the stable name the interface decides on
// (`not_signed_in`, `owner_only`, `too_many_attempts`, ...); `ApiError.message` is the server's own
// plain sentence, used when the interface has nothing better to say.

import type {
  AppHealth,
  AppHistory,
  CheckConfig,
  HealthChanges,
  HealthStatusReport,
  StatusRule,
} from '../shared/health.ts'
import type {
  Account,
  AppEntry,
  AuditEvent,
  ImportResult,
  IntegrationInstance,
  IntegrationReport,
  IntegrationType,
  Profile,
  ProfileSummary,
  Session,
  SessionInfo,
  Viewer,
  Weather,
} from '../shared/types.ts'

export class ApiError extends Error {
  /** The HTTP status; 0 when the server could not be reached at all. */
  status: number
  /** The server's stable name for the refusal, or `network` / `unknown`. */
  code: string
  /** Seconds to wait before trying again, when the server says so. */
  retryAfter?: number
  /** Anything else the server sent with the refusal. */
  data?: Record<string, unknown>
  constructor(message: string, status: number, code = 'unknown', retryAfter?: number, data?: Record<string, unknown>) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.retryAfter = retryAfter
    this.data = data
  }
  /** True when the request never got an answer from FOCUS Home (no connection, or a gateway in front failed). */
  get unreachable(): boolean {
    return this.status === 0 || this.status === 502 || this.status === 504
  }
}

/**
 * What the rest of the interface wants to hear about, whichever call it happens on: the sign-in has
 * ended, a new password must be chosen first, or the server has locked itself for recovery.
 */
export type AccessEvent = 'signed-out' | 'password-change-required' | 'recovery-needed'
let onAccessEvent: (event: AccessEvent) => void = () => {}
export function listenForAccessEvents(fn: (event: AccessEvent) => void) {
  onAccessEvent = fn
}

interface CallOptions {
  /** Do not report a refusal here to the rest of the interface (used by sign-in itself, where 401 means a wrong password). */
  quiet?: boolean
}

async function call<T>(method: string, url: string, body?: unknown, opts: CallOptions = {}): Promise<T> {
  let res: Response
  try {
    res = await fetch(url, {
      method,
      credentials: 'same-origin',
      // Nothing from /api is ever kept by the browser's own cache either.
      cache: 'no-store',
      headers: method === 'GET' ? {} : { 'content-type': 'application/json', 'x-focus': '1' },
      body: body === undefined ? (method === 'GET' ? undefined : '{}') : JSON.stringify(body),
    })
  } catch {
    throw new ApiError('FOCUS Home cannot reach its server.', 0, 'network')
  }
  if (res.status === 204) return undefined as T
  const data = await res.json().catch(() => null)
  if (!res.ok) {
    const code = typeof data?.code === 'string' ? data.code : 'unknown'
    const header = Number(res.headers.get('retry-after'))
    const retryAfter =
      typeof data?.retryAfter === 'number'
        ? data.retryAfter
        : Number.isFinite(header) && header > 0
          ? header
          : undefined
    const err = new ApiError(data?.error ?? `Request failed (${res.status})`, res.status, code, retryAfter, data ?? {})
    if (!opts.quiet) {
      if (res.status === 401 && code === 'not_signed_in') onAccessEvent('signed-out')
      else if (code === 'password_change_required') onAccessEvent('password-change-required')
      else if (code === 'recovery_needed') onAccessEvent('recovery-needed')
    }
    throw err
  }
  // A proxy or the offline shell answered with a page instead of data.
  if (data === null) throw new ApiError('FOCUS Home cannot reach its server.', 0, 'network')
  return data as T
}

export interface State {
  session: Session
  profiles: ProfileSummary[]
  profile: Profile
  /** The owner only: the layout's revision, sent back as `baseRevision` with the next save. */
  revision?: string
}

/** What signing in can be done with: the owner's password, or a household member's name with a password or a one-time code. */
export interface Credentials {
  name?: string
  password?: string
  code?: string
}

export interface NewViewer {
  name: string
  layouts: string[]
  showMetrics: boolean
  /** A temporary password. Left out, the server makes a one-time sign-in code instead. */
  password?: string
}

export interface ViewerWithCode {
  viewer: Viewer
  /** Shown once: the server keeps only a hash of it. */
  code?: string
  codeExpiresAt?: string
}

const id = encodeURIComponent

export const api = {
  // ---- Session, setup and sign-in ----
  session: () => call<Session>('GET', '/api/session', undefined, { quiet: true }),
  setup: (code: string, password: string) => call<Session>('POST', '/api/setup', { code, password }, { quiet: true }),
  login: (c: Credentials) => call<Session>('POST', '/api/login', c, { quiet: true }),
  logout: () => call<{ ok: true }>('POST', '/api/logout', undefined, { quiet: true }),
  logoutEverywhere: () => call<{ ok: true; revoked: number }>('POST', '/api/logout/all', undefined, { quiet: true }),
  account: () => call<{ account: Account }>('GET', '/api/account'),
  password: (currentPassword: string, newPassword: string) =>
    call<{ ok: true }>('POST', '/api/password', { currentPassword, newPassword }),
  sessions: () => call<{ sessions: SessionInfo[] }>('GET', '/api/sessions'),
  revokeSession: (sessionId: string) => call<{ sessions: SessionInfo[] }>('DELETE', `/api/sessions/${id(sessionId)}`),
  audit: (before?: number, limit = 20) =>
    call<{ events: AuditEvent[]; nextBefore: number | null }>(
      'GET',
      `/api/audit?limit=${limit}${before ? `&before=${before}` : ''}`,
    ),

  // ---- Household access (owner only) ----
  viewers: () => call<{ viewers: Viewer[] }>('GET', '/api/viewers'),
  createViewer: (v: NewViewer) => call<ViewerWithCode>('POST', '/api/viewers', v),
  updateViewer: (
    viewerId: string,
    patch: Partial<{ name: string; layouts: string[]; showMetrics: boolean; disabled: boolean }>,
  ) => call<{ viewer: Viewer }>('PATCH', `/api/viewers/${id(viewerId)}`, patch),
  removeViewer: (viewerId: string) => call<{ viewers: Viewer[] }>('DELETE', `/api/viewers/${id(viewerId)}`),
  setViewerPassword: (viewerId: string, password: string) =>
    call<{ viewer: Viewer }>('POST', `/api/viewers/${id(viewerId)}/password`, { password }),
  newViewerCode: (viewerId: string) => call<Required<ViewerWithCode>>('POST', `/api/viewers/${id(viewerId)}/code`),
  revokeViewerSessions: (viewerId: string) => call<{ revoked: number }>('POST', `/api/viewers/${id(viewerId)}/revoke`),

  // ---- Layouts (called profiles in code) ----
  state: (profile?: string) => call<State>('GET', `/api/state${profile ? `?profile=${id(profile)}` : ''}`),
  /**
   * Saves a layout. With `baseRevision`, the server saves only if the layout is still at that revision;
   * otherwise it answers 409 `layout_changed` with the stored layout and its revision, and saves nothing.
   */
  saveProfile: (p: Profile, baseRevision?: string) =>
    call<{ profile: Profile; profiles: ProfileSummary[]; revision?: string }>(
      'PUT',
      `/api/profiles/${id(p.id)}`,
      baseRevision ? { ...p, baseRevision } : p,
    ),
  createProfile: (name: string, from?: string) =>
    call<{ profile: Profile; profiles: ProfileSummary[] }>('POST', '/api/profiles', { name, from }),
  deleteProfile: (profileId: string) =>
    call<{ profiles: ProfileSummary[] }>('DELETE', `/api/profiles/${id(profileId)}`),
  makeDefault: (profileId: string) =>
    call<{ profiles: ProfileSummary[] }>('POST', `/api/profiles/${id(profileId)}/default`),

  // ---- Monitoring: health checks, integration figures, weather ----
  status: (profile: string) => call<HealthStatusReport>('GET', `/api/status?profile=${id(profile)}`),
  metrics: () => call<{ at: string; integrations: IntegrationReport[] }>('GET', '/api/metrics'),
  weather: (profile: string) => call<Weather | undefined>('GET', `/api/weather?profile=${id(profile)}`),

  // ---- Integrations ----
  integrations: () => call<{ types: IntegrationType[]; instances: IntegrationInstance[] }>('GET', '/api/integrations'),
  saveIntegration: (i: IntegrationInstance) =>
    call<{ instances: IntegrationInstance[] }>('PUT', `/api/integrations/${id(i.id)}`, i),
  deleteIntegration: (integrationId: string) =>
    call<{ instances: IntegrationInstance[] }>('DELETE', `/api/integrations/${id(integrationId)}`),
  testIntegration: (i: IntegrationInstance) => call<IntegrationReport>('POST', '/api/integrations/test', i),

  // ---- Import and restore ----
  parseImport: (b: { content: string; kind: string; filename?: string; baseHost?: string; profile: string }) =>
    call<ImportResult>('POST', '/api/import/parse', b),
  importConfig: (content: string, replace: boolean) =>
    call<{ imported: number; profiles: ProfileSummary[] }>('POST', '/api/import/config', { content, replace }),

  // ---- Icons and wallpaper ----
  uploadImage: (data: string, mime: string, background = false) =>
    call<{ icon: string }>('POST', '/api/icons', { data, mime, background }),
  /**
   * Keeps a copy of a site's icon. Without `destination` the server contacts nothing and refuses with
   * 409 `confirm_destination`, naming the destination it would contact; sending that back is the go-ahead.
   */
  fetchIcon: (url: string, destination?: string) =>
    call<{ icon: string; destination?: string }>('POST', '/api/icons/fetch', { url, destination }),

  // ---- Assistant access (owner only) ----
  assistant: () => call<AssistantOverview>('GET', '/api/assistant'),
  setAssistantEnabled: (enabled: boolean) => call<AssistantOverview>('PUT', '/api/assistant', { enabled }),
  createCredential: (c: NewAssistantCredential) => call<CredentialWithSecret>('POST', '/api/assistant/credentials', c),
  updateCredential: (credentialId: string, patch: Partial<{ name: string; scopes: string[]; layouts: string[] }>) =>
    call<{ credential: AssistantCredential }>('PATCH', `/api/assistant/credentials/${id(credentialId)}`, patch),
  revokeCredential: (credentialId: string) =>
    call<{ credential: AssistantCredential }>('POST', `/api/assistant/credentials/${id(credentialId)}/revoke`),
  rotateCredential: (credentialId: string, expiresInDays?: number) =>
    call<CredentialWithSecret>('POST', `/api/assistant/credentials/${id(credentialId)}/rotate`, { expiresInDays }),
  removeCredential: (credentialId: string) =>
    call<{ credentials: AssistantCredential[] }>('DELETE', `/api/assistant/credentials/${id(credentialId)}`),
  assistantLinks: (layoutId: string) =>
    call<{ layoutId: string; apps: AssistantLinkChoice[] }>('GET', `/api/assistant/links?layout=${id(layoutId)}`),
  setAssistantLinks: (layoutId: string, change: { approve?: string[]; revoke?: string[] }) =>
    call<{ layoutId: string; apps: AssistantLinkChoice[] }>('PUT', '/api/assistant/links', { layoutId, ...change }),
  proposals: () => call<{ proposals: ProposalSummary[] }>('GET', '/api/assistant/proposals'),
  proposal: (proposalId: string) =>
    call<{ proposal: ProposalDetail }>('GET', `/api/assistant/proposals/${id(proposalId)}`),
  editProposal: (
    proposalId: string,
    patch: Partial<{ title: string; groups: { title: string; appIds: string[] }[]; favorites: string[] }>,
  ) => call<{ proposal: ProposalDetail }>('PATCH', `/api/assistant/proposals/${id(proposalId)}`, patch),
  approveProposal: (proposalId: string, choice: { mode: 'copy' | 'replace'; name?: string }) =>
    call<{ proposal: ProposalDetail; profiles: ProfileSummary[] }>(
      'POST',
      `/api/assistant/proposals/${id(proposalId)}/approve`,
      choice,
    ),
  rejectProposal: (proposalId: string) =>
    call<{ proposal: ProposalDetail }>('POST', `/api/assistant/proposals/${id(proposalId)}/reject`),
  undoProposal: (proposalId: string, force = false) =>
    call<{ proposal: ProposalDetail; profiles: ProfileSummary[] }>(
      'POST',
      `/api/assistant/proposals/${id(proposalId)}/undo`,
      force ? { force: true } : {},
    ),

  // ---- Share: a layout as a file for someone else, and taking one in ----
  shareRecipes: () => call<{ recipes: ShareRecipe[] }>('GET', '/api/share/recipes'),
  shareExport: (options: ShareExportOptions) => call<ShareExport>('POST', '/api/share/export', options),
  sharePreview: (source: ShareSource & { name?: string; sourceLayoutId?: string }) =>
    call<{ preview: SharePreview }>('POST', '/api/share/preview', source),
  shareApply: (
    source: ShareSource & {
      name?: string
      sourceLayoutId?: string
      slots?: Record<string, string | null>
      placeholders?: boolean
    },
  ) => call<{ profile: Profile; profiles: ProfileSummary[] }>('POST', '/api/share/apply', source),
}

// ---- Assistant ----

/** A connection an assistant uses, as the owner sees it. It never carries the secret. */
export interface AssistantCredential {
  id: string
  name: string
  scopes: string[]
  layouts: string[]
  status: 'active' | 'expired' | 'revoked'
  createdAt: string
  expiresAt: string
  revokedAt: string | null
  rotatedAt: string | null
  lastUsedAt: string | null
  /** The last thing it asked for, for example "summary". */
  lastUsedRoute: string | null
  /** The last time a connection test got through with this credential. */
  lastConnectionTestAt: string | null
  useCount: number
}

export interface AssistantOverview {
  enabled: boolean
  apiPrefix: string
  notice: string[]
  scopes: { id: string; description: string; always: boolean }[]
  defaults: { scopes: string[]; expiresInDays: number; maxExpiresInDays: number; proposalHours?: number }
  credentials: AssistantCredential[]
  /** Drafts waiting for the owner. */
  openProposals: number
}

export interface NewAssistantCredential {
  name: string
  scopes: string[]
  layouts: string[]
  expiresInDays?: number
}

export interface CredentialWithSecret {
  credential: AssistantCredential
  /** Shown once: the server keeps only a fingerprint of it. */
  secret: string
}

/** One app of a layout, and whether an assistant with the "links" permission may be given its address. */
export interface AssistantLinkChoice {
  appId: string
  name: string
  /** The exact address that would be given out; null when the app has none that can be shared. */
  link: string | null
  approved: boolean
  /** The address was approved once and has been changed since, so it is no longer given out. */
  addressChanged: boolean
}

export type ProposalStatus = 'draft' | 'approved' | 'rejected' | 'expired' | 'undone'

export interface ProposalAppRef {
  id: string
  name: string
}

export interface ProposalDiff {
  mode: 'copy' | 'replace'
  /** Plain sentences, ready to show. */
  summary: string[]
  groupsAdded: string[]
  groupsRemoved: string[]
  groupsRenamed: { from: string; to: string }[]
  appsMoved: (ProposalAppRef & { from: string; to: string })[]
  favoritesAdded: ProposalAppRef[]
  favoritesRemoved: ProposalAppRef[]
  appsLeftOut: ProposalAppRef[]
  appsMissing: string[]
}

export interface ProposalGroup {
  title: string
  apps: (ProposalAppRef & { icon: string; favorite: boolean; missing?: boolean })[]
}

export interface ProposalSummary {
  id: string
  status: ProposalStatus
  title: string
  /** The assistant's reason. Written by the assistant: shown as plain text, never as markup. */
  note: string
  createdAt: string
  expiresAt: string
  decidedAt: string | null
  createdBy: { credentialId: string; name: string; status: 'active' | 'expired' | 'revoked' | 'removed' }
  baseLayout: {
    id: string
    name: string
    exists: boolean
    revision: string
    currentRevision: string | null
    changed: boolean
  }
  counts: { groups: number; apps: number; favorites: number; omitted: number }
  editedByOwner: boolean
  applied: {
    mode: 'copy' | 'replace'
    layoutId: string
    layoutExists: boolean
    changedSince: boolean
    undoneAt: string | null
  } | null
}

export interface ProposalDetail extends ProposalSummary {
  before: ProposalGroup[]
  after: ProposalGroup[]
  /** What approving as a new layout would do. */
  diff: ProposalDiff
  /** What applying to the layout itself would do. */
  replaceDiff: ProposalDiff
  /** Why it cannot be approved right now. Empty when it can. */
  problems: { code: string; message: string }[]
  /** Every reason Replace is unavailable; empty exactly when `canReplace` is true. */
  replaceProblems?: { code: string; message: string }[]
  canApprove: boolean
  canReplace: boolean
  canUndo: boolean
}

// ---- Share ----

/** A share file: its text, or the id of one of the examples that ship with FOCUS Home. */
export type ShareSource = { content: string } | { recipe: string }

export interface ShareRecipe {
  id: string
  kind: 'layout' | 'recipe'
  name: string
  description: string
  groups: string[]
  entries: number
}

export interface ShareExportOptions {
  layoutId: string
  kind?: 'layout' | 'recipe'
  includeAddresses?: boolean
  name?: string
  description?: string
  useAppNames?: boolean
}

export interface ShareExport {
  /** The exact text of the file. What is previewed is what is downloaded. */
  text: string
  filename: string
  document: { kind: 'layout' | 'recipe'; name: string; groups: unknown[]; apps?: unknown[]; slots?: unknown[] }
  leftOut: {
    addresses: number
    uploadedIcons: number
    hiddenApps: number
    checks: number
    metrics: number
    widgets: number
    wallpaper: boolean
    weatherLocation: boolean
  }
}

export interface SharePreview {
  kind: 'layout' | 'recipe'
  name: string
  description: string
  willCreate: {
    layoutName: string
    groups: { name: string; apps: number }[]
    apps: number
    withAddress: number
    withoutAddress: number
  }
  conflicts: { type: string; message: string }[]
  slots: { key: string; label: string; group: string; icon: string; hint: string; suggestedAppId: string | null }[]
  notes: string[]
}

// ---- Health: what changed, history, approved destinations, check settings, diagnostics ----

/** One scheme, host and port the server may be allowed to contact. */
export interface Destination {
  scheme: 'http' | 'https'
  host: string
  port: number
  /** scheme://host:port with the port always written out. */
  destination: string
  addressKind: string
}

/** What uses a destination: an application's health check, or an integration. */
export type DestinationUse =
  | { kind: 'check'; layoutId: string; layoutName: string; appId: string; appName: string }
  | { kind: 'integration'; id: string; name: string; type: string }

export interface PendingDestination extends Destination {
  usedBy: DestinationUse[]
  /** It was being checked before destinations needed approval. */
  fromUpgrade: boolean
  /** Something that uses it used to accept any certificate: its certificate must be confirmed after approval. */
  wantsPin: boolean
  /** False for an address that is never contacted, whatever is approved. */
  canBeApproved: boolean
}

export interface ApprovedTarget extends Destination {
  allowPrivate: boolean
  tlsPinSha256: string | null
  /** Nothing is sent to it until its certificate is confirmed. */
  needsPin: boolean
  approvedAt: string
  approvedBy: string
  usedBy?: DestinationUse[]
}

export interface TargetsOverview {
  targets: ApprovedTarget[]
  pending: PendingDestination[]
  upgrade: { pending: number }
  /** How many certificate authority files of the owner's own are in the data folder. */
  privateAuthorities: number
  loopbackAllowed: boolean
}

/** What approving a destination would allow, in the server's own words. */
export interface DestinationPreview extends Destination {
  approved: boolean
  needsPin: boolean
  pinned: boolean
  wantsPin: boolean
  canBeApproved: boolean
  says: string
}

export interface CertificateInfo {
  sha256: string
  subject: string
  issuer: string
  validFrom: string
  validTo: string
  names: string[]
  /** True when the certificate already verifies without a pin. */
  trusted: boolean
  trustProblem?: string
}

/** One application's check as the owner sees it. */
export interface CheckView {
  layoutId: string
  appId: string
  enabled: boolean
  url: string
  usesLaunchLink: boolean
  method: 'GET' | 'HEAD'
  destination: DestinationPreview | null
  approved: boolean
  needs: 'approval' | 'certificate' | null
  blockedReason: string | null
  legacy: boolean
  config: CheckConfig
  defaults: CheckConfig
  limits: {
    intervalSec: readonly [number, number]
    timeoutMs: readonly [number, number]
    threshold: readonly [number, number]
    staleFactor: readonly [number, number]
    slowMs: readonly [number, number]
  }
  state: AppHealth | null
}

export interface CheckChange {
  enabled?: boolean
  url?: string | null
  method?: 'GET' | 'HEAD'
  intervalSec?: number | null
  timeoutMs?: number | null
  slowMs?: number | null
  expected?: { statuses: StatusRule[] | null }
  thresholds?: { failuresToWarn?: number; failuresToDown?: number; successesToRecover?: number } | null
  staleFactor?: number | null
  /** Approves exactly this destination ("https://films.home.example:443") together with the save. */
  approveDestination?: string
}

/** What an integration with given settings would contact, and whether that is approved. */
export type IntegrationContact = Destination & { approved: boolean; needsPin: boolean }
export type IntegrationWithContacts = IntegrationInstance & { contacts?: IntegrationContact[] }

/** `GET /api/diagnostics`. Host names, addresses and paths are left out unless asked for. */
export interface DiagnosticsReport {
  version: string
  node: string
  platform: string
  dataDir: { path: string; exists: boolean; writable: boolean }
  database: {
    state: string
    schemaVersion: number | null
    supportedSchema: number
    integrity: string
    sizeBytes: number
    layouts: number | null
    integrations: number | null
  }
  upgradeLock: boolean
  snapshots: { count: number; newest: string | null }
  uploads: { files: number; bytes: number }
  layoutFile: { enabled: boolean; present: boolean }
  secretsKey: boolean
  /** How many secrets are saved, and how many of them the key that is present cannot open. */
  secrets?: { key: boolean; stored: number; unreadable: number }
  ownership: {
    state: string
    ownerExists: boolean | null
    claimedMarker: boolean
    setupCodeWaiting: boolean
    viewers: number | null
    sessions: number | null
  }
  integrationState: { total: number; enabled: number; byType: Record<string, number>; withStoredSecrets: number } | null
  monitoring: {
    approvedTargets: number
    targetsWaitingForCertificate: number
    checks: number
    checksByState: Record<string, number>
    checksFromBeforeUpgrade: number
    /** Entries of the example layout. They are never contacted and are not part of `checks`. */
    exampleChecks?: number
    lastTickAt: string | null
    events: number
    samples: number
    openIncidents: number
  } | null
  privateAuthorities: { files: number }
  settings: { name: string; value: string }[]
  runtime?: {
    startedAt: string
    uptimeSec: number
    observer: string
    scheduler: {
      running: boolean
      healthy: boolean
      lastTickAt: string | null
      inFlight: number
      persistenceFailures: number
    }
    checks: { total: number; byState: Record<string, number>; pendingApproval: number; example?: number }
    approvedTargets: number
    pendingDestinations: number
    latency: { samples: number; medianMs: number | null; p95Ms: number | null; maxMs: number | null }
    ca: { files: number; certificatesLoaded: number }
    integrations: { type: string; state: string; at: string | null }[]
    recentErrors: unknown[]
    requests: { total: number; serverErrors: number; recent: unknown[] }
    destinations?: { approved: string[]; pending: string[] }
  }
}

const reveal = (on: boolean) => (on ? '?reveal=1' : '')

export const healthApi = {
  // ---- Anyone signed in, limited by the server to what they may see ----
  /** What changed since this person last pressed "Mark as seen". Reading it changes nothing. */
  changes: () => call<HealthChanges>('GET', '/api/health/changes'),
  /** Marks everything up to `cursor` as seen, for this person on every device. */
  ack: (cursor: number) => call<{ cursor: number }>('POST', '/api/health/ack', { cursor }),
  history: (profile: string, appId: string, hours = 24) =>
    call<AppHistory>('GET', `/api/apps/${id(appId)}/history?profile=${id(profile)}&hours=${hours}`),

  // ---- Owner only: what the server may contact ----
  targets: () => call<TargetsOverview>('GET', '/api/targets'),
  /** Says what approving would allow. Contacts nothing. */
  previewTargets: (destinations: string[]) =>
    call<{ destinations: DestinationPreview[] }>('POST', '/api/targets/preview', { destinations }),
  /** Approves exactly the destinations listed. Contacts nothing; approved checks then start by themselves. */
  approveTargets: (destinations: string[]) =>
    call<TargetsOverview & { approved: ApprovedTarget[] }>('POST', '/api/targets', { destinations }),
  revokeTarget: (destination: string) => call<TargetsOverview>('POST', '/api/targets/revoke', { destination }),
  /** Reads the certificate of an approved https destination. This contacts it once. */
  inspectTarget: (destination: string) =>
    call<{ certificate: CertificateInfo; target: ApprovedTarget; matchesPin: boolean | null }>(
      'POST',
      '/api/targets/inspect',
      { destination },
    ),
  /** Accepts only this certificate for the destination from now on; `null` goes back to normal verification. */
  pinTarget: (destination: string, sha256: string | null) =>
    call<TargetsOverview & { target: ApprovedTarget }>('POST', '/api/targets/pin', { destination, sha256 }),
  reloadAuthorities: () => call<{ files: number; certificatesLoaded: number }>('POST', '/api/targets/reload-ca', {}),

  // ---- Owner only: one application's check ----
  check: (profile: string, appId: string) =>
    call<{ check: CheckView }>('GET', `/api/apps/${id(appId)}/check?profile=${id(profile)}`),
  saveCheck: (profile: string, appId: string, change: CheckChange) =>
    call<{ check: CheckView; health?: AppEntry['health']; previousRevision?: string; revision?: string }>(
      'PUT',
      `/api/apps/${id(appId)}/check?profile=${id(profile)}`,
      change,
    ),
  /** One check now, without waiting for its turn. Contacts the approved destination once. */
  checkNow: (profile: string, appId: string) =>
    call<{ check: CheckView }>('POST', `/api/apps/${id(appId)}/check?profile=${id(profile)}`, {}),

  // ---- Owner only: integrations and what they contact ----
  integrations: () =>
    call<{ types: IntegrationType[]; instances: IntegrationWithContacts[] }>('GET', '/api/integrations'),
  previewIntegration: (i: Pick<IntegrationInstance, 'type' | 'config'>) =>
    call<{ contacts: IntegrationContact[] }>('POST', '/api/integrations/preview', i),
  saveIntegration: (i: IntegrationInstance, approve: boolean) =>
    call<{ instances: IntegrationWithContacts[] }>('PUT', `/api/integrations/${id(i.id)}`, { ...i, approve }),
  testIntegration: (i: IntegrationInstance, approve: boolean) =>
    call<IntegrationReport>('POST', '/api/integrations/test', { ...i, approve }),

  // ---- Owner only: a report about the installation ----
  diagnostics: (showAddresses = false) => call<DiagnosticsReport>('GET', `/api/diagnostics${reveal(showAddresses)}`),
  /** The same report as the words the command line prints. */
  diagnosticsText: async (showAddresses = false): Promise<string> => {
    const res = await fetch(`/api/diagnostics?format=text${showAddresses ? '&reveal=1' : ''}`, {
      credentials: 'same-origin',
      cache: 'no-store',
    })
    if (!res.ok) throw new ApiError('The report could not be read.', res.status)
    return res.text()
  },
  diagnosticsDownloadUrl: (showAddresses = false) => `/api/diagnostics?download=1${showAddresses ? '&reveal=1' : ''}`,
}
