import { useCallback, useEffect, useState } from 'react'
import { Modal } from './Dialog.tsx'

export interface UnsavedChangesGuard {
  /** Use in place of `close` for Cancel, the close button, the backdrop and Escape. */
  requestClose: () => void
  /** True while the "discard your changes?" question is showing. */
  asking: boolean
  /** Close and lose the changes. */
  discard: () => void
  /** Go back to the form. */
  keep: () => void
}

/**
 * Stops a dialog with unsaved changes from closing by accident.
 * While `dirty` is false, `requestClose` simply closes. While it is true, it asks first.
 * Render `<UnsavedChangesPrompt guard={guard} />` next to the dialog to show the question.
 */
export function useUnsavedChangesGuard(
  dirty: boolean,
  close: () => void,
  { warnOnLeave = false }: { /** Also ask before the page itself is closed or reloaded. */ warnOnLeave?: boolean } = {},
): UnsavedChangesGuard {
  const [asking, setAsking] = useState(false)
  const requestClose = useCallback(() => {
    if (dirty) setAsking(true)
    else close()
  }, [dirty, close])
  const discard = useCallback(() => {
    setAsking(false)
    close()
  }, [close])
  const keep = useCallback(() => setAsking(false), [])
  useEffect(() => {
    if (!dirty || !warnOnLeave) return
    const h = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', h)
    return () => window.removeEventListener('beforeunload', h)
  }, [dirty, warnOnLeave])
  return { requestClose, asking, discard, keep }
}

/** The question a guarded dialog asks before it throws changes away. */
export function UnsavedChangesPrompt({
  guard,
  title = 'Discard your changes?',
  message = 'What you changed here has not been saved.',
}: {
  guard: UnsavedChangesGuard
  title?: string
  message?: string
}) {
  return (
    <Modal
      open={guard.asking}
      onClose={guard.keep}
      role="alertdialog"
      presentation="dialog"
      width={380}
      title={title}
      closeLabel="Keep editing"
      footer={
        <>
          <button type="button" className="btn ghost" onClick={guard.keep} data-autofocus="">
            Keep editing
          </button>
          <button type="button" className="btn danger" onClick={guard.discard}>
            Discard changes
          </button>
        </>
      }
    >
      <p className="text-[12.5px] leading-relaxed text-fg-2">{message}</p>
    </Modal>
  )
}
