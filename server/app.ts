// Puts the server together: storage, sign-in, the health checks, the rules every request must
// pass, and the routes. The routes themselves live in `server/routes/`.

import fs from 'node:fs'
import path from 'node:path'
import cookie from '@fastify/cookie'
import helmet from '@fastify/helmet'
import rateLimit from '@fastify/rate-limit'
import fstatic from '@fastify/static'
import Fastify, { type FastifyInstance, LogController } from 'fastify'
import { demoProfile, emptyProfile } from '../shared/defaults.ts'
import type { Session } from '../shared/types.ts'
import { createAssistantServices } from './assistant/services.ts'
import { type AccessLevel, installAccess } from './auth/access.ts'
import { Auth, isMarkedClaimed, MIN_PASSWORD, RecoveryNeededError } from './auth/index.ts'
import { defaultObserverName } from './config.ts'
import type { AppContext, AppOptions } from './context.ts'
import { DamagedDatabaseError, DB_FILE, Store } from './db/index.ts'
import { IntegrationRunner } from './integrations/index.ts'
import { createLayoutFile } from './layout-file.ts'
import { Monitoring } from './monitoring/index.ts'
import { assistantRoutes } from './routes/assistant.ts'
import { assistantOwnerRoutes } from './routes/assistant-owner.ts'
import { diagnosticsRoutes } from './routes/diagnostics.ts'
import { healthRoutes } from './routes/health.ts'
import { iconRoutes } from './routes/icons.ts'
import { importRoutes } from './routes/imports.ts'
import { integrationRoutes } from './routes/integrations.ts'
import { layoutRoutes } from './routes/layouts.ts'
import { recipeRoutes } from './routes/recipes.ts'
import { sessionRoutes } from './routes/session.ts'
import { statusRoutes } from './routes/status.ts'
import { targetRoutes } from './routes/targets.ts'
import { testHookRoutes } from './routes/test-hooks.ts'
import { viewerRoutes } from './routes/viewers.ts'
import { VERSION } from './version.ts'

export type { AppContext, AppOptions }
export { VERSION }

function loggerOptions(logger: AppOptions['logger']) {
  if (!logger) return { logger: false as const }
  const level = logger === true ? 'info' : logger.level
  const requests = logger === true ? true : !!logger.requests
  // Logs stay small: one line per event, no request or response bodies, and no sign-in details.
  // A request is logged as its method and path only: no query string (it can hold a search or a
  // layout name), no headers at all (so no cookie and no authorization), no host name.
  return {
    logger: {
      level,
      ...(logger !== true && logger.stream ? { stream: logger.stream } : {}),
      redact: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'],
      serializers: {
        req: (req: { method?: string; url?: string }) => ({
          method: req.method,
          url: String(req.url ?? '')
            .split('?')[0]
            .slice(0, 200),
        }),
        res: (res: { statusCode?: number }) => ({ statusCode: res.statusCode }),
      },
    },
    logController: new LogController({ disableRequestLogging: !requests }),
  }
}

/** Security headers for every answer. A route may set a stricter content policy of its own (uploaded images do). */
async function secure(app: FastifyInstance) {
  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        // Inline style attributes are used for colours and positions chosen by the owner.
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        fontSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        workerSrc: ["'self'"],
        manifestSrc: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
      },
    },
    referrerPolicy: { policy: 'no-referrer' },
    frameguard: { action: 'deny' },
    // Not sent: on a home server it would force https for every other service on the same host
    // name. A reverse proxy that serves only FOCUS Home under its name can add it.
    hsts: false,
    crossOriginEmbedderPolicy: false,
  })
}

