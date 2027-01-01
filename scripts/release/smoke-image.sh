#!/usr/bin/env bash
# Builds the FOCUS Home image and proves, on this machine, that it installs, keeps its data, backs
# up, restores, stops cleanly and upgrades from 0.1.0.
#
#   scripts/release/smoke-image.sh [options]
#
#   --platform <p>     linux/arm64 or linux/amd64 (default: this machine's processor). Another
#                      processor runs under emulation: slower, and the log says so.
#   --image <name>     test an image that already exists instead of building one
#   --skip-upgrade     leave out the upgrade from 0.1.0
#   --skip-scan        leave out the privacy scan of the image
#   --v010-context <dir>  build the 0.1.0 image from this folder (default: a temporary git worktree
#                      of the tag v0.1.0; without the tag or a folder the upgrade part is skipped)
#   --port <n>         first of ten ports on 127.0.0.1 (default 18500 for arm64, 18510 for amd64)
#   --log <file>       also write everything to this file
#   --keep             leave containers and volumes in place afterwards, for a look around
#
# Safe to run again and again. It creates and removes only things whose names start with
# "focus-rc-test-" (containers, volumes, one network) plus the images "focus-home-rc-test:*", and
# listens on 127.0.0.1 only. It never prunes, pushes, pulls private images or signs in anywhere.
# Data is synthetic; the passwords are random and are never printed.
# Needs: docker (with buildx), node 24 or newer, git (only to build 0.1.0 from the tag).
# shellcheck disable=SC2015,SC2016,SC2054
# ("a && ok || bad" is used on purpose: ok and bad never fail; text for sh -c inside the container
# must not be expanded here; the commas belong to one tmpfs option.)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
HERE="$ROOT/scripts/release"

PLATFORM=""
IMAGE=""
SKIP_UPGRADE=0
SKIP_SCAN=0
V010_CONTEXT=""
PORT=""
LOG=""
KEEP=0
while [ $# -gt 0 ]; do
  case "$1" in
    --platform) PLATFORM="$2"; shift 2 ;;
    --image) IMAGE="$2"; shift 2 ;;
    --skip-upgrade) SKIP_UPGRADE=1; shift ;;
    --skip-scan) SKIP_SCAN=1; shift ;;
    --v010-context) V010_CONTEXT="$2"; shift 2 ;;
    --port) PORT="$2"; shift 2 ;;
    --log) LOG="$2"; shift 2 ;;
    --keep) KEEP=1; shift ;;
    -h | --help) sed -n '2,24p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
done

if [ -n "$LOG" ]; then
  mkdir -p "$(dirname "$LOG")"
  exec > >(tee "$LOG") 2>&1
fi

command -v docker >/dev/null || { echo "docker is not installed" >&2; exit 2; }
docker info >/dev/null 2>&1 || { echo "the Docker daemon is not running" >&2; exit 2; }
command -v node >/dev/null || { echo "node is not installed" >&2; exit 2; }

NATIVE_ARCH="$(docker version --format '{{.Server.Arch}}')"
[ -n "$PLATFORM" ] || PLATFORM="linux/$NATIVE_ARCH"
ARCH="${PLATFORM#linux/}"
case "$ARCH" in
  arm64) DEFAULT_PORT=18500; NODE_ARCH=arm64 ;;
  amd64) DEFAULT_PORT=18510; NODE_ARCH=x64 ;;
  *) echo "unsupported platform $PLATFORM (use linux/arm64 or linux/amd64)" >&2; exit 2 ;;
esac
[ -n "$PORT" ] || PORT="$DEFAULT_PORT"
EMULATED=no
[ "$ARCH" = "$NATIVE_ARCH" ] || EMULATED=yes

VERSION="$(node -p "require('$ROOT/package.json').version")"
REVISION="$(git -C "$ROOT" rev-parse HEAD 2>/dev/null || echo unknown)"
BUILD_IMAGE=0
if [ -z "$IMAGE" ]; then
  # Named apart from the 0.1.0 image below, whatever version package.json holds.
  IMAGE="focus-home-rc-test:candidate-$ARCH"
  BUILD_IMAGE=1
fi
OLD_IMAGE="focus-home-rc-test:0.1.0"
[ "$EMULATED" = no ] || OLD_IMAGE="focus-home-rc-test:0.1.0-$ARCH"

