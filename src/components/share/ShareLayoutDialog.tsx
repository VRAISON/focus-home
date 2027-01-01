// "Share this layout": choose what goes in, see exactly the file that comes out and what was left
// out of it, then download or copy it.
import { Check, Copy, Download, TriangleAlert } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { api, type ShareExport } from '../../api.ts'
import { useStore } from '../../store.ts'
import { Problem, problemText } from '../access/parts.tsx'
import { Outside } from '../assistant/parts.tsx'
import { Modal } from '../ui.tsx'
import { NOT_A_BACKUP } from './text.ts'

type Kind = 'layout' | 'recipe'

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** What the layout has that the file does not, as lines a person can check. */
export function leftOutLines(out: ShareExport, opts: { kind: Kind; includeAddresses: boolean; useAppNames: boolean }) {
  const o = out.leftOut
  const lines: string[] = []
  if (opts.kind === 'recipe' && !opts.useAppNames)
    lines.push('The names of your apps: each slot has a general label instead.')
  if (o.addresses > 0)
    lines.push(
      opts.includeAddresses
        ? `${count(o.addresses, 'address', 'addresses')} that ${o.addresses === 1 ? 'is' : 'are'} not a plain web link.`
        : `The ${o.addresses === 1 ? 'address of the one app' : `addresses of all ${o.addresses} apps`}.`,
    )
  if (o.hiddenApps) lines.push(`${count(o.hiddenApps, 'hidden app')}.`)
  if (o.uploadedIcons)
    lines.push(`${count(o.uploadedIcons, 'uploaded image')}: only icons that come with FOCUS Home are shared.`)
  if (o.checks) lines.push(`The check settings of ${count(o.checks, 'app')}.`)
  if (o.metrics) lines.push(`The live figures shown on ${count(o.metrics, 'app')}.`)
  if (o.widgets) lines.push(`${count(o.widgets, 'infrastructure tile')}.`)
  if (o.wallpaper) lines.push('The wallpaper.')
  if (o.weatherLocation) lines.push('The place used for the weather.')
  lines.push('Passwords, keys, household members, assistant connections and who made the file: never included.')
  return lines
}

async function copy(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    /* the older way below */
  }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    return ok
  } catch {
    return false
  }
}

