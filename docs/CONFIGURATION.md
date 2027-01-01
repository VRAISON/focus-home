# Configuration

FOCUS Home is configured in three places:

1. **Environment variables**, set on the container or in the shell that starts the server. They
   cover where data lives, how people reach the server, and a few limits. They are read once, at
   start.
2. **The browser**, signed in as the owner. Layouts, applications, health checks, approvals,
   integrations, household access and assistant access are all set there and stored in the
   database.
3. **The layout file** (`focus.yaml`), an optional, readable copy of every layout that you can
   also edit by hand.

If a variable has a value the server cannot use, the server does not start. It prints every
problem it found, in plain words, and exits.

## Environment variables

This table is generated from the code (`ENV_VARS` in `server/config.ts`). Do not edit it by hand;
run `node scripts/gen-config-docs.mjs`.

<!-- BEGIN GENERATED: environment variables (node scripts/gen-config-docs.mjs) -->

| Variable | Default | What it does | In the diagnostics report |
| --- | --- | --- | --- |
| `FOCUS_DATA_DIR` | `data` | Directory for the database, uploads, snapshots and the layout file. | Hidden unless you ask for private details |
| `FOCUS_CONFIG_FILE` | `<data>/focus.yaml` | Layout file kept in step with the database. Set to empty to switch it off. | Hidden unless you ask for private details |
| `FOCUS_WEB_DIR` | `dist/web` | Directory holding the built web interface. | Hidden unless you ask for private details |
| `FOCUS_ADMIN_PASSWORD` | not set | No longer used; remove it. The server warns when it is set and ignores it. Change the owner password with "focus-admin reset-owner". | Only "set" or "not set" |
| `FOCUS_ALLOWED_HOSTS` | not set | Comma-separated hosts, wildcards or ranges the server may contact. Empty: only the built-in rules apply. | Hidden unless you ask for private details |
| `FOCUS_ALLOW_LOOPBACK` | `0` | Set to 1 to let an approved health check or integration reach this machine itself (localhost). By default those addresses are refused, whatever is approved. For development, or when FOCUS Home shares the network of the host it runs on. | Shown |
| `FOCUS_OBSERVER_NAME` | `FOCUS on <host name>` | The name of the place health checks run from, shown beside every result. A result says what this place could reach, not what another device can. | Hidden unless you ask for private details |
| `FOCUS_TEST_RELAXED_LIMITS` | not set | For automated tests and development only. Set to 1 to switch off the limits on wrong setup codes and passwords and on requests per address. Refused unless FOCUS_INSECURE_LOCAL=1 is also set. Never set it on an installation anyone else can reach. | Shown |
| `FOCUS_PROPOSAL_DAYS` | `7` | Days a layout draft made by an assistant waits for your review before it expires (1 to 30). A draft changes nothing until you approve it. | Shown |
| `FOCUS_LINK_SCHEMES` | not set | Comma-separated extra kinds of link a tile may open besides http and https, for example ssh,vnc,smb. Links that can run code or open local files (javascript, data, file) can never be added. | Shown |
| `FOCUS_INSECURE_LOCAL` | `0` | Set to 1 to allow sign-in over plain http (a home network without https, or development). By default sign-in needs https. | Shown |
| `FOCUS_TRUSTED_ORIGINS` | not set | Comma-separated extra addresses allowed to make changes, for example https://home.example. Needed when a reverse proxy does not pass the original Host header. | Hidden unless you ask for private details |
| `FOCUS_TRUSTED_PROXIES` | not set | Comma-separated addresses or ranges of your reverse proxy, for example 172.18.0.0/16. Only then are its X-Forwarded-* headers believed. | Hidden unless you ask for private details |
| `FOCUS_SESSION_IDLE_HOURS` | `168` | A sign-in ends after this many hours without use (1 to 8760). | Shown |
| `FOCUS_SESSION_MAX_DAYS` | `30` | A sign-in ends this many days after it was made (1 to 365). | Shown |
| `FOCUS_SETUP_CODE_HOURS` | `24` | How long a first-time setup code can be used (1 to 168). | Shown |
| `FOCUS_SECURE_COOKIE` | not set | No longer used; remove it. The sign-in cookie is always secure unless FOCUS_INSECURE_LOCAL=1. | Shown |
| `FOCUS_LOG` | `0` | Set to 1 to log every request (level "info"). | Shown |
| `FOCUS_LOG_LEVEL` | `warn` | One of silent, error, warn, info, debug. | Shown |
| `FOCUS_SNAPSHOT_KEEP` | `5` | How many pre-upgrade copies of the database to keep (1 to 100). | Shown |
| `PORT` | `8090` | Port to listen on. | Shown |
| `HOST` | `0.0.0.0` | Address to listen on. | Hidden unless you ask for private details |

