// The drafts assistants have made, newest first: the ones waiting for a decision and what became
// of the others.
import { useCallback, useEffect, useState } from 'react'
import { api, type ProposalSummary } from '../../api.ts'
import { useStore } from '../../store.ts'
import { Problem, problemText, when } from '../access/parts.tsx'
import { DraftState, UndoControl } from './parts.tsx'
import { plural } from './text.ts'

function outcome(p: ProposalSummary): string {
  if (p.status === 'draft') return `Expires ${when(p.expiresAt)} if you do nothing`
  if (p.status === 'approved' && p.applied)
    return p.applied.mode === 'copy'
      ? `Created as a new layout, ${when(p.decidedAt)}${p.applied.layoutExists ? '' : ' (the layout has since been deleted)'}`
      : `“${p.baseLayout.name}” was rearranged, ${when(p.decidedAt)}`
  if (p.status === 'rejected') return `Rejected ${when(p.decidedAt)}. Nothing was changed`
  if (p.status === 'expired') return `Expired ${when(p.decidedAt ?? p.expiresAt)}. Nothing was changed`
  return `Approved, then undone ${when(p.applied?.undoneAt ?? p.decidedAt)}`
}

export function ProposalList({ waiting, onChanged }: { waiting: number; onChanged: () => void }) {
  const setUI = useStore((s) => s.setUI)
  const reviewing = useStore((s) => s.ui.proposal)
  const [list, setList] = useState<ProposalSummary[] | null>(null)
  const [error, setError] = useState('')
  const [all, setAll] = useState(false)
  const load = useCallback(async () => {
    try {
      setList((await api.proposals()).proposals)
      setError('')
    } catch (err) {
      setError(problemText(err))
    }
  }, [])
  // Read again when the number waiting changes, and when a review is closed.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `waiting` and `reviewing` are the reasons to read again
  useEffect(() => {
    if (!reviewing) void load()
  }, [load, waiting, reviewing])

  if (error) return <Problem>{error}</Problem>
  if (!list || list.length === 0) return null
  const shown = all ? list : list.slice(0, 5)

  return (
    <section className="mt-5" aria-label="Drafts from assistants">
      <h3 className="eyebrow mb-1.5">Drafts from assistants</h3>
      <p className="mb-2 text-[12px] leading-snug text-fg-2">
        A draft changes nothing by itself. You look at it, then create it as a new layout, or reject it.
      </p>
      <ul className="divide-y divide-line rounded-[12px] border border-line" aria-label="Drafts">
        {shown.map((p) => (
          <li key={p.id} className="px-3 py-2.5" data-draft={p.title}>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="min-w-0 break-words text-[13px] font-semibold">{p.title}</span>
              <DraftState status={p.status} />
            </div>
            <p className="mt-1 text-[12px] leading-snug text-fg-2">
              From the connection “{p.createdBy.name}”, {when(p.createdAt)} · based on “{p.baseLayout.name}” ·{' '}
              {plural(p.counts.apps, 'app')} in {plural(p.counts.groups, 'group')}
            </p>
            <p className="mt-0.5 text-[12px] leading-snug text-fg-2">{outcome(p)}.</p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              <button
                type="button"
                className={p.status === 'draft' ? 'btn primary' : 'btn'}
                aria-label={`${p.status === 'draft' ? 'Review' : 'Look at'} the draft “${p.title}”`}
                onClick={() => setUI({ proposal: p.id })}
              >
                {p.status === 'draft' ? 'Review' : 'Look at it'}
              </button>
              {p.status === 'approved' && (
                <UndoControl
                  proposal={p}
                  onDone={() => {
                    void load()
                    onChanged()
                  }}
                />
              )}
            </div>
          </li>
        ))}
      </ul>
      {list.length > 5 && (
        <button type="button" className="linkish mt-2" onClick={() => setAll((v) => !v)}>
          {all ? 'Show only the newest' : `Show all ${list.length}`}
        </button>
      )}
    </section>
  )
}
