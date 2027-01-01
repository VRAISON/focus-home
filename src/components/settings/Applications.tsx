import { Eye, EyeOff, FileUp, Pencil, Plus, Star } from 'lucide-react'
import { useState } from 'react'
import { AppIcon } from '../../icons/AppIcon.tsx'
import { hostLabel } from '../../lib.ts'
import { useStore } from '../../store.ts'

export function Applications() {
  const profile = useStore((s) => s.profile!)
  const { setUI, upsertApp, toggleFavorite } = useStore()
  const [q, setQ] = useState('')
  const cats = new Map(profile.categories.map((c) => [c.id, c.name]))
  const list = profile.apps.filter(
    (a) => !q || `${a.name} ${a.url} ${cats.get(a.categoryId)}`.toLowerCase().includes(q.toLowerCase()),
  )
  const hidden = profile.apps.filter((a) => a.hidden).length
  return (
    <>
      <div className="mb-3 flex flex-wrap gap-2">
        <button type="button" className="btn primary" onClick={() => setUI({ editor: {} })}>
          <Plus size={14} aria-hidden />
          Add application
        </button>
        <button type="button" className="btn" onClick={() => setUI({ importer: true, settings: null })}>
          <FileUp size={14} aria-hidden />
          Import
        </button>
        <button type="button" className="btn" onClick={() => setUI({ edit: true, settings: null })}>
          <Pencil size={13} aria-hidden />
          Arrange on the dashboard
        </button>
      </div>
      <input
        className="field mb-2"
        placeholder={`Filter ${profile.apps.length} applications`}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        aria-label="Filter applications"
      />
      {hidden > 0 && (
        <p className="mb-2 text-[11.5px] text-mute">
          {hidden} hidden from the dashboard. Use the eye button to show one again.
        </p>
      )}
      <div className="divide-y divide-line rounded-[12px] border border-line">
        {list.map((a) => (
          <div
            key={a.id}
            className="flex items-center gap-1.5 px-2.5 py-1.5 sm:gap-2.5"
            data-hidden={a.hidden || undefined}
          >
            <AppIcon app={a} size={26} />
            <button
              type="button"
              className="min-h-[44px] min-w-0 flex-1 text-left sm:min-h-0"
              onClick={() => setUI({ editor: { app: a } })}
            >
              <span className={`block truncate text-[12.5px] font-medium ${a.hidden ? 'text-mute' : ''}`}>
                {a.name}
                {a.hidden && <span className="chip ml-1.5">Hidden</span>}
                {a.demo && <span className="chip demo ml-1.5">Example</span>}
              </span>
              <span className="block truncate text-[11px] text-mute">
                {cats.get(a.categoryId) ?? 'No group'} · {a.url ? hostLabel(a.url) : 'No link'}
              </span>
            </button>
            <button
              type="button"
              className="btn ghost icon !h-7 !w-7"
              title={a.favorite ? 'Remove from favorites' : 'Add to favorites'}
              aria-label={`${a.favorite ? 'Remove from favorites' : 'Add to favorites'}: ${a.name}`}
              aria-pressed={!!a.favorite}
              onClick={() => toggleFavorite(a.id)}
            >
              <Star
                aria-hidden
                size={13}
                fill={a.favorite ? 'currentColor' : 'none'}
                style={a.favorite ? { color: 'var(--warn)' } : undefined}
              />
            </button>
            <button
              type="button"
              className="btn ghost icon !h-7 !w-7"
              title={a.hidden ? 'Show on the dashboard' : 'Hide from the dashboard'}
              aria-label={`${a.hidden ? 'Show on the dashboard' : 'Hide from the dashboard'}: ${a.name}`}
              aria-pressed={!!a.hidden}
              onClick={() => upsertApp({ ...a, hidden: !a.hidden || undefined })}
            >
              {a.hidden ? <EyeOff size={13} aria-hidden /> : <Eye size={13} aria-hidden />}
            </button>
            <button
              type="button"
              className="btn ghost icon !h-7 !w-7"
              title="Edit"
              aria-label={`Edit ${a.name}`}
              onClick={() => setUI({ editor: { app: a } })}
            >
              <Pencil size={13} aria-hidden />
            </button>
          </div>
        ))}
        {list.length === 0 && (
          <p className="px-3 py-6 text-center text-[12px] text-mute">
            {profile.apps.length
              ? 'Nothing matches.'
              : 'No applications yet. Add one, or import what you already have.'}
          </p>
        )}
      </div>
    </>
  )
}
