# Browser tests

Playwright tests for FOCUS Home, in Chromium, Firefox and WebKit, at four window sizes
(mobile 390×844, tablet 820×1180, desktop 1440×900, ultrawide 2560×1080).

Everything runs on this machine. Each parallel worker starts its own server on `127.0.0.1` with a
brand-new data directory under the system temp folder, and removes it afterwards. Nothing reads or
writes the repository's `data/` folder. The browser cannot reach anything but that server: every
other request is stopped, written down, and fails the test. The server itself is started with a
guard that refuses any connection to another machine.

What the tests assume about the product (all of it lives in `support/app.ts`):

- **Nothing is shown without a sign-in.** A page opened without a session is the sign-in screen
  (`main[data-screen="sign-in"]`), not the dashboard. There is no visitor view of a layout.
- **A new installation is claimed with a setup code.** The server writes a one-time code to
  `<data>/setup-token`; the harness reads it from there, the way an operator reads it with
  `focus-admin setup-token`, and claims the server once per worker with a throwaway password.
  The setup screen, the three choices after it ("Start empty", "Explore the example", "Import") and
  the recovery screen are tested on servers a test starts for itself (`startFreshServer`).
- **The owner signs in once per worker.** The server limits sign-ins per minute, so the harness
  keeps one owner session and copies its cookie into each test's browser.
- **Settings has nine sections for the owner**: Appearance, Dashboard, Applications, Monitoring,
  Layouts, Household access, Assistant access, Diagnostics, Security (`SETTINGS_TABS`). A household
  member sees two: Appearance and Security.
- **Example data is labelled.** The product's own example layout carries a strip
  (`[data-example-banner]`) and its states say "Example, not a real state". Fixtures ask for it with
  `exampleData: true`.
- **Saving a link contacts nothing.** A check runs only after its destination is approved; the
  health tests approve the pretend services on this machine and nothing else.

## Run

```sh
npm run build                                   # the tests run the built server and interface
npx playwright install chromium firefox webkit  # once
npx playwright test                             # every engine and window size
npx playwright test --project=chromium-desktop  # one of them
npx playwright test search                      # one file
npx playwright show-report e2e/.report          # the last run, in a browser
```

Projects are named `<engine>-<window>`: `chromium-mobile`, `firefox-desktop`, `webkit-ultrawide` and so on.

Ports. Without any setting the run uses 18200 to 18239 for the shared servers and fixtures, 18400
to 18435 for servers single tests start, and 18456 to 18459 for the https fixture. To run beside
someone else in the same checkout, give the run 40 ports of its own:

```sh
FOCUS_E2E_PORT_FIRST=18500 npx playwright test   # uses 18500 to 18539 and nothing else
```

To test another build (a copy of the checkout built elsewhere, or a tag), point `FOCUS_E2E_ROOT` at
a checkout that has been built. The tests come from this checkout, the server and interface from
that one:

```sh
git worktree add "$TMPDIR/focus-v010" v0.1.0
(cd "$TMPDIR/focus-v010" && npm ci && npm run build)
FOCUS_E2E_ROOT="$TMPDIR/focus-v010" npx playwright test
git worktree remove --force "$TMPDIR/focus-v010"
```

(The v0.1.0 tag also needs the adapter and capture files from that time; see the note at the top of
`support/app.ts`.)

Traces and failure screenshots go to `e2e/.results/`, the report to `e2e/.report/`. Both are ignored
by Git. `--output=<dir>` and `PLAYWRIGHT_JSON_OUTPUT_FILE=<file>` move them, which two runs in one
checkout need.

### Skipped tests

Every skip states its reason in the test. They are of four kinds:

| Kind | Which | Why |
| --- | --- | --- |
| One window size only | "Phone sizes only", "A wheel is a desktop thing", "only where nothing can hover", "The narrow layout is covered by the mobile project" | The thing tested exists at that size only. |
| One engine only | offline copy (service worker), copying to the clipboard | Playwright can inspect a service worker and read the clipboard back in Chromium only. |
| Once per run | the harness check of the port plan | It does not depend on the browser or the window. |
| Pictures on request | `access-screens`, `assistant-screens`, `editing-screens` | They photograph screens and test no behaviour. `FOCUS_E2E_ACCESS_SHOTS=1 FOCUS_E2E_ASSISTANT_SHOTS=1 FOCUS_EDITING_SHOTS=1` switches them on (Chromium). |

## Where things are

| Path                            | What it is                                                                                                                                                                                                                                   |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `support/app.ts`                | **The adapter.** Everything the tests know about the product: how to start the server, claim ownership, sign in, seed a layout, and which words and selectors the interface uses. When the product changes, edit this file and nothing else. |
| `support/fixtures.ts`           | What every test imports: the per-worker server, the signed-in owner, the request blocker, the pinned date.                                                                                                                                   |
| `support/server.ts`, `ports.ts` | Starting and stopping a server; the port plan.                                                                                                                                                                                               |
| `support/network.ts`            | Stops and records browser requests that leave the test server.                                                                                                                                                                               |
| `support/no-egress.mjs`         | Loaded into the server under test; refuses connections to other machines.                                                                                                                                                                    |
| `fixtures/layouts.ts`           | Fictional layouts: `empty`, `small` (12 applications), `demo` (34), `large` (exactly 250 in 12 groups, long names and host names). All addresses end in `.home.example`.                                                                     |
| `fixtures/service-server.ts`    | Pretend home services that can be up, slow, failing, asking for a sign-in, down or hanging, and change on command.                                                                                                                           |
| `tests/`                        | The tests. `*-support.ts` files are helpers for one area; `*-screens.spec.ts` take pictures on request.                                                                                                                                      |
| `tests/a11y-sweep.spec.ts`      | axe on every screen and dialog in the dark and the light mode; every scan is written into the report.                                                                                                                                        |
| `tests/a11y-zoom-motion.spec.ts` | 200% zoom (half the window at twice the density) for the dashboard and Settings, reduced motion, and the health drawer with the keyboard alone.                                                                                              |
| `capture/`                      | Screenshot and measurement runs for the before/after comparison (not tests of behaviour).                                                                                                                                                    |
| `capture/docs.capture.ts`       | The seven pictures in `docs/images/` that the README shows.                                                                                                                                                                                  |
| `perf/measure.ts`               | Load time, bytes transferred and idle requests.                                                                                                                                                                                              |
| `perf/compare.ts`               | An older version and this checkout measured in turn on one machine: first usable launcher, bytes, idle requests, search. How to prepare the old version is at the top of the file. |
| `capture/run-summary.ts`        | Markdown tables from a test run's JSON report, for the release evidence. |
| `screenshots/before/`, `after/` | Pictures of v0.1.0 and of the release candidate (kept on disk, not in Git). `INDEX.md` lists them.                                                                                                                                            |
| `audit/before/`, `after/`       | The numbers behind `BASELINE-FINDINGS.md`, and the same measurements of the release candidate.                                                                                                                                               |

