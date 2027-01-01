import {
  AlertTriangle,
  ArrowLeft,
  Bookmark,
  Boxes,
  FileJson,
  FileSpreadsheet,
  FileUp,
  Globe,
  Link2,
  Network,
  ShieldCheck,
  Sparkles,
} from 'lucide-react'
import { useId, useMemo, useRef, useState } from 'react'
import { slug } from '../../shared/defaults.ts'
import type { AppEntry, ImportCandidate } from '../../shared/types.ts'
import { api } from '../api.ts'
import { AppIcon } from '../icons/AppIcon.tsx'
import { hostLabel, uid } from '../lib.ts'
import { useStore } from '../store.ts'
import { Modal } from './ui.tsx'

const SOURCES = [
  {
    kind: 'auto',
    label: 'Work it out for me',
    icon: <Sparkles size={15} aria-hidden />,
    hint: 'Paste or drop anything below and the format is detected.',
  },
  {
    kind: 'bookmarks',
    label: 'Browser bookmarks',
    icon: <Bookmark size={15} aria-hidden />,
    hint: 'In your browser: Bookmarks, Export bookmarks. Choose the HTML file it saves.',
  },
  {
    kind: 'homepage',
    label: 'Homepage config',
    icon: <FileJson size={15} aria-hidden />,
    hint: 'The services.yaml (or bookmarks.yaml) from a gethomepage.dev setup.',
  },
  {
    kind: 'compose',
    label: 'Docker Compose',
    icon: <Boxes size={15} aria-hidden />,
    hint: 'A compose file. Services with a published port or a proxy label become entries.',
  },
  {
    kind: 'proxy',
    label: 'Reverse proxy',
    icon: <Network size={15} aria-hidden />,
    hint: 'An Nginx Proxy Manager export (JSON), nginx server blocks, or a Caddyfile.',
  },
  {
    kind: 'dns',
    label: 'DNS records',
    icon: <Globe size={15} aria-hidden />,
    hint: 'Records you export yourself: a zone file, or lines such as "storage.home.example A 192.168.1.20".',
  },
  {
    kind: 'urls',
    label: 'List of addresses',
    icon: <Link2 size={15} aria-hidden />,
    hint: 'One address per line. Optionally "Name, address" or "Name | address".',
  },
  {
    kind: 'csv',
    label: 'CSV, JSON or YAML',
    icon: <FileSpreadsheet size={15} aria-hidden />,
    hint: 'Columns or keys called name, url, and optionally description, category, tags.',
  },
] as const

/** The address as it is shown in the review: a user name and password written into it are not repeated on screen. */
const withoutSignIn = (url: string) => url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/?#@\s]*@/i, '$1…@')

interface Row extends ImportCandidate {
  on: boolean
  key: string
}

/** The choice in the layout list that stands for "make a new one". */
const NEW_LAYOUT = '__new'

