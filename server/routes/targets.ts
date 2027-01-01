// Approved destinations and per-check settings. Owner only (the default for every route).
//
// A health check or an integration contacts a destination only after the owner approved its
// scheme, host and port here. Approving, revoking, previewing and saving settings contact
// nothing. The two routes that do contact something say so: "inspect" (one TLS handshake to an
// approved destination, to read its certificate) and "check now" (one check of an approved one).

import type { FastifyReply, FastifyRequest } from 'fastify'
import { CHECK_LIMITS, DEFAULT_CHECK_CONFIG, type StatusRule } from '../../shared/health.ts'
import type { AppEntry, HealthCheck, Profile } from '../../shared/types.ts'
import { revisionText } from '../assistant/catalog.ts'
import type { RoutePlugin } from '../context.ts'
import { scopeOf, visibleStates } from '../health/summary.ts'
import {
  type ApprovedTarget,
  type CheckPlan,
  type Destination,
  type DestinationResult,
  destinationFrom,
  destinationOf,
  type StoredCheckSettings,
} from '../monitoring/index.ts'
import { OutboundError } from '../outbound/index.ts'
import { appHealth } from './status.ts'

const MAX_AT_ONCE = 200

const KIND_WORDS: Record<string, string | undefined> = {
  name: 'a host name; the address it resolves to is checked each time it is contacted',
  public: 'a public address',
  private: 'an address on a private network',
  unique_local: 'an address on a private network',
  cgnat: 'an address on a shared or VPN network',
  loopback: 'this machine itself, allowed only because FOCUS_ALLOW_LOOPBACK is set',
}

