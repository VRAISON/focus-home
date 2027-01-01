import {
  type Announcements,
  type CollisionDetection,
  closestCenter,
  DndContext,
  type DragEndEvent,
  type DragOverEvent,
  DragOverlay,
  type DragStartEvent,
  KeyboardSensor,
  PointerSensor,
  rectIntersection,
  useDroppable,
  useSensor,
  useSensors,
} from '@dnd-kit/core'
import { rectSortingStrategy, SortableContext, sortableKeyboardCoordinates, useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { ArrowDown, ArrowUp, ChevronDown, GripVertical, MoreHorizontal, Plus, Trash2 } from 'lucide-react'
import { type CSSProperties, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { AppEntry, Category } from '../../shared/types.ts'
import { moveGroup, placeOf, shown } from '../editing.ts'
import { LUCIDE } from '../icons/lucide.ts'
import type { LayoutShape } from '../store/types.ts'
import { statusOf, useStore } from '../store.ts'
import { AppCard, type CardProps } from './Cards.tsx'
import { useMenu } from './ContextMenu.tsx'
import { EditBar } from './EditBar.tsx'
import { useMetricLookup } from './Favorites.tsx'
import { Modal, StatusBadge, useMediaQuery, useReducedMotion } from './ui.tsx'

const GRID = {
  compact: { small: 76, medium: 88, large: 104 },
  standard: { small: 158, medium: 178, large: 210 },
  detailed: { small: 230, medium: 260, large: 300 },
} as const
const GAP = { cozy: 6, comfortable: 8, spacious: 12 } as const

/** Fingers and narrow screens get buttons of 44 pixels; a mouse gets small ones. */
const TOUCH = '(max-width: 639.98px), (pointer: coarse)'

/**
 * A card in edit mode. The card itself opens the editor; beside it sit two real buttons: a handle that
 * moves it (drag it, or press Space and use the arrow keys) and a menu with every other action.
 * The whole card can still be dragged with a mouse or a finger.
 */
function SortableCard({ touch, ...props }: CardProps & { touch: boolean }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: props.app.id,
    attributes: { roleDescription: 'movable application' },
  })
  const openMenu = useMenu((s) => s.open)
  // The other cards glide out of the way while one is dragged, unless movement is to be kept to a minimum.
  const still = useReducedMotion()
  const name = props.app.name
  const size = touch ? 'h-11 w-11' : 'h-7 w-7'
  const button = `grid ${size} flex-none place-items-center rounded-[8px] text-mute hover:bg-surface-3 hover:text-fg`
  // Room is kept for the buttons so they never sit on top of the name.
  const room =
    props.mode === 'compact'
      ? '[&>.card]:!pt-8'
      : props.mode === 'detailed'
        ? touch
          ? '[&>.card>div:first-of-type]:pr-[88px]'
          : '[&>.card>div:first-of-type]:pr-[56px]'
        : touch
          ? '[&>.card]:!pr-[96px]'
          : '[&>.card]:!pr-[66px]'
  const place =
    props.mode === 'compact'
      ? 'mx-0.5 mt-0.5 self-start justify-between'
      : props.mode === 'detailed'
        ? 'mr-1.5 mt-1.5 self-start justify-self-end'
        : 'mr-1 self-center justify-self-end'
  return (
    <div
      ref={setNodeRef}
      // The card and its two buttons share one grid cell. (Placed with `absolute` instead, the buttons of a
      // card at the foot of a column were drawn at the head of the next column.)
      className={`relative grid [&>*]:[grid-area:1/1] ${room}`}
      style={{ transform: CSS.Translate.toString(transform), transition: still ? undefined : transition }}
      data-sortable={props.app.id}
      // A mouse or a finger can pick the card up anywhere; the keyboard uses the handle below.
      onPointerDown={listeners?.onPointerDown as React.PointerEventHandler<HTMLDivElement> | undefined}
    >
      <AppCard {...props} editing dragging={isDragging} />
      <div className={`pointer-events-none z-[3] flex items-center ${place}`}>
        <button
          type="button"
          ref={setActivatorNodeRef}
          {...attributes}
          onKeyDown={listeners?.onKeyDown as React.KeyboardEventHandler<HTMLButtonElement> | undefined}
          className={`${button} pointer-events-auto cursor-grab touch-none active:cursor-grabbing`}
          aria-label={`Move ${name}`}
          title="Move: drag, or press Space and use the arrow keys"
        >
          <GripVertical size={14} aria-hidden />
        </button>
        <button
          type="button"
          className={`${button} pointer-events-auto`}
          aria-label={`More actions for ${name}`}
          aria-haspopup="menu"
          title="More actions"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            openMenu(props.app, r.left, r.bottom + 4)
          }}
        >
          <MoreHorizontal size={15} aria-hidden />
        </button>
      </div>
    </div>
  )
}

