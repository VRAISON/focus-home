// The health model's storage in SQLite (tables from migration 003_monitoring). It behaves exactly
// like `MemoryHealthRepository`; both are run against tests/health-repository.contract.ts.
import type { DatabaseSync, StatementSync } from 'node:sqlite'
import type { CheckState, HealthEvent, HealthEventDraft, Incident, ObservationSample } from '../../shared/health.ts'
import type {
  EventQuery,
  HealthRepository,
  IncidentQuery,
  PruneResult,
  RetentionPolicy,
  SampleQuery,
} from './repository.ts'

const iso = (ms: number) => new Date(ms).toISOString()
/** SQLite reads a LIMIT as a 64-bit integer; anything larger than this means "no limit". */
const bounded = (n: number) => Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(n)))

const toEvent = (r: any): HealthEvent => ({
  id: Number(r.id),
  at: r.at,
  layoutId: r.layout_id,
  appId: r.app_id,
  type: r.type,
  from: r.from_state,
  to: r.to_state,
  reason: r.reason,
  incidentId: r.incident_id,
  latencyMs: r.latency_ms === null ? null : Number(r.latency_ms),
})
const toSample = (r: any): ObservationSample => ({
  layoutId: r.layout_id,
  appId: r.app_id,
  at: r.at,
  ok: !!r.ok,
  latencyMs: r.latency_ms === null ? null : Number(r.latency_ms),
  statusCode: r.status_code === null ? null : Number(r.status_code),
  reason: r.reason,
})
const toIncident = (r: any): Incident => ({
  id: r.id,
  layoutId: r.layout_id,
  appId: r.app_id,
  startedAt: r.started_at,
  confirmedAt: r.confirmed_at,
  recoveredAt: r.recovered_at,
  closedAt: r.closed_at,
  downtimeMs: r.downtime_ms === null ? null : Number(r.downtime_ms),
  reason: r.reason,
})

export class SqliteHealthRepository implements HealthRepository {
  private statements = new Map<string, StatementSync>()

  constructor(private db: DatabaseSync) {}

  private sql(text: string): StatementSync {
    let s = this.statements.get(text)
    if (!s) {
      s = this.db.prepare(text)
      this.statements.set(text, s)
    }
    return s
  }

