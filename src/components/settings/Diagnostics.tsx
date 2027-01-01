// Settings, Diagnostics: what the installation says about itself, for the owner and for a bug
// report. Host names, addresses and folders are left out unless the owner asks to see them, and
// secrets are never part of it either way.
import { ClipboardCopy, Download, RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { ApiError, type DiagnosticsReport, healthApi } from '../../api.ts'
import { useStore } from '../../store.ts'
import { ago, duration, STATE_TEXT, secretsKeyLine } from '../health/text.ts'
import { StatusLabel, Switch } from '../ui.tsx'

interface RecentProblem {
  at?: string
  area?: string
  code?: string
  message?: string
  destination?: string
  count?: number
}

const AREA: Record<string, string> = {
  probe: 'Health check',
  storage: 'Saving',
  prune: 'Tidying old results',
  integration: 'Integration',
  outbound: 'Contacting a destination',
  request: 'A request to FOCUS Home',
}

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function Part({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mb-5">
      <h3 className="eyebrow mb-1.5">{title}</h3>
      <dl className="divide-y divide-line rounded-[12px] border border-line px-3">{children}</dl>
    </section>
  )
}

function Line({ label, children, problem }: { label: string; children: React.ReactNode; problem?: boolean }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 py-2">
      <dt className="text-[12px] text-mute">{label}</dt>
      <dd
        className={`min-w-0 text-right text-[12.5px] [overflow-wrap:anywhere] ${problem ? 'font-medium text-[var(--bad-ink)]' : 'text-fg'}`}
      >
        {children}
      </dd>
    </div>
  )
}

const yes = (v: boolean | null | undefined, on = 'Yes', off = 'No') => (v == null ? 'Not known' : v ? on : off)