function DropZone({
  id,
  children,
  style,
  className,
}: {
  id: string
  children: React.ReactNode
  style?: CSSProperties
  className?: string
}) {
  const { setNodeRef, isOver } = useDroppable({ id })
  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`${className ?? ''} ${isOver ? 'rounded-[14px] outline outline-1 outline-dashed outline-line-2' : ''}`}
    >
      {children}
    </div>
  )
}

function GroupHeader({
  category,
  count,
  problems,
  index,
  total,
  collapsed,
  focusName,
  onDelete,
}: {
  category: Category
  count: number
  problems: number
  index: number
  total: number
  /** Whether the group is folded away on this device. */
  collapsed: boolean
  /** True for a group that was just added: its name is selected, ready to be typed over. */
  focusName: boolean
  onDelete: () => void
}) {
  const edit = useStore((s) => s.ui.edit)
  const updateCategory = useStore((s) => s.updateCategory)
  const Icon = LUCIDE[(category.icon ?? '').replace('lucide:', '')]
  const nameRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (!focusName || !edit) return
    nameRef.current?.focus()
    nameRef.current?.select()
  }, [focusName, edit])
  if (edit)
    return (
      <div className="roomy mb-2 flex items-center gap-1.5">
        <input
          // Keyed by the name, so that Undo and a rename made elsewhere show up here as well.
          key={category.name}
          ref={nameRef}
          className="field h-7 min-w-0 flex-1 !text-[12px] font-semibold"
          defaultValue={category.name}
          aria-label={`Name of the group ${category.name}`}
          maxLength={60}
          onBlur={(e) => {
            const v = e.target.value.trim()
            if (v && v !== category.name) updateCategory(category.id, { name: v })
            else e.target.value = category.name
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
            else if (e.key === 'Escape') {
              // Escape puts the old name back and stays in edit mode.
              e.stopPropagation()
              ;(e.target as HTMLInputElement).value = category.name
              ;(e.target as HTMLInputElement).blur()
            }
          }}
        />
        <button
          type="button"
          className="btn ghost icon !h-7 !w-7"
          disabled={index === 0}
          onClick={() => moveGroup(category.id, -1)}
          title="Move earlier"
          aria-label={`Move the group ${category.name} earlier`}
        >
          <ArrowUp size={13} aria-hidden />
        </button>
        <button
          type="button"
          className="btn ghost icon !h-7 !w-7"
          disabled={index === total - 1}
          onClick={() => moveGroup(category.id, 1)}
          title="Move later"
          aria-label={`Move the group ${category.name} later`}
        >
          <ArrowDown size={13} aria-hidden />
        </button>
        <button
          type="button"
          className="btn ghost danger icon !h-7 !w-7"
          title="Delete group"
          aria-label={`Delete the group ${category.name}`}
          onClick={onDelete}
        >
          <Trash2 size={13} aria-hidden />
        </button>
      </div>
    )
  return (
    <h2 className="mb-2">
      <button
        type="button"
        className="group flex min-h-[24px] w-full items-center gap-2 px-0.5 text-left"
        onClick={() => toggleCollapsed(category)}
        aria-expanded={!collapsed}
      >
        {Icon && <Icon size={13} className="text-mute" strokeWidth={2} aria-hidden />}
        <span className="eyebrow !text-fg-2">{category.name}</span>
        <span className="num text-[10.5px] text-mute">
          {count}
          <span className="sr-only"> {count === 1 ? 'application' : 'applications'}</span>
        </span>
        {problems > 0 && (
          <span className="status-label ml-0.5 text-[10.5px] font-semibold" data-state="down">
            <StatusBadge state="down" decorative size={9} />
            {problems} down
          </span>
        )}
        <span className="ml-1 h-px flex-1 bg-line" />
        {/* The arrow follows what this device shows: pointing down when open, sideways when folded away. */}
        <ChevronDown
          size={13}
          aria-hidden
          data-collapsed={collapsed}
          className={`text-mute transition-transform duration-200 group-hover:text-fg-2 ${collapsed ? '-rotate-90' : ''}`}
        />
      </button>
    </h2>
  )
}