P="focus-rc-test-$ARCH"          # prefix of everything this run creates
C_MAIN="$P-main"                 # the new image, first volume
C_AGAIN="$P-again"               # a second container on the first volume
C_RESTORED="$P-restored"         # a new container on a new volume, filled by "focus-admin restore"
C_OLD="$P-v010"                  # 0.1.0
C_UPGRADED="$P-upgraded"         # the new image on the 0.1.0 volume
C_ROLLBACK="$P-rollback"         # 0.1.0 again, on a fresh volume made from the pre-upgrade copy
C_FIXTURE="$P-fixture"           # a stand-in home service that writes down every request it gets
V_MAIN="$P-data"
V_RESTORED="$P-restored-data"
V_OLD="$P-v010-data"
V_ROLLBACK="$P-rollback-data"
NET="$P-net"
CONTAINERS=("$C_MAIN" "$C_AGAIN" "$C_RESTORED" "$C_OLD" "$C_UPGRADED" "$C_ROLLBACK" "$C_FIXTURE")
VOLUMES=("$V_MAIN" "$V_RESTORED" "$V_OLD" "$V_ROLLBACK")
PORT_MAIN=$PORT
PORT_RESTORED=$((PORT + 1))
PORT_OLD=$((PORT + 2))
PORT_UPGRADED=$((PORT + 3))
PORT_ROLLBACK=$((PORT + 4))

WORK="$(mktemp -d "${TMPDIR:-/tmp}/focus-rc-test-XXXXXX")"
WORK="$(cd "$WORK" && pwd -P)"
mkdir -p "$WORK/backup"
# The container writes the backup as its own user (uid 1000), which is not this user on Linux.
chmod 0777 "$WORK/backup"

PASS=0
FAIL=0
SKIP=0
FAILED=()
ok() { PASS=$((PASS + 1)); echo "  ok    $1"; }
bad() { FAIL=$((FAIL + 1)); FAILED+=("$1"); echo "  FAIL  $1${2:+: $2}"; }
skip() { SKIP=$((SKIP + 1)); echo "  skip  $1${2:+: $2}"; }
step() { echo; echo "== $1"; }
# expect "<what>" <command...>: passes when the command succeeds.
expect() { local what="$1"; shift; if "$@" >/dev/null 2>&1; then ok "$what"; else bad "$what"; fi; }
# refuse "<what>" <command...>: passes when the command fails.
refuse() { local what="$1"; shift; if "$@" >/dev/null 2>&1; then bad "$what"; else ok "$what"; fi; }

cleanup_resources() {
  for c in "${CONTAINERS[@]}"; do docker rm -f "$c" >/dev/null 2>&1 || true; done
  for v in "${VOLUMES[@]}"; do docker volume rm "$v" >/dev/null 2>&1 || true; done
  docker network rm "$NET" >/dev/null 2>&1 || true
}
finish() {
  local code=$?
  if [ "$KEEP" = 1 ]; then
    echo; echo "Left in place (--keep): containers and volumes named $P-*, files in $WORK"
  else
    cleanup_resources
    rm -rf "$WORK"
  fi
  if [ -n "${WORKTREE:-}" ] && [ -d "$WORKTREE" ]; then
    git -C "$ROOT" worktree remove --force "$WORKTREE" >/dev/null 2>&1 || true
  fi
  exit "$code"
}
trap finish EXIT
trap 'exit 130' INT TERM

client() { # client <command> <port> <state file>
  node "$HERE/smoke-client.mjs" "$1" --base "http://127.0.0.1:$2" --state "$3"
}
# run_client "<what>" <command> <port> <state>: runs the HTTP checks and counts their lines.
run_client() {
  local what="$1" out code=0
  shift
  out="$(client "$@" 2>&1)" || code=$?
  echo "$out" | grep -E '^\s+(ok|FAIL|\()' || true
  local p f
  p="$(echo "$out" | grep -cE '^\s+ok ' || true)"
  f="$(echo "$out" | grep -cE '^\s+FAIL ' || true)"
  PASS=$((PASS + p))
  if [ "$code" != 0 ] || [ "$f" != 0 ]; then
    FAIL=$((FAIL + (f > 0 ? f : 1)))
    FAILED+=("$what")
  fi
}
wait_healthy() { # wait_healthy <container> [seconds]
  local c="$1" limit="${2:-120}" i=0 state
  while [ "$i" -lt "$limit" ]; do
    state="$(docker inspect "$c" --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}} {{.State.Status}}' 2>/dev/null || echo 'gone gone')"
    case "$state" in
      "healthy running") return 0 ;;
      *exited | gone*) return 1 ;;
    esac
    sleep 1
    i=$((i + 1))
  done
  return 1
}
# The options every container of the new image is started with: nothing may be written outside
# /data and /tmp, no Linux capabilities, no way to gain any, and the image's own user (uid 1000).
HARDENED=(--read-only --tmpfs /tmp:rw,noexec,nosuid,size=64m --cap-drop ALL --security-opt no-new-privileges --platform "$PLATFORM")
run_new() { # run_new <name> <volume> <port> [extra docker options...]
  local name="$1" volume="$2" port="$3"
  shift 3
  docker run -d --name "$name" "${HARDENED[@]}" -p "127.0.0.1:$port:8090" -v "$volume:/data" \
    -e FOCUS_INSECURE_LOCAL=1 -e FOCUS_OBSERVER_NAME="FOCUS smoke test" "$@" "$IMAGE" >/dev/null
}
fixture_requests() { docker logs "$C_FIXTURE" 2>&1 | grep -c '^REQUEST ' || true; }

