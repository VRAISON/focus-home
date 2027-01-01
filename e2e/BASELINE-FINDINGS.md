# Baseline findings: the interface of v0.1.0

What the interface of FOCUS Home v0.1.0 (tag `v0.1.0`, commit 8469de1) gets wrong, measured against
section 4 of the specification, before any release-candidate change. Private working document.

- Pictures: `e2e/screenshots/before/` (306, listed in its `INDEX.md`).
- Numbers: `e2e/audit/before/<engine>-<window>/*.json`, summarised by `npx tsx e2e/capture/audit-summary.ts before`.
- Performance: `e2e/perf/results/v0.1.0.json` and `v0.1.0-cpu4.json`.
- How to repeat all of it: `e2e/README.md`. Run the same commands with `after` to compare.

Taken on 31 December 2026 with Playwright 1.66 (Chromium, Firefox and WebKit builds it ships) on macOS
arm64. These are browser engines on a desktop computer: "mobile" and "tablet" are window sizes with touch
switched on, and WebKit is not Safari on a real device. Anything marked _engine only_ should be looked at
once on real hardware before it is called fixed or broken.

## The ten that matter most

| #   | Finding                                                                                                                                                                                                                                                                                                                                       | Where it shows                                | Evidence                                                                                                                             |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | **Settings is unusable on a phone.** The panel keeps its two-column rows at 390px: help text is squeezed into a column one word wide, the theme names overlap, and the "Compact / Standard / Detailed" and accent controls run off the right edge with no way to reach them.                                                                  | mobile                                        | `chromium/mobile/settings-appearance.png`; at 200% zoom on a tablet-sized window 12 elements pass the panel edge                     |
| 2   | **No dialog holds or returns keyboard focus.** Settings does not move focus in at all and has no name for a screen reader. Add application, Import and Sign-in move focus in, but Tab walks out into the page behind, which is not made inert. After closing, focus is dropped to the top of the page every time.                             | every engine and size                         | table "Dialogs" below                                                                                                                |
| 3   | **Secondary text is too faint.** Measured from the rendered page, the faintest text is 2.4:1 to 3.0:1 where 4.5:1 is the minimum: response times under favourites, the count beside group names, the search placeholder, the footer. The date under the greeting is 3.65:1 on desktop. The primary button ("Add", "Add 4 to Demo") is 2.05:1. | every engine, dark and light, all five themes | table "Contrast" below                                                                                                               |
| 4   | **Status is colour alone.** In the standard and compact card styles, 71 of 72 status dots have no text or name beside them; the only words are in a mouse tooltip. Grey ("not monitored") is explained nowhere on the page.                                                                                                                   | every size                                    | `layout-example.json` → `statusDots`                                                                                                 |
| 5   | **Rows stop short on wide screens.** At 2560px the favourites row ends at 66% of the content width and the second infrastructure row holds 3 tiles where the first holds 11. At 1440px it is 81%, and 9 + 5. Favourite tiles are a fixed 104px whatever the width.                                                                            | desktop, ultrawide                            | `chromium/ultrawide/dashboard.png`; `layout-example.json`                                                                            |
| 6   | **Metric labels are cut off.** "GPU m…" and "Tempe…" in the compute tile at every width; with live data "MEMO…" and "UPTI…" because the source name ("This server", itself cut to "This ser…") shares the line.                                                                                                                               | every size                                    | `chromium/ultrawide/large-250.png`, `infrastructure-strip.png`                                                                       |
| 7   | **Long names cannot be read.** Names and addresses are cut with an ellipsis and the full text exists only as a mouse tooltip: keyboard focus does not reveal it, and touch has no way at all. With the 250-application fixture, 491 to 498 labels of about 500 are cut at every width above a phone.                                          | every size                                    | `layout-large-250.json` → `cutOff`; `keyboard.json` → `focusOnLongName`                                                              |
| 8   | **On touch screens the card buttons sit on top of the name.** The favourite star and "more" buttons are always shown on touch devices, over the right-hand end of the name and address.                                                                                                                                                       | mobile, tablet                                | `chromium/tablet/dashboard.png`                                                                                                      |
| 9   | **The overall status is hidden below 1024px.** The status pill is removed on phones and tablets, so there is no "4 need attention" anywhere. Where it is shown, it scrolls to the infrastructure strip instead of opening a list of what is wrong.                                                                                            | mobile, tablet                                | `chromium/mobile/dashboard.png`; `Header.tsx` (`hidden lg:flex`)                                                                     |
| 10  | **Panels are see-through in Firefox and WebKit.** Dialogs, Settings and menus are 86% opaque and rely on a blur behind them. In the Firefox and WebKit builds the blur is not drawn, so the page behind shows through the text. The search results do the same in Chromium. _Engine only._                                                    | firefox, webkit (search: all)                 | `webkit/desktop/add-application-more-options.png`, `firefox/desktop/settings-appearance.png`, `chromium/desktop/search-no-match.png` |

