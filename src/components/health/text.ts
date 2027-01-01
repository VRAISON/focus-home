// Words for health. Every state, reason and time the interface shows is turned into text here, so
// the same thing is said the same way on a card, in the drawer and in Settings.
import type {
  AppHealth,
  HealthEvent,
  HealthReason,
  HealthState,
  HealthSummary,
  StatusRule,
} from '../../../shared/health.ts'

import type { DiagnosticsReport } from '../../api.ts'

export const STATE_TEXT: Record<HealthState, string> = {
  up: 'Up',
  warning: 'Warning',
  down: 'Down',
  stale: 'Stale',
  checking: 'Checking',
  unmonitored: 'Not monitored',
}

/** What each state means, for the legend and for anyone who wonders what grey is. */
export const STATE_MEANING: Record<HealthState, string> = {
  up: 'The last check got the expected answer.',
  warning: 'A check failed. It counts as an outage only if the next one fails too.',
  down: 'Several checks in a row failed.',
  stale: 'No recent result, so the last known state cannot be trusted.',
  checking: 'Switched on. The first result has not arrived yet.',
  unmonitored: 'No check is running for this application.',
}

export const STATES_IN_ORDER: HealthState[] = ['down', 'warning', 'stale', 'checking', 'up', 'unmonitored']

/** The fixed reasons the server sends, as sentences. */
const REASON_TEXT: Record<HealthReason, string> = {
  timeout: 'It did not answer in time.',
  refused: 'The connection was refused: nothing is listening at that address.',
  dns: 'Its name could not be found.',
  tls: 'Its certificate could not be verified.',
  unreachable: 'It could not be reached on the network.',
  reset: 'The connection was closed before an answer arrived.',
  unexpected_status: 'It answered, but not with an expected answer.',
  redirect: 'It answered by pointing to another address, which is not followed.',
  too_large: 'Its answer was larger than a check accepts.',
  not_approved: 'Its destination has not been approved.',
  blocked: 'Its address is one that is never contacted.',
  invalid_target: 'The address to check is not valid.',
  internal: 'The check could not be run. This is a problem inside FOCUS Home, not in the application.',
  error: 'The check failed.',
}

export function reasonText(reason: HealthReason | null | undefined): string {
  return reason ? (REASON_TEXT[reason] ?? REASON_TEXT.error) : ''
}

