// The health check of each application in the layout on screen: on or off, its settings, and
// "check now". A check's address is contacted only when its destination is approved.
import { ChevronDown, RefreshCw } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type { AppEntry } from '../../../shared/types.ts'
import { ApiError, type CheckChange, type CheckView, healthApi } from '../../api.ts'
import { statusOf, useStore } from '../../store.ts'
import { Field, StatusLabel, Switch } from '../ui.tsx'
import { acceptsSignIn, shortState, stateSentence, statusesToText, textToStatuses } from './text.ts'

const message = (err: unknown, fallback: string) => (err instanceof ApiError ? err.message : fallback)
const SHOWN = 40

function NumberField({
  label,
  help,
  value,
  onChange,
  limits,
}: {
  label: string
  help?: string
  value: string
  onChange: (v: string) => void
  limits: readonly [number, number]
}) {
  return (
    <Field label={label} help={help}>
      <input
        className="field num"
        type="number"
        inputMode="numeric"
        min={limits[0]}
        max={limits[1]}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </Field>
  )
}

function CheckForm({ app, onSaved }: { app: AppEntry; onSaved: () => void }) {
  const profileId = useStore((s) => s.profile!.id)
  const { toast, flush, checkSaved, refreshStatus } = useStore()
  const [check, setCheck] = useState<CheckView | null>(null)
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState('')
  const [line, setLine] = useState('')
  const [f, setF] = useState({
    url: '',
    intervalSec: '',
    timeoutSec: '',
    slowMs: '',
    statuses: '',
    warn: '',
    down: '',
    recover: '',
    stale: '',
  })
  const set = (patch: Partial<typeof f>) => setF((old) => ({ ...old, ...patch }))

  const show = (c: CheckView) => {
    setCheck(c)
    setF({
      url: c.usesLaunchLink ? '' : c.url,
      intervalSec: String(c.config.intervalSec),
      timeoutSec: String(c.config.timeoutMs / 1000),
      slowMs: c.config.expected.slowMs === null ? '' : String(c.config.expected.slowMs),
      statuses: statusesToText(c.config.expected.statuses),
      warn: String(c.config.thresholds.failuresToWarn),
      down: String(c.config.thresholds.failuresToDown),
      recover: String(c.config.thresholds.successesToRecover),
      stale: String(c.config.staleFactor),
    })
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: read once when the row opens.
  useEffect(() => {
    let current = true
    healthApi
      .check(profileId, app.id)
      .then((r) => current && show(r.check))
      .catch((err) => current && setProblem(message(err, 'The check settings could not be read.')))
    return () => {
      current = false
    }
  }, [profileId, app.id])

  if (problem)
    return (
      <p className="access-note" role="alert">
        {problem}
      </p>
    )
  if (!check) return <p className="text-[12px] text-mute">Reading the check settings…</p>

  const rules = textToStatuses(f.statuses)
  const signIn = !!rules && acceptsSignIn(rules)
  const toggleSignIn = (on: boolean) => {
    const kept = (rules ?? [...check.defaults.expected.statuses]).filter((r) => r !== 401 && r !== 403)
    set({ statuses: statusesToText(on ? [...kept, 401, 403] : kept.length ? kept : check.defaults.expected.statuses) })
  }
  const d = check.destination
  const needsApproval = !!d && !d.approved && d.canBeApproved

  const save = async (approve: boolean) => {
    if (!rules) return setLine('Expected answers are status codes or ranges, like 200-399, 401.')
    setLine('')
    const n = (v: string) => (v.trim() === '' ? null : Number(v))
    const change: CheckChange = {
      url: f.url.trim() || null,
      intervalSec: n(f.intervalSec),
      timeoutMs: n(f.timeoutSec) === null ? null : Math.round(Number(f.timeoutSec) * 1000),
      slowMs: n(f.slowMs),
      expected: { statuses: rules },
      thresholds: {
        failuresToWarn: Number(f.warn),
        failuresToDown: Number(f.down),
        successesToRecover: Number(f.recover),
      },
      staleFactor: n(f.stale),
    }
    setBusy('save')
    try {
      // Anything still being saved from the dashboard goes first, so the two saves do not cross.
      await flush()
      // The store takes each answer as it comes, so the layout on this page stays level with the server
      // without being read again (which would also forget what can be undone).
      let answer = await healthApi.saveCheck(profileId, app.id, change)
      checkSaved(app.id, answer)
      let saved = answer.check
      // The address may have changed with this save: approve what the saved check really uses.
      if (approve && saved.destination && !saved.destination.approved && saved.destination.canBeApproved) {
        answer = await healthApi.saveCheck(profileId, app.id, { approveDestination: saved.destination.destination })
        checkSaved(app.id, answer)
        saved = answer.check
      }
      show(saved)
      toast(`The check for ${app.name} was saved.`)
      onSaved()
    } catch (err) {
      setLine(message(err, 'That could not be saved. Nothing was changed.'))
    } finally {
      setBusy('')
    }
  }
  const now = async () => {
    setBusy('now')
    setLine('')
    try {
      show((await healthApi.checkNow(profileId, app.id)).check)
      await refreshStatus()
    } catch (err) {
      setLine(message(err, 'The check could not be started. Nothing was contacted.'))
    } finally {
      setBusy('')
    }
  }

  return (
    <div className="grid gap-2.5" data-check-form="">
      {d && (
        <p className="text-[12px] leading-snug text-fg-2">
          Checks go to <span className="mono-line">{d.destination}</span>.{' '}
          {d.approved
            ? d.needsPin
              ? 'It is approved, but nothing is sent until its certificate is confirmed under “Approved destinations”.'
              : 'It is approved.'
            : d.canBeApproved
              ? `It is not approved yet, so nothing is sent. ${d.says}`
              : 'This address is never contacted, so it cannot be monitored.'}
        </p>
      )}
      {check.blockedReason && !d && <p className="access-note">{check.blockedReason}</p>}
      {check.state && check.enabled && (
        <p className="text-[12px] leading-snug text-mute" role="status">
          {stateSentence(check.state, Date.now())}
          {check.state.statusCode != null ? ` Last answer: status ${check.state.statusCode}.` : ''}
        </p>
      )}
      <Field
        label="Address to check (optional)"
        help="Leave empty to check the address the card opens. Use this for a lighter page, such as a health page."
      >
        <input
          className="field"
          type="url"
          spellCheck={false}
          autoComplete="off"
          placeholder={app.url}
          value={f.url}
          onChange={(e) => set({ url: e.target.value })}
        />
      </Field>
      <div className="grid gap-2.5 sm:grid-cols-2">
        <NumberField
          label="Check every (seconds)"
          value={f.intervalSec}
          onChange={(v) => set({ intervalSec: v })}
          limits={check.limits.intervalSec}
        />
        <NumberField
          label="Wait for an answer (seconds)"
          value={f.timeoutSec}
          onChange={(v) => set({ timeoutSec: v })}
          limits={[check.limits.timeoutMs[0] / 1000, check.limits.timeoutMs[1] / 1000]}
        />
      </div>
      <Field
        label="Expected answers"
        help="Status codes or ranges that count as up, separated by commas. Usually 200-399."
      >
        <input
          className="field num"
          spellCheck={false}
          value={f.statuses}
          aria-invalid={!rules}
          onChange={(e) => set({ statuses: e.target.value })}
        />
      </Field>
      <label className="check-row">
        <input type="checkbox" checked={signIn} onChange={(e) => toggleSignIn(e.target.checked)} />
        <span>
          A sign-in page answers 401 or 403 — count that as up
          <span className="block text-[11.5px] text-mute">
            For an application that asks FOCUS Home to sign in. Being asked is then the healthy answer.
          </span>
        </span>
      </label>
      <details>
        <summary className="linkish cursor-pointer text-[12px]">When to warn, and when to call it down</summary>
        <div className="mt-2.5 grid gap-2.5 sm:grid-cols-2">
          <NumberField
            label="Warning after failed checks"
            value={f.warn}
            onChange={(v) => set({ warn: v })}
            limits={check.limits.threshold}
          />
          <NumberField
            label="Down after failed checks in a row"
            value={f.down}
            onChange={(v) => set({ down: v })}
            limits={check.limits.threshold}
          />
          <NumberField
            label="Up again after good checks in a row"
            value={f.recover}
            onChange={(v) => set({ recover: v })}
            limits={check.limits.threshold}
          />
          <NumberField
            label="Note as slow above (milliseconds)"
            help="Slow is a note, never a failure."
            value={f.slowMs}
            onChange={(v) => set({ slowMs: v })}
            limits={check.limits.slowMs}
          />
          <NumberField
            label="Stale after missed checks"
            help="How many intervals without a result before the state is no longer trusted."
            value={f.stale}
            onChange={(v) => set({ stale: v })}
            limits={check.limits.staleFactor}
          />
        </div>
      </details>
      {line && (
        <p className="access-note" role="alert">
          {line}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        {check.enabled && check.approved && !check.needs && (
          <button type="button" className="btn" disabled={!!busy} onClick={() => void now()}>
            <RefreshCw size={13} aria-hidden />
            {busy === 'now' ? 'Checking…' : 'Check now'}
          </button>
        )}
        <button type="button" className="btn" disabled={!!busy} onClick={() => void save(false)}>
          {busy === 'save' ? 'Saving…' : 'Save'}
        </button>
        {needsApproval && (
          <button type="button" className="btn primary" disabled={!!busy} onClick={() => void save(true)}>
            Save and approve {d.destination}
          </button>
        )}
      </div>
    </div>
  )
}

export function Checks({ onChanged }: { onChanged: () => void }) {
  const profile = useStore((s) => s.profile)!
  const status = useStore((s) => s.status)
  const { toast, flush, checkSaved, refreshStatus } = useStore()
  const [open, setOpen] = useState('')
  const [query, setQuery] = useState('')
  const [all, setAll] = useState(false)
  const [busy, setBusy] = useState('')
  const now = Date.now()
  const apps = useMemo(() => profile.apps.filter((a) => !a.demo), [profile.apps])
  const q = query.trim().toLowerCase()
  const matching = q ? apps.filter((a) => a.name.toLowerCase().includes(q) || a.url.toLowerCase().includes(q)) : apps
  const shown = all || q ? matching : matching.slice(0, SHOWN)

  const toggle = async (app: AppEntry, enabled: boolean) => {
    setBusy(app.id)
    try {
      await flush()
      checkSaved(app.id, await healthApi.saveCheck(profile.id, app.id, { enabled }))
      onChanged()
      // A new check is spread over a few seconds before its first run.
      setTimeout(() => void refreshStatus(), 2500)
    } catch (err) {
      toast(message(err, 'That could not be saved. Nothing was changed.'), 'error')
    } finally {
      setBusy('')
    }
  }

  if (profile.settings.demo && apps.length === 0)
    return (
      <p className="text-[12.5px] leading-snug text-mute">
        This layout holds only example entries. They are never contacted, so they have no checks.
      </p>
    )
  if (apps.length === 0)
    return <p className="text-[12.5px] leading-snug text-mute">There are no applications in this layout yet.</p>

  return (
    <div data-checks="">
      {apps.length > 8 && (
        <input
          className="field mb-2"
          type="search"
          placeholder="Find an application"
          aria-label="Find an application"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      <ul className="overflow-hidden rounded-[12px] border border-line">
        {shown.map((app) => {
          const h = statusOf(app, status, false, now)
          const on = !!app.health?.enabled
          const expanded = open === app.id
          return (
            <li key={app.id} className="border-t border-line first:border-t-0">
              <div className="flex items-center gap-2 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <div className="text-[12.5px] font-medium leading-snug [overflow-wrap:anywhere]">{app.name}</div>
                  <StatusLabel state={h.state} className="!whitespace-normal text-[11.5px]" size={9}>
                    {on || h.state !== 'unmonitored' ? shortState(h, now) : 'Not monitored'}
                  </StatusLabel>
                </div>
                <Switch
                  checked={on}
                  label={`Monitor ${app.name}`}
                  onChange={(v) => {
                    if (busy !== app.id) void toggle(app, v)
                  }}
                />
                <button
                  type="button"
                  className="btn ghost"
                  aria-expanded={expanded}
                  aria-label={`Check settings for ${app.name}`}
                  onClick={() => setOpen(expanded ? '' : app.id)}
                >
                  Settings
                  <ChevronDown size={13} aria-hidden className={expanded ? 'rotate-180' : ''} />
                </button>
              </div>
              {expanded && (
                <div className="border-t border-line bg-surface px-3 py-3">
                  <CheckForm key={app.id} app={app} onSaved={onChanged} />
                </div>
              )}
            </li>
          )
        })}
      </ul>
      {matching.length === 0 && <p className="mt-2 text-[12px] text-mute">No application matches.</p>}
      {!all && !q && matching.length > SHOWN && (
        <button type="button" className="btn mt-2" onClick={() => setAll(true)}>
          Show all {matching.length}
        </button>
      )}
    </div>
  )
}
