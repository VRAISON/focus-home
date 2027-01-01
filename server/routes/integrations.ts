// Integrations. Owner only (the default for every route): the settings hold credentials.
// Secrets are encrypted in the database (see `server/auth/secrets.ts`) and never sent to the browser;
// when they cannot be decrypted the instance carries `secretsProblem` so the interface can say why.
//
// An integration contacts its device only after the owner approved the destination (scheme, host
// and port). That happens at the moment of saving: the interface shows what will be contacted
// (`contacts`, from "preview") and sends `approve: true` with the save. Saving without it stores
// the settings and contacts nothing; the integration then waits, and says so.
import type { IntegrationInstance } from '../../shared/types.ts'
import { SecretsKeyError } from '../auth/secrets.ts'
import type { RoutePlugin } from '../context.ts'
import { findIntegration, integrationTypes } from '../integrations/index.ts'
import { OutboundError } from '../outbound/index.ts'

export const integrationRoutes: RoutePlugin = async (app, { ctx }) => {
  const { store, runner } = ctx

  const masked = (i: IntegrationInstance): IntegrationInstance => {
    const def = findIntegration(i.type)
    const config = { ...i.config },
      hasSecret: Record<string, boolean> = {}
    for (const f of def?.fields ?? [])
      if (f.type === 'secret') {
        hasSecret[f.key] = !!config[f.key]
        config[f.key] = ''
      }
    return { ...i, config, hasSecret }
  }
  /** Keeps a stored secret when the browser sends an empty one back. */
  const withSecrets = (incoming: IntegrationInstance): IntegrationInstance => {
    const old = store.listIntegrations().find((x) => x.id === incoming.id)
    const def = findIntegration(incoming.type)
    const config = { ...incoming.config }
    for (const f of def?.fields ?? [])
      if (f.type === 'secret' && !config[f.key] && old?.config[f.key]) config[f.key] = old.config[f.key]
    return {
      id: incoming.id,
      type: incoming.type,
      name: String(incoming.name || def?.name || incoming.type),
      enabled: incoming.enabled !== false,
      config,
    }
  }
  const { health } = ctx
  /** Each instance with what it contacts and whether that is approved. */
  const instances = () =>
    store.listIntegrations().map((i) => ({ ...masked(i), contacts: health.integrationContacts(i) }))
  /** Approves every destination these settings name, in the owner's name. Contacts nothing. */
  const approve = (req: import('fastify').FastifyRequest, instance: IntegrationInstance, allowPrivate: boolean) => {
    const who = ctx.principal(req)!
    for (const d of health.integrationContacts(instance)) {
      if (d.approved) continue
      health.targets.approve({
        scheme: d.scheme,
        host: d.host,
        port: d.port,
        allowPrivate,
        approvedBy: who.name,
        approvedAt: new Date(health.now()).toISOString(),
      })
      ctx.auth.audit.record('target.approved', {
        accountId: who.accountId,
        accountName: who.name,
        ip: ctx.meta(req).ip,
        detail: { destination: d.destination, integration: instance.id },
      })
    }
  }
  const outboundRefusal = (reply: import('fastify').FastifyReply, err: unknown) => {
    if (!(err instanceof OutboundError)) throw err
    return reply.code(400).send({ error: err.message, code: err.code })
  }

  app.get('/api/integrations', async () => ({
    types: integrationTypes(),
    instances: instances(),
  }))
  // Body: { type, config }. What an integration with these settings would contact. Contacts nothing.
  app.post('/api/integrations/preview', async (req, reply) => {
    const body = (req.body ?? {}) as IntegrationInstance
    if (!findIntegration(body?.type)) return reply.code(400).send({ error: 'Unknown integration type.' })
    return { contacts: health.integrationContacts({ type: body.type, config: body.config ?? {} }) }
  })
  // Body: the instance, plus `approve: true` to approve what it contacts (and `allowPrivate: false`
  // when the device is not on the home network).
  app.put('/api/integrations/:id', async (req, reply) => {
    const raw = req.body as IntegrationInstance & { approve?: boolean; allowPrivate?: boolean }
    const body = { ...raw, id: (req.params as any).id as string }
    if (!findIntegration(body.type)) return reply.code(400).send({ error: 'Unknown integration type.' })
    const instance = withSecrets(body)
    try {
      store.saveIntegration(instance)
      if (raw.approve === true) approve(req, instance, raw.allowPrivate !== false)
    } catch (err) {
      // The key file is there but unusable: say so instead of failing without a reason.
      if (err instanceof SecretsKeyError) return reply.code(409).send({ error: err.message, code: 'secrets_key' })
      return outboundRefusal(reply, err)
    }
    runner.sync(store.listIntegrations())
    if (raw.approve === true) runner.wake()
    return { instances: instances() }
  })
  app.delete('/api/integrations/:id', async (req) => {
    store.deleteIntegration((req.params as any).id)
    runner.sync(store.listIntegrations())
    return { instances: instances() }
  })
  // Runs one poll with the given settings. THIS CONTACTS THE DEVICE, so its destination has to be
  // approved first: either already, or with `approve: true` in this request. Otherwise nothing is
  // contacted and the answer lists what is waiting.
  app.post('/api/integrations/test', async (req, reply) => {
    const raw = req.body as IntegrationInstance & { approve?: boolean; allowPrivate?: boolean }
    if (!findIntegration(raw?.type)) return reply.code(400).send({ error: 'Unknown integration type.' })
    const instance = withSecrets(raw)
    try {
      if (raw.approve === true) approve(req, instance, raw.allowPrivate !== false)
    } catch (err) {
      return outboundRefusal(reply, err)
    }
    const contacts = health.integrationContacts(instance)
    if (contacts.some((d) => !d.approved || d.needsPin))
      return reply.code(409).send({
        error: 'Nothing was contacted. Approve what this integration contacts first.',
        code: 'not_approved',
        contacts,
      })
    return runner.test(instance)
  })
}