export const targetRoutes: RoutePlugin = async (app, { ctx }) => {
  const { store, health, auth, layoutFile } = ctx
  const body = (req: { body?: unknown }) =>
    (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>

  const refuse = (reply: FastifyReply, d: { code: string; reason: string }) =>
    reply.code(400).send({ error: d.reason, code: d.code })
  const sendOutbound = (reply: FastifyReply, err: unknown) => {
    if (!(err instanceof OutboundError)) throw err
    return reply.code(err.code === 'not_approved' ? 409 : 400).send({ error: err.message, code: err.code })
  }
  const record = (req: FastifyRequest, event: string, destination: string) => {
    const p = ctx.principal(req)
    auth.audit.record(event, {
      accountId: p?.accountId,
      accountName: p?.name,
      ip: ctx.meta(req).ip,
      detail: { destination },
    })
  }
  const overview = () => {
    const pending = health.pending()
    return {
      targets: health.approved(),
      pending,
      /** Destinations that were in use before approvals existed and still wait for one. */
      upgrade: { pending: pending.filter((p) => p.fromUpgrade).length },
      privateAuthorities: health.caFiles(),
      loopbackAllowed: health.client.policy.allowLoopback,
    }
  }
  /** What approving a destination means, in plain words. Works it out; contacts nothing. */
  const describe = (d: Destination) => {
    const target = health.targets.get(d.scheme, d.host, d.port)
    const kind = KIND_WORDS[d.addressKind]
    return {
      ...d,
      approved: !!target,
      needsPin: !!target?.needsPin,
      pinned: !!target?.tlsPinSha256,
      wantsPin: health.wantsPin(d.destination),
      /** False for addresses that are never contacted, whatever is approved. */
      canBeApproved: health.canApprove(d),
      says: health.canApprove(d)
        ? `${health.observer} will contact ${d.destination} (${kind}). Nothing else is contacted, redirects are not followed, and its certificate is always checked.`
        : `${d.destination} is an address that is never contacted.`,
    }
  }

  // Everything approved, and everything that waits for approval, with what uses it.
  app.get('/api/targets', async () => overview())

  // Body: { url } or { destinations: [...] }. Says what approving would allow. Contacts nothing:
  // no request, and no name lookup either.
  app.post('/api/targets/preview', async (req, reply) => {
    const b = body(req)
    const list = Array.isArray(b.destinations) ? b.destinations : b.url !== undefined ? [b.url] : [b]
    if (list.length === 0 || list.length > MAX_AT_ONCE)
      return reply.code(400).send({ error: 'Give between 1 and 200 destinations.', code: 'invalid_request' })
    const out = []
    for (const item of list) {
      const d = destinationFrom(item)
      if (!d.ok) return refuse(reply, d)
      const { ok: _ok, ...destination } = d
      out.push(describe(destination))
    }
    return { destinations: out }
  })

  // Approves one destination or several. Body: { destinations: ["https://films.home.example:443", ...] }
  // or { url } or { scheme, host, port }; optional `allowPrivate` (default true: the destination may
  // be on the home network) and, for one https destination, `tlsPinSha256`.
  // The list has to be the one the owner was shown: each entry is approved exactly as written.
  // Approving contacts nothing; approved checks then start on their own.
  app.post('/api/targets', async (req, reply) => {
    const b = body(req)
    const list = Array.isArray(b.destinations) ? b.destinations : [b.url ?? b]
    if (list.length === 0 || list.length > MAX_AT_ONCE)
      return reply.code(400).send({ error: 'Give between 1 and 200 destinations.', code: 'invalid_request' })
    if (b.tlsPinSha256 && list.length !== 1)
      return reply
        .code(400)
        .send({ error: 'A certificate is pinned for one destination at a time.', code: 'invalid_request' })
    const parsed: (DestinationResult & { ok: true })[] = []
    for (const item of list) {
      const d = destinationFrom(item)
      if (!d.ok) return refuse(reply, d)
      if (!describe(d).canBeApproved)
        return reply.code(400).send({
          error:
            d.addressKind === 'loopback'
              ? `${d.destination} is this machine itself, which is not contacted unless FOCUS_ALLOW_LOOPBACK=1 is set on the server.`
              : `${d.destination} is an address that is never contacted.`,
          code: 'denied_address',
        })
      parsed.push(d)
    }
    const who = ctx.principal(req)!
    const approved: ApprovedTarget[] = []
    try {
      store.transaction(() => {
        for (const d of parsed) {
          const pin = typeof b.tlsPinSha256 === 'string' && b.tlsPinSha256 ? b.tlsPinSha256 : null
          approved.push(
            health.targets.approve({
              scheme: d.scheme,
              host: d.host,
              port: d.port,
              allowPrivate: b.allowPrivate !== false,
              tlsPinSha256: pin,
              // Something that used to accept any certificate uses it: ask the owner to confirm the certificate first.
              needsPin: health.wantsPin(d.destination) ? true : undefined,
              approvedBy: who.name,
              approvedAt: new Date(health.now()).toISOString(),
            }),
          )
        }
      })
    } catch (err) {
      return sendOutbound(reply, err)
    }
    for (const t of approved) record(req, 'target.approved', t.destination)
    ctx.refresh()
    ctx.runner.wake()
    return { approved, ...overview() }
  })

  // Body: { destination } or { scheme, host, port }. Checks and integrations that use it stop at once.
  app.post('/api/targets/revoke', async (req, reply) => {
    const d = destinationFrom(body(req).destination ?? body(req))
    if (!d.ok) return refuse(reply, d)
    if (!health.targets.revoke(d.scheme, d.host, d.port))
      return reply.code(404).send({ error: 'That destination is not approved.', code: 'no_such_target' })
    record(req, 'target.revoked', d.destination)
    ctx.refresh()
    return overview()
  })

  // Reads the certificate an approved https destination presents, so the owner can compare and pin
  // it. THIS CONTACTS THE DESTINATION: one TLS handshake, no request. Body: { destination }.
  // When the certificate already verifies (a public authority, or one of the owner's in <data>/ca),
  // a destination that was waiting for a pin is released: no pin is needed.
  app.post('/api/targets/inspect', async (req, reply) => {
    const d = destinationFrom(body(req).destination ?? body(req))
    if (!d.ok) return refuse(reply, d)
    const target = health.targets.get(d.scheme, d.host, d.port)
    if (!target)
      return reply
        .code(409)
        .send({ error: 'Approve the destination first. Nothing was contacted.', code: 'not_approved' })
    if (d.scheme !== 'https')
      return reply.code(400).send({ error: 'Only an https destination has a certificate.', code: 'invalid_request' })
    try {
      const certificate = await health.client.inspectCertificate(`${d.destination}/`, {
        purpose: 'probe',
        approval: health.targets.approvalOf(target),
        timeoutMs: 8000,
      })
      if (certificate.trusted && target.needsPin) {
        health.targets.setPin(d.scheme, d.host, d.port, null)
        ctx.refresh()
        ctx.runner.wake()
      }
      const now = health.targets.get(d.scheme, d.host, d.port)!
      return { certificate, target: now, matchesPin: now.tlsPinSha256 ? now.tlsPinSha256 === certificate.sha256 : null }
    } catch (err) {
      return sendOutbound(reply, err)
    }
  })

  // Body: { destination, sha256 }. Pins that exact certificate: from then on only it is accepted
  // for this destination. `sha256: null` removes the pin and returns to normal verification.
  // Contacts nothing.
  app.post('/api/targets/pin', async (req, reply) => {
    const b = body(req)
    const d = destinationFrom(b.destination ?? b)
    if (!d.ok) return refuse(reply, d)
    if (b.sha256 !== null && typeof b.sha256 !== 'string')
      return reply
        .code(400)
        .send({ error: 'Give the SHA-256 of the certificate, or null to remove the pin.', code: 'invalid_request' })
    try {
      const target = health.targets.setPin(d.scheme, d.host, d.port, b.sha256 as string | null)
      if (!target) return reply.code(404).send({ error: 'That destination is not approved.', code: 'no_such_target' })
      record(req, b.sha256 === null ? 'target.pin_removed' : 'target.pinned', d.destination)
      ctx.refresh()
      ctx.runner.wake()
      return { target, ...overview() }
    } catch (err) {
      return sendOutbound(reply, err)
    }
  })

  // Reads the owner's certificate authorities (<data>/ca/*.pem) again. Contacts nothing.
  app.post('/api/targets/reload-ca', async () => health.reloadCa())

  // ---------- One application's check ----------

  const find = (req: FastifyRequest): { profile: Profile; app: AppEntry } | null => {
    const layoutId = (req.query as { profile?: string })?.profile || store.defaultProfileId() || ''
    const profile = store.getProfile(layoutId)
    const found = profile?.apps.find((a) => a.id === String((req.params as { id: string }).id))
    return profile && found ? { profile, app: found } : null
  }
  const noApp = (reply: FastifyReply) => reply.code(404).send({ error: 'No such application.', code: 'no_such_app' })

  const checkView = (plan: CheckPlan, a: AppEntry) => {
    const state = visibleStates(health.states(), scopeOf([plan.layoutId], [plan.appId]), health.now())[0]
    return {
      layoutId: plan.layoutId,
      appId: plan.appId,
      enabled: !!a.health?.enabled,
      /** The address that is checked. */
      url: plan.url,
      /** True when the check uses the launch link because it has no address of its own. */
      usesLaunchLink: !a.health?.url,
      method: plan.method,
      destination: plan.destination ? describe(plan.destination) : null,
      approved: plan.approved,
      needs: plan.needs,
      blockedReason: plan.blockedReason,
      /** Set up before 0.2: it keeps accepting a sign-in answer (401, 403) unless changed here. */
      legacy: plan.legacy,
      config: plan.config,
      defaults: DEFAULT_CHECK_CONFIG,
      limits: CHECK_LIMITS,
      state: state ? appHealth(state, plan, true) : null,
    }
  }
  const currentPlan = (layoutId: string, appId: string) => health.planFor(layoutId, appId)!
  /** The layout's revision as the layout routes give it ("r12"). */
  const revisionOf = (layoutId: string) => {
    const n = ctx.assistant.catalog.revisionOf(layoutId)
    return n === null ? null : revisionText(n)
  }
  const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

  app.get('/api/apps/:id/check', async (req, reply) => {
    const f = find(req)
    if (!f) return noApp(reply)
    health.sync()
    return { check: checkView(currentPlan(f.profile.id, f.app.id), f.app) }
  })

  // Body: any of { enabled, url, method, intervalSec, timeoutMs, slowMs, expected: { statuses },
  // thresholds: { failuresToWarn, failuresToDown, successesToRecover }, staleFactor,
  // approveDestination }. Saving contacts nothing. Switching a check on does not approve its
  // destination; `approveDestination` does, and must name exactly the destination the check uses
  // ("https://films.home.example:443"), so that what is approved is what the owner was shown.
  app.put('/api/apps/:id/check', async (req, reply) => {
    const f = find(req)
    if (!f) return noApp(reply)
    const b = body(req)
    const bad = (error: string) => reply.code(400).send({ error, code: 'invalid_check' })
    const old = f.app.health ?? { enabled: false }
    const next: HealthCheck = { ...old }
    if (b.enabled !== undefined) next.enabled = b.enabled === true
    if (b.url !== undefined) {
      const url = b.url === null ? '' : String(b.url).trim()
      if (url) {
        const d = destinationOf(url)
        if (!d.ok) return refuse(reply, d)
        next.url = url
      } else delete next.url
    }
    if (b.method !== undefined) {
      if (b.method !== 'GET' && b.method !== 'HEAD') return bad('The method must be GET or HEAD.')
      next.method = b.method
    }
    const whole = (key: 'intervalSec' | 'timeoutMs' | 'slowMs', limits: readonly [number, number]) => {
      const v = b[key]
      if (v === undefined) return true
      if (v === null) {
        delete next[key]
        return true
      }
      if (typeof v !== 'number' || !Number.isFinite(v) || v < limits[0] || v > limits[1]) return false
      next[key] = Math.round(v)
      return true
    }
    if (!whole('intervalSec', CHECK_LIMITS.intervalSec))
      return bad(`Check every ${CHECK_LIMITS.intervalSec[0]} to ${CHECK_LIMITS.intervalSec[1]} seconds.`)
    if (!whole('timeoutMs', CHECK_LIMITS.timeoutMs))
      return bad(`Wait ${CHECK_LIMITS.timeoutMs[0]} to ${CHECK_LIMITS.timeoutMs[1]} milliseconds for an answer.`)
    if (!whole('slowMs', CHECK_LIMITS.slowMs)) return bad('The "slow" mark must be between 1 and 60000 milliseconds.')

    const stored: StoredCheckSettings = structuredClone(currentPlanOrSync(f.profile.id, f.app.id).stored)
    const code = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 100 && n <= 599
    const expected = b.expected as { statuses?: unknown } | undefined
    if (expected?.statuses !== undefined) {
      if (expected.statuses === null) delete stored.expected
      else {
        const list = expected.statuses
        const ok =
          Array.isArray(list) &&
          list.length > 0 &&
          list.length <= 20 &&
          list.every((r) => code(r) || (Array.isArray(r) && r.length === 2 && code(r[0]) && code(r[1]) && r[0] <= r[1]))
        if (!ok) return bad('Expected answers are status codes (200) or ranges ([200, 399]) between 100 and 599.')
        stored.expected = { statuses: list as StatusRule[] as (number | [number, number])[] }
      }
    }
    const thresholds = b.thresholds as Record<string, unknown> | null | undefined
    if (thresholds === null) delete stored.thresholds
    else if (thresholds !== undefined) {
      const t: NonNullable<StoredCheckSettings['thresholds']> = { ...stored.thresholds }
      for (const k of ['failuresToWarn', 'failuresToDown', 'successesToRecover'] as const) {
        const v = thresholds[k]
        if (v === undefined) continue
        if (
          typeof v !== 'number' ||
          !Number.isInteger(v) ||
          v < CHECK_LIMITS.threshold[0] ||
          v > CHECK_LIMITS.threshold[1]
        )
          return bad(`Thresholds are whole numbers from ${CHECK_LIMITS.threshold[0]} to ${CHECK_LIMITS.threshold[1]}.`)
        t[k] = v
      }
      stored.thresholds = t
    }
    if (b.staleFactor === null) delete stored.staleFactor
    else if (b.staleFactor !== undefined) {
      const v = b.staleFactor
      if (
        typeof v !== 'number' ||
        !Number.isInteger(v) ||
        v < CHECK_LIMITS.staleFactor[0] ||
        v > CHECK_LIMITS.staleFactor[1]
      )
        return bad(
          `"Stale after" is a whole number of intervals from ${CHECK_LIMITS.staleFactor[0]} to ${CHECK_LIMITS.staleFactor[1]}.`,
        )
      stored.staleFactor = v
    }

    const checked = destinationOf(next.url || f.app.url)
    if (b.approveDestination !== undefined) {
      const wanted = destinationFrom(b.approveDestination)
      if (!wanted.ok) return refuse(reply, wanted)
      if (!checked.ok || checked.destination !== wanted.destination)
        return reply.code(409).send({
          error: 'The check uses a different destination from the one approved. Nothing was changed.',
          code: 'destination_changed',
          destination: checked.ok ? checked.destination : null,
        })
      if (!describe(wanted).canBeApproved)
        return reply
          .code(400)
          .send({ error: `${wanted.destination} is an address that is not contacted.`, code: 'denied_address' })
    }
    if (next.enabled && !checked.ok) return refuse(reply, checked)

    const who = ctx.principal(req)!
    // The part of a check that lives in the layout (on or off, address, method, timings) is layout
    // content, so changing it gives the layout a new revision, like any other edit. The answer
    // carries both the revision before and the one after, so an editor that holds the layout at
    // `previousRevision` can move to `revision` and its next save is not taken for a conflict.
    // When only settings kept outside the layout change (expected answers, thresholds, an
    // approval), the layout is not written and its revision stays as it was.
    const previousRevision = revisionOf(f.profile.id)
    const layoutChanged = !sameJson(old, next)
    store.transaction(() => {
      if (layoutChanged)
        store.saveProfile({
          ...f.profile,
          apps: f.profile.apps.map((a) => (a.id === f.app.id ? { ...a, health: next } : a)),
        })
      health.saveCheckSettings(f.profile.id, f.app.id, stored)
      if (
        b.approveDestination !== undefined &&
        checked.ok &&
        !health.targets.get(checked.scheme, checked.host, checked.port)
      )
        health.targets.approve({
          scheme: checked.scheme,
          host: checked.host,
          port: checked.port,
          allowPrivate: b.allowPrivate !== false,
          approvedBy: who.name,
          approvedAt: new Date(health.now()).toISOString(),
        })
    })
    if (b.approveDestination !== undefined && checked.ok) record(req, 'target.approved', checked.destination)
    if (layoutChanged) layoutFile.write()
    ctx.refresh()
    const saved = store.getProfile(f.profile.id)!.apps.find((a) => a.id === f.app.id)!
    return {
      check: checkView(currentPlan(f.profile.id, f.app.id), saved),
      // The application's `health` entry exactly as the layout now holds it, for an editor to put
      // into its own copy of the layout, so that its next save does not undo this change.
      health: saved.health ?? null,
      previousRevision,
      revision: revisionOf(f.profile.id),
    }
  })

  function currentPlanOrSync(layoutId: string, appId: string): CheckPlan {
    if (!health.planFor(layoutId, appId)) health.sync()
    return currentPlan(layoutId, appId)
  }

  // "Check now": one check of an approved destination, without waiting for its turn.
  app.post('/api/apps/:id/check', async (req, reply) => {
    const f = find(req)
    if (!f) return noApp(reply)
    const plan = currentPlanOrSync(f.profile.id, f.app.id)
    if (!health.scheduler.requestCheck(f.profile.id, f.app.id))
      return reply.code(409).send({
        error:
          plan.needs === 'approval'
            ? 'This check waits for its destination to be approved. Nothing was contacted.'
            : plan.needs === 'certificate'
              ? 'This check waits for its certificate to be confirmed. Nothing was contacted.'
              : 'This application is not monitored. Nothing was contacted.',
        code: 'not_monitored',
        needs: plan.needs,
      })
    health.scheduler.tick()
    // Wait for the answer, but never longer than the check itself may take.
    let timer: NodeJS.Timeout | undefined
    await Promise.race([
      health.scheduler.whenIdle(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, plan.config.timeoutMs + 1500)
      }),
    ])
    clearTimeout(timer)
    return { check: checkView(plan, f.app) }
  })
}