// Collapsing a group is a personal view choice, so it is remembered on this device and needs no sign-in.
const COLLAPSE_KEY = 'focus.collapsed'
function readCollapsed(): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(COLLAPSE_KEY) ?? '{}')
  } catch {
    return {}
  }
}
let bump: (() => void) | null = null
function toggleCollapsed(category: Category) {
  const all = readCollapsed()
  all[category.id] = !(all[category.id] ?? !!category.collapsed)
  try {
    localStorage.setItem(COLLAPSE_KEY, JSON.stringify(all))
  } catch {
    /* ignore */
  }
  bump?.()
}

const CHOICE = 'flex cursor-pointer items-start gap-2.5 rounded-[10px] border p-2.5 [&>input]:mt-[3px]'
const choiceClass = (on: boolean) => `${CHOICE} ${on ? 'border-line-2 bg-surface-2' : 'border-line'}`

/** Asks where the applications of a group go when the group is deleted. */
function DeleteGroup({ group, onClose }: { group: Category | null; onClose: () => void }) {
  const profile = useStore((s) => s.profile)!
  const removeCategory = useStore((s) => s.removeCategory)
  const others = profile.categories.filter((c) => c.id !== group?.id)
  const count = group ? profile.apps.filter((a) => a.categoryId === group.id).length : 0
  const [choice, setChoice] = useState<'move' | 'delete'>('move')
  const [target, setTarget] = useState('')
  // biome-ignore lint/correctness/useExhaustiveDependencies: each time the question opens, it starts from the safe answer
  useEffect(() => {
    if (!group) return
    setChoice(others.length ? 'move' : 'delete')
    setTarget(others[0]?.id ?? '')
  }, [group?.id])
  const apps = count === 1 ? '1 application' : `${count} applications`
  const them = count === 1 ? 'it' : 'them'
  return (
    <Modal
      open={!!group}
      onClose={onClose}
      title={`Delete the group ${group?.name ?? ''}?`}
      subtitle={`It holds ${apps}. Choose what happens to ${them}.`}
      width={440}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn danger"
            onClick={() => {
              if (group) removeCategory(group.id, choice === 'move' ? target : undefined)
              onClose()
            }}
          >
            {choice === 'move' ? 'Move and delete the group' : `Delete the group and ${apps}`}
          </button>
        </>
      }
    >
      <fieldset className="roomy flex flex-col gap-2">
        <legend className="sr-only">What happens to the applications</legend>
        {others.length > 0 && (
          <div className={choiceClass(choice === 'move')}>
            <input
              type="radio"
              id="group-delete-move"
              name="group-delete"
              checked={choice === 'move'}
              onChange={() => setChoice('move')}
              data-autofocus=""
            />
            <span className="min-w-0 flex-1">
              <label htmlFor="group-delete-move" className="block cursor-pointer text-[13px] font-medium">
                Move {them} to another group
              </label>
              <select
                className="field mt-1.5"
                aria-label="Group to move the applications to"
                value={target}
                onChange={(e) => {
                  setTarget(e.target.value)
                  setChoice('move')
                }}
              >
                {others.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </span>
          </div>
        )}
        <label className={choiceClass(choice === 'delete')}>
          <input type="radio" name="group-delete" checked={choice === 'delete'} onChange={() => setChoice('delete')} />
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] font-medium">Delete {them} too</span>
            <span className="mt-0.5 block text-[11.5px] leading-snug text-mute">
              Their links, icons and check settings go with the group.
            </span>
          </span>
        </label>
        <p className="text-[11.5px] leading-snug text-mute">Either way, Undo brings everything back.</p>
      </fieldset>
    </Modal>
  )
}

