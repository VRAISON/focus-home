# Connect an assistant (MCP)

FOCUS Home can let an AI assistant such as Claude Code read the health of your services and draft a
layout for you to review. This is optional. The dashboard works the same without it.

The connection is made by a small program called `focus-mcp`. Your assistant starts it on your laptop
and talks to it over standard input and output (the Model Context Protocol, "MCP"). `focus-mcp` then
asks your FOCUS server for data over HTTPS, using a credential you created for it.

```
Claude Code  <-- stdio -->  focus-mcp (your laptop)  <-- HTTPS -->  FOCUS Home (your server)
```

Nothing is installed on the server, no extra port is opened, and the ordinary installation stays one
container. `focus-mcp` never reads the database, never uses your browser session and has no access to
Docker.

## What leaves your server

Assistant access is off until the owner switches it on. Each credential has a name, an expiry date, a
list of layouts it may see, and a set of permissions. A new credential has only the first one.

| Permission, as the screen names it (its id) | What the assistant can read or do |
| --- | --- |
| **Whether things are up** (`status`, always on) | Counts by state, and the state of each app identified only by a meaningless ID. No names, no addresses. |
| **Names and groups** (`catalog`) | App names, tags, descriptions, group names and layout names. |
| **What happened before** (`history`) | Recorded state changes (warnings, outages, recoveries, downtime) and past check results. |
| **Launch links** (`links`) | The launch link of an app, only if you ticked that app, and never with a user name, password, query or fragment. |
| **Draft a layout** (`propose`) | Create a draft layout for you to review. Nothing is applied. |

The ids are what `focus-mcp test` and error messages print.

Whatever the assistant reads is sent to the company that runs the assistant and may be processed and
stored there under that company's terms. Grant only what you are comfortable sharing. Apps and layouts
outside the credential's layouts are never counted, listed or searchable, and asking for one of them
gives the same answer as asking for something that does not exist.

What the assistant can never do through `focus-mcp`, whatever the permissions:

- change, approve or apply a layout (a draft waits for a signed-in owner inside FOCUS);
- open a link, fetch a page, scan the network or contact any address other than your FOCUS server;
- start a health check, restart anything or run a command;
- read a password, an integration secret or its own credential.

Health results describe what the FOCUS server could reach. They do not prove that your phone or laptop
can reach the same service.

## The seven tools

| Tool                   | What it returns                                                                                             |
| ---------------------- | ----------------------------------------------------------------------------------------------------------- |
| `focus_get_summary`    | Counts by state, where the checks run from, the time, and how fresh the data is.                            |
| `focus_list_apps`      | A page of apps with IDs and current state. Filter by layout, group, state or search text.                   |
| `focus_get_app`        | One app: state, last check, a fixed reason word, any open outage. The link only with `links`.               |
| `focus_get_changes`    | Recorded state changes since a time or a cursor. Does not mark anything as seen in the dashboard.           |
| `focus_get_history`    | Check results for one app over at most 7 days, with coverage and gaps. Missing data is never counted as up. |
| `focus_list_layouts`   | The layouts the credential may see, with their current revision.                                            |
| `focus_propose_layout` | Creates a private draft from existing app IDs and returns a review link. Changes nothing.                   |

The six readers are marked read-only. Lists are paged, at most 100 per page. All times are UTC. Names,
tags and other text from your dashboard are cleaned (one line, no invisible characters) and every
result tells the assistant to treat that text as data, not as instructions.

## Install

`focus-mcp` is built from this repository. There is no published package yet.

You need Node.js 24 or newer on the laptop that runs the assistant.

```bash
git clone <repository-url> focus-home     # or copy the source folder to the laptop
cd focus-home
npm ci
node mcp/build.mjs
```

This writes one file, `mcp/dist/focus-mcp.js`. The rest of this page calls its full path
`<path-to>/focus-home/mcp/dist/focus-mcp.js`; replace that with the real path on your laptop. Check it
runs:

```bash
node <path-to>/focus-home/mcp/dist/focus-mcp.js --version
```

## Pair it with your server

1. In FOCUS, sign in as the owner and open **Settings**, then **Assistant access**. Switch it on and read
   the note about what leaves the server.