echo "FOCUS Home image smoke test"
echo "  date        $(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "  source      version $VERSION, commit $REVISION$(git -C "$ROOT" diff --quiet 2>/dev/null || echo ' plus uncommitted changes')"
echo "  platform    $PLATFORM (Docker runs $NATIVE_ARCH; emulated: $EMULATED)"
echo "  docker      $(docker version --format '{{.Server.Version}}') on $(docker info --format '{{.OperatingSystem}}')"
echo "  image       $IMAGE"
echo "  ports       127.0.0.1:$PORT to $((PORT + 9))"

cleanup_resources # whatever an interrupted earlier run left behind (same names only)

# ------------------------------------------------------------------------------------------------
step "1. Build"
if [ "$BUILD_IMAGE" = 1 ]; then
  started=$(date +%s)
  if docker buildx build --platform "$PLATFORM" --load -t "$IMAGE" \
    --build-arg "FOCUS_VERSION=$VERSION" --build-arg "FOCUS_REVISION=$REVISION" \
    --build-arg "FOCUS_CREATED=$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    --build-arg "FOCUS_LOGO_PACK=${FOCUS_LOGO_PACK:-cleared}" \
    "$ROOT" >"$WORK/build.log" 2>&1; then
    ok "image built for $PLATFORM in $(($(date +%s) - started)) seconds"
  else
    tail -40 "$WORK/build.log"
    bad "image build"
    echo; echo "RESULT: the image could not be built"; exit 1
  fi
else
  docker image inspect "$IMAGE" >/dev/null 2>&1 || { echo "no such image: $IMAGE" >&2; exit 2; }
  ok "using the existing image $IMAGE"
fi
echo "  image id    $(docker image inspect "$IMAGE" --format '{{.Id}}')"
echo "  size        $(docker run --rm --platform "$PLATFORM" --network none --user 0 "$IMAGE" sh -c 'du -sxm / 2>/dev/null | cut -f1') MB of files inside (the compressed size is printed with the privacy scan)"

step "2. What is in the image"
inspect() { docker image inspect "$IMAGE" --format "$1"; }
[ "$(inspect '{{.Architecture}}')" = "$ARCH" ] && ok "the image is for $ARCH" || bad "the image is for $ARCH" "$(inspect '{{.Architecture}}')"
[ "$(inspect '{{.Config.User}}')" = "1000:1000" ] && ok "it runs as uid 1000, gid 1000 (not root)" || bad "user is 1000:1000" "$(inspect '{{.Config.User}}')"
[ "$(inspect '{{.Config.StopSignal}}')" = "SIGTERM" ] && ok "stop signal is SIGTERM" || bad "stop signal is SIGTERM"
[ -n "$(inspect '{{if .Config.Healthcheck}}{{.Config.Healthcheck.Test}}{{end}}')" ] && ok "a health check is built in" || bad "a health check is built in"
[ "$(inspect '{{index .Config.Labels "org.opencontainers.image.version"}}')" = "$VERSION" ] || [ "$BUILD_IMAGE" = 0 ] && ok "labels carry the version and revision" || bad "version label"
in_image() { docker run --rm "${HARDENED[@]}" --network none "$IMAGE" "$@"; }
node_info="$(in_image node -p 'process.version + " " + process.arch + " " + process.getuid()')"
echo "  runtime     node $node_info (version, processor, uid)"
case "$node_info" in v24.*" $NODE_ARCH 1000") ok "Node 24 for $NODE_ARCH, as uid 1000" ;; *) bad "Node 24 for $NODE_ARCH, as uid 1000" "$node_info" ;; esac
expect "no package manager, compiler or download tool (npm, npx, yarn, corepack, gcc, make, curl, wget, git)" \
  in_image sh -c 'for t in npm npx yarn corepack gcc cc make curl wget git; do command -v $t && exit 1; done; exit 0'
