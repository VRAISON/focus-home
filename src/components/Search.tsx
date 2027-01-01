import { CornerDownLeft, Globe, Link2, Search as SearchIcon } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { validateLaunchLink } from '../../shared/launch.ts'
import type { AppEntry, Settings } from '../../shared/types.ts'
import { AppIcon } from '../icons/AppIcon.tsx'
import { hostLabel, launches, recordLaunch, webSearchUrl } from '../lib.ts'
import { buildIndex, healthWord, isEmpty, parseQuery, rank, toggleFilter } from '../search.ts'
import { statusOf, useStore } from '../store.ts'
import { dialogOpen, StatusBadge } from './ui.tsx'

type Item =
  | { kind: 'app'; app: AppEntry; section: string }
  | { kind: 'web'; query: string; section: string }
  | { kind: 'url'; url: string; section: string }

const ENGINES: Record<Settings['search']['engine'], { name: string; host: string }> = {
  duckduckgo: { name: 'DuckDuckGo', host: 'duckduckgo.com' },
  google: { name: 'Google', host: 'google.com' },
  kagi: { name: 'Kagi', host: 'kagi.com' },
  brave: { name: 'Brave Search', host: 'search.brave.com' },
  custom: { name: 'your search address', host: '' },
}

/** Which search engine is used, and where what is typed would go. Only meaningful when web search is on. */
export function webSearchTarget(s: Settings['search']): { name: string; host: string } {
  if (s.engine !== 'custom') return ENGINES[s.engine]
  try {
    const host = new URL(s.customUrl).host
    return { name: host, host }
  } catch {
    return ENGINES.duckduckgo
  }
}

/** A web search is offered only when the owner switched it on in Settings. It is never on by itself. */
export const webSearchOn = (s: Settings['search']) => s.web === true && s.optedIn === true

const slugOf = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')

