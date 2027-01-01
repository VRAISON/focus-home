import { AlertTriangle, Check, Loader, Plus, Redo2, Undo2 } from 'lucide-react'
import { useStore } from '../store.ts'

/** Whether the last change has reached the server, in words and with a way out when it has not. */
export function SaveState() {
  const saving = useStore((s) => s.saving)
  const flush = useStore((s) => s.flush)
  const text =
    saving === 'pending'
      ? 'Saving…'
      : saving === 'error'
        ? 'Could not save'
        : saving === 'conflict'
          ? 'Not saved: changed somewhere else'
          : 'Saved'
  const bad = saving === 'error' || saving === 'conflict'
  return (
    <span className="flex items-center gap-1.5">
      <span
        role="status"
        data-save-state={saving}
        className={`flex items-center gap-1.5 text-[12px] ${bad ? 'font-medium text-[var(--bad-ink,var(--bad))]' : 'text-fg-2'}`}
      >
        {saving === 'pending' ? (
          <Loader size={13} className="animate-spin motion-reduce:animate-none" aria-hidden />
        ) : bad ? (
          <AlertTriangle size={13} aria-hidden />
        ) : (
          <Check size={13} aria-hidden />
        )}
        {text}
      </span>
      {saving === 'error' && (
        <button type="button" className="btn !h-7" onClick={() => void flush()}>
          Retry
        </button>
      )}
    </span>
  )
}

/** The strip shown while the layout is being edited: what is saved, Undo and Redo, and the way out. */
export function EditBar() {
  const history = useStore((s) => s.history)
  const { undo, redo, setUI } = useStore()
  const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
  const mod = mac ? '⌘' : 'Ctrl+'
  return (
    // biome-ignore lint/a11y/useSemanticElements: a named strip of editing tools; a fieldset would bring its own layout
    <div
      role="group"
      aria-label="Editing tools"
      className="roomy pop z-20 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[14px] px-3 py-2 sm:sticky sm:top-2"
    >
      <span className="eyebrow !text-fg-2">Editing</span>
      <span className="max-sm:flex-1">
        <SaveState />
      </span>
      <span className="flex flex-wrap items-center gap-1.5 max-sm:order-3 max-sm:w-full sm:flex-1 sm:justify-end">
        <button
          type="button"
          className="btn ghost !h-7 gap-1.5"
          disabled={!history.undo}
          onClick={() => undo()}
          title={history.undo ? `Undo: ${history.undo} (${mod}Z)` : 'Nothing to undo'}
        >
          <Undo2 size={13} aria-hidden />
          Undo
          {history.undo && <span className="sr-only">: {history.undo}</span>}
        </button>
        <button
          type="button"
          className="btn ghost !h-7 gap-1.5"
          disabled={!history.redo}
          onClick={() => redo()}
          title={history.redo ? `Redo: ${history.redo} (${mac ? '⇧⌘Z' : 'Ctrl+Shift+Z'})` : 'Nothing to redo'}
        >
          <Redo2 size={13} aria-hidden />
          Redo
          {history.redo && <span className="sr-only">: {history.redo}</span>}
        </button>
        <button type="button" className="btn !h-7 gap-1.5" onClick={() => setUI({ editor: {} })}>
          <Plus size={13} aria-hidden />
          Add application
        </button>
      </span>
      <button type="button" className="btn primary !h-7 max-sm:order-2" onClick={() => setUI({ edit: false })}>
        Done
      </button>
      <p className="hidden w-full text-[11.5px] leading-snug text-mute sm:block">
        Drag a card to move it, or use its handle from the keyboard: Space to pick it up, the arrow keys to move, Space
        to drop. Click a card to change it.
      </p>
    </div>
  )
}