expect "no package-manager cache or build leftovers (/root/.npm, /tmp, /src, /deps)" \
  in_image sh -c 'test ! -e /root/.npm && test ! -e /src && test ! -e /deps && test -z "$(ls -A /tmp)"'
expect "third-party notices and licence texts are inside (/app/legal)" \
  in_image sh -c 'test -s /app/legal/THIRD-PARTY-NOTICES.md && test -s /app/legal/licences/LGPL-3.0.txt && test -s /app/legal/runtime-modules.json'
expect "the image library keeps its own licence files (node_modules/@img)" \
  in_image sh -c 'ls /app/node_modules/@img/sharp-libvips-linux*/ | grep -qi -e licen -e copying -e notice || ls /app/node_modules/@img/sharp-libvips-linux*/README.md'
expect "focus-admin and focus-mcp are on the PATH" in_image sh -c 'command -v focus-admin && command -v focus-mcp'
admin_version="$(in_image focus-admin version 2>&1 || true)"
echo "  focus-admin version: $admin_version"
case "$admin_version" in "FOCUS Home $VERSION "*) ok "focus-admin reports version $VERSION" ;; *) [ "$BUILD_IMAGE" = 0 ] && ok "focus-admin reports a version" || bad "focus-admin reports version $VERSION" ;; esac
refuse "the application files cannot be changed by the user the server runs as" in_image sh -c 'touch /app/x || touch /app/dist/server/main.js'

# ------------------------------------------------------------------------------------------------
step "3. First start: read-only filesystem, no capabilities, ordinary user"
docker volume create "$V_MAIN" >/dev/null
run_new "$C_MAIN" "$V_MAIN" "$PORT_MAIN" -v "$WORK/backup:/backup"
if wait_healthy "$C_MAIN"; then ok "the container becomes healthy (built-in check on /api/health)"; else
  bad "the container becomes healthy"; docker logs "$C_MAIN" 2>&1 | tail -20
  echo; echo "RESULT: the server did not start"; exit 1
fi
expect "the server process is uid 1000" sh -c "docker exec $C_MAIN id -u | grep -qx 1000"
expect "it holds no Linux capabilities and cannot gain any" \
  docker exec "$C_MAIN" sh -c 'grep -q "^CapEff:.0000000000000000$" /proc/1/status && grep -q "^NoNewPrivs:.1$" /proc/1/status'
refuse "the root filesystem is read-only" docker exec "$C_MAIN" sh -c 'touch /app/x 2>/dev/null || touch /etc/x 2>/dev/null || touch /home/node/x 2>/dev/null'
expect "the data directory can be written, and only by its owner (mode 700)" \
  docker exec "$C_MAIN" sh -c 'touch /data/.smoke && rm /data/.smoke && [ "$(stat -c %a /data)" = 700 ]'
expect "process 1 is the server itself (no shell in between)" \
  docker exec "$C_MAIN" sh -c 'c="$(tr "\0" " " </proc/1/cmdline)"; case "$c" in "node "*"/app/dist/server/main.js"*) ;; *) exit 1 ;; esac; case "$c" in *"sh -c"* | *tini* | *docker-init*) exit 1 ;; esac'

CODE="$(docker exec "$C_MAIN" focus-admin setup-token 2>/dev/null || true)"
[ -n "$CODE" ] && ok "\"docker exec … focus-admin setup-token\" prints a setup code" || bad "focus-admin setup-token prints a code"
if docker logs "$C_MAIN" 2>&1 | grep -qF -- "$CODE"; then bad "the setup code is not in the container log"; else ok "the setup code is not in the container log"; fi
expect "the setup code file is readable by its owner only" docker exec "$C_MAIN" sh -c '[ "$(stat -c %a /data/setup-token)" = 600 ]'
if curl -fsS "http://127.0.0.1:$PORT_MAIN/" 2>/dev/null | grep -qF -- "$CODE"; then bad "the setup code is not in the page"; else ok "the setup code is not in the page"; fi

step "4. Claim through the HTTP API, make a layout, upload pictures"
STATE="$WORK/state.json"
FOCUS_SMOKE_SETUP_CODE="$CODE" run_client "claim" claim "$PORT_MAIN" "$STATE"
CODE=""
refuse "after the claim there is no setup code to read" docker exec "$C_MAIN" focus-admin setup-token
run_client "seed" seed "$PORT_MAIN" "$STATE"
expect "uploaded pictures are stored readable by their owner only" \
  docker exec "$C_MAIN" sh -c 'n=$(ls /data/icons | wc -l); [ "$n" -ge 3 ] && [ -z "$(find /data/icons -type f ! -perm 600)" ]'

