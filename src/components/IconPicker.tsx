import { Link2, Search, Type, Upload } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ApiError, api } from '../api.ts'
import { IconGlyph } from '../icons/AppIcon.tsx'
import { type CatalogIcon, loadCatalog, logoCount } from '../icons/logos.ts'
import { LUCIDE } from '../icons/lucide.ts'
import { fileToBase64 } from '../lib.ts'
import { useStore } from '../store.ts'

const LINE = Object.keys(LUCIDE).map((k) => ({ id: `lucide:${k}`, title: k.replace(/-/g, ' ') }))

/**
 * Pick a logo or line icon, upload an image, or keep a copy of one from an address. All stay on this server.
 * Brand logos are an optional part of a build, so the picker offers whatever this build holds. The logo
 * names are loaded when the picker first opens; the line icons are there at once.
 */
export function IconPicker({
  value,
  name,
  tint,
  siteUrl,
  onChange,
}: {
  value: string
  name: string
  tint: string
  siteUrl?: string
  onChange: (icon: string) => void
}) {
  const toast = useStore((s) => s.toast)
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  // Fetching a site's icon is the one thing here that contacts anything. The server first says which
  // destination that would be, contacting nothing; only the owner's go-ahead for exactly it fetches.
  const [ask, setAsk] = useState<{ url: string; destination: string } | null>(null)
  const [siteProblem, setSiteProblem] = useState('')
  const file = useRef<HTMLInputElement>(null)
  const grid = useRef<HTMLDivElement>(null)
  // The icons are one stop for the Tab key; the arrow keys move between them.
  const [cursor, setCursor] = useState(0)
  const [logos, setLogos] = useState<CatalogIcon[]>([])
  useEffect(() => {
    let open = true
    loadCatalog().then(
      (list) => open && setLogos(list),
      () => {}, // Without the catalogue the line icons, upload and the site's own icon still work.
    )
    return () => {
      open = false
    }
  }, [])
  const results = useMemo(() => {
    const t = q.trim().toLowerCase()
    const all = [...logos.map((c) => ({ id: c.id, title: c.title })), ...LINE]
    if (!t) {
      // Without a search, offer what matches the application's name first.
      const n = name.trim().toLowerCase().split(/\s+/)[0] ?? ''
      const near = n.length > 1 ? all.filter((i) => i.title.toLowerCase().includes(n) || i.id.includes(n)) : []
      return [...near, ...all.filter((i) => !near.includes(i))].slice(0, 48)
    }
    return all.filter((i) => i.title.toLowerCase().includes(t) || i.id.includes(t)).slice(0, 72)
  }, [q, name, logos])

  const chosen = results.findIndex((i) => i.id === value)
  const stop = Math.min(results.length - 1, chosen >= 0 && cursor === 0 ? chosen : cursor)
  const onGridKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const items = [...(grid.current?.querySelectorAll<HTMLElement>('[role="radio"]') ?? [])]
    const at = items.indexOf(document.activeElement as HTMLElement)
    if (at < 0) return
    // How many sit in one row, from where they actually are.
    const top = items[0].offsetTop
    const perRow = Math.max(
      1,
      items.findIndex((el) => el.offsetTop !== top),
    )
    const cols = perRow < 1 ? items.length : perRow
    const to =
      e.key === 'ArrowRight'
        ? at + 1
        : e.key === 'ArrowLeft'
          ? at - 1
          : e.key === 'ArrowDown'
            ? at + cols
            : e.key === 'ArrowUp'
              ? at - cols
              : e.key === 'Home'
                ? 0
                : e.key === 'End'
                  ? items.length - 1
                  : -1
    if (to < 0 || to >= items.length) {
      if (e.key.startsWith('Arrow')) e.preventDefault()
      return
    }
    e.preventDefault()
    setCursor(to)
    items[to].focus()
  }
  let host = ''
  try {
    host = siteUrl ? new URL(siteUrl).host : ''
  } catch {
    /* not an address yet */
  }

  const upload = async (f?: File) => {
    if (!f) return
    setBusy(true)
    try {
      onChange((await api.uploadImage(await fileToBase64(f), f.type || 'image/png')).icon)
    } catch (e: any) {
      toast(e?.message ?? 'The image could not be saved.', 'error')
    } finally {
      setBusy(false)
    }
  }
  const siteFailed = (e: unknown) => {
    const code = e instanceof ApiError ? e.code : ''
    setSiteProblem(
      code === 'not_approved'
        ? 'That address is on your home network and is not an approved destination, so it was not contacted. You can approve it under Settings, Monitoring.'
        : code === 'redirect'
          ? 'The site answered with a redirect to somewhere else. It was not followed, and no icon was kept.'
          : ((e as Error)?.message ?? 'No icon was found at that address.'),
    )
  }
  /** First press: ask the server where it would go. Nothing is contacted. */
  const fromSite = async () => {
    if (!siteUrl) return
    setBusy(true)
    setSiteProblem('')
    setAsk(null)
    try {
      const url = `${new URL(siteUrl).origin}/favicon.ico`
      try {
        await api.fetchIcon(url)
      } catch (e) {
        if (e instanceof ApiError && e.code === 'confirm_destination' && typeof e.data?.destination === 'string')
          setAsk({ url, destination: e.data.destination })
        else siteFailed(e)
      }
    } catch (e) {
      siteFailed(e)
    } finally {
      setBusy(false)
    }
  }
  /** The go-ahead for exactly the destination that was shown. */
  const contactSite = async () => {
    if (!ask) return
    setBusy(true)
    try {
      onChange((await api.fetchIcon(ask.url, ask.destination)).icon)
      setAsk(null)
    } catch (e) {
      setAsk(null)
      siteFailed(e)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="roomy rounded-[12px] border border-line bg-surface p-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[160px] flex-1">
          <Search
            size={13}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-mute"
            aria-hidden
          />
          <input
            className="field !pl-8"
            placeholder={
              logoCount ? `Search ${logoCount + LINE.length} logos and icons` : `Search ${LINE.length} icons`
            }
            value={q}
            onChange={(e) => {
              setQ(e.target.value)
              setCursor(0)
            }}
            aria-label="Search icons"
          />
        </div>
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => file.current?.click()}
          title="Upload an image (SVG, PNG, JPEG, WebP; up to 512 KB)"
        >
          <Upload size={13} aria-hidden />
          Upload
        </button>
        {/* The only button here that can lead to contacting the application. It asks first. */}
        <button
          type="button"
          className="btn"
          disabled={busy || !host}
          aria-expanded={!!ask}
          onClick={() => void fromSite()}
          title={
            host
              ? 'Use the icon the site itself shows. You are asked before anything is contacted.'
              : 'Enter the address first'
          }
        >
          <Link2 size={13} aria-hidden />
          From site
        </button>
        <button
          type="button"
          className={`btn icon ${value === '' ? 'on' : ''}`}
          onClick={() => onChange('')}
          title="Use the first letters of the name"
          aria-label="Use the first letters of the name"
          aria-pressed={value === ''}
        >
          <Type size={13} aria-hidden />
        </button>
        <input
          ref={file}
          type="file"
          accept="image/svg+xml,image/png,image/jpeg,image/webp,image/gif,image/x-icon"
          hidden
          onChange={(e) => {
            void upload(e.target.files?.[0])
            e.target.value = ''
          }}
        />
      </div>
      {ask && (
        // biome-ignore lint/a11y/useSemanticElements: a fieldset would bring its own layout; this only names the question
        <div
          className="access-note mt-2 flex-wrap items-center"
          role="group"
          aria-label="Fetch the icon from the site"
          data-icon-ask=""
        >
          <p className="min-w-0 flex-1 basis-[220px]">
            FOCUS will contact <b className="num font-medium text-fg [overflow-wrap:anywhere]">{ask.destination}</b>{' '}
            once to read its icon. Nothing else is contacted and redirects are not followed.
          </p>
          <span className="flex flex-wrap gap-2">
            <button type="button" className="btn ghost" disabled={busy} onClick={() => setAsk(null)}>
              Do not contact it
            </button>
            <button
              type="button"
              className="btn on"
              disabled={busy}
              onClick={() => void contactSite()}
              data-autofocus=""
            >
              Contact it once
            </button>
          </span>
        </div>
      )}
      {siteProblem && (
        <p
          className="mt-2 text-[12px] font-medium leading-snug text-[var(--bad-ink,var(--bad))]"
          role="alert"
          data-icon-problem=""
        >
          {siteProblem}
        </p>
      )}
      <div
        ref={grid}
        role="radiogroup"
        aria-label="Icons. Use the arrow keys to move, Space to choose."
        onKeyDown={onGridKey}
        className="scroll mt-2 grid max-h-[132px] grid-cols-[repeat(auto-fill,minmax(36px,1fr))] gap-1 overflow-y-auto p-0.5 pr-1"
      >
        {results.map((i, n) => (
          // biome-ignore lint/a11y/useSemanticElements: one of several hundred pictures to choose from, walked with the arrow keys
          <button
            type="button"
            role="radio"
            key={i.id}
            title={i.title}
            aria-label={i.title}
            aria-checked={value === i.id}
            tabIndex={n === Math.max(0, stop) ? 0 : -1}
            onFocus={() => setCursor(n)}
            onClick={() => onChange(i.id)}
            className={`grid aspect-square place-items-center rounded-[9px] border transition-colors ${value === i.id ? 'border-accent bg-surface-3' : 'border-transparent hover:bg-surface-3'}`}
          >
            <IconGlyph icon={i.id} name={i.title} size={20} tint={i.id.startsWith('lucide:') ? tint : undefined} />
          </button>
        ))}
        {results.length === 0 && (
          <p className="col-span-full py-4 text-center text-[12px] text-mute">
            Nothing matches. Upload an image or use the site's own icon.
          </p>
        )}
      </div>
      {logoCount === 0 && (
        <p className="mt-2 text-[11px] text-mute">
          This build comes without brand logos. Pick a line icon, upload an image or use the site's own icon.
        </p>
      )}
    </div>
  )
}
