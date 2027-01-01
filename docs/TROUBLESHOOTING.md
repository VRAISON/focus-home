# Troubleshooting

Start with the message you see. Each message on this page is quoted as FOCUS Home shows it.

- [The diagnostics report](#the-diagnostics-report)
- [The page does not open](#the-page-does-not-open)
- [Setup and sign-in](#setup-and-sign-in)
- [Saving and changing](#saving-and-changing)
- [Health checks](#health-checks)
- [Integrations](#integrations)
- [Icons and wallpapers](#icons-and-wallpapers)
- [The layout file](#the-layout-file)
- [Assistants](#assistants)
- [Asking for help](#asking-for-help)

Cannot sign in at all, or the page says it needs repair? Go to [RECOVERY.md](RECOVERY.md).

## The diagnostics report

A short report about the installation itself: version, database, storage, whether the checks are
running. It only reads. It repairs nothing, contacts nothing and sends nothing anywhere.

**From the command line** (works even when the server does not start):

```sh
docker exec <container> focus-admin diagnostics
```

Without Docker: `node dist/server/cli.js diagnostics`, with `FOCUS_DATA_DIR` set as for the server.

```
FOCUS Home <version> (Node v24.x, linux/x64)

Data directory      /data
  exists            yes
  can be written    yes
Database            ok
  schema            <n> (this version uses <n>)
  integrity check   ok
  size              4096 bytes
  layouts           2
  integrations      1
Upgrade in progress no
Pre-upgrade copies  0
Uploaded images     0 (0 bytes)
Layout file         present
Secrets key         none
Ownership           owned
Integrations        1 switched on of 1 (host: 1)
Health checks       59 applications (unmonitored: 59)
  last tick         2027-01-15T09:41:22.950Z
  approved targets  0
  stored            0 events, 0 results, 0 open outages
Own authorities     0 files in ca/

Settings
  FOCUS_DATA_DIR        /data
  FOCUS_ALLOWED_HOSTS   (not set)
  …
```

The command exits with 0 when the data folder can be written, the database is readable and no
upgrade is in progress, and with 1 otherwise. That makes it usable in a script.

| Option | Effect |
| --- | --- |
| `--json` | The same report as JSON. |
| `--show-private` | Also shows the values of settings that can identify your network (allowed hosts, trusted origins and proxies, the observer name). |

**From the browser**, signed in as the owner: **Settings > Diagnostics**. The running server
adds what only it knows: when it started, whether the scheduler is ticking on time, the state of
each integration, the last few errors (with links, host names and paths removed) and the last
requests (as route patterns such as `/api/apps/:id/history`, never the address as typed).

- **Show addresses** adds host names, destinations and the data folder. Keep it off for anything
  you will share.
- **Download report** saves what you see as a file.
- **Copy for a bug report** puts the report without addresses on the clipboard.

<!-- verify wording after wave 3: the Diagnostics tab was still being built; check the three control names above against the finished screen -->

Secrets are never in the report, whatever you switch on: a variable that holds a secret shows
only "set" or "not set".

**Before you share a report:** read it. The default report is meant to be safe to post. The
private one (`--show-private`, or the file named `focus-home-diagnostics-private.json`) is not.

How to read it:

| Line | If it says | Then |
| --- | --- | --- |
| `can be written` | `no` | The data folder is not writable by the container's user (id 1000). Fix the owner of the folder. |
| `Database` | `needs-upgrade` | Normal before the first start of a new version. Start the server, or run `focus-admin migrate`. |
| `Database` | anything else but `ok` | See [RECOVERY.md](RECOVERY.md#the-server-does-not-start). |
| `schema` | a number higher than "this version uses" | You are running an older version on a newer database. Start the newer version. |
| `Upgrade in progress` | `yes` | Another process is upgrading, or a lock was left behind. [UPGRADE.md](UPGRADE.md#if-the-upgrade-fails) |
| `Secrets key` | `none`, and you have integrations with keys | [RECOVERY.md](RECOVERY.md#the-secrets-key-is-missing) |
| `Ownership` | not `owned` | Setup has not been done. [INSTALL.md](INSTALL.md#first-start-the-setup-code) |
| `last tick` | `never`, or a time long ago while the server runs | The checks are not running. Restart the container; if it comes back, report it with the report attached. |
| `scheduler` | `NOT ticking on time` | The same. |
| `approved targets` | `… waiting for a certificate to be confirmed` | [MONITORING.md](MONITORING.md#certificates) |

## The page does not open

| You see | Cause | Do this |
| --- | --- | --- |
| The browser cannot connect | The container is not running, or the port is not published. | `docker ps`; `docker logs <container>`. |
| The log begins with `FOCUS Home did not start.` | A setting or the database. The next lines say which. | [RECOVERY.md](RECOVERY.md#the-server-does-not-start) |
| "permission denied" on `/data` in the log | The data folder is not writable by user id 1000. | `chown -R 1000:1000 <data folder>` on the host. |
| **FOCUS Home needs repair on the server** | The installation had an owner and the database cannot confirm it. | [RECOVERY.md](RECOVERY.md#the-recovery-needed-screen) |
| **FOCUS Home cannot reach its server** | The page was loaded from the copy your browser keeps, and the server does not answer. | Check the container and your network, then press **Try again**. |
| **Nothing has been shared with you yet** | You are a household member with no layouts ticked. | Ask the owner (**Settings > Household access**). |
| A **0.1.0** container exits at start with `no such column: value` | You started 0.1.0 on data from a newer version. It refuses on purpose. | Start the newer version, or start 0.1.0 on a fresh folder made from the pre-upgrade copy. [UPGRADE.md](UPGRADE.md#going-back-to-the-version-you-had) |
| The container is "unhealthy" | `/api/health` does not answer on the port set in `PORT`. | `docker logs <container>`. The health check does not depend on any integration or health check of yours. |

## Setup and sign-in

| Message | Cause | Do this |
| --- | --- | --- |
| **Signing in needs a secure connection (https)** / "This page was opened over plain http, so a safe sign-in cookie cannot be set." | Plain http, and `FOCUS_INSECURE_LOCAL` is not set. | Open the https address, or see [INSTALL.md](INSTALL.md#plain-http-on-a-home-network). |
| "That setup code is not right, or it has expired." | Mistyped or older than 24 hours. Capitals, spaces and dashes do not matter. | Run `focus-admin setup-token` again. |
| "This FOCUS Home already has an owner. Sign in instead." | Setup was already completed. | Sign in, or [reset the owner password](RECOVERY.md#you-forgot-the-owner-password). |
| "That name, password or code is not right." | Any of them. The message is the same on purpose. | Household members type their name; the owner leaves the name out. |
| "Too many attempts. Try again in …" | Repeated wrong passwords or codes. | Wait, or see [RECOVERY.md](RECOVERY.md#too-many-attempts). |
| "Too many requests. Try again in …" | More than 30 sign-in requests a minute from one address. | Wait a minute. If everyone shares one limit, set `FOCUS_TRUSTED_PROXIES`. |
| "Use at least 10 characters." | New passwords need 10 to 256 characters. | |
| "Choose a new password before continuing." | You signed in with a temporary password or a one-time code. | Choose your own password. |
| "Your sign-in has ended. Sign in again." | 7 days without use, 30 days since sign-in, the password was changed, or the owner ended your sessions. | Sign in. |

## Saving and changing

| Message | Cause | Do this |
| --- | --- | --- |
| "This request was refused because the request came from another site. If FOCUS Home is reached through another address, add that address to FOCUS_TRUSTED_ORIGINS." | The address in your browser and the `Host` header the server receives differ. Usually a reverse proxy that does not pass `Host`. | Make the proxy pass the original `Host`, or set `FOCUS_TRUSTED_ORIGINS=https://focus.home.example`. |
| "Missing request header." | A request that changes something came without the `x-focus: 1` header. The interface always sends it. | Reload the page. If you call the API with your own tool, add the header. |
| "Only the owner can do that." / "Viewers cannot make changes." | You are signed in as a household member. | |
| "This layout was changed somewhere else after you opened it. Nothing was saved." | Two windows, or a window and the layout file, changed the same layout. Nothing was overwritten. | Reload and make the change again. <!-- verify wording after wave 3: how the interface presents this conflict --> |
| A tile says its link was withheld | The stored link is not safe to open (for example `javascript:`, or an address with a password in it). Only layouts from an older version or from the layout file can contain one. | Edit the application and correct the link. |
| A link with `ssh://`, `vnc://` or similar is refused | Only http and https are allowed unless you add more. | `FOCUS_LINK_SCHEMES=ssh,vnc`. |

## Health checks

See [MONITORING.md](MONITORING.md) for what each state means.

| You see | Cause | Do this |
| --- | --- | --- |
| **Not monitored – needs approval** | The check is on, its destination is not approved. | Approve the destination. |
| **Not monitored – needs its certificate confirmed** | The check used "Accept a self-signed certificate" in 0.1.0. | [MONITORING.md](MONITORING.md#certificates) |
| **Not monitored** and nothing else | The check is off, or the application is an example. | Switch the check on. |
| Every tile is **Not monitored** after an upgrade | Expected. Nothing is contacted until you approve. | [UPGRADE.md](UPGRADE.md#health-checks-wait-for-your-approval) |
| **Down**, but you can open the service | The check runs from the server, not from your device; or the service answers 401/403/redirect, which a new check does not count as healthy. | Read the reason on the tile. For "not an expected answer", add the status code to the check's expected answers. For a redirect, check the address it points to. |
| "Its certificate could not be verified." | Self-signed, signed by your own authority, expired, or for another name. | [MONITORING.md](MONITORING.md#certificates). Use the name the certificate was issued for, not the IP address. |
| "Its name could not be found." | The server's DNS does not know the name. A name that works on your laptop may not resolve inside the container. | Give the container your home DNS server, or check by IP address (then the certificate must match the IP, or be confirmed). |
| "… is this machine itself, which is not contacted unless FOCUS_ALLOW_LOOPBACK=1 is set on the server." | You tried to approve `localhost` or `127.0.0.1`. Inside a container that is the container, not the NAS. | Use the machine's name or LAN address. |
| "… is an address that is never contacted." | Link-local or a cloud metadata address. | Use another address. |
| A destination is refused although approved | `FOCUS_ALLOWED_HOSTS` is set and does not include it. | Add it to the variable and restart. |
| **Stale** | No result for about three intervals: the server was off, or the checks stopped. | Wait one interval. If it stays, make a diagnostics report and look at "last tick". |
| The header reports a monitoring problem | The scheduler inside FOCUS Home is not ticking. Your services are not necessarily down. | Restart the container and report it. |

## Integrations

| You see | Cause | Do this |
| --- | --- | --- |
| "Waiting for your approval. Nothing is contacted until you approve …" | The integration's destination is not approved. | Approve it. |
| "Waiting for you to confirm the certificate of …" | It used to accept any certificate (0.1.0). | [MONITORING.md](MONITORING.md#certificates) |
| "The secrets key is missing…" and similar | [RECOVERY.md](RECOVERY.md#the-secrets-key-is-missing) | |
| A dash instead of a figure | The system did not report that figure. It is never shown as zero. | Check what the account or key may read. |
| A TrueNAS address with `http://` is refused | TrueNAS revokes an API key that is sent over plain http, so FOCUS Home refuses before sending. | Use `https://`. |
| Figures look wrong for TrueNAS or UniFi | These two are experimental and tested against made-up answers only. | Run the smoke test in [COMPATIBILITY.md](COMPATIBILITY.md) and report the result. |

## Icons and wallpapers

| You see | Cause | Do this |
| --- | --- | --- |
| "Use a PNG, JPEG, WebP, GIF, ICO or SVG picture." | The file is another kind, whatever its name says. | Convert it. |
| The picture is too large | Icons up to 512 KB, wallpapers up to 8 MB, SVG up to 256 KB. | Make it smaller. |
| An uploaded SVG looks slightly soft | SVG is drawn to pixels on upload and never stored as SVG. | Upload a PNG of the size you need (icons are shown at up to 256 pixels). |
| A tile shows initials where a logo used to be | The build does not include that brand logo. | Pick a line icon, upload your own, or build with another logo set ([legal/ASSETS.md](legal/ASSETS.md)). |
| Fetching an icon from an address fails for a home address | An address on the home network is fetched only when its destination is approved. | Upload the file instead. |

## The layout file

| You see | Cause | Do this |
| --- | --- | --- |
| A hand edit had no effect; the log says "the YAML file could not be read; keeping the stored configuration" | The file is not valid YAML, or has no layouts in it. | Fix the file; it is read again within five seconds. Check it against [the schema](CONFIGURATION.md#schema). |
| A layout disappeared after a hand edit | The file replaces what is stored. A layout missing from the file is deleted. | Restore from a backup. Keep every layout in the file when you edit it. |
| The log says "could not write the YAML file" | The file or folder is not writable. | Fix permissions, or switch the file off with `FOCUS_CONFIG_FILE=` (empty). |

## Assistants

`focus-mcp` has its own table of messages: [MCP.md](MCP.md#troubleshooting).

## Asking for help

1. Note the version (`focus-admin version`, or the bottom of the diagnostics report).
2. Make a diagnostics report **without** private details and read it before you post it.
3. Say what you did, what you expected and what you saw, with the exact message.
4. Never post: a password, a setup code, an assistant credential, an integration key, the file
   `secrets.key`, a backup, or your database.

Where to ask: [SUPPORT.md](../SUPPORT.md). For a security problem, do not open a public issue;
see [SECURITY.md](../SECURITY.md).