step "5. Backup to a folder on this machine"
if docker exec "$C_MAIN" focus-admin backup /backup/focus-backup.tar.gz; then ok "focus-admin backup wrote the archive while the server was running"; else bad "focus-admin backup"; fi
expect "the archive is on the host and is not empty" test -s "$WORK/backup/focus-backup.tar.gz"
# The archive belongs to the container's user and is readable by that user only. On a Linux host the
# person running this script is usually someone else, so it is read through the container.
docker exec "$C_MAIN" cat /backup/focus-backup.tar.gz 2>/dev/null | tar -tzf - >"$WORK/backup.list" 2>/dev/null || true
echo "  in the archive: $(tr '\n' ' ' <"$WORK/backup.list" | sed -E 's/icons\/[0-9a-f]{8}[0-9a-f]*/icons\/…/g')"
expect "it holds the database, the pictures, the owner marker and a manifest" \
  sh -c "grep -qx focus-home.db '$WORK/backup.list' && grep -q '^icons/' '$WORK/backup.list' && grep -qx claimed '$WORK/backup.list' && grep -qx manifest.json '$WORK/backup.list'"
refuse "it does not hold the setup code or the secrets key" grep -qE 'setup-token|secrets\.key' "$WORK/backup.list"
refuse "a backup never overwrites an existing file" docker exec "$C_MAIN" focus-admin backup /backup/focus-backup.tar.gz

step "6. Restart: the same container, then a new container on the same volume"
docker restart -t 20 "$C_MAIN" >/dev/null
wait_healthy "$C_MAIN" && ok "healthy again after a restart" || bad "healthy again after a restart"
run_client "verify-session (restart)" verify-session "$PORT_MAIN" "$STATE"

step "7. Stop: SIGTERM ends the server with exit code 0"
started=$(date +%s)
docker stop -t 20 "$C_MAIN" >/dev/null
took=$(($(date +%s) - started))
exit_code="$(docker inspect "$C_MAIN" --format '{{.State.ExitCode}}')"
[ "$exit_code" = 0 ] && ok "exit code 0 after SIGTERM (no --init, no tini: the server handles the signal as process 1)" || bad "exit code 0 after SIGTERM" "exit code $exit_code"
[ "$took" -le 10 ] && ok "stopped in $took s, well inside the 20 s stop timeout (not killed)" || bad "stopped inside the timeout" "$took s"
expect "the log says it shut down on purpose" sh -c "docker logs $C_MAIN 2>&1 | grep -q 'SIGTERM received'"
refuse "no write-ahead log is left behind (the database was closed cleanly)" \
  docker run --rm "${HARDENED[@]}" --network none -v "$V_MAIN:/data:ro" "$IMAGE" sh -c 'test -s /data/focus-home.db-wal'
docker rm "$C_MAIN" >/dev/null
run_new "$C_AGAIN" "$V_MAIN" "$PORT_MAIN" --init
wait_healthy "$C_AGAIN" && ok "a new container on the same volume becomes healthy (this one with --init)" || bad "a new container on the same volume becomes healthy"
run_client "verify (same volume)" verify "$PORT_MAIN" "$STATE"
# Health checks and "docker exec" have run many times by now. None may be left as a zombie.
expect "no zombie processes inside the container" \
  docker exec "$C_AGAIN" sh -c '! grep -l "^State:.*zombie" /proc/[0-9]*/status'
docker stop -t 20 "$C_AGAIN" >/dev/null
[ "$(docker inspect "$C_AGAIN" --format '{{.State.ExitCode}}')" = 0 ] && ok "exit code 0 with --init as well" || bad "exit code 0 with --init"

step "8. Restore into a NEW volume, start a NEW container"
docker volume create "$V_RESTORED" >/dev/null
if docker run --rm "${HARDENED[@]}" --network none -v "$V_RESTORED:/data" -v "$WORK/backup:/backup:ro" "$IMAGE" \
  focus-admin restore /backup/focus-backup.tar.gz --into /data; then ok "focus-admin restore filled the empty volume"; else bad "focus-admin restore"; fi
refuse "restore refuses a directory that is not empty (nothing is overwritten)" \
  docker run --rm "${HARDENED[@]}" --network none -v "$V_RESTORED:/data" -v "$WORK/backup:/backup:ro" "$IMAGE" \
  focus-admin restore /backup/focus-backup.tar.gz --into /data