export function Search() {
  const profile = useStore((s) => s.profile)!
  const status = useStore((s) => s.status)
  const toast = useStore((s) => s.toast)
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  // The result Enter would open. `null` means "the first application found"; there is never a
  // default among the results that lead away from this dashboard.
  const [picked, setPicked] = useState<number | null>(null)
  // What was opened on this device, read again each time the results open.
  const [history, setHistory] = useState(launches)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const wrap = useRef<HTMLElement>(null)
  const cats = useMemo(() => new Map(profile.categories.map((c) => [c.id, c.name])), [profile.categories])
  const index = useMemo(() => buildIndex(profile.apps, profile.categories), [profile.apps, profile.categories])
  const demo = profile.settings.demo
  const health = useMemo(() => {
    const now = Date.now()
    return (app: AppEntry) => healthWord(statusOf(app, status, demo, now))
  }, [status, demo])
  const query = useMemo(() => parseQuery(q), [q])
  const webOn = webSearchOn(profile.settings.search)

  const items: Item[] = useMemo(() => {
    const apps = index.map((e) => e.app)
    // A filter that means nothing finds nothing, and the message below says which one it was.
    if (query.unknown.length) return []
    if (isEmpty(query)) {
      // Nothing typed yet: what was opened lately and what is opened most, from this device's own history.
      const l = history
      const known = apps.filter((a) => l[a.id])
      const recent = [...known].sort((a, b) => l[b.id].at - l[a.id].at).slice(0, 4)
      const frequent = [...known]
        .sort((a, b) => l[b.id].n - l[a.id].n)
        .filter((a) => !recent.includes(a))
        .slice(0, 4)
      const rest = recent.length + frequent.length === 0 ? apps.filter((a) => a.favorite).slice(0, 6) : []
      return [
        ...recent.map((app) => ({ kind: 'app' as const, app, section: 'Recently opened' })),
        ...frequent.map((app) => ({ kind: 'app' as const, app, section: 'Opened most' })),
        ...rest.map((app) => ({ kind: 'app' as const, app, section: 'Favorites' })),
      ]
    }
    // With words, the best few; with filters alone, everything they let through.
    const found = rank(query, index, { usage: history, health, limit: query.words.length ? 10 : 60 })
    const out: Item[] = found.map((r) => ({ kind: 'app', app: r.app, section: 'Applications' }))
    const text = q.trim()
    if (/^(https?:\/\/)?[\w-]+(\.[\w-]+)+(:\d+)?(\/\S*)?$/.test(text)) {
      const url = /^https?:\/\//.test(text) ? text : `https://${text}`
      if (validateLaunchLink(url).ok) out.push({ kind: 'url', url, section: 'Open the address you typed' })
    }
    if (webOn && query.words.length)
      out.push({ kind: 'web', query: query.words.join(' '), section: 'On the web (leaves this device)' })
    return out
  }, [q, query, index, history, health, webOn])

  const appCount = items.filter((i) => i.kind === 'app').length
  // Enter opens an application that was found. With none found it does nothing, unless a result
  // further down was chosen with the arrow keys first.
  const active = picked ?? (appCount > 0 ? 0 : -1)

  const show = () => {
    if (!open) setHistory(launches())
    setOpen(true)
  }
  const showRef = useRef(show)
  useEffect(() => {
    showRef.current = show
  })
  /** Sets what is typed; the first application found becomes the chosen one again. */
  const type = (value: string) => {
    setQ(value)
    setPicked(null)
  }
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      // The shortcuts wait while a dialog is open: the page behind it cannot be used.
      if (dialogOpen()) return
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        input.current?.focus()
        input.current?.select()
        showRef.current()
      } else if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey && !isTyping(e.target)) {
        e.preventDefault()
        input.current?.focus()
        showRef.current()
      }
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [])
  useEffect(() => {
    const h = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [])
  useEffect(() => {
    if (active >= 0)
      list.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [active])

  const launch = (item: Item, newTab: boolean) => {
    const url =
      item.kind === 'app'
        ? item.app.url
        : item.kind === 'url'
          ? item.url
          : webSearchUrl(item.query, profile.settings.search)
    if (!url) {
      toast('This application has no link that can be opened.', 'error')
      return
    }
    if (item.kind === 'app') recordLaunch(item.app.id)
    setOpen(false)
    type('')
    input.current?.blur()
    if (newTab || profile.settings.launch === 'new') window.open(url, '_blank', 'noopener')
    else window.location.assign(url)
  }
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      show()
      setPicked(Math.min(items.length - 1, active + 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setPicked(Math.max(appCount > 0 ? 0 : -1, active - 1))
    } else if (e.key === 'Enter') {
      // Enter never leaves the search box to the browser: without a chosen result it does nothing at all.
      e.preventDefault()
      const it = items[active]
      if (it) launch(it, e.metaKey || e.ctrlKey)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      if (q) type('')
      else {
        setOpen(false)
        input.current?.blur()
      }
    }
  }
  const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
  const listed = open && items.length > 0
  const typed = !isEmpty(query) || q.trim() !== ''
  // Results are read out in their sections: "Recently opened", "Applications", and so on.
  const groups: { section: string; rows: { it: Item; i: number }[] }[] = []
  items.forEach((it, i) => {
    const g = groups[groups.length - 1]
    if (g?.section === it.section) g.rows.push({ it, i })
    else groups.push({ section: it.section, rows: [{ it, i }] })
  })
  const optionId = (i: number) => `search-option-${i}`

  // Filters offered as buttons: what is not responding, favourites, the groups, the most used tags.
  const chips = useMemo(() => {
    const out: { key: 'group' | 'tag' | 'is'; value: string; label: string; on: boolean }[] = []
    const troubled = index.filter((e) => ['down', 'warning', 'stale'].includes(health(e.app))).length
    if (troubled || query.is.includes('problem'))
      out.push({
        key: 'is',
        value: 'problem',
        label: `Needs attention (${troubled})`,
        on: query.is.includes('problem'),
      })
    if (index.some((e) => e.app.favorite))
      out.push({ key: 'is', value: 'favorite', label: 'Favorites', on: query.is.includes('favorite') })
    const used = new Set(index.map((e) => e.app.categoryId))
    for (const c of profile.categories.filter((c) => used.has(c.id)).slice(0, 6)) {
      const slug = slugOf(c.name)
      out.push({ key: 'group', value: slug, label: c.name, on: query.groups.includes(slug) })
    }
    const counts = new Map<string, number>()
    for (const e of index) for (const t of e.tags) counts.set(t, (counts.get(t) ?? 0) + 1)
    const tags = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 4)
    for (const [t] of tags) out.push({ key: 'tag', value: t, label: `#${t}`, on: query.tags.includes(t) })
    return out
  }, [index, health, query, profile.categories])

  const target = webSearchTarget(profile.settings.search)
  const countText = !typed
    ? ''
    : appCount === 0
      ? 'No application matches.'
      : `${appCount} application${appCount === 1 ? '' : 's'} found.`

  return (
    <search ref={wrap} className="relative z-30 mx-auto block w-full max-w-[720px]">
      <div
        // The ring for keyboard focus is drawn around the whole box, which is the shape the eye reads as the field.
        className={`glass flex h-[46px] items-center gap-3 rounded-[14px] px-4 transition-[border-color,box-shadow] duration-200 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[color-mix(in_oklch,var(--accent)_75%,transparent)] ${open ? '!border-line-2 shadow-[0_0_0_4px_color-mix(in_oklch,var(--accent)_10%,transparent),var(--shadow)]' : ''}`}
      >
        <SearchIcon size={16} className={open ? 'text-fg-2' : 'text-mute'} strokeWidth={2} aria-hidden />
        <input
          ref={input}
          value={q}
          onChange={(e) => {
            type(e.target.value)
            show()
          }}
          onFocus={show}
          onBlur={(e) => {
            // Tabbing away closes the results; a click is handled by the listener above.
            if (e.relatedTarget && !wrap.current?.contains(e.relatedTarget)) setOpen(false)
          }}
          onKeyDown={onKey}
          placeholder="Search applications, hosts and tags"
          aria-label="Search"
          autoComplete="off"
          spellCheck={false}
          role="combobox"
          data-focus-ring="none"
          aria-haspopup="listbox"
          aria-autocomplete="list"
          aria-expanded={listed}
          aria-controls="search-results"
          aria-activedescendant={listed && items[active] ? optionId(active) : undefined}
          className="h-full min-w-0 flex-1 bg-transparent text-[14px] text-fg outline-none placeholder:text-mute"
        />
        <span className="hidden items-center gap-1 sm:flex" aria-hidden>
          <kbd className="kbd">{mac ? '⌘' : 'Ctrl'}</kbd>
          <kbd className="kbd">K</kbd>
        </span>
      </div>
      {/* Read out after each change: how many were found. */}
      <div className="sr-only" role="status" aria-live="polite" data-search-count="">
        {open ? countText : ''}
      </div>
      <AnimatePresence>
        {open && (
          <motion.div
            ref={list}
            className="pop search-pop scroll absolute left-0 right-0 top-[52px] max-h-[min(62vh,520px)] overflow-y-auto rounded-[14px] p-1.5"
            initial={{ opacity: 0, y: -4, scale: 0.99 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -2 }}
            transition={{ duration: 0.12 }}
          >
            {chips.length > 0 && (
              // biome-ignore lint/a11y/useSemanticElements: a fieldset would bring its own layout; this only names the group
              <div className="roomy flex flex-wrap gap-1.5 px-1.5 pb-1.5 pt-1" role="group" aria-label="Filters">
                {chips.map((c) => (
                  <button
                    key={`${c.key}:${c.value}`}
                    type="button"
                    className={`btn !h-[26px] !rounded-full !px-2.5 !text-[11.5px] ${c.on ? 'on' : ''}`}
                    aria-pressed={c.on}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      type(toggleFilter(q, c.key, c.value))
                      input.current?.focus()
                    }}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
            )}
            <div id="search-results" role="listbox" aria-label="Search results">
              {groups.map((g) => (
                // biome-ignore lint/a11y/useSemanticElements: a group of options inside a listbox, not a set of form fields
                <div key={g.section} role="group" aria-label={g.section}>
                  <div className="eyebrow px-2.5 pb-1 pt-2" aria-hidden>
                    {g.section}
                  </div>
                  {g.rows.map(({ it, i }) => {
                    const on = i === active
                    return (
                      <button
                        key={it.kind === 'app' ? it.app.id : `${it.kind}${i}`}
                        type="button"
                        role="option"
                        id={optionId(i)}
                        aria-selected={on}
                        // Focus stays in the search box; the chosen result is announced from there.
                        tabIndex={-1}
                        data-i={i}
                        data-kind={it.kind}
                        onMouseDown={(e) => e.preventDefault()}
                        onMouseMove={() => setPicked(i)}
                        onClick={(e) => launch(it, e.metaKey || e.ctrlKey)}
                        className={`flex min-h-[44px] w-full items-center gap-3 rounded-[10px] px-2.5 py-[7px] text-left transition-colors ${on ? 'bg-surface-3' : ''}`}
                      >
                        {it.kind === 'app' ? (
                          <AppIcon app={it.app} size={28} />
                        ) : (
                          <span className="grid h-7 w-7 flex-none place-items-center rounded-[8px] bg-surface-3 text-fg-2">
                            {it.kind === 'web' ? <Globe size={14} aria-hidden /> : <Link2 size={14} aria-hidden />}
                          </span>
                        )}
                        <span className="min-w-0 flex-1">
                          <span className="line-clamp-2 text-[13px] font-medium [overflow-wrap:anywhere]">
                            {it.kind === 'app'
                              ? it.app.name
                              : it.kind === 'url'
                                ? it.url
                                : `Search the web with ${target.name} for “${it.query}”`}
                          </span>
                          <span className="line-clamp-2 text-[11.5px] text-mute [overflow-wrap:anywhere]">
                            {it.kind === 'app'
                              ? [cats.get(it.app.categoryId), it.app.url ? hostLabel(it.app.url) : 'No link']
                                  .filter(Boolean)
                                  .join(' · ')
                              : it.kind === 'url'
                                ? 'Opens this address in your browser.'
                                : `Sends what you typed to ${target.host || target.name}.`}
                          </span>
                        </span>
                        {it.kind === 'app' && (
                          <StatusBadge state={statusOf(it.app, status, profile.settings.demo, Date.now()).state} />
                        )}
                        {on && <CornerDownLeft size={13} className="flex-none text-mute" aria-hidden />}
                      </button>
                    )
                  })}
                </div>
              ))}
            </div>
            {typed && appCount === 0 && (
              <p className="px-2.5 py-3 text-[12.5px] leading-relaxed text-fg-2" data-search-empty="">
                No application matches{q.trim() ? ` “${q.trim()}”` : ''}.
                <span className="block text-[11.5px] text-mute">
                  {query.unknown.length
                    ? `“${query.unknown[0]}” is not a filter. Try is:down, is:up, is:unmonitored or is:favorite.`
                    : 'What you type here stays on this device. Pressing Enter does nothing.'}
                </span>
              </p>
            )}
            {!typed && items.length === 0 && (
              <p className="px-2.5 py-3 text-[12.5px] leading-relaxed text-mute">
                Type a name, a host or a tag. Narrow it down with group:media, tag:backup or is:down.
              </p>
            )}
            <div
              className="mt-1 hidden items-center gap-3 border-t border-line px-2.5 pb-1 pt-2 text-[11px] text-mute sm:flex"
              aria-hidden
            >
              <span>
                <kbd className="kbd">↑</kbd> <kbd className="kbd">↓</kbd> move
              </span>
              <span>
                <kbd className="kbd">↵</kbd> open
              </span>
              <span>
                <kbd className="kbd">{mac ? '⌘' : 'Ctrl'}</kbd> <kbd className="kbd">↵</kbd> new tab
              </span>
              <span className="ml-auto">
                <kbd className="kbd">esc</kbd> close
              </span>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </search>
  )
}

export function isTyping(t: EventTarget | null) {
  const el = t as HTMLElement | null
  return (
    !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)
  )
}
