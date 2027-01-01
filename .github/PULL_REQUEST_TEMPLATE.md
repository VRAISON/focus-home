<!-- Thank you. Please read CONTRIBUTING.md first. Keep this short and honest. -->

## What this changes

<!-- One or two sentences, as a user or operator would notice it. -->

## Why

<!-- The problem. Link the issue if there is one. -->

## How it was checked

<!-- Tick what you ran. Say so if you could not run something. -->

- [ ] `npm run check` (format, lint, types, tests)
- [ ] Browser tests for the screens I touched (`npx playwright test --project=chromium-desktop ...`)
- [ ] `node scripts/gen-config-docs.mjs --check` (if a setting changed)
- [ ] `node scripts/check-doc-links.mjs` (if a document changed)
- [ ] `npm run legal:check` (if a dependency, icon, font or logo changed)
- [ ] `npm run privacy`

Not run, and why:

## Checklist

- [ ] Every commit has a `Signed-off-by:` line (`git commit -s`).
- [ ] No new route is reachable without a sign-in, or the reason is explained above.
- [ ] Nothing new makes the server contact another machine outside `server/outbound/`, and nothing is contacted without the owner's approval.
- [ ] A missing value is shown as missing, not as zero or as healthy.
- [ ] No secret, real host name, address, personal name or screenshot of a real installation is in the change.
- [ ] Database change: a new numbered step, no edit to an old one, and a test that upgrades the 0.1.0 fixture.
- [ ] Documents and `CHANGELOG.md` ("Unreleased") are updated for anything a user would notice.
- [ ] Anything tested only against made-up answers, or not tested, is said so in the documents.

## For the reviewer

<!-- Anything risky, anything you are unsure about, anything left for later. -->
