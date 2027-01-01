// Layers: everything that opens above the page (dialogs, drawers, sheets, menus, a pending confirmation).
// One stack decides which layer is on top. Only the top layer answers Escape; the top dialog keeps keyboard
// focus inside itself, everything beneath it is made inert, and the page behind does not scroll.
import { type RefObject, useEffect, useRef } from 'react'

interface Layer {
  /** A dialog takes over the page; a menu or a pending confirmation only wants Escape first. */
  modal: boolean
  /** The outermost element of the layer, including its backdrop. */
  root(): HTMLElement | null
  /** The element that holds the content, focused when nothing inside asks for focus. */
  panel(): HTMLElement | null
  close(): void
}

const stack: Layer[] = []

/** Mark the page behind the layers with this attribute; it becomes inert while a dialog is open. */
export const BACKGROUND_ATTR = 'data-app-background'
/** Mark a region that must stay usable while a dialog is open (the corner message with its Undo button). */
export const ALLOW_ATTR = 'data-layer-allow'
/** Mark the element inside a layer that should receive focus when it opens. */
export const AUTOFOCUS_ATTR = 'data-autofocus'

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'summary',
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

/** Everything inside `el` that Tab can reach, in document order. */
export function focusableIn(el: HTMLElement | null | undefined): HTMLElement[] {
  if (!el) return []
  return [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (n) => n.tabIndex >= 0 && n.getClientRects().length > 0 && !n.closest('[inert]') && !isUnpickedRadio(n),
  )
}

/** Tab stops once in a group of radio buttons: on the chosen one, or the first when none is chosen. */
function isUnpickedRadio(n: HTMLElement): boolean {
  if (!(n instanceof HTMLInputElement) || n.type !== 'radio' || !n.name || n.checked) return false
  const group = [
    ...(n.form ?? document).querySelectorAll<HTMLInputElement>(`input[type="radio"][name="${CSS.escape(n.name)}"]`),
  ]
  return group.some((r) => r.checked) || group[0] !== n
}

function topModal(): Layer | undefined {
  for (let i = stack.length - 1; i >= 0; i--) if (stack[i].modal) return stack[i]
  return undefined
}

function allowedRegions(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(`[${ALLOW_ATTR}]`)]
}

/** Where Tab may go while `layer` is the top dialog. */
function reachable(layer: Layer): HTMLElement[] {
  return [...focusableIn(layer.root()), ...allowedRegions().flatMap(focusableIn)]
}

function isInside(layer: Layer, node: Node | null): boolean {
  if (!node) return false
  if (layer.root()?.contains(node)) return true
  // A layer opened from inside this one (a menu, a confirmation) still counts as inside.
  const above = stack.slice(stack.indexOf(layer) + 1)
  return above.some((l) => l.root()?.contains(node)) || allowedRegions().some((r) => r.contains(node))
}

let lockedOverflow: string | null = null
let lockedPadding: string | null = null

/** Applies the stack to the page: inert beneath the top dialog, and no scrolling of the page behind one. */
function sync() {
  const top = topModal()
  const topIndex = top ? stack.indexOf(top) : -1
  stack.forEach((l, i) => {
    const el = l.root()
    if (el) el.inert = i < topIndex
  })
  for (const el of document.querySelectorAll<HTMLElement>(`[${BACKGROUND_ATTR}]`)) el.inert = !!top

  const html = document.documentElement
  if (top && lockedOverflow === null) {
    // Keep the room the scrollbar took, so the page does not shift sideways when it goes.
    const bar = window.innerWidth - html.clientWidth
    lockedOverflow = html.style.overflow
    lockedPadding = html.style.paddingRight
    html.style.overflow = 'hidden'
    if (bar > 0) html.style.paddingRight = `${bar}px`
  } else if (!top && lockedOverflow !== null) {
    html.style.overflow = lockedOverflow
    html.style.paddingRight = lockedPadding ?? ''
    lockedOverflow = lockedPadding = null
  }
}

function onKeyDown(e: KeyboardEvent) {
  const top = stack[stack.length - 1]
  if (!top) return
  if (e.key === 'Escape') {
    if (e.isComposing) return
    // Only the top layer closes; nothing beneath it, and nothing on the page, hears this Escape.
    e.stopPropagation()
    top.close()
    return
  }
  const dialog = topModal()
  if (e.key !== 'Tab' || !dialog) return
  const nodes = reachable(dialog)
  const panel = dialog.panel()
  if (nodes.length === 0) {
    e.preventDefault()
    panel?.focus()
    return
  }
  const active = document.activeElement as HTMLElement | null
  const at = active ? nodes.indexOf(active) : -1
  // Tab is walked by hand so that the order is the same everywhere and wraps at both ends.
  const step = e.shiftKey ? -1 : 1
  let next: HTMLElement
  if (at >= 0) next = nodes[(at + step + nodes.length) % nodes.length]
  else if (active === panel || !isInside(dialog, active)) next = step > 0 ? nodes[0] : nodes[nodes.length - 1]
  else return // Focus is on something inside that Tab does not stop at: let the browser move on from there.
  e.preventDefault()
  next.focus()
}

