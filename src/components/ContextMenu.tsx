import {
  Activity,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  Copy,
  ExternalLink,
  EyeOff,
  FolderInput,
  Pencil,
  SquareArrowOutUpRight,
  Star,
  StarOff,
  Trash2,
} from 'lucide-react'
import { type KeyboardEvent, type ReactNode, useEffect, useLayoutEffect, useState } from 'react'
import { create } from 'zustand'
import type { AppEntry } from '../../shared/types.ts'
import { canMoveApp, moveApp, moveAppToGroup } from '../editing.ts'
import { recordLaunch } from '../lib.ts'
import { useStore } from '../store.ts'
import { useHealthUI } from './health/state.ts'
import { useLayer } from './ui.tsx'

interface MenuState {
  app: AppEntry | null
  x: number
  y: number
  open(app: AppEntry, x: number, y: number): void
  close(): void
}
export const useMenu = create<MenuState>((set) => ({
  app: null,
  x: 0,
  y: 0,
  open: (app, x, y) => set({ app, x, y }),
  close: () => set({ app: null }),
}))

function Item({
  icon,
  children,
  onClick,
  danger,
  first,
  disabled,
}: {
  icon: ReactNode
  children: ReactNode
  onClick: () => void
  danger?: boolean
  disabled?: boolean
  /** The item that takes focus when the menu opens. */
  first?: boolean
}) {
  return (
    <button
      type="button"
      role="menuitem"
      tabIndex={-1}
      onClick={disabled ? undefined : onClick}
      // A choice that does not apply stays in the list, so the list keeps its shape; it says so and does nothing.
      aria-disabled={disabled || undefined}
      data-autofocus={first ? '' : undefined}
      className={`flex min-h-[30px] w-full items-center gap-2.5 rounded-[8px] px-2.5 py-[6px] text-left text-[12.5px] transition-colors [@media(max-width:639.98px),(pointer:coarse)]:min-h-[44px] ${disabled ? 'cursor-default opacity-45' : 'hover:bg-surface-3'} ${danger ? 'text-bad' : disabled ? 'text-fg-2' : 'text-fg-2 hover:text-fg'}`}
    >
      <span className="flex-none opacity-80" aria-hidden>
        {icon}
      </span>
      {children}
    </button>
  )
}

/** Host and path of an address, without the sign-in part or the query, which can hold private things. */
function hostOf(url: string): string {
  try {
    const u = new URL(url)
    return u.host + (u.pathname.length > 1 ? u.pathname : '')
  } catch {
    return ''
  }
}

