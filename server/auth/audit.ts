// The security log: a short, append-only record of who did what to access (setup, sign-ins,
// password changes, viewers, sessions). It never holds a password, a code or a token. Repeated
// failures from one place are counted on one line instead of filling the log, and old lines are
// dropped (by age and by number) so it cannot grow without limit.
import type { AuditEvent } from '../../shared/types.ts'
import type { Store } from '../db/index.ts'

export const AUDIT_MAX_ROWS = 5000
export const AUDIT_MAX_AGE_MS = 365 * 86_400_000
const REPEAT_WINDOW_MS = 10 * 60_000

export interface AuditFields {
  accountId?: string | null
  accountName?: string | null
  ip?: string | null
  detail?: Record<string, unknown>
  /** Count this with the previous identical line (same event, account and address) if it is recent. */
  repeat?: boolean
}

export class Audit {
  private writes = 0
  constructor(
    private store: Store,
    private now: () => number,
  ) {}

  record(event: string, f: AuditFields = {}) {
    const at = this.now()
    const db = this.store.db
    if (f.repeat) {
      const last = db
        .prepare(
          'SELECT id FROM audit_log WHERE event = ? AND account_id IS ? AND ip IS ? AND at > ? ORDER BY id DESC LIMIT 1',
        )
        .get(event, f.accountId ?? null, f.ip ?? null, at - REPEAT_WINDOW_MS) as { id: number } | undefined
      if (last) {
        db.prepare('UPDATE audit_log SET count = count + 1, at = ? WHERE id = ?').run(at, last.id)
        return
      }
    }
    db.prepare('INSERT INTO audit_log (at, event, account_id, account_name, ip, detail) VALUES (?, ?, ?, ?, ?, ?)').run(
      at,
      event,
      f.accountId ?? null,
      f.accountName ?? null,
      f.ip ?? null,
      f.detail ? JSON.stringify(f.detail) : null,
    )
    if (++this.writes % 50 === 1) this.prune()
  }

  prune() {
    const db = this.store.db
    db.prepare('DELETE FROM audit_log WHERE at < ?').run(this.now() - AUDIT_MAX_AGE_MS)
    db.prepare('DELETE FROM audit_log WHERE id <= (SELECT id FROM audit_log ORDER BY id DESC LIMIT 1 OFFSET ?)').run(
      AUDIT_MAX_ROWS,
    )
  }

  /** Newest first. `before` is the id of the last line already shown. */
  list(opts: { limit?: number; before?: number } = {}): { events: AuditEvent[]; nextBefore: number | null } {
    const limit = Math.min(200, Math.max(1, Math.floor(opts.limit ?? 50)))
    const rows = this.store.db
      .prepare('SELECT * FROM audit_log WHERE id < ? ORDER BY id DESC LIMIT ?')
      .all(opts.before && opts.before > 0 ? opts.before : Number.MAX_SAFE_INTEGER, limit + 1) as any[]
    const events = rows.slice(0, limit).map((r) => ({
      id: Number(r.id),
      at: new Date(Number(r.at)).toISOString(),
      event: String(r.event),
      accountId: r.account_id ?? null,
      accountName: r.account_name ?? null,
      ip: r.ip ?? null,
      detail: r.detail ? JSON.parse(r.detail) : null,
      count: Number(r.count),
    }))
    return { events, nextBefore: rows.length > limit ? events[events.length - 1].id : null }
  }
}
