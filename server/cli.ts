// `focus-admin`: maintenance commands run on the machine (or in the container) that holds the data.
//
//   docker exec <container> focus-admin <command>        (or: node dist/server/cli.js <command>)
//
// To add a command: add an entry to COMMANDS below with its name, usage line, flags and `run`.
// `run` gets the parsed arguments and a context (settings, and `out`/`err` for printing) and
// returns the exit code. Nothing else needs to change: help and argument checks come from the entry.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Auth, AuthError, isMarkedClaimed, MIN_PASSWORD } from './auth/index.ts'
import { type Config, ConfigError, loadConfig } from './config.ts'
import { BackupError, createBackup, restoreBackup } from './db/backup.ts'
import {
  DamagedDatabaseError,
  DB_FILE,
  LockedError,
  latestVersion,
  MigrationError,
  SchemaTooNewError,
  Store,
  UnknownDatabaseError,
} from './db/index.ts'
import { collectDiagnostics, diagnosticsOk, formatDiagnostics } from './diagnostics.ts'
import { VERSION } from './version.ts'

export interface CliContext {
  config: Config
  env: Record<string, string | undefined>
  out(line: string): void
  err(line: string): void
  /** Reads a password without showing it. Tests replace it; by default it reads the terminal or piped input. */
  readPassword(prompt: string): Promise<string>
}

export interface ParsedArgs {
  positional: string[]
  flags: Record<string, string | boolean>
}

export interface Command {
  name: string
  /** Shown in help after the command name, for example `<file> [--include-key]`. */
  usage: string
  summary: string
  /** Flags the command accepts: 'boolean' for a switch, 'value' for one that takes an argument. */
  flags?: Record<string, 'boolean' | 'value'>
  /** How many positional arguments are required. */
  args?: number
  run(args: ParsedArgs, cli: CliContext): Promise<number> | number
}

