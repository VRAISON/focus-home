// Pieces shared by the list of drafts and the review of one: the state label, and undo.
import { Ban, Check, Clock, Undo2 } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ProfileSummary } from '../../../shared/types.ts'
import { ApiError, api, type ProposalDetail, type ProposalStatus, type ProposalSummary } from '../../api.ts'
import { useStore } from '../../store.ts'
import { Problem } from '../access/parts.tsx'
import { useAssistant } from './state.ts'
import { assistantProblem } from './text.ts'

/** The state of a draft in words, with an icon: never by colour alone. */
export function DraftState({ status }: { status: ProposalStatus }) {
  switch (status) {
    case 'draft':
      return (
        <span className="state warn">
          <Clock size={11} aria-hidden />
          Waiting for you
        </span>
      )
    case 'approved':
      return (
        <span className="state ok">
          <Check size={11} aria-hidden />
          Approved
        </span>
      )
    case 'rejected':
      return (
        <span className="state off">
          <Ban size={11} aria-hidden />
          Rejected
        </span>
      )
    case 'expired':
      return (
        <span className="state off">
          <Clock size={11} aria-hidden />
          Expired
        </span>
      )
    default:
      return (
        <span className="state off">
          <Undo2 size={11} aria-hidden />
          Undone
        </span>
      )
  }
}

/** Brings the dashboard in line after a draft was applied or undone. */
export async function afterLayoutsChanged(proposal: ProposalSummary, profiles: ProfileSummary[]) {
  const { setProfiles, profile, switchProfile, load } = useStore.getState()
  setProfiles(profiles)
  void useAssistant.getState().refresh()
  if (!profile) return
  if (!profiles.some((p) => p.id === profile.id))
    await switchProfile(profiles.find((p) => p.isDefault)?.id ?? profiles[0].id)
  else if (proposal.applied?.layoutId === profile.id) await load(profile.id)
}

/**
 * Undo for an approved draft. A new layout that was edited since is only deleted after a second,
 * explicit answer, because undo would throw those edits away.
 */
export function UndoControl({
  proposal,
  onDone,
  className = 'btn',
}: {
  proposal: ProposalSummary
  onDone: (p: ProposalDetail) => void
  className?: string
}) {
  const toast = useStore((s) => s.toast)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [asking, setAsking] = useState(false)
  const copy = proposal.applied?.mode === 'copy'

  const run = async (force: boolean) => {
    setBusy(true)
    setError('')
    try {
      const r = await api.undoProposal(proposal.id, force)
      setAsking(false)
      await afterLayoutsChanged(proposal, r.profiles)
      toast(
        copy
          ? `Undone. The layout made from “${proposal.title}” was deleted.`
          : `Undone. “${proposal.baseLayout.name}” is back as it was.`,
      )
      onDone(r.proposal)
    } catch (err) {
      if (err instanceof ApiError && err.code === 'changed_since' && copy && !force) setAsking(true)
      else setError(assistantProblem(err))
    } finally {
      setBusy(false)
    }
  }

  if (asking)
    return (
      // biome-ignore lint/a11y/useSemanticElements: a fieldset would bring its own border and legend layout
      <div className="basis-full rounded-[12px] border border-line-2 p-3" role="group" aria-label="Undo">
        <p className="text-[12.5px] leading-relaxed text-fg" role="alert">
          The new layout was changed after it was created. Undo deletes it together with those changes. This cannot be
          taken back.
        </p>
        <div className="mt-2.5 flex flex-wrap gap-2">
          <button type="button" className="btn" onClick={() => setAsking(false)} disabled={busy}>
            Keep the layout
          </button>
          <button type="button" className="btn danger" onClick={() => void run(true)} disabled={busy}>
            Delete it anyway
          </button>
        </div>
      </div>
    )
  return (
    <>
      <button
        type="button"
        className={className}
        disabled={busy}
        onClick={() => {
          // Known before asking the server: the copy was edited, so undo needs the second answer.
          if (copy && proposal.applied?.changedSince) setAsking(true)
          else void run(false)
        }}
      >
        <Undo2 size={13} aria-hidden />
        Undo
      </button>
      {error && (
        <div className="basis-full">
          <Problem>{error}</Problem>
        </div>
      )}
    </>
  )
}

/**
 * Renders a dialog beside the page instead of inside whatever opened it. A dialog opened from the
 * settings drawer must not sit inside the drawer: everything beneath the top dialog is made inert,
 * and that would include the dialog itself.
 */
export function Outside({ children }: { children: ReactNode }) {
  return createPortal(children, document.body)
}
