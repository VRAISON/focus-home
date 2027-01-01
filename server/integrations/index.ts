// The registry of monitoring providers and the runner that polls the configured ones.
import type { IntegrationInstance, IntegrationReport, IntegrationType, Metric } from '../../shared/types.ts'
import { SECRETS_PROBLEM_TEXT } from '../auth/secrets.ts'
import { getDefaultOutboundClient, JsonRpcError, jsonRpcSession, type OutboundClient } from '../outbound/index.ts'
import { host } from './host.ts'
import { httpJson } from './http-json.ts'
import { internet } from './internet.ts'
import { portainer } from './portainer.ts'
import { prometheus } from './prometheus.ts'
import { truenas } from './truenas.ts'
import type { Integration, JsonRpcOutcome, PollContext, RequestOptions } from './types.ts'
import { unifi } from './unifi.ts'

/** To add a provider: write a file exporting an Integration and add it to this list. */
export const INTEGRATIONS: Integration[] = [host, internet, unifi, truenas, portainer, prometheus, httpJson]

export const integrationTypes = (): IntegrationType[] =>
  INTEGRATIONS.map(({ type, name, description, fields, provides }) => ({ type, name, description, fields, provides }))
export const findIntegration = (type: string) => INTEGRATIONS.find((i) => i.type === type)

const HISTORY = 60

interface Running {
  instance: IntegrationInstance
  report: IntegrationReport
  nextAt: number
  busy: boolean
  memory: Record<string, any>
  history: Map<string, number[]>
}

export interface IntegrationRunnerOptions {
  /** The outbound client every request and socket goes through. */
  client?: OutboundClient
  /**
   * Says why an integration must not be polled yet (its destination is not approved, or its
   * certificate waits to be confirmed), or null when it may. Nothing is contacted while it says why.
   */
  blocked?: (instance: IntegrationInstance) => string | null
  /** Told about failed polls, for diagnostics. */
  onError?: (error: unknown) => void
}

/** The PollContext the server gives a provider: every request goes through the outbound layer,
 *  under the owner's approvals, with certificates verified and redirects refused. */
export function outboundContext(client: OutboundClient, memory: Record<string, any>): PollContext {
  const getText = async (url: string, o: RequestOptions = {}): Promise<string> => {
    const res = await client.fetch(url, {
      purpose: 'integration',
      method: o.method ?? 'GET',
      headers: o.headers,
      body: o.body,
      timeoutMs: o.timeoutMs,
    })
    // Providers tell failures apart by this number (see failures.ts). The text never holds the address.
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status })
    return res.text()
  }
  return {
    memory,
    getText,
    getJson: async (url, o) =>
      JSON.parse(await getText(url, { ...o, headers: { accept: 'application/json', ...(o?.headers ?? {}) } })),
    jsonRpc: async (wsUrl, calls, o) => {
      const timeoutMs = o?.timeoutMs ?? 10_000
      const session = await jsonRpcSession(
        wsUrl,
        { purpose: 'integration', timeoutMs, callTimeoutMs: timeoutMs },
        client,
      )
      const outcomes: JsonRpcOutcome[] = []
      try {
        for (const call of calls) {
          if (call.unlessOk !== undefined && outcomes[call.unlessOk]?.ok) {
            outcomes.push({ ok: false, skipped: true })
            continue
          }
          try {
            outcomes.push({ ok: true, result: await session.call(call.method, call.params) })
          } catch (err) {
            // What the far end answers is an outcome. A lost connection or a time limit is not.
            if (!(err instanceof JsonRpcError)) throw err
            outcomes.push({ ok: false, error: { code: err.code, message: err.message, data: err.data as any } })
          }
        }
      } finally {
        await session.close().catch(() => {})
      }
      return outcomes
    },
  }
}

export class IntegrationRunner {
  private running = new Map<string, Running>()
  private timer: NodeJS.Timeout | null = null
  private client: OutboundClient
  private blocked: (instance: IntegrationInstance) => string | null
  private onError: (error: unknown) => void

