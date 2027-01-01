// The health views that sit above the dashboard: the "since your last visit" drawer, one
// application's health and history, and the tip that shows a card's full name on keyboard focus.
import { Check, RefreshCw, Settings2 } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type { AppHealth, AppHistory, HealthChanges, HealthState, IncidentView } from '../../../shared/health.ts'
import { checkKey } from '../../../shared/health.ts'
import { ApiError, healthApi } from '../../api.ts'
import { statusOf, summarize, useStore } from '../../store.ts'
import { Drawer, Modal, StatusBadge, StatusLabel } from '../ui.tsx'
import { CardTip } from './CardTip.tsx'
import { HistoryView } from './History.tsx'
import { useHealthUI } from './state.ts'
import {
  ago,
  clock,
  countsSentence,
  duration,
  eventText,
  latencyText,
  moment,
  overallText,
  reasonText,
  STATE_MEANING,
  STATE_TEXT,
  STATES_IN_ORDER,
  shortState,
  stateSentence,
} from './text.ts'

export function HealthLayer() {
  return (
    <>
      <HealthDrawer />
      <AppHealthDialog />
      <CardTip />
    </>
  )
}

const nameOf = (c: HealthChanges, layoutId: string, appId: string, many: boolean) => {
  const n = c.names[checkKey(layoutId, appId)]
  if (!n) return 'An application that was removed'
  return many ? `${n.app} (${n.layout})` : n.app
}

function Block({ title, children, count }: { title: string; children: React.ReactNode; count?: number }) {
  return (
    <section className="mt-5 first:mt-0">
      <h3 className="eyebrow mb-1.5 flex items-center gap-2 px-1">
        {title}
        {count !== undefined && <span className="num text-mute">{count}</span>}
      </h3>
      <div className="overflow-hidden rounded-[12px] border border-line">{children}</div>
    </section>
  )
}

/** One line: an application, what happened to it, and when. Opens the application's own view when it is in this layout. */
function Line({
  state,
  name,
  what,
  when,
  onOpen,
}: {
  state: HealthState
  name: string
  what: string
  when?: string
  onOpen?: () => void
}) {
  const body = (
    <>
      <StatusBadge state={state} className="mt-[4px]" size={11} />
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-medium leading-snug text-fg [overflow-wrap:anywhere]">{name}</span>
        <span className="block text-[12px] leading-snug text-fg-2">{what}</span>
        {when && <span className="block text-[11.5px] leading-snug text-mute">{when}</span>}
      </span>
    </>
  )
  return onOpen ? (
    <button type="button" className="health-row border-t border-line first:border-t-0" onClick={onOpen}>
      {body}
    </button>
  ) : (
    <div className="health-row border-t border-line first:border-t-0">{body}</div>
  )
}