<!-- END GENERATED: environment variables -->

Notes:

- A switch is on with `1`, `true`, `yes` or `on`, and off with `0`, `false`, `no`, `off` or an empty
  value. Anything else stops the server with a message.
- Paths that are not absolute are read from the folder the server was started in.
- **In a container** the image sets `FOCUS_DATA_DIR=/data`, `FOCUS_WEB_DIR=/app/dist/web`
  and `PORT=8090`. Mount your data at `/data` and leave those three alone.
- The Compose files read a few more names from `.env` that FOCUS Home itself never sees, for
  example `FOCUS_PUBLISH` (the port on the machine), `FOCUS_PUBLIC_ORIGIN` (the https address for the
  proxy example) and `FOCUS_CADDYFILE` (where the proxy's configuration is). They are explained in `.env.example`.
- `FOCUS_ADMIN_PASSWORD` and `FOCUS_SECURE_COOKIE` were used by version 0.1.0. They are accepted
  so that an old container still starts, and they do nothing. See [UPGRADE.md](UPGRADE.md).
- `TZ` is not one of FOCUS Home's settings. The server records times in UTC and each browser
  shows them in its own time zone.

### Which variables most people need

| Your situation | Set |
| --- | --- |
| Behind a reverse proxy with https (recommended) | `FOCUS_TRUSTED_PROXIES` to the proxy's address or range. `FOCUS_TRUSTED_ORIGINS` only if the proxy does not pass the original `Host` header. |
| Home network, plain http, no proxy | `FOCUS_INSECURE_LOCAL=1`. Read the risk in [INSTALL.md](INSTALL.md#plain-http-on-a-home-network). |
| You want a readable name beside every check result | `FOCUS_OBSERVER_NAME`, for example `FOCUS on the NAS`. |
| You want a hard limit on what the server may ever contact | `FOCUS_ALLOWED_HOSTS`, for example `*.home.example,192.168.1.0/24`. |
| Tiles that open `ssh://` or `vnc://` links | `FOCUS_LINK_SCHEMES=ssh,vnc`. |

`FOCUS_ALLOWED_HOSTS` accepts exact host names (`nas.home.example`), a name and everything under
it (`*.home.example`), single addresses and ranges in CIDR form (`192.168.1.0/24`, `fd12::/48`).
It only narrows what the server may contact. It never approves anything: each destination still
needs the owner's approval in the browser. See [MONITORING.md](MONITORING.md).

## Settings kept in the browser

Sign in as the owner and open **Settings**. The tabs are:

| Tab | What you set there |
| --- | --- |
| **Appearance** | Theme, light or dark, accent, wallpaper, card size and density. |
| **Dashboard** | Greeting name, clock, weather, search, what the page shows. |
| **Applications** | The list of applications; add, edit, import. |
| **Monitoring** | Destinations waiting for approval and already approved; integrations that read figures from other systems; weather. |
| **Layouts** | Create, delete and choose the default layout; export and load files; share a layout. |
| **Household access** | Accounts for other people, and which layouts each may see. |
| **Assistant access** | Credentials for `focus-mcp`, and drafts waiting for review. |
| **Diagnostics** | What the installation reports about itself. [TROUBLESHOOTING.md](TROUBLESHOOTING.md#the-diagnostics-report) |
| **Security** | Your password, signed-in devices, recent security events. |

A household member sees only **Appearance** (kept on their own device) and **Security**.

<!-- verify wording after wave 3: tab names are from src/components/settings/registry.tsx, read while the health interface was still being built -->

## The layout file (`focus.yaml`)

The server keeps a YAML copy of every layout beside the database, at `<data>/focus.yaml`
(`FOCUS_CONFIG_FILE` moves it; an empty value switches it off).

- It is rewritten after every change made in the browser.
- The server looks at it every five seconds. If you changed it by hand, the layouts are loaded
  from it. **The file then replaces what is stored**: a layout that is no longer in the file is
  deleted. If the file cannot be read as YAML, nothing is changed and a warning is logged.
- Placing a `focus.yaml` in an empty data folder before the first start makes its layouts the
  starting point. Otherwise the first start creates an empty layout called Home and a labelled
  example layout.
- Loading a layout from the file contacts nothing. A health check that is switched on in the file
  waits until the owner approves its destination in the browser.

What the file never holds: passwords, integration secrets, approved destinations, certificate
pins, expected status codes and thresholds of a check, household accounts, assistant credentials
and uploaded pictures. It is therefore **not a backup**. See [BACKUP.md](BACKUP.md).

It does hold the addresses of your services, so treat it as private.

### Shape

```yaml
version: 1
default: home # the id of the layout that opens first
profiles: # in the interface a profile is called a layout
  - id: home
    name: Home
    settings: { theme: graphite, mode: dark }
    categories:
      - { id: media, name: Media }
    apps:
      - id: films
        name: Film Library
        url: https://films.home.example
        categoryId: media
        icon: "lucide:clapperboard"
        health: { enabled: true }
```

A complete example with comments is [config/examples/focus.yaml](../config/examples/focus.yaml).

### Schema

[config/focus.schema.json](../config/focus.schema.json) is a JSON Schema (draft 2020-12) for this
file. It lists every key, its allowed values and what it means. Editors that understand the YAML
language server use it when the first line of the file is:

```yaml
# yaml-language-server: $schema=<path or address of focus.schema.json>
```

The schema was written by hand from the types in `shared/types.ts`. A test
(`tests/docs.test.ts`) checks it against the example file, against the layouts a fresh server
writes, and against the file written by version 0.1.0. The server itself does not use the
schema: it is more forgiving when it reads a file (missing ids are made from names, an
application may name its group instead of giving the group's id) and stricter about links (see
below).

### Keys worth knowing

| Key | Meaning |
| --- | --- |
| `apps[].url` | The launch link your browser opens. The server never contacts it. Only `http`, `https` and the schemes in `FOCUS_LINK_SCHEMES` are shown; a link with a user name or password in it, or a `javascript:` or `file:` link, is withheld and the tile says why. |
| `apps[].icon` | `lucide:<name>` for a line icon, `di:<name>` or `si:<name>` for a bundled logo, `file:<name>` for an uploaded picture, empty for initials. A logo that the build does not include shows initials. |
| `apps[].hidden` | Shown to the owner only. Never sent to household members or assistants. |
| `apps[].health.enabled` | Asks for a health check. It runs only after approval. |
| `apps[].health.url` | Checked instead of the launch link. |
| `apps[].health.intervalSec` | 15 to 86400. Default 60. |
| `apps[].health.timeoutMs` | 500 to 30000. Default 5000. |
| `apps[].health.slowMs` | Slower answers get a "slow" note. Never a failure. Default 1500. |
| `apps[].health.insecureTls` | Ignored. Certificates are always verified. See [UPGRADE.md](UPGRADE.md). |
| `settings.weather` | Off by default. When on, the server asks `api.open-meteo.com` for the forecast at the position you typed, rounded to about a kilometre. |
| `settings.search.web` | Offers a web search from the search box. It is only offered once the owner has also switched it on in Settings, because what is typed then leaves the device. |

## Other files

| File | Format | Purpose |
| --- | --- | --- |
| A private backup (`*.tar.gz`) | Made by `focus-admin backup` | Everything needed to rebuild the data folder. [BACKUP.md](BACKUP.md) |
| A share file (`*.focus-layout.json`, `*.focus-recipe.json`) | JSON, format `focus-home-share` version 1 | A layout that is safe to hand to a stranger. [BACKUP.md](BACKUP.md#a-private-backup-is-not-a-share-file) |
| `<data>/ca/*.pem` | PEM certificates | Your own certificate authorities. [MONITORING.md](MONITORING.md#certificates) |

`focus-mcp`, the program that connects an assistant, has its own few variables. They are listed in
[MCP.md](MCP.md#settings).
