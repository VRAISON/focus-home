// Monitoring, put together: the outbound client, the approved destinations, the health scheduler
// and its storage. This is `ctx.health` for the routes.
//
// The rules this file enforces:
//   - a health check runs only when it is switched on AND its destination (scheme, host, port) was
//     approved by the owner. Otherwise the application is `unmonitored` with a reason
//     (`not_approved`, `tls` while a certificate waits to be confirmed, `invalid_target`).
//   - saving or importing a layout only calls `sync()`, which contacts nothing.
//   - every probe goes through `server/outbound`, and what it reports is mapped onto the fixed
//     vocabulary in shared/health.ts. Raw error text never reaches a state, an event or a sample.
import fs from 'node:fs'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import {
  type CheckConfig,
  type CheckConfigInput,
  type CheckState,
  checkKey,
  type HealthReason,
  type MonitorStatus,
  resolveCheckConfig,
} from '../../shared/health.ts'
import type { AppEntry, IntegrationInstance, Profile } from '../../shared/types.ts'
import type { Store } from '../db/index.ts'
import { UPGRADE_INTEGRATIONS_KEY } from '../db/migrations/003_monitoring.ts'
import { type Clock, systemClock } from '../health/clock.ts'
import {
  type CheckSpec,
  HealthScheduler,
  type HealthSchedulerOptions,
  type Probe,
  type ProbeObservation,
  type SyncResult,
} from '../health/scheduler.ts'
import { SqliteHealthRepository } from '../health/sqlite-repository.ts'
import { findIntegration } from '../integrations/index.ts'
import { createOutboundClient, type OutboundClient, OutboundError, type Resolver } from '../outbound/index.ts'
import { countedClient, type OutboundStats, RecentErrors, RequestLog } from './recent.ts'
import { type ApprovedTarget, type Destination, destinationOf, TargetStore } from './targets.ts'

export * from './recent.ts'
export * from './targets.ts'

/** Private certificate authorities: `<data>/ca/*.pem`. */
export const CA_DIR = 'ca'

/** Who uses a destination. */
export type DestinationUse =
  | { kind: 'check'; layoutId: string; layoutName: string; appId: string; appName: string }
  | { kind: 'integration'; id: string; name: string; type: string }

export interface PendingDestination extends Destination {
  usedBy: DestinationUse[]
  /** True when something that uses it was set up before destinations needed approval (an upgrade). */
  fromUpgrade: boolean
  /** True when something that uses it used to accept any certificate. After approval the owner is
   *  asked to confirm the certificate before anything is sent. */
  wantsPin: boolean
  /** False for an address that is never contacted, whatever is approved. */
  canBeApproved: boolean
}

const APPROVABLE = new Set<string>(['name', 'public', 'private', 'unique_local', 'cgnat'])

export interface TargetView extends ApprovedTarget {
  usedBy: DestinationUse[]
}

/** The stored part of a check's settings that is not in the layout document. */
export interface StoredCheckSettings {
  expected?: { statuses?: (number | [number, number])[] }
  thresholds?: { failuresToWarn?: number; failuresToDown?: number; successesToRecover?: number }
  staleFactor?: number
}

export interface CheckPlan {
  layoutId: string
  appId: string
  /** The owner switched the check on. */
  enabled: boolean
  /** The address that is checked (the check's own, or the launch link). Owner only. */
  url: string
  method: 'GET' | 'HEAD'
  destination: Destination | null
  approved: boolean
  /** Why the check does not run although it is switched on. */
  blockedReason: HealthReason | null
  /** What the owner has to do: approve the destination, or confirm its certificate. */
  needs: 'approval' | 'certificate' | null
  legacy: boolean
  /** An example entry: never checked, and left out of every count. */
  demo: boolean
  config: CheckConfig
  stored: StoredCheckSettings
}

interface StoredRow {
  layoutId: string
  appId: string
  doc: StoredCheckSettings
  legacy: boolean
}

export interface MonitoringOptions {
  store: Store
  dataDir: string
  observer: string
  allowedHosts?: string[]
  allowLoopback?: boolean
  clock?: Clock
  /** Replaces the network probe. For tests of everything that is not the network. */
  probe?: Probe
  resolver?: Resolver
  scheduler?: Partial<Omit<HealthSchedulerOptions, 'probe' | 'repository' | 'observer' | 'clock'>>
  warn?: (message: string) => void
}

