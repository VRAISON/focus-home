import { useEffect, useRef, useSyncExternalStore } from 'react'
import { useStore } from '../../store.ts'

/** Follows a CSS media query, for the few choices that cannot be made in CSS alone. */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (notify) => {
      const m = window.matchMedia(query)
      m.addEventListener('change', notify)
      return () => m.removeEventListener('change', notify)
    },
    () => window.matchMedia(query).matches,
    () => false,
  )
}

/** Below this width a dialog is shown as a sheet that rises from the bottom edge. Keep in step with styles.css. */
export const NARROW = '(max-width: 639.98px)'
export const useIsNarrow = () => useMediaQuery(NARROW)

/** Whether movement should be kept to a minimum: the layout's Motion setting, or the device's when that is Auto. */
export function useReducedMotion(): boolean {
  const setting = useStore((s) => s.profile?.settings.motion ?? 'auto')
  const device = useMediaQuery('(prefers-reduced-motion: reduce)')
  return setting === 'reduced' || (setting === 'auto' && device)
}

/** Closes something when a click lands outside it. */
export function useOutside<T extends HTMLElement>(onOutside: () => void, active = true) {
  const ref = useRef<T>(null)
  useEffect(() => {
    if (!active) return
    const h = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onOutside()
    }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [onOutside, active])
  return ref
}