export function ImportWizard() {
  const open = useStore((s) => s.ui.importer)
  const profile = useStore((s) => s.profile)
  const profiles = useStore((s) => s.profiles)
  const { setUI, change, toast, switchProfile, setProfiles } = useStore()
  const [kind, setKind] = useState<string>('auto')
  const [text, setText] = useState('')
  const [filename, setFilename] = useState('')
  const [baseHost, setBaseHost] = useState('')
  const [rows, setRows] = useState<Row[] | null>(null)
  const [warnings, setWarnings] = useState<string[]>([])
  const [detected, setDetected] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [drag, setDrag] = useState(false)
  // Where the applications go: a layout that exists (this one unless chosen otherwise) or a new one.
  const [target, setTarget] = useState('')
  const [newName, setNewName] = useState('Imported')
  const file = useRef<HTMLInputElement>(null)
  const ids = useId()
  const source = SOURCES.find((s) => s.kind === kind)!
  const chosen = useMemo(() => rows?.filter((r) => r.on && !r.problem) ?? [], [rows])
  if (!profile) return null
  const targetId = target || profile.id
  const intoNew = targetId === NEW_LAYOUT
  const targetName = intoNew
    ? newName.trim() || 'Imported'
    : (profiles.find((p) => p.id === targetId)?.name ?? profile.name)

  const reset = () => {
    setText('')
    setFilename('')
    setRows(null)
    setWarnings([])
    setError('')
    setDetected('')
  }
  const close = () => {
    setUI({ importer: false })
    reset()
    setKind('auto')
    setTarget('')
    setNewName('Imported')
  }
  const read = async (f?: File) => {
    if (!f) return
    if (f.size > 4 * 1024 * 1024) {
      setError('That file is larger than 4 MB.')
      return
    }
    setText(await f.text())
    setFilename(f.name)
    setError('')
  }
  /** Reads the text into a list to review. It is compared with `against` to mark what is there already. */
  const parse = async (against = targetId) => {
    setBusy(true)
    setError('')
    try {
      const r = await api.parseImport({
        content: text,
        kind: kind === 'csv' ? 'auto' : kind,
        filename,
        baseHost: baseHost.trim() || undefined,
        profile: against === NEW_LAYOUT ? profile.id : against,
      })
      // A new layout holds nothing yet, so only repeats inside the list itself count there.
      const here = new Set(profile.apps.map((a) => a.id))
      const candidates =
        against === NEW_LAYOUT
          ? r.candidates.map((c) => (c.duplicateOf && here.has(c.duplicateOf) ? { ...c, duplicateOf: undefined } : c))
          : r.candidates
      // Unsafe links can never be ticked. Entries that repeat something, or do not look usable, start unticked.
      setRows(candidates.map((c, i) => ({ ...c, key: `${i}`, on: !c.problem && !c.duplicateOf && !c.note })))
      setWarnings(r.warnings)
      setDetected(r.kind)
      if (!r.candidates.length) {
        setRows(null)
        setError('Nothing that looks like an application was found in that.')
      }
    } catch (e: any) {
      setError(e?.message ?? 'That could not be read.')
    } finally {
      setBusy(false)
    }
  }
  const patch = (key: string, p: Partial<Row>) => setRows((rs) => rs!.map((r) => (r.key === key ? { ...r, ...p } : r)))
  const add = async () => {
    setBusy(true)
    setError('')
    try {
      // The applications go into the layout that was chosen; it is shown afterwards, so the result can be seen.
      if (intoNew) {
        const made = await api.createProfile(targetName)
        setProfiles(made.profiles)
        await switchProfile(made.profile.id)
      } else if (targetId !== profile.id) await switchProfile(targetId)
      if (useStore.getState().profile?.id !== (intoNew ? useStore.getState().profile?.id : targetId))
        throw new Error('That layout could not be opened.')
      const n = chosen.length
      const into = useStore.getState().profile?.name ?? targetName
      // One step: Undo takes the whole import back, groups it made included.
      change(
        (p) => {
          for (const r of chosen) {
            let categoryId = r.categoryId && p.categories.some((c) => c.id === r.categoryId) ? r.categoryId : ''
            if (!categoryId && r.categoryName) {
              const found = p.categories.find((c) => c.name.toLowerCase() === r.categoryName!.toLowerCase())
              if (found) categoryId = found.id
              else {
                let id = slug(r.categoryName) || uid('cat')
                while (p.categories.some((c) => c.id === id)) id += '-2'
                p.categories.push({ id, name: r.categoryName })
                categoryId = id
              }
            }
            if (!categoryId) {
              if (!p.categories.length) p.categories.push({ id: 'imported', name: 'Imported' })
              categoryId = p.categories[0].id
            }
            // Links only. No check is switched on and no destination is approved: an import contacts nothing.
            const app: AppEntry = {
              id: uid('app'),
              name: r.name.trim() || hostLabel(r.url),
              url: r.url,
              description: r.description,
              icon: r.icon,
              tags: r.tags,
              categoryId,
            }
            p.apps.push(app)
          }
        },
        `Imported ${n} application${n === 1 ? '' : 's'} into ${into}`,
      )
      close()
    } catch (e: any) {
      setError(e?.message ?? 'The applications could not be added.')
      toast(e?.message ?? 'The applications could not be added.', 'error')
    } finally {
      setBusy(false)
    }
  }

  const dupes = rows?.filter((r) => r.duplicateOf && !r.problem).length ?? 0
  const unsafe = rows?.filter((r) => r.problem).length ?? 0
  const usable = rows ? rows.length - unsafe : 0
  const existingIds = new Set(profile.apps.map((a) => a.id))
  return (
    <Modal
      open={open}
      onClose={close}
      width={rows ? 860 : 680}
      title="Import services"
      subtitle={
        rows
          ? `Step 2 of 2: review. Found ${rows.length}${detected ? ` in ${SOURCES.find((s) => s.kind === detected)?.label.toLowerCase() ?? detected}` : ''}. Nothing is added until you press Add.`
          : 'Step 1 of 2. Bring in what you already have. Nothing is added until you have reviewed it.'
      }
      footer={
        rows ? (
          <>
            <button
              type="button"
              className="btn ghost mr-auto"
              onClick={() => {
                setRows(null)
                setWarnings([])
                setError('')
              }}
            >
              <ArrowLeft size={13} aria-hidden />
              Back
            </button>
            <span className="mr-2 text-[11.5px] text-mute" role="status">
              {chosen.length} of {usable} ticked
            </span>
            <button type="button" className="btn primary" disabled={!chosen.length || busy} onClick={() => void add()}>
              Add {chosen.length || ''} to {targetName}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn ghost" onClick={close}>
              Cancel
            </button>
            <button type="button" className="btn primary" disabled={!text.trim() || busy} onClick={() => void parse()}>
              {busy ? 'Reading…' : 'Review'}
            </button>
          </>
        )
      }
    >
      {!rows ? (
        <div className="roomy space-y-3.5">
          {/* biome-ignore lint/a11y/useSemanticElements: a fieldset would bring its own layout; this only names the group */}
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4" role="group" aria-label="What you are importing">
            {SOURCES.map((s) => (
              <button
                type="button"
                key={s.kind}
                onClick={() => setKind(s.kind)}
                aria-pressed={kind === s.kind}
                className={`flex min-h-[44px] items-center gap-2 rounded-[10px] border px-2.5 py-2 text-left text-[12px] font-medium transition-colors ${kind === s.kind ? 'border-accent bg-surface-2 text-fg' : 'border-line text-fg-2 hover:border-line-2'}`}
              >
                <span className="text-mute">{s.icon}</span>
                {s.label}
              </button>
            ))}
          </div>
          <p className="text-[12px] leading-snug text-fg-2">{source.hint}</p>
          <div>
            <label className="label" htmlFor={`${ids}-content`}>
              Content to import
            </label>
            {/* biome-ignore lint/a11y/noStaticElementInteractions: dropping a file is a pointer shortcut; "Choose file" below does the same from the keyboard */}
            <div
              onDragOver={(e) => {
                e.preventDefault()
                setDrag(true)
              }}
              onDragLeave={() => setDrag(false)}
              onDrop={(e) => {
                e.preventDefault()
                setDrag(false)
                void read(e.dataTransfer.files?.[0])
              }}
              className={`rounded-[12px] border border-dashed transition-colors focus-within:border-accent ${drag ? 'border-accent bg-surface-2' : 'border-line-2'}`}
            >
              <textarea
                id={`${ids}-content`}
                className="scroll num block h-[190px] w-full resize-none rounded-t-[12px] bg-transparent p-3 text-[12px] leading-relaxed text-fg placeholder:text-mute"
                spellCheck={false}
                autoCapitalize="none"
                placeholder={
                  'Paste here, or drop a file.\n\nFilm Library, https://films.home.example\nhttp://192.168.1.20:8096\nstorage.home.example  A  192.168.1.20'
                }
                value={text}
                onChange={(e) => {
                  setText(e.target.value)
                  setFilename('')
                }}
                aria-describedby={`${ids}-content-help`}
                data-autofocus=""
              />
              <div className="flex flex-wrap items-center gap-2 border-t border-line px-3 py-2">
                <button type="button" className="btn" onClick={() => file.current?.click()}>
                  <FileUp size={13} aria-hidden />
                  Choose file
                </button>
                <span
                  id={`${ids}-content-help`}
                  className="min-w-0 flex-1 basis-[180px] text-[11.5px] leading-snug text-mute"
                >
                  {filename
                    ? `${filename} was read in this browser.`
                    : 'A file is read in this browser and sent only to your own FOCUS Home server.'}
                </span>
                {text && (
                  <button type="button" className="btn ghost ml-auto" onClick={reset}>
                    Clear
                  </button>
                )}
                <input
                  ref={file}
                  type="file"
                  hidden
                  aria-label="File to import"
                  accept=".html,.htm,.yaml,.yml,.json,.csv,.txt,.conf,.zone,Caddyfile,text/*"
                  onChange={(e) => {
                    void read(e.target.files?.[0])
                    e.target.value = ''
                  }}
                />
              </div>
            </div>
          </div>
          {(kind === 'compose' || kind === 'auto') && (
            <div>
              <label className="label" htmlFor={`${ids}-host`}>
                Host the containers run on (for Docker Compose)
              </label>
              <input
                id={`${ids}-host`}
                className="field num !text-[12.5px]"
                value={baseHost}
                onChange={(e) => setBaseHost(e.target.value)}
                placeholder="storage.home.example"
                spellCheck={false}
                autoCapitalize="none"
                aria-describedby={`${ids}-host-help`}
              />
              <span id={`${ids}-host-help`} className="mt-1 block text-[11px] leading-snug text-mute">
                Published ports become addresses on this host: storage.home.example gives
                http://storage.home.example:8080.
              </span>
            </div>
          )}
          <p className="access-note">
            <ShieldCheck size={14} className="mt-[3px] flex-none" aria-hidden />
            <span>
              FOCUS Home only reads what you give it here. It does not scan your network, it contacts none of the
              addresses, and it ignores any passwords or keys in the file.
            </span>
          </p>
          {error && (
            <p className="text-[12px] font-medium text-[var(--bad-ink,var(--bad))]" role="alert">
              {error}
            </p>
          )}
        </div>
      ) : (
        <div className="roomy space-y-3">
          <p className="access-note ok" data-nothing-contacted="">
            <ShieldCheck size={14} className="mt-[3px] flex-none" aria-hidden />
            <span>
              <b className="font-medium text-fg">Nothing will be contacted.</b> Importing adds links only: no check is
              switched on and no destination is approved. You can switch checks on later, one application at a time.
            </span>
          </p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor={`${ids}-target`}>
                Add to layout
              </label>
              <select
                id={`${ids}-target`}
                className="field"
                value={targetId}
                disabled={busy}
                onChange={(e) => {
                  setTarget(e.target.value)
                  // What counts as "already there" depends on the layout, so the list is read again.
                  void parse(e.target.value)
                }}
              >
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {p.id === profile.id ? ' (showing now)' : ''}
                  </option>
                ))}
                <option value={NEW_LAYOUT}>A new layout…</option>
              </select>
            </div>
            {intoNew && (
              <div>
                <label className="label" htmlFor={`${ids}-new`}>
                  Name of the new layout
                </label>
                <input
                  id={`${ids}-new`}
                  className="field"
                  value={newName}
                  maxLength={60}
                  onChange={(e) => setNewName(e.target.value)}
                />
              </div>
            )}
          </div>
          {warnings.length > 0 && (
            <div className="rounded-[10px] border border-[color-mix(in_oklch,var(--warn)_35%,transparent)] px-3 py-2 text-[11.5px] leading-snug text-fg-2">
              {warnings.map((w, i) => (
                <div key={i} className="flex gap-1.5">
                  <AlertTriangle size={12} className="mt-[2px] flex-none text-warn" aria-hidden />
                  {w}
                </div>
              ))}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-fg-2">
            <button
              type="button"
              className="btn !h-7"
              onClick={() => setRows((rs) => rs!.map((r) => ({ ...r, on: !r.note && !r.problem })))}
            >
              Tick all
            </button>
            <button
              type="button"
              className="btn !h-7"
              onClick={() => setRows((rs) => rs!.map((r) => ({ ...r, on: false })))}
            >
              Untick all
            </button>
            <span className="min-w-0 flex-1 basis-[200px]">
              {[
                dupes > 0 && `${dupes} already there or repeated: left unticked.`,
                unsafe > 0 && `${unsafe} with a link that is not safe: cannot be added.`,
              ]
                .filter(Boolean)
                .join(' ')}
            </span>
          </div>
          <ul className="divide-y divide-line rounded-[12px] border border-line" aria-label="Applications found">
            {rows.map((r) => {
              const label = r.name || r.url
              return (
                <li
                  key={r.key}
                  className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 px-2.5 py-2"
                  data-row={r.problem ? 'unsafe' : r.duplicateOf ? 'duplicate' : 'ok'}
                >
                  <span className="grid h-6 w-6 flex-none place-items-center [@media(max-width:639.98px),(pointer:coarse)]:h-11 [@media(max-width:639.98px),(pointer:coarse)]:w-9">
                    <input
                      type="checkbox"
                      className="h-4 w-4 accent-[var(--accent)]"
                      checked={r.on && !r.problem}
                      disabled={!!r.problem}
                      onChange={(e) => patch(r.key, { on: e.target.checked })}
                      aria-label={r.problem ? `${label} cannot be added` : `Include ${label}`}
                    />
                  </span>
                  <AppIcon app={{ name: r.name, icon: r.icon }} size={26} />
                  <div className="min-w-0 flex-1 basis-[180px]">
                    {r.problem ? (
                      <div className="text-[12.5px] font-medium text-fg-2 [overflow-wrap:anywhere]">{r.name}</div>
                    ) : (
                      <input
                        className="w-full rounded-[6px] bg-transparent text-[12.5px] font-medium hover:bg-surface-2 focus:bg-surface-2"
                        value={r.name}
                        onChange={(e) => patch(r.key, { name: e.target.value })}
                        aria-label={`Name for ${r.url}`}
                      />
                    )}
                    {/* The address is shown as text only. One that is not safe is never made into a link. */}
                    <div className="num text-[11px] text-mute [overflow-wrap:anywhere]">{withoutSignIn(r.url)}</div>
                    {r.problem && (
                      <div className="mt-0.5 flex gap-1 text-[11.5px] font-medium leading-snug text-[var(--bad-ink,var(--bad))]">
                        <AlertTriangle size={12} className="mt-[2px] flex-none" aria-hidden />
                        <span>Not added: {r.problem.reason}</span>
                      </div>
                    )}
                    {!r.problem && r.duplicateOf && (
                      <div className="mt-0.5 text-[11.5px] font-medium leading-snug text-[var(--warn-ink,var(--warn))]">
                        {existingIds.has(r.duplicateOf) && !intoNew
                          ? `Already in ${targetName}`
                          : !intoNew && targetId !== profile.id && !/^[a-z]+:/i.test(r.duplicateOf)
                            ? `Already in ${targetName}`
                            : 'Repeated in this list'}
                      </div>
                    )}
                    {!r.problem && r.note && (
                      <div className="mt-0.5 text-[11.5px] leading-snug text-[var(--warn-ink,var(--warn))]">
                        {r.note}
                      </div>
                    )}
                  </div>
                  {!r.problem && (
                    <select
                      className="field !h-8 !w-[168px] flex-none !text-[11.5px] max-sm:!w-full"
                      aria-label={`Group for ${label}`}
                      disabled={intoNew || targetId !== profile.id}
                      title={
                        intoNew || targetId !== profile.id
                          ? 'Groups are matched by name in the layout you chose'
                          : undefined
                      }
                      value={
                        r.categoryId && profile.categories.some((c) => c.id === r.categoryId)
                          ? r.categoryId
                          : r.categoryName
                            ? '__new'
                            : ''
                      }
                      onChange={(e) =>
                        patch(
                          r.key,
                          e.target.value === '__new' ? { categoryId: undefined } : { categoryId: e.target.value },
                        )
                      }
                    >
                      {r.categoryName &&
                        !profile.categories.some((c) => c.name.toLowerCase() === r.categoryName!.toLowerCase()) && (
                          <option value="__new">New: {r.categoryName}</option>
                        )}
                      {profile.categories.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  )}
                </li>
              )
            })}
          </ul>
          {error && (
            <p className="text-[12px] font-medium text-[var(--bad-ink,var(--bad))]" role="alert">
              {error}
            </p>
          )}
        </div>
      )}
    </Modal>
  )
}