## Writing a test

```ts
import { expect, test } from '../support/fixtures.ts'

test.use({ layout: 'large' }) // 'small' by default; or 'empty', 'demo', 'built-in', or a layout object

test('…', async ({ page, app, network, services }) => {
  await app.openDashboard(page)
  await expect(app.ui.launcher(page, 'Film Library Read Only')).toBeVisible()
})
```

- `role`: `'owner'` (signed in before the test starts, the default) or `'visitor'` (no session: the page
  is the sign-in screen).
- `layout`: what the server shows when the test starts. `useLayouts(...)` replaces it mid-test.
- `network.expectAttempt(url)`: say that following a link is expected. The request is still stopped; the
  address is kept in `network.navigations()`.
- `services`: pretend services for health tests. `services.url('films')` gives an address on `127.0.0.1`;
  `services.set('films', 'down')` changes how it behaves; `services.seen('films')` lists the requests it got.
  Call `network.allowOrigin(services.origin)` if the page itself should be able to reach it.
- `consoleProblems`: errors the page logged or threw.
- The page sees Friday 15 January 2027, 9:41 in the morning, UTC. Timers and animations run normally.
  Use `test.use({ clockMode: 'controlled' })` to move time with `page.clock`. With that mode, load the
  page only once per test: Playwright's clock also drives animations, and after a second page load the
  product's closing animations never finish (a closed dialog stays on screen). `clockMode: 'real'` leaves
  the clock alone.
- Numbers that come from the machine running the tests (processor load, uptime) are replaced with fixed
  ones. `test.use({ frozenLiveData: false })` shows the real ones.
- The product's service worker is blocked, because it would answer requests out of the blocker's reach.
  Offline behaviour needs tests of its own that switch it on deliberately.

## Screenshots and measurements

```sh
# The release candidate ("after"): every window size in Chromium, one desktop pass in Firefox and WebKit
FOCUS_E2E_CAPTURE=after npx playwright test
npx tsx e2e/capture/index-screenshots.ts after "FOCUS Home 0.2.0-rc.1"
npx tsx e2e/capture/audit-summary.ts after           # Markdown tables on standard output

# The pictures in the documentation: docs/images/*.png, Chromium, 1440 wide, dark
FOCUS_E2E_CAPTURE=docs npx playwright test
node scripts/privacy-scan.mjs && node scripts/check-doc-links.mjs

# Load time, bytes, idle requests, and what the server sends with and without compression
npx tsx e2e/perf/measure.ts --label 0.2.0-rc.1
npx tsx e2e/perf/measure.ts --label 0.2.0-rc.1-cpu4 --cpu 4 --idle 0

# Tables for the release evidence from a test run: counts per project, every skip reason,
# the accessibility sweep, the zoom windows and the search timings
npx tsx e2e/capture/run-summary.ts                   # reads e2e/.results/report.json
```

Load times move with how busy the machine is. To compare with an older version, build that version
into a folder of its own and measure both minutes apart (`--root <folder>`), instead of comparing
with numbers recorded on another day.

With `FOCUS_E2E_CAPTURE` set, the same command runs the files in `capture/` instead of the tests.
`before` and `after` run the screen and measurement files; `docs` runs only `docs.capture.ts`.

The documentation pictures are made from made-up data only: the product's own example layout, the
fixtures here (owner "Robin", addresses under `home.example`) and pretend services on this machine.
The setup code is never typed into a picture, and one-time codes and assistant credentials are blanked
before the shot. Build with the default logo pack (`FOCUS_LOGO_PACK` unset) before taking them, look
at each one afterwards, and run the privacy scan.

The "before" set was taken from the v0.1.0 tag with the capture files of that time
(`git show 344b49b:e2e/capture/`). v0.1.0 had no setup code, showed the dashboard without a sign-in
and signed people in with a dialog, so a few of its pictures have no counterpart now
(`visitor-dashboard`, `empty-layout-visitor`) and some new ones have no "before" (`setup`,
`welcome-choices`, `recovery`, the health drawer, three more Settings sections).

## What this does and does not prove

These are browser engines driven on a desktop computer. "Mobile" and "tablet" are window sizes with
touch switched on, not a phone or a tablet, and WebKit here is not Safari on a real iPhone, iPad or Mac.
Performance numbers come from one machine with the server on the same machine; compare them only with
numbers taken the same way.

The server guard patches Node's TCP connections and name lookups. It does not cover raw UDP sockets or
the low-level resolver (`dns.resolve*`), which the server does not use today.