function HealthDrawer() {
  const open = useHealthUI((s) => s.drawer)
  const close = useHealthUI((s) => s.closeDrawer)
  const openApp = useHealthUI((s) => s.openApp)
  const profile = useStore((s) => s.profile)
  const profiles = useStore((s) => s.profiles)
  const serverSummary = useStore((s) => s.summary)
  const status = useStore((s) => s.status)
  const changes = useStore((s) => s.changes)
  const offline = useStore((s) => s.offline)
  const admin = useStore((s) => s.session.admin)
  const { refreshStatus, refreshChanges, markChangesSeen, setUI, toast } = useStore()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [legend, setLegend] = useState(false)

  // Opening the drawer reads the newest state. It never marks anything as seen: only the button does.
  useEffect(() => {
    if (!open) return
    void refreshStatus()
    void refreshChanges()
  }, [open, refreshStatus, refreshChanges])

  if (!profile) return null
  const now = Date.now()
  const demo = profile.settings.demo
  const sum = summarize({ profile, summary: serverSummary }, now)
  const many = profiles.length > 1
  const here = (layoutId: string, appId: string) =>
    layoutId === profile.id && profile.apps.some((a) => a.id === appId) ? () => openApp(appId) : undefined
  const c = demo ? null : changes
  // What needs a look in the layout on screen, worst first.
  const attention = profile.apps
    .filter((a) => !a.hidden)
    .map((a) => ({ app: a, h: statusOf(a, status, demo, now) }))
    .filter(({ h }) => !h.unknown && (h.state === 'down' || h.state === 'warning' || h.state === 'stale'))
    .sort((x, y) => STATES_IN_ORDER.indexOf(x.h.state) - STATES_IN_ORDER.indexOf(y.h.state))
  const waiting = profile.apps.filter((a) => !a.hidden && statusOf(a, status, demo, now).needs).length
  const elsewhere = (c?.currentIncidents ?? []).filter((i) => i.layoutId !== profile.id)
  const nothingNew = !!c && c.unread === 0 && c.recoveries.length === 0 && c.latencyChanges.length === 0

  const seen = async () => {
    setBusy(true)
    setFailed(false)
    try {
      await markChangesSeen()
      toast('Marked as seen')
    } catch (err) {
      setFailed(true)
      toast(err instanceof ApiError ? err.message : 'That could not be saved. Nothing was marked as seen.', 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Drawer open={open} onClose={close} title="Health" closeLabel="Close health" width={480}>
      <div className="roomy flex-1 overflow-y-auto px-4 pb-6 pt-1" data-health-drawer="">
        <div className="rounded-[12px] border border-line bg-surface px-3.5 py-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <p className="text-[15px] font-semibold tracking-tight" role="status">
              {offline ? 'Server unreachable' : sum ? overallText(sum) : 'Loading status…'}
            </p>
            {demo && <span className="chip demo">Example data</span>}
          </div>
          <p className="mt-1 text-[12.5px] leading-snug text-fg-2">
            {offline
              ? 'The states of the applications are not known while the server cannot be reached.'
              : sum
                ? countsSentence(sum)
                : 'Waiting for the server.'}
          </p>
          {sum && !offline && (
            <p className="mt-1 text-[11.5px] leading-snug text-mute">
              {demo
                ? 'This layout is an example: its states are made up and nothing is contacted.'
                : `${sum.lastCheckedAt ? `Last check ${ago(sum.lastCheckedAt, now)}` : 'No check has finished yet'}, as seen from ${sum.observer}. Reaching an application from there does not prove another device can.`}
            </p>
          )}
          {sum?.overall === 'monitoring_problem' && !offline && (
            <p className="access-note mt-2" role="alert">
              The part of FOCUS that runs the checks has stopped answering
              {sum.lastTickAt ? ` (last heard from ${ago(sum.lastTickAt, now)})` : ''}. The states below may be out of
              date.{admin ? ' Settings, Diagnostics has the details.' : ' The owner can look into it.'}
            </p>
          )}
          <div className="mt-2.5 flex flex-wrap gap-2">
            <button
              type="button"
              className="btn"
              onClick={() => {
                void refreshStatus()
                void refreshChanges()
              }}
            >
              <RefreshCw size={13} aria-hidden />
              Refresh
            </button>
            {admin && (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  close()
                  setUI({ settings: 'monitoring' })
                }}
              >
                <Settings2 size={13} aria-hidden />
                Monitoring settings
              </button>
            )}
            <button type="button" className="btn ghost" aria-expanded={legend} onClick={() => setLegend(!legend)}>
              What the states mean
            </button>
          </div>
          {legend && (
            <dl className="mt-2.5 grid gap-1.5 text-[12px] leading-snug">
              {STATES_IN_ORDER.map((s) => (
                <div key={s} className="flex gap-2">
                  <dt className="w-[108px] flex-none">
                    <StatusLabel state={s} className="font-medium" />
                  </dt>
                  <dd className="text-fg-2">{STATE_MEANING[s]}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>

        {admin && waiting > 0 && !demo && (
          <p className="access-note mt-3">
            {waiting} application{waiting === 1 ? ' is' : 's are'} not monitored yet because{' '}
            {waiting === 1 ? 'its address needs' : 'their addresses need'} your approval. Nothing is contacted until
            then.{' '}
            <button
              type="button"
              className="linkish"
              onClick={() => {
                close()
                setUI({ settings: 'monitoring' })
              }}
            >
              Review in Settings
            </button>
          </p>
        )}

        <div className="mt-5">
          <Block title="Needs attention now" count={attention.length + elsewhere.length}>
            {attention.length + elsewhere.length === 0 ? (
              <p className="px-3 py-2.5 text-[12.5px] text-mute">
                {sum && sum.monitored === 0
                  ? 'Nothing is monitored, so there is nothing to report.'
                  : 'Nothing is down, in warning or stale right now.'}
              </p>
            ) : (
              <>
                {attention.map(({ app, h }) => (
                  <Line
                    key={app.id}
                    state={h.state}
                    name={app.name}
                    what={`${shortState(h, now)}${h.reason ? `. ${reasonText(h.reason)}` : ''}`}
                    when={h.lastCheckedAt ? `Last checked ${ago(h.lastCheckedAt, now)}` : undefined}
                    onOpen={() => openApp(app.id)}
                  />
                ))}
                {c &&
                  elsewhere.map((i) => (
                    <Line
                      key={i.id}
                      state="down"
                      name={nameOf(c, i.layoutId, i.appId, true)}
                      what={`Down for ${duration(i.durationMs) || 'a moment'}${i.reason ? `. ${reasonText(i.reason)}` : ''}`}
                      when={i.lastCheckedAt ? `Last checked ${ago(i.lastCheckedAt, now)}` : undefined}
                    />
                  ))}
              </>
            )}
          </Block>
        </div>

        {!demo && (
          <>
            <div className="mt-6 flex flex-wrap items-center justify-between gap-2 px-1">
              <h3 className="text-[13.5px] font-semibold tracking-tight">Since your last visit</h3>
              {c && c.unread > 0 && (
                <button type="button" className="btn primary" disabled={busy} onClick={() => void seen()}>
                  <Check size={13} aria-hidden />
                  {busy ? 'Saving…' : 'Mark as seen'}
                </button>
              )}
            </div>
            {failed && (
              <p className="access-note mt-2" role="alert">
                That could not be saved, so these are still marked as new.
              </p>
            )}
            {!c ? (
              <p className="mt-2 px-1 text-[12.5px] text-mute">
                {offline ? 'This cannot be read while the server is unreachable.' : 'Reading what changed…'}
              </p>
            ) : nothingNew ? (
              <p className="mt-2 px-1 text-[12.5px] text-mute">
                Nothing has changed since you last marked this as seen.
              </p>
            ) : (
              <div className="mt-3">
                <p className="mb-3 px-1 text-[12px] leading-snug text-mute">
                  {c.unread} change{c.unread === 1 ? '' : 's'}
                  {c.truncated ? ' or more' : ''} you have not marked as seen. Looking at them here, or on another
                  device, does not mark them.
                </p>
                {c.recoveries.length > 0 && (
                  <Block title="Came back" count={c.recoveries.length}>
                    {c.recoveries.map((i) => (
                      <Recovery key={i.id} c={c} i={i} many={many} now={now} onOpen={here(i.layoutId, i.appId)} />
                    ))}
                  </Block>
                )}
                {c.latencyChanges.length > 0 && (
                  <Block title="Response time changed" count={c.latencyChanges.length}>
                    {c.latencyChanges.map((l) => (
                      <Line
                        key={checkKey(l.layoutId, l.appId)}
                        state="up"
                        name={nameOf(c, l.layoutId, l.appId, many)}
                        what={`Answering ${l.direction}: usually ${Math.round(l.recentMedianMs)} ms now, ${Math.round(l.previousMedianMs)} ms before`}
                        when={`From the last ${l.recentSamples} checks compared with the ${l.previousSamples} before them`}
                        onOpen={here(l.layoutId, l.appId)}
                      />
                    ))}
                  </Block>
                )}
                {c.events.length > 0 && (
                  <Block title="What happened" count={c.events.length}>
                    {c.events
                      .slice()
                      .sort((a, b) => b.id - a.id)
                      .map((e) => (
                        <Line
                          key={e.id}
                          state={e.to}
                          name={nameOf(c, e.layoutId, e.appId, many)}
                          what={`${eventText(e)}${e.reason && e.to !== 'up' ? `. ${reasonText(e.reason)}` : ''}`}
                          when={`${clock(e.at, now)} (${ago(e.at, now)})`}
                          onOpen={here(e.layoutId, e.appId)}
                        />
                      ))}
                  </Block>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </Drawer>
  )
}

function Recovery({
  c,
  i,
  many,
  now,
  onOpen,
}: {
  c: HealthChanges
  i: IncidentView
  many: boolean
  now: number
  onOpen?: () => void
}) {
  const down = duration(i.downtimeMs ?? i.durationMs)
  return (
    <Line
      state="up"
      name={nameOf(c, i.layoutId, i.appId, many)}
      what={
        i.recoveredAt
          ? `Back up after ${down || 'a moment'} down`
          : 'The outage was closed because monitoring stopped; recovery was not seen'
      }
      when={`Down from ${clock(i.startedAt, now)}${i.recoveredAt ? ` to ${clock(i.recoveredAt, now)}` : ''}`}
      onOpen={onOpen}
    />
  )
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-mute">{label}</dt>
      <dd className="mt-0.5 text-[12.5px] leading-snug text-fg [overflow-wrap:anywhere]">{children}</dd>
    </div>
  )
}

const HOURS = [
  { value: 24, label: 'Last 24 hours' },
  { value: 168, label: 'Last 7 days' },
] as const

/** One application's health and history. Opened from a card's menu or from the drawer. */
function AppHealthDialog() {
  const appId = useHealthUI((s) => s.appId)
  const close = useHealthUI((s) => s.closeApp)
  const closeAll = useHealthUI((s) => s.closeAll)
  const profile = useStore((s) => s.profile)
  const status = useStore((s) => s.status)
  const admin = useStore((s) => s.session.admin)
  const { setUI, toast, refreshStatus } = useStore()
  const app = useMemo(() => profile?.apps.find((a) => a.id === appId) ?? null, [profile, appId])
  const [hours, setHours] = useState<number>(24)
  const [data, setData] = useState<AppHistory | null>(null)
  const [problem, setProblem] = useState('')
  const [checking, setChecking] = useState(false)
  const demo = !!profile?.settings.demo
  const example = !!app && (demo || !!app.demo)
  const profileId = profile?.id
  const [turn, setTurn] = useState(0)

  // biome-ignore lint/correctness/useExhaustiveDependencies: `turn` asks for the history again after a check.
  useEffect(() => {
    setData(null)
    setProblem('')
    if (!appId || !profileId || example) return
    let current = true
    healthApi
      .history(profileId, appId, hours)
      .then((d) => current && setData(d))
      .catch(
        (err) =>
          current && setProblem(err instanceof ApiError ? err.message : 'The history could not be read just now.'),
      )
    return () => {
      current = false
    }
  }, [appId, profileId, hours, example, turn])

  if (!profile || !app) return null
  const now = Date.now()
  const h: AppHealth & { unknown?: boolean; example?: boolean } = statusOf(app, status, demo, now)

  const checkNow = async () => {
    setChecking(true)
    try {
      await healthApi.checkNow(profile.id, app.id)
      await refreshStatus()
      setTurn((t) => t + 1)
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'The check could not be started.', 'error')
    } finally {
      setChecking(false)
    }
  }

  return (
    <Modal
      open
      onClose={close}
      title={app.name}
      subtitle="Health and history"
      width={620}
      closeLabel="Close health and history"
      footer={
        admin && !example ? (
          <div className="roomy flex flex-wrap justify-end gap-2">
            <button
              type="button"
              className="btn"
              onClick={() => {
                closeAll()
                setUI({ settings: 'monitoring' })
              }}
            >
              <Settings2 size={13} aria-hidden />
              Check settings
            </button>
            {h.state !== 'unmonitored' && (
              <button type="button" className="btn primary" disabled={checking} onClick={() => void checkNow()}>
                <RefreshCw size={13} aria-hidden />
                {checking ? 'Checking…' : 'Check now'}
              </button>
            )}
          </div>
        ) : undefined
      }
    >
      <div className="roomy grid gap-4" data-health-detail="">
        <div className="rounded-[12px] border border-line bg-surface px-3.5 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <StatusLabel state={h.state} className="text-[14px] font-semibold">
              {h.unknown ? 'No status yet' : STATE_TEXT[h.state]}
            </StatusLabel>
            {h.example && <span className="chip demo">Example, not a real state</span>}
          </div>
          <p className="mt-1 text-[12.5px] leading-snug text-fg-2" role="status">
            {stateSentence(h, now)}
          </p>
          {!h.unknown && h.state !== 'unmonitored' && (
            <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2.5 sm:grid-cols-3">
              <Fact label={`${STATE_TEXT[h.state]} since`}>
                {h.since ? `${moment(h.since)} (${ago(h.since, now)})` : 'Not known'}
              </Fact>
              <Fact label="Last checked">{h.lastCheckedAt ? ago(h.lastCheckedAt, now) : 'Not yet'}</Fact>
              <Fact label="Last expected answer">{h.lastOkAt ? ago(h.lastOkAt, now) : 'None seen yet'}</Fact>
              <Fact label="Response time">{latencyText(h) || 'No answer to time'}</Fact>
              {(h.state === 'down' || h.state === 'warning' || h.state === 'stale') && (
                <Fact label="Why">{reasonText(h.reason) || 'No reason was recorded.'}</Fact>
              )}
              {admin && h.statusCode != null && <Fact label="Last answer">Status {h.statusCode}</Fact>}
              <Fact label="Seen from">{h.observer || 'Not known'}</Fact>
            </dl>
          )}
          {h.state === 'unmonitored' && !h.unknown && admin && !example && (
            <p className="mt-2 text-[12px] leading-snug text-mute">
              {h.needs === 'approval'
                ? 'Its address has not been approved, so nothing is sent to it. Approve it under Settings, Monitoring.'
                : h.needs === 'certificate'
                  ? 'Its certificate has to be confirmed before anything is sent to it. See Settings, Monitoring.'
                  : 'Switch its check on under Settings, Monitoring.'}
            </p>
          )}
        </div>

        {example ? (
          <p className="text-[12.5px] leading-snug text-mute">
            This is an example entry. It is not contacted, so it has no history.
          </p>
        ) : (
          <>
            <fieldset className="flex flex-wrap items-center gap-2">
              <legend className="sr-only">How far back to look</legend>
              {HOURS.map((o) => (
                <button
                  key={o.value}
                  type="button"
                  className={`btn ${hours === o.value ? 'primary' : ''}`}
                  aria-pressed={hours === o.value}
                  onClick={() => setHours(o.value)}
                >
                  {o.label}
                </button>
              ))}
            </fieldset>
            {problem ? (
              <p className="access-note" role="alert">
                {problem}
              </p>
            ) : !data ? (
              <p className="text-[12.5px] text-mute">Reading the history…</p>
            ) : (
              <HistoryView data={data} now={now} showCodes={admin} />
            )}
          </>
        )}
      </div>
    </Modal>
  )
}
