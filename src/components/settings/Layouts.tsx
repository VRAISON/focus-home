import { Download, Trash2, Upload } from 'lucide-react'
import { useRef, useState } from 'react'
import { api } from '../../api.ts'
import { useStore } from '../../store.ts'
import { ShareSection } from '../share/ShareSection.tsx'
import { ConfirmButton, Row } from '../ui.tsx'

export function Layouts() {
  const { profiles, profile, switchProfile, setProfiles, toast, load, setGate, setUI } = useStore()
  const [name, setName] = useState('')
  const [from, setFrom] = useState('')
  const file = useRef<HTMLInputElement>(null)
  const create = async () => {
    if (!name.trim()) return
    try {
      const r = await api.createProfile(name.trim(), from || undefined)
      setProfiles(r.profiles)
      setName('')
      await switchProfile(r.profile.id)
    } catch (e: any) {
      toast(e?.message ?? 'Could not create the layout.', 'error')
    }
  }
  const restore = async (f?: File) => {
    if (!f) return
    try {
      const r = await api.importConfig(await f.text(), false)
      setProfiles(r.profiles)
      await load(profile?.id)
      toast(`${r.imported} layout${r.imported === 1 ? '' : 's'} loaded from ${f.name}`)
    } catch (e: any) {
      toast(e?.message ?? 'That file could not be read.', 'error')
    }
  }
  return (
    <>
      <p className="mb-3 text-[12px] leading-relaxed text-mute">
        A layout is a complete dashboard: its own applications, groups and look. Use one per person or per purpose. Each
        browser remembers the layout it last chose; new visitors get the default.
      </p>
      <div className="mb-4 divide-y divide-line rounded-[12px] border border-line">
        {profiles.map((p) => (
          <div key={p.id} className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 px-3 py-2">
            <div className="min-w-0 flex-1 basis-[150px]">
              <div className="text-[12.5px] font-medium [overflow-wrap:anywhere]">
                {p.name}
                {p.isDefault && <span className="chip ml-1.5">Default</span>}
                {p.id === profile?.id && <span className="chip live ml-1.5">Showing</span>}
              </div>
              <div className="text-[11px] text-mute">
                {p.apps} application{p.apps === 1 ? '' : 's'}
              </div>
            </div>
            {p.id !== profile?.id && (
              <button type="button" className="btn" onClick={() => void switchProfile(p.id)}>
                Show
              </button>
            )}
            {!p.isDefault && (
              <button
                type="button"
                className="btn ghost"
                title="New visitors see this layout"
                onClick={async () => {
                  try {
                    setProfiles((await api.makeDefault(p.id)).profiles)
                  } catch (e: any) {
                    toast(e?.message, 'error')
                  }
                }}
              >
                Make default
              </button>
            )}
            {!p.isDefault && profiles.length > 1 && (
              <ConfirmButton
                className="btn ghost danger icon !h-7 !w-7"
                label={`Delete ${p.name}`}
                title="Delete this layout and its applications"
                confirmLabel="Delete for good"
                onConfirm={async () => {
                  try {
                    const r = await api.deleteProfile(p.id)
                    setProfiles(r.profiles)
                    if (p.id === profile?.id)
                      await switchProfile(r.profiles.find((x) => x.isDefault)?.id ?? r.profiles[0].id)
                  } catch (e: any) {
                    toast(e?.message, 'error')
                  }
                }}
              >
                <Trash2 size={13} aria-hidden />
              </ConfirmButton>
            )}
          </div>
        ))}
      </div>
      <h3 className="eyebrow mb-2">New layout</h3>
      <div className="mb-5 flex flex-wrap gap-2">
        <input
          className="field min-w-[150px] flex-1"
          placeholder="Name, for example Family"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void create()
          }}
          aria-label="New layout name"
        />
        <select
          className="field !w-44 max-w-full flex-1 sm:flex-none"
          value={from}
          onChange={(e) => setFrom(e.target.value)}
          aria-label="Start from"
        >
          <option value="">Start empty</option>
          {profiles.map((p) => (
            <option key={p.id} value={p.id}>
              Copy of {p.name}
            </option>
          ))}
          <option value="demo">The example layout</option>
        </select>
        <button type="button" className="btn primary" disabled={!name.trim()} onClick={create}>
          Create
        </button>
      </div>
      <div className="mb-5 rounded-[12px] border border-line px-3">
        <Row title="Ways to start" help="Start an empty layout, open the example, or import what you already have.">
          <button
            type="button"
            className="btn"
            onClick={() => {
              setUI({ settings: null })
              setGate('welcome')
            }}
          >
            Show the choices
          </button>
        </Row>
      </div>
      <ShareSection />
      <h3 className="eyebrow mb-2">Backup and restore</h3>
      <div className="rounded-[12px] border border-line px-3">
        <Row title="Export everything" help="All layouts in one file. Integration keys are not included.">
          <div className="flex flex-wrap gap-1.5">
            <a className="btn" href="/api/export?format=yaml" download>
              <Download size={13} aria-hidden />
              YAML
            </a>
            <a className="btn" href="/api/export?format=json" download>
              <Download size={13} aria-hidden />
              JSON
            </a>
          </div>
        </Row>
        <div className="h-px bg-line" />
        <Row title="Load a file" help="Layouts in the file replace layouts with the same id; others are kept.">
          <button type="button" className="btn" onClick={() => file.current?.click()}>
            <Upload size={13} aria-hidden />
            Choose file
          </button>
          <input
            ref={file}
            type="file"
            accept=".yaml,.yml,.json,text/yaml,application/json"
            hidden
            onChange={(e) => {
              void restore(e.target.files?.[0])
              e.target.value = ''
            }}
          />
        </Row>
      </div>
      <p className="mt-3 text-[11.5px] leading-snug text-mute">
        The same content is kept in <span className="num">focus.yaml</span> in the data folder. Edit that file by hand
        and the dashboard picks the change up within a few seconds.
      </p>
    </>
  )
}
