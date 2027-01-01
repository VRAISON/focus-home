// What the server may contact: destinations waiting for the owner's approval, the approved ones,
// and certificates. Nothing on this screen contacts a destination except "Read its certificate",
// which says so on the button.
import { ShieldCheck } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import {
  ApiError,
  type ApprovedTarget,
  type CertificateInfo,
  type DestinationPreview,
  type DestinationUse,
  healthApi,
  type PendingDestination,
  type TargetsOverview,
} from '../../api.ts'
import { useStore } from '../../store.ts'
import { ConfirmButton } from '../ui.tsx'
import { moment } from './text.ts'

const message = (err: unknown, fallback: string) => (err instanceof ApiError ? err.message : fallback)

function usedByText(uses: DestinationUse[] | undefined): string {
  if (!uses?.length) return 'Nothing uses it at the moment.'
  const names = uses.map((u) => (u.kind === 'check' ? u.appName : `${u.name} (integration)`))
  const shown = names.slice(0, 4).join(', ')
  return `Used by ${shown}${names.length > 4 ? ` and ${names.length - 4} more` : ''}.`
}

/** Loads what is approved and what is waiting. Shared by the panels of Settings, Monitoring. */
export function useTargets() {
  const [overview, setOverview] = useState<TargetsOverview | null>(null)
  const [problem, setProblem] = useState('')
  const reload = useCallback(async () => {
    try {
      setOverview(await healthApi.targets())
      setProblem('')
    } catch (err) {
      setProblem(message(err, 'The list of destinations could not be read.'))
    }
  }, [])
  useEffect(() => {
    void reload()
  }, [reload])
  return { overview, setOverview, problem, reload }
}

export function PendingDestinations({
  pending,
  fromUpgrade,
  onChanged,
}: {
  pending: PendingDestination[]
  fromUpgrade: number
  onChanged: (o: TargetsOverview) => void
}) {
  const { toast, refreshStatus } = useStore()
  const [says, setSays] = useState<Record<string, DestinationPreview>>({})
  const [reviewAll, setReviewAll] = useState(false)
  const [busy, setBusy] = useState('')
  const keys = pending.map((p) => p.destination).join('\n')

  // What approving each one would allow, in the server's words. Asking this contacts nothing.
  useEffect(() => {
    if (!keys) return
    let current = true
    healthApi
      .previewTargets(keys.split('\n'))
      .then((r) => current && setSays(Object.fromEntries(r.destinations.map((d) => [d.destination, d]))))
      .catch(() => {})
    return () => {
      current = false
    }
  }, [keys])

  const approvable = pending.filter((p) => p.canBeApproved)
  const approve = async (list: string[]) => {
    setBusy(list.length === 1 ? list[0] : 'all')
    try {
      onChanged(await healthApi.approveTargets(list))
      setReviewAll(false)
      toast(
        list.length === 1
          ? `${list[0]} was approved. Its checks start now.`
          : `${list.length} destinations were approved.`,
      )
      setTimeout(() => void refreshStatus(), 1500)
    } catch (err) {
      toast(message(err, 'That could not be approved. Nothing was changed.'), 'error')
    } finally {
      setBusy('')
    }
  }

  if (pending.length === 0)
    return <p className="text-[12.5px] leading-snug text-mute">Nothing is waiting for your approval.</p>

  return (
    <div data-pending-destinations="">
      <p className="mb-2 text-[12px] leading-snug text-fg-2">
        FOCUS Home contacts an address only after you approve it here. Until then its application shows “Not monitored –
        needs approval” and nothing is sent.
        {fromUpgrade > 0 &&
          ` ${fromUpgrade} of these ${fromUpgrade === 1 ? 'was' : 'were'} checked by the version before this one, which did not ask.`}
      </p>
      <ul className="overflow-hidden rounded-[12px] border border-line">
        {pending.map((p) => (
          <li key={p.destination} className="border-t border-line px-3 py-2.5 first:border-t-0">
            <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
              <div className="min-w-0 flex-1 basis-[220px]">
                <div className="mono-line font-medium text-fg">{p.destination}</div>
                <div className="mt-0.5 text-[11.5px] leading-snug text-mute">{usedByText(p.usedBy)}</div>
                <div className="mt-1 text-[12px] leading-snug text-fg-2">
                  {says[p.destination]?.says ??
                    (p.canBeApproved ? 'Reading what approving would allow…' : 'This address is never contacted.')}
                </div>
                {p.wantsPin && p.canBeApproved && (
                  <div className="mt-1 text-[11.5px] leading-snug text-mute">
                    It used to be checked without verifying its certificate. After approval it waits until you confirm
                    its certificate below.
                  </div>
                )}
              </div>
              {p.canBeApproved ? (
                <button
                  type="button"
                  className="btn"
                  disabled={!!busy}
                  onClick={() => void approve([p.destination])}
                  aria-label={`Approve ${p.destination}`}
                >
                  {busy === p.destination ? 'Approving…' : 'Approve'}
                </button>
              ) : (
                <span className="chip">Cannot be approved</span>
              )}
            </div>
          </li>
        ))}
      </ul>
      {approvable.length > 1 && !reviewAll && (
        <div className="mt-2 flex justify-end">
          <button type="button" className="btn" onClick={() => setReviewAll(true)}>
            Approve all {approvable.length}…
          </button>
        </div>
      )}
      {reviewAll && (
        <section className="mt-2 rounded-[12px] border border-line-2 bg-surface p-3" aria-label="Approve all">
          <p className="text-[12.5px] font-medium">
            Approve these {approvable.length} destinations? FOCUS Home will then send health checks to each of them.
          </p>
          <ul className="mono-line mt-2 max-h-[180px] overflow-auto text-fg-2">
            {approvable.map((p) => (
              <li key={p.destination}>{p.destination}</li>
            ))}
          </ul>
          <div className="mt-3 flex flex-wrap justify-end gap-2">
            <button type="button" className="btn ghost" onClick={() => setReviewAll(false)}>
              Cancel
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={!!busy}
              onClick={() => void approve(approvable.map((p) => p.destination))}
            >
              {busy === 'all' ? 'Approving…' : `Approve all ${approvable.length}`}
            </button>
          </div>
        </section>
      )}
    </div>
  )
}

