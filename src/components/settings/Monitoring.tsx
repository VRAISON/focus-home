// Settings, Monitoring: what the server may contact, each application's health check, and the
// integrations that read figures from the owner's own systems. Owner only.
import { Pencil, Plug, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import type { IntegrationInstance, IntegrationReport, IntegrationType } from '../../../shared/types.ts'
import { ApiError, api, healthApi, type IntegrationContact, type IntegrationWithContacts } from '../../api.ts'
import { formatMetric, uid } from '../../lib.ts'
import { useStore } from '../../store.ts'
import { Checks } from '../health/Checks.tsx'
import { ApprovedDestinations, PendingDestinations, useTargets } from '../health/Destinations.tsx'
import { ago } from '../health/text.ts'
import { ConfirmButton, Field, StatusLabel, Switch } from '../ui.tsx'

const message = (err: unknown, fallback: string) => (err instanceof ApiError ? err.message : fallback)

const SECRETS_PROBLEM: Record<NonNullable<IntegrationInstance['secretsProblem']>, string> = {
  'key-missing':
    'Its saved key or password cannot be read: the file that unlocks saved secrets is missing from the data folder. Restore that file, or enter the secret again.',
  'wrong-key':
    'Its saved key or password cannot be read: the data folder holds a different unlocking file from the one it was saved with. Restore the right file, or enter the secret again.',
  damaged: 'Its saved key or password is damaged and cannot be read. Enter it again.',
}

function ContactList({ contacts }: { contacts: IntegrationContact[] }) {
  if (contacts.length === 0)
    return <p className="text-[12px] leading-snug text-mute">With these settings it contacts nothing.</p>
  return (
    <ul className="grid gap-1 text-[12px] leading-snug">
      {contacts.map((c) => (
        <li key={c.destination} className="flex flex-wrap items-baseline gap-x-2">
          <span className="mono-line text-fg">{c.destination}</span>
          <span className="text-mute">
            {c.approved
              ? c.needsPin
                ? 'approved, waiting for its certificate to be confirmed'
                : 'already approved'
              : 'not approved yet'}
          </span>
        </li>
      ))}
    </ul>
  )
}

function IntegrationForm({
  type,
  initial,
  onDone,
}: {
  type: IntegrationType
  initial: IntegrationInstance
  onDone: (list?: IntegrationWithContacts[]) => void
}) {
  const [inst, setInst] = useState(initial)
  const [result, setResult] = useState<IntegrationReport | null>(null)
  const [contacts, setContacts] = useState<IntegrationContact[] | null>(null)
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState('')
  const setCfg = (k: string, v: string | number | boolean) => {
    setInst((i) => ({ ...i, config: { ...i.config, [k]: v } }))
    // The addresses may have changed: what was shown for approval no longer stands.
    setContacts(null)
    setResult(null)
  }

  /** Step one of saving or testing: ask the server what these settings would contact. Contacts nothing. */
  const review = async () => {
    setBusy('review')
    setProblem('')
    try {
      setContacts((await healthApi.previewIntegration(inst)).contacts)
    } catch (err) {
      setProblem(message(err, 'The addresses could not be worked out. Check the settings.'))
    } finally {
      setBusy('')
    }
  }
  const unapproved = contacts?.filter((c) => !c.approved) ?? []
  const test = async () => {
    setBusy('test')
    setResult(null)
    setProblem('')
    try {
      setResult(await healthApi.testIntegration(inst, true))
    } catch (err) {
      setProblem(message(err, 'The test could not be run. Nothing was contacted.'))
    } finally {
      setBusy('')
    }
  }
  const save = async () => {
    setBusy('save')
    setProblem('')
    try {
      onDone((await healthApi.saveIntegration(inst, true)).instances)
    } catch (err) {
      setProblem(message(err, 'That could not be saved. Nothing was changed.'))
    } finally {
      setBusy('')
    }
  }
  return (
    <div className="mb-3 rounded-[12px] border border-line-2 bg-surface p-3" data-integration-form="">
      <div className="mb-1 text-[13px] font-semibold">{type.name}</div>
      <p className="mb-3 text-[11.5px] leading-snug text-mute">{type.description}</p>
      {initial.secretsProblem && <p className="access-note mb-3">{SECRETS_PROBLEM[initial.secretsProblem]}</p>}
      <div className="space-y-2.5">
        <Field label="Name on the dashboard">
          <input className="field" value={inst.name} onChange={(e) => setInst({ ...inst, name: e.target.value })} />
        </Field>
        {type.fields.map((f) =>
          f.type === 'boolean' ? (
            <div key={f.key} className="flex items-center justify-between gap-3">
              <div>
                <div className="text-[12.5px] font-medium">{f.label}</div>
                {f.help && <div className="text-[11px] text-mute">{f.help}</div>}
              </div>
              <Switch checked={!!inst.config[f.key]} onChange={(v) => setCfg(f.key, v)} label={f.label} />
            </div>
          ) : (
            <Field
              key={f.key}
              label={f.required ? f.label : `${f.label} (optional)`}
              help={
                f.type === 'secret'
                  ? `${f.help ? `${f.help} ` : ''}Kept on the server and never sent back to a browser.`
                  : f.help
              }
            >
              {f.help?.includes('per line') ? (
                <textarea
                  className="field num scroll !h-[104px] resize-y !py-2 !text-[11.5px] leading-relaxed"
                  spellCheck={false}
                  value={String(inst.config[f.key] ?? '')}
                  placeholder={f.placeholder}
                  onChange={(e) => setCfg(f.key, e.target.value)}
                />
              ) : (
                <input
                  className="field"
                  type={f.type === 'secret' ? 'password' : f.type === 'number' ? 'number' : 'text'}
                  autoComplete="off"
                  spellCheck={false}
                  value={String(inst.config[f.key] ?? '')}
                  placeholder={
                    f.type === 'secret' && inst.hasSecret?.[f.key] ? 'Saved. Leave empty to keep it.' : f.placeholder
                  }
                  onChange={(e) => setCfg(f.key, f.type === 'number' ? Number(e.target.value) : e.target.value)}
                />
              )}
            </Field>
          ),
        )}
      </div>
      {contacts && (
        <section className="mt-3 rounded-[10px] border border-line px-3 py-2.5" aria-label="What it will contact">
          <p className="mb-1.5 text-[12.5px] font-medium">
            {contacts.length === 0
              ? 'What it will contact'
              : unapproved.length > 0
                ? 'Saving approves these addresses. FOCUS Home will then read from them:'
                : 'It will read from:'}
          </p>
          <ContactList contacts={contacts} />
        </section>
      )}
      {result && (
        <div
          className={`mt-3 rounded-[10px] border px-3 py-2 text-[12px] ${result.state === 'live' ? 'border-[color-mix(in_oklch,var(--ok)_35%,transparent)]' : 'border-[color-mix(in_oklch,var(--bad)_40%,transparent)]'}`}
          role="status"
        >
          {result.state === 'live' ? (
            <>
              <div className="font-medium text-[var(--ok-ink)]">
                It answered. {result.metrics.length} figure{result.metrics.length === 1 ? '' : 's'} read:
              </div>
              <div className="num mt-1 text-[11.5px] text-fg-2">
                {result.metrics
                  .map((m) => `${m.label} ${formatMetric(m.value, m.unit).text}${formatMetric(m.value, m.unit).unit}`)
                  .join(' · ') || 'none'}
              </div>
            </>
          ) : (
            <div className="text-[var(--bad-ink)]">It did not work: {result.error ?? 'no answer'}</div>
          )}
        </div>
      )}
      {problem && (
        <p className="access-note mt-3" role="alert">
          {problem}
        </p>
      )}
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        <button type="button" className="btn ghost" onClick={() => onDone()}>
          Cancel
        </button>
        {!contacts ? (
          <button type="button" className="btn primary" disabled={!!busy} onClick={() => void review()}>
            {busy === 'review' ? 'Reading…' : 'Review what it will contact'}
          </button>
        ) : (
          <>
            <button type="button" className="btn" disabled={!!busy} onClick={() => void test()}>
              {busy === 'test' ? 'Testing…' : unapproved.length > 0 ? 'Approve and test' : 'Test'}
            </button>
            <button type="button" className="btn primary" disabled={!!busy} onClick={() => void save()}>
              {busy === 'save' ? 'Saving…' : unapproved.length > 0 ? 'Approve and save' : 'Save'}
            </button>
          </>
        )}
      </div>
    </div>
  )
}

/** Where an integration stands, in words. Never a number that was not read. */
function integrationState(i: IntegrationWithContacts, r: IntegrationReport | undefined, now: number) {
  if (i.secretsProblem) return { state: 'warning' as const, text: SECRETS_PROBLEM[i.secretsProblem] }
  if (!i.enabled) return { state: 'unmonitored' as const, text: 'Turned off. Nothing is contacted.' }
  const waiting = i.contacts?.filter((c) => !c.approved) ?? []
  if (waiting.length > 0)
    return {
      state: 'unmonitored' as const,
      text: `Waiting for approval of ${waiting.map((c) => c.destination).join(', ')}. Nothing is contacted until then. Open it and save to approve.`,
    }
  if (i.contacts?.some((c) => c.needsPin))
    return {
      state: 'unmonitored' as const,
      text: 'Needs a certificate: confirm it under “Approved destinations”. Nothing is sent until then.',
    }
  if (r?.state === 'live')
    return {
      state: 'up' as const,
      text: `Live: ${r.metrics.length} figure${r.metrics.length === 1 ? '' : 's'}${r.at ? `, read ${ago(r.at, now)}` : ''}`,
    }
  if (r?.state === 'error') return { state: 'down' as const, text: `Not answering: ${r.error ?? 'no answer'}` }
  return { state: 'checking' as const, text: 'Waiting for the first reading' }
}

function Integrations({ onChanged }: { onChanged: () => void }) {
  const metrics = useStore((s) => s.metrics)
  const { toast, refreshMetrics } = useStore()
  const [types, setTypes] = useState<IntegrationType[]>([])
  const [list, setList] = useState<IntegrationWithContacts[]>([])
  const [editing, setEditing] = useState<IntegrationInstance | null>(null)
  const [problem, setProblem] = useState('')
  const reload = useCallback(() => {
    healthApi
      .integrations()
      .then((r) => {
        setTypes(r.types)
        setList(r.instances)
      })
      .catch((err) => setProblem(message(err, 'The integrations could not be read.')))
  }, [])
  useEffect(reload, [reload])
  const done = (next?: IntegrationWithContacts[]) => {
    setEditing(null)
    if (next) {
      // The list is read again, so each entry carries what it contacts.
      reload()
      onChanged()
      // The first reading arrives a little after saving: look for it a few times, then leave it to the usual refresh.
      for (const wait of [1500, 5000, 12000]) setTimeout(() => void refreshMetrics(), wait)
    }
  }
  const typeOf = (t: string) => types.find((x) => x.type === t)
  const now = Date.now()
  return (
    <div data-integrations="">
      <p className="mb-3 text-[12px] leading-relaxed text-fg-2">
        Integrations read figures from your own systems for the infrastructure strip and for cards. They run on the
        server, contact only the addresses you approve, use read-only access where the system offers it, and their keys
        never reach a browser. Until one is connected, the dashboard shows no figure for it.
      </p>
      {problem && (
        <p className="access-note mb-3" role="alert">
          {problem}
        </p>
      )}
      {editing && typeOf(editing.type) && (
        <IntegrationForm key={editing.id} type={typeOf(editing.type)!} initial={editing} onDone={done} />
      )}
      {list.length > 0 && (
        <ul className="mb-4 divide-y divide-line rounded-[12px] border border-line">
          {list.map((i) => {
            const st = integrationState(
              i,
              metrics.find((m) => m.id === i.id),
              now,
            )
            return (
              <li key={i.id} className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 px-3 py-2">
                <div className="min-w-0 flex-1 basis-[200px]">
                  <div className="text-[12.5px] font-medium [overflow-wrap:anywhere]">{i.name}</div>
                  <div className="text-[11px] text-mute">{typeOf(i.type)?.name ?? i.type}</div>
                  <StatusLabel state={st.state} className="!items-start !whitespace-normal text-[11.5px]" size={9}>
                    {st.text}
                  </StatusLabel>
                </div>
                <Switch
                  checked={i.enabled}
                  label={`Enable ${i.name}`}
                  onChange={async (enabled) => {
                    try {
                      // Switching on or off never approves anything by itself.
                      await healthApi.saveIntegration({ ...i, enabled }, false)
                      reload()
                    } catch (err) {
                      toast(message(err, 'That could not be saved.'), 'error')
                    }
                  }}
                />
                <button
                  type="button"
                  className="btn ghost icon"
                  aria-label={`Edit ${i.name}`}
                  title="Edit"
                  onClick={() => setEditing(i)}
                >
                  <Pencil size={13} />
                </button>
                <ConfirmButton
                  className="btn ghost danger icon"
                  confirmLabel="Remove"
                  label={`Remove ${i.name}`}
                  title="Remove"
                  onConfirm={async () => {
                    try {
                      await api.deleteIntegration(i.id)
                      reload()
                      toast(`${i.name} was removed`)
                    } catch (err) {
                      toast(message(err, 'That could not be removed.'), 'error')
                    }
                  }}
                >
                  <Trash2 size={13} />
                </ConfirmButton>
              </li>
            )
          })}
        </ul>
      )}
      <h4 className="eyebrow mb-2">Add an integration</h4>
      <div className="grid gap-2 sm:grid-cols-2">
        {types.map((t) => (
          <button
            type="button"
            key={t.type}
            className="rounded-[12px] border border-line p-3 text-left transition-colors hover:border-line-2 hover:bg-surface"
            onClick={() => setEditing({ id: uid(t.type), type: t.type, name: t.name, enabled: true, config: {} })}
          >
            <div className="flex items-center gap-1.5 text-[12.5px] font-semibold">
              <Plug size={13} className="text-mute" aria-hidden />
              {t.name}
            </div>
            <div className="mt-1 text-[11.5px] leading-snug text-mute">{t.description}</div>
            <div className="mt-1.5 text-[10.5px] leading-snug text-mute">
              Reads: {t.provides.map((p) => p.label).join(', ')}
            </div>
          </button>
        ))}
      </div>
      <p className="mt-3 text-[11.5px] text-mute">Writing your own is one small file. See docs/INTEGRATIONS.md.</p>
    </div>
  )
}

function Part({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mb-6">
      <h3 className="mb-2 text-[13.5px] font-semibold tracking-tight">{title}</h3>
      {children}
    </section>
  )
}

export function Monitoring() {
  const profile = useStore((s) => s.profile)
  const summary = useStore((s) => s.summary)
  const setUI = useStore((s) => s.setUI)
  const { overview, setOverview, problem, reload } = useTargets()
  const weather = profile?.settings.weather.enabled
  return (
    // Finger-sized buttons, fields and switches on a touch screen (see `.roomy` in styles.css).
    <div className="roomy">
      <p className="mb-4 text-[12px] leading-relaxed text-fg-2" role="status">
        {summary
          ? `Checks run from ${summary.observer}. An application that answers there is not proven reachable from your other devices.`
          : 'Checks run on the server, not in this browser.'}{' '}
        {summary &&
          !summary.schedulerHealthy &&
          'The part that runs the checks has stopped answering; see Diagnostics.'}
      </p>
      {problem && (
        <p className="access-note mb-4" role="alert">
          {problem}
        </p>
      )}
      {overview && (
        <>
          <Part title={`Waiting for your approval${overview.pending.length ? ` (${overview.pending.length})` : ''}`}>
            <PendingDestinations
              pending={overview.pending}
              fromUpgrade={overview.upgrade.pending}
              onChanged={setOverview}
            />
          </Part>
          <Part title="Approved destinations">
            <ApprovedDestinations overview={overview} onChanged={setOverview} />
          </Part>
        </>
      )}
      <Part title={`Health checks${profile ? ` in ${profile.name}` : ''}`}>
        <Checks onChanged={() => void reload()} />
      </Part>
      <Part title="Integrations">
        <Integrations onChanged={() => void reload()} />
      </Part>
      <Part title="Weather">
        <p className="text-[12px] leading-relaxed text-fg-2">
          {weather
            ? 'The weather is on for this layout. The server asks Open-Meteo (api.open-meteo.com) for the forecast of the place you entered; nothing else is sent.'
            : 'The weather is off, so no weather service is contacted. When switched on, the server asks Open-Meteo (api.open-meteo.com) for the forecast of the place you enter.'}{' '}
          <button type="button" className="linkish" onClick={() => setUI({ settings: 'dashboard' })}>
            Weather settings
          </button>
        </p>
      </Part>
    </div>
  )
}
