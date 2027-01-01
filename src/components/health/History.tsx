// One application's stored check results: a timeline to look at, the same results as a table to
// read, its outages and its state changes. Time with no result is shown as a gap, never as "up".
import { useMemo, useState } from 'react'
import type { AppHistory, ObservationSample } from '../../../shared/health.ts'
import { StatusBadge } from '../ui.tsx'
import { ago, clock, duration, eventText, moment, reasonText } from './text.ts'

const SLOTS = 48

interface Slot {
  from: number
  to: number
  ok: number
  failed: number
  /** Median response time of the answers in the slot. */
  ms: number | null
}

function slots(samples: ObservationSample[], from: number, to: number): Slot[] {
  const width = Math.max(1, (to - from) / SLOTS)
  const out: (Slot & { all: number[] })[] = Array.from({ length: SLOTS }, (_, i) => ({
    from: from + i * width,
    to: from + (i + 1) * width,
    ok: 0,
    failed: 0,
    ms: null,
    all: [],
  }))
  for (const s of samples) {
    const i = Math.min(SLOTS - 1, Math.max(0, Math.floor((Date.parse(s.at) - from) / width)))
    if (s.ok) out[i].ok++
    else out[i].failed++
    if (s.latencyMs !== null) out[i].all.push(s.latencyMs)
  }
  for (const o of out) {
    o.all.sort((a, b) => a - b)
    o.ms = o.all.length ? o.all[Math.floor(o.all.length / 2)] : null
  }
  return out
}

const percent = (ratio: number) =>
  `${ratio >= 0.9995 && ratio < 1 ? '99.9' : (ratio * 100).toFixed(ratio === 1 ? 0 : 1)}%`