export const COMMANDS: Command[] = [
  {
    name: 'version',
    usage: '',
    summary: 'Print the version and the database schema it uses.',
    run(_args, cli) {
      cli.out(`FOCUS Home ${VERSION} (database schema ${latestVersion()})`)
      return 0
    },
  },
  {
    name: 'migrate',
    usage: '',
    summary: 'Upgrade the database now. A verified copy is taken first. The server also does this when it starts.',
    run(_args, cli) {
      const store = new Store(cli.config.dataDir, { keepSnapshots: cli.config.snapshotKeep })
      try {
        const m = store.migration
        if (!m.applied.length) cli.out(`The database is up to date (schema ${m.to}). Nothing was changed.`)
        else if (m.created) cli.out(`A new database was created at schema ${m.to}.`)
        else {
          cli.out(`The database was upgraded from schema ${m.from}${m.legacy ? ' (made by 0.1.0)' : ''} to ${m.to}.`)
          if (m.snapshot) cli.out(`A verified copy from before the upgrade is at ${m.snapshot}`)
        }
      } finally {
        store.close()
      }
      return 0
    },
  },
  {
    name: 'backup',
    usage: '<file> [--include-key]',
    summary: 'Write a private backup (database, layout file, uploaded images) to <file>, for example backup.tar.gz.',
    flags: { 'include-key': 'boolean' },
    args: 1,
    async run(args, cli) {
      const m = await createBackup({
        dataDir: cli.config.dataDir,
        file: args.positional[0],
        includeKey: !!args.flags['include-key'],
        configFile: cli.config.configFile ?? '',
      })
      cli.out(`Backup written to ${args.positional[0]} (${m.files.length} files, schema ${m.schemaVersion}).`)
      cli.out('Keep it private: it holds the password hash and integration settings.')
      if (m.includesKey)
        cli.out('It also holds the secrets key. Anyone with this file can read stored integration secrets.')
      else if (m.keyExists)
        cli.out(
          'The secrets key was left out, so this file alone cannot reveal stored integration secrets. ' +
            'Keep a copy of the key somewhere else, or run again with --include-key and store the file safely.',
        )
      return 0
    },
  },
  {
    name: 'restore',
    usage: '<file> --into <dir>',
    summary: 'Restore a backup into an empty directory. Nothing is ever overwritten.',
    flags: { into: 'value' },
    args: 1,
    async run(args, cli) {
      const into = args.flags.into
      if (typeof into !== 'string' || !into) {
        cli.err('Say where to restore to: focus-admin restore <file> --into <empty directory>')
        return 2
      }
      const m = await restoreBackup({ file: args.positional[0], into })
      cli.out(
        `Restored ${m.files.length} files into ${into} (made ${m.createdAt} by version ${m.appVersion}, schema ${m.schemaVersion}).`,
      )
      if (m.keyExists && !m.includesKey)
        cli.out(
          'This backup does not hold the secrets key. Copy the key file into the directory before starting, or enter the integration secrets again.',
        )
      if (m.schemaVersion < latestVersion())
        cli.out(
          `The database was from an older version and has been upgraded to schema ${latestVersion()}. A copy as it was in the backup is in the snapshots folder.`,
        )
      cli.out(`Start FOCUS Home with FOCUS_DATA_DIR=${into} to use it.`)
      return 0
    },
  },
  {
    name: 'setup-token',
    usage: '[--new]',
    summary:
      'Print the one-time setup code for an installation nobody owns yet. --new replaces it. Run it where the data is.',
    flags: { new: 'boolean' },
    run(args, cli) {
      if (isMarkedClaimed(cli.config.dataDir)) {
        cli.err(
          'This FOCUS Home already has an owner, so there is no setup code. If the owner password is lost, run: focus-admin reset-owner',
        )
        return 1
      }
      const store = new Store(cli.config.dataDir, { keepSnapshots: cli.config.snapshotKeep })
      try {
        const auth = new Auth(store, { setupCodeMs: cli.config.setupCodeMs })
        if (auth.ownerExists()) {
          cli.err(
            'This FOCUS Home already has an owner, so there is no setup code. If the owner password is lost, run: focus-admin reset-owner',
          )
          return 1
        }
        const current = args.flags.new ? null : auth.currentSetupCode()
        const code = current ?? auth.newSetupCode()
        cli.out(code.code)
        cli.err(
          `${current ? 'Setup code' : 'New setup code'} for FOCUS Home. It works once, until ${new Date(code.expiresAt).toISOString()}. Type it on the setup page.`,
        )
      } finally {
        store.close()
      }
      return 0
    },
  },
  {
    name: 'reset-owner',
    usage: '',
    summary:
      'Set a new owner password and sign everyone out. Asks for the password (or reads it from piped input); it is never given as an argument.',
    async run(_args, cli) {
      if (!fs.existsSync(path.join(cli.config.dataDir, DB_FILE))) {
        cli.err(
          `There is no database in ${cli.config.dataDir}. Restore a backup first (focus-admin restore <file> --into <empty directory>), or check --data-dir.`,
        )
        return 1
      }
      const password = await cli.readPassword(`New owner password (at least ${MIN_PASSWORD} characters): `)
      const store = new Store(cli.config.dataDir, { keepSnapshots: cli.config.snapshotKeep })
      try {
        const result = await new Auth(store).resetOwner(password)
        cli.out(
          result.created ? 'An owner account was created with the new password.' : 'The owner password was changed.',
        )
        cli.out(
          `Everyone was signed out (${result.sessionsEnded} session${result.sessionsEnded === 1 ? '' : 's'} ended). Sign in as the owner with the new password.`,
        )
        cli.out('If the server showed "recovery needed", restart it now.')
      } finally {
        store.close()
      }
      return 0
    },
  },
  {
    name: 'diagnostics',
    usage: '[--json] [--show-private]',
    summary:
      'Check the installation: version, schema, storage and database. Host names stay hidden unless --show-private.',
    flags: { json: 'boolean', 'show-private': 'boolean' },
    run(args, cli) {
      const d = collectDiagnostics(cli.config, cli.env, { showPrivate: !!args.flags['show-private'] })
      cli.out(args.flags.json ? JSON.stringify(d, null, 2) : formatDiagnostics(d))
      return diagnosticsOk(d) ? 0 : 1
    },
  },
]

function help(): string {
  const width = Math.max(...COMMANDS.map((c) => `${c.name} ${c.usage}`.length))
  return [
    `focus-admin ${VERSION}: look after a FOCUS Home installation.`,
    '',
    'Usage: focus-admin [--data-dir <dir>] <command>',
    '',
    ...COMMANDS.map((c) => `  ${`${c.name} ${c.usage}`.padEnd(width + 2)}${c.summary}`),
    '',
    'The data directory comes from --data-dir, or from FOCUS_DATA_DIR, as for the server.',
  ].join('\n')
}

class UsageError extends Error {}

/**
 * Reads a password from the terminal without showing it (asked twice), or the first line of piped
 * input. Never from the command line, where other users of the machine could see it.
 */