/** Shown when the server holds a newer version of this layout than the one being edited here. */
function ConflictPrompt() {
  const conflict = useStore((s) => s.conflict)
  const resolve = useStore((s) => s.resolveConflict)
  const [busy, setBusy] = useState(false)
  const choose = async (choice: 'theirs' | 'mine') => {
    setBusy(true)
    try {
      await resolve(choice)
    } finally {
      setBusy(false)
    }
  }
  const theirs = conflict?.theirs
  return (
    <Modal
      open={!!conflict}
      // A question that has to be answered: closing it without choosing would leave the change unsaved.
      onClose={() => {}}
      role="alertdialog"
      presentation="dialog"
      width={460}
      title="This layout was changed somewhere else"
      closeLabel="Decide later"
      footer={
        <>
          <button type="button" className="btn" disabled={busy} onClick={() => void choose('theirs')} data-autofocus="">
            Load the newer version
          </button>
          <button type="button" className="btn primary" disabled={busy} onClick={() => void choose('mine')}>
            Keep mine
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-2 text-[12.5px] leading-relaxed text-fg-2">
        <p>
          While you were editing, a newer version was saved from another window, another device or the assistant. Your
          last change has not been saved, so nothing was overwritten.
        </p>
        {theirs && (
          <p className="text-mute">
            The newer version has {theirs.apps.length} application{theirs.apps.length === 1 ? '' : 's'} in{' '}
            {theirs.categories.length} group{theirs.categories.length === 1 ? '' : 's'}.
          </p>
        )}
        <ul className="ml-4 list-disc text-mute">
          <li>
            <b className="font-medium text-fg-2">Load the newer version</b> shows it and drops what you changed here.
          </li>
          <li>
            <b className="font-medium text-fg-2">Keep mine</b> saves what is on this screen over it.
          </li>
        </ul>
      </div>
    </Modal>
  )
}

/** True when a key press belongs to a field that is being typed in. */
function typingIn(t: EventTarget | null) {
  const el = t as HTMLElement | null
  return (
    !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)
  )
}

