# Getting help

FOCUS Home is maintained by volunteers. Nobody is on call, and there is no paid support.

## Before you ask

1. Look for your message in [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md).
2. Cannot sign in, or the page says it needs repair? [docs/RECOVERY.md](docs/RECOVERY.md).
3. Make a diagnostics report: `docker exec <container> focus-admin diagnostics`.

## Where to ask

- **A question, or something that does not work:** open an issue in the
  [issue tracker](https://github.com/VRAISON/focus-home/issues)
  and choose "Bug report". The form asks for what is needed.
- **An idea:** choose "Feature request".
- **A security problem:** do not open an issue. Follow [SECURITY.md](SECURITY.md).

## What to include

- The version (`focus-admin version`) and how you run it (Docker Compose, TrueNAS, without Docker).
- What you did, what you expected, and what happened, with the exact message.
- The diagnostics report **without** private details. Read it before you post it.

## What never to post

A password, a setup code, an assistant credential, an integration key or token, the file
`secrets.key`, a backup file, your database, or a diagnostics report made with `--show-private`.
If you posted one by mistake, change it first and then tell us.

## Help with your own devices

TrueNAS and UniFi support is experimental and was tested against made-up answers only. If you run
the smoke test in [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md) against your own device, its
output (without `--show-values`), the model and the version are the most useful report you can
send.