  constructor(options: IntegrationRunnerOptions = {}) {
    this.client = options.client ?? getDefaultOutboundClient()
    this.blocked = options.blocked ?? (() => null)
    this.onError = options.onError ?? (() => {})
  }

  sync(instances: IntegrationInstance[]) {
    const ids = new Set(instances.map((i) => i.id))
    for (const id of [...this.running.keys()]) if (!ids.has(id)) this.running.delete(id)
    for (const instance of instances) {
      const old = this.running.get(instance.id)
      const changed = !old || JSON.stringify(old.instance) !== JSON.stringify(instance)
      if (!changed) continue
      this.running.set(instance.id, {
        instance,
        nextAt: 0,
        busy: false,
        memory: old?.memory ?? {},
        history: old?.history ?? new Map(),
        report: {
          id: instance.id,
          type: instance.type,
          name: instance.name,
          state: instance.enabled ? 'waiting' : 'disabled',
          metrics: [],
        },
      })
    }
  }

  start() {
    if (!this.timer) {
      this.timer = setInterval(() => void this.tick(), 2000)
      this.timer.unref?.()
    }
  }
  stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  async tick() {
    const now = Date.now()
    await Promise.all(
      [...this.running.values()]
        .filter((r) => r.instance.enabled && !r.busy && r.nextAt <= now)
        .map((r) => this.poll(r)),
    )
  }

  private context(r: Running): PollContext {
    return outboundContext(this.client, r.memory)
  }

  private async poll(r: Running) {
    const def = findIntegration(r.instance.type)
    r.busy = true
    try {
      if (!def) throw new Error(`Unknown integration type "${r.instance.type}"`)
      if (r.instance.secretsProblem) throw new Error(SECRETS_PROBLEM_TEXT[r.instance.secretsProblem])
      const missing = def.fields.filter(
        (f) => f.required && (r.instance.config[f.key] === undefined || r.instance.config[f.key] === ''),
      )
      if (missing.length) throw new Error(`Not set up yet: ${missing.map((f) => f.label).join(', ')}`)
      const waiting = this.blocked(r.instance)
      if (waiting) throw Object.assign(new Error(waiting), { code: 'not_approved', quiet: true })
      const metrics = await def.poll(r.instance.config, this.context(r))
      r.report = {
        ...r.report,
        name: r.instance.name,
        state: 'live',
        error: undefined,
        at: new Date().toISOString(),
        metrics: metrics.map((m) => this.withHistory(r, m)),
      }
    } catch (err: any) {
      if (!err?.quiet) this.onError(err)
      // Keep the last good numbers out of the report: a failed poll must not look live.
      r.report = {
        ...r.report,
        state: 'error',
        error: String(err?.message || err?.cause?.code || err),
        at: new Date().toISOString(),
        metrics: [],
      }
    } finally {
      r.busy = false
      r.nextAt = Date.now() + (def?.intervalSec ?? 30) * 1000
    }
  }

  private withHistory(r: Running, m: Metric): Metric {
    if (typeof m.value !== 'number') return m
    const h = [...(r.history.get(m.key) ?? []), m.value].slice(-HISTORY)
    r.history.set(m.key, h)
    return { ...m, history: h }
  }

  /** Polls again at the next tick instead of waiting out the interval (after an approval, for example). */
  wake() {
    for (const r of this.running.values()) if (r.report.state !== 'live') r.nextAt = 0
  }

  reports(): IntegrationReport[] {
    return [...this.running.values()].map((r) => r.report)
  }

  /** Runs one poll right away with the given settings, for the "Test" button. */
  async test(instance: IntegrationInstance): Promise<IntegrationReport> {
    const r: Running = {
      instance,
      nextAt: 0,
      busy: false,
      memory: {},
      history: new Map(),
      report: { id: instance.id, type: instance.type, name: instance.name, state: 'waiting', metrics: [] },
    }
    await this.poll(r)
    if (instance.type === 'host' && r.report.state === 'live') {
      await new Promise((res) => setTimeout(res, 300))
      await this.poll(r)
    }
    return r.report
  }
}
