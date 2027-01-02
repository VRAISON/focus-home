# FOCUS Home: one image that serves the dashboard, runs the health checks, and carries the
# maintenance command (focus-admin) and the assistant bridge (focus-mcp).
#
#   docker build -t focus-home:local .
#   docker build -t focus-home:local --build-arg FOCUS_LOGO_PACK=none .
#
# Base image: Node 24 (LTS) on Debian 13 "slim", pinned by digest.
#   - Node publishes and tests its own builds against glibc. The Alpine (musl) builds are made
#     downstream and Node lists musl as experimental. The database is Node's built-in node:sqlite, so
#     the Node build itself is what stores the data.
#   - sharp ships a prebuilt image library for glibc on amd64 and arm64, so nothing is compiled here
#     and the runtime image needs no compiler.
# To refresh the pin (the same digest appears three times below; Dependabot also updates it):
#   docker buildx imagetools inspect node:24-trixie-slim     # copy the "Digest:" line
#
# Build arguments:
#   FOCUS_LOGO_PACK   full | cleared | none. Which brand logos the web build holds (default cleared).
#   FOCUS_VERSION, FOCUS_REVISION, FOCUS_CREATED, FOCUS_SOURCE_URL, FOCUS_LICENSES
#                     Written into the image labels. Nothing depends on them at run time.

# ---- build: the web interface and the three bundles. Plain JavaScript comes out, the same for every
# processor, so this stage runs on the machine doing the build even when the image is for another one.
FROM --platform=$BUILDPLATFORM node:26-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm,sharing=locked npm ci --no-audit --no-fund
COPY . .
ARG FOCUS_LOGO_PACK=cleared
RUN FOCUS_LOGO_PACK="$FOCUS_LOGO_PACK" npm run build \
 && test -s dist/web/index.html && test -s dist/server/main.js \
 && test -s dist/server/cli.js && test -s mcp/dist/focus-mcp.js \
 # The bundles are ES modules; this small file tells Node so, and records the version.
 && node -e "const p=require('./package.json');require('fs').writeFileSync('dist/package.json',JSON.stringify({name:p.name,version:p.version,private:true,type:'module'},null,2)+'\n')"

# ---- modules: the one package the bundles load from disk (sharp) with its prebuilt library, for the
# processor the image is for. Installed from the lock file, then checked by drawing a real picture.
FROM node:26-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS modules
WORKDIR /deps
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm,sharing=locked npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY scripts/release/runtime-modules.mjs ./
RUN node runtime-modules.mjs /deps /runtime sharp \
 && cd /runtime \
 && node -e "require('sharp')({create:{width:8,height:8,channels:3,background:'#123'}}).png().toBuffer().then(b=>{if(b.length<50)throw new Error('no picture');console.log('sharp works on',process.arch,'libvips',require('sharp').versions.vips)})"

# ---- rootfs: the base image without the package managers, plus the application.
FROM node:26-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS rootfs
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
      /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-* /usr/local/include /usr/local/share/doc \
      /usr/local/share/man /usr/local/CHANGELOG.md /usr/local/README.md /root/.npm /tmp/* \
 && mkdir -p /data /app/legal \
 && chown 1000:1000 /data && chmod 0700 /data
COPY --from=build /src/dist/package.json /app/package.json
COPY --from=build /src/dist/server/main.js /src/dist/server/cli.js /app/dist/server/
COPY --from=build /src/dist/web /app/dist/web
COPY --from=build /src/mcp/dist/focus-mcp.js /app/mcp/dist/focus-mcp.js
COPY --from=modules /runtime/node_modules /app/node_modules
COPY --from=modules /runtime/runtime-modules.json /app/legal/runtime-modules.json
# Licences and notices travel with the image. LICENSE and NOTICE are copied when the source has them.
COPY THIRD-PARTY-NOTICES.md LICENSE* NOTICE* /app/legal/
COPY docs/legal/ /app/legal/
COPY --chmod=0755 <<'SH' /usr/local/bin/focus-admin
#!/bin/sh
# Maintenance commands: docker exec <container> focus-admin help
exec node /app/dist/server/cli.js "$@"
SH
COPY --chmod=0755 <<'SH' /usr/local/bin/focus-mcp
#!/bin/sh
# The assistant bridge (MCP over standard input and output). See docs/MCP.md.
exec node /app/mcp/dist/focus-mcp.js "$@"
SH
COPY --chmod=0644 <<'JS' /app/healthcheck.mjs
// Exit 0 when this server answers its liveness address, 1 otherwise. No curl or wget needed.
const port = process.env.PORT || '8090'
const timer = setTimeout(() => process.exit(1), 3500)
fetch(`http://127.0.0.1:${port}/api/health`, { redirect: 'error' }).then(
  (res) => { clearTimeout(timer); process.exit(res.ok ? 0 : 1) },
  () => process.exit(1),
)
JS
RUN chmod -R a+rX,go-w /app && node --version && ! command -v npm

# ---- the image: one layer with the files above, nothing from the build.
FROM scratch
COPY --from=rootfs / /
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    NODE_ENV=production \
    PORT=8090 \
    FOCUS_DATA_DIR=/data \
    FOCUS_WEB_DIR=/app/dist/web
WORKDIR /app
# Runs as an ordinary user with fixed numbers (uid 1000, gid 1000: "node" in the base image, and the
# same numbers FOCUS Home 0.1.0 used, so an existing data volume stays writable after an upgrade).
USER 1000:1000
# Everything FOCUS Home stores is here. The rest of the filesystem can be read-only.
VOLUME /data
EXPOSE 8090
# SIGTERM makes the server finish open requests, stop its timers and close the database (exit code 0).
# The server is process 1 and handles the signal itself; it starts no child processes.
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --start-interval=2s --retries=3 \
  CMD ["node", "/app/healthcheck.mjs"]
CMD ["node", "/app/dist/server/main.js"]

ARG FOCUS_VERSION=0.0.0-dev
ARG FOCUS_REVISION=unknown
ARG FOCUS_CREATED=""
# Where the source is published. Empty until the maintainer chooses a public home for the project.
ARG FOCUS_SOURCE_URL=""
# SPDX expression for the project's own licence.
ARG FOCUS_LICENSES=Apache-2.0
ARG FOCUS_LOGO_PACK=cleared
LABEL org.opencontainers.image.title="FOCUS Home" \
      org.opencontainers.image.description="A private homepage for the services you run at home." \
      org.opencontainers.image.version="$FOCUS_VERSION" \
      org.opencontainers.image.revision="$FOCUS_REVISION" \
      org.opencontainers.image.created="$FOCUS_CREATED" \
      org.opencontainers.image.source="$FOCUS_SOURCE_URL" \
      org.opencontainers.image.licenses="$FOCUS_LICENSES" \
      org.opencontainers.image.base.name="docker.io/library/node:24-trixie-slim" \
      org.opencontainers.image.base.digest="sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6" \
      home.focus.logo-pack="$FOCUS_LOGO_PACK" \
      home.focus.notices="/app/legal/THIRD-PARTY-NOTICES.md"
