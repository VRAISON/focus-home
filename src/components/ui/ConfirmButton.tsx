import { type ReactNode, useEffect, useRef, useState } from 'react'
import { useLayer } from './layers.ts'

export interface ConfirmButtonProps {
  /** Runs on the second press. */
  onConfirm: () => void
  /** What the button shows at rest (often just an icon). */
  children: ReactNode
  /** What it shows while asking, for example "Delete for good". */
  confirmLabel: ReactNode
  /** Its name for a screen reader at rest, when `children` is only an icon. */
  label?: string
  title?: string
  className?: string
  /** Classes while asking; defaults to a red outlined button. */
  confirmClassName?: string
  disabled?: boolean
}

/**
 * A button for something that cannot be undone. The first press turns it into the confirmation;
 * the second press does it. Escape, or moving away, puts it back.
 */
export function ConfirmButton({
  onConfirm,
  children,
  confirmLabel,
  label,
  title,
  className = 'btn ghost danger',
  confirmClassName = 'btn danger !border-[color-mix(in_oklch,var(--bad)_45%,transparent)] !text-bad',
  disabled,
}: ConfirmButtonProps) {
  const [asking, setAsking] = useState(false)
  const ref = useRef<HTMLButtonElement>(null)
  // Safari takes focus away from a button the moment it is pressed with a mouse. Without this, pressing
  // the question itself would count as "moving away" and withdraw it before the press could confirm.
  const pressing = useRef(false)
  // While asking, Escape withdraws the question and goes no further (the dialog around it stays open).
  useLayer(asking, () => setAsking(false), { modal: false, focusOnOpen: false, restoreFocus: false })
  useEffect(() => {
    // Some browsers do not focus a button on click; the question must hold focus so that leaving it cancels.
    if (asking) ref.current?.focus()
  }, [asking])
  return (
    <button
      ref={ref}
      type="button"
      className={asking ? confirmClassName : className}
      aria-label={asking ? undefined : label}
      title={asking ? undefined : title}
      disabled={disabled}
      onPointerDown={() => {
        pressing.current = true
      }}
      onPointerLeave={() => {
        if (!pressing.current) return
        pressing.current = false
        if (document.activeElement !== ref.current) setAsking(false)
      }}
      onBlur={() => {
        if (!pressing.current) setAsking(false)
      }}
      onClick={() => {
        pressing.current = false
        if (!asking) setAsking(true)
        else {
          setAsking(false)
          onConfirm()
        }
      }}
    >
      {asking ? confirmLabel : children}
    </button>
  )
}