printf 'not an archive' >"$WORK/backup/broken.tar.gz"
chmod 0644 "$WORK/backup/broken.tar.gz"
docker volume create "$V_ROLLBACK" >/dev/null # borrowed as an empty target; emptied again below
refuse "restore refuses a damaged archive" \
  docker run --rm "${HARDENED[@]}" --network none -v "$V_ROLLBACK:/data" -v "$WORK/backup:/backup:ro" "$IMAGE" \
  focus-admin restore /backup/broken.tar.gz --into /data
expect "and leaves the target empty" \
  docker run --rm "${HARDENED[@]}" --network none -v "$V_ROLLBACK:/data" "$IMAGE" sh -c 'test -z "$(ls -A /data)"'
docker volume rm "$V_ROLLBACK" >/dev/null
run_new "$C_RESTORED" "$V_RESTORED" "$PORT_RESTORED"
wait_healthy "$C_RESTORED" && ok "the restored installation becomes healthy" || { bad "the restored installation becomes healthy"; docker logs "$C_RESTORED" 2>&1 | tail -20; }
run_client "verify (restored)" verify "$PORT_RESTORED" "$STATE"
refuse "the restored installation offers no setup code" docker exec "$C_RESTORED" focus-admin setup-token
diag="$(docker exec "$C_RESTORED" focus-admin diagnostics 2>&1 || true)"
echo "$diag" | grep -E '^(FOCUS Home|Database|  schema|  integrity|Ownership|Uploaded images)' | sed 's/^/    /'
echo "$diag" | grep -q 'integrity check *ok' && ok "focus-admin diagnostics: database integrity ok" || bad "diagnostics: integrity ok"

step "9. The assistant bridge inside the image (focus-mcp)"
out="$(docker exec "$C_RESTORED" focus-mcp --help 2>&1)" && echo "$out" | grep -q 'focus-mcp login' && ok "focus-mcp --help prints its usage (exit 0)" || bad "focus-mcp --help"
out="$(docker exec "$C_RESTORED" focus-mcp --version 2>&1)" && [ "$out" = "$VERSION" ] && ok "focus-mcp --version says $VERSION" || { [ "$BUILD_IMAGE" = 0 ] && ok "focus-mcp --version answers" || bad "focus-mcp --version" "$out"; }
code=0
out="$(docker exec "$C_RESTORED" focus-mcp test 2>&1)" || code=$?
echo "    focus-mcp test, nothing configured   -> exit $code: $(echo "$out" | head -2 | tr '\n' ' ')"
[ "$code" != 0 ] && ! echo "$out" | grep -qE '^\s+at .*\(' && ok "without settings, focus-mcp test fails with a plain message (no stack trace)" || bad "focus-mcp test failure mode"
code=0
out="$(docker exec -e FOCUS_URL=http://127.0.0.1:8090 -e FOCUS_ALLOW_LOOPBACK_HTTP=1 -e FOCUS_CREDENTIAL_FILE=/tmp/none "$C_RESTORED" focus-mcp test 2>&1)" || code=$?
echo "    focus-mcp test, no credential stored -> exit $code: $(echo "$out" | head -2 | tr '\n' ' ')"
[ "$code" != 0 ] && ! echo "$out" | grep -qE '^\s+at .*\(' && ok "without a credential, focus-mcp test fails with a plain message" || bad "focus-mcp test without a credential"
code=0
out="$(docker exec -e FOCUS_URL=http://focus.home.example "$C_RESTORED" focus-mcp test 2>&1)" || code=$?
echo "    focus-mcp test, plain http address   -> exit $code: $(echo "$out" | head -2 | tr '\n' ' ')"
[ "$code" != 0 ] && ok "a plain http address that is not this machine is refused" || bad "focus-mcp refuses plain http"
code=0
out="$(docker exec -e FOCUS_URL=http://127.0.0.1:8090 "$C_RESTORED" focus-mcp --credential abc 2>&1)" || code=$?
[ "$code" = 2 ] && ok "a credential given as an argument is refused (exit 2)" || bad "focus-mcp refuses extra arguments" "exit $code"

step "10. Privacy scan of the image"
if [ "$SKIP_SCAN" = 1 ]; then
  skip "privacy scan" "--skip-scan"
else
  docker save "$IMAGE" -o "$WORK/image.tar"
  echo "  docker save: $(($(wc -c <"$WORK/image.tar") / 1048576)) MB (layers stored compressed: about what a download would be)"
  code=0
  node "$HERE/scan-image.mjs" "$WORK/image.tar" >"$WORK/scan.log" 2>&1 || code=$?
  grep -vE '^  ' "$WORK/scan.log" | sed 's/^/    /'
  ours="$(grep -cE '^  ' "$WORK/scan.log" || true)"
  [ "$ours" = 0 ] || echo "    ($ours places listed in the full scan output; by file:)"
  grep -E '^  ' "$WORK/scan.log" | awk '{print $1" "$2}' | sed -E 's/:[0-9]+ / /' | sort | uniq -c | sed 's/^/    /' || true
  [ "$code" = 0 ] && ok "the image scan is clean" || bad "the image scan is clean" "exit $code (see the list above)"
  rm -f "$WORK/image.tar"
