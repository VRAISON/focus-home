# FOCUS Home

A home page for your home network, run on your own machine. It puts every service you run in one
place to open, and can tell you which of them answer.

![The dashboard with the example layout](docs/images/dashboard.png)

**Status: release candidate.** This is the second version, being prepared for a first public
release. It has automated tests. It has not had an independent security review, and some parts
are tested only against made-up data. Each page says which. See [Project status](#project-status).

## What it is

- **A launcher.** Tiles for your services, grouped, searchable, in layouts you arrange.
- **A quiet status view.** For the services you choose, it checks whether they answer and shows
  up, warning, down or "no recent result", in words and icons.
- **Private by default.** Nothing is shown without signing in. One owner; read-only accounts for
  the household.
- **Self-contained.** One container, one data folder. No account anywhere, no telemetry, no
  update check. Fonts and icons are served by your own server.

## What it is not

- Not a monitoring system. It has no alerts, no notifications and no long-term metrics. Use a
  real monitoring tool for anything you must not miss.
- Not a way to reach your services from outside. It opens links; it does not proxy or sign you in
  to anything.
- Not made for the public internet. Run it on your home network, ideally behind your reverse
  proxy. See [what is out of scope](docs/SECURITY-MODEL.md#what-is-out-of-scope).
- Not a multi-user product. One household, one owner.

## Quick start

You need Docker with the Compose plugin, and the source of this repository. There is no published
image yet; the command builds one on your machine.

```sh
docker compose up -d --build
docker exec focus-home focus-admin setup-token
```

Open `http://<address of the machine>:8090` and type the code the second command printed.

This simple start allows sign-in over plain http, which is only reasonable on a network where you
trust every device. For https there is a second Compose file with a proxy included. Both, and
running without Docker, are in [docs/INSTALL.md](docs/INSTALL.md). For a TrueNAS machine:
[docs/TRUENAS.md](docs/TRUENAS.md).

## The first five minutes

![The setup page asking for the setup code](docs/images/setup.png)

1. **The setup code.** A new installation belongs to nobody. To prove that you are the person
   who runs the machine, setup asks for a one-time code that can only be read on that machine:
   `docker exec focus-home focus-admin setup-token`. It works once and for 24 hours.
2. **Claim it.** Type the code and choose a password of at least 10 characters. You are now the
   owner, and setup never opens again.
3. **Choose how to start.**

   ![The three ways to start](docs/images/welcome.png)

   - **Start empty** and add your services one at a time.
   - **Explore the example**: a layout of made-up services, labelled "Example data". It is never
     checked and never counted, and you can remove it in one step.
   - **Import** what you already have: browser bookmarks, a Homepage configuration, Docker
     Compose files, reverse-proxy configurations, DNS records, lists of addresses, CSV, JSON or
     YAML. You review everything before it is added. Examples of each are in
     [config/examples](config/examples).

Adding or importing a service contacts nothing. It only saves a link.

## How access works

![Household access in Settings](docs/images/household-access.png)

- Nobody sees anything without signing in.
- The **owner** is the only one who can change things.
- Under **Settings > Household access** the owner can add people. A household member can look,
  search and open links in the layouts the owner ticked for them, and nothing else. They do not
  see settings, hidden applications, what is checked or how, or system figures unless the owner
  allows that.
- Forgot the owner password? It is reset on the machine, never from a browser:
  [docs/RECOVERY.md](docs/RECOVERY.md).

The full rules: [docs/SECURITY-MODEL.md](docs/SECURITY-MODEL.md).

## How monitoring works

![A service in warning, with the reason](docs/images/health-warning.png)

- **Nothing is contacted until you approve it.** A check runs only when you switched it on *and*
  approved its destination (scheme, host and port). FOCUS Home shows you exactly what would be
  contacted first.
- **One failure is a warning. Two in a row is down.** One success clears a warning. After an
  outage, two successes in a row are needed before it counts as recovered.
- **No result is not "fine".** If there is no recent result, the tile says *Stale*. If no check
  runs, it says *Not monitored*. Missing figures are shown as a dash, never as zero.
- **Checks run from the server.** A result says what that machine could reach, not what your
  phone can.
- The header shows what changed **since your last visit**; that is remembered per account, on
  the server.

![What changed since the last visit](docs/images/health-since-last-visit.png)

More: [docs/MONITORING.md](docs/MONITORING.md).

## Assistant access

`focus-mcp` is a small program that lets an AI assistant which speaks the Model Context Protocol
(for example Claude Code) read the state of your dashboard and draft a layout for you to approve.
It is off until the owner creates a credential, it is read-only by default, and an assistant can
never change or approve anything by itself. What an assistant reads is sent to the company that
runs it; [docs/MCP.md](docs/MCP.md) says exactly what that is and how to set it up.

![A layout proposed by an assistant, waiting for approval](docs/images/assistant-proposal.png)

## Upgrading

Make a backup, build the new version, start it on the same data. The database is upgraded at
start, after a checked copy of it has been put aside. Coming from 0.1.0, three things change:
sign-in is needed to view, sign-in needs https unless you allow plain http, and health checks
wait for your approval. Read [docs/UPGRADE.md](docs/UPGRADE.md) before you upgrade.

## Backup and restore

```sh
docker exec focus-home focus-admin backup /data/focus-backup.tar.gz
```

makes one checked file with the database, the layout file and your uploaded pictures. Copy it off
the machine. To restore, unpack it into an empty folder with `focus-admin restore` and start
FOCUS Home on that folder. A backup holds password hashes and private addresses, so keep it
private. The key that unlocks saved integration secrets is left out unless you ask for it.
Details, and how to test a restore: [docs/BACKUP.md](docs/BACKUP.md).

## Integrations

Integrations read figures from other systems. Their status for this release:

| Integration | Status |
| --- | --- |
| This server (load, memory, uptime) | Runs in the server tests. Its figures were not compared with another tool. In a container it sees what the container sees |
| Internet check | Has no automated test of its own in this release |
| Portainer, Prometheus, JSON address | Tested against made-up answers only |
| TrueNAS, UniFi Network | **Experimental.** Written from the vendors' documentation, tested against made-up answers only, not yet confirmed on real hardware |

The exact versions, the least access to grant, and a test you can run against your own device are
in [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md).

## Project status

This is a release candidate.

| Area | What has been done |
| --- | --- |
| Server, access rules, health rules, backup, upgrade from 0.1.0 | Automated tests on every change |
| Interface | Browser tests in Chromium, Firefox and WebKit. WebKit is the engine of Safari; no real iPhone, iPad or Mac Safari was used |
| Container image | Built, installed, backed up, restored and upgraded from 0.1.0 on one ARM Mac: linux/arm64 natively, linux/amd64 under emulation only. Not yet run on a Linux host or a hosted build runner. No image is published |
| Integrations | Made-up answers only; see above |
| TrueNAS installation steps | Written, not run |
| Security | Tests for the rules in the security model. No independent review |

Known limits are listed in [CHANGELOG.md](CHANGELOG.md) and in each document's "What was tested"
section.

## Documentation

| | |
| --- | --- |
| [docs/INSTALL.md](docs/INSTALL.md) | Installing with Docker, https, the setup code |
| [docs/TRUENAS.md](docs/TRUENAS.md) | Installing on TrueNAS SCALE |
| [docs/UPGRADE.md](docs/UPGRADE.md) | Upgrading, what changes from 0.1.0, going back |
| [docs/BACKUP.md](docs/BACKUP.md) | Backup, restore, share files |
| [docs/RECOVERY.md](docs/RECOVERY.md) | Forgotten password, lost setup code, the repair screen |
| [docs/SECURITY-MODEL.md](docs/SECURITY-MODEL.md) | Who can see what, what the server contacts, what is out of scope |
| [docs/CONFIGURATION.md](docs/CONFIGURATION.md) | Every setting, and the layout file |
| [docs/MONITORING.md](docs/MONITORING.md) | Health checks, approvals, certificates, history |
| [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) | Messages and their causes, the diagnostics report |
| [docs/MCP.md](docs/MCP.md) | Assistant access with `focus-mcp` |
| [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md) | Integrations: which versions, and how far each was tested |
| [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md) | Writing an integration (for developers) |
| [docs/DESIGN.md](docs/DESIGN.md) | Architecture and design system (for developers) |
| [docs/DEMO-SCRIPT.md](docs/DEMO-SCRIPT.md) | A 60-second demonstration, step by step |
| [docs/legal/ASSETS.md](docs/legal/ASSETS.md) | Where icons, logos and fonts come from |
| [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) | Licences of the software FOCUS Home includes |
| [CHANGELOG.md](CHANGELOG.md) | What changed in each version |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Working on the code |
| [SECURITY.md](SECURITY.md) | Reporting a security problem |
| [SUPPORT.md](SUPPORT.md) | Where to ask for help |
| [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) | How we treat each other |

## Licence

FOCUS Home is licensed under the [Apache License, Version 2.0](LICENSE). Copyright VRAISON.AI
([NOTICE](NOTICE)). You may use, change and share it under the terms of that licence.

The software FOCUS Home includes keeps its own licences
([THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)). Names and logos of other products belong to
their owners and are shown only to identify those products ([docs/legal/ASSETS.md](docs/legal/ASSETS.md)).