export function HistoryView({ data, now, showCodes }: { data: AppHistory; now: number; showCodes: boolean }) {
  const { history, incidents, events } = data
  const [table, setTable] = useState(false)
  const from = Date.parse(history.from)
  const to = Date.parse(history.to)
  const bars = useMemo(() => slots(history.samples, from, to), [history.samples, from, to])
  const top = Math.max(1, ...bars.map((b) => b.ms ?? 0))
  const summary =
    history.observed === 0
      ? 'No check results are stored for this time.'
      : `${history.observed} check${history.observed === 1 ? '' : 's'}: ${history.ok} got the expected answer, ${history.failed} did not${history.okRatio !== null ? ` (${percent(history.okRatio)} of the checks that ran)` : ''}.`
  const missing =
    history.coverage < 0.995 && history.observed > 0
      ? ` There are no results for about ${Math.round((1 - history.coverage) * 100)}% of this time; nothing is claimed about it.`
      : ''
  const newestFirst = useMemo(() => history.samples.slice().reverse(), [history.samples])

  return (
    <div className="grid gap-4">
      <section aria-labelledby="health-results">
        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
          <h3 id="health-results" className="eyebrow">
            Check results
          </h3>
          {history.observed > 0 && (
            <button type="button" className="btn ghost" aria-pressed={table} onClick={() => setTable(!table)}>
              {table ? 'Show as a timeline' : 'Show as a table'}
            </button>
          )}
        </div>
        <p className="text-[12.5px] leading-snug text-fg-2">
          {summary}
          {missing}
          {history.truncated && ' Only the newest results are listed.'}
        </p>
        {history.observed > 0 && !table && (
          <div className="mt-2.5">
            {/* The picture is described by the sentence above and repeated exactly by the table. */}
            <div className="health-timeline" role="img" aria-label={`Timeline of check results. ${summary}${missing}`}>
              {bars.map((b) => {
                const n = b.ok + b.failed
                const bad = b.failed > 0
                return (
                  <span
                    key={b.from}
                    title={`${clock(new Date(b.from).toISOString(), now)}: ${n === 0 ? 'no results' : `${b.ok} expected, ${b.failed} not`}${b.ms !== null ? `, about ${Math.round(b.ms)} ms` : ''}`}
                    style={{
                      height: n === 0 ? 3 : `${Math.max(22, bad && b.ms === null ? 100 : ((b.ms ?? 0) / top) * 100)}%`,
                      background:
                        n === 0
                          ? 'var(--line-2)'
                          : bad
                            ? b.ok > 0
                              ? 'var(--warn)'
                              : 'var(--bad)'
                            : 'color-mix(in oklch, var(--ok) 75%, transparent)',
                    }}
                  />
                )
              })}
            </div>
            <div className="mt-1 flex justify-between text-[10.5px] text-mute">
              <span>{moment(history.from)}</span>
              <span>Now</span>
            </div>
            <p className="mt-1 text-[11px] leading-snug text-mute">
              Taller bars took longer to answer. Green got the expected answer, red did not, amber had both, and a thin
              grey line means no result.
            </p>
          </div>
        )}
        {history.observed > 0 && table && (
          <div className="mt-2.5 max-h-[300px] overflow-auto rounded-[10px] border border-line">
            <table className="health-table">
              <caption className="sr-only">Check results, newest first</caption>
              <thead>
                <tr>
                  <th scope="col">When</th>
                  <th scope="col">Result</th>
                  <th scope="col">Response time</th>
                </tr>
              </thead>
              <tbody>
                {newestFirst.slice(0, 200).map((s) => (
                  <tr key={s.at}>
                    <td className="num whitespace-nowrap">{moment(s.at)}</td>
                    <td>
                      {s.ok ? 'Expected answer' : reasonText(s.reason) || 'Not the expected answer'}
                      {showCodes && s.statusCode !== null ? ` (status ${s.statusCode})` : ''}
                    </td>
                    <td className="num whitespace-nowrap">
                      {s.latencyMs !== null ? `${Math.round(s.latencyMs)} ms` : 'No answer'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {newestFirst.length > 200 && (
              <p className="px-2 py-1.5 text-[11.5px] text-mute">The newest 200 of {newestFirst.length} are listed.</p>
            )}
          </div>
        )}
      </section>

      <section aria-labelledby="health-outages">
        <h3 id="health-outages" className="eyebrow mb-1.5">
          Outages
        </h3>
        {incidents.length === 0 ? (
          <p className="text-[12.5px] text-mute">No outage is on record.</p>
        ) : (
          <ul className="overflow-hidden rounded-[12px] border border-line">
            {incidents.slice(0, 20).map((i) => (
              <li key={i.id} className="health-row border-t border-line first:border-t-0">
                <StatusBadge
                  state={i.closedAt ? 'up' : 'down'}
                  label={i.closedAt ? 'Ended' : 'Still down'}
                  className="mt-[4px]"
                  size={11}
                />
                <span className="min-w-0 flex-1">
                  <span className="block text-[12.5px] font-medium leading-snug text-fg">
                    {!i.closedAt
                      ? `Down since ${moment(i.startedAt)} (${ago(i.startedAt, now)})`
                      : i.recoveredAt
                        ? `Down for ${duration(i.downtimeMs) || 'a moment'}`
                        : 'Ended when monitoring stopped; recovery was not seen'}
                  </span>
                  <span className="block text-[11.5px] leading-snug text-mute">
                    {i.closedAt &&
                      `From ${moment(i.startedAt)}${i.recoveredAt ? ` to ${moment(i.recoveredAt)}` : ''}. `}
                    {reasonText(i.reason)}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="health-changes">
        <h3 id="health-changes" className="eyebrow mb-1.5">
          State changes
        </h3>
        {events.length === 0 ? (
          <p className="text-[12.5px] text-mute">No change of state is on record.</p>
        ) : (
          <ul className="overflow-hidden rounded-[12px] border border-line">
            {events.slice(0, 30).map((e) => (
              <li key={e.id} className="health-row border-t border-line first:border-t-0">
                <StatusBadge state={e.to} className="mt-[4px]" size={11} />
                <span className="min-w-0 flex-1">
                  <span className="block text-[12.5px] leading-snug text-fg">
                    {eventText(e)}
                    {e.reason && e.to !== 'up' ? `. ${reasonText(e.reason)}` : ''}
                  </span>
                  <span className="block text-[11.5px] leading-snug text-mute">
                    {moment(e.at)} ({ago(e.at, now)})
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