/** A safety net for browsers without `inert`: focus that lands beneath the top dialog is brought back. */
function onFocusIn(e: FocusEvent) {
  const dialog = topModal()
  if (!dialog || isInside(dialog, e.target as Node)) return
  ;(focusableIn(dialog.root())[0] ?? dialog.panel())?.focus()
}

/** Set on the outermost element of a layer once it has closed (it may stay on screen while it fades out). */
const CLOSED_ATTR = 'data-layer-closed'
const openers = new WeakMap<Element, Element | null>()

/**
 * Where focus should go back to. When the element that opened a layer sits in a layer that has closed too
 * (a question asked from a dialog, both now gone), the trail is followed back to something still there.
 */
function liveOpener(el: Element | null): HTMLElement | null {
  let at = el
  for (let hops = 0; hops < 8 && at; hops++) {
    const closed = at.closest(`[${CLOSED_ATTR}]`)
    if (!closed) break
    at = openers.get(closed) ?? null
  }
  return at instanceof HTMLElement && at !== document.body && at.isConnected ? at : null
}

let listening = false
function listen() {
  if (listening) return
  listening = true
  window.addEventListener('keydown', onKeyDown, true)
  document.addEventListener('focusin', onFocusIn)
}

export interface LayerOptions {
  /** A dialog (default) traps focus, makes the rest inert and locks scrolling. A non-modal layer only takes Escape. */
  modal?: boolean
  /** Move focus into the layer when it opens (default true). */
  focusOnOpen?: boolean
  /** Give focus back to whatever had it when the layer opened (default true). */
  restoreFocus?: boolean
  /** Called when the backdrop is clicked; defaults to `onClose`. */
  onBackdrop?: () => void
}

export interface LayerRefs<R extends HTMLElement, P extends HTMLElement> {
  /** Put on the outermost element of the layer. */
  rootRef: RefObject<R | null>
  /** Put on the element that holds the content (give it `tabIndex={-1}`). Optional: defaults to the root. */
  panelRef: RefObject<P | null>
  /** Put on the backdrop, if there is one: a click on it closes the layer. */
  backdropRef: RefObject<HTMLDivElement | null>
}

/**
 * Registers a layer while `open` is true.
 * Escape reaches only the top layer. For a dialog, focus moves in (to `[data-autofocus]`, else the panel),
 * stays in, and returns to the opener on close.
 */
export function useLayer<R extends HTMLElement = HTMLDivElement, P extends HTMLElement = HTMLDivElement>(
  open: boolean,
  onClose: () => void,
  { modal = true, focusOnOpen = true, restoreFocus = true, onBackdrop }: LayerOptions = {},
): LayerRefs<R, P> {
  const rootRef = useRef<R>(null)
  const panelRef = useRef<P>(null)
  const backdropRef = useRef<HTMLDivElement>(null)
  const handlers = useRef({ onClose, onBackdrop })
  useEffect(() => {
    handlers.current = { onClose, onBackdrop }
  })

  useEffect(() => {
    if (!open) return
    listen()
    const opener = document.activeElement
    const layer: Layer = {
      modal,
      root: () => rootRef.current,
      panel: () => panelRef.current ?? rootRef.current,
      close: () => handlers.current.onClose(),
    }
    stack.push(layer)
    rootRef.current?.removeAttribute(CLOSED_ATTR)
    sync()

    const panel = layer.panel()
    if (focusOnOpen && panel && !panel.contains(document.activeElement)) {
      const wanted = panel.querySelector<HTMLElement>(`[${AUTOFOCUS_ATTR}]`)
      ;(wanted ?? panel).focus({ preventScroll: true })
    }

    // The backdrop is a pointer shortcut only; the keyboard has Escape and the close button.
    const backdrop = backdropRef.current
    const click = () => (handlers.current.onBackdrop ?? handlers.current.onClose)()
    backdrop?.addEventListener('click', click)

    return () => {
      backdrop?.removeEventListener('click', click)
      const i = stack.indexOf(layer)
      if (i >= 0) stack.splice(i, 1)
      const root = rootRef.current
      if (root) {
        root.inert = false
        root.setAttribute(CLOSED_ATTR, '')
        openers.set(root, opener)
      }
      sync()
      if (!restoreFocus) return
      // Give focus back only if it is still in a layer that has closed (or nowhere); never pull it from where the user went.
      const active = document.activeElement
      if (active && active !== document.body && !active.closest(`[${CLOSED_ATTR}]`)) return
      liveOpener(opener)?.focus({ preventScroll: true })
    }
  }, [open, modal, focusOnOpen, restoreFocus])

  return { rootRef, panelRef, backdropRef }
}

/** True while any dialog, drawer or sheet is open. For shortcuts that should wait until the page is back. */
export function dialogOpen(): boolean {
  return !!topModal()
}
