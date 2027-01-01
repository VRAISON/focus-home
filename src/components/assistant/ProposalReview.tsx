// Reviewing one draft layout made by an assistant: who made it, what it says, what would change,
// the layout now beside the layout proposed, and the decision. Nothing here is applied until the
// owner presses the button that says so.
//
// Everything an assistant wrote (the title, the reason) and everything from the dashboard (names of
// apps and groups) is shown as plain text. None of it is ever treated as markup.
import { ArrowRight, Bot, Check, Star, X } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { ApiError, api, type ProposalDetail, type ProposalGroup } from '../../api.ts'
import { AppIcon } from '../../icons/AppIcon.tsx'
import { useStore } from '../../store.ts'
import { Problem, when } from '../access/parts.tsx'
import { Modal, useIsNarrow } from '../ui.tsx'
import { afterLayoutsChanged, DraftState, UndoControl } from './parts.tsx'
import { useAssistant } from './state.ts'
import { assistantProblem, plural } from './text.ts'

type Mode = 'copy' | 'replace'

/** One side of the comparison: the groups of a layout with their apps, and a note beside what changes. */
function Side({
  heading,
  groups,
  noteFor,
  groupNote,
  onTakeOut,
  empty,
}: {
  heading: string
  groups: ProposalGroup[]
  /** A few words beside an app ("Moved from Media"), and whether to mark the row. */
  noteFor: (app: ProposalGroup['apps'][number]) => { text: string; mark: boolean } | null
  groupNote?: (title: string) => string
  /** Given while the owner is editing the draft: takes one app out. */
  onTakeOut?: (appId: string) => void
  empty: string
}) {
  const id = useId()
  return (
    <section aria-labelledby={id} className="min-w-0">
      <h4 id={id} className="eyebrow mb-1.5">
        {heading}
      </h4>
      {groups.length === 0 && <p className="text-[12.5px] text-fg-2">{empty}</p>}
      <div className="space-y-2">
        {groups.map((g) => (
          <div key={g.title} className="rounded-[12px] border border-line px-3 py-2" data-group={g.title}>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="min-w-0 break-words text-[12.5px] font-semibold">{g.title}</span>
              <span className="text-[11.5px] text-fg-2">{plural(g.apps.length, 'app')}</span>
              {groupNote?.(g.title) && <span className="state">{groupNote(g.title)}</span>}
            </div>
            <ul className="mt-1.5 space-y-1">
              {g.apps.map((a) => {
                const note = noteFor(a)
                return (
                  <li
                    key={a.id}
                    className={`flex items-center gap-2 rounded-[9px] px-1.5 py-1 ${note?.mark ? 'moved' : ''}`}
                    data-app={a.name}
                    data-moved={note?.mark ? '' : undefined}
                  >
                    <AppIcon app={{ name: a.name, icon: a.icon || undefined }} size={22} />
                    <span className="min-w-0 flex-1">
                      <span className="block break-words text-[12.5px] text-fg">
                        {a.name}
                        {a.favorite && (
                          <>
                            <Star size={11} className="ml-1 inline align-[-1px] text-mute" aria-hidden />
                            <span className="sr-only"> (favourite)</span>
                          </>
                        )}
                      </span>
                      {note && (
                        <span className="flex items-center gap-1 text-[11.5px] leading-snug text-fg-2">
                          {note.mark && <ArrowRight size={11} className="flex-none" aria-hidden />}
                          {note.text}
                        </span>
                      )}
                    </span>
                    {onTakeOut && (
                      <button
                        type="button"
                        className="btn ghost icon flex-none"
                        aria-label={`Take ${a.missing ? 'the missing app' : a.name} out of the draft`}
                        title="Take out of the draft"
                        onClick={() => onTakeOut(a.id)}
                      >
                        <X size={13} aria-hidden />
                      </button>
                    )}
                  </li>
                )
              })}
            </ul>
          </div>
        ))}
      </div>
    </section>
  )
}

