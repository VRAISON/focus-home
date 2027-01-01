# Security model

How FOCUS Home decides who may see and do what, what it will and will not contact, and what it
does not try to protect against. To report a security problem, see [SECURITY.md](../SECURITY.md).

- [The short version](#the-short-version)
- [Who can see what](#who-can-see-what)
- [Ownership and setup](#ownership-and-setup)
- [Passwords and sign-in](#passwords-and-sign-in)
- [Sessions](#sessions)
- [Requests from other sites (CSRF) and origins](#requests-from-other-sites-csrf-and-origins)
- [Reverse proxies](#reverse-proxies)
- [What the server contacts](#what-the-server-contacts)
- [Uploads](#uploads)
- [Secrets at rest](#secrets-at-rest)
- [Assistants](#assistants)
- [What the browser keeps](#what-the-browser-keeps)
- [Logs and diagnostics](#logs-and-diagnostics)
- [What is out of scope](#what-is-out-of-scope)

## The short version

- **Private by default.** Nothing is shown without a sign-in. A fresh installation belongs to
  nobody until someone with access to the machine completes setup.
- **One owner.** Only the owner can change anything. Other people in the house get read-only
  accounts limited to the layouts the owner chooses.
- **Nothing is contacted until the owner approves it.** Saving or importing a link contacts
  nothing. A health check or integration runs only for a destination the owner approved.
- **The person at the machine is trusted.** Whoever can run commands on the server, or read its
  data folder, can read and reset everything. FOCUS Home does not defend against them.
- **It is for a home network.** It is not hardened for the open internet.

## Who can see what

| | Owner | Household member ("viewer") | Not signed in | Assistant credential |
| --- | --- | --- | --- | --- |
| How many | Exactly one | Up to 50 | | Up to 50 |
| Layouts | All | Only the ones the owner ticked for them | None | Only the ones chosen for the credential |
| Hidden applications | Yes | No | No | No |
| Launch links | Yes | Yes, in their layouts | No | Only with the "links" permission, per application, approved by the owner |
| What a health check contacts and how | Yes | No. They learn that an application is checked and its state, not the address or settings | No | No |
| Status code of an answer | Yes | No, only the plain reason | No | No |
| System figures (the infrastructure strip, metric tiles) | Yes | Only if the owner allowed it for that person | No | No |
| Uploaded pictures | All | Only those used by their layouts | None | None |
| Change anything | Yes | No. Only their own password, their own sign-ins, and marking changes as read | No | No. With "propose": create a draft that the owner reviews |
| Settings, integrations, approvals, diagnostics, security log | Yes | No | No | No |

The limits are enforced in the server, before anything is counted, searched or listed. A layout,
application or picture that a person may not see behaves exactly like one that does not exist:
the answer is the same "not found", and counts do not include it.

What anyone can learn without signing in: that a FOCUS Home is running there, its version, whether
it has an owner yet, and whether it accepts plain http. Four addresses answer without a sign-in
(`/api/health`, `/api/session`, and the setup and sign-in requests); a test fails if a fifth is
ever added.

## Ownership and setup

- A new data folder has no owner. The server makes a one-time setup code (100 random bits) and
  stores it in a file only the server's user can read. The database holds only a hash of it.
- The code is read with `focus-admin setup-token` on the machine. It is not printed in the log,
  not put in the page, not in any address, and no request returns it.
- It works once, expires after 24 hours, and wrong guesses are slowed down.
- Checking the code, creating the owner and using the code up happen in one database
  transaction. Two people submitting a valid code at the same moment produce exactly one owner.
- When setup completes, a marker file (`claimed`) is written. While it exists the server never
  offers setup again. If the database is later missing, unreadable or without an owner, the server
  shows a locked "needs repair" page instead. See [RECOVERY.md](RECOVERY.md).

## Passwords and sign-in

- Passwords are hashed with scrypt (N = 65536, r = 8, p = 2, a random 16-byte salt). Only the
  hash is stored. Hashes made by 0.1.0 still verify and are replaced at the next sign-in.
- A new password needs 10 to 256 characters. There are no rules about which characters.
- A wrong name, a wrong password and a disabled account all give the same answer, after about
  the same amount of work.
- Guessing is slowed down per account-and-address and per address. See
  [RECOVERY.md](RECOVERY.md#too-many-attempts) for the numbers.
- The owner's password can be changed by the owner while signed in (the current password is
  asked again), or reset on the machine with `focus-admin reset-owner`. There is no reset by
  email, by link or from a browser.
- A household member gets a temporary password or a one-time code from the owner and must choose
  their own password at first sign-in.

## Sessions

- Signing in sets one cookie holding a random 256-bit token. The server stores only its SHA-256.
- The cookie is `HttpOnly` (scripts cannot read it), `SameSite=Strict` (never sent on requests
  that start from another site), `Secure` and named with the `__Host-` prefix (https only, this
  host only). With `FOCUS_INSECURE_LOCAL=1` it is not `Secure` and has a plain name.
- A session ends after 7 days without use and, whatever happens, 30 days after sign-in
  (`FOCUS_SESSION_IDLE_HOURS`, `FOCUS_SESSION_MAX_DAYS`).
- Signing in replaces any session the browser already had. Changing a password ends every session
  of that account and starts a new one on the device that made the change. `reset-owner` ends
  every session of every account. Disabling or removing a household account ends its sessions.
- An account can hold at most 20 sessions; the oldest go first.
- **Settings > Security** lists your signed-in devices and lets you end any of them, or all.
- Every request is checked against the stored session and the account's current state. A change to
  someone's layouts takes effect on their next request.

## Requests from other sites (CSRF) and origins

A page on another site must not be able to make your browser change your dashboard. Three things
stop it:

1. The cookie is `SameSite=Strict`, so the browser does not attach it to requests that start on
   another site.
2. Every request that changes something must carry the header `x-focus: 1`. A plain form on
   another site cannot add a header.
3. The browser's `Origin` header must name this site: the very host the request was sent to, or
   an address listed in `FOCUS_TRUSTED_ORIGINS`. When the browser also sends `Sec-Fetch-Site`, it
   must agree.

The assistant API is the one exception. It does not use the cookie at all; every request must
carry its own credential.

The page is served with a content security policy that allows scripts, styles, fonts and
connections from this server only, forbids framing by any site, and sends no referrer.

## Reverse proxies

The server believes the headers a proxy adds (`X-Forwarded-For`, `-Proto`, `-Host`) only when the
request comes from an address listed in `FOCUS_TRUSTED_PROXIES`. By default it believes none, so
a visitor cannot fake their address to dodge the limits on wrong passwords. Do not list a range
wider than your proxy.

## What the server contacts

A launch link, a check destination and an integration's credentials are three separate records.

- **Launch link.** What your browser opens when you click a tile. The server never contacts it.
  Only `http`, `https` and the schemes you add with `FOCUS_LINK_SCHEMES` are allowed; links that
  can run code or open local files (`javascript:`, `data:`, `file:` and others) can never be
  added; a link with a user name or password in it is refused.
- **Approved destination.** One scheme, host and port that the owner allowed the server to
  contact. Health checks and integrations run only against an approved destination.
- **Integration credentials.** Stored encrypted, sent only to the integration's own approved
  destination.

All outbound requests go through one piece of code (`server/outbound/`). For every request:

- the address is parsed once, by one parser;
- the host name is looked up by the server itself, every address it resolves to is judged, and
  the connection is then opened to exactly those addresses. A DNS answer that changes between the
  check and the connection cannot redirect it;
- the address actually reached is checked once more;
- these are always refused, whatever is approved: this machine itself (loopback), link-local
  addresses, cloud metadata addresses and names, unspecified, multicast, broadcast and reserved
  addresses;
- addresses on a private network (home ranges, unique-local IPv6, carrier-grade NAT such as a
  mesh VPN) are reached only for a destination the owner approved;
- TLS certificates are always verified against the host name, using the system's authorities,
  your own authorities in `<data>/ca/`, or one exact certificate the owner confirmed for that
  destination. There is no switch to turn verification off;
- redirects are not followed;
- time, answer size (before and after decompression), the number of requests at once and retries
  all have limits;
- `FOCUS_ALLOWED_HOSTS`, when set, narrows all of this further.

`FOCUS_ALLOW_LOOPBACK=1` lifts the loopback rule for approved destinations. It is meant for
development.

The complete list of things that make the server open a connection:

| What | When | To where |
| --- | --- | --- |
| Health checks | On their timer, for approved destinations only | The approved destination |
| Integrations | On their timer, once approved | The approved destination |
| "Check now", "Test" | When the owner presses it | The approved destination |
| Reading a certificate to confirm it | When the owner asks | The approved destination (a TLS handshake, no request) |
| Fetching an icon from an address | When the owner asks for that address | That address. It learns this server's address and the time |
| Weather | When a signed-in page asks and the last answer is older than 15 minutes; only if the owner switched weather on and typed a position | `api.open-meteo.com`, with the position rounded to about a kilometre and the unit. Nothing else |
| "Internet check" integration | On its timer, only if the owner added it and approved its address | The one address the owner typed for it |

Nothing else. There is no telemetry, no update check and no scanning of the network. The browser
loads nothing from other sites: fonts, icons and scripts come from the FOCUS Home server.

A check result says what the FOCUS Home server could reach. It does not prove that your phone can
reach the same service. Every result carries the name of the place the check ran from
(`FOCUS_OBSERVER_NAME`).

## Uploads

Icons and wallpapers are the only uploads.

- The kind of file is decided from its own bytes. The file name and the type the browser claims
  are ignored. PNG, JPEG, WebP, GIF, ICO and SVG are accepted; anything else is refused.
- Size and dimensions are checked before the picture is decoded: an icon up to 512 KB, a
  wallpaper up to 8 MB, an SVG up to 256 KB.
- Every accepted picture is decoded and written again as a fresh PNG, WebP or JPEG. All metadata
  (location, camera, comments) is dropped. An SVG is drawn to pixels and never stored or served
  as SVG. An icon is scaled to at most 256 pixels a side, a wallpaper to at most 3840.
- The stored file is named after the hash of its new content, in `<data>/icons/`, which is never
  a folder that programs run from.
- Pictures are served only to a signed-in person who may see them, with headers that make the
  browser treat them as a picture and nothing else.
- Pictures stored by 0.1.0, before re-encoding existed, are still served under the same strict
  headers.

## Secrets at rest

| What | How it is stored |
| --- | --- |
| Passwords | scrypt hash |
| Session tokens, setup code, one-time sign-in codes | SHA-256 hash. The setup code is also in a `0600` file until setup is done |
| Assistant credentials | A verifier hash. The credential is shown once and cannot be shown again |
| Integration keys and tokens | Encrypted with AES-256-GCM. The key is `<data>/secrets.key`, readable only by the server's user. Each value is bound to its integration, so it cannot be moved to another |
| Layouts, addresses, history, the security log | Plain, in the database |

Integration secrets are never sent to a browser: the interface receives only "a key is saved".

The encryption protects a backup or a copy of the database that travels without the key. It does
**not** protect against someone who can read the whole data folder, because the key is in it. The
database as a whole is not encrypted. Protect the data folder with the permissions and disk
encryption of the machine. See [BACKUP.md](BACKUP.md#the-secrets-key).

## Assistants

Assistant access is off until the owner switches it on. See [MCP.md](MCP.md) for the full
description. In short:

- each credential has a name, an expiry (90 days by default, at most 366), a list of layouts and
  a list of permissions; a new one can read states only, identified by meaningless ids;
- the permissions are separate: names (`catalog`), history, launch links, and creating drafts;
- a credential is checked on every request and stops working the moment it is revoked;
- an assistant can never change or approve anything. A draft layout waits for a signed-in owner,
  who sees before and after, and can undo an approved one;
- whatever an assistant reads is sent to the company that runs that assistant.

Names, descriptions and tags in your dashboard are text that an assistant will read. FOCUS Home
cleans them (one line, no invisible characters) and marks them as data, not instructions. That
lowers, and does not remove, the risk that odd text in a name steers an assistant.

## What the browser keeps

- The page itself (scripts, styles, fonts, bundled icons) is kept for offline use. It holds
  nothing about anyone's dashboard.
- Nothing under `/api/` is ever kept by the offline cache: not layouts, not statuses, not
  uploaded pictures. Every such answer is sent with `Cache-Control: no-store`.
- A household member's own appearance choices are kept on their device.

<!-- verify wording after wave 3: whether the signed-in owner's last layout is kept on the device for use while the server is unreachable, and how it is cleared at sign-out -->

## Logs and diagnostics

- The server log holds one line per event. A request is logged as its method and path only: no
  query string, no headers, no cookie, no body. Request logging is off unless `FOCUS_LOG=1`.
- The setup code and passwords are never logged.
- The **security log** (owner only, **Settings > Security**) records setup, sign-ins and
  failures, password changes, household accounts, sessions ended, approvals and resets. It never
  holds a password, code or token. It keeps at most 5000 lines and one year.
- The **diagnostics report** hides host names, links, addresses and paths unless the owner asks
  for them, and never includes secrets. It is shown or downloaded; it is never sent anywhere. See
  [TROUBLESHOOTING.md](TROUBLESHOOTING.md#the-diagnostics-report).
- Health results keep a fixed word for the reason of a failure (for example "timeout"). The raw
  error text from another machine is not stored and not shown.

## What is out of scope

FOCUS Home does not try to do these things. Do not rely on it for them.

- **Exposure to the public internet.** It has had no independent security review. Do not forward
  its port from your router. If you reach it from outside, do so through a VPN, or through a
  proxy that requires its own sign-in before a request reaches FOCUS Home.
- **https by itself.** It does not hold certificates. Use a reverse proxy.
- **Several households on one installation.** There is one owner and one set of data. There are
  no organisations, no per-tenant separation and no delegated administration.
- **Single sign-on, two-factor sign-in, passkeys.** Not in this version. A proxy in front can add
  them.
- **Public sharing.** There is no link that shows a dashboard without an account.
- **Someone with access to the machine.** Root on the host, anyone who can run `docker exec`, and
  anyone who can read the data folder or an unprotected backup with its key can read and change
  everything.
- **The services you link to.** FOCUS Home opens links and checks that something answers. It
  does not sign you in to them, proxy them or protect them.
- **A hostile household member.** A viewer is read-only and limited to their layouts, but they
  are on your network and can see the addresses of what they are shown.
- **Availability.** Limits on wrong passwords and on request rates slow an attacker down. They do
  not make the server resistant to a flood of traffic.
- **Encryption of the whole database.** Only integration secrets are encrypted.

## What was tested

The rules above are covered by automated tests that run against the real server on a temporary
data folder: default-deny on every route (`tests/access.test.ts`), setup, sign-in and sessions
(`tests/auth.test.ts`), the outbound rules (`tests/outbound-*.test.ts`,
`tests/monitoring-outbound.test.ts`), uploads (`tests/images.test.ts`, `tests/uploads.test.ts`),
secrets (`tests/auth-secrets.test.ts`) and assistant scoping (`tests/assistant-api.test.ts`,
`tests/proposals.test.ts`, `tests/mcp/`). Tests show that the cases someone thought of behave as
described. They are not a security audit, and none has been done.
