import { useLayoutEffect, useState } from 'react'

export interface EvenColumnOptions {
  /** The narrowest a tile may be, in pixels. */
  min: number
  /** The space between tiles, in pixels. */
  gap: number
  /** The widest a tile should grow. With fewer tiles than fill a row at this width, the row is left
   *  short and aligned to the start on purpose, instead of stretching a few tiles across the page. */
  max?: number
}

/**
 * How many columns to use so that `units` tiles fill their rows evenly in `width` pixels.
 * As many as fit in one row when they all fit; otherwise the fewest rows that hold them, with the
 * tiles shared out so that no row is left with one or two stragglers (14 tiles where 11 fit become
 * 7 + 7, not 11 + 3).
 */
export function evenColumns(units: number, width: number, { min, gap, max }: EvenColumnOptions): number {
  if (units <= 0 || width <= 0) return 1
  const fit = Math.max(1, Math.floor((width + gap) / (min + gap)))
  if (units <= fit) {
    const atMax = max ? Math.ceil((width + gap) / (max + gap)) : 1
    return Math.min(fit, Math.max(units, atMax))
  }
  const rows = Math.ceil(units / fit)
  return Math.ceil(units / rows)
}

/**
 * Measures an element and returns the column count for `units` tiles. Put the ref on the grid and set
 * its `--cols` (see `.even-grid` in styles.css).
 */
export function useEvenColumns<T extends HTMLElement>(units: number, options: EvenColumnOptions) {
  // A callback ref, so a grid that appears later (an expanded section) is measured when it does.
  const [el, ref] = useState<T | null>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    if (!el) return
    setWidth(el.clientWidth)
    const observer = new ResizeObserver((entries) => {
      const w = Math.round(entries[0].contentRect.width)
      setWidth((old) => (Math.abs(old - w) >= 1 ? w : old))
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [el])
  const { min, gap, max } = options
  // Before the first measurement the window's own width is the best guess, so the first drawing is close.
  const cols = evenColumns(units, width || (typeof window === 'undefined' ? 0 : window.innerWidth - 32), {
    min,
    gap,
    max,
  })
  return { ref, cols }
}
