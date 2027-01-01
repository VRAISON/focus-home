import { WifiOff } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useStore } from '../store.ts'

/**
 * The short messages at the bottom of the screen. Both are polite live regions: a screen reader reads a new
 * message when it has finished what it was saying. The regions are always present so that a message is
 * announced when it arrives, and they stay usable while a dialog is open.
 */
export function Toasts() {
  const offline = useStore((s) => s.offline)
  const toast = useStore((s) => s.ui.toast)
  const setUI = useStore((s) => s.setUI)
  return (
    <>
      <div aria-live="polite" aria-atomic="true">
        <AnimatePresence>
          {offline && (
            <motion.div
              className="pop fixed bottom-4 left-1/2 z-[70] flex -translate-x-1/2 items-center gap-2 rounded-full px-3.5 py-2 text-[12px] text-fg-2"
              initial={{ y: 20, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: 20, opacity: 0 }}
            >
              <WifiOff size={13} className="text-warn" aria-hidden />
              Server unreachable. Showing the saved launcher; links still work.
            </motion.div>
          )}
        </AnimatePresence>
      </div>
      <div aria-live="polite" aria-atomic="true" data-layer-allow="">
        <AnimatePresence>
          {toast && (
            <motion.div
              key={toast.text}
              className="pop fixed bottom-4 right-4 z-[70] flex max-w-sm items-center gap-3 rounded-[12px] px-3.5 py-2.5 text-[12.5px]"
              initial={{ y: 12, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: 8, opacity: 0 }}
            >
              <span className={toast.kind === 'error' ? 'text-bad' : 'text-fg-2'}>{toast.text}</span>
              {toast.action && (
                <button
                  type="button"
                  className="btn !h-6 flex-none"
                  onClick={() => {
                    // This message goes first: the action may show one of its own ("Undone: …", with Redo).
                    const run = toast.action?.run
                    setUI({ toast: null })
                    run?.()
                  }}
                >
                  {toast.action.label}
                </button>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </>
  )
}