function Review({ proposal, onChange }: { proposal: ProposalDetail; onChange: (p: ProposalDetail) => void }) {
  const narrow = useIsNarrow()
  const toast = useStore((s) => s.toast)
  const [mode, setMode] = useState<Mode>('copy')
  const [name, setName] = useState(proposal.title)
  const [side, setSide] = useState<'before' | 'after'>('after')
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const nameId = useId()
  const root = useRef<HTMLDivElement>(null)
  const was = useRef(proposal.status)
  // The button that was pressed is gone once the draft is decided: focus moves to what comes next.
  useEffect(() => {
    if (was.current === proposal.status) return
    was.current = proposal.status
    root.current?.querySelector<HTMLElement>('[data-next]')?.focus()
  }, [proposal.status])
  const formId = `review-${proposal.id}`
  const draft = proposal.status === 'draft'
  const base = proposal.baseLayout.name
  // Why Replace is missing while a copy is still possible. The server lists the reasons; an older
  // server does not, and then the one reason that can be told from here is a changed layout.
  const replaceReasons = proposal.replaceProblems ?? []
  const changedSince =
    replaceReasons.some((r) => r.code === 'conflict') || (!proposal.replaceProblems && proposal.baseLayout.changed)
  const onlyReplace = replaceReasons.filter(
    (r) => r.code !== 'conflict' && !proposal.problems.some((p) => p.code === r.code),
  )
  const diff = mode === 'replace' ? proposal.replaceDiff : proposal.diff
  const movedFrom = new Map(diff.appsMoved.map((m) => [m.id, m]))
  const leftOut = new Set(diff.appsLeftOut.map((a) => a.id))
  const newFavourite = new Set(diff.favoritesAdded.map((a) => a.id))
  const listed = proposal.after.flatMap((g) => g.apps)
  const missing = listed.filter((a) => a.missing)

  const act = async (fn: () => Promise<void>) => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (err) {
      setError(assistantProblem(err))
      // The draft may have moved on (decided elsewhere, expired): show it as it is now.
      if (err instanceof ApiError && err.status === 409)
        api
          .proposal(proposal.id)
          .then((r) => onChange(r.proposal))
          .catch(() => {})
    } finally {
      setBusy(false)
    }
  }

  const approve = (e: React.FormEvent) => {
    e.preventDefault()
    void act(async () => {
      const r = await api.approveProposal(
        proposal.id,
        mode === 'copy' ? { mode, name: name.trim() || proposal.title } : { mode },
      )
      await afterLayoutsChanged(r.proposal, r.profiles)
      onChange(r.proposal)
    })
  }
  const reject = () =>
    void act(async () => {
      onChange((await api.rejectProposal(proposal.id)).proposal)
      void useAssistant.getState().refresh()
      toast('Draft rejected. Nothing was changed.')
    })
  /** Takes apps out of the draft. Apps that no longer exist always go with them: they cannot be kept. */
  const takeOut = (ids: string[]) =>
    void act(async () => {
      const drop = new Set([...ids, ...missing.map((a) => a.id)])
      const groups = proposal.after
        .map((g) => ({ title: g.title, appIds: g.apps.filter((a) => !drop.has(a.id)).map((a) => a.id) }))
        .filter((g) => g.appIds.length > 0)
      if (groups.length === 0) {
        setError('A draft needs at least one app. Reject it instead.')
        return
      }
      const favorites = listed.filter((a) => a.favorite && !drop.has(a.id)).map((a) => a.id)
      onChange((await api.editProposal(proposal.id, { groups, favorites })).proposal)
    })

  const beforeSide = (
    <Side
      heading={`Now: “${base}”`}
      groups={proposal.before}
      empty="This layout no longer exists."
      noteFor={(a) => {
        const m = movedFrom.get(a.id)
        if (m) return { text: `Moves to “${m.to}”`, mark: true }
        if (leftOut.has(a.id))
          return { text: mode === 'copy' ? 'Not in the new layout' : 'Not in the draft: stays here', mark: false }
        return null
      }}
      groupNote={(title) => {
        const renamed = diff.groupsRenamed.find((r) => r.from === title)
        if (renamed) return `Renamed to “${renamed.to}”`
        return diff.groupsRemoved.includes(title) ? (mode === 'copy' ? 'Not carried over' : 'Removed: empty') : ''
      }}
    />
  )
  const afterSide = (
    <Side
      heading={mode === 'copy' ? 'Proposed: a new layout' : `Proposed: “${base}” rearranged`}
      groups={proposal.after}
      empty="The draft is empty."
      onTakeOut={draft && editing ? (id) => takeOut([id]) : undefined}
      noteFor={(a) => {
        if (a.missing) return { text: 'Removed or hidden since the draft was made', mark: false }
        const m = movedFrom.get(a.id)
        if (m) return { text: `Moved from “${m.from}”`, mark: true }
        if (newFavourite.has(a.id)) return { text: 'New favourite', mark: false }
        return null
      }}
      groupNote={(title) => {
        const renamed = diff.groupsRenamed.find((r) => r.to === title)
        if (renamed) return `Renamed from “${renamed.from}”`
        return diff.groupsAdded.includes(title) ? 'New group' : ''
      }}
    />
  )

  return (
    <div ref={root} className="roomy space-y-4" data-review={proposal.status}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-fg-2">
        <DraftState status={proposal.status} />
        <span>
          Proposed by the connection <span className="font-medium text-fg">“{proposal.createdBy.name}”</span>,{' '}
          {when(proposal.createdAt)}
          {draft && ` · expires ${when(proposal.expiresAt)}`}
          {proposal.editedByOwner && ' · edited by you'}
        </span>
      </div>

      <figure className="rounded-[12px] border border-line-2 bg-surface px-3 py-2.5" data-assistant-text="">
        <figcaption className="flex items-center gap-1.5 text-[11.5px] font-medium text-fg-2">
          <Bot size={13} aria-hidden />
          Written by the assistant, not by FOCUS Home
        </figcaption>
        <p className="mt-1.5 whitespace-pre-wrap break-words text-[14px] font-semibold text-fg">{proposal.title}</p>
        {proposal.note ? (
          <p className="mt-1 whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-fg-2">
            {proposal.note}
          </p>
        ) : (
          <p className="mt-1 text-[12.5px] text-fg-2">The assistant gave no reason.</p>
        )}
      </figure>

      {proposal.status === 'approved' && proposal.applied && (
        <div className="rounded-[12px] border border-line-2 p-3" data-approved="">
          <p className="flex items-start gap-2 text-[13px] font-medium text-fg">
            <Check size={15} className="mt-[2px] flex-none text-ok" aria-hidden />
            {proposal.applied.mode === 'copy'
              ? `A new layout was created from this draft. “${base}” was not changed.`
              : `“${base}” was rearranged from this draft.`}
          </p>
          <p className="mt-1 pl-[23px] text-[12.5px] leading-relaxed text-fg-2">
            {proposal.applied.mode === 'copy'
              ? 'The new layout is private: no household member and no assistant can see it until you share it. Undo deletes it.'
              : `Undo puts “${base}” back exactly as it was. It is refused once you change the layout again.`}
            {proposal.applied.mode === 'copy' &&
              !proposal.applied.layoutExists &&
              ' The layout has since been deleted.'}
          </p>
          <div className="mt-2.5 flex flex-wrap gap-2 pl-[23px]">
            {proposal.applied.layoutExists && (
              <button
                type="button"
                className="btn primary"
                data-autofocus=""
                data-next=""
                onClick={async () => {
                  const { switchProfile, setUI } = useStore.getState()
                  await switchProfile(proposal.applied!.layoutId)
                  setUI({ proposal: null, settings: null })
                }}
              >
                {proposal.applied.mode === 'copy' ? 'Open the new layout' : `Show “${base}”`}
              </button>
            )}
            {proposal.canUndo && <UndoControl proposal={proposal} onDone={onChange} />}
          </div>
        </div>
      )}
      {proposal.status === 'rejected' && <p className="access-note">You rejected this draft. Nothing was changed.</p>}
      {proposal.status === 'expired' && (
        <p className="access-note">
          This draft expired before it was decided, so it can no longer be approved. Nothing was changed. Ask the
          assistant for a new one.
        </p>
      )}
      {proposal.status === 'undone' && (
        <p className="access-note">This draft was approved and then undone. Everything is back as it was before.</p>
      )}

      <section aria-label="What would change">
        <h4 className="eyebrow mb-1.5">{draft ? 'What would change' : 'What the draft asked for'}</h4>
        <ul className="list-disc space-y-0.5 pl-5 text-[12.5px] leading-relaxed text-fg-2" data-summary="">
          {diff.summary.map((line) => (
            <li key={line} className="break-words">
              {line}
            </li>
          ))}
        </ul>
      </section>

      {draft &&
        proposal.problems.map((p) => (
          <Problem key={p.code + p.message}>
            <p>{p.message}</p>
            {p.code === 'apps_changed' && missing.length < listed.length && (
              <button type="button" className="btn mt-2" disabled={busy} onClick={() => takeOut([])}>
                Take {missing.length === 1 ? 'it' : 'them'} out of the draft
              </button>
            )}
          </Problem>
        ))}

      <div>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          {narrow ? (
            // biome-ignore lint/a11y/useSemanticElements: a fieldset cannot be laid out as this two-button row
            <div role="group" aria-label="Which layout to show" className="pick flex-1">
              <button type="button" aria-pressed={side === 'before'} onClick={() => setSide('before')}>
                Now
              </button>
              <button type="button" aria-pressed={side === 'after'} onClick={() => setSide('after')}>
                Proposed
              </button>
            </div>
          ) : (
            <span />
          )}
          {draft && (
            <button type="button" className="btn" aria-pressed={editing} onClick={() => setEditing((v) => !v)}>
              {editing ? 'Done editing' : 'Edit the draft'}
            </button>
          )}
        </div>
        {editing && (
          <p className="mb-2 text-[12px] leading-snug text-fg-2">
            Take out what you do not want in the proposed layout. A draft can only hold apps you already have.
          </p>
        )}
        {narrow ? (
          side === 'before' && !editing ? (
            beforeSide
          ) : (
            afterSide
          )
        ) : (
          <div className="grid grid-cols-2 gap-4">
            {beforeSide}
            {afterSide}
          </div>
        )}
        <p className="mt-2 flex items-center gap-1.5 text-[11.5px] text-fg-2">
          <span className="moved inline-flex h-4 w-6 flex-none rounded-[5px]" aria-hidden />
          Marked with an arrow: an app that changes group.
        </p>
      </div>

      {draft && (
        <form id={formId} onSubmit={approve} noValidate>
          <fieldset disabled={!proposal.canApprove}>
            <legend className="eyebrow mb-1.5">Your decision</legend>
            <div className="divide-y divide-line rounded-[12px] border border-line px-3">
              <div className="py-2">
                <label className="check-row !items-start">
                  <input
                    type="radio"
                    name={`${formId}-mode`}
                    className="mt-[3px]"
                    checked={mode === 'copy'}
                    onChange={() => setMode('copy')}
                  />
                  <span className="min-w-0">
                    <span className="block font-medium">Create as a new layout</span>
                    <span className="mt-0.5 block text-[11.5px] leading-snug text-fg-2">
                      “{base}” is not changed. The new layout is private until you share it.
                    </span>
                  </span>
                </label>
                {mode === 'copy' && (
                  <div className="mb-1 mt-1.5 pl-[25px]">
                    <label className="label" htmlFor={nameId}>
                      Name of the new layout
                    </label>
                    <input
                      id={nameId}
                      className="field"
                      value={name}
                      maxLength={80}
                      autoComplete="off"
                      onChange={(e) => setName(e.target.value)}
                    />
                  </div>
                )}
              </div>
              {proposal.canReplace && (
                <div className="py-2">
                  <label className="check-row !items-start">
                    <input
                      type="radio"
                      name={`${formId}-mode`}
                      className="mt-[3px]"
                      checked={mode === 'replace'}
                      onChange={() => setMode('replace')}
                    />
                    <span className="min-w-0">
                      <span className="block break-words font-medium">Replace “{base}”</span>
                      <span className="mt-0.5 block text-[11.5px] leading-snug text-fg-2">
                        Rearranges “{base}” itself into the groups shown under Proposed. Apps the draft does not mention
                        stay where they are. Nothing is deleted, and no link or check changes. You can undo it until you
                        change “{base}” again.
                      </span>
                    </span>
                  </label>
                </div>
              )}
            </div>
          </fieldset>
          {!proposal.canReplace && proposal.canApprove && (changedSince || onlyReplace.length > 0) && (
            <div className="mt-1.5 text-[11.5px] leading-snug text-fg-2" data-no-replace="">
              {changedSince && (
                <p>
                  “{base}” was changed after this draft was made, so replacing it is not offered. Creating a new layout
                  still works.
                </p>
              )}
              {onlyReplace.map((r) => (
                <p key={r.code}>
                  Replacing “{base}” is not offered: {r.message}
                </p>
              ))}
            </div>
          )}
        </form>
      )}

      {error && <Problem>{error}</Problem>}

      {!draft && (
        <div className="flex justify-end">
          <button
            type="button"
            className="btn"
            data-next={proposal.status === 'approved' && proposal.applied?.layoutExists ? undefined : ''}
            onClick={() => useStore.getState().setUI({ proposal: null })}
          >
            Close
          </button>
        </div>
      )}

      {draft && (
        // Kept in view under the scrolling content, like a dialog's own footer.
        <div className="sticky -bottom-4 -mx-5 flex flex-wrap items-center gap-2 border-t border-line bg-[var(--panel-solid)] px-5 py-3">
          <button type="button" className="btn danger mr-auto" disabled={busy} onClick={reject}>
            Reject
          </button>
          <button
            type="submit"
            form={formId}
            className="btn primary"
            disabled={busy || !proposal.canApprove}
            title={proposal.canApprove ? undefined : 'See the message above'}
          >
            {mode === 'copy' ? 'Create the new layout' : `Replace “${base}”`}
          </button>
        </div>
      )}
    </div>
  )
}