async function readPasswordFromTerminal(prompt: string): Promise<string> {
  const input = process.stdin
  if (!input.isTTY) {
    let text = ''
    input.setEncoding('utf8')
    for await (const chunk of input) text += chunk
    return text.split(/\r?\n/)[0]
  }
  const ask = (label: string) =>
    new Promise<string>((resolve, reject) => {
      process.stderr.write(label)
      let typed = ''
      input.setRawMode(true)
      input.resume()
      input.setEncoding('utf8')
      const done = (fn: () => void) => {
        input.setRawMode(false)
        input.pause()
        input.off('data', onData)
        process.stderr.write('\n')
        fn()
      }
      const onData = (data: string) => {
        for (const ch of data) {
          if (ch === '\r' || ch === '\n') return done(() => resolve(typed))
          if (ch === '\u0003') return done(() => reject(new UsageError('Cancelled. Nothing was changed.')))
          if (ch === '\u007f' || ch === '\b') typed = typed.slice(0, -1)
          else if (ch >= ' ') typed += ch
        }
      }
      input.on('data', onData)
    })
  const first = await ask(prompt)
  const second = await ask('Type it again: ')
  if (first !== second) throw new UsageError('The two passwords were not the same. Nothing was changed.')
  return first
}

function parse(argv: string[], known: Record<string, 'boolean' | 'value'>): ParsedArgs {
  const out: ParsedArgs = { positional: [], flags: {} }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) {
      out.positional.push(a)
      continue
    }
    const [name, inline] = a.slice(2).split(/=(.*)/s)
    const kind = known[name]
    if (!kind) throw new UsageError(`Unknown option --${name}.`)
    if (kind === 'boolean') out.flags[name] = true
    else {
      const value = inline ?? argv[++i]
      if (value === undefined) throw new UsageError(`--${name} needs a value.`)
      out.flags[name] = value
    }
  }
  return out
}

/** Runs one command. Returns the exit code: 0 done, 1 failed, 2 used wrongly. */
export async function runCli(argv: string[], io: Partial<Omit<CliContext, 'config'>> = {}): Promise<number> {
  const out = io.out ?? ((line: string) => console.log(line))
  const err = io.err ?? ((line: string) => console.error(line))
  const readPassword = io.readPassword ?? readPasswordFromTerminal
  const env = { ...(io.env ?? process.env) }
  try {
    // Options before the command belong to focus-admin itself.
    const rest = [...argv]
    while (rest[0]?.startsWith('--')) {
      const [name, inline] = rest.shift()!.slice(2).split(/=(.*)/s)
      if (name === 'help') rest.length = 0
      else if (name === 'data-dir') {
        const value = inline ?? rest.shift()
        if (!value) throw new UsageError('--data-dir needs a directory.')
        env.FOCUS_DATA_DIR = value
      } else throw new UsageError(`Unknown option --${name}.`)
    }
    const name = rest.shift()
    if (!name || name === 'help') {
      out(help())
      return name || argv.includes('--help') ? 0 : 2
    }
    const command = COMMANDS.find((c) => c.name === name)
    if (!command) throw new UsageError(`Unknown command "${name}".`)
    const args = parse(rest, { ...command.flags, 'data-dir': 'value' })
    if (typeof args.flags['data-dir'] === 'string') env.FOCUS_DATA_DIR = args.flags['data-dir']
    if (args.positional.length !== (command.args ?? 0))
      throw new UsageError(`Usage: focus-admin ${command.name} ${command.usage}`.trim())
    return await command.run(args, { config: loadConfig(env), env, out, err, readPassword })
  } catch (e: any) {
    if (e instanceof UsageError) {
      err(`${e.message}\nRun "focus-admin help" to see the commands.`)
      return 2
    }
    // Errors with a plain message for the operator are printed as they are; anything else in full.
    const plain = [
      AuthError,
      ConfigError,
      BackupError,
      SchemaTooNewError,
      MigrationError,
      LockedError,
      UnknownDatabaseError,
      DamagedDatabaseError,
    ].some((kind) => e instanceof kind)
    err(plain ? e.message : String(e?.stack ?? e))
    return 1
  }
}

// Only when run as a program (not when imported by a test).
const invoked = process.argv[1] && fs.existsSync(process.argv[1]) ? fs.realpathSync(process.argv[1]) : ''
if (invoked && invoked === fileURLToPath(import.meta.url)) process.exitCode = await runCli(process.argv.slice(2))