export function Groups() {
  const profile = useStore((s) => s.profile)!
  const status = useStore((s) => s.status)
  const { session, ui, setUI, change, addCategory, removeCategory } = useStore()
  const metricOf = useMetricLookup()
  const [, force] = useState(0)
  bump = () => force((n) => n + 1)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<string | null>(null)
  const [newGroup, setNewGroup] = useState<string | null>(null)
  /** The layout as it was when a drag began, to make the whole drag one step and to undo a cancelled one. */
  const before = useRef<LayoutShape | null>(null)
  /** The place last read out during a move. */
  const said = useRef('')
  const touch = useMediaQuery(TOUCH)
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  // Undo and redo from the keyboard, for the owner, whenever the dashboard itself has the keys.
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return
      const key = e.key.toLowerCase()
      if (key !== 'z' && key !== 'y') return
      const st = useStore.getState()
      if (!st.session.admin || st.gate !== 'app' || typingIn(e.target)) return
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return
      e.preventDefault()
      const redo = key === 'y' || e.shiftKey
      const done = redo ? st.redo() : st.undo()
      if (!done) st.toast(redo ? 'Nothing to redo.' : 'Nothing to undo.')
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [])

  // Moving a card with the arrow keys scrolls the page when the card would leave the window. The page
  // scrolls as a whole, but the body's "no sideways overflow" rule makes it look like a scrolling box
  // of its own, and the move would be sent there and go nowhere. While editing, the same rule is
  // written in the form that does not create such a box.
  const editing = ui.edit
  useEffect(() => {
    if (!editing) return
    const was = document.body.style.overflowX
    document.body.style.overflowX = 'clip'
    return () => {
      document.body.style.overflowX = was
    }
  }, [editing])

  const s = profile.settings
  const now = Date.now()
  const collapsed = readCollapsed()
  // In edit mode on a touch screen the small tiles become rows: two finger-sized buttons do not fit on a tile.
  const mode = ui.edit && touch && s.displayMode === 'compact' ? 'standard' : s.displayMode
  // On a touch screen a row card carries its own menu button (Cards.tsx), so it needs room for the text beside it.
  const floor = !ui.edit
    ? touch && mode !== 'compact'
      ? 236
      : 0
    : mode === 'compact'
      ? 92
      : touch
        ? 250
        : mode === 'detailed'
          ? 230
          : 196
  const min = Math.max(GRID[mode][s.cardSize], floor),
    gap = GAP[s.density]
  const gridStyle: CSSProperties = {
    display: 'grid',
    gridTemplateColumns: `repeat(auto-fill, minmax(min(${min}px, 100%), 1fr))`,
    gap,
  }
  const card = (app: AppEntry): CardProps => ({
    app,
    status: statusOf(app, status, s.demo, now),
    mode,
    size: s.cardSize,
    metric: metricOf(app),
    newTab: s.launch === 'new',
    admin: session.admin,
  })
  const byCat = (id: string) => shown(profile, id)
  const activeApp = activeId ? profile.apps.find((a) => a.id === activeId) : undefined
  const nameOf = (id: string | number) => profile.apps.find((a) => a.id === String(id))?.name ?? 'the application'

  const catOf = (id: string) =>
    id.startsWith('cat:') ? id.slice(4) : profile.apps.find((a) => a.id === id)?.categoryId
  const onStart = (e: DragStartEvent) => {
    before.current = useStore.getState().snapshot()
    setActiveId(String(e.active.id))
  }
  // While dragging over another group, the card joins that group at once so the layout shows where it will land.
  const onOver = (e: DragOverEvent) => {
    const a = String(e.active.id),
      o = e.over ? String(e.over.id) : null
    if (!o) return
    const from = catOf(a),
      to = catOf(o)
    if (!from || !to || from === to) return
    change((p) => {
      const i = p.apps.findIndex((x) => x.id === a)
      if (i < 0) return
      const [app] = p.apps.splice(i, 1)
      app.categoryId = to
      const j = o.startsWith('cat:') ? -1 : p.apps.findIndex((x) => x.id === o)
      if (j < 0) p.apps.push(app)
      else p.apps.splice(j, 0, app)
    })
  }
  const onEnd = (e: DragEndEvent) => {
    setActiveId(null)
    const a = String(e.active.id),
      o = e.over ? String(e.over.id) : null
    if (o && a !== o && !o.startsWith('cat:'))
      change((p) => {
        const i = p.apps.findIndex((x) => x.id === a),
          j = p.apps.findIndex((x) => x.id === o)
        if (i < 0 || j < 0) return
        const [app] = p.apps.splice(i, 1)
        p.apps.splice(j, 0, app)
      })
    // The whole drag, however many groups it crossed, is one step: announced, and taken back by one Undo.
    const st = useStore.getState()
    if (before.current && st.profile) st.record(before.current, `Moved ${nameOf(a)} to ${placeOf(st.profile, a)}`)
    before.current = null
  }
  const onCancel = () => {
    setActiveId(null)
    const was = before.current
    before.current = null
    if (was)
      change((p) => {
        p.apps = structuredClone(was.apps)
        p.categories = structuredClone(was.categories)
      })
  }

  // What the moved card is over: first the group it overlaps most, then the nearest card in that group.
  // A group's own area only counts while the group has no other card, so a card can be put into an
  // empty group, and is never "over the group" while there is a place among its cards to name.
  const collisions: CollisionDetection = (args) => {
    const isGroup = (c: { id: string | number }) => String(c.id).startsWith('cat:')
    const groups = args.droppableContainers.filter(isGroup)
    const group =
      rectIntersection({ ...args, droppableContainers: groups })[0] ??
      closestCenter({ ...args, droppableContainers: groups })[0]
    if (!group) return closestCenter(args)
    const p = useStore.getState().profile ?? profile
    const inside = new Set(shown(p, String(group.id).slice(4)).map((a) => a.id))
    const cards = args.droppableContainers.filter((c) => inside.has(String(c.id)))
    const others = cards.filter((c) => c.id !== args.active.id)
    return others.length ? closestCenter({ ...args, droppableContainers: cards }) : [group]
  }

  /** Where the card being moved is now, in words. */
  const landing = (over: string | number | undefined) => {
    if (over === undefined) return ''
    const o = String(over)
    const p = useStore.getState().profile ?? profile
    if (!o.startsWith('cat:')) return placeOf(p, o)
    const g = p.categories.find((c) => c.id === o.slice(4))
    return g ? `the group ${g.name}` : ''
  }
  const announcements: Announcements = {
    onDragStart: ({ active }) => {
      said.current = placeOf(profile, String(active.id))
      return `Picked up ${nameOf(active.id)}, at ${said.current}. Use the arrow keys to move it, Space to drop it, Escape to put it back.`
    },
    onDragOver: ({ active, over }) => {
      const where = landing(over?.id)
      // Only a new place is worth saying; repeating the old one would talk over "Picked up".
      if (!where || where === said.current) return undefined
      said.current = where
      return `${nameOf(active.id)} is over ${where}.`
    },
    // The finished move is announced by the message that also offers Undo.
    onDragEnd: () => undefined,
    onDragCancel: ({ active }) => `Moving ${nameOf(active.id)} was cancelled. It is back where it was.`,
  }

  const visible = profile.categories.filter((c) => ui.edit || byCat(c.id).length > 0)
  const askDelete = (c: Category) => {
    // An empty group has nothing to decide: it goes at once, and Undo brings it back.
    if (profile.apps.some((a) => a.categoryId === c.id)) setDeleting(c.id)
    else removeCategory(c.id)
  }
  const body = (
    <div
      className="groups"
      style={
        {
          '--col-scale': mode === 'detailed' ? 1.4 : s.cardSize === 'large' ? 1.15 : s.cardSize === 'small' ? 0.9 : 1,
        } as CSSProperties
      }
    >
      {visible.map((c, index) => {
        const apps = byCat(c.id)
        const isCollapsed = !ui.edit && (collapsed[c.id] ?? !!c.collapsed)
        const problems = apps.filter((a) => statusOf(a, status, s.demo, now).state === 'down').length
        return (
          <section key={c.id} aria-label={c.name}>
            <GroupHeader
              category={c}
              count={apps.length}
              problems={problems}
              index={index}
              total={visible.length}
              collapsed={isCollapsed}
              focusName={newGroup === c.id}
              onDelete={() => askDelete(c)}
            />
            {!isCollapsed &&
              (ui.edit ? (
                <SortableContext items={apps.map((a) => a.id)} strategy={rectSortingStrategy}>
                  <DropZone id={`cat:${c.id}`} style={gridStyle} className="min-h-[46px]">
                    {apps.map((a) => (
                      <SortableCard key={a.id} {...card(a)} touch={touch} />
                    ))}
                    {apps.length === 0 && (
                      <p className="col-span-full px-0.5 text-[12px] leading-snug text-mute">
                        Nothing in this group yet. Move an application here, or add one.
                      </p>
                    )}
                    <button
                      type="button"
                      className="flex min-h-[46px] items-center justify-center gap-1.5 rounded-[14px] border border-dashed border-line-2 text-[12px] font-medium text-mute transition-colors hover:border-accent hover:text-fg"
                      onClick={() => setUI({ editor: { categoryId: c.id } })}
                    >
                      <Plus size={14} aria-hidden />
                      Add
                      <span className="sr-only"> an application to {c.name}</span>
                    </button>
                  </DropZone>
                </SortableContext>
              ) : (
                <div style={gridStyle}>
                  {apps.map((a) => (
                    <AppCard key={a.id} {...card(a)} />
                  ))}
                </div>
              ))}
          </section>
        )
      })}
      {ui.edit && (
        <section>
          <button
            type="button"
            className="flex h-[58px] w-full items-center justify-center gap-2 rounded-[14px] border border-dashed border-line-2 text-[12.5px] font-medium text-mute transition-colors hover:border-accent hover:text-fg"
            onClick={() => setNewGroup(addCategory('New group'))}
          >
            <Plus size={15} aria-hidden />
            Add group
          </button>
        </section>
      )}
    </div>
  )

  // The questions open in front of the page. The page itself cannot be used while one is open, so they
  // are placed outside it.
  const extras = createPortal(
    <>
      <DeleteGroup
        group={profile.categories.find((c) => c.id === deleting) ?? null}
        onClose={() => setDeleting(null)}
      />
      <ConflictPrompt />
    </>,
    document.body,
  )
  if (!ui.edit)
    return (
      <>
        {body}
        {extras}
      </>
    )
  return (
    <>
      <EditBar />
      <DndContext
        sensors={sensors}
        collisionDetection={collisions}
        onDragStart={onStart}
        onDragOver={onOver}
        onDragEnd={onEnd}
        onDragCancel={onCancel}
        accessibility={{
          announcements,
          screenReaderInstructions: {
            draggable:
              'To move this application, press Space or Enter, use the arrow keys, then press Space or Enter again to drop it. Escape puts it back.',
          },
        }}
      >
        {body}
        <DragOverlay dropAnimation={{ duration: 160 }}>
          {activeApp ? (
            // The outer box keeps the card's true size: it is what the arrow keys measure from. The lift
            // (a little larger, a little turned) is drawn inside it, or "one to the right" would be judged
            // from a box that is wider than the card.
            <div>
              <div className="rotate-1 scale-[1.03] shadow-pop">
                <AppCard {...card(activeApp)} editing />
              </div>
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>
      {extras}
    </>
  )
}