## Also found

**Favourites and infrastructure**

- A dashed tile reading "9 more tiles available. Connect an integration." is always part of the strip for the owner. (`chromium/ultrawide/large-250.png`)
- With 15 favourites the row is wider than the page at 1440px (122% of the content width) and scrolls sideways behind a fade, with no visible scroll affordance and no keyboard hint. On a phone the example layout's 10 favourites are 311% of the width.
- Long favourite names grow the whole row: the tallest name (five lines) sets the height of every tile. (`large-250-favourites-row.png`)
- With nothing monitored the pill reads "No checks yet" and the Services tile "no checks", which is honest; but the summary is computed in the browser from whatever statuses it has.

**Tiles**

- In light mode, white or near-white logos disappear on the near-white tile (the GitHub and Apple marks in the example layout). (`webkit/desktop/mode-light.png`)
- In light mode the "Demo" chip is 2.8:1 (axe: `color-contrast`, 4 elements).
- Touch targets: 132 of 202 interactive elements on the phone-sized dashboard are smaller than 44px in one direction, 11 are smaller than 24px. The worst: group headings (collapse buttons) 15px tall; the star and "more" buttons 24×24; header buttons 30px. Application rows themselves are 46px tall and pass.
- The compact card style is the most readable for long names (two lines, no ellipsis), but it shows no address at all.

**Add application**

- Name and address come first, and an icon is suggested, which is good. But "Check that it is up" is **on** by default, so saving a link starts contacting it. There is no summary of what will be contacted, no duplicate warning, and no live preview of the tile beyond the icon.
- The dialog is a centred box on a phone, not a sheet; its action bar stays visible. The icon grid is 400+ buttons that Tab has to walk through one by one.
- No unsaved-changes check: Escape or a click outside discards what was typed.
- In edit mode every card is a `role="button"` wrapper around another button: 59 `nested-interactive` and 59 `target-size` findings from axe in the example layout.

**Search and editing**

