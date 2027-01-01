// What the assistant API reads from the health model. It only ever reads: nothing here starts a
// check, moves a reader's cursor or contacts another host.
import type { CheckState, MonitorStatus } from '../../shared/health.ts'
import { type HealthRepository, MemoryHealthRepository } from '../health/repository.ts'

export interface AssistantHealthSource {
  repository: HealthRepository
  /** The stored state of every check, as the scheduler holds them. */
  states(): CheckState[]
  status(): Pick<MonitorStatus, 'schedulerHealthy' | 'lastTickAt' | 'observer'>
  /** The clock the checks run on, in milliseconds. Left out: the server's clock. */
  now?(): number
  /** Seconds between checks of one application, for finding gaps in its history. */
  intervalSec?(layoutId: string, appId: string): number
}

/** Used when no health model is connected: nothing is monitored and nothing is claimed. */
export function emptyHealthSource(): AssistantHealthSource {
  const repository = new MemoryHealthRepository()
  return {
    repository,
    states: () => [],
    status: () => ({ schedulerHealthy: false, lastTickAt: null, observer: 'FOCUS server' }),
  }
}
