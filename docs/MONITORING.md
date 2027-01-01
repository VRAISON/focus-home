# Monitoring

FOCUS Home can tell you whether the services on your dashboard answer. This page explains what it
contacts, when, and how to read what it shows.

- [Nothing is contacted until you approve it](#nothing-is-contacted-until-you-approve-it)
- [Switching a check on](#switching-a-check-on)
- [What the states mean](#what-the-states-mean)
- [Warning, down and recovered](#warning-down-and-recovered)
- [What a result does and does not prove](#what-a-result-does-and-does-not-prove)
- [Settings of a check](#settings-of-a-check)
- [Certificates](#certificates)
- [Counts and the header](#counts-and-the-header)
- ["Since your last visit"](#since-your-last-visit)
- [History and how long it is kept](#history-and-how-long-it-is-kept)
- [Integrations](#integrations)
- [When monitoring itself has a problem](#when-monitoring-itself-has-a-problem)
- [After an upgrade from 0.1.0](#after-an-upgrade-from-010)

<!-- verify wording after wave 3: the health interface (status pill, incident drawer, approval step, check settings form) was being built while this page was written. State names, reasons and rules below are from the server and from src/components/health/text.ts; the names of buttons and where they sit must be checked against the finished interface. -->

## Nothing is contacted until you approve it

A tile has a **launch link**: the address your browser opens when you click it. The server never
contacts a launch link. Adding, editing or importing applications contacts nothing.

A **health check** is a separate thing. It runs only when both are true:

1. the check is switched on for that application; and
2. the owner has approved its **destination**: the scheme, host and port, for example
   `https://nas.home.example:443`.

An approval covers exactly that destination. Another port on the same host needs its own
approval. Approving contacts nothing either; the approved checks then start by themselves.
Destinations waiting for approval, and the ones already approved, are listed under
**Settings > Monitoring**, where you can approve them one at a time or all at once.

Before you approve, FOCUS Home tells you in words what approving means, for example:

> FOCUS on nas will contact https://films.home.example:443 (a host name; the address it resolves
> to is checked each time it is contacted). Nothing else is contacted, redirects are not
> followed, and its certificate is always checked.

Some addresses can never be approved: the machine FOCUS Home runs on (`localhost`, `127.0.0.1`),
link-local addresses and cloud metadata addresses. See
[SECURITY-MODEL.md](SECURITY-MODEL.md#what-the-server-contacts).

You can revoke an approval at any time. The checks and integrations that use it stop at once.

New and imported applications have their check **off**.

## Switching a check on

1. Edit the application and switch its health check on. By default the check asks the launch
   link. You can give it another address to ask instead (a small status page is kinder to the
   service than its full web page).
2. Read what would be contacted, and approve the destination.
3. The tile shows **Checking** until the first result arrives, usually within a minute.

A check is one `GET` (or `HEAD`) request. It sends no sign-in details and no cookies, and names
itself `FOCUS-Home-health-check`. It does not follow redirects and does not read the body of the
answer.

## What the states mean

Every state is shown as an icon and a word, never by colour alone.

| State | Meaning |
| --- | --- |
| **Up** | The last check got the expected answer. |
| **Warning** | A check failed. It counts as an outage only if the next one fails too. |
| **Down** | Several checks in a row failed. |
| **Stale** | No recent result, so the last known state cannot be trusted. The last known state is shown beside it ("Stale, was up"). |
| **Checking** | Switched on. The first result has not arrived yet. |
| **Not monitored** | No check is running for this application. |

**Not monitored** (grey) is not "fine". It means FOCUS Home is not looking. The tile adds why when
something is waiting for you: "needs approval", or "needs its certificate confirmed".

A missing result is never turned into a success, a zero or a failure. If FOCUS Home has nothing
recent to say, it says so.

When a check fails, the reason is one of a fixed list:

| Reason shown | What happened |
| --- | --- |
| It did not answer in time. | Timeout. |
| The connection was refused: nothing is listening at that address. | The machine answered, the service did not. |
| Its name could not be found. | DNS lookup failed. |
| Its certificate could not be verified. | See [Certificates](#certificates). |
| It could not be reached on the network. | No route, or the machine is off. |
| The connection was closed before an answer arrived. | |
| It answered, but not with an expected answer. | The status code is outside what this check expects. The owner also sees the code. |
| It answered by pointing to another address, which is not followed. | A redirect. Check the address it redirects to instead, or add 301/302 to the expected answers. |
| Its answer was larger than a check accepts. | |
| Its destination has not been approved. | |
| Its address is one that is never contacted. | |
| The address to check is not valid. | |
| The check could not be run. This is a problem inside FOCUS Home, not in the application. | |

The raw error text from the other machine is not shown and not stored.

## Warning, down and recovered

With the default settings:

| What happens | Result |
| --- | --- |
| One failure | **Warning**. |
| A success while in warning | Back to **Up**. Nothing is recorded as an outage. |
| Two failures in a row | **Down**. One outage begins. |
| While down, one success | Still **Down**. The outage stays open. |
| While down, two successes in a row | **Up**. The outage ends and its length is recorded. |
| No result for about three check intervals | **Stale**. |

So a single lost request does not raise an alarm, and a service that flaps does not produce a new
outage on every success.

While a service is failing, FOCUS Home checks it less often (the wait doubles, up to four times
the normal interval and never more than five minutes), so a dead service is not hammered. Each
wait is also moved by up to ten percent at random, so checks do not all fire at the same second.
After a restart, checks are spread out instead of starting all at once. There is only ever one
request in flight per destination, and at most six at once in total.

## What a result does and does not prove

Checks run **from the FOCUS Home server**. A result says what that machine could reach. It does
not prove that your phone, on Wi-Fi or away from home, can open the same address. Every result
carries the name of the place it was observed from, for example "FOCUS on nas"; set your own with
`FOCUS_OBSERVER_NAME`.

"Up" means "answered as expected", not "working correctly". A check does not sign in or look at
what the page says.

## Settings of a check

| Setting | Default | Allowed | Meaning |
| --- | --- | --- | --- |
| Address | the launch link | http or https | What is asked. |
| Method | `GET` | `GET`, `HEAD` | |
| Interval | 60 s | 15 s to 24 h | How often. |
| Timeout | 5 s | 0.5 s to 30 s | How long to wait for an answer. |
| Expected answers | 200 to 399 | any status codes or ranges | What counts as healthy. |
| Slow after | 1500 ms | 1 ms to 60 s, or off | Slower answers get a "slow" note. Never a failure. |
| Failures before warning | 1 | 1 to 10 | |
| Failures before down | 2 | 1 to 10 | |
| Successes to recover | 2 | 1 to 10 | |
| Stale after | 3 intervals | 2 to 20 | |

**A service that asks you to sign in.** Many services answer a check with 401 or 403 ("sign in
first"). For those, that answer is the healthy one. Add 401 and 403 to the expected answers of
that check. This is different from an *integration* whose key was rejected: that is reported on
the integration as a sign-in problem, not as the service being down.

**Check now** runs one check at once, without waiting for its turn. It contacts the approved
destination once.

## Certificates

Certificates are always verified, against the name in the address. There is no switch to turn
this off.

For a service that uses a certificate from a public authority, there is nothing to do.

For a service with its own certificate (self-signed, or signed by your own authority), choose one:

- **Confirm its certificate.** Once the destination is approved, FOCUS Home can read the
  certificate it presents (this contacts it once: a handshake, no request) and show you its
  details and fingerprint. When you confirm, exactly that certificate is accepted for that
  destination from then on. If the service later presents a different one, the check fails with
  "Its certificate could not be verified" until you look and confirm again. That is the point: a
  changed certificate is something you should hear about.
- **Add your own authority.** Put the authority's public certificate, as a file ending in
  `.pem`, into the `ca` folder of the data folder (`/data/ca/` in the container). Everything it
  signed then verifies in the normal way. After adding a file, ask FOCUS Home to read the folder
  again, or restart it.

Put only public certificates in `ca/`, never a private key.

## Counts and the header

The summary counts are: total, monitored, up, warning, down, stale, checking, not monitored, and
"affected" (warning plus down).

- With no finished checks, FOCUS Home does not say that all is well. It says nothing is monitored
  yet.
- Example applications (the labelled example layout) are never checked and never counted.
- A household member's counts cover only the applications they may see.
- The launcher keeps working whatever monitoring does. A tile opens its link whether its check is
  up, down or not there at all.

## "Since your last visit"

The status indicator in the header opens the **Health** drawer with what happened since you last
marked it as seen:
current outages, recoveries, warnings, downtime, when each was last checked, the plain reason,
and a note when a service has become clearly slower or faster.

- What you have seen is remembered **per account**, on the server. It follows you from your
  laptop to your phone.
- Looking does not clear anything, in this tab or another. Changes count as seen only when you
  press **Mark as seen**.
- Marking as seen never deletes anything. Every change stays in the history.
- A household member sees only changes to applications in their layouts.

## History and how long it is kept

| Kept | For how long |
| --- | --- |
| Check results (time, success or failure, response time, reason) | 7 days, and at most 3000 per application |
| State changes (the change log) | 90 days, and at most 50,000 in total |
| Ended outages | 1 year. An outage that is still open is always kept |

The history of one application shows its results over a chosen window (up to 7 days), with how
much of the window is actually covered. Gaps are shown as gaps. No uptime figure is invented for
a time when nothing was observed.

History is stored under the layout's id and the application's id. If you change an id in the
layout file by hand, the history starts again.

## Integrations

An integration reads figures (storage used, running containers, devices online) from another
system and shows them in the infrastructure strip or on a card. They are added under
**Settings > Monitoring**.

- An integration contacts its system only after the owner approved the destination, like a
  check.
- Its key or token is stored encrypted and sent only to that destination.
- A figure the system did not report is shown as a dash. It is never shown as zero and never
  estimated. When a poll fails, no figures from it are shown.
- "This server" reads the processor load, memory and uptime of the machine FOCUS Home runs on. In
  a container these describe what the container can see, which is not always the whole NAS.
- **TrueNAS and UniFi are experimental.** They were written from the vendors' published
  interfaces and tested against made-up answers only. Nobody has yet confirmed them on real
  hardware for this release. Portainer, Prometheus and the JSON integration are also tested
  against made-up answers only. The exact versions, the least access to grant, and a test you can
  run yourself against your own system are in [COMPATIBILITY.md](COMPATIBILITY.md).

Writing your own integration: [INTEGRATIONS.md](INTEGRATIONS.md).

## When monitoring itself has a problem

The part of FOCUS Home that runs the checks keeps a heartbeat. If it stops, the dashboard shows
**one** monitoring problem, and results that are now too old read **Stale**. It does not show
every service as down: a problem inside FOCUS Home is not an outage of your services.

The same holds for a check that could not be run at all (an error inside FOCUS Home): it counts
as a missing result, not as a failure.

The diagnostics report shows the time of the last heartbeat ("last tick"), how many results are
stored, and recent errors. See [TROUBLESHOOTING.md](TROUBLESHOOTING.md#the-diagnostics-report).

## After an upgrade from 0.1.0

Every check that was on is still on but waits: **Not monitored – needs approval**. You are shown
the exact list of destinations and approve what you want. Until then nothing is contacted.
Checks that used "Accept a self-signed certificate" additionally wait for you to confirm the
certificate. Checks that existed before keep accepting a sign-in answer (401, 403) as healthy;
new ones do not. Details: [UPGRADE.md](UPGRADE.md#coming-from-010-what-changes).

## What was tested

- The state rules, with a clock the tests control: start, warning, down, recovery, stale, a
  stopped scheduler, outage de-duplication, retention, and the counts
  (`tests/health-*.test.ts`).
- That saving, importing and upgrading contact nothing, and that only approved destinations are
  ever contacted (`tests/monitoring*.test.ts`, with every connection watched).
- The outbound rules (`tests/outbound-*.test.ts`).
- Integrations: against recorded, made-up answers only (`tests/integrations-*.test.ts`).

Not tested: any real NAS, router or other device.