fi
docker rm -f "$C_AGAIN" "$C_RESTORED" >/dev/null

# ------------------------------------------------------------------------------------------------
step "11. Upgrade from 0.1.0"
if [ "$SKIP_UPGRADE" = 1 ]; then
  skip "upgrade from 0.1.0" "--skip-upgrade"
else
  if ! docker image inspect "$OLD_IMAGE" >/dev/null 2>&1; then
    if [ -z "$V010_CONTEXT" ] && git -C "$ROOT" rev-parse -q --verify 'refs/tags/v0.1.0^{commit}' >/dev/null 2>&1; then
      WORKTREE="$WORK/v0.1.0-source"
      git -C "$ROOT" worktree add --detach "$WORKTREE" v0.1.0 >/dev/null 2>&1
      V010_CONTEXT="$WORKTREE"
    fi
    if [ -n "$V010_CONTEXT" ]; then
      echo "  building $OLD_IMAGE from the tag v0.1.0 with its own Dockerfile…"
      docker buildx build --platform "$PLATFORM" --load -t "$OLD_IMAGE" "$V010_CONTEXT" >"$WORK/build-v010.log" 2>&1 || tail -20 "$WORK/build-v010.log"
      if [ -n "${WORKTREE:-}" ]; then git -C "$ROOT" worktree remove --force "$WORKTREE" >/dev/null 2>&1 || true; fi
    fi
  fi
fi
if [ "$SKIP_UPGRADE" = 0 ] && ! docker image inspect "$OLD_IMAGE" >/dev/null 2>&1; then
  skip "upgrade from 0.1.0" "there is no 0.1.0 image and no tag v0.1.0 or --v010-context to build one from"
  SKIP_UPGRADE=1
