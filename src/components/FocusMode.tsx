import { motion } from 'motion/react'
import { useEffect } from 'react'
import { formatDate, formatTime } from '../lib.ts'
import { useStore } from '../store.ts'
import { useLayer } from './ui.tsx'

/** Hides everything but the wallpaper and a large clock. Any click, or Escape, brings the dashboard back. */
export function FocusMode() {
  const profile = useStore((s) => s.profile)!
  const setUI = useStore((s) => s.setUI)
  const leave = () => setUI({ focusMode: false })
  // A layer like a dialog: the dashboard behind cannot be reached until this is left.
  const { rootRef } = useLayer<HTMLDivElement>(true, leave)
  const now = new Date()
  const { time, period } = formatTime(now, profile.settings.clock)
  useEffect(() => {
    const t = setInterval(() => useStore.setState({}), 15000)
    return () => clearInterval(t)
  }, [])
  return (
    <motion.div
      ref={rootRef}
      className="fixed inset-0 z-20 grid place-items-center"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
    >
      {/* The whole screen is the button. The clock is drawn over it, not inside it: a button named
          "Leave focus mode" whose visible text is the time cannot be found by someone who speaks to
          their device, and a screen reader would read the time out as the name of a button. */}
      <button
        type="button"
        data-autofocus=""
        // A ring around the whole screen would only show as four clipped corners.
        data-focus-ring="none"
        className="absolute inset-0 cursor-default"
        onClick={leave}
        aria-label="Leave focus mode"
      />
      <div className="pointer-events-none relative text-center">
        <div className="flex items-baseline justify-center gap-3">
          <span className="clock text-[min(19vw,168px)] font-extralight leading-none tracking-[-0.05em]">{time}</span>
          {period && <span className="text-[22px] font-medium uppercase tracking-widest text-mute">{period}</span>}
        </div>
        <div className="mt-4 text-[17px] text-fg-2">{formatDate(now, 'long')}</div>
        <div className="mt-10 text-[11.5px] text-faint">Click anywhere or press Esc to return</div>
      </div>
    </motion.div>
  )
}