- Cmd/Ctrl+K, arrows, Enter and Escape work (covered by `tests/search.spec.ts`). "/" also opens search.
- "Search the web for …" is offered by default as the last result, and it is the **only** result when nothing matches, already selected: Enter sends what was typed to a public search engine. (`search-no-match.png`)
- The context menu closes on any scroll, including the scroll that brings the card into view (this made the capture flaky until the harness waited for scrolling to end). From the code, it does not take focus when it opens and has no arrow-key handling; not measured.
- Cards can be dragged with the keyboard through the drag library's own support (Space, then arrows), but nothing on screen says so and it was not exercised here; category order has arrow buttons. There is no undo for a move.
- No skip link. The first Tab stops are the status pill, focus mode, edit, settings, then search.
- In WebKit, Tab skips links and buttons unless "Press Tab to highlight each item" is on (Safari's default), so the launchers are not reachable by Tab there at all; only search is. Worth an explicit note in the documentation. _Engine only._

**First five minutes**

- A fresh start shows the example layout to everyone, with an empty "Home" layout beside it. The empty layout offers "Import services" and "Add by hand".
- The import wizard's review step works and marks repeats. Imported entries get the default group "External Services" for every line of a plain list.
- Anyone who opens the page first can set the administrator password (`sign-in.png` shows "Set the administrator password" to a visitor on a fresh server). Already a known release blocker.

**Zoom, motion, engines**

- 200% zoom (window at half width): no sideways scroll at desktop or tablet sizes; cut-off labels rise from 9 to 53 on the tablet-sized window. On a phone-sized window at 200% the page scrolls sideways and the greeting is cut. (`zoom-200-dashboard.png`)
- Reduced motion: style-sheet transitions are switched off correctly, and the pulsing dot stops. Panels moved by script are not: Settings still slides for 140 to 260 ms.
- Focus mode's whole screen is one button named "Leave focus mode" whose visible text is the time and date (axe: `label-content-name-mismatch`).
- Nothing else is broken in Firefox or WebKit: all 159 browser tests pass across the three engines, with no console errors and no requests outside the server.

**Performance** (see the numbers at the end)

- The interface is sent uncompressed: 576 KB for the page, scripts and styles, where gzip would make the scripts and styles about 198 KB.
- The example layout needs 57 requests to load, 47 of them images (one per logo shown).
- An idle, visible page asks for `/api/status` and `/api/metrics` every 15 seconds (8 requests a minute), whether or not anything is monitored.

## Accessibility scan (axe)

WCAG 2.0 to 2.2, levels A and AA, on 26 screens per engine and window size. Elements found, added up over every screen:

| Rule                                  | Impact       | chromium mobile | chromium tablet | chromium desktop | chromium ultrawide | firefox desktop | webkit desktop | Screens |
| ------------------------------------- | ------------ | --------------- | --------------- | ---------------- | ------------------ | --------------- | -------------- | ------- |
| `color-contrast`: could not be judged | needs review | 5031            | 4827            | 4767             | 4658               | 4767            | 4767           | 26      |
| `target-size` (24px minimum)          | serious      | 127             | 118             | 118              | 118                | 118             | 118            | 2       |
| `nested-interactive`                  | serious      | 118             | 118             | 118              | 118                | 118             | 118            | 2       |
| `color-contrast`                      | serious      | 16              | 16              | 19               | 22                 | 19              | 19             | 7       |
| `label-content-name-mismatch`         | serious      | 1               | 1               | 1                | 1                  | 1               | 1              | 1       |

Read the first row before the rest: almost all text sits on gradients, blur or see-through panels, and axe
cannot measure contrast there, so it reports "needs review" rather than pass or fail. **Zero contrast
findings on the dashboard does not mean the dashboard passes.** The next table measures it directly.

Where the counted findings are: edit mode and the add-application dialog over it (118 each, all from the
draggable cards), the primary button wherever one is shown (2.05:1), the empty layout and the large layout
(6 each: the 9.5px source label on infrastructure tiles, 2.65:1), light mode (4), focus mode (1).

## Contrast of secondary text

Text colour as the browser computed it against the colour that fills most of the area behind it in a
screenshot. Lowest ratio across the five themes. WCAG AA asks for 4.5:1 at these sizes.

| Text                              | Size / weight | desktop dark | desktop light | mobile dark | mobile light |
| --------------------------------- | ------------- | ------------ | ------------- | ----------- | ------------ |
| address under an application name | 11px / 400    | 4.78:1       | 5.38:1        | 4.78:1      | 5.38:1       |
| label of an infrastructure tile   | 10.5px / 600  | 4.66:1       | 5.34:1        | 4.78:1      | 5.38:1       |
| date under the greeting           | 12px / 400    | **3.65:1**   | **4.45:1**    | 5.09:1      | 5.05:1       |
| response time under a favourite   | 10px / 400    | **2.39:1**   | **2.97:1**    | **2.51:1**  | **2.98:1**   |
| count beside a group name         | 10.5px / 400  | **2.78:1**   | **2.85:1**    | **2.78:1**  | **2.85:1**   |
| search placeholder                | 13px / 400    | **2.61:1**   | **3.04:1**    | **2.54:1**  | **3.04:1**   |
| footer (version, layout name)     | 11px / 400    | **2.78:1**   | **2.85:1**    | **2.78:1**  | **2.85:1**   |

Firefox and WebKit agree with Chromium to within 0.1. The pattern is simple: text in the "mute" colour
passes narrowly, text in the "faint" colour fails everywhere.

## Dialogs

Opened from the keyboard. The same in all three engines and at every size.

| Dialog          | Focus moves in | Tab from the last control stays inside | Shift+Tab from the first stays inside | Page behind is inert | Has a name | Escape closes | Focus returns to the opener                      |
| --------------- | -------------- | -------------------------------------- | ------------------------------------- | -------------------- | ---------- | ------------- | ------------------------------------------------ |
| Settings        | no             | no                                     | no                                    | no                   | no         | yes           | no (nothing has focus)                           |
| Add application | yes            | no                                     | no                                    | no                   | yes        | yes           | no (nothing has focus)                           |
| Import          | no             | no                                     | no                                    | no                   | yes        | yes           | no (its opener is inside Settings, which closes) |
| Sign-in         | yes            | no                                     | no                                    | no                   | yes        | yes           | no (nothing has focus)                           |

## Layout measurements

Example layout (59 applications, 10 favourites):

| Window         | Content width    | Favourites row ends at  | Infrastructure tiles per row  | Cut-off labels | Targets under 44px | Under 24px |
| -------------- | ---------------- | ----------------------- | ----------------------------- | -------------- | ------------------ | ---------- |
| mobile 390     | 358px            | scrolls sideways (311%) | 2 + 2 + 2 + 2 + 2 + 2 + 1 + 1 | 2              | 132 of 202         | 11         |
| tablet 820     | 772px            | scrolls sideways (144%) | 5 + 5 + 4                     | 51             | 132 of 202         | 11         |
| desktop 1440   | 1376px           | 81% of the width        | 9 + 5                         | 9              | 133 of 203         | 11         |
| ultrawide 2560 | 1696px (centred) | 66% of the width        | 11 + 3                        | 23             | 133 of 203         | 11         |

Large layout (250 applications, 15 favourites): no sideways page scroll at any size; 317 cut-off labels on
the phone-sized window and 491 to 498 at the other three; 516 of 783 targets under 44px. The tablet count
is high in both layouts because cards are at their narrowest there (four columns in 772px).

Examples at desktop width: "GPU memory" (43px shown, 63px needed), "Temperature" (43 / 60),
"Development Environments" (136 / 163), "nas.home.example/ui/sharing" (136 / 152); in the large layout
"film-library-read-only.media-library-and-streaming-services.home.example:9678" (137 / 420).

## Performance of v0.1.0

`npx tsx e2e/perf/measure.ts`: Chromium, headless, window 1440×900, server and browser on the same
machine (Apple silicon, macOS) over `127.0.0.1`, no network throttling, cold cache for every load, signed in
as the owner, median of 5 loads. "First interactive launcher" is the time from the start of navigation until
the first application link is on screen and is what a click at its centre would hit.

| Layout                           | First interactive launcher | Same, processor slowed 4× | Requests to load | Bytes transferred | Of which page, scripts and styles | Requests while idle for 60 s           |
| -------------------------------- | -------------------------- | ------------------------- | ---------------- | ----------------- | --------------------------------- | -------------------------------------- |
| Example layout (59 applications) | 70 ms (67 to 73)           | 244 ms (240 to 248)       | 57               | 926.8 KB          | 576.3 KB                          | 8: 4× `/api/status`, 4× `/api/metrics` |
| Large fixture (250 applications) | 98 ms (94 to 103)          | 403 ms (370 to 415)       | 11               | 826.4 KB          | 576.3 KB                          | 8: 4× `/api/status`, 4× `/api/metrics` |

Built interface on disk: 346 files, 3022 KB, of which scripts and styles 627.7 KB (198.2 KB if gzipped).
Nothing is compressed on the way to the browser. No request left the server's own address in any run, and
the server made no attempt to reach another machine.

These numbers say the launcher is fast on a fast machine. Use them as a floor for the release candidate:
the same script on the same machine should not come out slower.

## Notes on method

- Contrast: sampled seven kinds of text in both modes and all five themes. Not every piece of text.
- Cut-off labels: elements whose text is wider than their box with an ellipsis, or taller than a line limit.
- Touch targets: every visible link, button, field and switch, by its own box. WCAG 2.2 AA asks for 24px;
  44px is the comfortable size the specification aims at.
- 200% zoom: measured by halving the window width, which gives the page the same room as zooming to 200%.
- Dialog focus: focus is placed on the last (then first) control and Tab (then Shift+Tab) is pressed once.
- One correction to the harness along the way: pinning the clock with Playwright's own clock froze the
  product's closing animations after a second page load and made dialogs look as if Escape did not close
  them. The harness now pins only the date. Every number above was taken after that fix.