/** Maps what the outbound layer refuses or fails with onto what a probe may report. */
export function observationFromError(err: unknown): ProbeObservation {
  if (!(err instanceof OutboundError)) throw err
  switch (err.code) {
    case 'timeout':
      return { kind: 'failure', reason: 'timeout' }
    case 'dns':
      return { kind: 'failure', reason: 'dns' }
    case 'tls':
      return { kind: 'failure', reason: 'tls' }
    case 'connect':
      return {
        kind: 'failure',
        reason: err.detail === 'ECONNREFUSED' ? 'refused' : err.detail === 'ECONNRESET' ? 'reset' : 'unreachable',
      }
    case 'too_large':
      return { kind: 'failure', reason: 'too_large' }
    case 'redirect':
      return { kind: 'failure', reason: 'redirect' }
    case 'protocol':
    case 'failed':
      return { kind: 'failure', reason: 'error' }
    // From here on nothing reached the destination: a missing observation, never a failure.
    case 'not_approved':
      return { kind: 'skipped', reason: 'not_approved' }
    case 'denied_address':
    case 'denied_host':
      return { kind: 'skipped', reason: 'blocked' }
    case 'invalid_url':
    case 'denied_scheme':
    case 'denied_port':
    case 'credentials_in_url':
      return { kind: 'skipped', reason: 'invalid_target' }
    default:
      // busy, aborted, invalid_request
      return { kind: 'skipped', reason: 'internal' }
  }
}

export class Monitoring {
  readonly store: Store
  readonly clock: Clock
  readonly observer: string
  /** The one outbound client of this server. Everything that contacts another machine uses it. */
  readonly client: OutboundClient & { outboundStats(): OutboundStats }
  readonly targets: TargetStore
  readonly repository: SqliteHealthRepository
  readonly scheduler: HealthScheduler
  readonly errors: RecentErrors
  readonly requests = new RequestLog()
  readonly caDir: string
  private db: DatabaseSync
  private plans = new Map<string, CheckPlan>()
  private lastSync: SyncResult | null = null
  private caLoaded = 0

  constructor(options: MonitoringOptions) {
    this.store = options.store
    this.db = options.store.db
    this.clock = options.clock ?? systemClock
    this.observer = options.observer
    this.errors = new RecentErrors(50, () => this.clock.now())
    this.caDir = path.join(options.dataDir, CA_DIR)
    this.targets = new TargetStore(this.db, !!options.allowLoopback)
    this.client = countedClient(
      createOutboundClient({
        allowedHosts: options.allowedHosts,
        allowLoopback: !!options.allowLoopback,
        approvals: this.targets,
        caDir: options.dataDir === ':memory:' ? undefined : this.caDir,
        resolver: options.resolver,
        userAgent: 'FOCUS-Home',
      }),
      this.errors,
      () => this.clock.now(),
    )
    this.caLoaded = this.client.reloadCa()
    this.repository = new SqliteHealthRepository(this.db)
    this.scheduler = new HealthScheduler({
      ...options.scheduler,
      probe: options.probe ?? this.probe,
      repository: this.repository,
      observer: this.observer,
      clock: this.clock,
      onError: (area, error) => {
        this.errors.add(area, error)
        options.scheduler?.onError?.(area, error)
      },
    })
  }

  now(): number {
    return this.clock.now() + this.testAheadMs
  }

  /** Only ever set through the test-only route (server/routes/test-hooks.ts). */
  private testAheadMs = 0
  private testPaused = false

  /**
   * For automated tests of the interface only. Stops the scheduler, so nothing is checked and the
   * status says the checking has stopped. With `aheadMs`, every answer is also given as if that
   * much time had passed since, so results that were fresh read as overdue (stale) without a wait.
   */
  pauseForTests(aheadMs = 0): void {
    this.testPaused = true
    this.testAheadMs = Math.max(0, Math.min(aheadMs, 365 * 24 * 3_600_000))
    this.scheduler.stop()
  }

  /** Undoes `pauseForTests`: the time is the real time again and checking starts. */
  resumeForTests(): void {
    this.testPaused = false
    this.testAheadMs = 0
    this.scheduler.start()
  }

