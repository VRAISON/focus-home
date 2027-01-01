// "Add from a file or recipe": pick a recipe that ships with FOCUS Home, or a share file someone
// gave you; see what it would create and what is left out; then create it as a NEW layout.
// Nothing that exists is overwritten, and nothing is contacted.
//
// A share file can come from a stranger. Its name, description and labels are shown as plain text.
import { Check, Info, Upload } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import type { AppEntry, Profile } from '../../../shared/types.ts'
import { api, type SharePreview, type ShareRecipe, type ShareSource } from '../../api.ts'
import { useStore } from '../../store.ts'
import { Problem, problemText } from '../access/parts.tsx'
import { Outside } from '../assistant/parts.tsx'
import { Modal } from '../ui.tsx'
import { NOT_A_BACKUP, SHARE_MAX_BYTES } from './text.ts'

const FILE = '__file__'
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export function AddLayoutDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const layouts = useStore((s) => s.profiles)
  const current = useStore((s) => s.profile)
  const [recipes, setRecipes] = useState<ShareRecipe[] | null>(null)
  const [picked, setPicked] = useState('')
  const [text, setText] = useState('')
  const [fileName, setFileName] = useState('')
  const [preview, setPreview] = useState<SharePreview | null>(null)
  const [name, setName] = useState('')
  const [sourceId, setSourceId] = useState('')
  const [sourceApps, setSourceApps] = useState<AppEntry[]>([])
  const [slots, setSlots] = useState<Record<string, string>>({})
  const [placeholders, setPlaceholders] = useState(false)
  const [made, setMade] = useState<Profile | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const file = useRef<HTMLInputElement>(null)
  const formId = useId()
  const ids = { text: useId(), name: useId(), source: useId() }

  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the dialog opens
  useEffect(() => {
    if (!open) return
    setPicked('')
    setText('')
    setFileName('')
    setPreview(null)
    setMade(null)
    setError('')
    setPlaceholders(false)
    setSourceId(current?.id ?? '')
    api
      .shareRecipes()
      .then((r) => setRecipes(r.recipes))
      .catch((err) => setError(problemText(err)))
  }, [open])

  const source = (): ShareSource => (picked === FILE ? { content: text } : { recipe: picked })

  /** Asks the server what the chosen file would create. For a recipe, also which of your apps fit its slots. */
  const look = async (fromLayout: string) => {
    if (busy) return
    if (!picked) return setError('Choose a recipe, or a share file.')
    if (picked === FILE && !text.trim()) return setError('Choose a share file, or paste its text.')
    if (picked === FILE && new Blob([text]).size > SHARE_MAX_BYTES)
      return setError('This file is too large to be a FOCUS Home share file.')
    setBusy(true)
    setError('')
    try {
      const { preview: p } = await api.sharePreview({ ...source(), sourceLayoutId: fromLayout || undefined })
      let apps: AppEntry[] = []
      if (p.kind === 'recipe' && fromLayout)
        apps = (fromLayout === current?.id ? current.apps : (await api.state(fromLayout)).profile.apps).filter(
          (a) => !a.hidden,
        )
      setSourceApps(apps)
      setSlots(Object.fromEntries(p.slots.map((s) => [s.key, s.suggestedAppId ?? ''])))
      setName((n) => (preview ? n : p.willCreate.layoutName))
      setPreview(p)
    } catch (err) {
      setError(problemText(err))
    } finally {
      setBusy(false)
    }
  }

  const create = async (e: React.FormEvent) => {
    e.preventDefault()
    if (busy || !preview) return
    setBusy(true)
    setError('')
    try {
      const r = await api.shareApply({
        ...source(),
        name: name.trim() || undefined,
        ...(preview.kind === 'recipe'
          ? {
              sourceLayoutId: sourceId || undefined,
              slots: Object.fromEntries(Object.entries(slots).map(([k, v]) => [k, v || null])),
              placeholders,
            }
          : {}),
      })
      useStore.getState().setProfiles(r.profiles)
      setMade(r.profile)
    } catch (err) {
      setError(problemText(err))
    } finally {
      setBusy(false)
    }
  }

  const readFile = async (f?: File) => {
    if (!f) return
    if (f.size > SHARE_MAX_BYTES) return setError('This file is too large to be a FOCUS Home share file.')
    setText(await f.text())
    setFileName(f.name)
    setPicked(FILE)
    setError('')
  }

  const step = made ? 'done' : preview ? 'preview' : 'choose'
  const body = useRef<HTMLDivElement>(null)
  const shownStep = useRef(step)
  // Moving on replaces the button that was pressed: focus goes to the first thing of the new step.
  useEffect(() => {
    if (!open || shownStep.current === step) {
      shownStep.current = step
      return
    }
    shownStep.current = step
    const panel = body.current?.closest<HTMLElement>('[role="dialog"]')
    const next =
      step === 'done'
        ? panel?.querySelector<HTMLElement>('[data-autofocus]')
        : body.current?.querySelector<HTMLElement>('input:not([type="hidden"]), select, textarea, button')
    ;(next ?? panel)?.focus()
  }, [step, open])
  const filled = Object.values(slots).filter(Boolean).length

  return (
    <Outside>
      <Modal
        open={open}
        onClose={onClose}
        title={
          step === 'done'
            ? 'Layout created'
            : step === 'preview'
              ? 'Check what will be created'
              : 'Add from a file or recipe'
        }
        subtitle={step === 'choose' ? 'Makes a new layout. Nothing you have is overwritten.' : undefined}
        width={620}
        footer={
          <div className="roomy contents">
            {step === 'choose' && (
              <>
                <button type="button" className="btn ghost" onClick={onClose}>
                  Cancel
                </button>
                <button type="button" className="btn primary" disabled={busy} onClick={() => void look(sourceId)}>
                  {busy ? 'Reading…' : 'Continue'}
                </button>
              </>
            )}
            {step === 'preview' && (
              <>
                <button
                  type="button"
                  className="btn ghost mr-auto"
                  onClick={() => {
                    setPreview(null)
                    setError('')
                  }}
                >
                  Back
                </button>
                <button type="submit" form={formId} className="btn primary" disabled={busy}>
                  {busy ? 'Creating…' : 'Create the new layout'}
                </button>
              </>
            )}
            {step === 'done' && made && (
              <>
                <button type="button" className="btn ghost" onClick={onClose}>
                  Close
                </button>
                <button
                  type="button"
                  className="btn primary"
                  data-autofocus=""
                  onClick={async () => {
                    const { switchProfile, setUI } = useStore.getState()
                    await switchProfile(made.id)
                    onClose()
                    setUI({ settings: null })
                  }}
                >
                  Open the new layout
                </button>
              </>
            )}
          </div>
        }
      >
        <div ref={body} className="roomy" data-add-step={step}>
          {step === 'choose' && (
            <div className="space-y-4">
              <fieldset>
                <legend className="label">Start from</legend>
                <div className="divide-y divide-line rounded-[11px] border border-line px-3">
                  {!recipes && !error && <p className="py-2 text-[12.5px] text-fg-2">Loading…</p>}
                  {recipes?.map((r) => (
                    <label key={r.id} className="check-row !items-start py-2" data-recipe={r.id}>
                      <input
                        type="radio"
                        name={`${formId}-source`}
                        className="mt-[3px]"
                        checked={picked === r.id}
                        onChange={() => setPicked(r.id)}
                      />
                      <span className="min-w-0">
                        <span className="block break-words font-medium">{r.name}</span>
                        <span className="mt-0.5 block text-[11.5px] leading-snug text-fg-2">{r.description}</span>
                        <span className="mt-0.5 block text-[11.5px] leading-snug text-fg-2">
                          {r.kind === 'recipe'
                            ? `Recipe: ${count(r.entries, 'slot')} to fill with your own apps, in ${count(r.groups.length, 'group')}.`
                            : `Example layout: ${count(r.entries, 'app')} in ${count(r.groups.length, 'group')}, without addresses.`}
                        </span>
                      </span>
                    </label>
                  ))}
                  <label className="check-row !items-start py-2" data-recipe="file">
                    <input
                      type="radio"
                      name={`${formId}-source`}
                      className="mt-[3px]"
                      checked={picked === FILE}
                      onChange={() => setPicked(FILE)}
                    />
                    <span className="min-w-0">
                      <span className="block font-medium">A share file someone gave you</span>
                      <span className="mt-0.5 block text-[11.5px] leading-snug text-fg-2">
                        A file whose name ends in .focus-layout.json or .focus-recipe.json.
                      </span>
                    </span>
                  </label>
                </div>
              </fieldset>
              {picked === FILE && (
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button type="button" className="btn" onClick={() => file.current?.click()}>
                      <Upload size={13} aria-hidden />
                      Choose file
                    </button>
                    {fileName && <span className="min-w-0 break-all text-[12px] text-fg-2">{fileName}</span>}
                    <input
                      ref={file}
                      type="file"
                      accept=".json,application/json"
                      hidden
                      onChange={(e) => {
                        void readFile(e.target.files?.[0])
                        e.target.value = ''
                      }}
                    />
                  </div>
                  <label className="label mt-3" htmlFor={ids.text}>
                    Or paste the text of the file
                  </label>
                  <textarea
                    id={ids.text}
                    className="field num !h-auto py-2 !text-[11.5px]"
                    rows={6}
                    spellCheck={false}
                    value={text}
                    onChange={(e) => {
                      setText(e.target.value)
                      setFileName('')
                    }}
                  />
                </div>
              )}
              <p className="text-[11.5px] leading-snug text-fg-2">{NOT_A_BACKUP}</p>
              {error && <Problem>{error}</Problem>}
            </div>
          )}

          {step === 'preview' && preview && (
            <form id={formId} onSubmit={create} className="space-y-4" noValidate>
              <div className="rounded-[12px] border border-line-2 bg-surface px-3 py-2.5">
                <p className="text-[11.5px] font-medium text-fg-2">
                  From the file ({preview.kind === 'recipe' ? 'a recipe' : 'a layout'})
                </p>
                <p className="mt-1 break-words text-[14px] font-semibold text-fg">{preview.name}</p>
                {preview.description && (
                  <p className="mt-0.5 break-words text-[12.5px] leading-relaxed text-fg-2">{preview.description}</p>
                )}
              </div>

              <div>
                <label className="label" htmlFor={ids.name}>
                  Name of the new layout
                </label>
                <input
                  id={ids.name}
                  className="field"
                  value={name}
                  maxLength={80}
                  autoComplete="off"
                  onChange={(e) => setName(e.target.value)}
                />
              </div>

              <section aria-label="What will be created">
                <h3 className="text-[13px] font-semibold">What will be created</h3>
                <p className="mt-1 text-[12.5px] leading-relaxed text-fg-2" data-will-create="">
                  A new layout with{' '}
                  {preview.kind === 'recipe'
                    ? `${count(filled + (placeholders ? preview.slots.length - filled : 0), 'app')} (${filled} of ${count(preview.slots.length, 'slot')} filled)`
                    : count(preview.willCreate.apps, 'app')}{' '}
                  in up to {count(preview.willCreate.groups.length, 'group')}. Nothing you have is changed.
                </p>
                <ul className="mt-1.5 flex flex-wrap gap-1.5">
                  {preview.willCreate.groups.map((g) => (
                    <li key={g.name} className="state max-w-full !h-auto !whitespace-normal break-words py-0.5">
                      {g.name} · {g.apps}
                    </li>
                  ))}
                </ul>
              </section>

              {preview.kind === 'recipe' && (
                <section aria-label="Fill the slots">
                  <h3 className="text-[13px] font-semibold">Fill the slots with your own apps</h3>
                  {layouts.length > 1 && (
                    <div className="mt-2">
                      <label className="label" htmlFor={ids.source}>
                        Take apps from
                      </label>
                      <select
                        id={ids.source}
                        className="field"
                        value={sourceId}
                        onChange={(e) => {
                          setSourceId(e.target.value)
                          void look(e.target.value)
                        }}
                      >
                        {layouts.map((l) => (
                          <option key={l.id} value={l.id}>
                            {l.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <ul className="mt-2 divide-y divide-line rounded-[12px] border border-line px-3">
                    {preview.slots.map((s) => (
                      <li key={s.key} className="grid gap-x-3 gap-y-1 py-2 sm:grid-cols-[1fr_200px] sm:items-center">
                        <label htmlFor={`${formId}-${s.key}`} className="min-w-0">
                          <span className="block break-words text-[12.5px] font-medium text-fg">{s.label}</span>
                          <span className="block break-words text-[11.5px] leading-snug text-fg-2">
                            In “{s.group}”{s.hint ? ` · ${s.hint}` : ''}
                          </span>
                        </label>
                        <select
                          id={`${formId}-${s.key}`}
                          className="field"
                          value={slots[s.key] ?? ''}
                          onChange={(e) => setSlots((now) => ({ ...now, [s.key]: e.target.value }))}
                        >
                          <option value="">Leave empty</option>
                          {sourceApps.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.name}
                            </option>
                          ))}
                        </select>
                      </li>
                    ))}
                  </ul>
                  <label className="check-row mt-1">
                    <input type="checkbox" checked={placeholders} onChange={(e) => setPlaceholders(e.target.checked)} />
                    <span>Make an empty entry, named after the slot, for each slot I leave empty</span>
                  </label>
                </section>
              )}

              <section aria-label="Left out and good to know">
                <h3 className="text-[13px] font-semibold">Left out, and good to know</h3>
                <ul className="mt-1.5 space-y-1 text-[12.5px] leading-relaxed text-fg-2" data-import-notes="">
                  {[...preview.conflicts.map((c) => c.message), ...preview.notes].map((line) => (
                    <li key={line} className="flex items-start gap-1.5">
                      <Info size={13} className="mt-[3px] flex-none text-mute" aria-hidden />
                      <span className="min-w-0 break-words">{line}</span>
                    </li>
                  ))}
                  <li className="flex items-start gap-1.5">
                    <Info size={13} className="mt-[3px] flex-none text-mute" aria-hidden />
                    <span>
                      A share file never carries check settings, passwords, keys or uploaded images, so none are
                      created.
                    </span>
                  </li>
                </ul>
              </section>
              {error && <Problem>{error}</Problem>}
            </form>
          )}

          {step === 'done' && made && (
            <div data-created={made.id}>
              <p className="flex items-start gap-2 text-[13px] font-medium text-fg">
                <Check size={15} className="mt-[2px] flex-none text-ok" aria-hidden />
                <span className="min-w-0 break-words">
                  “{made.name}” was created with {count(made.apps.length, 'app')}.
                </span>
              </p>
              <p className="mt-1 pl-[23px] text-[12.5px] leading-relaxed text-fg-2">
                It is a layout of its own; your other layouts were not changed. Checks are off for anything that came
                from a file. You can delete it again under Layouts.
              </p>
            </div>
          )}
        </div>
      </Modal>
    </Outside>
  )
}