function Certificate({
  target,
  onChanged,
  onClose,
}: {
  target: ApprovedTarget
  onChanged: (o: TargetsOverview) => void
  onClose: () => void
}) {
  const toast = useStore((s) => s.toast)
  const [cert, setCert] = useState<CertificateInfo | null>(null)
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)

  const read = async () => {
    setBusy(true)
    setProblem('')
    try {
      setCert((await healthApi.inspectTarget(target.destination)).certificate)
    } catch (err) {
      setProblem(message(err, 'Its certificate could not be read.'))
    } finally {
      setBusy(false)
    }
  }
  const pin = async (sha256: string | null) => {
    setBusy(true)
    try {
      onChanged(await healthApi.pinTarget(target.destination, sha256))
      toast(sha256 ? 'Only this certificate is accepted from now on.' : 'Back to normal certificate verification.')
      onClose()
    } catch (err) {
      toast(message(err, 'That could not be saved. Nothing was changed.'), 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mt-2 rounded-[10px] border border-line-2 bg-surface p-3 text-[12px] leading-snug">
      {!cert ? (
        <>
          <p className="text-fg-2">
            {target.needsPin ? 'Nothing is sent to this destination until its certificate is confirmed. ' : ''}
            Reading the certificate contacts {target.destination} once. You then see whose certificate it is and decide
            whether to accept exactly that one.
          </p>
          <p className="mt-1.5 text-mute">
            If you run your own certificate authority, there is another way: put its certificate file in the{' '}
            <span className="mono-line">ca</span> folder inside the data folder and press “Reload certificate
            authorities”. Everything it signed then verifies normally and nothing needs confirming here.
          </p>
          {problem && (
            <p className="access-note mt-2" role="alert">
              {problem}
            </p>
          )}
          <div className="mt-2.5 flex flex-wrap justify-end gap-2">
            <button type="button" className="btn ghost" onClick={onClose}>
              Cancel
            </button>
            {target.tlsPinSha256 && (
              <button type="button" className="btn" disabled={busy} onClick={() => void pin(null)}>
                Stop accepting only the saved certificate
              </button>
            )}
            <button type="button" className="btn primary" disabled={busy} onClick={() => void read()}>
              {busy ? 'Reading…' : 'Read its certificate'}
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="font-medium text-fg">
            {cert.trusted
              ? 'This certificate already verifies normally.'
              : 'This certificate does not verify by itself.'}
          </p>
          {!cert.trusted && (
            <p className="mt-1 text-fg-2">
              {cert.trustProblem ? `${cert.trustProblem} ` : ''}That is usual for a certificate a device made for
              itself. Accept it only if the details below are the ones you expect; compare the fingerprint with what the
              device itself shows if you can.
            </p>
          )}
          <dl className="mt-2 grid gap-1.5">
            <div>
              <dt className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-mute">Issued to</dt>
              <dd className="[overflow-wrap:anywhere]">{cert.subject || 'Not stated'}</dd>
            </div>
            <div>
              <dt className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-mute">Issued by</dt>
              <dd className="[overflow-wrap:anywhere]">{cert.issuer || 'Not stated'}</dd>
            </div>
            {cert.names.length > 0 && (
              <div>
                <dt className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-mute">Names it covers</dt>
                <dd className="[overflow-wrap:anywhere]">{cert.names.join(', ')}</dd>
              </div>
            )}
            <div>
              <dt className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-mute">Valid</dt>
              <dd>
                {moment(cert.validFrom)} to {moment(cert.validTo)}
              </dd>
            </div>
            <div>
              <dt className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-mute">
                Fingerprint (SHA-256)
              </dt>
              <dd className="mono-line" data-fingerprint="">
                {cert.sha256}
              </dd>
            </div>
          </dl>
          <div className="mt-2.5 flex flex-wrap justify-end gap-2">
            <button type="button" className="btn ghost" onClick={onClose}>
              Cancel
            </button>
            <button type="button" className="btn primary" disabled={busy} onClick={() => void pin(cert.sha256)}>
              {busy ? 'Saving…' : cert.trusted ? 'Accept only this certificate' : 'Accept this certificate'}
            </button>
          </div>
          {cert.trusted && (
            <p className="mt-1.5 text-mute">
              Not needed for it to work. Accepting only this one means a renewed certificate has to be confirmed again.
            </p>
          )}
        </>
      )}
    </div>
  )
}

export function ApprovedDestinations({
  overview,
  onChanged,
}: {
  overview: TargetsOverview
  onChanged: (o: TargetsOverview) => void
}) {
  const { toast, refreshStatus } = useStore()
  const [open, setOpen] = useState('')
  const [reloaded, setReloaded] = useState('')

  const revoke = async (t: ApprovedTarget) => {
    try {
      onChanged(await healthApi.revokeTarget(t.destination))
      toast(`${t.destination} is no longer approved. Nothing more is sent to it.`)
      void refreshStatus()
    } catch (err) {
      toast(message(err, 'That could not be changed.'), 'error')
    }
  }
  const reloadAuthorities = async () => {
    try {
      const r = await healthApi.reloadAuthorities()
      setReloaded(
        r.files === 0
          ? 'There are no certificate authority files in the ca folder.'
          : `${r.certificatesLoaded} certificate${r.certificatesLoaded === 1 ? '' : 's'} read from ${r.files} file${r.files === 1 ? '' : 's'}.`,
      )
    } catch (err) {
      toast(message(err, 'The certificate authorities could not be reloaded.'), 'error')
    }
  }

  return (
    <div data-approved-destinations="">
      {overview.targets.length === 0 ? (
        <p className="text-[12.5px] leading-snug text-mute">
          No destination is approved, so FOCUS Home contacts nothing for health checks or integrations.
        </p>
      ) : (
        <ul className="overflow-hidden rounded-[12px] border border-line">
          {overview.targets.map((t) => (
            <li key={t.destination} className="border-t border-line px-3 py-2.5 first:border-t-0">
              <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
                <div className="min-w-0 flex-1 basis-[220px]">
                  <div className="mono-line font-medium text-fg">{t.destination}</div>
                  <div className="mt-0.5 text-[11.5px] leading-snug text-mute">
                    Approved {moment(t.approvedAt)}
                    {t.approvedBy ? ` by ${t.approvedBy}` : ''}. {usedByText(t.usedBy)}
                  </div>
                  {t.needsPin && (
                    <div className="status-label mt-1 !whitespace-normal text-[12px]" data-state="warning">
                      Needs a certificate: nothing is sent to it until its certificate is confirmed.
                    </div>
                  )}
                  {t.tlsPinSha256 && !t.needsPin && (
                    <div className="mt-1 flex items-center gap-1 text-[11.5px] text-mute">
                      <ShieldCheck size={12} aria-hidden />
                      Only its confirmed certificate is accepted.
                    </div>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {t.scheme === 'https' && (
                    <button
                      type="button"
                      className={`btn ${t.needsPin ? 'primary' : ''}`}
                      aria-expanded={open === t.destination}
                      aria-label={`Certificate of ${t.destination}`}
                      onClick={() => setOpen(open === t.destination ? '' : t.destination)}
                    >
                      {t.needsPin ? 'Confirm certificate' : 'Certificate'}
                    </button>
                  )}
                  <ConfirmButton
                    className="btn ghost danger"
                    confirmLabel="Stop contacting it"
                    label={`Revoke ${t.destination}`}
                    onConfirm={() => void revoke(t)}
                  >
                    Revoke
                  </ConfirmButton>
                </div>
              </div>
              {open === t.destination && <Certificate target={t} onChanged={onChanged} onClose={() => setOpen('')} />}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <button type="button" className="btn" onClick={() => void reloadAuthorities()}>
          Reload certificate authorities
        </button>
        <span className="min-w-0 flex-1 basis-[200px] text-[11.5px] leading-snug text-mute" role="status">
          {reloaded ||
            (overview.privateAuthorities > 0
              ? `${overview.privateAuthorities} certificate authority file${overview.privateAuthorities === 1 ? '' : 's'} of your own in the ca folder.`
              : 'For a certificate authority of your own, put its file in the ca folder inside the data folder.')}
        </span>
      </div>
    </div>
  )
}