  testPause(): { paused: boolean; aheadMs: number } {
    return { paused: this.testPaused, aheadMs: this.testAheadMs }
  }

  // ---------- The probe ----------

  /** One health check: a request through the outbound layer, with no body read and no redirect followed. */
  private probe: Probe = async (spec, { timeoutMs, signal }) => {
    const target = spec.target as { url: string; method: 'GET' | 'HEAD' } | undefined
    if (!target?.url) return { kind: 'skipped', reason: 'invalid_target' }
    try {
      const res = await this.client.fetch(target.url, {
        purpose: 'probe',
        method: target.method,
        timeoutMs,
        signal,
        readBody: false,
        redirect: 'manual',
        headers: { 'user-agent': 'FOCUS-Home-health-check' },
      })
      return { kind: 'response', statusCode: res.status, latencyMs: res.elapsedMs }
    } catch (err) {
      return observationFromError(err)
    }
  }

  // ---------- Check settings ----------

  private storedSettings(): Map<string, StoredRow> {
    const out = new Map<string, StoredRow>()
    for (const r of this.db
      .prepare('SELECT layout_id, app_id, doc, legacy FROM health_check_settings')
      .all() as any[]) {
      let doc: StoredCheckSettings = {}
      try {
        doc = JSON.parse(r.doc) ?? {}
      } catch {
        // Unreadable settings fall back to the defaults.
      }
      out.set(checkKey(r.layout_id, r.app_id), { layoutId: r.layout_id, appId: r.app_id, doc, legacy: !!r.legacy })
    }
    return out
  }

  /** Saves the part of a check's settings that is not in the layout document. */
  saveCheckSettings(layoutId: string, appId: string, doc: StoredCheckSettings): void {
    this.db
      .prepare(
        `INSERT INTO health_check_settings (layout_id, app_id, doc, legacy, updated_at) VALUES (?, ?, ?, 0, ?)
         ON CONFLICT (layout_id, app_id) DO UPDATE SET doc = excluded.doc, updated_at = excluded.updated_at`,
      )
      .run(layoutId, appId, JSON.stringify(doc), new Date(this.now()).toISOString())
  }

  private plan(profile: Profile, app: AppEntry, stored: StoredRow | undefined): CheckPlan {
    const h = app.health
    const url = h?.url || app.url
    const method = h?.method === 'HEAD' ? 'HEAD' : 'GET'
    const doc = stored?.doc ?? {}
    const input: CheckConfigInput = {
      intervalSec: h?.intervalSec,
      timeoutMs: h?.timeoutMs,
      expected: { statuses: doc.expected?.statuses, ...(h?.slowMs !== undefined ? { slowMs: h.slowMs } : {}) },
      thresholds: doc.thresholds,
      staleFactor: doc.staleFactor,
    }
    const plan: CheckPlan = {
      layoutId: profile.id,
      appId: app.id,
      // An example entry is never checked, and neither is one the owner hid.
      enabled: !!h?.enabled && !app.demo && !app.hidden,
      url,
      method,
      destination: null,
      approved: false,
      blockedReason: null,
      needs: null,
      legacy: !!stored?.legacy,
      demo: !!app.demo,
      config: resolveCheckConfig(input, null),
      stored: doc,
    }
    const d = destinationOf(url)
    if (d.ok) {
      const { ok: _ok, ...destination } = d
      plan.destination = destination
      const target = this.targets.get(d.scheme, d.host, d.port)
      plan.approved = !!target
      if (plan.enabled && !target && !this.canApprove(destination)) {
        // An address that is never contacted, whatever is approved: approving cannot help.
        plan.blockedReason = 'blocked'
      } else if (plan.enabled && !target) {
        plan.blockedReason = 'not_approved'
        plan.needs = 'approval'
      } else if (plan.enabled && target?.needsPin) {
        plan.blockedReason = 'tls'
        plan.needs = 'certificate'
      }
    } else if (plan.enabled) plan.blockedReason = 'invalid_target'
    return plan
  }

  /** False for a destination that is never contacted whatever is approved (link-local, reserved and
   *  similar addresses, and this machine itself unless FOCUS_ALLOW_LOOPBACK is set). */
  canApprove(d: Pick<Destination, 'addressKind'>): boolean {
    if (d.addressKind === 'loopback') return this.client.policy.allowLoopback
    return APPROVABLE.has(d.addressKind)
  }

