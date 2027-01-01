# Compatibility

What FOCUS Home has been checked against, and how it was checked. This page is kept honest on
purpose: "documented" means the vendor's published interface says it should work, "fixture-tested"
means it works against made-up answers shaped like the vendor's documentation, and "confirmed on
hardware" means someone ran it against a real device of a named version and reported the result.

## Integrations

An integration contacts its system only after the owner has approved the destination, and
certificates are always verified. How that works, and what to do for a device with its own
certificate, is in [MONITORING.md](MONITORING.md#certificates). The server-side rules are in
[SECURITY-MODEL.md](SECURITY-MODEL.md#what-the-server-contacts).

### Summary

| Provider | Product and versions | Interface used | Sign-in and least access | Figures | Status |
| --- | --- | --- | --- | --- | --- |
| **TrueNAS** (`truenas`) | TrueNAS SCALE / Community Edition **24.04 to 27**. Not TrueNAS CORE. | 24.04–24.10: REST, `GET https://<nas>/api/v2.0/...`. 25.04–27.x: JSON-RPC 2.0 over WebSocket, `wss://<nas>/api/current`. | API key. On 25.04 and later: a key for a user whose only privilege is **Read-Only Administrator**. On 24.04 and 24.10 keys are not tied to a user (see below). `https://` only. | `storage`, `storage.free`, `pools.count`, `pools.unhealthy`, `load`, `uptime`, `apps.running` | **Experimental – fixture-tested only** |
| **UniFi Network** (`unifi`) | UniFi Network application **9.1 to 11.1** on a UniFi OS console. Self-hosted UniFi Network Server: not documented by the vendor for this interface, not supported. | Official UniFi Network API, `GET https://<console>/proxy/network/integration/v1/...` (`info`, `sites`, `sites/{id}/devices`, `sites/{id}/clients`, `sites/{id}/devices/{id}/statistics/latest`) | API key sent as `X-API-KEY` (header name not confirmed by a vendor page, see below), created in the Network application under **Integrations**. The vendor documents no read-only key. `https://` only. | `uplink.rx`, `uplink.tx`, `clients.count`, `devices.count`, `devices.online` | **Experimental – fixture-tested only** |
| Portainer (`portainer`) | Not checked against vendor documentation in this release. | `GET /api/endpoints`, `GET /api/endpoints/{id}/docker/containers/json?all=1` | Access token as `X-API-Key` | `containers.running`, `containers.total`, `containers.stopped`, `containers.unhealthy` | Fixture-tested only |
| Prometheus (`prometheus`) | HTTP API v1 instant queries | `GET /api/v1/query` | Optional bearer token | Whatever you define | Fixture-tested only |
| JSON endpoint (`http-json`) | Any address that returns JSON | One `GET` | Optional `Authorization` header | Whatever you define | Fixture-tested only |

No hardware was contacted while this release was prepared. Nothing in the table is "confirmed on
hardware" yet. If you run the smoke test below, please report the result so a row can be upgraded.

In every provider a figure that the device did not report is shown as unavailable (a dash), never as
zero and never as an estimate. When a poll fails, no figures from it are shown.

### TrueNAS

**Which interface.** TrueNAS has two, and the integration reads whichever the system offers:

| TrueNAS release | REST `/api/v2.0` | JSON-RPC 2.0 over WebSocket (`/api/current`) | What this integration uses | Status |
| --- | --- | --- | --- | --- |
| 24.04 (Dragonfish) | yes | no (only the older `/websocket` protocol) | REST | experimental, fixture-tested only |
| 24.10 (Electric Eel) | yes | no | REST | experimental, fixture-tested only |
| 25.04 (Fangtooth) | yes, deprecated | yes, introduced | JSON-RPC | experimental, fixture-tested only |
| 25.10 (Goldeye) | yes, deprecated; from 25.10.1 TrueNAS raises an alert when it is used | yes | JSON-RPC | experimental, fixture-tested only |
| 27.x (27.0.0 released 2026-12-08; first announced as "26") | **removed** | yes, the only interface | JSON-RPC | experimental, fixture-tested only |
| 23.10 and earlier, TrueNAS CORE | not checked | – | – | not supported |

How the choice is made: the integration asks `GET /api/versions` (without the key). Systems from
25.04 on answer with the list of API versions and are read over the WebSocket; 24.04 and 24.10 answer
"not found" and are read over REST. Both interfaces return the same documents (`system.info`,
`pool.query`, `app.query`), so the figures are worked out by the same code (`truenasMetrics`).

Over the WebSocket, one connection is opened per poll: sign in, three reading calls, close. Sign-in
uses `auth.login_ex` with `{mechanism: "API_KEY_PLAIN", username, api_key}` when a user name is
entered, and falls back to `auth.login_with_api_key` when that call does not exist or no user name
was entered. `auth.login_with_api_key` is deprecated in 27 and gone in 28, so **enter the user name**
to keep working after an upgrade to 28.

> **What this release opens.** The server supplies the WebSocket connection, under the same
> outbound rules as every other request (approved destination, verified certificate, time and size
> limits). So 25.04 to 27 are read over JSON-RPC. This path has been run against the practice device
> in `tests/fixtures/integrations` only, never against a real TrueNAS. The operator smoke test below
> uses the same connection.

**Use an `https://` address.** From 25.04, TrueNAS revokes an API key the moment it is sent over
plain `http://` (or `ws://`). FOCUS Home refuses an `http://` TrueNAS address before sending anything.

**Least access.**

- 25.04 and later: create a user for FOCUS Home (Credentials > Users), give it only the
  **Read-Only Administrator** privilege, then create an API key for that user (the API keys screen opens
  from **My API Keys** in the user menu at the top right). The calls need the roles `READONLY_ADMIN`
  (`system.info`), `POOL_READ` (`pool.query`) and `APPS_READ` (`app.query`), all of which
  Read-Only Administrator includes.
- 24.04 and 24.10: API keys are not linked to a user and carry full administrative access. Keys
  limited to a list of calls could only be made through the API, not the interface. If that worries
  you, wait until you are on 25.04 or later before connecting FOCUS Home.
- If the key may not read apps, "Running apps" is shown as unavailable and everything else still works.

**Figures.**

| Key | Meaning | Read from |
| --- | --- | --- |
| `storage` | Share of pool space in use, all pools together, in % | `allocated` / `size` of every pool |
| `storage.free` | Free space, all pools together, in bytes | `free` of every pool |
| `pools.count` | Number of pools | length of the pool list |
| `pools.unhealthy` | Pools whose `healthy` is false | `healthy` of every pool |
| `load` | 1-minute load average (upper bound: number of cores) | `loadavg[0]`, `cores` |
| `uptime` | Seconds since start | `uptime_seconds` |
| `apps.running` | Apps in state `RUNNING` (24.10+) or `ACTIVE` (24.04), out of all apps | `state` / `status` of every app |

Changed from v0.1.0: the old `cpu` figure is gone. It was the load average divided by the number of
cores, presented as a CPU percentage, which is an estimate. The load average is now reported as what
it is (`load`). Storage totals are only given when every pool reports its sizes, so a pool that is
offline makes the total unavailable instead of quietly too small.

**Sources** (read 2026-12-31):

- TrueNAS API reference, versions listed: 25.10 (API v25.10.5), 27 (v27.0.0, v27.1.0), 28 preview – <https://api.truenas.com/>. "The versioned JSON-RPC 2.0 Websocket Application Programming Interface (API) was introduced with TrueNAS 25.04."
- `system.info`, `pool.query`, `app.query` schemas and required roles – <https://api.truenas.com/v27.1/api_methods_system.info.html>, <https://api.truenas.com/v27.1/api_methods_pool.query.html>, <https://api.truenas.com/v27.1/api_methods_app.query.html>
- REST removal – <https://www.truenas.com/docs/scale/27/gettingstarted/deprecations/>: "The TrueNAS REST API was deprecated in TrueNAS 25.04 and is removed in TrueNAS 27. … REST API endpoints do not function in 27 and later."
- Alert on REST use, key revocation over http, user-linked keys – <https://www.truenas.com/docs/scale/25.10/api/>: "Starting with TrueNAS 25.10.1, the system displays alerts when deprecated REST API endpoints are accessed"; "TrueNAS automatically revokes any user-linked API keys passed as part of an authentication attempt via insecure (HTTP) transport."
- TrueNAS 27.0.0 release (2026-12-08) and the renaming of 26 to 27 – <https://www.truenas.com/docs/scale/27/gettingstarted/versionnotes/>
- WebSocket address `/api/current` and the legacy `/websocket` – <https://github.com/truenas/api_client> (README)
- Read-Only Administrator privilege – <https://www.truenas.com/docs/scale/25.10/scaletutorials/credentials/adminroles/>
- `auth.login_ex` (mechanism `API_KEY_PLAIN`, `response_type` SUCCESS / AUTH_ERR / EXPIRED / OTP_REQUIRED / REDIRECT) and `auth.login_with_api_key` ("Deprecated and removed in v28") – <https://api.truenas.com/v27.1/api_methods_auth.login_ex.html>, <https://api.truenas.com/v27.1/api_methods_auth.login_with_api_key.html>
- JSON-RPC framing, error code -32001, no batches – <https://api.truenas.com/v27.1/jsonrpc.html>
- `GET /api/versions` – TrueNAS middleware source, `src/middlewared/middlewared/main.py` (`api_versions_handler`), branches `stable/fangtooth` and `stable/goldeye`
- REST routing, `Authorization: Bearer`, 401 for an invalid key and 403 for a call the key may not make – source of the TrueNAS middleware, `src/middlewared/middlewared/restful.py`, branches `stable/dragonfish` (24.04), `stable/electriceel` (24.10), `stable/fangtooth` (25.04), `stable/goldeye` (25.10) – <https://github.com/truenas/middleware>
- 24.04 app list (`chart.release`, status `ACTIVE` / `DEPLOYING` / `STOPPED`) – same repository, `stable/dragonfish`, `plugins/chart_releases_linux/chart_release.py`

The `system.info`, `pool.query` and `app.query` schemas were read in the 27.1 reference; the 25.04 and
25.10 references were not compared field by field (every field is treated as optional in any case).

**Not confirmed from documentation:** the exact text of `version` in each release (only the first
"NN.NN" in it is read); what `/api/versions` returns beyond "a JSON list", and that it needs no key;
the error names for "not signed in" (`ENOTAUTHENTICATED`, 207) and "not allowed" (`EACCES`), which
were relayed by a second reviewer and not found in the API reference; and that `auth.login_ex` with
`API_KEY_PLAIN` exists on 25.04 (the fallback covers it if not).

### UniFi Network

**Which interface, and why.** Ubiquiti publishes an official, versioned API for the Network
application, reached on the console itself with an API key. Its published description covers Network
9.1.120 through 11.1.69 with the same paths and fields for everything read here. v0.1.0 of FOCUS Home
read the older, unofficial controller interface (`/proxy/network/api/s/<site>/stat/health`), which the
vendor does not document; that is no longer used.

The official API has **no "internet is up" state and no latency figure**, so this integration no
longer reports `internet.up` or `internet.latency`. Use the built-in **Internet check** for those.
(The API lists a site's WAN interfaces from Network 10.0 on, but only their ids and names.)

**Figures.**

| Key | Meaning | Read from |
| --- | --- | --- |
| `uplink.rx`, `uplink.tx` | What the gateway is receiving on, and sending on, its uplink, in bits per second | `uplink.rxRateBps`, `uplink.txRateBps` of the first online device with the `gateway` feature |
| `clients.count` | Connected clients (wired, wireless and VPN) | `totalCount` of the client list |
| `devices.count` | Adopted UniFi devices | `totalCount` of the device list |
| `devices.online` | Adopted devices in state `ONLINE` | `state` of every device (up to 1,000 devices) |

The official API has no figure for internet download or upload. The vendor describes the uplink as
"device's connection to the parent device in the network topology" and does not say that a gateway's
uplink is the internet connection. So these two figures are reported under their own names
(`uplink.rx`, `uplink.tx`) and do **not** fill the overview's Download and Upload tiles. They can be
shown on a card. If a hardware report confirms they match the internet rates, they can be promoted.

**Sites.** Leave "Site" empty when the console has one site. With several, enter the site's name as
UniFi shows it.

**Least access.** The vendor's documentation says a key "is linked to the specific UI account that
generated it" and gives no way to limit a key to reading. Creating the key while signed in as an
administrator with view-only access to Network may limit it; **that is not confirmed by any vendor
document** and has not been tried. FOCUS Home itself only ever sends `GET` requests to the five paths
above.

**Sources** (read 2026-12-31):

- UniFi Network API description (OpenAPI 3.1), Network 11.1.69 – <https://developer.ui.com/network/v11.1.69/openapi.json>; servers: "Local Console" `https://{consoleIP}/proxy/network/integration`
- Earlier published descriptions compared field by field: 9.1.120, 9.5.21, 10.0.162 – `https://developer.ui.com/network/v<version>/openapi.json`
- Getting started, API keys – <https://developer.ui.com/network/v11.1.69/gettingstarted>: "Sign in to the Local Site", "Navigate to the Integrations section", "Select "Create New API Key""
- The same description is also published at `https://apidoc-cdn.ui.com/network/v<version>/integration.json` (11.1.65 and 10.1.68 were read by a second reviewer)
- Network 9.0 announcement – <https://blog.ui.com/article/unifi-network-9-0-built-to-scale>
- Error body (`statusCode`, `statusName`, `code`, `message`, `timestamp`, `requestPath`) – schema "Error Message" in the same description

**Not confirmed from documentation:**

- The header name `X-API-KEY` for the local API. The published description declares no sign-in
  scheme; the vendor's separate cloud API names `X-API-Key`, and unofficial sources agree for the
  local one.
- Which Network 9.0 build first has this API (the oldest published description found is 9.1.120).
- Whether a self-hosted Network Server offers it, and at which path.
- Which HTTP status a refused key gets. 401 and 403 are treated as "the key was not accepted"; so is
  400 on the first request, because the vendor's own example pairs 400 with `UNAUTHORIZED` and that
  request has no parameters that could be wrong.
- Whether a key can be limited to reading (see "Least access").
- Whether the gateway's uplink rates are the internet rates (see "Figures").

### Failures you may see

| Message | Meaning |
| --- | --- |
| "… did not accept the key" | The device answered 401 or 403. The key is wrong, revoked or expired, or its user may not read. |
| "… could not be reached" | No connection: wrong address, device off, or a firewall in between. |
| "… did not answer in time" | A connection was made but no answer came within 10 seconds. |
| "The certificate … was not trusted" | The device's certificate is not signed by an authority this server trusts. |
| "… sent an answer that could not be read as JSON" / "… in a form that is not understood" | Something else answered at that address, or the product changed its interface. |
| "… is not supported" / "cannot be read yet" / "does not offer the official UniFi Network API" | The product version is outside the range above, or needs a connection type this server build does not have. |
| "… needs the name of the user the API key belongs to" | TrueNAS 28 and later: fill in "User name". |
| "Use an https:// address" | Plain `http://` was entered. Nothing was sent. |

### Operator smoke test

The smoke test is how a row in the summary table gets from "fixture-tested" to "confirmed on
hardware". It runs **one** poll of one provider against **your** device, makes only `GET` requests,
follows no redirects, and prints which figures came back and the version it found. It prints no
address, no key and no values unless you ask for them. It does nothing until you pass the flag that
says you understand it contacts your device.

Run it from a source checkout with Node 22.18 or later:

```sh
# The address and key are read from the environment (or asked for). They are never arguments.
export FOCUS_SMOKE_URL='https://nas.home.example'
read -rs FOCUS_SMOKE_API_KEY && export FOCUS_SMOKE_API_KEY   # type or paste the key; it is not shown

node scripts/smoke-integrations.mjs --provider truenas --i-understand-this-contacts-my-device
node scripts/smoke-integrations.mjs --provider unifi   --i-understand-this-contacts-my-device
```

| Setting | Use |
| --- | --- |
| `FOCUS_SMOKE_URL` | Address of the device. Asked for when not set. |
| `FOCUS_SMOKE_API_KEY` | The API key. Asked for, without showing it, when not set. |
| `FOCUS_SMOKE_SITE` | UniFi only: the site name, when there is more than one. |
| `FOCUS_SMOKE_CA_FILE` | A PEM file with the authority that signed the device's certificate. |
| `FOCUS_SMOKE_CERT_SHA256` | For a self-signed certificate: its SHA-256 fingerprint. The key is only sent if the device presents exactly that certificate. |
| `--show-values` | Also print the address and the values read. Leave it off when sharing the output. |

Certificate checking is never switched off. To get a device's fingerprint, look at the certificate
in your browser, or run `openssl s_client -connect nas.home.example:443 </dev/null | openssl x509 -noout -fingerprint -sha256`.

Example output:

```text
FOCUS Home integration smoke test: TrueNAS
Address: [not shown]   Key: [not shown]
One read-only poll, GET requests only.

Result: OK (7 of 7 figures present)
Detected version: 25.10.1
Requests made: 3, in 212 ms

  storage            present
  storage.free       present
  ...
```

To try the script without touching a real device, start the practice device that the tests use and
point the script at it:

```sh
node tests/fixtures/integrations/server.ts 18180
FOCUS_SMOKE_URL=http://127.0.0.1:18180 FOCUS_SMOKE_API_KEY=fixture-key-not-a-real-one \
  node scripts/smoke-integrations.mjs --provider unifi --i-understand-this-contacts-my-device
```

When you report a result, include the output (without `--show-values`), the device model and the
product version. For UniFi, please also say whether `uplink.rx` matched the download rate the UniFi
interface showed at that moment.