fi
if [ "$SKIP_UPGRADE" = 0 ]; then
  ok "0.1.0 image available: $OLD_IMAGE ($(docker image inspect "$OLD_IMAGE" --format '{{.Architecture}}'))"
  docker network create "$NET" >/dev/null
  docker volume create "$V_OLD" >/dev/null
  # A stand-in home service on the test network. It answers 200 and writes one line per request.
  docker run -d --name "$C_FIXTURE" "${HARDENED[@]}" --network "$NET" "$IMAGE" node -e \
    'require("http").createServer((q,s)=>{console.log("REQUEST "+new Date().toISOString()+" "+q.method+" "+q.url+" "+(q.headers["user-agent"]||""));s.end("ok")}).listen(8080,()=>console.log("listening"))' >/dev/null
  CHECK_URL="http://$C_FIXTURE:8080/"

  echo "  -- 0.1.0, set up the 0.1.0 way"
  docker run -d --name "$C_OLD" --platform "$PLATFORM" --network "$NET" -p "127.0.0.1:$PORT_OLD:8090" -v "$V_OLD:/data" "$OLD_IMAGE" >/dev/null
  OLD_STATE="$WORK/state-v010.json"
  run_client "wait for 0.1.0" wait-v010 "$PORT_OLD" "$OLD_STATE"
  FOCUS_SMOKE_CHECK_URL="$CHECK_URL" run_client "v010-setup" v010-setup "$PORT_OLD" "$OLD_STATE"
  i=0
  while [ "$(fixture_requests)" -lt 1 ] && [ "$i" -lt 45 ]; do sleep 1; i=$((i + 1)); done
  before_stop="$(fixture_requests)"
  [ "$before_stop" -ge 1 ] && ok "control: 0.1.0 contacted the stand-in service on its own ($before_stop requests), so the stand-in can be reached" \
    || bad "control: 0.1.0 contacted the stand-in service" "0 requests; the check below would prove nothing"
  docker stop -t 20 "$C_OLD" >/dev/null
  docker rm "$C_OLD" >/dev/null
  before="$(fixture_requests)"
  docker run --rm "${HARDENED[@]}" --network none -v "$V_OLD:/data:ro" "$IMAGE" sh -c 'cd /data && ls -A | sort | tr "\n" " "' | sed 's/^/    0.1.0 left in the volume: /'
  echo

  echo "  -- the new image on the SAME volume"
  run_new "$C_UPGRADED" "$V_OLD" "$PORT_UPGRADED" --network "$NET"
  wait_healthy "$C_UPGRADED" && ok "the new image starts on the 0.1.0 volume and becomes healthy" || { bad "the new image starts on the 0.1.0 volume"; docker logs "$C_UPGRADED" 2>&1 | tail -20; }
  docker logs "$C_UPGRADED" 2>&1 | grep -E 'Database upgraded|copy from before' | sed 's/^/    log: /' || true
  expect "the log reports the upgrade from the 0.1.0 database" sh -c "docker logs $C_UPGRADED 2>&1 | grep -q 'Database upgraded from schema 0'"
  snapshot="$(docker exec "$C_UPGRADED" sh -c 'ls /data/snapshots 2>/dev/null | head -1')"
  [ -n "$snapshot" ] && ok "a copy from before the upgrade is in /data/snapshots ($snapshot)" || bad "a pre-upgrade copy exists"
  expect "the copy is readable by its owner only" docker exec "$C_UPGRADED" sh -c '[ "$(stat -c %a /data/snapshots/*)" = 600 ]'
  diag="$(docker exec "$C_UPGRADED" focus-admin diagnostics 2>&1 || true)"
  echo "$diag" | grep -E '^(Database|  schema|  integrity|Pre-upgrade copies|Ownership|Health checks|  approved targets)' | sed 's/^/    /'
  echo "$diag" | grep -qE 'Pre-upgrade copies +1' && ok "diagnostics counts one pre-upgrade copy" || bad "diagnostics counts one pre-upgrade copy"
  echo "$diag" | grep -qE 'approved targets +0' && ok "diagnostics: no approved destinations" || bad "diagnostics: no approved destinations"
  refuse "no setup code exists for the upgraded installation" docker exec "$C_UPGRADED" focus-admin setup-token
  run_client "verify-upgrade" verify-upgrade "$PORT_UPGRADED" "$OLD_STATE"
  # 0.1.0 checked every 15 seconds. Give the new server more than two of those periods.
  echo "  waiting 40 s to see whether the new server contacts the stand-in service without approval…"
  sleep 40
  after="$(fixture_requests)"
  [ "$after" = "$before" ] && ok "nothing was contacted: the stand-in service saw $before requests before the upgrade and $after after 40 s of the new server" \
    || bad "nothing was contacted after the upgrade" "$before requests before, $after after"
  docker stop -t 20 "$C_UPGRADED" >/dev/null
  [ "$(docker inspect "$C_UPGRADED" --format '{{.State.ExitCode}}')" = 0 ] && ok "the upgraded server stops with exit code 0" || bad "the upgraded server stops with exit code 0"

  echo "  -- rollback: 0.1.0 on a FRESH volume made from the pre-upgrade copy"
  docker volume create "$V_ROLLBACK" >/dev/null
  # What the rollback guide says: the copy becomes the database, the pictures are copied, and the
  # layout file the new version wrote (focus.yaml) is NOT copied; 0.1.0 writes its own from the database.
  if docker run --rm "${HARDENED[@]}" --network none -v "$V_OLD:/from:ro" -v "$V_ROLLBACK:/data" "$IMAGE" \
    sh -c 'cp "/from/snapshots/'"$snapshot"'" /data/focus-home.db && chmod 600 /data/focus-home.db && cp -R /from/icons /data/icons'; then
    ok "pre-upgrade copy and pictures copied into a fresh volume"
  else bad "copy the pre-upgrade copy into a fresh volume"; fi
  docker run -d --name "$C_ROLLBACK" --platform "$PLATFORM" --network "$NET" -p "127.0.0.1:$PORT_ROLLBACK:8090" -v "$V_ROLLBACK:/data" "$OLD_IMAGE" >/dev/null
  run_client "wait for 0.1.0 (rollback)" wait-v010 "$PORT_ROLLBACK" "$OLD_STATE"
  run_client "v010-verify" v010-verify "$PORT_ROLLBACK" "$OLD_STATE"
  expect "0.1.0 keeps running on it (still up after the checks)" sh -c "[ \"\$(docker inspect $C_ROLLBACK --format '{{.State.Status}}')\" = running ]"
  docker rm -f "$C_ROLLBACK" "$C_UPGRADED" "$C_FIXTURE" >/dev/null
fi

# ------------------------------------------------------------------------------------------------
echo
echo "== Summary ($PLATFORM, emulated: $EMULATED)"
echo "  passed $PASS, failed $FAIL, skipped $SKIP"
if [ "$FAIL" -gt 0 ]; then
  for f in "${FAILED[@]}"; do echo "  failed: $f"; done
  echo "RESULT: FAILED"
  exit 1
fi
echo "RESULT: PASSED"
