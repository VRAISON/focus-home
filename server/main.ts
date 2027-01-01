// Starts FOCUS Home. Everything is configured through environment variables; see `server/config.ts`.
import { type AppOptions, buildApp, buildRecoveryApp } from './app.ts'
import { RecoveryNeededError } from './auth/index.ts'
import { ConfigError, ENV_VARS, loadConfig } from './config.ts'
import {
  DamagedDatabaseError,
  LockedError,
  MigrationError,
  SchemaTooNewError,
  UnknownDatabaseError,
} from './db/index.ts'

/** Problems the operator can act on are printed as plain text, without a stack trace. */
function fail(err: unknown): never {
  const known =
    err instanceof ConfigError ||
    err instanceof SchemaTooNewError ||
    err instanceof MigrationError ||
    err instanceof LockedError ||
    err instanceof UnknownDatabaseError ||
    err instanceof DamagedDatabaseError
  console.error(known ? `FOCUS Home did not start.\n${(err as Error).message}` : err)
  process.exit(1)
}

try {
  const config = loadConfig()
  const options: AppOptions = {
    dataDir: config.dataDir,
    configFile: config.configFile,
    webDir: config.webDir,
    allowedHosts: config.allowedHosts,
    allowLoopback: config.allowLoopback,
    observerName: config.observerName,
    linkSchemes: config.linkSchemes,
    assistant: { proposalTtlMs: config.proposalTtlMs },
    relaxedLimits: config.relaxedLimits,
    // Only for the settings list in diagnostics. A secret's value is not passed on at all.
    env: Object.fromEntries(
      ENV_VARS.filter((v) => process.env[v.name] !== undefined).map((v) => [
        v.name,
        v.shows === 'secret' ? 'set' : process.env[v.name],
      ]),
    ),
    insecureLocal: config.insecureLocal,
    trustedOrigins: config.trustedOrigins,
    trustedProxies: config.trustedProxies,
    sessionIdleMs: config.sessionIdleMs,
    sessionMaxMs: config.sessionMaxMs,
    setupCodeMs: config.setupCodeMs,
    logger: config.log.level === 'silent' ? false : config.log,
    snapshotKeep: config.snapshotKeep,
  }
  if (config.legacyAdminPassword)
    console.warn(
      'WARNING: FOCUS_ADMIN_PASSWORD is set but is no longer used, and was ignored. Remove it from the container settings. ' +
        'The owner password is unchanged; to set a new one run "focus-admin reset-owner" on this machine.',
    )
  if (config.insecureLocal)
    console.warn(
      'WARNING: FOCUS_INSECURE_LOCAL=1: sign-in is allowed over plain http and the sign-in cookie is not marked secure. ' +
        'Use this only on a network you trust, or for development.',
    )

  if (config.relaxedLimits)
    console.warn(
      '\n*** WARNING: FOCUS_TEST_RELAXED_LIMITS=1 ***\n' +
        '*** The limits on wrong passwords, wrong setup codes and requests per address are OFF. ***\n' +
        '*** This is for automated tests and development only. Anyone who can reach this server can guess passwords without being slowed down. ***\n',
    )

  let app: Awaited<ReturnType<typeof buildApp>>['app']
  let health: Awaited<ReturnType<typeof buildApp>>['health'] | undefined
  try {
    const built = await buildApp(options)
    app = built.app
    health = built.health
    const m = built.store.migration
    if (m.applied.length && !m.created)
      console.log(
        `Database upgraded from schema ${m.from || '0 (made by 0.1.0)'} to ${m.to}.` +
          (m.snapshot ? ` A copy from before the upgrade is at ${m.snapshot}` : ''),
      )
    // The setup code itself is never printed: logs are kept, copied and shared.
    if (!built.ownership.claimed)
      console.log(
        'This FOCUS Home has no owner yet. To see the one-time setup code, run on this machine:\n' +
          '    focus-admin setup-token        (with Docker: docker exec <container> focus-admin setup-token)\n' +
          `The code can be used once, until ${new Date(built.ownership.expiresAt).toISOString()}.`,
      )
  } catch (err) {
    if (!(err instanceof RecoveryNeededError)) throw err
    // Claimed before, and the database cannot vouch for the owner: serve the locked page, never setup.
    console.error(
      `FOCUS Home is locked: recovery is needed.\n${err.message}\n${err.steps.map((s) => `  - ${s}`).join('\n')}`,
    )
    app = (await buildRecoveryApp(options, err)).app
  }

  // Shut down once, in order: stop taking requests, stop the timers, close the database.
  let stopping = false
  const stop = (signal: string) => {
    if (stopping) return
    stopping = true
    console.log(`${signal} received; FOCUS Home is shutting down.`)
    // If something holds a connection open, do not hang forever.
    setTimeout(() => process.exit(1), 10_000).unref()
    app.close().then(
      () => process.exit(0),
      (err) => {
        console.error(err)
        process.exit(1)
      },
    )
  }
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => stop(sig))

  // Listens on the local network only by default in a container (0.0.0.0 inside it); never opens a tunnel or a public address.
  await app.listen({ port: config.port, host: config.host })
  console.log(`FOCUS Home is running on port ${config.port} (data in ${config.dataDir})`)
  if (config.allowLoopback)
    console.warn(
      'WARNING: FOCUS_ALLOW_LOOPBACK=1: an approved health check or integration may reach this machine itself. ' +
        'Use this only for development, or when FOCUS Home shares the network of its host.',
    )
  // The health checks start last: the page is already being served if monitoring has a problem.
  // Only destinations the owner approved are ever checked. Closing the server stops them.
  health?.start()
} catch (err) {
  fail(err)
}
