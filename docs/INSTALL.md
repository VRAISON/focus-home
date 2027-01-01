# Installing FOCUS Home

FOCUS Home is one container and one data folder. This page covers:

- [What you need](#what-you-need)
- [Docker Compose](#docker-compose) (the usual way)
- [Plain Docker](#plain-docker)
- [First start: the setup code](#first-start-the-setup-code)
- [https with a reverse proxy](#https-with-a-reverse-proxy) (recommended)
- [Plain http on a home network](#plain-http-on-a-home-network) and its risk
- [Without Docker](#without-docker)
- [Where everything is kept](#where-everything-is-kept)

For TrueNAS SCALE there is a separate page: [TRUENAS.md](TRUENAS.md).

**Status.** This is a release candidate. There is no published image yet: you build the image
from the source, on your own machine. Every command on this page uses that local build.

## What you need

- A machine on your home network that runs Docker with the Compose plugin, on a 64-bit Intel/AMD
  or ARM processor. Tested with Docker Engine 29.9.2 and Compose 5.6.1 (Docker Desktop on a Mac).
  Older versions are untested.
- The source of FOCUS Home on that machine (or on another machine, to build the image there).
- For sign-in over https: a reverse proxy. An example with Caddy is included; you can also use
  the one you already run.

FOCUS Home needs no internet access, no account anywhere and no other container.

## Docker Compose

There are two Compose files. Pick one.

| File | For | Sign-in over |
| --- | --- | --- |
| `docker-compose.yml` | The simplest start, on a home network you trust | plain http |
| `deploy/compose.reverse-proxy.yml` | FOCUS Home with a Caddy proxy in front | https |

**The simple one.** In the folder that holds the source:

```sh
docker compose up -d --build
```

This builds the image `focus-home:local` and starts one container named `focus-home`. The
dashboard is then at `http://<address of the machine>:8090`.

This file sets `FOCUS_INSECURE_LOCAL=1`, which allows sign-in over plain http. Read
[what that risks](#plain-http-on-a-home-network) before you use it on a network you share.

**With https.** See [https with a reverse proxy](#https-with-a-reverse-proxy).

Both files keep the data in a Docker volume named `focus-data`, and both run the container the
careful way. You do not have to change any of it:

- as an ordinary user (user id 1000), never as root;
- with a read-only filesystem, apart from the data volume and a small temporary folder;
- with no Linux capabilities, no privileged mode and no access to the Docker socket;
- with a health check that asks the server's own liveness address, `/api/health`.

To change a setting, copy `.env.example` to `.env` beside `docker-compose.yml` and remove the `#`
in front of the line. To use another port on the machine, set `FOCUS_PUBLISH` there (for example
`FOCUS_PUBLISH=127.0.0.1:8090` keeps it to that machine only).

If you would rather keep the data in a folder you can see, replace `focus-data:/data` with
`./data:/data` in the Compose file. The folder must be writable by user id 1000. On Linux, if the
first start logs "permission denied", run `sudo chown -R 1000:1000 ./data` and start again.

Now continue with [First start](#first-start-the-setup-code).

## Plain Docker

```sh
docker build -t focus-home:local .
mkdir -p data && sudo chown 1000:1000 data     # Linux; not needed with Docker Desktop
docker run -d --name focus-home \
  --restart unless-stopped \
  -p 8090:8090 \
  -e FOCUS_INSECURE_LOCAL=1 \
  -v "$PWD/data:/data" \
  --read-only --tmpfs /tmp \
  --cap-drop ALL --security-opt no-new-privileges:true \
  focus-home:local
```

Leave out the `FOCUS_INSECURE_LOCAL` line when a proxy with https is in front.

The image is about 255 MB unpacked (about 90 MB as a `docker save` file), measured on ARM.

To build for another kind of processor, add `--platform linux/arm64` or `--platform linux/amd64`
to `docker build`.

The image is built with the "cleared" set of brand logos by default. Add
`--build-arg FOCUS_LOGO_PACK=none` to build with no brand logos at all. Applications without a
logo show their initials; line icons always work. See [legal/ASSETS.md](legal/ASSETS.md).

## First start: the setup code

A new installation has no owner. To make sure the owner is the person who runs the machine, setup
asks for a one-time code that can only be read on that machine.

1. Open the dashboard address in a browser. You see **Set up FOCUS Home**.
2. On the machine that runs FOCUS Home, print the code:

   ```sh
   docker exec <container> focus-admin setup-token
   ```

   Put the name of your container in place of `<container>` (`docker ps` lists the names; with the
   Compose file it is `focus-home`). The code looks like `7K2M-9QXA-B41T-ZR6D-0HPE`.

3. Type the code on the setup page and choose a password of at least 10 characters. A few
   unrelated words are easy to remember and hard to guess.
4. Choose how to start: **Start empty**, **Explore the example** (made-up services, clearly
   labelled) or **Import**. You can change your mind later under **Settings > Layouts**.

Good to know:

- The code works once and for 24 hours (`FOCUS_SETUP_CODE_HOURS`). If it has expired, the same
  command prints a new one. `focus-admin setup-token --new` replaces it at once.
- The code is never written to the log, never shown in the page and never sent over the network
  by the server. It lives in a file in the data folder that only the container's user can read,
  and the file is removed when setup is done.
- After five wrong codes from one address, that address has to wait (a minute at first, then
  longer).
- If the page says **Signing in needs a secure connection (https)**, you opened it over plain
  http. See the next two sections.
- Once there is an owner, setup never opens again, not even if the database is lost. See
  [RECOVERY.md](RECOVERY.md).

After setup nobody else can open the dashboard until you give them access under
**Settings > Household access**.

## https with a reverse proxy

By default, sign-in only works over https. The sign-in cookie is marked so that a browser never
sends it over plain http, and the server refuses to set it on a plain-http page instead of
appearing to work.

FOCUS Home does not serve https itself. Put it behind the reverse proxy you already use (Caddy,
nginx, Nginx Proxy Manager, Traefik). The proxy holds the certificate and forwards requests to
port 8090.

Two things matter:

1. **The proxy passes the original host name through** (the `Host` header). FOCUS Home compares
   it with the address the browser says the page came from, and refuses changes that come from
   another site. Caddy does this by default; nginx needs the `proxy_set_header Host` line below.
2. **Tell FOCUS Home which proxy to believe.** Set `FOCUS_TRUSTED_PROXIES` to the proxy's
   address. Only then does FOCUS Home believe the proxy's word that the visitor used https, and
   only then do the security log and the limits on wrong passwords see each visitor's own
   address.

FOCUS Home uses ordinary requests only. The proxy needs no WebSocket or streaming settings.

### The included example: Caddy in the same Compose project

`deploy/compose.reverse-proxy.yml` starts FOCUS Home and a Caddy proxy together. FOCUS Home
publishes no port of its own; only the proxy can reach it.

```sh
cp deploy/Caddyfile.example deploy/Caddyfile      # then put your own name in it
FOCUS_PUBLIC_ORIGIN=https://focus.home.example \
  docker compose -f deploy/compose.reverse-proxy.yml up -d --build
docker exec focus-home focus-admin setup-token
```

`focus.home.example` is a placeholder. Use the name your devices use for the machine, in the
Caddyfile and in `FOCUS_PUBLIC_ORIGIN` (scheme and name, no path).

As shipped, the Caddyfile says `tls internal`: Caddy makes its own certificate authority, and
each of your devices must be told to trust it once. The comments in `deploy/Caddyfile.example`
say where the root certificate is and how to use a public certificate instead.

The file gives the two containers a small network of their own (`192.168.237.0/24`) so that the
proxy has a fixed address for FOCUS Home to trust. If your home network already uses those
addresses, change them in the file.

The root certificate your devices must trust is in the `caddy-data` volume, at
`/data/caddy/pki/authorities/local/root.crt`. To keep the Caddyfile somewhere else, set
`FOCUS_CADDYFILE` to its path.

**What was tested:** these two files, unchanged, were started on an ARM machine
(`scripts/release/smoke-compose.sh`, 28 checks). Over https through Caddy with `tls internal`:
http is redirected to https, setup and sign-in work, and the sign-in cookie is marked Secure,
HttpOnly and SameSite=Strict. A setup request that claims to come from another site is refused.
Another container on the same network that pretends to be the proxy is not believed. A public
certificate (the second option in the Caddyfile) was not tested.

### A proxy you already run

The usual form for Caddy:

```
focus.home.example {
    reverse_proxy 127.0.0.1:8090
}
```

and for nginx:

```nginx
server {
    listen 443 ssl;
    server_name focus.home.example;
    ssl_certificate     /etc/ssl/focus.home.example.crt;
    ssl_certificate_key /etc/ssl/focus.home.example.key;

    client_max_body_size 16m;   # wallpapers can be up to 8 MB

    location / {
        proxy_pass http://127.0.0.1:8090;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

These two snippets were written from the proxies' documentation and from how the server reads
the headers. They were not run as part of this release.

### Settings on the FOCUS Home container

```yaml
environment:
  # The proxy's own address. Keep it as narrow as you can.
  FOCUS_TRUSTED_PROXIES: "192.168.237.2"
  # The address people type. Needed if the proxy does not pass the original Host header:
  FOCUS_TRUSTED_ORIGINS: "https://focus.home.example"
```

Do not set `FOCUS_INSECURE_LOCAL` behind an https proxy. Without `FOCUS_TRUSTED_PROXIES`, FOCUS
Home cannot know that the visitor used https, sees plain http from the proxy, and refuses to sign
anyone in.

When the proxy runs on the same machine, publish the port to that machine only, so nothing can go
round the proxy: use `127.0.0.1:8090:8090` instead of `8090:8090` under `ports`.

If a change is refused with "the request came from another site", the address in the browser and
the `Host` header the proxy sends do not match. Either make the proxy pass `Host`, or list the
address in `FOCUS_TRUSTED_ORIGINS`.

FOCUS Home does not send the `Strict-Transport-Security` header, because on a home server it would
force https for every other service on the same name. Add it in the proxy if the name serves only
FOCUS Home.

### A certificate from your own authority

That works. Browsers must trust your authority, as for any other site. If you connect an
assistant, see "A private certificate authority" in [MCP.md](MCP.md#settings).

## Plain http on a home network

If you have no reverse proxy and use FOCUS Home only inside your home, you can allow sign-in over
plain http. The plain `docker-compose.yml` already does:

```yaml
environment:
  FOCUS_INSECURE_LOCAL: "1"
```

Then open `http://<address of the machine>:8090`.

**The risk, plainly.** Over http nothing is encrypted. Anyone who can watch traffic on your
network (another device on the Wi-Fi, a compromised gadget, a guest) can read your password when
you sign in, read the sign-in cookie afterwards, and use either to act as you. With this setting
the cookie is not marked "secure", so the browser sends it over http. The server writes a warning to its
log at every start while the setting is on.

Use it only on a network where you trust every device. Never combine it with a port forwarded
from your router. When you later add a proxy with https, remove the setting; everyone signs in
once more.

## Do not expose it to the internet

FOCUS Home is built for a home network. Do not forward its port from your router and do not
publish it through a tunnel without a proxy that adds its own sign-in in front. See
[SECURITY-MODEL.md](SECURITY-MODEL.md#what-is-out-of-scope).

## Without Docker

You need Node.js 24 or later.

```sh
npm ci
npm run build
FOCUS_DATA_DIR=/srv/focus-home npm start
```

The server listens on port 8090. `focus-admin` is then `node dist/server/cli.js`, run in the same
folder with the same `FOCUS_DATA_DIR`:

```sh
FOCUS_DATA_DIR=/srv/focus-home node dist/server/cli.js setup-token
```

Run it as an ordinary user that owns the data folder, not as root.

## Where everything is kept

Everything FOCUS Home stores is in the data folder (`/data` in the container).

| In the data folder | What it is |
| --- | --- |
| `focus-home.db` (and `-wal`, `-shm` beside it while running) | The database: layouts, accounts, password hashes, sessions, approvals, integrations (secrets encrypted), health history, the security log. |
| `focus.yaml` | A readable copy of every layout. [CONFIGURATION.md](CONFIGURATION.md#the-layout-file-focusyaml) |
| `icons/` | Uploaded icons and wallpapers, re-encoded. |
| `ca/` | Your own certificate authorities (`*.pem`), if you add any. |
| `snapshots/` | Copies of the database taken just before each upgrade. The newest five are kept. |
| `secrets.key` | The key that encrypts integration secrets. Created with the first secret. Keep a copy somewhere safe: [BACKUP.md](BACKUP.md#the-secrets-key). |
| `claimed` | A marker that says this installation has an owner. While it exists, setup never opens again. |
| `setup-token` | The one-time setup code. Exists only until setup is done. |
| `upgrade.lock`, `lockout-reset` | Short-lived working files. |

Back up the folder with `focus-admin backup`, not by copying the database file while the server
runs. See [BACKUP.md](BACKUP.md).

## Next

- Add your applications, then decide which ones to watch: [MONITORING.md](MONITORING.md)
- Set up a regular backup: [BACKUP.md](BACKUP.md)
- Let other people in the house see it: [SECURITY-MODEL.md](SECURITY-MODEL.md#who-can-see-what)
- Every setting: [CONFIGURATION.md](CONFIGURATION.md)
