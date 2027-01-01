# Backup and restore

- [A private backup is not a share file](#a-private-backup-is-not-a-share-file)
- [Make a backup](#make-a-backup)
- [The secrets key](#the-secrets-key)
- [Restore](#restore)
- [A suggested schedule](#a-suggested-schedule)
- [Test a restore](#test-a-restore)
- [What was tested](#what-was-tested)

## A private backup is not a share file

FOCUS Home can write three kinds of file. Only the first is a backup.

| | Private backup | Layout export | Share file |
| --- | --- | --- | --- |
| Made with | `focus-admin backup` on the server | **Settings > Layouts**, "Export everything" | **Settings > Layouts**, sharing a layout |
| For | You, to rebuild the installation | You, to read or edit layouts as text | Anyone you hand it to |
| Holds | Everything: the database (accounts, password hashes, approvals, integrations with their encrypted secrets, health history, security log), the layout file, uploaded pictures, your own certificate authorities | Every layout with its addresses and check settings. No accounts, no secrets, no pictures, no approvals | One layout's groups, order and look, and for each application its name, bundled icon, tags and description. Addresses only if you ask, and then without sign-in details |
| Never holds | The one-time setup code. The secrets key, unless you ask | Passwords, keys | Check destinations, pins, integrations, uploaded pictures, the wallpaper, the weather position, internal ids, hidden applications, accounts, credentials, who made it |
| Treat as | **Secret** | Private (it lists your services) | Publishable; read the preview first |

<!-- verify wording after wave 3: the names of the export and share buttons under Settings > Layouts -->

A share file comes in two kinds: a **layout** (with the applications' names) and a **recipe**
(the arrangement with named slots such as "Media server", which the person who receives it maps
to their own applications). Taking one in always creates a new layout, switches no check on and
contacts nothing. Examples are in [config/examples/recipes](../config/examples/recipes).

The rest of this page is about the private backup.

## Make a backup

```sh
docker exec <container> focus-admin backup /data/focus-backup-2027-01-15.tar.gz
docker cp <container>:/data/focus-backup-2027-01-15.tar.gz /somewhere/safe/
docker exec <container> rm /data/focus-backup-2027-01-15.tar.gz
```

Without Docker: `node dist/server/cli.js backup <file>`, with `FOCUS_DATA_DIR` set as for the
server.

- It is safe while the server is running. The database is copied with SQLite's own consistent
  copy (`VACUUM INTO`), and the copy is checked before it goes into the archive.
- The file is created readable only by the user that made it. It is never overwritten: choose a
  new name each time.
- The command tells you how many files it wrote and whether the secrets key is inside.

Inside the archive:

| File | |
| --- | --- |
| `focus-home.db` | The database. |
| `focus.yaml` | The layout file, when there is one. |
| `icons/…` | Uploaded icons and wallpapers. |
| `ca/…` | Your own certificate authorities (public certificates). |
| `claimed` | The marker that says the installation has an owner, so a restored copy never offers first-time setup. |
| `secrets.key` | Only with `--include-key`. |
| `manifest.json` | Version, schema, time, and the size and SHA-256 of every file. |

Not in the archive: the pre-upgrade snapshots, the setup code, and logs.

**Do not back up by copying `focus-home.db` while the server runs.** Recent changes live in the
`-wal` file beside it, and a copy taken at the wrong moment can be incomplete. If your only
backup tool copies folders (a NAS snapshot, a replication task), that is fine as a second line of
defence: a filesystem snapshot is taken at one instant, and SQLite recovers from it like from a
power cut. A file-by-file copy of a running database is not.

## The secrets key

Keys and tokens of your integrations are stored encrypted (AES-256-GCM). The key that encrypts
them is the file `secrets.key` in the data folder. It is created the first time there is a secret
to protect; an installation without integrations has none.

A backup **leaves the key out** unless you ask. The reason: a backup tends to travel (to a cloud
drive, a USB stick, a friend's NAS). Without the key, the archive alone cannot reveal your API
keys. The rule is simple: **do not keep the key beside a backup that is not itself protected.**

You have two sound choices.

1. **Key kept apart (the default).** Back up without the key, and keep one copy of `secrets.key`
   somewhere else that you control, for example in your password manager:

   ```sh
   docker cp <container>:/data/secrets.key ./secrets.key
   ```

   The key changes only if you delete it, so one copy is enough.

2. **Key inside, archive protected.** Use `--include-key` and store the archive only where it is
   encrypted or locked away:

   ```sh
   docker exec <container> focus-admin backup /data/focus-full.tar.gz --include-key
   ```

   The command reminds you: anyone with this file can read stored integration secrets.

If you lose the key, you lose only the integration secrets. Everything else restores. You then
type each integration's key again. See [RECOVERY.md](RECOVERY.md#the-secrets-key-is-missing).

Whichever you choose, every backup holds the owner's and household members' password **hashes**,
the addresses of your services and the security log. Keep it private.

## Restore

A restore only ever writes into an **empty** folder. Nothing is overwritten, so a mistake cannot
destroy a working installation.

1. Stop FOCUS Home, or leave it running and restore beside it.
2. Restore into a new, empty folder:

   ```sh
   docker run --rm \
     -v /path/to/focus-backup.tar.gz:/backup.tar.gz:ro \
     -v /path/to/new-empty-folder:/restore \
     focus-home:local focus-admin restore /backup.tar.gz --into /restore
   ```

   Without Docker: `node dist/server/cli.js restore <file> --into <empty folder>`.

   To restore straight into a new Docker volume, mount the volume at `/data` and the folder that
   holds the backup read-only beside it:

   ```sh
   docker run --rm -v <new-volume>:/data -v <folder-with-backup>:/backup:ro \
     focus-home:local focus-admin restore /backup/focus-backup.tar.gz --into /data
   ```

   On Linux, a folder you mount for the container to write a backup into must be writable by
   user id 1000.

3. If the backup was made without the key, copy your saved `secrets.key` into the new folder
   now. The restore tells you when this applies.
4. Start FOCUS Home with the new folder as its data folder (change the volume in the Compose
   file, or move the folders so that the new one takes the old one's place).
5. Sign in with the password you had when the backup was made.

What restore checks before it moves anything into place: every file against the size and
checksum in the manifest, that nothing extra is in the archive, SQLite's integrity check on the
database, and that the database is not from a newer version than the one restoring it. If any
check fails the folder is left exactly as it was found.

- A backup from an **older** version restores fine. The restore upgrades the database as part
  of its work and puts a copy of the database as it was in the backup into `snapshots/` inside
  the restored folder. It says so: "The database was from an older version and has been
  upgraded…". A restored folder can therefore not be used with 0.1.0; to go back to 0.1.0, see
  [UPGRADE.md](UPGRADE.md#going-back-to-the-version-you-had).
- A backup from a **newer** version is refused. Restore it with that version.
- Sign-ins that were active when the backup was made become active again. If that worries you,
  run `focus-admin reset-owner` on the restored folder before starting; it signs everyone out.
- Health history comes back as it was. Results from before the backup are old by then, so an
  application may read **Stale** until its first new check.

## A suggested schedule

A starting point for a home installation. Adjust to how often you change things.

| When | What | Keep |
| --- | --- | --- |
| Every night | `focus-admin backup` without the key, copied off the machine | 7 |
| Every week | One of the nightly files | 4 |
| Before every upgrade | A backup with `--include-key`, kept private | Until you are happy with the new version |
| Once, and again if it changes | A copy of `secrets.key` in your password manager | 1 |
| Every three months | [Test a restore](#test-a-restore) | |

A nightly job on the machine that runs Docker, for example from cron:

```sh
#!/bin/sh
# Nightly FOCUS Home backup. Keeps seven.
set -eu
name="focus-$(date +%F).tar.gz"
docker exec focus-home focus-admin backup "/data/$name"
docker cp "focus-home:/data/$name" "/srv/backups/focus-home/$name"
docker exec focus-home rm "/data/$name"
ls -1t /srv/backups/focus-home/focus-*.tar.gz | tail -n +8 | xargs -r rm --
```

This script is an example. It was not run as part of this release; try it by hand once before you
rely on it. FOCUS Home has no built-in schedule and never sends a backup anywhere by itself.

The pre-upgrade snapshots in `snapshots/` are not a substitute: they are on the same disk, hold
the database only, and are taken only when an upgrade happens.

## Test a restore

A backup you have never restored is a hope, not a backup. This takes five minutes and touches
nothing you use.

```sh
mkdir /tmp/focus-restore-test
docker run --rm \
  -v /srv/backups/focus-home/focus-2027-01-15.tar.gz:/backup.tar.gz:ro \
  -v /tmp/focus-restore-test:/restore \
  focus-home:local focus-admin restore /backup.tar.gz --into /restore

docker run --rm -v /tmp/focus-restore-test:/data focus-home:local focus-admin diagnostics

docker run --rm -d --name focus-restore-test -p 127.0.0.1:18090:8090 \
  -e FOCUS_INSECURE_LOCAL=1 \
  -v /tmp/focus-restore-test:/data focus-home:local
```

Open `http://127.0.0.1:18090` on that machine, sign in and look: layouts, favourites, icons,
household accounts. Nothing is contacted by the test copy that you have not approved, but checks
you approved **will** run from it too while it is up, so keep the test short. Then:

```sh
docker stop focus-restore-test
rm -rf /tmp/focus-restore-test
```

`FOCUS_INSECURE_LOCAL=1` is acceptable here because the port is published to the machine itself
only (`127.0.0.1`).

## What was tested

Run for this release (`tests/db-backup.test.ts`, and by hand with the built `focus-admin` on a
throwaway data folder):

- backup while the server is running; restore into a separate folder; the restored copy starts
  and holds the same layouts, password, integrations and pictures;
- the key is left out unless asked, and the manifest says which;
- a backup of a 0.1.0 database is upgraded by the restore, with a copy of the original kept;
- restore refuses a folder that is not empty, a damaged or shortened archive, an archive whose
  files do not match its list, an archive from a newer schema, and unsafe file names; in each case
  the target folder is left as it was;
- a backup file is never overwritten;
- in Docker, on an ARM machine: `docker exec … focus-admin backup`, then
  `docker run … focus-admin restore` into a new volume, then a container started on that volume
  (`scripts/release/smoke-image.sh`).

Not run for this release: the `docker exec` and `docker run` forms of the commands on this page
(the commands were run directly with Node.js; the image carries the same program), and the
example cron script.
