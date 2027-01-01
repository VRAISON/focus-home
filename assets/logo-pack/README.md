# Brand logo pack (optional)

Logos of well-known products and services, so that people recognise their own applications on the
dashboard. FOCUS Home works without this folder: an application without a logo shows a line icon or
its initials.

- `di/` full-colour logos, copied unchanged from [Dashboard Icons](https://github.com/homarr-labs/dashboard-icons) (Apache-2.0).
- `si/` single-colour marks, written from the [Simple Icons](https://github.com/simple-icons/simple-icons) package (CC0-1.0).
- `pack.json` the list of logos with origin, checksum and review status. Generated; do not edit.

The logos are trademarks of their owners. The licences above cover the drawings, not the marks. They
are included only to identify services; no endorsement is implied.

What a web build contains is set when building:

| `FOCUS_LOGO_PACK` | Result |
|---|---|
| `cleared` (default) | only logos whose review status is "cleared" |
| `full` | every logo in this folder |
| `none` | no logos |

The review record for every logo is in `docs/legal/ASSETS.md`. To refresh the pack or the review, see
the notes at the top of `scripts/gen-icons.mjs`.