function serveWeb(app: FastifyInstance, webDir?: string) {
  if (!webDir || !fs.existsSync(webDir)) return
  return app
    .register(fstatic, {
      root: path.resolve(webDir),
      preCompressed: true,
      wildcard: false,
      setHeaders: (res, file) => {
        if (/\/assets\//.test(file)) res.header('Cache-Control', 'public, max-age=31536000, immutable')
        else if (/\/icons\//.test(file)) res.header('Cache-Control', 'public, max-age=604800')
        else res.header('Cache-Control', 'no-cache')
      },
    })
    .then(() => {
      app.setNotFoundHandler((req, reply) =>
        req.url.startsWith('/api/') ? reply.code(404).send({ error: 'Not found' }) : reply.sendFile('index.html'),
      )
    })
}

/** Where a trusted reverse proxy is configured, its X-Forwarded-* headers are believed; otherwise never. */
const proxyTrust = (opts: AppOptions) => (opts.trustedProxies?.length ? opts.trustedProxies : false)

/**
 * Builds the server. Throws RecoveryNeededError when this data directory was claimed before and
 * the database is missing, unreadable or without an owner: setup is never offered a second time.
 * `main.ts` then serves `buildRecoveryApp` instead.
 */
export async function buildApp(opts: AppOptions) {
  const marked = isMarkedClaimed(opts.dataDir)
  if (marked && !fs.existsSync(path.join(opts.dataDir, DB_FILE))) throw new RecoveryNeededError('database-missing')
  // Opening the store upgrades the database first. If that is refused or fails, nothing is served.
  let store: Store
  try {
    store = new Store(opts.dataDir, { keepSnapshots: opts.snapshotKeep })
  } catch (err) {
    if (marked && err instanceof DamagedDatabaseError) throw new RecoveryNeededError('database-damaged', err.message)
    throw err
  }
  const auth = new Auth(store, {
    now: opts.now,
    sessionIdleMs: opts.sessionIdleMs,
    sessionMaxMs: opts.sessionMaxMs,
    setupCodeMs: opts.setupCodeMs,
    relaxedLimits: opts.relaxedLimits,
    sleep: opts.authSleep,
  })
  let ownership: ReturnType<Auth['prepare']>
  try {
    if (marked && !auth.ownerExists()) throw new RecoveryNeededError('no-owner')
    ownership = auth.prepare()
  } catch (err: any) {
    store.close()
    if (marked && err?.code === 'ERR_SQLITE_ERROR') throw new RecoveryNeededError('database-damaged', err.message)
    throw err
  }
  // Everything outbound: one client, the owner's approved destinations, and the health checks.
  // Building it contacts nothing, and so does `sync`; the checks start with `health.start()`.
  const health = new Monitoring({
    store,
    dataDir: opts.dataDir,
    observer: opts.observerName || defaultObserverName(),
    allowedHosts: opts.allowedHosts,
    allowLoopback: opts.allowLoopback,
    clock: opts.clock,
    probe: opts.probe,
    resolver: opts.resolver,
    scheduler: opts.health,
  })
  const runner = new IntegrationRunner({
    client: health.client,
    onError: (err) => health.errors.add('integration', err),
    blocked: (instance) => {
      const waiting = health.integrationContacts(instance).find((d) => !d.approved || d.needsPin)
      if (!waiting) return null
      return waiting.approved
        ? `Waiting for you to confirm the certificate of ${waiting.destination}. Nothing is sent until you do.`
        : `Waiting for your approval. Nothing is contacted until you approve ${waiting.destination}.`
    },
  })
  const app: FastifyInstance = Fastify({
    ...loggerOptions(opts.logger),
    bodyLimit: 16 * 1024 * 1024,
    trustProxy: proxyTrust(opts),
  })
  await app.register(cookie)
  await secure(app)
  // Off for everything except the routes that ask for it (setup, sign-in, password change).
  await app.register(rateLimit, {
    global: false,
    errorResponseBuilder: (_req, context) => ({
      statusCode: 429,
      error: `Too many requests. Try again in ${context.after}.`,
      code: 'too_many_requests',
    }),
  })
  if (store.sealProblem) app.log.warn(store.sealProblem)

  const refresh = () => {
    health.sync()
    runner.sync(store.listIntegrations())
  }
  const layoutFile = createLayoutFile({
    store,
    file: opts.configFile || undefined,
    warn: (err, message) => app.log.warn({ err }, message),
    onLoaded: () => {
      auth.pruneLayouts()
      refresh()
    },
  })

  // ---------- First start ----------
  if (!layoutFile.readIfChanged() && store.listProfiles().length === 0) {
    store.saveProfile(emptyProfile('home', 'Home'))
    store.saveProfile(demoProfile())
    store.setMeta('default_profile', 'demo')
  }
  if (!store.listIntegrations().length && !store.getMeta('seeded_host')) {
    store.saveIntegration({ id: 'host', type: 'host', name: 'This server', enabled: true, config: {} })
    store.setMeta('seeded_host', '1')
  }
  layoutFile.write()
  refresh()
  layoutFile.watch()

  // ---------- Who may call what (default: the owner only) ----------
  const access = installAccess(app, {
    auth,
    store,
    insecureLocal: !!opts.insecureLocal,
    trustedOrigins: opts.trustedOrigins ?? [],
    linkSchemes: opts.linkSchemes,
  })

  const ctx: AppContext = {
    ...access,
    options: opts,
    store,
    auth,
    health,
    runner,
    assistant: createAssistantServices({
      store,
      now: auth.now,
      options: {
        health: {
          repository: health.repository,
          states: () => health.states(),
          status: () => health.status(),
          now: () => health.now(),
          intervalSec: (layoutId, appId) => health.configFor(layoutId, appId).intervalSec,
        },
        failuresPerMinute: opts.rateLimitMax,
        ...opts.assistant,
      },
      hooks: {
        layoutsChanged: (removed) => {
          if (removed) auth.pruneLayouts()
          layoutFile.write()
          refresh()
        },
      },
    }),
    layoutFile,
    refresh,
    isAdmin: access.isOwner,
    adminOnly: access.requireOwner,
  }

  // ---------- Routes ----------
  // Every /api route with the access level it declared, for the test that proves none is open by accident.
  const apiRoutes: { method: string; url: string; access: AccessLevel; viewerWrites: boolean }[] = []
  app.addHook('onRoute', (route) => {
    if (!route.url.startsWith('/api/')) return
    for (const method of [route.method].flat())
      apiRoutes.push({
        method,
        url: route.url,
        access: route.config?.access ?? 'owner',
        viewerWrites: !!route.config?.viewerWrites,
      })
  })
  for (const routes of [
    healthRoutes,
    sessionRoutes,
    viewerRoutes,
    layoutRoutes,
    statusRoutes,
    targetRoutes,
    integrationRoutes,
    importRoutes,
    iconRoutes,
    diagnosticsRoutes,
    assistantRoutes,
    assistantOwnerRoutes,
    recipeRoutes,
    // Only with FOCUS_TEST_RELAXED_LIMITS=1 (tests and development); otherwise they do not exist.
    ...(opts.relaxedLimits ? [testHookRoutes] : []),
  ])
    await app.register(routes, { ctx })

  // ---------- The web app (public: it holds no data) ----------
  await serveWeb(app, opts.webDir)

  // A short, bounded memory of what was asked, for diagnostics: the route as written in the code
  // ("/api/apps/:id/history"), never the address as typed.
  app.addHook('onResponse', async (req, reply) => {
    const route = req.routeOptions?.url
    if (!route?.startsWith('/api/')) return
    health.requests.add({
      at: new Date().toISOString(),
      method: req.method,
      route,
      status: reply.statusCode,
      ms: Math.round(reply.elapsedTime),
    })
  })
  app.addHook('onError', async (req, _reply, error) => {
    health.errors.add(
      'request',
      Object.assign(new Error(`${req.method} ${req.routeOptions?.url ?? ''}`), {
        code: (error as any)?.code ?? error?.name,
      }),
    )
  })

  // The health checks are started by the caller (`main.ts`), once the server is listening.
  runner.start()
  // Closing the app stops every timer and closes the database, so the process can exit cleanly.
  app.addHook('onClose', async () => {
    health.stop()
    runner.stop()
    layoutFile.stop()
    store.close()
  })
  return { app, store, health, runner, auth, ctx, ownership, apiRoutes }
}

/**
 * The locked server shown when recovery is needed. It serves the page and says what is wrong and
 * what to do, and nothing else: no setup, no sign-in, no data. It opens no database.
 */
export async function buildRecoveryApp(opts: AppOptions, problem: RecoveryNeededError) {
  const app: FastifyInstance = Fastify({ ...loggerOptions(opts.logger), trustProxy: proxyTrust(opts) })
  await secure(app)
  const session: Session = {
    state: 'recovery',
    claimed: true,
    role: null,
    version: VERSION,
    cookieMode: opts.insecureLocal ? 'insecure-local' : 'secure',
    passwordMinLength: MIN_PASSWORD,
    recovery: problem.publicInfo,
    configured: true,
    admin: false,
  }
  app.addHook('onSend', async (req, reply) => {
    if (req.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store')
  })
  app.get('/api/health', async () => ({ ok: true }))
  app.get('/api/session', async () => session)
  app.all('/api/*', async (_req, reply) =>
    reply.code(503).send({ error: problem.publicInfo.message, code: 'recovery_needed', recovery: problem.publicInfo }),
  )
  await serveWeb(app, opts.webDir)
  return { app, problem }
}
