# Changelog

What changed in each version of FOCUS Home, written for the people who run it.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html); while the version starts with `0.`, a
new middle number may change behaviour, and the "Changed behaviour" section says how.

## [Unreleased] – 0.2.0-rc.1

Release candidate. The source is public; no release and no image have been published. No date is
set until the maintainer releases it.

This version turns a personal dashboard into something a stranger can install safely. Most of the
work is in who may see and change things, what the server is allowed to contact, how health is
decided, and how data survives an upgrade.

**Upgrading from 0.1.0? Read [docs/UPGRADE.md](docs/UPGRADE.md) first.** The three changes you
will notice at once are the first three under "Changed behaviour".

### Changed behaviour

- **Viewing needs a sign-in.** In 0.1.0 anyone on the network could see the dashboard. Now
  nothing is shown without signing in. To let the household look, add read-only accounts under
  **Settings > Household access**.
- **Sign-in needs https.** Over plain http the sign-in page explains why it cannot sign you in.
  To use plain http on a home network you trust, set `FOCUS_INSECURE_LOCAL=1`. The included
  `docker-compose.yml` sets it; the reverse-proxy example does not.
- **Health checks wait for your approval.** After the upgrade, every check that was on reads
  "Not monitored – needs approval" and nothing is contacted until the owner approves the list of
  destinations. Checks that accepted a self-signed certificate also wait for the certificate to
  be confirmed.
- **The first visitor can no longer set the password.** A new installation asks for a one-time
  setup code that is read on the machine with `focus-admin setup-token`.
- **One failure is a warning, not an outage.** Two failures in a row mean down. After an outage,
  two successes in a row are needed to recover. A check with no recent result reads "Stale"; it
  is no longer shown as its last colour.
- **New checks count only answers 200 to 399 as healthy.** Checks that existed before the
  upgrade keep accepting 200 to 499, so a service that answers "sign in first" does not turn red
  because of the upgrade. For a new check of such a service, add 401 and 403 to its expected
  answers.
- **Certificates are always verified.** "Accept a self-signed certificate" is gone. Confirm the
  one certificate of a destination, or add your own authority to the `ca` folder.
- **Redirects are not followed**, by checks or by integrations.
- **The server never contacts the machine it runs on** (`localhost`), link-local addresses or
  cloud metadata addresses, unless `FOCUS_ALLOW_LOOPBACK=1` is set for the first of these.
- **Uploaded pictures are re-encoded.** An uploaded SVG is drawn to pixels and stored as PNG.
  Pictures uploaded with 0.1.0 keep working.
- **`FOCUS_ADMIN_PASSWORD` and `FOCUS_SECURE_COOKIE` do nothing.** They are accepted so that an
  old container still starts. The owner password is set in setup or with
  `focus-admin reset-owner`.
- **The database file is `focus-home.db`** and carries a schema number. Version 0.1.0
  refuses to start on data this version has touched (it exits with `no such column: value`), so
  that it cannot misread it as an unclaimed installation. To go back, use the copy in
  `snapshots/` in a fresh folder, as docs/UPGRADE.md describes.
- **`focus-admin restore` upgrades an older backup** as part of the restore and keeps a copy of
  the database as it was in `snapshots/`.
- **The Compose file keeps data in a Docker volume** named `focus-data` instead of the folder
  `./data`. To keep using your folder, change that one line back. See docs/UPGRADE.md.
- **TrueNAS:** the "CPU" figure is gone (it was the load average divided by the cores, shown as
  a percentage). The load average is reported as what it is. Storage totals are given only when
  every pool reports its size. An `http://` address is refused.
- **UniFi:** uses the official UniFi Network API with an API key. It no longer reports "internet
  up" or latency, which that interface does not offer; use the Internet check for those. Uplink
  rates are shown under their own names and do not fill the Download and Upload tiles.
- **Prometheus:** a query that fails is reported as a failure, not as an empty value.
- **Brand logos:** a default build holds only the logos whose origin and terms were cleared.
  Applications whose logo is not included show their initials. See docs/legal/ASSETS.md.
- **The offline copy in the browser** no longer keeps layouts, statuses or uploaded pictures.
  It keeps only the page itself.

### Security

- Ownership can only be claimed with a one-time setup code readable on the machine. The code is
  never logged, never in the page and never in an address; it expires, works once, and wrong
  guesses are slowed down. Once claimed, setup stays closed even if the database is lost: the
  server shows a repair page instead of offering setup again.
- Every route needs a signed-in owner unless it is one of four public ones (liveness, session
  state, setup, sign-in). A test fails if a fifth appears.
- Household ("viewer") accounts are read-only and limited to chosen layouts. The limits are
  applied in the server before anything is counted, searched or listed; a layout, application
  or picture a person may not see answers exactly like one that does not exist.
- Sessions are random tokens stored as hashes, in a cookie that scripts cannot read and that is
  not sent on requests from other sites. They end after 7 days without use or 30 days in all,
  and on password change. The owner can list and end them.
- Requests that change something must come from the site itself (header, Origin and
  Sec-Fetch-Site checks). Headers from a proxy are believed only from `FOCUS_TRUSTED_PROXIES`.
