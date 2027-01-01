# FOCUS Home: plan and design system

## Plan

1. **Dashboard first.** Header, search, favorites, infrastructure overview and service groups,
   built against an example layout whose entries and figures are labelled as examples.
2. **Persistence.** SQLite for layouts, sign-in and integration settings; a YAML mirror for editing by hand.
3. **Administration.** Sign-in, edit mode with drag and drop, application editor, settings, import wizard.
4. **Monitoring.** Health checks and pluggable integrations, polled in the background and cached.
5. **Deployment.** One container, one data folder, no outside services.

## Principles

- **Launching is the job.** Everything above the fold is a launcher. Monitoring is a coloured dot
  and, if wanted, one strip of tiles.
- **Never invent a number.** A figure is live (from a health check or integration), example
  (only in a layout marked as an example, and labelled), or absent. Tiles with no source are not drawn.
- **Calm.** One accent colour. Status colours are reserved for status. Only the overall health
  indicator animates.
- **Plain words.** "Check that it is up", not "enable HTTP probe".

## Architecture

```
browser (React)  ──  /api  ──  Fastify server
  the page itself is kept                ├─ auth/         setup code, accounts, sessions, who may see what
  by a service worker;                   ├─ db/           SQLite (node:sqlite), numbered upgrades, backup
  nothing under /api is                  ├─ layout file   a YAML copy of every layout, re-read on change
  ever kept by it                        ├─ health/       state rules, scheduler, history (no network in it)
                                         ├─ monitoring/   joins health, approvals and the outbound client
                                         ├─ integrations/ providers that read figures from other systems
                                         ├─ assistant/    credentials, the assistant API, proposals
                                         └─ outbound/     the one place outbound requests are made

focus-admin (server/cli.ts)   the command for the machine: setup code, reset, backup, diagnostics
focus-mcp   (mcp/)            a separate program that speaks MCP to an assistant and HTTPS to /api
```

| Folder | Holds |
| --- | --- |
| `shared/` | Data model, defaults and the example layout, health vocabulary, search, link rules (used by both sides) |
| `server/` | API routes, access rules, storage, health, importers, integrations, the assistant API |
| `src/` | The interface: `components/`, state, `api.ts`, `styles.css` (tokens) |
| `mcp/` | `focus-mcp` |
| `assets/logo-pack/` | Brand logos, kept apart from what always ships; a build holds the set chosen with `FOCUS_LOGO_PACK` |

The rules the server keeps (who can see what, what it may contact, how secrets are stored) are in
[SECURITY-MODEL.md](SECURITY-MODEL.md). How health is decided is in [MONITORING.md](MONITORING.md).

## Design system

**Colour.** A theme is a hue and a chroma; a mode is a lightness scale. Every surface is
`oklch(lightness chroma hue)`, so the five themes and both modes share one set of rules.

| Theme    | Character         | Default accent |
| -------- | ----------------- | -------------- |
| Graphite | Neutral cool grey | `#8fa8ff`      |
| Midnight | Deep indigo       | `#9d8cff`      |
| Obsidian | Near black, warm  | `#e9b872`      |
| Arctic   | Blue grey         | `#6fd0f2`      |
| Forest   | Green grey        | `#63cf9b`      |

Tokens: `--bg`, `--panel`, `--surface` (1–3), `--line` (1–2), `--fg`, `--fg-2`, `--mute`, `--faint`,
`--accent`, and status `--ok` green, `--warn` amber, `--bad` red, `--idle` grey.

**Type.** Inter for text, Geist Mono for figures and addresses (both bundled). Sizes: 10.5 eyebrow,
11–11.5 secondary, 12.5–13 body, 15–17 headings, 32 clock.

**Shape and depth.** 14 px card radius, 10–12 px for controls, 18 px for dialogs. Panels are
translucent over a soft two-colour atmosphere or the user's wallpaper. Each card carries a faint
glow in its logo's own colour that brightens on hover.

**Status.** A 6–7 px dot: green online, amber slow or degraded, red offline, grey not monitored.
The same four words are used everywhere.

**Cards.** Compact (icon and name), Standard (icon, name, host or live figure, dot),
Detailed (adds description, status text, response time and history). Three sizes and three spacings.

**Motion.** 120–250 ms, ease-out. Honours the device's reduced-motion setting, with an override.

**Keyboard.** `⌘K`/`Ctrl K` or `/` search, arrows and Enter to launch, `⌘↵` new tab, `E` edit,
`,` settings, `F` focus mode, `Esc` closes whatever is open.
