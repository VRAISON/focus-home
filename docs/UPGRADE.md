# Upgrading FOCUS Home

An upgrade is: take a backup, start the new version on the same data folder, read what it logs.
The database is upgraded automatically on start, after a verified copy of it has been set aside.

- [Before you upgrade](#before-you-upgrade)
- [How to upgrade](#how-to-upgrade)
- [What happens on start](#what-happens-on-start)
- [If the upgrade fails](#if-the-upgrade-fails)
- [Going back to the version you had](#going-back-to-the-version-you-had)
- [Coming from 0.1.0: what changes](#coming-from-010-what-changes)

## Before you upgrade

1. Read the "Changed behaviour" part of [CHANGELOG.md](../CHANGELOG.md) for the version you are
   moving to.
2. Take a private backup and copy it off the machine:

   ```sh
   docker exec <container> focus-admin backup /data/before-upgrade.tar.gz --include-key
   docker cp <container>:/data/before-upgrade.tar.gz .
   docker exec <container> rm /data/before-upgrade.tar.gz
   ```

   `--include-key` puts the secrets key in the archive, so keep that file somewhere private. See
   [BACKUP.md](BACKUP.md). Version 0.1.0 has no `focus-admin`; there, stop the container and copy
   the whole data folder instead.

3. Keep the image of the version you are running now until you are happy with the new one. Do not
   delete or overwrite its tag.

## How to upgrade

Build the new version, then start it on the same data folder.

**If you use FOCUS Home over plain http** (no reverse proxy with https), the new version must run
with `FOCUS_INSECURE_LOCAL=1`, or **nobody can sign in after the upgrade**. The included
`docker-compose.yml` sets it. If you start the container another way, add it yourself. Read
[what it risks](INSTALL.md#plain-http-on-a-home-network).

```sh
git pull                        # or unpack the new source
docker compose up -d --build
docker compose logs -f
```

With the https example, add `-f deploy/compose.reverse-proxy.yml` after `docker compose` in both
commands.

**Coming from 0.1.0 with Compose:** the 0.1.0 file kept the data in the folder `./data`. The new
files use a Docker volume named `focus-data`. To keep your data, change the line
`focus-data:/data` back to `./data:/data` in the Compose file you use, before you start it.
Otherwise the new version starts on an empty volume and offers first-time setup. (Your data is
not touched in that case; stop, fix the line, start again.)

You should see one line like this, once (`<n>` is the schema number of the new version;
`focus-admin version` prints it):

```
Database upgraded from schema 0 (made by 0.1.0) to <n>. A copy from before the upgrade is at /data/snapshots/before-upgrade-schema0-to-<n>-20270115T094100Z.db
```

When nothing needs upgrading, that line does not appear and the server starts as usual.

You can also run the upgrade by hand before starting the server, for example to see the result
first: `focus-admin migrate` (with the container stopped, run it from the new image:
`docker run --rm -v <your data folder>:/data focus-home:local focus-admin migrate`).

## What happens on start

Every time the server starts it compares the database with the steps this version knows.

| The database is | What the server does |
| --- | --- |
| up to date | Opens it. Nothing is changed. |
| older | Takes the upgrade lock, writes a verified copy to `snapshots/`, then applies every missing step inside one transaction. Either all steps are applied or none. |
| from version 0.1.0 (no recorded schema) | The same. Its rows are not rewritten by the first step; it is recorded as schema 1 and then upgraded. |
| **newer** than this version understands | Refuses to start and changes nothing. It is never downgraded and never reset. |
| not a FOCUS Home database, or unreadable | Refuses to start and changes nothing. |

The copy ("snapshot"):

- is made with SQLite's own `VACUUM INTO`, so it is complete and consistent even if the server was
  not shut down cleanly;
- is checked before the upgrade goes on: SQLite's integrity check must pass and every table must
  hold the same number of rows as the original. If the copy cannot be made or verified, the
  upgrade does not start;
- is named `before-upgrade-schema<from>-to-<to>-<time>.db` and is readable only by the
  container's user;
- is kept until there are more than five (`FOCUS_SNAPSHOT_KEEP`); older ones are removed only
  after a later upgrade has succeeded.

A snapshot holds the database only. Uploaded pictures and the secrets key are not in it, and an
upgrade does not change them.

The upgrade lock is the file `upgrade.lock` in the data folder. It stops two processes from
upgrading at once. A lock left by a process that has died is taken over.

After the database, one more thing happens at the first start of this version: integration
secrets that 0.1.0 stored as plain text are encrypted, and the key is written to
`secrets.key`. See [BACKUP.md](BACKUP.md#the-secrets-key).

## If the upgrade fails

The server does not start, and says why in plain words. Nothing has been changed: the steps run
in one transaction, so a failure leaves the database exactly as it was.

| Message starts with | Meaning | What to do |
| --- | --- | --- |
| `The database upgrade stopped at step …` | A step failed. The database is unchanged. The message names the snapshot. | Start the version you used before; it opens the database as usual. Report the message. |
| `This database was written by a newer FOCUS Home …` | You started an older version on a newer database. | Start the newer version again, or restore the backup that matches this version into an empty folder. |
| `Another FOCUS Home process is upgrading the database …` | Two containers share the data folder, or a lock was left behind. | Make sure only one is running. If nothing else runs, delete `upgrade.lock` in the data folder and start again. |
| `The database file … cannot be read …` | The file is damaged. | [RECOVERY.md](RECOVERY.md#the-recovery-needed-screen) |
| `The database file does not look like a FOCUS Home database …` | `FOCUS_DATA_DIR` points at the wrong folder. | Point it at the right one. |

What was tested: a failing step, a process killed halfway through an upgrade, two processes
upgrading at once, a newer database, a damaged file and a foreign database
(`tests/db.test.ts`, `tests/upgrade.test.ts`). In each case the original database was left intact.

## Going back to the version you had

Use the image you kept, with data that matches it. An older version cannot use a database that
a newer version has upgraded, so going back always means going back to the data from before the
upgrade. **Changes made after the upgrade are lost.**

The safest way is to restore the backup you took before upgrading (with the version that made
it) into an empty folder and point the old image at that folder. See
[BACKUP.md](BACKUP.md#restore).

**Version 0.1.0 does not start on data the new version has touched.** That covers a folder the
new version has upgraded, a fresh installation of the new version, and any folder made by the new
`focus-admin restore`. The 0.1.0 container exits at start, before it listens on its port, with an
error that contains `no such column: value`. With a restart policy it restarts in a loop. Nothing
is served and the data is not changed.

This is deliberate. Without it, 0.1.0 would not find the owner's password where it looks for it
and would let the first visitor set a new one. Always go back on a separate copy, as below.

If you have no backup, use the snapshot. There is no command for this; it is a copy by hand into
a **fresh** volume or folder, so that the upgraded data stays untouched.

1. Stop the new container.
2. Make a new, empty volume (or folder).
3. Copy the snapshot into it under the name `focus-home.db`, and copy the `icons` folder:

   ```sh
   docker run --rm -v <old-volume>:/from:ro -v <fresh-volume>:/data focus-home:local \
     sh -c 'cp /from/snapshots/<file>.db /data/focus-home.db && cp -R /from/icons /data/icons'
   ```

   `<file>` is the name from the upgrade line in the log, for example
   `before-upgrade-schema0-to-<n>-<time>`.
4. **Do not copy `focus.yaml`.** Version 0.1.0 reads that file at start and would put the new
   version's layouts over its database. Left without the file, it writes its own from the
   database.
5. Start the old image on the fresh volume.

Anything changed after the upgrade is not in the snapshot. Integrations keep their settings, and
their keys are in the snapshot as the old version stored them.

**What was tested:** these steps were run once for this release, with a real 0.1.0 image and the
new image on the same Docker volume, on an ARM machine; on the copy the old password worked. The
upgrade itself was run the same way:
the old password signed in, and layouts, their order, favourites, settings and uploaded icons
were unchanged.

## Coming from 0.1.0: what changes

The upgrade keeps your layouts, favourites, order, hidden entries, settings, integrations, icon
files and the administrator password (tested against a data folder written by the real 0.1.0
server). Several things behave differently afterwards. Each is deliberate.

### Everyone signs in again

Sign-in is stored differently. All existing sign-ins end with the upgrade. The administrator of
0.1.0 is now called the **owner**, with the same password.

### Nothing is visible without signing in

In 0.1.0 anyone on the network could open the dashboard and only changes needed the password. Now
the dashboard is private: every page and every figure needs a sign-in. To let the household in,
create accounts for them under **Settings > Household access** and choose which layouts each may
see. They can look but not change.

### Sign-in needs https by default

If you open FOCUS Home over plain `http://`, the sign-in page says **Signing in needs a secure
connection (https)** and does not let you in. Choose one:

- put it behind your reverse proxy with https ([INSTALL.md](INSTALL.md#https-with-a-reverse-proxy)); or
- set `FOCUS_INSECURE_LOCAL=1` to allow plain http on a network you trust
  ([INSTALL.md](INSTALL.md#plain-http-on-a-home-network)).

`FOCUS_SECURE_COOKIE` is no longer used. Remove it.

### `FOCUS_ADMIN_PASSWORD` is ignored

In 0.1.0 this variable set the password at every start. Now it does nothing: the server prints a
warning and carries on, and the password stays as it was. Remove the variable. To set a new
password without knowing the old one, run `focus-admin reset-owner` on the machine
([RECOVERY.md](RECOVERY.md#you-forgot-the-owner-password)).

### New passwords need at least 10 characters

Your existing password keeps working whatever its length. The next time you choose a password it
must have at least 10 characters (and at most 256). There are no rules about which characters.

### Health checks wait for your approval

In 0.1.0, saving or importing a link started checking it at once. Now the server contacts
nothing until the owner has approved the destination (scheme, host and port).

After the upgrade:

- every check that was on is still on, and shows **Not monitored – needs approval**;
- the owner is shown the exact list of destinations those checks would contact and approves all,
  some or none of them under **Settings > Monitoring**; <!-- verify wording after wave 3: the heading of the approval list under Settings > Monitoring -->
- until then the upgraded server contacts none of them (tested: the upgraded server was started
  and run with every connection watched);
- new and imported applications have checks **off** until you switch them on.

A check that existed before keeps treating a sign-in answer (status 401 or 403) as healthy, as
0.1.0 did (it accepted anything below 500). A check you create now expects 200 to 399. You can
change what a check expects in its settings.

### Integrations wait for approval too

An integration (TrueNAS, UniFi, Portainer, Prometheus, JSON) reads its figures only after the
owner has approved the destination it talks to. After the upgrade each one shows "Waiting for
your approval" until you do. "This server" contacts nothing and keeps working.

### Certificates are always verified

0.1.0 had a switch, "Accept a self-signed certificate", that turned certificate checking off for
one check or integration. That switch is gone and the old setting is ignored. For a service with
its own certificate, choose one:

- **Confirm its certificate.** After you approve the destination, FOCUS Home shows you the
  certificate it presents; when you confirm, exactly that certificate is accepted from then on
  ("pinned"). If the service later presents another one, the check fails until you confirm again.
- **Add your own certificate authority.** Put its public certificate, as a `.pem` file, in the
  `ca/` folder of the data folder. Everything it signed then verifies normally.

A check or integration that had the old switch set sends nothing, even after approval, until you
have done one of the two. See [MONITORING.md](MONITORING.md#certificates).

### A failed check no longer means "down" at once

One failure is a **warning**. Two in a row is **down**. From down, two successes in a row is
**up** again. A check that has no result yet says **Checking**, and one whose last result is too
old says **Stale**. An application without a running check says **Not monitored**; it is never
shown as healthy. See [MONITORING.md](MONITORING.md).

### Uploaded pictures

New uploads are re-encoded and never stored as SVG. Pictures uploaded under 0.1.0 stay as they
are and are still shown, now only to people who are signed in and with headers that stop them
from being anything but a picture.

### Integration secrets are encrypted

API keys and tokens were plain text in the 0.1.0 database. They are encrypted at the first start
of this version, with a key in `secrets.key`. Back that file up
([BACKUP.md](BACKUP.md#the-secrets-key)). Your pre-upgrade snapshot still holds the old plain-text
values; delete old snapshots once you no longer need to go back.

### Web search from the search box

In 0.1.0 the search box offered a web search by default. Now it is offered only after the owner
switches it on, because the words typed then go to the search engine.

### Brand logos

The default build now includes only the logos that were cleared for redistribution. A tile whose
logo is not included shows the application's initials until you pick another icon or upload one.
Nothing is deleted from your layouts. See [legal/ASSETS.md](legal/ASSETS.md).