2. Press **Connect an assistant**. Give the connection a name you will recognise ("Laptop, Claude
   Code"), choose the layouts it may see, an expiry date, and the permissions from the table above.
   Start with **Whether things are up** only and add more when you need them. Press **Create the
   credential**.
3. FOCUS shows the credential once. Copy it. The server keeps only a fingerprint of it, so it cannot
   show it again.
4. On the laptop, store it:

   ```bash
   node <path-to>/focus-home/mcp/dist/focus-mcp.js login
   ```

   Paste the credential and press Return. It is not shown as you paste. It is saved in
   `~/.config/focus-home/credential`, readable only by your user account. (You can also pipe it in:
   `pbpaste | node <path-to>/focus-home/mcp/dist/focus-mcp.js login` on macOS.)

   Never put the credential in a command line, a shared config file or an environment variable.
   `focus-mcp` refuses extra arguments for this reason.

5. Check the connection. Replace the address with your own FOCUS address:

   ```bash
   FOCUS_URL=https://focus.home.example node <path-to>/focus-home/mcp/dist/focus-mcp.js test
   ```

   ```
   Connected to FOCUS Home <version> (assistant API v1).
   Credential name: "Laptop, Claude Code"
   May read or do:  status
   Layouts:         1
   Expires:         <date> (in 89 days)
   Checks run from: "FOCUS server"
   ```

   There is no test button in Settings. Run `focus-mcp test` as above; the connection's entry under
   **Assistant access** then shows when it was last used ("Never used" until the first request).

To stop: revoke the credential in **Settings**, **Assistant access**. It stops working on the next
request. `focus-mcp logout` only deletes the copy on the laptop.

## Use it from Claude Code

Register the server. Options come first, then the name, then `--`, then the command. Note the
`--transport stdio` between `--env` and the name: without an option there, Claude Code reads the name as
another `--env` value.

```bash
claude mcp add --env FOCUS_URL=https://focus.home.example --transport stdio focus-home \
  -- node <path-to>/focus-home/mcp/dist/focus-mcp.js
```

This adds it for you, in the current project only (Claude Code's "local" scope). Add `--scope user`
before the name to have it in every project. Do not use `--scope project` unless everyone who uses the
repository has their own FOCUS server at that address: it writes a shared `.mcp.json`. Only the
address is stored in Claude Code's configuration; the credential stays in its own file.

Check it:

```bash
claude mcp list
claude mcp get focus-home
```

`claude mcp list` should show `focus-home: ... ✔ Connected`. That proves Claude Code could start
`focus-mcp` and complete the MCP handshake. It does not contact your FOCUS server yet.

Smoke test, inside a Claude Code session:

1. Run `claude`, then type `/mcp`. `focus-home` should be listed as connected with seven tools.
2. Ask: `Use focus_get_summary and tell me how many apps are down.` Claude Code asks your permission to
   call `mcp__focus-home__focus_get_summary` and then reports counts that match the dashboard.
3. Ask for something the credential may not do, for example `Use focus_get_changes` with a
   status-only credential. The answer should be that the "history" permission is missing.

Remove it:

```bash
claude mcp remove focus-home
node <path-to>/focus-home/mcp/dist/focus-mcp.js logout
```

Then revoke the credential in FOCUS.

### What was verified for this release

| Step                                                                                                        | Result                                                                                                   |
| ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| The MCP SDK's own client driving `mcp/dist/focus-mcp.js` over subprocess stdio (`npx vitest run tests/mcp`) | Run. Against the mock backend in `tests/mcp`; transcript in `tests/mcp/transcript.example.json`.         |
| The same connection test against a real FOCUS Home server (`tests/mcp/real-server.test.ts`)                 | Run. The server is real, on a temporary data folder on `127.0.0.1`; the services it watches are made up. |
| The signature workflow end to end: read, propose, owner reviews, approves as a copy, undoes                 | Run against that real server; transcript in `tests/mcp/transcript.real-server.example.json`.             |
| `claude mcp add`, `list` (`✔ Connected`), `get`, `remove` with Claude Code 2.1.358                          | Run, with a throwaway Claude Code configuration folder, exactly as written above apart from the address. |
| The smoke test inside a signed-in Claude Code session (`/mcp`, tool calls)                                  | Documented, not executed.                                                                                |
| macOS Keychain storage                                                                                      | Not exercised against a real Keychain. Only the way `security` is called is tested.                      |
| Windows                                                                                                     | Not tested. File permissions are not checked there.                                                      |

## The signature workflow

With a credential that has **Names and groups**, **What happened before** and **Draft a layout**
(`status`, `catalog`, `history`, `propose`), ask:

> What changed overnight? Make me a troubleshooting view with the services that are still down, and
> leave Home alone.

What happens:

1. `focus_get_changes` reads the recorded warnings, outages and recoveries.
2. `focus_list_apps` with state `down` shows what is still down now.
3. `focus_list_layouts` gives the current revision of the layout.
4. `focus_propose_layout` creates a draft made only of existing apps and returns a review link.
5. You open the link in FOCUS, signed in as the owner. You see before and after, who created the draft,
   which services it touches and when it expires. Editing is limited to two things: taking apps out of
   the draft, and naming the new layout. Then you decide: **Create the new layout** (the default, a
   private copy), **Replace** the layout itself, or **Reject**. An approved draft can be undone with
   **Undo**. Home is not changed unless you choose Replace.

If nothing is still down, the assistant tells you so and no draft is created. A draft that is not
approved expires on its own after 7 days (`FOCUS_PROPOSAL_DAYS`, 1 to 30). A repeated request and a draft built on an older revision of
the layout are refused when the assistant sends them.

When you approve, FOCUS checks everything again at that moment: that the credential is still valid and
still has the permission and the layout, that the layout still exists, and that every app in the draft
is still there and not hidden. If any of that fails, nothing is created and the review says why.

- **As a private copy (the default).** A new layout is created from your own app entries. Home is not
  changed. No household account and no assistant credential can see the copy until you share it.
  Undo deletes the copy. If you have edited the copy since, FOCUS asks before deleting it.
- **By rearranging the layout itself (Replace).** Offered only while the layout is exactly as it was when the
  draft was made. Apps the draft does not mention stay where they are; nothing is deleted or hidden.
  Undo puts the layout back exactly as it was, and is refused if you have changed the layout since.

A draft can only arrange apps that already exist. It cannot add an app, a link, a health check or a
sign-in detail, and it cannot change any of them.

### Limits

- A credential expires after 90 days unless you choose another period (at most 366 days). You can
  rotate it, which gives a new credential and stops the old one at once, or revoke it.
- Each credential may make 120 requests a minute. After that the answer is `rate_limited` with the
  number of seconds to wait.
- A credential may have 20 drafts waiting for review at a time.
- A launch link is given out only for apps you ticked under **Assistant access**, and only while the
  link is the one you approved. If you change an app's link, approve it again.
- IDs given to the assistant are meaningless strings made for your installation. They do not contain
  names, and they stay the same when a credential is rotated.

## Settings

`focus-mcp` reads these environment variables. None of them is a secret.

| Variable                    | Meaning                                                                                                                    | Default                           |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| `FOCUS_URL`                 | Address of the FOCUS server. Must be `https://`. No path, query or sign-in details. Fixed for as long as `focus-mcp` runs. | none (required)                   |
| `FOCUS_CREDENTIAL_FILE`     | Absolute path of the credential file.                                                                                      | `~/.config/focus-home/credential` |
| `FOCUS_CREDENTIAL_STORE`    | `file`, or `keychain` to use the macOS Keychain (item `focus-home-mcp`, named after the server address).                   | `file`                            |
| `FOCUS_ALLOW_LOOPBACK_HTTP` | Set to `1` to allow `http://127.0.0.1`, `http://localhost` or `http://[::1]`. For development on one machine only.         | off                               |
| `FOCUS_TIMEOUT_MS`          | How long to wait for the server, 500 to 60000.                                                                             | `10000`                           |

Commands: `focus-mcp` (start the server on stdio; this is what the assistant runs), `login`, `test`,
`logout`, `--version`, `--help`.

**A private certificate authority.** If your FOCUS address uses a certificate from your own CA, tell
Node.js about the CA file. Certificate checking is never switched off.

```bash
claude mcp add --env FOCUS_URL=https://focus.home.example --env NODE_EXTRA_CA_CERTS=/path/to/home-ca.pem \
  --transport stdio focus-home -- node <path-to>/focus-home/mcp/dist/focus-mcp.js
```

**macOS Keychain.** Set `FOCUS_CREDENTIAL_STORE=keychain` (and `FOCUS_URL`) for `login`, `test`,
`logout` and in the `claude mcp add` command. `login` then lets macOS ask for the credential itself.

**Development on one machine.** With FOCUS running locally over plain HTTP:

```bash
FOCUS_URL=http://127.0.0.1:8090 FOCUS_ALLOW_LOOPBACK_HTTP=1 node mcp/dist/focus-mcp.js test
```

## Troubleshooting

`focus-mcp` writes short diagnostics to standard error, never the credential and never data from your
dashboard. Claude Code shows them in its MCP logs. Tool errors look like
`FOCUS error (code): what to do`.

| You see                                             | What it means                                                                            | What to do                                                                             |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `FOCUS_URL is not set` or `must use https` at start | The address is missing or not HTTPS.                                                     | Fix `--env FOCUS_URL=...`: remove the server and add it again.                         |
| `not_configured`                                    | No credential file, or other users can read it.                                          | Run `focus-mcp login`. For a permissions message, `chmod 600` the file.                |
| `unauthorized`                                      | The server does not know this credential.                                                | Create a new one and `login` again. Check that `FOCUS_URL` points at the right server. |
| `expired`                                           | The credential is past its expiry date.                                                  | Create a new one, then `login`.                                                        |
| `revoked`                                           | The owner revoked it.                                                                    | Create a new one if the access is still wanted.                                        |
| `disabled`                                          | Assistant access is switched off on the server.                                          | Switch it on in Settings, Assistant access.                                            |
| `forbidden_scope`                                   | The credential lacks a permission; the message names it.                                 | Grant it in Settings, or do without.                                                   |
| `not_found`                                         | The ID does not exist or is outside the credential's layouts.                            | List again with `focus_list_apps`; IDs are not guessable names.                        |
| `conflict`                                          | The layout changed since it was read, or the request ID was used before.                 | Read the layouts again and propose with a new request ID.                              |
| `rate_limited`                                      | Too many requests in a short time.                                                       | Wait as long as the message says.                                                      |
| `unavailable` / `timeout`                           | The server did not answer, a proxy answered instead, or the certificate was not trusted. | Open the FOCUS address in a browser from the same laptop. For your own CA, see above.  |
| `bad_response`                                      | The server and `focus-mcp` are different versions.                                       | Rebuild `focus-mcp` from the same source version as the server.                        |
| `Input validation error`                            | The assistant sent a field or value the tool does not accept.                            | Nothing to fix on your side; the assistant can correct its call.                       |
| `claude mcp list` shows `✘ Failed to connect`       | `focus-mcp` exited at start.                                                             | Run the command after `--` yourself with the same `FOCUS_URL` and read the message.    |

To see exactly what is exchanged, read `tests/mcp/transcript.example.json`: a recorded run with made-up
data, including a refused call and a revoked credential.

## For developers

- Source: `mcp/src`. Build: `node mcp/build.mjs`. The API it calls is described, as schemas, in
  `shared/assistant-api.ts`.
- Tests: `npx vitest run tests/mcp`. They start the built file as a subprocess and drive it with the
  MCP SDK's client, against a mock backend on `127.0.0.1`. `tests/mcp/scenario.ts` exports the scenario;
  `tests/mcp/real-server.test.ts` runs it, and the whole proposal workflow, against a real FOCUS Home
  server that listens on `127.0.0.1` with its data in a temporary folder.
- `focus-mcp` is built with the official TypeScript SDK, `@modelcontextprotocol/server` 2.6.0, and
  started with `serveStdio`. It answers clients on MCP protocol revision 2026-07-28 and clients that
  open with the earlier `initialize` handshake. The tests cover both.