/** The dialog. It opens whenever `ui.proposal` holds the id of a draft. */
export function ProposalReview() {
  const id = useStore((s) => s.ui.proposal)
  const owner = useStore((s) => s.session.admin)
  const setUI = useStore((s) => s.setUI)
  const [proposal, setProposal] = useState<ProposalDetail | null>(null)
  const [error, setError] = useState('')
  const close = useCallback(() => setUI({ proposal: null }), [setUI])

  useEffect(() => {
    if (!id || !owner) return
    let stale = false
    setProposal(null)
    setError('')
    api
      .proposal(id)
      .then((r) => {
        if (!stale) setProposal(r.proposal)
      })
      .catch((err) => {
        if (!stale) setError(assistantProblem(err))
      })
    return () => {
      stale = true
    }
  }, [id, owner])

  return (
    <Modal
      open={!!id && owner}
      onClose={close}
      title="Review a draft layout"
      subtitle="Nothing changes until you decide."
      width={860}
    >
      {error && (
        <div className="roomy space-y-3">
          <Problem>{error}</Problem>
          <button type="button" className="btn" onClick={close} data-autofocus="">
            Close
          </button>
        </div>
      )}
      {!proposal && !error && (
        <p className="text-[12.5px] text-fg-2" role="status">
          Loading the draft…
        </p>
      )}
      {proposal && !error && <Review key={proposal.id} proposal={proposal} onChange={setProposal} />}
    </Modal>
  )
}