  /** The states that count towards a summary: everything except example (demo) applications,
   *  which are not real services and are never checked. */
  countedStates(): CheckState[] {
    return this.states().filter((s) => !this.plans.get(checkKey(s.layoutId, s.appId))?.demo)
  }

  /** The plan for one application as of the last `sync`. */
  planFor(layoutId: string, appId: string): CheckPlan | undefined {
    return this.plans.get(checkKey(layoutId, appId))
  }

  /** The settings of one check after defaults and limits (the built-in defaults when it is unknown). */
  configFor(layoutId: string, appId: string): CheckConfig {
    return this.planFor(layoutId, appId)?.config ?? resolveCheckConfig(null, null)
  }

  // ---------- Keeping the scheduler in step with the layouts ----------

  /** Makes the set of checks match the layouts and approvals as they are now. Contacts nothing.
   *  Call it after every change to a layout, an approval or a check's settings. */
  sync(): SyncResult {
    const profiles = this.store.allProfiles()
    const stored = this.storedSettings()
    const plans = new Map<string, CheckPlan>()
    const specs: CheckSpec[] = []
    for (const profile of profiles)
      for (const app of profile.apps) {
        const key = checkKey(profile.id, app.id)
        const plan = this.plan(profile, app, stored.get(key))
        plans.set(key, plan)
        specs.push({
          layoutId: profile.id,
          appId: app.id,
          enabled: plan.enabled,
          blockedReason: plan.blockedReason,
          targetKey: `${plan.method} ${plan.url}`,
          config: plan.config,
          target: { url: plan.url, method: plan.method },
        })
      }
    this.plans = plans
    // Settings of applications that no longer exist are forgotten.
    const drop = this.db.prepare('DELETE FROM health_check_settings WHERE layout_id = ? AND app_id = ?')
    for (const [key, row] of stored) if (!plans.has(key)) drop.run(row.layoutId, row.appId)
    this.lastSync = this.scheduler.sync(specs)
    return this.lastSync
  }

  start(): void {
    this.scheduler.start()
  }

  stop(): void {
    this.scheduler.stop()
  }

  states(): CheckState[] {
    return this.scheduler.states()
  }

  status(): MonitorStatus {
    return this.scheduler.status()
  }

  // ---------- Destinations ----------

  private integrationDestinations(instance: Pick<IntegrationInstance, 'type' | 'config'>): Destination[] {
    const out: Destination[] = []
    for (const f of findIntegration(instance.type)?.fields ?? []) {
      if (f.type !== 'url') continue
      const value = String(instance.config[f.key] ?? '').trim()
      if (!value) continue
      const d = destinationOf(value)
      if (d.ok && !out.some((o) => o.destination === d.destination)) {
        const { ok: _ok, ...destination } = d
        out.push(destination)
      }
    }
    return out
  }

  /** What an integration with these settings would contact, and whether each destination is approved. */
  integrationContacts(
    instance: Pick<IntegrationInstance, 'type' | 'config'>,
  ): (Destination & { approved: boolean; needsPin: boolean })[] {
    return this.integrationDestinations(instance).map((d) => {
      const t = this.targets.get(d.scheme, d.host, d.port)
      return { ...d, approved: !!t, needsPin: !!t?.needsPin }
    })
  }