- Passwords are hashed with a stronger scrypt setting; 0.1.0 hashes are replaced at the next
  sign-in. Wrong passwords are limited per account and address, so a neighbour guessing cannot
  lock the owner out.
- All outbound requests go through one client that resolves the name itself, judges every
  address, connects to exactly those addresses and checks again after connecting. Private
  addresses are reached only for destinations the owner approved. Time, size, redirects,
  decompression and concurrency are limited.
- A launch link, an approved destination and an integration's credentials are separate records.
  Saving or importing a link contacts nothing. Links that can run code (`javascript:` and
  similar) or that carry a password are refused.
- Uploads are identified by their bytes, limited in size and dimensions, decoded and written
  again without metadata, and served only to people who may see them.
- Integration keys and tokens are encrypted in the database with a key kept in a separate file.
  They are never sent to a browser. A backup leaves the key out unless asked.
- Assistant credentials are off by default, read-only by default, limited to chosen layouts and
  permissions, expire, and can be revoked at once. An assistant can never change or approve
  anything.
- The container runs as an ordinary user with a read-only filesystem and no capabilities.
- The diagnostics report hides host names, links, addresses and paths unless asked, and never
  holds secrets. Logs hold no query strings, headers, cookies or bodies.

No independent security review has been done.

### Added

- `focus-admin`, a command for the machine that runs FOCUS Home: `setup-token`, `reset-owner`,
  `backup`, `restore`, `migrate`, `diagnostics`, `version`.
- Numbered database upgrades. Before an upgrade a checked copy of the database is put in
  `snapshots/`; the upgrade runs in one transaction and is rolled back if it fails; a database
  from a newer version is refused.
- `focus-admin backup` and `restore`: one checked file with the database, the layout file,
  uploaded pictures and your own certificate authorities.
- Owner and household accounts, one-time sign-in codes for household members, a list of
  signed-in devices, and a security log.
- A new health model: up, warning, down, stale, checking, not monitored; plain reasons for a
  failure; outages with a start, an end and a length; back-off for failing services; spreading
  of checks after a restart.
- "Since your last visit": what changed, remembered per account on the server.
- History per application for up to 7 days, with gaps shown as gaps.
- Approval of destinations, confirmation of a destination's certificate, and support for your
  own certificate authorities (`<data>/ca/*.pem`).
- `focus-mcp`, a bridge that lets an assistant read the dashboard's state and propose a layout.
  The owner reviews a proposal, approves or discards it, and can undo an approved one. See
  docs/MCP.md.
- Share files for a layout or a set of check settings, with private details removed by default.
- A first-run choice: start empty, explore a labelled example, or import.
- A diagnostics report, from the command line and for the signed-in owner.
- TrueNAS 25.04 to 27 over JSON-RPC (WebSocket); 24.04 and 24.10 over REST. **Experimental:
  tested against made-up answers only.**
- An operator smoke test for integrations that you run against your own device
  (`scripts/smoke-integrations.mjs`).
- A layout-file schema (`config/focus.schema.json`) and a settings reference generated from the
  code (docs/CONFIGURATION.md).
- Browser tests in Chromium, Firefox and WebKit at four window sizes.
- An inventory of every bundled icon, logo and font with its origin and licence, third-party
  notices, a privacy scan and a script that makes a clean copy of the source for publishing.
- Documents: installing, upgrading, backup, recovery, security model, configuration, monitoring,
  troubleshooting, compatibility, and the community files.

### Changed

- The server was restructured into separate parts for access, storage, health, outbound requests
  and integrations. The interface was restructured the same way; dialogs handle keyboard focus
  properly, and a round of accessibility problems found by the browser tests was fixed.
- Example applications are never checked and never counted in totals.
- One request per destination, even when several layouts check the same address.
- Two windows editing the same layout no longer overwrite each other: the second save is refused
  with a message.
- The container image is built in stages from the lock file, with a minimal liveness address
  (`/api/health`) that does not depend on any integration.

### Removed

- The unofficial UniFi controller interface.
- The option to skip certificate checking.
- Viewing without an account.

### Known limits

- TrueNAS and UniFi have not been confirmed on real hardware. Portainer, Prometheus and the JSON
  integration are tested against made-up answers only.
- The TrueNAS installation steps were written, not run.
- The container image was built and run on one ARM Mac: linux/arm64 natively, linux/amd64 under
  emulation only. It has not run on a Linux host or a hosted build runner.
- WebKit is tested as a browser engine. No physical iPhone, iPad or Mac Safari was used.
- There is no published image. You build it locally.
- No alerts or notifications.

## [0.1.0]

The first version, used privately. Baseline for this changelog; tagged `v0.1.0`.

- Launcher with search, favourites, groups and several layouts.
- One health request per application; one failure showed as down.
- Integrations: this server, internet check, UniFi (unofficial interface), TrueNAS (REST),
  Portainer, Prometheus, JSON address.
- Import from bookmarks, Homepage, Compose, proxy configurations, DNS records and lists.
- One administrator password, set by the first visitor. Viewing needed no sign-in.

[0.2.0-rc.1]: https://github.com/VRAISON/focus-home/tree/main