export function Diagnostics() {
  const toast = useStore((s) => s.toast)
  const [show, setShow] = useState(false)
  const [d, setD] = useState<DiagnosticsReport | null>(null)
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const [copyText, setCopyText] = useState('')

  const read = useCallback(async (reveal: boolean) => {
    setBusy(true)
    try {
      setD(await healthApi.diagnostics(reveal))
      setProblem('')
    } catch (err) {
      setProblem(err instanceof ApiError ? err.message : 'The report could not be read.')
    } finally {
      setBusy(false)
    }
  }, [])
  useEffect(() => {
    void read(show)
  }, [read, show])

  // A bug report never carries addresses, whatever the switch says.
  const copy = async () => {
    try {
      const text = await healthApi.diagnosticsText(false)
      try {
        await navigator.clipboard.writeText(text)
        toast('Copied, with addresses left out.')
      } catch {
        // The browser would not copy: show the text so it can be copied by hand.
        setCopyText(text)
      }
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'The report could not be read.', 'error')
    }
  }

  const now = Date.now()
  const rt = d?.runtime
  const errors = (rt?.recentErrors ?? []) as RecentProblem[]
  const states = rt?.checks.byState ?? d?.monitoring?.checksByState ?? {}
  const examples = rt?.checks.example ?? d?.monitoring?.exampleChecks ?? 0

  return (
    <div className="roomy" data-diagnostics="">
      <p className="mb-3 text-[12px] leading-relaxed text-fg-2">
        What this installation reports about itself. Passwords, keys and tokens are never included. Host names,
        addresses and folders are left out unless you switch them on below.
      </p>
      <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[12px] border border-line px-3 py-2.5">
        <div className="min-w-0 flex-1 basis-[200px]">
          <div id="diag-show" className="text-[12.5px] font-medium">
            Show addresses
          </div>
          <div className="text-[11.5px] leading-snug text-mute">
            Adds host names, destinations and the data folder. Keep it off for anything you will share.
          </div>
        </div>
        <Switch checked={show} onChange={setShow} label="Show addresses" />
      </div>
      <div className="mb-4 flex flex-wrap gap-2">
        <button type="button" className="btn" disabled={busy} onClick={() => void read(show)}>
          <RefreshCw size={13} aria-hidden />
          {busy ? 'Reading…' : 'Refresh'}
        </button>
        <a className="btn" href={healthApi.diagnosticsDownloadUrl(show)} download>
          <Download size={13} aria-hidden />
          Download report{show ? ' (with addresses)' : ''}
        </a>
        <button type="button" className="btn" onClick={() => void copy()}>
          <ClipboardCopy size={13} aria-hidden />
          Copy for a bug report
        </button>
      </div>
      {copyText && (
        <div className="mb-4">
          <label className="mb-1 block text-[12px] text-mute" htmlFor="diag-copy">
            Your browser would not copy it. Select this text and copy it yourself. Addresses are left out.
          </label>
          <textarea
            id="diag-copy"
            className="field num scroll !h-[160px] !py-2 !text-[11.5px]"
            readOnly
            value={copyText}
            onFocus={(e) => e.currentTarget.select()}
          />
        </div>
      )}
      {problem && (
        <p className="access-note mb-4" role="alert">
          {problem}
        </p>
      )}
      {d && (
        <>
          <Part title="Version">
            <Line label="FOCUS Home">{d.version}</Line>
            <Line label="Runs on">
              Node {d.node.replace(/^v/, '')}, {d.platform}
            </Line>
            {rt && <Line label="Running for">{duration(rt.uptimeSec * 1000)}</Line>}
          </Part>

          <Part title="Database">
            <Line label="State" problem={d.database.state !== 'ok' && d.database.state !== 'ready'}>
              {d.database.state}
            </Line>
            <Line label="Format" problem={d.database.schemaVersion !== d.database.supportedSchema}>
              {d.database.schemaVersion ?? 'Not known'}
              {d.database.schemaVersion !== d.database.supportedSchema
                ? ` (this version expects ${d.database.supportedSchema})`
                : ''}
            </Line>
            <Line label="Self-check" problem={d.database.integrity !== 'ok'}>
              {d.database.integrity === 'ok' ? 'Passed' : d.database.integrity}
            </Line>
            <Line label="Size">{size(d.database.sizeBytes)}</Line>
            <Line label="Layouts">{d.database.layouts ?? 'Not known'}</Line>
            <Line label="Data folder" problem={!d.dataDir.exists || !d.dataDir.writable}>
              {show ? `${d.dataDir.path}: ` : ''}
              {!d.dataDir.exists ? 'missing' : d.dataDir.writable ? 'can be written' : 'cannot be written'}
            </Line>
            <Line label="Safety copies">
              {d.snapshots.count}
              {d.snapshots.newest ? `, newest ${ago(d.snapshots.newest, now)}` : ''}
            </Line>
            <Line label="Uploaded pictures">
              {d.uploads.files} ({size(d.uploads.bytes)})
            </Line>
            <Line label="Key for saved secrets" problem={secretsKeyLine(d).problem}>
              <span data-secrets-key={secretsKeyLine(d).state}>{secretsKeyLine(d).text}</span>
            </Line>
            {d.upgradeLock && (
              <Line label="Upgrade" problem>
                An upgrade did not finish
              </Line>
            )}
          </Part>

          <Part title="Ownership">
            <Line label="State">{d.ownership.state}</Line>
            <Line label="Owner account" problem={d.ownership.ownerExists === false}>
              {yes(d.ownership.ownerExists, 'Exists', 'Missing')}
            </Line>
            <Line label="Setup code waiting">{yes(d.ownership.setupCodeWaiting)}</Line>
            <Line label="Household members">{d.ownership.viewers ?? 'Not known'}</Line>
            <Line label="Devices signed in">{d.ownership.sessions ?? 'Not known'}</Line>
          </Part>

          <Part title="Monitoring engine">
            {rt ? (
              <>
                <Line label="Heartbeat" problem={!rt.scheduler.healthy}>
                  {rt.scheduler.healthy ? 'Alive' : rt.scheduler.running ? 'Not answering' : 'Stopped'}
                  {rt.scheduler.lastTickAt ? `, last beat ${ago(rt.scheduler.lastTickAt, now)}` : ', no beat yet'}
                </Line>
                <Line label="Checks run from">{show ? rt.observer : 'Hidden'}</Line>
                <Line label="Checks under way">{rt.scheduler.inFlight}</Line>
                <Line label="Results that could not be saved" problem={rt.scheduler.persistenceFailures > 0}>
                  {rt.scheduler.persistenceFailures}
                </Line>
                <Line label="Response times">
                  {rt.latency.samples === 0 || rt.latency.medianMs === null
                    ? 'No results yet'
                    : `usually ${Math.round(rt.latency.medianMs)} ms, slowest ${Math.round(rt.latency.maxMs ?? 0)} ms (${rt.latency.samples} results)`}
                </Line>
              </>
            ) : (
              <Line label="Heartbeat">
                {d.monitoring?.lastTickAt ? `Last beat ${ago(d.monitoring.lastTickAt, now)}` : 'Not known'}
              </Line>
            )}
            <Line label="Checks">
              <span data-checks-total="">{rt?.checks.total ?? d.monitoring?.checks ?? 'Not known'}</span>
            </Line>
            {Object.entries(states)
              .filter(([, n]) => n > 0)
              .map(([state, n]) => (
                <Line key={state} label="">
                  <StatusLabel state={state as keyof typeof STATE_TEXT} className="justify-end">
                    {n} {(STATE_TEXT[state as keyof typeof STATE_TEXT] ?? state).toLowerCase()}
                  </StatusLabel>
                </Line>
              ))}
            {examples > 0 && (
              <Line label="Example entries">
                <span data-example-entries="">{examples}, never contacted</span>
              </Line>
            )}
            <Line label="Open outages">{d.monitoring?.openIncidents ?? 'Not known'}</Line>
            <Line label="Stored results">{d.monitoring?.samples ?? 'Not known'}</Line>
          </Part>

          <Part title="Approved destinations">
            <Line label="Approved">{rt?.approvedTargets ?? d.monitoring?.approvedTargets ?? 'Not known'}</Line>
            <Line label="Waiting for approval" problem={(rt?.pendingDestinations ?? 0) > 0}>
              {rt?.pendingDestinations ?? rt?.checks.pendingApproval ?? 'Not known'}
            </Line>
            <Line label="Waiting for a certificate" problem={(d.monitoring?.targetsWaitingForCertificate ?? 0) > 0}>
              {d.monitoring?.targetsWaitingForCertificate ?? 'Not known'}
            </Line>
            <Line label="Certificate authority files of your own">{rt?.ca.files ?? d.privateAuthorities.files}</Line>
            {show && rt?.destinations && (
              <>
                <Line label="Approved list">
                  {rt.destinations.approved.length ? (
                    <span className="mono-line">{rt.destinations.approved.join(', ')}</span>
                  ) : (
                    'None'
                  )}
                </Line>
                <Line label="Waiting list">
                  {rt.destinations.pending.length ? (
                    <span className="mono-line">{rt.destinations.pending.join(', ')}</span>
                  ) : (
                    'None'
                  )}
                </Line>
              </>
            )}
          </Part>

          <Part title="Integrations">
            <Line label="Set up">{d.integrationState?.total ?? d.database.integrations ?? 'Not known'}</Line>
            <Line label="Switched on">{d.integrationState?.enabled ?? 'Not known'}</Line>
            <Line label="With a saved key or password">{d.integrationState?.withStoredSecrets ?? 'Not known'}</Line>
            {(rt?.integrations ?? []).map((i, n) => (
              <Line key={n} label={i.type} problem={i.state === 'error'}>
                {i.state === 'live'
                  ? 'Live'
                  : i.state === 'error'
                    ? 'Not answering'
                    : i.state === 'disabled'
                      ? 'Turned off'
                      : 'Waiting'}
                {i.at ? `, ${ago(i.at, now)}` : ''}
              </Line>
            ))}
          </Part>

          <section className="mb-5">
            <h3 className="eyebrow mb-1.5">Recent problems</h3>
            {errors.length === 0 ? (
              <p className="text-[12.5px] text-mute">
                {rt ? 'Nothing has gone wrong since FOCUS Home started.' : 'Not available.'}
              </p>
            ) : (
              <ul className="overflow-hidden rounded-[12px] border border-line">
                {errors.slice(0, 20).map((e, n) => (
                  <li key={n} className="border-t border-line px-3 py-2 first:border-t-0">
                    <div className="text-[12.5px] leading-snug text-fg [overflow-wrap:anywhere]">
                      {e.message || e.code || 'A problem without a description'}
                    </div>
                    <div className="text-[11.5px] leading-snug text-mute">
                      {AREA[e.area ?? ''] ?? e.area ?? 'Somewhere'}
                      {e.at ? `, ${ago(e.at, now)}` : ''}
                      {e.count && e.count > 1 ? `, ${e.count} times in a row` : ''}
                      {show && e.destination ? `, ${e.destination}` : ''}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {rt && (
              <p className="mt-1.5 text-[11.5px] text-mute">
                {rt.requests.total} requests answered since it started, {rt.requests.serverErrors} of them with a server
                error.
              </p>
            )}
          </section>

          <section>
            <h3 className="eyebrow mb-1.5">From the command line</h3>
            <p className="text-[12px] leading-relaxed text-fg-2">
              The same report is printed by the command below, which also works when the dashboard will not open. With
              Docker, put <span className="mono-line">docker exec &lt;container&gt;</span> in front of it.
            </p>
            <pre className="mono-line mt-1.5 overflow-x-auto rounded-[10px] border border-line bg-surface px-3 py-2 text-fg">
              focus-admin diagnostics
            </pre>
          </section>
        </>
      )}
    </div>
  )
}