  /** Everything that wants to contact something, grouped by destination. */
  private uses(): Map<
    string,
    { destination: Destination; usedBy: DestinationUse[]; fromUpgrade: boolean; wantsPin: boolean }
  > {
    const out = new Map<
      string,
      { destination: Destination; usedBy: DestinationUse[]; fromUpgrade: boolean; wantsPin: boolean }
    >()
    const add = (d: Destination, use: DestinationUse, fromUpgrade: boolean, wantsPin: boolean) => {
      const entry = out.get(d.destination) ?? { destination: d, usedBy: [], fromUpgrade: false, wantsPin: false }
      entry.usedBy.push(use)
      entry.fromUpgrade ||= fromUpgrade
      entry.wantsPin ||= wantsPin && d.scheme === 'https'
      out.set(d.destination, entry)
    }
    const stored = this.storedSettings()
    for (const profile of this.store.allProfiles())
      for (const app of profile.apps) {
        const legacy = !!stored.get(checkKey(profile.id, app.id))?.legacy
        const plan = this.plan(profile, app, stored.get(checkKey(profile.id, app.id)))
        if (!plan.enabled || !plan.destination) continue
        add(
          plan.destination,
          { kind: 'check', layoutId: profile.id, layoutName: profile.name, appId: app.id, appName: app.name },
          legacy,
          // The owner had told 0.1.0 to accept any certificate for this check. (0.1.0 also did so
          // when nothing was chosen; those checks now simply verify, and report `tls` when the
          // certificate does not pass, at which point the owner can inspect and pin it.)
          legacy && app.health?.insecureTls === true,
        )
      }
    let upgraded: string[] = []
    try {
      upgraded = JSON.parse(this.repository.getMeta(UPGRADE_INTEGRATIONS_KEY) ?? '[]')
    } catch {
      upgraded = []
    }
    for (const i of this.store.listIntegrations()) {
      if (!i.enabled) continue
      for (const d of this.integrationDestinations(i))
        add(
          d,
          { kind: 'integration', id: i.id, name: i.name, type: i.type },
          upgraded.includes(i.id),
          i.config.insecureTls === true,
        )
    }
    return out
  }

  /** Destinations something wants to contact that the owner has not approved. Nothing is sent to them. */
  pending(): PendingDestination[] {
    const out: PendingDestination[] = []
    for (const u of this.uses().values()) {
      const d = u.destination
      if (this.targets.get(d.scheme, d.host, d.port)) continue
      out.push({
        ...d,
        usedBy: u.usedBy,
        fromUpgrade: u.fromUpgrade,
        wantsPin: u.wantsPin,
        canBeApproved: this.canApprove(d),
      })
    }
    return out.sort((a, b) => (a.destination < b.destination ? -1 : 1))
  }

  approved(): TargetView[] {
    const uses = this.uses()
    return this.targets.list().map((t) => ({ ...t, usedBy: uses.get(t.destination)?.usedBy ?? [] }))
  }

  /** True when something that uses this destination used to accept any certificate. */
  wantsPin(destination: string): boolean {
    return !!this.uses().get(destination)?.wantsPin
  }

  // ---------- Diagnostics ----------

  /** Reads `<data>/ca` again, after the owner added or removed an authority. */
  reloadCa(): { files: number; certificatesLoaded: number } {
    this.caLoaded = this.client.reloadCa()
    return { files: this.caFiles(), certificatesLoaded: this.caLoaded }
  }

  caFiles(): number {
    try {
      return fs.readdirSync(this.caDir).filter((n) => /\.(pem|crt|cer)$/i.test(n)).length
    } catch {
      return 0
    }
  }

  diagnostics() {
    // Example entries are never contacted, so they are not counted as checks; they get a line of their own.
    const everything = this.states()
    const states = this.countedStates()
    const byState: Record<string, number> = {}
    for (const s of states) byState[s.state] = (byState[s.state] ?? 0) + 1
    const latencies = states
      .filter((s) => s.state !== 'unmonitored' && s.lastLatencyMs !== null)
      .map((s) => s.lastLatencyMs as number)
      .sort((a, b) => a - b)
    const at = (q: number) =>
      latencies.length ? latencies[Math.min(latencies.length - 1, Math.floor(q * latencies.length))] : null
    const status = this.status()
    return {
      observer: this.observer,
      scheduler: {
        running: status.running,
        healthy: status.schedulerHealthy,
        lastTickAt: status.lastTickAt,
        inFlight: status.inFlight,
        persistenceFailures: status.persistenceFailures,
        lastSync: this.lastSync,
      },
      checks: {
        total: states.length,
        byState,
        /** Entries of the example layout. They are never contacted. */
        example: everything.length - states.length,
        pendingApproval: states.filter((s) => s.reason === 'not_approved').length,
      },
      queues: { ...this.client.stats(), probesInFlight: status.inFlight, ...this.repository.sizes() },
      approvedTargets: this.targets.count(),
      pendingDestinations: this.pending().length,
      latency: { samples: latencies.length, medianMs: at(0.5), p95Ms: at(0.95), maxMs: latencies.at(-1) ?? null },
      ca: { files: this.caFiles(), certificatesLoaded: this.caLoaded },
      outbound: this.client.outboundStats(),
    }
  }
}
