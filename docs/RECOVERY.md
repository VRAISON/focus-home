# Recovery

What to do when you cannot get in, or when FOCUS Home will not show the dashboard.

Every repair on this page is done **on the machine that runs FOCUS Home**, with the
`focus-admin` command. None of it can be done from a browser. That is deliberate: it means nobody
on your network, and nobody on the internet, can reset the password or take the installation
over. Whoever can run commands on the machine is trusted; nobody else is.

With Docker, `focus-admin <command>` is run as:

```sh
docker exec -it <container> focus-admin <command>
```

(`docker ps` lists container names.) Without Docker it is `node dist/server/cli.js <command>` in
the FOCUS Home folder, with `FOCUS_DATA_DIR` set as for the server.

- [You forgot the owner password](#you-forgot-the-owner-password)
- [A household member forgot theirs](#a-household-member-forgot-theirs)
- [You lost the setup code](#you-lost-the-setup-code)
- ["Too many attempts"](#too-many-attempts)
- ["Signing in needs a secure connection"](#signing-in-needs-a-secure-connection)
- [The "recovery needed" screen](#the-recovery-needed-screen)
- [The secrets key is missing](#the-secrets-key-is-missing)
- [The server does not start](#the-server-does-not-start)

## You forgot the owner password

```sh
docker exec -it <container> focus-admin reset-owner
```

It asks for a new password twice (at least 10 characters; it is not shown as you type). Then:

- the owner's password is the new one;
- **every** sign-in ends, on every device, household members included;
- every "too many attempts" lock is forgotten;
- layouts, settings, household accounts and history are not touched;
- the event is written to the security log (**Settings > Security**).

It works while the server is running. No restart is needed, unless the server was showing the
"recovery needed" screen.

The password is never given on the command line, where other users of the machine could see it.
For a script, pipe it in on standard input (use `-i` instead of `-it`):

```sh
docker exec -i <container> focus-admin reset-owner < /path/to/file-with-the-new-password
```

There is no other way to reset the owner password. In particular the `FOCUS_ADMIN_PASSWORD`
variable of version 0.1.0 no longer does anything.

## A household member forgot theirs

The owner opens **Settings > Household access**, picks the person, and either sets a temporary
password or makes a one-time sign-in code. The code works once and for 24 hours. At their next
sign-in the person must choose a password of their own before anything else.

## You lost the setup code

The setup code exists only while the installation has no owner.

```sh
docker exec <container> focus-admin setup-token
```

prints the current code. If it has expired, the same command makes and prints a new one.
`focus-admin setup-token --new` replaces the code at once; the old one stops working.

If the command answers **"This FOCUS Home already has an owner, so there is no setup code"**,
setup was completed earlier. If that was you, sign in. If you do not know the password, use
`reset-owner` above.

## "Too many attempts"

Wrong passwords and wrong codes are slowed down so that they cannot be guessed.

| What happened | What the server does |
| --- | --- |
| 5 wrong passwords for one account from one address | That address is locked out of that account for 1 minute. Each further mistake doubles the wait, up to 15 minutes. |
| 20 wrong passwords from one address, for any accounts | That address is locked the same way. |
| 10 wrong passwords for one account within 15 minutes, from anywhere | Every attempt on that account is made to wait a little (half a second, up to four seconds). Nobody is refused by this rule. |
| 5 wrong setup codes from one address | 1 minute, doubling up to 1 hour. |
| 5 wrong "current password" entries when changing a password | 1 minute, doubling up to 15 minutes. |
| More than 30 sign-in requests a minute from one address (10 for setup and for changing a password) | "Too many requests" until the minute has passed. |

The lock is on the pair "account and address", not on the account alone. Somebody else on the
network who keeps guessing wrong cannot keep you out from your own device.

To get out:

- **Wait.** The message says how long. A correct sign-in afterwards clears the count.
- **Or reset on the server.** `focus-admin reset-owner` clears every lock at once (and sets a new
  owner password).
- **Or restart the container.** The counts are kept in memory only.

If everyone in the house shares one lock, your reverse proxy is hiding their addresses. Set
`FOCUS_TRUSTED_PROXIES` ([INSTALL.md](INSTALL.md#https-with-a-reverse-proxy)).

## "Signing in needs a secure connection"

You opened the page over plain `http://`. Sign-in is off there by default, so that the password
and the sign-in cookie never travel unencrypted. This is the first thing people meet after
upgrading from 0.1.0.

- Open FOCUS Home through its `https://` address; or
- if you only use it at home without https, set `FOCUS_INSECURE_LOCAL=1` on the container and
  restart it. Read the risk first: [INSTALL.md](INSTALL.md#plain-http-on-a-home-network).

## The "recovery needed" screen

The page shows **FOCUS Home needs repair on the server**, with a short list of steps, and nothing
else: no dashboard, no sign-in, no setup. The server log says `FOCUS Home is locked: recovery is
needed.`

This happens when the data folder says the installation has an owner (the file `claimed` is
there) but the database cannot confirm who that is. FOCUS Home then refuses to offer first-time
setup again. Otherwise anyone who could delete or damage the database, or who opened the page at
the wrong moment, could make themselves the owner.

Nothing has been reset or deleted. The screen tells you which of three cases it is.

### "…its database is missing"

The file `focus-home.db` is not in the data folder. Usual causes: the volume is not mounted, or
the container points at a new, empty folder.

1. Check the mount first. If the real data folder is simply not attached, fix that and restart.
2. Otherwise restore your latest backup into an empty folder and start on it
   ([BACKUP.md](BACKUP.md#restore)).
3. If you have no backup and want to start again from nothing: delete the file `claimed` in the
   data folder and restart. Setup opens with a new setup code. You lose nothing that was not
   already lost.

### "…its database cannot be read"

The file is there but damaged.

1. Restore your latest backup into an empty folder and start on it.
2. Or use the newest copy in the `snapshots` folder of the data folder: stop the container, copy
   the whole data folder aside, replace `focus-home.db` with the snapshot (delete the `-wal` and
   `-shm` files beside it) and start again. A snapshot is the database as it was just before the
   last upgrade, so changes since then are gone.

### "…its database holds no owner account"

The database opens but has no owner in it.

1. `docker exec -it <container> focus-admin reset-owner` creates the owner with a new password.
2. Restart the container.

Or restore a backup, as above.

After any of these, press **Check again** on the page, or reload it.

## The secrets key is missing

An integration shows one of these instead of figures:

| Message | Meaning | What to do |
| --- | --- | --- |
| "The secrets key is missing…" | `secrets.key` is not in the data folder. Typical after restoring a backup made without the key. | Copy your saved `secrets.key` into the data folder. It is read at once; no restart. Or type the integration's key or token again and save. |
| "The secrets key in the data directory is not the one these secrets were saved with…" | A different key file is there. | Put the right file back, or type the secrets again. |
| "The stored secrets for this integration cannot be read…" | The stored value is damaged. | Type the secrets again. |

Only integration secrets are affected. Layouts, accounts, approvals and health checks do not use
this key. FOCUS Home never overwrites a key file that is there, and never replaces it with a new
one by itself.

If the file exists but is not a valid key, move it away (do not delete it until you are sure),
then type the secrets again; a new key is made with the first secret you save.

## The server does not start

The container exits, and its log begins with `FOCUS Home did not start.` followed by the reason.

| The log says | Do this |
| --- | --- |
| `FOCUS Home cannot start because of its settings:` and a list | Correct the variables named in the list. [CONFIGURATION.md](CONFIGURATION.md) |
| `This database was written by a newer FOCUS Home…` | Start the newer version again. [UPGRADE.md](UPGRADE.md#if-the-upgrade-fails) |
| `The database upgrade stopped at step…` | Start the version you used before and report the message. [UPGRADE.md](UPGRADE.md#if-the-upgrade-fails) |
| `Another FOCUS Home process is upgrading the database…` | Make sure only one container uses the data folder. |
| `The database file … cannot be read…` (and there is no `claimed` file) | Restore a backup, or use a snapshot as described above. |
| `The database file does not look like a FOCUS Home database…` | `FOCUS_DATA_DIR` or the volume points at the wrong folder. |
| "permission denied" on `/data` | The data folder must be writable by user id 1000. |

For anything else, make a diagnostics report: [TROUBLESHOOTING.md](TROUBLESHOOTING.md#the-diagnostics-report).

## What was tested

Automated tests (`tests/auth.test.ts`, `tests/auth-secrets.test.ts`, `tests/db-backup.test.ts`) cover:
the setup code working once, expiring and being replaced; two claims at the same moment giving
one owner; `reset-owner` changing the password, ending all sessions and clearing locks on a
running server; the three "recovery needed" cases never reopening setup; and the secrets key
being left alone when it is unreadable. `setup-token`, `reset-owner`, `backup`, `restore` and
`diagnostics` were also run by hand with the built command on a throwaway data folder.

The `docker exec` forms were not run for this release; the image carries the same program under
the name `focus-admin`.
