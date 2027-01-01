// Shared set-up for the health tests: a hand-moved clock, a scripted probe and fictional checks.
import { ManualClock } from '../server/health/clock.ts'
import { MemoryHealthRepository } from '../server/health/repository.ts'
import {
  type CheckSpec,
  HealthScheduler,
  type HealthSchedulerOptions,
  type ProbeObservation,
} from '../server/health/scheduler.ts'

export const T0 = Date.parse('2027-01-01T00:00:00.000Z')
export const OBSERVER = 'FOCUS on test-box'
export const MINUTE = 60_000

export const ok = (latencyMs = 20, statusCode = 200): ProbeObservation => ({ kind: 'response', statusCode, latencyMs })
export const refused: ProbeObservation = { kind: 'failure', reason: 'refused' }

export function spec(appId: string, extra: Partial<CheckSpec> = {}): CheckSpec {
  return { layoutId: 'home', appId, enabled: true, ...extra }
}

type Script = ProbeObservation | ProbeObservation[] | ((call: number) => ProbeObservation | Promise<ProbeObservation>)

/** A probe whose answers are set per application. A list is played in order and its last answer
 *  repeats. It also records every call and how many ran at once. */
export class ScriptedProbe {
  scripts = new Map<string, Script>()
  calls: { key: string; at: number }[] = []
  active = 0
  maxActive = 0
  activeByTarget = new Map<string, number>()
  maxActivePerTarget = 0

  constructor(
    private clock: ManualClock,
    private fallback: Script = ok(),
  ) {}

  set(appId: string, script: Script): this {
    this.scripts.set(appId, script)
    return this
  }

  count(appId: string): number {
    return this.calls.filter((c) => c.key === appId).length
  }

  times(appId: string): number[] {
    return this.calls.filter((c) => c.key === appId).map((c) => c.at)
  }

  probe = async (s: CheckSpec): Promise<ProbeObservation> => {
    const call = this.count(s.appId)
    this.calls.push({ key: s.appId, at: this.clock.now() })
    const target = s.targetKey ?? `${s.layoutId}:${s.appId}`
    const onTarget = (this.activeByTarget.get(target) ?? 0) + 1
    this.activeByTarget.set(target, onTarget)
    this.maxActivePerTarget = Math.max(this.maxActivePerTarget, onTarget)
    this.active++
    this.maxActive = Math.max(this.maxActive, this.active)
    try {
      const script = this.scripts.get(s.appId) ?? this.fallback
      if (typeof script === 'function') return await script(call)
      if (Array.isArray(script)) return script[Math.min(call, script.length - 1)]
      return script
    } finally {
      this.active--
      this.activeByTarget.set(target, (this.activeByTarget.get(target) ?? 1) - 1)
    }
  }
}

export function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

export interface Rig {
  clock: ManualClock
  repo: MemoryHealthRepository
  probe: ScriptedProbe
  scheduler: HealthScheduler
  /** Moves time forward a second at a time, letting probes finish after each step. */
  run(ms: number): Promise<void>
  /** A second scheduler on the same storage and clock: what a restart looks like. */
  restart(options?: Partial<HealthSchedulerOptions>): HealthScheduler
}

export function rig(options: Partial<HealthSchedulerOptions> = {}, existing?: Pick<Rig, 'clock' | 'repo'>): Rig {
  const clock = existing?.clock ?? new ManualClock(T0)
  const repo = existing?.repo ?? new MemoryHealthRepository()
  const probe = new ScriptedProbe(clock)
  const make = (extra: Partial<HealthSchedulerOptions> = {}) =>
    new HealthScheduler({
      probe: probe.probe,
      repository: repo,
      observer: OBSERVER,
      clock,
      random: () => 0.5,
      startupSpreadMs: 0,
      ...options,
      ...extra,
    })
  const r: Rig = {
    clock,
    repo,
    probe,
    scheduler: make(),
    async run(ms: number) {
      await r.scheduler.whenIdle()
      for (let passed = 0; passed < ms; passed += 1000) {
        clock.advance(Math.min(1000, ms - passed))
        await r.scheduler.whenIdle()
      }
    },
    restart(extra) {
      r.scheduler.stop()
      r.scheduler = make(extra)
      return r.scheduler
    },
  }
  return r
}