  /** All or nothing. When a transaction is already open (a caller wrapped several calls), the
   *  writes simply join it. */
  transaction<T>(fn: () => T): T {
    if (this.db.isTransaction) return fn()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const out = fn()
      this.db.exec('COMMIT')
      return out
    } catch (err) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      throw err
    }
  }

  loadCheckStates(): CheckState[] {
    return (this.sql('SELECT doc FROM health_check ORDER BY layout_id, app_id').all() as { doc: string }[]).map(
      (r) => JSON.parse(r.doc) as CheckState,
    )
  }
  saveCheckState(state: CheckState): void {
    this.sql(
      'INSERT INTO health_check (layout_id, app_id, state, doc) VALUES (?, ?, ?, ?) ON CONFLICT (layout_id, app_id) DO UPDATE SET state = excluded.state, doc = excluded.doc',
    ).run(state.layoutId, state.appId, state.state, JSON.stringify(state))
  }
  deleteCheckState(layoutId: string, appId: string): void {
    this.sql('DELETE FROM health_check WHERE layout_id = ? AND app_id = ?').run(layoutId, appId)
  }

  appendEvents(events: readonly HealthEventDraft[]): HealthEvent[] {
    const insert = this.sql(
      'INSERT INTO health_event (at, layout_id, app_id, type, from_state, to_state, reason, incident_id, latency_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    return this.transaction(() =>
      events.map((e) => {
        const done = insert.run(
          e.at,
          e.layoutId,
          e.appId,
          e.type,
          e.from,
          e.to,
          e.reason,
          e.incidentId,
          e.latencyMs === null ? null : Math.round(e.latencyMs),
        )
        return { ...e, id: Number(done.lastInsertRowid) }
      }),
    )
  }
  listEvents(query: EventQuery): HealthEvent[] {
    if (query.layoutIds && query.layoutIds.length === 0) return []
    const where = ['id > ?']
    const args: (string | number)[] = [Math.max(0, Math.floor(query.afterId ?? 0))]
    if (query.since !== undefined) {
      where.push('at >= ?')
      args.push(query.since)
    }
    if (query.layoutIds) {
      where.push(`layout_id IN (${query.layoutIds.map(() => '?').join(', ')})`)
      args.push(...query.layoutIds)
    }
    if (query.appId !== undefined) {
      where.push('app_id = ?')
      args.push(query.appId)
    }
    args.push(bounded(query.limit))
    return (
      this.db
        .prepare(
          `SELECT * FROM health_event WHERE ${where.join(' AND ')} ORDER BY id ${query.order === 'desc' ? 'DESC' : 'ASC'} LIMIT ?`,
        )
        .all(...args) as any[]
    ).map(toEvent)
  }
  latestEventId(): number {
    // AUTOINCREMENT keeps the highest id ever given out here, even after the rows are pruned.
    const row = this.sql("SELECT seq FROM sqlite_sequence WHERE name = 'health_event'").get() as
      | { seq: number }
      | undefined
    return Number(row?.seq ?? 0)
  }

  appendSample(sample: ObservationSample): void {
    this.sql(
      'INSERT INTO health_sample (layout_id, app_id, at, ok, latency_ms, status_code, reason) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(
      sample.layoutId,
      sample.appId,
      sample.at,
      sample.ok ? 1 : 0,
      sample.latencyMs === null ? null : Math.round(sample.latencyMs),
      sample.statusCode,
      sample.reason,
    )
  }
  listSamples(layoutId: string, appId: string, query: SampleQuery = {}): ObservationSample[] {
    const where = ['layout_id = ?', 'app_id = ?']
    const args: (string | number)[] = [layoutId, appId]
    if (query.from !== undefined) {
      where.push('at >= ?')
      args.push(query.from)
    }
    if (query.to !== undefined) {
      where.push('at < ?')
      args.push(query.to)
    }
    const filter = where.join(' AND ')
    if (query.limit === undefined)
      return (this.db.prepare(`SELECT * FROM health_sample WHERE ${filter} ORDER BY at, id`).all(...args) as any[]).map(
        toSample,
      )
    // The newest `limit`, handed back oldest first.
    return (
      this.db
        .prepare(`SELECT * FROM health_sample WHERE ${filter} ORDER BY at DESC, id DESC LIMIT ?`)
        .all(...args, bounded(query.limit)) as any[]
    )
      .reverse()
      .map(toSample)
  }

  saveIncident(incident: Incident): void {
    this.sql(
      `INSERT INTO health_incident (id, layout_id, app_id, started_at, confirmed_at, recovered_at, closed_at, downtime_ms, reason)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET layout_id = excluded.layout_id, app_id = excluded.app_id,
         started_at = excluded.started_at, confirmed_at = excluded.confirmed_at, recovered_at = excluded.recovered_at,
         closed_at = excluded.closed_at, downtime_ms = excluded.downtime_ms, reason = excluded.reason`,
    ).run(
      incident.id,
      incident.layoutId,
      incident.appId,
      incident.startedAt,
      incident.confirmedAt,
      incident.recoveredAt,
      incident.closedAt,
      incident.downtimeMs === null ? null : Math.round(incident.downtimeMs),
      incident.reason,
    )
  }
  getIncident(id: string): Incident | null {
    const row = this.sql('SELECT * FROM health_incident WHERE id = ?').get(id)
    return row ? toIncident(row) : null
  }
  listIncidents(query: IncidentQuery = {}): Incident[] {
    if (query.layoutIds && query.layoutIds.length === 0) return []
    const where: string[] = []
    const args: (string | number)[] = []
    if (query.open !== undefined) where.push(query.open ? 'closed_at IS NULL' : 'closed_at IS NOT NULL')
    if (query.layoutIds) {
      where.push(`layout_id IN (${query.layoutIds.map(() => '?').join(', ')})`)
      args.push(...query.layoutIds)
    }
    args.push(query.limit === undefined ? -1 : bounded(query.limit))
    return (
      this.db
        .prepare(
          `SELECT * FROM health_incident ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY started_at DESC, id DESC LIMIT ?`,
        )
        .all(...args) as any[]
    ).map(toIncident)
  }

  getCursor(readerId: string): number {
    const row = this.sql('SELECT event_id FROM health_cursor WHERE reader_id = ?').get(readerId) as
      | { event_id: number }
      | undefined
    return Number(row?.event_id ?? 0)
  }
  setCursor(readerId: string, eventId: number): void {
    this.sql(
      'INSERT INTO health_cursor (reader_id, event_id, updated_at) VALUES (?, ?, ?) ON CONFLICT (reader_id) DO UPDATE SET event_id = excluded.event_id, updated_at = excluded.updated_at',
    ).run(readerId, Math.floor(eventId), new Date().toISOString())
  }
  /** Forgets the cursor of a reader that no longer exists. */
  deleteCursor(readerId: string): void {
    this.sql('DELETE FROM health_cursor WHERE reader_id = ?').run(readerId)
  }

  getMeta(key: string): string | null {
    const row = this.sql('SELECT value FROM health_meta WHERE key = ?').get(key) as { value: string } | undefined
    return row?.value ?? null
  }
  setMeta(key: string, value: string): void {
    this.sql(
      'INSERT INTO health_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
    ).run(key, value)
  }

  prune(policy: RetentionPolicy, nowMs: number): PruneResult {
    return this.transaction(() => {
      const result: PruneResult = { samples: 0, events: 0, incidents: 0 }
      const cutoff = (ageMs: number) => iso(Math.max(0, nowMs - Math.min(ageMs, nowMs)))

      result.samples += Number(
        this.sql('DELETE FROM health_sample WHERE at < ?').run(cutoff(policy.maxSampleAgeMs)).changes,
      )
      const keep = bounded(policy.maxSamplesPerCheck)
      const crowded = this.sql(
        'SELECT layout_id, app_id FROM health_sample GROUP BY layout_id, app_id HAVING count(*) > ?',
      ).all(keep) as { layout_id: string; app_id: string }[]
      const trim = this.sql(
        `DELETE FROM health_sample WHERE id IN (
           SELECT id FROM health_sample WHERE layout_id = ? AND app_id = ? ORDER BY at DESC, id DESC LIMIT -1 OFFSET ?)`,
      )
      for (const c of crowded) result.samples += Number(trim.run(c.layout_id, c.app_id, keep).changes)

      result.events += Number(
        this.sql('DELETE FROM health_event WHERE at < ?').run(cutoff(policy.maxEventAgeMs)).changes,
      )
      result.events += Number(
        this.sql(
          'DELETE FROM health_event WHERE id IN (SELECT id FROM health_event ORDER BY id DESC LIMIT -1 OFFSET ?)',
        ).run(bounded(policy.maxEvents)).changes,
      )

      result.incidents += Number(
        this.sql('DELETE FROM health_incident WHERE closed_at IS NOT NULL AND closed_at < ?').run(
          cutoff(policy.maxIncidentAgeMs),
        ).changes,
      )
      return result
    })
  }

  /** Row counts, for diagnostics. */
  sizes(): { checks: number; events: number; samples: number; incidents: number; openIncidents: number } {
    const n = (text: string) => Number((this.sql(text).get() as { n: number }).n)
    return {
      checks: n('SELECT count(*) AS n FROM health_check'),
      events: n('SELECT count(*) AS n FROM health_event'),
      samples: n('SELECT count(*) AS n FROM health_sample'),
      incidents: n('SELECT count(*) AS n FROM health_incident'),
      openIncidents: n('SELECT count(*) AS n FROM health_incident WHERE closed_at IS NULL'),
    }
  }
}