/** "3 min", "2 h 5 min", "4 d 3 h": a length of time in plain words. */
export function duration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return ''
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s} s`
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min`
  const h = Math.floor(m / 60)
  if (h < 24) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`
  const d = Math.floor(h / 24)
  return h % 24 ? `${d} d ${h % 24} h` : `${d} d`
}

/** "just now", "4 min ago": how long ago a moment was. Empty when there is no moment. */
export function ago(iso: string | null | undefined, now: number): string {
  if (!iso) return ''
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return ''
  const ms = now - t
  if (ms < 45_000) return 'just now'
  return `${duration(ms)} ago`
}

/** A moment as a date and time the reader's own device would write. */
export function moment(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(d)
}

export function latencyText(h: Pick<AppHealth, 'latencyMs' | 'latencyNote'>): string {
  if (h.latencyMs === null || h.latencyMs === undefined) return ''
  return `${Math.round(h.latencyMs)} ms${h.latencyNote === 'slow' ? ', slow' : ''}`
}

/** A moment as a time of day when it is today, with the date when it is not. */
export function clock(iso: string | null | undefined, now: number): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const sameDay = new Date(now).toDateString() === d.toDateString()
  return sameDay ? new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(d) : moment(iso)
}

/** The state in a few words for a card: "Down since 9:12 AM", "Up", "Not monitored". A fixed time, not
 *  "12 minutes ago", so the words stay true without being redrawn. */
export function shortState(h: AppHealth & { unknown?: boolean }, now: number): string {
  if (h.unknown) return 'No status yet'
  if (h.state === 'down') {
    const since = clock(h.incidentStartedAt ?? h.since, now)
    return since ? `Down since ${since}` : 'Down'
  }
  if (h.state === 'checking') return 'Checking…'
  if (h.state === 'stale' && h.lastKnownState) return `Stale, was ${STATE_TEXT[h.lastKnownState].toLowerCase()}`
  if (h.state === 'unmonitored' && h.needs === 'approval') return 'Not monitored – needs approval'
  if (h.state === 'unmonitored' && h.needs === 'certificate') return 'Not monitored – needs its certificate confirmed'
  return STATE_TEXT[h.state]
}

/** One full sentence about an application's state, for a screen reader, a tooltip and the detail view. */
export function stateSentence(h: AppHealth & { unknown?: boolean }, now: number): string {
  if (h.unknown) return 'The server has not reported a status yet.'
  const seen = h.observer ? ` as seen from ${h.observer}` : ''
  switch (h.state) {
    case 'up':
      return `Up${seen}${h.latencyMs !== null ? `, answered in ${latencyText(h)}` : ''}.`
    case 'warning':
      return `Warning${seen}: the last check failed. ${reasonText(h.reason)} It counts as down only if the next check fails too.`
    case 'down': {
      const since = h.incidentStartedAt ?? h.since
      return `Down${seen}${since ? ` since ${moment(since)} (${duration(now - Date.parse(since))})` : ''}. ${reasonText(h.reason)}`
    }
    case 'stale':
      return `Stale: no result since ${h.lastCheckedAt ? moment(h.lastCheckedAt) : 'the check was switched on'}. It was ${
        h.lastKnownState ? STATE_TEXT[h.lastKnownState].toLowerCase() : 'not known'
      } then. ${reasonText(h.reason)}`.trim()
    case 'checking':
      return `Checking${seen}: the first result has not arrived yet.`
    default:
      if (h.needs === 'approval')
        return 'Not monitored – needs approval. Nothing is contacted until the owner approves its destination.'
      if (h.needs === 'certificate')
        return 'Not monitored – its certificate needs to be confirmed first. Nothing is sent until then.'
      return `Not monitored. ${h.reason && h.reason !== 'not_approved' ? reasonText(h.reason) : 'No check is switched on for it.'}`
  }
}

/** The words on the header pill. Never "all normal" unless at least one check finished and nothing is wrong. */
export function overallText(s: HealthSummary): string {
  if (s.overall === 'monitoring_problem') return 'Monitoring problem'
  if (s.overall === 'attention') {
    const n = s.down + s.warning + s.stale
    return `${n} need${n === 1 ? 's' : ''} attention`
  }
  if (s.overall === 'ok') return s.checking > 0 ? `${s.up} up, ${s.checking} checking` : `All ${s.up} up`
  return s.monitored === 0 ? 'Not monitored' : 'Checking…'
}

/** The state whose icon stands for the whole layout. */
export function overallState(s: HealthSummary): HealthState {
  if (s.overall === 'ok') return 'up'
  if (s.overall === 'attention') return s.down > 0 ? 'down' : s.warning > 0 ? 'warning' : 'stale'
  if (s.overall === 'monitoring_problem') return 'stale'
  return s.monitored === 0 ? 'unmonitored' : 'checking'
}

/** "12 monitored: 10 up, 1 warning, 1 down. 47 not monitored." */
export function countsSentence(s: HealthSummary): string {
  if (s.monitored === 0) return `None of the ${s.total} application${s.total === 1 ? '' : 's'} is monitored.`
  const parts = [
    s.up && `${s.up} up`,
    s.warning && `${s.warning} warning`,
    s.down && `${s.down} down`,
    s.stale && `${s.stale} stale`,
    s.checking && `${s.checking} checking`,
  ].filter(Boolean)
  return `${s.monitored} monitored: ${parts.join(', ')}.${s.unmonitored ? ` ${s.unmonitored} not monitored.` : ''}`
}

const EVENT_TEXT: Record<HealthEvent['type'], string> = {
  warning: 'A check failed',
  down: 'Went down',
  recovered: 'Came back up',
  cleared: 'The warning cleared',
  stale: 'Results stopped arriving',
  resumed: 'Results are arriving again',
  check_enabled: 'Monitoring was switched on',
  check_disabled: 'Monitoring was switched off',
}
export const eventText = (e: Pick<HealthEvent, 'type'>): string => EVENT_TEXT[e.type] ?? 'Changed'

/** Expected answers as text an owner can read and edit: "200-399, 401". */
export function statusesToText(rules: readonly StatusRule[]): string {
  return rules
    .map((r) => (typeof r === 'number' ? String(r) : r[0] === r[1] ? String(r[0]) : `${r[0]}-${r[1]}`))
    .join(', ')
}

/** Reads "200-399, 401" back. Null when any part is not a status code or range between 100 and 599. */
export function textToStatuses(text: string): StatusRule[] | null {
  const out: StatusRule[] = []
  for (const part of text.split(/[,\s]+/).filter(Boolean)) {
    const m = /^(\d{3})(?:\s*[-–]\s*(\d{3}))?$/.exec(part)
    if (!m) return null
    const a = Number(m[1])
    const b = m[2] ? Number(m[2]) : a
    if (a < 100 || b > 599 || a > b) return null
    out.push(a === b ? a : [a, b])
  }
  return out.length ? out : null
}

/** True when a sign-in answer (401 and 403) is among the expected ones. */
export function acceptsSignIn(rules: readonly StatusRule[]): boolean {
  const has = (code: number) => rules.some((r) => (typeof r === 'number' ? r === code : code >= r[0] && code <= r[1]))
  return has(401) && has(403)
}

/**
 * What to say about the key that protects saved secrets. Having no key is the normal state of an
 * installation where nothing secret has been saved yet; it is a problem only when something saved
 * can no longer be read.
 */
export function secretsKeyLine(d: Pick<DiagnosticsReport, 'secretsKey' | 'secrets' | 'integrationState'>): {
  state: 'present' | 'not-made' | 'missing' | 'wrong'
  text: string
  problem: boolean
} {
  const has = d.secrets?.key ?? d.secretsKey
  const stored = d.secrets?.stored ?? d.integrationState?.withStoredSecrets ?? 0
  const lost = has ? (d.secrets?.unreadable ?? 0) : stored
  const what = `${lost} saved ${lost === 1 ? 'key' : 'keys'} cannot be read`
  const todo = `Put the key file back from a copy of the data folder, or enter ${lost === 1 ? 'that key' : 'those keys'} again in Settings, Monitoring.`
  if (!lost)
    return has
      ? { state: 'present', text: 'Present', problem: false }
      : { state: 'not-made', text: 'Not made yet (it is made the first time you save a key)', problem: false }
  return has
    ? { state: 'wrong', text: `Does not match: ${what}. ${todo}`, problem: true }
    : { state: 'missing', text: `Missing: ${what}. ${todo}`, problem: true }
}