export function ContextMenu() {
  const { app, x, y, close } = useMenu()
  const admin = useStore((s) => s.session.admin)
  const profile = useStore((s) => s.profile)
  const { toggleFavorite, removeApp, upsertApp, setUI, toast } = useStore()
  // The second page of the menu: the list of groups to move to.
  const [moving, setMoving] = useState(false)
  // The menu is a layer: Escape closes it and nothing else, focus moves onto its first item and goes back after.
  const { rootRef: ref } = useLayer(!!app, close, { modal: false })
  const [pos, setPos] = useState({ x, y })

  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again when the menu changes page
  useLayoutEffect(() => {
    if (!app || !ref.current) return
    const r = ref.current.getBoundingClientRect()
    setPos({
      x: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)),
      y: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)),
    })
  }, [app, x, y, ref, moving])
  useEffect(() => {
    if (!app) setMoving(false)
  }, [app])
  useEffect(() => {
    // On the second page, focus moves to its first choice.
    if (app && moving) ref.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
  }, [app, moving, ref])
  useEffect(() => {
    if (!app) return
    // The menu closes when the person turns to the page behind it: a press outside, or a scroll they make
    // themselves. It stays open when the page merely scrolls by itself (a card brought into view).
    const outside = (e: Event) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close()
    }
    document.addEventListener('mousedown', outside)
    document.addEventListener('wheel', outside, { passive: true })
    document.addEventListener('touchmove', outside, { passive: true })
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('mousedown', outside)
      document.removeEventListener('wheel', outside)
      document.removeEventListener('touchmove', outside)
      window.removeEventListener('resize', close)
    }
  }, [app, close, ref])

  if (!app) return null
  const run = (fn: () => void) => () => {
    fn()
    close()
  }
  // Arrow keys walk the items; Tab leaves the menu, so it closes.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    const at = items.indexOf(document.activeElement as HTMLElement)
    const go = (i: number) => {
      e.preventDefault()
      items[(i + items.length) % items.length]?.focus()
    }
    if (e.key === 'ArrowDown') go(at + 1)
    else if (e.key === 'ArrowUp') go(at < 0 ? -1 : at - 1)
    else if (e.key === 'Home') go(0)
    else if (e.key === 'End') go(-1)
    else if (e.key === 'Tab') close()
    else if (e.key === 'ArrowLeft' && moving) {
      e.preventDefault()
      setMoving(false)
    }
  }
  const groups = profile?.categories ?? []
  const current = profile?.apps.find((a) => a.id === app.id) ?? app
  return (
    <div
      ref={ref}
      role="menu"
      tabIndex={-1}
      aria-label={`Actions for ${app.name}`}
      className="pop scroll fixed z-[60] max-h-[calc(100dvh-16px)] w-[232px] overflow-y-auto rounded-[12px] p-1 outline-none"
      style={{ left: pos.x, top: pos.y }}
      onKeyDown={onKeyDown}
    >
      {/* The whole name and address: a card may have had to cut them short. */}
      <div className="px-2.5 pb-1 pt-1.5 text-[11px] font-medium leading-snug text-mute [overflow-wrap:anywhere]">
        <div className="text-fg-2">{app.name}</div>
        <div>{hostOf(app.url)}</div>
      </div>
      {moving ? (
        <>
          <Item first icon={<ArrowLeft size={14} />} onClick={() => setMoving(false)}>
            Back
          </Item>
          <hr className="my-1 h-px border-0 bg-line" />
          <div className="eyebrow px-2.5 pb-1 pt-1" id="move-to-heading">
            Move to group
          </div>
          {groups.map((g) => {
            const here = g.id === current.categoryId
            return (
              <Item
                key={g.id}
                icon={here ? <Check size={14} /> : <FolderInput size={14} />}
                disabled={here}
                onClick={run(() => moveAppToGroup(app.id, g.id))}
              >
                {g.name}
                {here && <span className="sr-only"> (it is here now)</span>}
              </Item>
            )
          })}
        </>
      ) : (
        <>
          <Item
            first
            icon={<ExternalLink size={14} />}
            onClick={run(() => {
              recordLaunch(app.id)
              window.location.assign(app.url)
            })}
          >
            Open here
          </Item>
          <Item
            icon={<SquareArrowOutUpRight size={14} />}
            onClick={run(() => {
              recordLaunch(app.id)
              window.open(app.url, '_blank', 'noopener')
            })}
          >
            Open in new tab
          </Item>
          <Item
            icon={<Copy size={14} />}
            onClick={run(() => {
              void navigator.clipboard?.writeText(app.url).then(() => toast('Address copied'))
            })}
          >
            Copy address
          </Item>
          <Item icon={<Activity size={14} />} onClick={run(() => useHealthUI.getState().openApp(app.id))}>
            Health and history
          </Item>
          {admin && (
            <>
              <hr className="my-1 h-px border-0 bg-line" />
              <Item
                icon={app.favorite ? <StarOff size={14} /> : <Star size={14} />}
                onClick={run(() => toggleFavorite(app.id))}
              >
                {app.favorite ? 'Remove from favorites' : 'Add to favorites'}
              </Item>
              <Item icon={<Pencil size={14} />} onClick={run(() => setUI({ editor: { app: current } }))}>
                Edit
              </Item>
              {profile && !current.hidden && (
                <>
                  <Item
                    icon={<ArrowUp size={14} />}
                    disabled={!canMoveApp(profile, app.id, -1)}
                    onClick={run(() => moveApp(app.id, -1))}
                  >
                    Move up
                  </Item>
                  <Item
                    icon={<ArrowDown size={14} />}
                    disabled={!canMoveApp(profile, app.id, 1)}
                    onClick={run(() => moveApp(app.id, 1))}
                  >
                    Move down
                  </Item>
                  {groups.length > 1 && (
                    <Item icon={<FolderInput size={14} />} onClick={() => setMoving(true)}>
                      Move to another group…
                    </Item>
                  )}
                </>
              )}
              <Item icon={<EyeOff size={14} />} onClick={run(() => upsertApp({ ...current, hidden: true }))}>
                Hide
              </Item>
              <Item icon={<Trash2 size={14} />} danger onClick={run(() => removeApp(app.id))}>
                Delete
              </Item>
            </>
          )}
        </>
      )}
    </div>
  )
}
