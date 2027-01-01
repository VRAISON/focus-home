# Contributing

Thank you for looking. This page is for people who want to change the code or the documents.

**Before you start:** the project is licensed under Apache-2.0 (see [LICENSE](LICENSE)). What you
contribute is offered under the same licence, and each commit needs a sign-off line (see
[Sign-off](#sign-off)). For anything larger than a small fix, please open an issue to talk about
the change before you spend time on it.

## Set up

You need Node.js 24 or later and npm. Docker is only needed to build the image.

```sh
npm ci
FOCUS_DATA_DIR=/tmp/focus-dev FOCUS_INSECURE_LOCAL=1 npm run dev
```

The interface is on `http://localhost:5183` and the server on port 8090. Print the setup code
with:

```sh
FOCUS_DATA_DIR=/tmp/focus-dev npx tsx server/cli.ts setup-token
```

Always give a development server its own `FOCUS_DATA_DIR`. Without it the server uses the folder
`data` in the repository, which is ignored by git and may hold a real installation.

## Where things are

| Folder | Holds |
| --- | --- |
| `server/` | The server (Fastify, SQLite through `node:sqlite`). `auth/`, `db/`, `health/`, `monitoring/`, `outbound/`, `integrations/`, `routes/`, `assistant/` |
| `shared/` | Types and rules used by both server and interface |
| `src/` | The interface (React) |
| `mcp/` | `focus-mcp`, the assistant bridge |
| `tests/` | Server and unit tests (Vitest) |
| `e2e/` | Browser tests (Playwright). See [e2e/README.md](e2e/README.md) |
| `scripts/` | Generators and checks |
| `config/` | Example files and the layout-file schema |
| `docs/` | Documentation |

[docs/DESIGN.md](docs/DESIGN.md) describes the architecture.

## Checks

Run this before every pull request. It is what the continuous integration runs first.

```sh
npm run check
```

It runs, in order: the formatter check, the linter, the type check and the tests. To fix
formatting: `npx biome check --write <files>`.

Other checks that must pass when you touch their area:

| You changed | Run |
| --- | --- |
| Anything | `npm run check` |
| A setting in `server/config.ts` | `node scripts/gen-config-docs.mjs` (rewrites the table in `docs/CONFIGURATION.md`) |
| A Markdown file | `node scripts/check-doc-links.mjs` |
| The layout file format | Update `config/focus.schema.json`; `npx vitest run tests/docs.test.ts` |
| A dependency, an icon, a font or a logo | `npm run legal` and commit the result; `npm run legal:check` |
| Anything that will be published | `npm run privacy` |
| The interface | The browser tests, below |
| `mcp/` or the assistant API | `npx vitest run tests/mcp tests/assistant-api.test.ts` |

### Tests

```sh
npm test                               # everything under tests/
npx vitest run tests/auth.test.ts      # one file
npx vitest run -t "setup code"         # by name
```

Tests start the real server on a temporary data folder and must never open a connection to
another machine. Keep it that way: use `*.home.example` and `*.test` names and the documentation address
ranges (`192.0.2.x`, `198.51.100.x`, `203.0.113.x`) or `192.168.x.x` in fixtures.

### Browser tests

```sh
npm run build
npx playwright install chromium firefox webkit     # once
npx playwright test --project=chromium-desktop     # quick
npx playwright test                                # every engine and window size
```

## Rules of the house

These are the decisions that are easy to undo by accident.

- **Default deny.** Every route needs a signed-in owner unless it says otherwise. A new public
  route fails `tests/access.test.ts` on purpose.
- **One way out.** The server contacts other machines only through `server/outbound/`. Do not
  call `fetch`, `http`, `https`, `net`, `tls` or `dns` anywhere else.
- **Nothing is contacted without approval.** Saving, importing and upgrading must not cause a
  request.
- **No data, no claim.** A missing result is shown as missing. Never as zero, never as healthy.
- **No secrets in answers, logs or errors.** Not in diagnostics either.
- **Viewer rules live in the server.** Hiding something in the interface is not access control.
- **Plain words.** Messages are written for someone who is not a developer. No jargon, no blame.
  Say what happened and what to do.
- **Say what was tested.** If something only ran against made-up answers, the document says so.
- **No private data.** No real host names, addresses, names or screenshots of a real
  installation. `npm run privacy` checks what it can.

## How to add things

### A database change

1. Add `server/db/migrations/NNN_name.ts` exporting a `Migration`
   (`{ version: NNN, name, up(db) }`). Copy an existing one.
2. Import it in `server/db/migrations/index.ts` and add it to `MIGRATIONS`.
3. Never edit or renumber a step that has shipped. Steps only go forward.
4. `up` runs inside one transaction with every other pending step. Do not begin or commit a
   transaction in it, and do not touch the network or files.
5. Add a test that upgrades the 0.1.0 fixture (`tests/fixtures/v0.1.0`) and checks the data is
   still there. See `tests/upgrade.test.ts`.
6. Think about backup and restore: a backup made before your change must still restore.

### A server route

1. Add it to the fitting file in `server/routes/`.
2. Decide who may call it. With nothing set, only the signed-in owner can. `access: 'session'`
   also lets household members in; then the handler must filter by what that person may see,
   using the helpers on `ctx` (`canSeeLayout`, `resolveLayout`).
3. A request that changes something is protected against other sites by the server. Do not
   switch that off.
4. Add tests for: not signed in, a household member, the owner, and bad input.
   `tests/access.test.ts` walks every registered route without a sign-in and fails if a route
   answers that is not on the short public list (`PUBLIC_ROUTES` in `server/auth/access.ts`).

### An integration

See [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md). In short: one file in `server/integrations/`,
one line in `index.ts`, a fixture in `tests/fixtures/integrations/`, a test, and a row in
[docs/COMPATIBILITY.md](docs/COMPATIBILITY.md) that says honestly how far it was tested. Read
only; least access; every field optional; a missing figure is left out, not guessed.

### A setting

Add it to `ENV_VARS` in `server/config.ts` with a description in plain words, mark it `private`
if its value can identify someone's network or `secret` if it must never be shown, add it to
`.env.example`, and regenerate the table (`node scripts/gen-config-docs.mjs`).

## Commits and pull requests

- One subject per commit. The first line says what changed, in the imperative or as a short
  summary, under about 100 characters, for example
  `Monitoring: example apps left out of totals`. No prefix scheme is required.
- Explain *why* in the body when it is not obvious.
- Do not commit: anything from a `data` folder, `.env` files, keys, databases, backups, or
  screenshots of a real installation.
- Add a line to the "Unreleased" part of [CHANGELOG.md](CHANGELOG.md) for anything a user would
  notice. Behaviour changes and security fixes have their own headings.
- Fill in the pull request template. Say what you ran and what you could not run.

## Sign-off

Every commit needs a `Signed-off-by:` line with your name and an address you can be reached at.
Add it with `git commit -s`. With that line you state that you wrote the change, or otherwise have
the right to submit it under the project's licence, as the
[Developer Certificate of Origin 1.1](https://developercertificate.org) puts it. There is no
contributor agreement to sign. A pull request with a commit that lacks the line is not merged;
`git commit --amend -s` or `git rebase --signoff main` adds it.

## Reporting security problems

Not in a public issue. See [SECURITY.md](SECURITY.md).

## Conduct

See [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
