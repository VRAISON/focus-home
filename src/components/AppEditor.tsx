// Adding and changing an application.
//
// Two calm steps. First the link and the name: while they are typed, a name, an icon and a group are
// suggested from the link itself and from the icons that come with FOCUS Home. Nothing is contacted
// for that. Everything else waits under "More details".
//
// Checking that the application is up is a separate decision, off until the owner switches it on,
// and it says which destination the server would contact before anything is approved.
import { AlertTriangle, ChevronRight, ShieldCheck, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { validateLaunchLink } from '../../shared/launch.ts'
import { isLocalHost, suggest, urlKey } from '../../shared/suggest.ts'
import type { AppEntry } from '../../shared/types.ts'
import { ApiError, type DestinationPreview, healthApi } from '../api.ts'
import { AppIcon } from '../icons/AppIcon.tsx'
import { tintOf, uid } from '../lib.ts'
import { useStore } from '../store.ts'
import { IconPicker } from './IconPicker.tsx'
import { Modal, Row, Switch, UnsavedChangesPrompt, useUnsavedChangesGuard } from './ui.tsx'

const SWATCHES: [string, string][] = [
  ['', 'From the icon'],
  ['#6c8cff', 'Blue'],
  ['#22c55e', 'Green'],
  ['#f59e0b', 'Amber'],
  ['#ef4444', 'Red'],
  ['#a855f7', 'Purple'],
  ['#06b6d4', 'Cyan'],
  ['#ec4899', 'Pink'],
  ['#94a3b8', 'Grey'],
]

/**
 * The link as it will be saved. What was typed is kept; only a missing "http://" or "https://" is
 * added in front: http for a name or address on the home network, https for anything else.
 * A link that names another scheme ("javascript:", "ssh:") is left as written, so it is judged as it is.
 */
export function completeLink(raw: string): string {
  const v = raw.trim()
  if (!v) return ''
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) return v
  const signIn = /^[^/?#]*@/.test(v)
  // "nas:8080" is a host and a port; "javascript:alert(1)" and "mailto:someone" name a scheme.
  if (!signIn && /^[a-z][a-z0-9+.-]*:(?!\d+([/?#]|$))/i.test(v)) return v
  const host = v.split(/[/?#]/)[0].replace(/^.*@/, '').replace(/:\d+$/, '').toLowerCase()
  const home = isLocalHost(host) || /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith('[')
  return `${home ? 'http' : 'https'}://${v}`
}

type Touched = { name: boolean; icon: boolean; group: boolean; tags: boolean }

export function AppEditor() {
  const editor = useStore((s) => s.ui.editor)
  const profile = useStore((s) => s.profile)
  const metrics = useStore((s) => s.metrics)
  // The extra kinds of link this installation allows (ssh, vnc, …), so the form judges a link as the server will.
  const extraSchemes = useStore((s) => s.session.linkSchemes)
  const { setUI, upsertApp, removeApp, toast, flush, poll } = useStore()
  const existing = editor?.app
  const [app, setApp] = useState<AppEntry | null>(null)
  // What the owner has set by hand. Suggestions never replace those.
  const [touched, setTouched] = useState<Touched>({ name: false, icon: false, group: false, tags: false })
  const [details, setDetails] = useState(false)
  const [checkSettings, setCheckSettings] = useState(false)
  // Problems are shown once a field has been left or Save was pressed, not while the first letters are typed.
  const [show, setShow] = useState({ link: false, name: false })
  // The form as it was when the dialog opened, to tell whether anything has been changed since.
  const [initial, setInitial] = useState('')
  // What the server says about the destination a check would contact. Asking this contacts nothing.
  const [preview, setPreview] = useState<DestinationPreview | null>(null)
  const [previewError, setPreviewError] = useState('')
  const [approve, setApprove] = useState(false)
  const linkRef = useRef<HTMLInputElement>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const ids = useId()
  const id = (part: string) => `${ids}-${part}`

  // Fills the form each time the editor opens: a copy of the entry to edit, or an empty one.
  useEffect(() => {
    const layout = useStore.getState().profile
    if (!editor || !layout) {
      setApp(null)
      setInitial('')
      return
    }
    const start: AppEntry = editor.app
      ? structuredClone(editor.app)
      : {
          id: uid('app'),
          name: '',
          url: '',
          categoryId: editor.categoryId ?? layout.categories[0]?.id ?? '',
          icon: '',
        }
    setApp(start)
    setInitial(JSON.stringify(start))
    setTouched({
      name: !!editor.app,
      icon: !!editor.app,
      group: !!editor.app || !!editor.categoryId,
      tags: !!editor.app,
    })
    setDetails(false)
    setCheckSettings(false)
    setShow({ link: false, name: false })
    setPreview(null)
    setPreviewError('')
    setApprove(false)
  }, [editor])

  const close = useCallback(() => setUI({ editor: null }), [setUI])
  const dirty = !!app && JSON.stringify(app) !== initial
  const guard = useUnsavedChangesGuard(dirty, close)

  const metricOptions = useMemo(
    () =>
      metrics
        .filter((r) => r.state === 'live')
        .flatMap((r) => r.metrics.map((m) => ({ value: `${r.id}|${m.key}`, label: `${r.name}: ${m.label}` }))),
    [metrics],
  )

  const link = app ? completeLink(app.url) : ''
  const checked = useMemo(() => validateLaunchLink(link, { extraSchemes }), [link, extraSchemes])
  const checking = !!app?.health?.enabled
  const checkLink = app?.health?.url?.trim() ? completeLink(app.health.url) : link
  const checkLinkOk = useMemo(() => /^https?:\/\//i.test(checkLink) && validateLaunchLink(checkLink).ok, [checkLink])

  // With the check switched on, ask the server what it would contact. The question itself contacts nothing.
  useEffect(() => {
    setPreview(null)
    setPreviewError('')
    if (!checking || !checkLinkOk) return
    let current = true
    const t = setTimeout(() => {
      healthApi.previewTargets([checkLink]).then(
        (r) => current && setPreview(r.destinations[0] ?? null),
        (e) =>
          current &&
          setPreviewError(e instanceof ApiError ? e.message : 'The server could not say what would be contacted.'),
      )
    }, 300)
    return () => {
      current = false
      clearTimeout(t)
    }
  }, [checking, checkLink, checkLinkOk])

  if (!profile) return null
  const set = (patch: Partial<AppEntry>) => setApp((a) => (a ? { ...a, ...patch } : a))
  const setHealth = (patch: Partial<NonNullable<AppEntry['health']>>) =>
    setApp((a) => (a ? { ...a, health: { enabled: false, ...a.health, ...patch } } : a))
  const groupName = (groupId: string) => profile.categories.find((c) => c.id === groupId)?.name ?? ''

  // For a new entry, the link and the name suggest a name, an icon, a group and tags, until the owner
  // sets their own. The suggestions come from the text itself and the bundled icons: nothing is contacted.
  const typed = (name: string, url: string, from: 'name' | 'link') => {
    if (!app) return
    if (existing) {
      set({ name, url })
      return
    }
    const nameSet = touched.name || from === 'name'
    if (from === 'name' && !touched.name) setTouched((t) => ({ ...t, name: true }))
    const full = completeLink(url)
    const usable = validateLaunchLink(full, { extraSchemes }).ok
    const s = suggest(nameSet ? name : '', usable ? full : '')
    const known = usable || (nameSet && name.trim() !== '')
    set({
      url,
      name: nameSet ? name : usable ? s.name : '',
      ...(touched.icon ? {} : { icon: known ? s.icon : '' }),
      ...(touched.group || !known || !profile.categories.some((c) => c.id === s.categoryId)
        ? {}
        : { categoryId: s.categoryId }),
      ...(touched.tags ? {} : { tags: known && s.tags.length ? s.tags : undefined }),
    })
  }

  const nameProblem = app && !app.name.trim() ? 'Give the application a name.' : ''
  const linkProblem = app && !checked.ok ? checked.reason : ''
  const duplicate =
    app && checked.ok
      ? profile.apps.find((a) => a.id !== app.id && a.url && urlKey(a.url) === urlKey(checked.url))
      : undefined
  const suggested =
    !existing && app && checked.ok && (!touched.name || !touched.icon || !touched.group)
      ? [
          !touched.name && app.name ? 'name' : '',
          !touched.icon && app.icon ? 'icon' : '',
          !touched.group ? 'group' : '',
        ].filter(Boolean)
      : []

  const save = () => {
    if (!app) return
    if (linkProblem || nameProblem) {
      setShow({ link: true, name: true })
      ;(linkProblem ? linkRef : nameRef).current?.focus()
      return
    }
    const health = app.health
    const tags = (app.tags ?? []).map((t) => t.trim()).filter(Boolean)
    const out: AppEntry = {
      ...app,
      name: app.name.trim(),
      url: link,
      description: app.description?.trim() || undefined,
      tags: tags.length ? tags : undefined,
      // A check that is off and has no settings of its own is simply not there.
      health: health && (health.enabled || Object.keys(health).length > 1) ? health : undefined,
      demo: undefined,
      linkProblem: undefined,
      withheldLink: undefined,
    }
    const destination = checking && approve && preview && !preview.approved && preview.canBeApproved ? preview : null
    upsertApp(out)
    close()
    if (destination)
      // The layout is stored first, so the server knows which check the approval is for.
      void (async () => {
        try {
          if (!(await flush())) throw new Error('not saved')
          await healthApi.approveTargets([destination.destination])
          void poll()
        } catch {
          toast(
            `${out.name} was saved, but ${destination.destination} could not be approved. Approve it under Settings, Monitoring.`,
            'error',
          )
        }
      })()
  }
  const shown = app ?? { name: '', icon: '', color: undefined }
  const linkInvalid = show.link && !!linkProblem
  const nameInvalid = show.name && !!nameProblem
  const completed = app && checked.ok && link !== app.url.trim()
  const newTab = profile.settings.launch === 'new'

  return (
    <>
      <Modal
        open={!!editor && !!app}
        onClose={guard.requestClose}
        width={600}
        title={existing ? `Edit ${existing.name}` : 'Add application'}
        subtitle={existing ? undefined : 'Paste its link. Nothing is contacted while you type.'}
        footer={
          <>
            {existing && (
              <button
                type="button"
                className="btn ghost danger mr-auto"
                onClick={() => {
                  // Deleting is one step in the list of changes: the message that follows offers Undo.
                  removeApp(existing.id)
                  close()
                }}
              >
                <Trash2 size={13} aria-hidden />
                Delete
              </button>
            )}
            <button type="button" className="btn ghost" onClick={guard.requestClose}>
              Cancel
            </button>
            <button type="button" className="btn primary" onClick={save}>
              {existing ? 'Save' : 'Add'}
            </button>
          </>
        }
      >
        {app && (
          <form
            className="roomy space-y-3.5"
            noValidate
            onSubmit={(e) => {
              e.preventDefault()
              save()
            }}
          >
            {existing?.linkProblem && (
              <p className="access-note warn" role="note">
                <AlertTriangle size={14} aria-hidden />
                <span>
                  The link saved for this application is not shown as a link: {existing.linkProblem}
                  {existing.withheldLink && (
                    <>
                      {' '}
                      It reads <code className="num [overflow-wrap:anywhere]">{existing.withheldLink}</code>. Enter a
                      safe one below.
                    </>
                  )}
                </span>
              </p>
            )}
            <div className="flex items-start gap-3">
              <div className="flex-none pt-[22px]">
                <AppIcon app={shown} size={44} />
              </div>
              <div className="min-w-0 flex-1 space-y-3">
                <label className="block" htmlFor={id('link')}>
                  <span className="label">Address</span>
                  <input
                    id={id('link')}
                    ref={linkRef}
                    className="field num !text-[12.5px]"
                    data-autofocus=""
                    value={app.url}
                    onChange={(e) => typed(app.name, e.target.value, 'link')}
                    onBlur={() => app.url.trim() && setShow((s) => ({ ...s, link: true }))}
                    placeholder="https://films.home.example or 192.168.1.20:8096"
                    spellCheck={false}
                    autoCapitalize="none"
                    autoCorrect="off"
                    autoComplete="off"
                    inputMode="url"
                    aria-invalid={linkInvalid || undefined}
                    aria-describedby={id('link-note')}
                  />
                </label>
                <div id={id('link-note')} className="!mt-1 space-y-1 text-[11.5px] leading-snug">
                  {linkInvalid ? (
                    <p className="font-medium text-[var(--bad-ink,var(--bad))]" role="alert" data-link-problem="">
                      {linkProblem}
                    </p>
                  ) : completed ? (
                    <p className="text-mute">
                      Will be saved as <span className="num text-fg-2 [overflow-wrap:anywhere]">{link}</span>
                    </p>
                  ) : null}
                  {duplicate && (
                    <p className="text-fg-2" role="status" data-duplicate="">
                      <b className="font-medium">{duplicate.name}</b> is already in{' '}
                      {groupName(duplicate.categoryId) || 'this layout'} with this address. You can still add it again.
                    </p>
                  )}
                </div>
                <label className="block" htmlFor={id('name')}>
                  <span className="label">Name</span>
                  <input
                    id={id('name')}
                    ref={nameRef}
                    className="field"
                    value={app.name}
                    onChange={(e) => typed(e.target.value, app.url, 'name')}
                    onBlur={() => setShow((s) => ({ ...s, name: s.name || s.link }))}
                    placeholder="Film Library"
                    maxLength={80}
                    autoComplete="off"
                    aria-invalid={nameInvalid || undefined}
                    aria-describedby={id('name-note')}
                  />
                </label>
                <div id={id('name-note')} className="!mt-1 text-[11.5px] leading-snug">
                  {nameInvalid ? (
                    <p className="font-medium text-[var(--bad-ink,var(--bad))]" role="alert">
                      {nameProblem}
                    </p>
                  ) : suggested.length ? (
                    <p className="text-mute" data-suggested="">
                      The {suggested.join(', ').replace(/, ([^,]*)$/, ' and $1')}{' '}
                      {suggested.length === 1 ? 'was' : 'were'} suggested from the address. Nothing was contacted.
                    </p>
                  ) : null}
                </div>
              </div>
            </div>

            <div className="rounded-[12px] border border-line">
              <button
                type="button"
                className="flex min-h-[40px] w-full items-center gap-2 px-3 py-2 text-left"
                onClick={() => setDetails((m) => !m)}
                aria-expanded={details}
                aria-controls={id('details')}
              >
                <ChevronRight
                  size={13}
                  className={`flex-none text-mute transition-transform ${details ? 'rotate-90' : ''}`}
                  aria-hidden
                />
                <span className="text-[13px] font-medium">More details</span>
                <span className="ml-auto min-w-0 truncate text-[11.5px] text-mute">
                  {[
                    groupName(app.categoryId) && `Group: ${groupName(app.categoryId)}`,
                    app.favorite && 'Favorite',
                    app.hidden && 'Hidden',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </button>
              {details && (
                <div id={id('details')} className="space-y-3 border-t border-line p-3">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label className="block" htmlFor={id('group')}>
                      <span className="label">Group</span>
                      <select
                        id={id('group')}
                        className="field"
                        value={app.categoryId}
                        onChange={(e) => {
                          setTouched((t) => ({ ...t, group: true }))
                          set({ categoryId: e.target.value })
                        }}
                      >
                        {profile.categories.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block" htmlFor={id('tags')}>
                      <span className="label">Tags</span>
                      <input
                        id={id('tags')}
                        className="field"
                        value={(app.tags ?? []).join(', ')}
                        onChange={(e) => {
                          setTouched((t) => ({ ...t, tags: true }))
                          set({ tags: e.target.value.split(',').map((t) => t.trimStart()) })
                        }}
                        placeholder="media, films"
                        autoCapitalize="none"
                        aria-describedby={id('tags-help')}
                      />
                      <span id={id('tags-help')} className="mt-1 block text-[11px] leading-snug text-mute">
                        Separate with commas. Search finds these.
                      </span>
                    </label>
                  </div>
                  <label className="block" htmlFor={id('description')}>
                    <span className="label">Description</span>
                    <input
                      id={id('description')}
                      className="field"
                      value={app.description ?? ''}
                      onChange={(e) => set({ description: e.target.value })}
                      placeholder="Films and shows for the living room"
                      maxLength={200}
                    />
                  </label>
                  {/* biome-ignore lint/a11y/useSemanticElements: a fieldset would bring its own layout; this only names the group */}
                  <div role="group" aria-labelledby={id('icon')}>
                    <span className="label" id={id('icon')}>
                      Icon
                    </span>
                    <IconPicker
                      value={app.icon ?? ''}
                      name={app.name}
                      tint={tintOf(shown)}
                      siteUrl={checked.ok && /^https?:/i.test(link) ? link : undefined}
                      onChange={(icon) => {
                        setTouched((t) => ({ ...t, icon: true }))
                        set({ icon })
                      }}
                    />
                  </div>
                  {/* biome-ignore lint/a11y/useSemanticElements: a fieldset would bring its own layout; this only names the group */}
                  <div role="group" aria-labelledby={id('glow')}>
                    <span className="label" id={id('glow')}>
                      Glow colour
                    </span>
                    <div className="flex flex-wrap items-center gap-1">
                      {SWATCHES.map(([c, label]) => (
                        <button
                          type="button"
                          key={c || 'auto'}
                          title={label}
                          aria-label={label}
                          aria-pressed={(app.color ?? '') === c}
                          onClick={() => set({ color: c || undefined })}
                          className="grid h-8 w-8 place-items-center rounded-full [@media(max-width:639.98px),(pointer:coarse)]:h-11 [@media(max-width:639.98px),(pointer:coarse)]:w-11"
                        >
                          <span
                            className={`grid h-[22px] w-[22px] place-items-center rounded-full border-2 text-[9px] font-semibold text-fg-2 ${(app.color ?? '') === c ? 'border-fg' : 'border-line-2'}`}
                            style={{ background: c || 'transparent' }}
                          >
                            {c ? '' : 'A'}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="rounded-[12px] border border-line px-3">
                    <Row title="Favorite" help="Show in the row at the top.">
                      <Switch
                        checked={!!app.favorite}
                        onChange={(v) => set({ favorite: v || undefined })}
                        label="Favorite"
                      />
                    </Row>
                    <div className="h-px bg-line" />
                    <Row title="Hidden" help="Keep the entry but leave it off the dashboard.">
                      <Switch checked={!!app.hidden} onChange={(v) => set({ hidden: v || undefined })} label="Hidden" />
                    </Row>
                  </div>
                  <label className="block" htmlFor={id('metric')}>
                    <span className="label">Live number on the card</span>
                    <select
                      id={id('metric')}
                      className="field"
                      disabled={!metricOptions.length}
                      value={app.metric ? `${app.metric.integration}|${app.metric.key}` : ''}
                      onChange={(e) => {
                        const [integration, key] = e.target.value.split('|')
                        set({ metric: e.target.value ? { integration, key } : undefined })
                      }}
                      aria-describedby={id('metric-help')}
                    >
                      <option value="">None</option>
                      {metricOptions.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                    <span id={id('metric-help')} className="mt-1 block text-[11px] leading-snug text-mute">
                      {metricOptions.length
                        ? 'A figure from one of your integrations, shown under the name.'
                        : 'Connect an integration under Settings, Monitoring to choose a figure here.'}
                    </span>
                  </label>
                  <p className="text-[11.5px] leading-snug text-mute">
                    Applications open in {newTab ? 'a new tab' : 'the same tab'}. That is one choice for the whole
                    layout, under Settings, Dashboard.
                  </p>
                </div>
              )}
            </div>

            <section className="rounded-[12px] border border-line px-3" aria-labelledby={id('check')} data-check="">
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2.5">
                <div className="min-w-0 flex-1 basis-[220px]">
                  <h3 id={id('check')} className="text-[13px] font-medium text-fg">
                    Check that it is up
                  </h3>
                  <p className="mt-0.5 text-[11.5px] leading-snug text-mute">
                    {checking
                      ? 'The server will ask the destination below now and then, and show whether it answered.'
                      : 'Off. FOCUS Home only keeps the link and never contacts this application.'}
                  </p>
                </div>
                <Switch
                  checked={checking}
                  onChange={(v) => {
                    setHealth({ enabled: v })
                    if (!v) setApprove(false)
                  }}
                  label="Check that it is up"
                />
              </div>
              {checking && (
                <div className="space-y-2.5 border-t border-line py-2.5 text-[12px] leading-snug" data-check-details="">
                  {!checkLinkOk ? (
                    <p className="text-mute">
                      {app.health?.url?.trim()
                        ? 'The address to check has to start with http:// or https://'
                        : 'Enter the address first: it decides what would be contacted.'}
                    </p>
                  ) : previewError ? (
                    <p className="text-[var(--bad-ink,var(--bad))]" role="alert">
                      {previewError}
                    </p>
                  ) : !preview ? (
                    <p className="text-mute">Asking the server what this would contact…</p>
                  ) : (
                    <>
                      <p>
                        <span className="text-mute">Destination: </span>
                        <b className="num font-medium [overflow-wrap:anywhere]" data-destination="">
                          {preview.destination}
                        </b>
                      </p>
                      <p className="text-fg-2">{preview.says}</p>
                      {preview.approved ? (
                        <p className="state ok">
                          <ShieldCheck size={14} aria-hidden />
                          You have already approved this destination. Checks start after you save.
                        </p>
                      ) : preview.canBeApproved ? (
                        <>
                          <label className="check-row">
                            <input type="checkbox" checked={approve} onChange={(e) => setApprove(e.target.checked)} />
                            <span>
                              Approve <span className="num">{preview.destination}</span> when I save
                            </span>
                          </label>
                          <p className="text-mute">
                            {approve
                              ? 'Saving approves this one destination. The first check follows shortly after.'
                              : 'Not approved: nothing is contacted. You can also approve it later under Settings, Monitoring.'}
                          </p>
                        </>
                      ) : (
                        <p className="text-mute">This destination cannot be approved, so it is never contacted.</p>
                      )}
                    </>
                  )}
                  <button
                    type="button"
                    className="linkish flex items-center gap-1 text-[12px]"
                    onClick={() => setCheckSettings((m) => !m)}
                    aria-expanded={checkSettings}
                  >
                    <ChevronRight
                      size={12}
                      className={`transition-transform ${checkSettings ? 'rotate-90' : ''}`}
                      aria-hidden
                    />
                    Check settings
                  </button>
                  {checkSettings && (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <label className="block sm:col-span-2" htmlFor={id('check-url')}>
                        <span className="label">Check a different address</span>
                        <input
                          id={id('check-url')}
                          className="field num !text-[12.5px]"
                          value={app.health?.url ?? ''}
                          onChange={(e) => setHealth({ url: e.target.value.trim() || undefined })}
                          placeholder="Same as the address"
                          spellCheck={false}
                          autoCapitalize="none"
                          aria-describedby={id('check-url-help')}
                        />
                        <span id={id('check-url-help')} className="mt-1 block text-[11px] leading-snug text-mute">
                          Leave empty to check the address above. Use this for a status page such as /api/health.
                        </span>
                      </label>
                      <label className="block" htmlFor={id('every')}>
                        <span className="label">Check every (seconds)</span>
                        <input
                          id={id('every')}
                          className="field"
                          type="number"
                          min={15}
                          max={3600}
                          value={app.health?.intervalSec ?? ''}
                          onChange={(e) =>
                            setHealth({
                              intervalSec: e.target.value ? Math.max(15, Number(e.target.value)) : undefined,
                            })
                          }
                          placeholder="60"
                        />
                      </label>
                      <label className="block" htmlFor={id('slow')}>
                        <span className="label">Slow after (ms)</span>
                        <input
                          id={id('slow')}
                          className="field"
                          type="number"
                          min={50}
                          value={app.health?.slowMs ?? ''}
                          onChange={(e) => setHealth({ slowMs: e.target.value ? Number(e.target.value) : undefined })}
                          placeholder="1500"
                        />
                      </label>
                      <label className="block" htmlFor={id('timeout')}>
                        <span className="label">Give up after (ms)</span>
                        <input
                          id={id('timeout')}
                          className="field"
                          type="number"
                          min={500}
                          max={30000}
                          value={app.health?.timeoutMs ?? ''}
                          onChange={(e) =>
                            setHealth({ timeoutMs: e.target.value ? Number(e.target.value) : undefined })
                          }
                          placeholder="5000"
                        />
                      </label>
                      <label className="block" htmlFor={id('method')}>
                        <span className="label">Request</span>
                        <select
                          id={id('method')}
                          className="field"
                          value={app.health?.method ?? 'GET'}
                          onChange={(e) => setHealth({ method: e.target.value as 'GET' | 'HEAD' })}
                        >
                          <option value="GET">GET</option>
                          <option value="HEAD">HEAD (lighter, not always supported)</option>
                        </select>
                      </label>
                    </div>
                  )}
                </div>
              )}
            </section>
            <button type="submit" hidden />
          </form>
        )}
      </Modal>
      <UnsavedChangesPrompt guard={guard} />
    </>
  )
}
