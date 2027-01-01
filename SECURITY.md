# Security policy

## Reporting a problem

Please report security problems **in private**. Do not open a public issue, and do not post
details in a discussion or a pull request.

**Contact:** open the [Security tab](https://github.com/VRAISON/focus-home/security) of the repository and choose
"Report a vulnerability" ([direct link](https://github.com/VRAISON/focus-home/security/advisories/new)). The report is visible
only to you and the maintainer. You need a GitHub account; there is no mailbox.

## What to include

- The version (`focus-admin version`) and how it is run (Compose, TrueNAS, without Docker,
  behind which proxy).
- What an attacker needs to start with: nothing, a place on the home network, a household
  account, an assistant credential, or access to the machine.
- What they gain.
- Steps to reproduce on a fresh installation with made-up data. A short script is ideal.
- Whether you have told anyone else, and whether you want to be named when it is fixed.

Please do **not** include real passwords, credentials, keys, backups or databases, or anything
taken from someone else's installation. Please do not test against an installation that is not
your own.

## What to expect

FOCUS Home is maintained by volunteers. No response time is promised. The intention is to
confirm receipt, agree with you on what the problem is, fix it in a new version, and describe it
in the "Security" section of [CHANGELOG.md](CHANGELOG.md), with credit if you want it.

## Supported versions

| Version | Security fixes |
| --- | --- |
| 0.2.x (this release candidate and the release that follows it) | Yes |
| 0.1.0 | No. It lets anyone on the network view the dashboard and lets the first visitor set the administrator password. Upgrade. |

Only the newest release gets fixes. There are no long-term branches.

## What counts

The rules FOCUS Home is meant to keep are written down in
[docs/SECURITY-MODEL.md](docs/SECURITY-MODEL.md). A way to break one of them is a security
problem. Examples: seeing or changing anything without signing in; a household member seeing a
layout, hidden application or picture that was not shared with them; making the server contact an
address the owner did not approve; an assistant credential reading outside its layouts or
permissions; getting a stored secret out through the interface, the logs or a diagnostics report.

The same page lists what is out of scope, for example someone who already has a shell on the
machine, or an installation forwarded to the public internet against the advice there.

There is no bug bounty.