function download(text: string, filename: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function ShareLayoutDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const layouts = useStore((s) => s.profiles)
  const current = useStore((s) => s.profile?.id ?? '')
  const toast = useStore((s) => s.toast)
  const [layoutId, setLayoutId] = useState(current)
  const [kind, setKind] = useState<Kind>('layout')
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [includeAddresses, setIncludeAddresses] = useState(false)
  const [useAppNames, setUseAppNames] = useState(false)
  const [result, setResult] = useState<ShareExport | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState<'' | 'yes' | 'no'>('')
  const formId = useId()
  const ids = { layout: useId(), name: useId(), description: useId(), file: useId(), warn: useId() }

  // Every opening starts from the safe choices: the layout on screen, no addresses.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the dialog opens
  useEffect(() => {
    if (!open) return
    setLayoutId(current)
    setKind('layout')
    setName(layouts.find((l) => l.id === current)?.name ?? '')
    setDescription('')
    setIncludeAddresses(false)
    setUseAppNames(false)
    setResult(null)
    setError('')
    setCopied('')
  }, [open])

  const body = useRef<HTMLDivElement>(null)
  const showing = !!result
  const wasShowing = useRef(showing)
  // Going to the preview and back replaces the button that was pressed: focus follows.
  useEffect(() => {
    if (!open || wasShowing.current === showing) {
      wasShowing.current = showing
      return
    }
    wasShowing.current = showing
    const panel = body.current?.closest<HTMLElement>('[role="dialog"]')
    const next = body.current?.querySelector<HTMLElement>(showing ? 'textarea' : 'select, .pick button, input')
    ;(next ?? panel)?.focus()
  }, [showing, open])

  const preview = async (e: React.FormEvent) => {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      setResult(
        await api.shareExport({
          layoutId,
          kind,
          includeAddresses: kind === 'layout' && includeAddresses,
          name: name.trim() || undefined,
          description: description.trim() || undefined,
          useAppNames: kind === 'recipe' && useAppNames,
        }),
      )
      setCopied('')
    } catch (err) {
      setError(problemText(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Outside>
      <Modal
        open={open}
        onClose={onClose}
        title={result ? 'Check the file before you share it' : 'Share a layout'}
        subtitle={result ? 'This is exactly what will be in the file.' : NOT_A_BACKUP}
        width={620}
        footer={
          <div className="roomy contents">
            {result ? (
              <>
                <button type="button" className="btn ghost mr-auto" onClick={() => setResult(null)}>
                  Back
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={async () => setCopied((await copy(result.text)) ? 'yes' : 'no')}
                >
                  {copied === 'yes' ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
                  {copied === 'yes' ? 'Copied' : 'Copy the text'}
                </button>
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => {
                    download(result.text, result.filename)
                    toast(`Saved as ${result.filename}`)
                  }}
                >
                  <Download size={13} aria-hidden />
                  Download
                </button>
              </>
            ) : (
              <>
                <button type="button" className="btn ghost" onClick={onClose}>
                  Cancel
                </button>
                <button type="submit" form={formId} className="btn primary" disabled={busy || !layoutId}>
                  {busy ? 'Preparing…' : 'Preview the file'}
                </button>
              </>
            )}
          </div>
        }
      >
        <div ref={body} className="roomy" data-share-step={result ? 'preview' : 'options'}>
          {result ? (
            <div className="space-y-4">
              <section aria-label="Left out of the file">
                <h3 className="text-[13px] font-semibold">Left out of the file</h3>
                <ul
                  className="mt-1.5 list-disc space-y-0.5 pl-5 text-[12.5px] leading-relaxed text-fg-2"
                  data-left-out=""
                >
                  {leftOutLines(result, { kind, includeAddresses, useAppNames }).map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </section>
              {kind === 'layout' && includeAddresses && (
                <div className="access-note warn">
                  <TriangleAlert size={15} className="mt-[1px] flex-none" aria-hidden />
                  <div className="min-w-0">
                    This file contains your addresses. Anyone who gets it learns the host names of your services.
                  </div>
                </div>
              )}
              <section>
                <h3 id={ids.file} className="text-[13px] font-semibold">
                  The file: <span className="num text-[12px] font-normal text-fg-2">{result.filename}</span>
                </h3>
                <textarea
                  readOnly
                  aria-labelledby={ids.file}
                  rows={14}
                  spellCheck={false}
                  wrap="off"
                  className="field scroll num mt-1.5 !h-auto resize-y py-2 !text-[11.5px] leading-relaxed"
                  data-share-file=""
                  value={result.text}
                />
                <span className="sr-only" aria-live="polite">
                  {copied === 'yes' ? 'Copied.' : copied === 'no' ? 'Could not copy.' : ''}
                </span>
                {copied === 'no' && (
                  <p className="mt-1.5 text-[11.5px] text-fg-2">
                    Could not copy. Select the text above and copy it by hand.
                  </p>
                )}
              </section>
            </div>
          ) : (
            <form id={formId} onSubmit={preview} className="space-y-4" noValidate>
              {layouts.length > 1 && (
                <div>
                  <label className="label" htmlFor={ids.layout}>
                    Layout to share
                  </label>
                  <select
                    id={ids.layout}
                    className="field"
                    value={layoutId}
                    onChange={(e) => {
                      setLayoutId(e.target.value)
                      setName(layouts.find((l) => l.id === e.target.value)?.name ?? '')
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
              <div>
                <div className="label">What to share</div>
                {/* biome-ignore lint/a11y/useSemanticElements: a fieldset cannot be laid out as this two-button row */}
                <div role="group" aria-label="What to share" className="pick">
                  <button type="button" aria-pressed={kind === 'layout'} onClick={() => setKind('layout')}>
                    Layout with app names
                  </button>
                  <button type="button" aria-pressed={kind === 'recipe'} onClick={() => setKind('recipe')}>
                    Recipe with empty slots
                  </button>
                </div>
                <p className="mt-1.5 text-[11.5px] leading-snug text-fg-2">
                  {kind === 'layout'
                    ? 'Groups, their order, the look, and each app by name, icon, tags and description.'
                    : 'The same arrangement with a named slot, such as “Media 1”, in place of each app. Whoever gets it fills the slots with their own apps.'}
                </p>
              </div>
              <div>
                <label className="label" htmlFor={ids.name}>
                  Name in the file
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
              <div>
                <label className="label" htmlFor={ids.description}>
                  Description (optional)
                </label>
                <textarea
                  id={ids.description}
                  className="field !h-auto py-2"
                  rows={2}
                  maxLength={300}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </div>
              {kind === 'layout' ? (
                <div className="rounded-[11px] border border-line px-3 py-1">
                  <label className="check-row !items-start py-2">
                    <input
                      type="checkbox"
                      className="mt-[3px]"
                      checked={includeAddresses}
                      aria-describedby={ids.warn}
                      onChange={(e) => setIncludeAddresses(e.target.checked)}
                    />
                    <span className="min-w-0">
                      <span className="block font-medium">Include addresses</span>
                      <span id={ids.warn} className="mt-0.5 block text-[11.5px] leading-snug text-fg-2">
                        Off unless you tick it. With addresses, the file reveals the host names of your services to
                        anyone who gets it. Sign-in details, and anything after a “?” or “#”, are removed either way.
                      </span>
                    </span>
                  </label>
                </div>
              ) : (
                <div className="rounded-[11px] border border-line px-3 py-1">
                  <label className="check-row !items-start py-2">
                    <input
                      type="checkbox"
                      className="mt-[3px]"
                      checked={useAppNames}
                      onChange={(e) => setUseAppNames(e.target.checked)}
                    />
                    <span className="min-w-0">
                      <span className="block font-medium">Use my app names as slot labels</span>
                      <span className="mt-0.5 block text-[11.5px] leading-snug text-fg-2">
                        Off unless you tick it, because a name can say more than you mean to share.
                      </span>
                    </span>
                  </label>
                </div>
              )}
              {error && <Problem>{error}</Problem>}
            </form>
          )}
        </div>
      </Modal>
    </Outside>
  )
}
