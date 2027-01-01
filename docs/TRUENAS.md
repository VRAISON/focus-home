# Running FOCUS Home on TrueNAS SCALE

These steps are for TrueNAS SCALE 24.10 or later, where apps run on Docker.

**Not verified.** These steps were written from how FOCUS Home works in any Docker setup and
from the TrueNAS documentation. They were not run on a TrueNAS system for this release. The
names of screens and buttons in TrueNAS change between versions; where yours differ, the idea is
the same: one container, one data folder, one port. If you follow them, a note on what worked and
what did not is welcome ([SUPPORT.md](../SUPPORT.md)).

This page is about running FOCUS Home *on* a TrueNAS machine. Reading figures *from* TrueNAS into
the dashboard is a separate, experimental feature: see [COMPATIBILITY.md](COMPATIBILITY.md).

## 1. Make a place for its data

1. In the TrueNAS web interface, open **Datasets** and add a dataset, for example `focus-home`
   inside the dataset where you keep app data.
2. Give it to user id `1000` and group id `1000`. FOCUS Home runs as that ordinary user, never as
   root. In the dataset's permissions editor, set the owner user and owner group to the account
   with id 1000, or add an access entry that lets user id 1000 read and write. Check the id and
   do not go by the name: the built-in `apps` account of TrueNAS normally has a different id.

The path of the dataset looks like `/mnt/<pool>/<...>/focus-home`. You need it in step 3.

## 2. Get the image onto the NAS

There is no published image yet. You build it from the source and hand it to the NAS.

On a computer with Docker and the source:

```sh
# Use linux/arm64 instead if your NAS has an ARM processor.
docker build --platform linux/amd64 -t focus-home:local .
docker save focus-home:local | gzip > focus-home-image.tar.gz
```

Copy `focus-home-image.tar.gz` to the NAS (a share is fine), then open a shell on the NAS
(**System > Shell**, or SSH as an administrator) and load it:

```sh
gunzip -c /mnt/<pool>/<share>/focus-home-image.tar.gz | sudo docker load
```

It answers `Loaded image: focus-home:local`. You can delete the file afterwards.

If you run a private image registry at home, you can push the image there instead and let TrueNAS
pull it.

## 3. Install it as a custom app

Open **Apps > Discover Apps**, choose the menu beside **Custom App**, and pick **Install via
YAML**. Give it the name `focus-home` and paste this, with your own dataset path:

```yaml
services:
  focus-home:
    image: focus-home:local
    pull_policy: never
    container_name: focus-home
    restart: unless-stopped
    user: "1000:1000"
    ports:
      - "8090:8090"
    environment:
      # Allows sign-in over plain http. Read "http or https" below before you keep this line.
      FOCUS_INSECURE_LOCAL: "1"
      # The name shown beside every check result.
      FOCUS_OBSERVER_NAME: "FOCUS on the NAS"
    volumes:
      - /mnt/<pool>/<...>/focus-home:/data
    read_only: true
    tmpfs:
      - /tmp
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true
```

Save. The app should show as running within a minute. If port 8090 is taken on your NAS, change
the **first** number (`"8095:8090"`).

`pull_policy: never` tells TrueNAS to use the image you loaded and not to look for it on the
internet.

## 4. First visit: the setup code

1. Open `http://<address of the NAS>:8090`. You see **Set up FOCUS Home**.
2. The page asks for a one-time code that can only be read on the NAS itself. In the NAS shell:

   ```sh
   sudo docker exec focus-home focus-admin setup-token
   ```

   If the container has another name on your system, `sudo docker ps` lists the names.
3. Type the code, choose a password of at least 10 characters, and choose how to start: empty,
   with the labelled example, or by importing.

From now on nobody can open the dashboard without signing in. More about the code:
[INSTALL.md](INSTALL.md#first-start-the-setup-code).

## http or https

By default FOCUS Home only lets people sign in over https, so that the password is never sent
unencrypted. The YAML above switches that off with `FOCUS_INSECURE_LOCAL: "1"` so that a first
installation works without more setup.

- If every device on your network is one you trust, you can leave it. Understand the risk first:
  [INSTALL.md](INSTALL.md#plain-http-on-a-home-network).
- If you run a reverse proxy with certificates (on the NAS or elsewhere), point it at port 8090,
  **remove** the `FOCUS_INSECURE_LOCAL` line, and add:

  ```yaml
      FOCUS_TRUSTED_PROXIES: "<address of your proxy>"
      FOCUS_TRUSTED_ORIGINS: "https://focus.home.example"
  ```

  Details: [INSTALL.md](INSTALL.md#https-with-a-reverse-proxy).

Do not forward the port from your router.

## Watching services on the NAS itself

Inside a container, `localhost` is the container, not the NAS. To check a service that runs on
the NAS, use the NAS's name or its address on your network (for example
`https://nas.home.example` or `http://192.168.1.10:8096`), and approve that destination when
FOCUS Home asks. See [MONITORING.md](MONITORING.md).

## Updating

1. Make a backup first:
   `sudo docker exec focus-home focus-admin backup /data/before-update.tar.gz`
   and copy that file somewhere else. (Delete or rename an older file of the same name first; a
   backup never overwrites a file.)
2. Build the new image, copy it over and load it, as in step 2.
3. In **Apps**, stop the app and start it again so that it uses the new image.

The first start of a new version upgrades the database by itself and keeps a copy from before.
Read [UPGRADE.md](UPGRADE.md) first, especially when coming from 0.1.0: health checks wait for
your approval, and `FOCUS_ADMIN_PASSWORD` no longer does anything.

## Backup

The dataset holds everything. A ZFS snapshot of the dataset is a good second line of defence,
but make real backups with `focus-admin backup` as well: they are checked, they leave out
throwaway files, and they can be restored anywhere. See [BACKUP.md](BACKUP.md).

## If something is wrong

| You see | Do this |
| --- | --- |
| The app keeps restarting, the log says "permission denied" | The dataset is not writable by user id 1000. Fix step 1. |
| The app cannot find the image | Load the image again (step 2) and check that the name is exactly `focus-home:local`. |
| **Signing in needs a secure connection (https)** | See "http or https" above. |
| **FOCUS Home needs repair on the server** | The dataset path in the YAML is wrong or the dataset is empty. [RECOVERY.md](RECOVERY.md#the-recovery-needed-screen) |
| You forgot the password | `sudo docker exec -it focus-home focus-admin reset-owner` |
| Anything else | `sudo docker exec focus-home focus-admin diagnostics`, then [TROUBLESHOOTING.md](TROUBLESHOOTING.md) |

The app's log is under **Apps > focus-home > Logs** in TrueNAS, or `sudo docker logs focus-home`.
