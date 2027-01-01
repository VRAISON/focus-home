// The full name, address and state of a card, shown beside it while it has keyboard focus.
// A long name is cut to two lines and a long address to one; a mouse gets the whole text from the
// card's tooltip, and this gives the same to someone moving with the Tab key. On a touch screen the
// card's menu (a long press, or its own button) shows the same lines.
import { type FocusEvent, useLayoutEffect, useRef, useState } from 'react'
import { create } from 'zustand'

interface Tip {
  id: string
  name: string
  host: string
  state: string
  /** The card's box in the window. */
  rect: { left: number; top: number; bottom: number; width: number }
}

const useTip = create<{ tip: Tip | null }>(() => ({ tip: null }))

export const TIP_ID = 'card-tip'

/** True when any part of the card marked `data-clip` is showing less than its whole text. */
function clipped(card: HTMLElement): boolean {
  for (const el of card.querySelectorAll<HTMLElement>('[data-clip]'))
    if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1) return true
  return false
}

/** Handlers for the focusable part of a card. The tip appears only for keyboard focus, and only when something is cut. */
export function cardTipHandlers(info: { id: string; name: string; host: string; state: string }) {
  return {
    onFocus(e: FocusEvent<HTMLElement>) {
      const target = e.currentTarget
      if (!target.matches(':focus-visible')) return
      const card = target.closest<HTMLElement>('.card') ?? target
      if (!clipped(card)) return
      const r = card.getBoundingClientRect()
      useTip.setState({ tip: { ...info, rect: { left: r.left, top: r.top, bottom: r.bottom, width: r.width } } })
    },
    onBlur() {
      if (useTip.getState().tip) useTip.setState({ tip: null })
    },
  }
}

/** Is the tip showing for this card? Used to tie the card to the tip for a screen reader. */
export const useTipFor = (id: string) => useTip((s) => s.tip?.id === id)

export function CardTip() {
  const tip = useTip((s) => s.tip)
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    if (!tip || !ref.current) return setPos(null)
    const box = ref.current.getBoundingClientRect()
    const left = Math.max(8, Math.min(tip.rect.left, window.innerWidth - box.width - 8))
    // Under the card when there is room, above it when there is not.
    const under = tip.rect.bottom + 6
    const top = under + box.height > window.innerHeight - 8 ? Math.max(8, tip.rect.top - box.height - 6) : under
    setPos({ left, top })
    const hide = () => useTip.setState({ tip: null })
    window.addEventListener('scroll', hide, true)
    window.addEventListener('resize', hide)
    return () => {
      window.removeEventListener('scroll', hide, true)
      window.removeEventListener('resize', hide)
    }
  }, [tip])
  if (!tip) return null
  return (
    <div
      ref={ref}
      id={TIP_ID}
      role="tooltip"
      className="pop pointer-events-none fixed z-[45] max-w-[min(420px,calc(100vw-16px))] rounded-[10px] px-3 py-2 text-[12px] leading-snug"
      style={{ left: pos?.left ?? 0, top: pos?.top ?? 0, visibility: pos ? 'visible' : 'hidden' }}
    >
      <div className="font-semibold text-fg [overflow-wrap:anywhere]">{tip.name}</div>
      {tip.host && <div className="mono-line mt-0.5 text-fg-2">{tip.host}</div>}
      <div className="mt-1 text-mute">{tip.state}</div>
    </div>
  )
}
