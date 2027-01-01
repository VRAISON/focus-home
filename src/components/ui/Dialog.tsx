// Dialogs, sheets and drawers. All of them keep keyboard focus inside while open, give it back to whatever
// opened them, close on Escape (top one only), are named by their title, and stop the page behind from scrolling.

import { X } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { type CSSProperties, type ReactNode, useId } from 'react'
import { useIsNarrow } from './hooks.ts'
import { useLayer } from './layers.ts'

const EASE = [0.2, 0.8, 0.2, 1] as const

export interface ModalProps {
  open: boolean
  /** Called for Escape, the close button and a click on the backdrop. */
  onClose: () => void
  title: string
  subtitle?: string
  children: ReactNode
  /** Buttons kept in view under the scrolling content. */
  footer?: ReactNode
  /** Widest the dialog gets on a wide screen, in pixels. */
  width?: number
  /**
   * `auto` (default) is a centred dialog that becomes a bottom sheet on a narrow screen;
   * `dialog` and `sheet` fix one or the other.
   */
  presentation?: 'auto' | 'dialog' | 'sheet'
  /** `alertdialog` for a question that must be answered before carrying on. */
  role?: 'dialog' | 'alertdialog'
  /** What the close button is called for a screen reader. */
  closeLabel?: string
}

export function Modal({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
  width = 560,
  presentation = 'auto',
  role = 'dialog',
  closeLabel = 'Close',
}: ModalProps) {
  const { rootRef, panelRef, backdropRef } = useLayer(open, onClose)
  const titleId = useId()
  const subtitleId = useId()
  const narrow = useIsNarrow()
  const sheet = presentation === 'sheet' || (presentation === 'auto' && narrow)
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          ref={rootRef}
          className={`dialog-host ${presentation}`}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15 }}
        >
          <div ref={backdropRef} className="absolute inset-0 bg-black/45 backdrop-blur-[3px]" />
          <motion.div
            ref={panelRef}
            role={role}
            aria-modal="true"
            aria-labelledby={titleId}
            aria-describedby={subtitle ? subtitleId : undefined}
            tabIndex={-1}
            className={`pop dialog-panel ${presentation}`}
            style={{ '--dialog-w': `${width}px` } as CSSProperties}
            initial={sheet ? { y: '100%' } : { opacity: 0, scale: 0.97, y: 8 }}
            animate={sheet ? { y: 0 } : { opacity: 1, scale: 1, y: 0 }}
            exit={sheet ? { y: '100%' } : { opacity: 0, scale: 0.98, y: 4 }}
            transition={sheet ? { duration: 0.24, ease: EASE } : { duration: 0.18, ease: EASE }}
          >
            <div className="flex items-start justify-between gap-4 border-b border-line px-5 py-4">
              <div className="min-w-0">
                <h2 id={titleId} className="text-[15px] font-semibold tracking-tight">
                  {title}
                </h2>
                {subtitle && (
                  <p id={subtitleId} className="mt-0.5 text-[12px] text-mute">
                    {subtitle}
                  </p>
                )}
              </div>
              <button
                type="button"
                className="btn ghost icon -mr-1.5 -mt-1 [@media(max-width:639.98px),(pointer:coarse)]:!min-h-[44px] [@media(max-width:639.98px),(pointer:coarse)]:!min-w-[44px]"
                onClick={onClose}
                aria-label={closeLabel}
              >
                <X size={15} />
              </button>
            </div>
            <div className="scroll min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
            {footer && (
              <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

/** A dialog that always rises from the bottom edge, whatever the width of the screen. */
export function BottomSheet(props: Omit<ModalProps, 'presentation'>) {
  return <Modal {...props} presentation="sheet" />
}

export interface DrawerProps {
  open: boolean
  onClose: () => void
  /** Shown in the drawer's own header, with a close button, and used as its name. */
  title: string
  closeLabel?: string
  children: ReactNode
  width?: number
}

/** A panel that slides in from the right edge and stays beside the page. */
export function Drawer({ open, onClose, title, closeLabel = 'Close', children, width = 520 }: DrawerProps) {
  const { rootRef, panelRef, backdropRef } = useLayer(open, onClose)
  const titleId = useId()
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          ref={rootRef}
          className="fixed inset-0 z-40"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15 }}
        >
          <div ref={backdropRef} className="absolute inset-0 bg-black/35 backdrop-blur-[2px]" />
          <motion.div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            tabIndex={-1}
            className="pop absolute bottom-2 right-2 top-2 flex w-[calc(100%-16px)] flex-col overflow-hidden rounded-[18px]"
            style={{ maxWidth: width }}
            initial={{ x: 28, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: 20, opacity: 0 }}
            transition={{ duration: 0.22, ease: EASE }}
          >
            <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
              <h2 id={titleId} className="text-[15px] font-semibold tracking-tight">
                {title}
              </h2>
              <button
                type="button"
                className="btn ghost icon [@media(max-width:639.98px),(pointer:coarse)]:!min-h-[44px] [@media(max-width:639.98px),(pointer:coarse)]:!min-w-[44px]"
                onClick={onClose}
                aria-label={closeLabel}
              >
                <X size={15} />
              </button>
            </div>
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
