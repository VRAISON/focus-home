#!/usr/bin/env bash
# Starts the two Compose examples as they are written and checks that each one works:
#   docker-compose.yml                   plain http on the home network
#   deploy/compose.reverse-proxy.yml     https through Caddy, with deploy/Caddyfile.example
#
#   scripts/release/smoke-compose.sh [--log <file>] [--keep]
#
# The examples are used unchanged. A small extra file (written to a temporary folder) only renames
# what they create, so that nothing here can touch a real installation: containers are called
# "focus-rc-test-compose-*", the projects "focus-rc-test-simple" and "focus-rc-test-proxy", the
# image "focus-home-rc-test:compose", and the ports are 127.0.0.1:18520 to 18522.
# Only those are removed afterwards (docker compose down for the two projects). Nothing is pruned.
# Needs: docker with the compose plugin, curl, node.
# shellcheck disable=SC2015
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
HERE="$ROOT/scripts/release"
LOG=""
KEEP=0
while [ $# -gt 0 ]; do
  case "$1" in
    --log) LOG="$2"; shift 2 ;;
    --keep) KEEP=1; shift ;;
    -h | --help) sed -n '2,14p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
done
if [ -n "$LOG" ]; then
  mkdir -p "$(dirname "$LOG")"
  exec > >(tee "$LOG") 2>&1
fi
docker compose version >/dev/null 2>&1 || { echo "docker compose is not available" >&2; exit 2; }

WORK="$(mktemp -d "${TMPDIR:-/tmp}/focus-rc-test-compose-XXXXXX")"
WORK="$(cd "$WORK" && pwd -P)"
P_SIMPLE=focus-rc-test-simple
P_PROXY=focus-rc-test-proxy
PORT_HTTP=18520
PORT_TLS=18521
PORT_REDIRECT=18522
NAME=focus.home.example
ORIGIN="https://$NAME:$PORT_TLS"

PASS=0
FAIL=0
FAILED=()
ok() { PASS=$((PASS + 1)); echo "  ok    $1"; }
bad() { FAIL=$((FAIL + 1)); FAILED+=("$1"); echo "  FAIL  $1${2:+: $2}"; }
step() { echo; echo "== $1"; }

# Renames only. Every setting that matters comes from the example files.
cat >"$WORK/simple.override.yml" <<EOF
services:
  focus-home:
    image: focus-home-rc-test:compose
    container_name: focus-rc-test-compose-simple
EOF
cat >"$WORK/proxy.override.yml" <<EOF
services:
  focus-home:
    image: focus-home-rc-test:compose
    container_name: focus-rc-test-compose-proxied
  proxy:
    container_name: focus-rc-test-compose-caddy
EOF
simple() { FOCUS_PUBLISH="127.0.0.1:$PORT_HTTP" docker compose -p "$P_SIMPLE" --project-directory "$ROOT" -f "$ROOT/docker-compose.yml" -f "$WORK/simple.override.yml" "$@"; }
proxy() {
  # The example Caddyfile is used as it is (the guide says to copy it to deploy/Caddyfile first).
  FOCUS_CADDYFILE="$ROOT/deploy/Caddyfile.example" FOCUS_PUBLIC_ORIGIN="$ORIGIN" FOCUS_HTTPS_PUBLISH="127.0.0.1:$PORT_TLS" FOCUS_HTTP_PUBLISH="127.0.0.1:$PORT_REDIRECT" \
    docker compose -p "$P_PROXY" --project-directory "$ROOT/deploy" -f "$ROOT/deploy/compose.reverse-proxy.yml" -f "$WORK/proxy.override.yml" "$@"
}
finish() {
  local code=$?
  if [ "$KEEP" = 0 ]; then
    simple down --volumes --timeout 20 >/dev/null 2>&1 || true
    proxy down --volumes --timeout 20 >/dev/null 2>&1 || true
    rm -rf "$WORK"
  fi
  exit "$code"
}
trap finish EXIT
trap 'exit 130' INT TERM
wait_healthy() {
  local c="$1" i=0
  while [ "$i" -lt 120 ]; do
    [ "$(docker inspect "$c" --format '{{if .State.Health}}{{.State.Health.Status}}{{end}}' 2>/dev/null)" = healthy ] && return 0
    sleep 1
    i=$((i + 1))
  done
  return 1
}

echo "FOCUS Home Compose examples"
echo "  date      $(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "  docker    $(docker version --format '{{.Server.Version}} {{.Server.Os}}/{{.Server.Arch}}'), compose $(docker compose version --short)"
simple down --volumes >/dev/null 2>&1 || true
proxy down --volumes >/dev/null 2>&1 || true

# ------------------------------------------------------------------------------------------------
step "1. docker-compose.yml (plain http)"
if simple up -d --build >"$WORK/simple-up.log" 2>&1; then ok "docker compose up -d --build"; else tail -30 "$WORK/simple-up.log"; bad "docker compose up -d --build"; exit 1; fi
C=focus-rc-test-compose-simple
wait_healthy "$C" && ok "the container becomes healthy (Compose health check)" || { bad "healthy"; docker logs "$C" 2>&1 | tail -20; }
hc() { docker inspect "$C" --format "$1"; }
[ "$(hc '{{.HostConfig.ReadonlyRootfs}}')" = true ] && ok "read-only root filesystem" || bad "read-only root filesystem"
[ "$(hc '{{.HostConfig.CapDrop}}')" = "[ALL]" ] && ok "all capabilities dropped" || bad "all capabilities dropped" "$(hc '{{.HostConfig.CapDrop}}')"
hc '{{.HostConfig.SecurityOpt}}' | grep -q no-new-privileges && ok "no-new-privileges" || bad "no-new-privileges"
[ "$(hc '{{.HostConfig.RestartPolicy.Name}}')" = unless-stopped ] && ok "restart policy unless-stopped" || bad "restart policy"
hc '{{range .Mounts}}{{.Type}}:{{.Name}}:{{.Destination}} {{end}}' | grep -q "volume:${P_SIMPLE}_focus-data:/data" && ok "one named volume, mounted at /data" || bad "named volume at /data" "$(hc '{{range .Mounts}}{{.Type}}:{{.Name}}:{{.Destination}} {{end}}')"
[ "$(docker exec "$C" id -u)" = 1000 ] && ok "runs as uid 1000" || bad "runs as uid 1000"
docker logs "$C" 2>&1 | grep -q 'FOCUS_INSECURE_LOCAL=1' && ok "the log warns that plain http sign-in is allowed" || bad "the log warns about FOCUS_INSECURE_LOCAL"
STATE="$WORK/simple-state.json"
CODE="$(docker exec "$C" focus-admin setup-token 2>/dev/null || true)"
out="$(FOCUS_SMOKE_SETUP_CODE="$CODE" node "$HERE/smoke-client.mjs" claim --base "http://127.0.0.1:$PORT_HTTP" --state "$STATE" 2>&1)" \
  && ok "the documented first steps work: setup-token, then claim over http ($(echo "$out" | grep -c '^\s*ok') checks)" \
  || { echo "$out"; bad "claim over http"; }
CODE=""
simple down --timeout 20 >/dev/null 2>&1
simple up -d >/dev/null 2>&1
wait_healthy "$C" && ok "down and up again: healthy" || bad "down and up again"
out="$(node "$HERE/smoke-client.mjs" verify-owner --base "http://127.0.0.1:$PORT_HTTP" --state "$STATE" 2>&1)" \
  && ok "the owner still signs in after down/up (the volume kept the data)" || { echo "$out"; bad "owner signs in after down/up"; }
simple down --volumes --timeout 20 >/dev/null 2>&1 && ok "docker compose down" || bad "docker compose down"

# ------------------------------------------------------------------------------------------------
step "2. deploy/compose.reverse-proxy.yml + deploy/Caddyfile.example (https)"
if proxy up -d --build >"$WORK/proxy-up.log" 2>&1; then ok "docker compose -f deploy/compose.reverse-proxy.yml up -d --build"; else tail -30 "$WORK/proxy-up.log"; bad "compose up (reverse proxy)"; exit 1; fi
C=focus-rc-test-compose-proxied
CADDY=focus-rc-test-compose-caddy
wait_healthy "$C" && ok "FOCUS Home becomes healthy" || { bad "healthy"; docker logs "$C" 2>&1 | tail -20; }
[ -z "$(docker port "$C" 2>/dev/null)" ] && ok "FOCUS Home publishes no port of its own (only the proxy is reachable)" || bad "no published port on focus-home"
docker inspect "$CADDY" --format '{{.HostConfig.CapDrop}} {{.HostConfig.CapAdd}} {{.HostConfig.ReadonlyRootfs}}' | grep -qE '^\[ALL\] \[(CAP_)?NET_BIND_SERVICE\] true$' \
  && ok "the proxy runs read-only with one capability (NET_BIND_SERVICE)" || bad "proxy hardening" "$(docker inspect "$CADDY" --format '{{.HostConfig.CapDrop}} {{.HostConfig.CapAdd}} {{.HostConfig.ReadonlyRootfs}}')"
docker logs "$C" 2>&1 | grep -q 'FOCUS_INSECURE_LOCAL' && bad "FOCUS_INSECURE_LOCAL is not set behind the proxy" || ok "FOCUS_INSECURE_LOCAL is not set behind the proxy"
# Caddy makes its own certificate authority for the placeholder name ("tls internal").
i=0
until docker exec "$CADDY" test -s /data/caddy/pki/authorities/local/root.crt 2>/dev/null || [ "$i" -ge 30 ]; do sleep 1; i=$((i + 1)); done
docker exec "$CADDY" cat /data/caddy/pki/authorities/local/root.crt >"$WORK/root.crt" 2>/dev/null || true
web() { curl -sS --max-time 20 --cacert "$WORK/root.crt" --resolve "$NAME:$PORT_TLS:127.0.0.1" "$@"; }
i=0
until web -o /dev/null "$ORIGIN/api/health" 2>/dev/null || [ "$i" -ge 30 ]; do sleep 1; i=$((i + 1)); done
[ "$(web "$ORIGIN/api/health")" = '{"ok":true}' ] && ok "https://$NAME answers /api/health through the proxy, certificate verified" || bad "https through the proxy"
web "$ORIGIN/" | grep -qi '<!doctype html' && ok "the page is served through the proxy" || bad "the page is served through the proxy"
code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 -H "Host: $NAME" "http://127.0.0.1:$PORT_REDIRECT/")"
case "$code" in 301 | 308) ok "plain http on the proxy is redirected to https ($code)" ;; *) bad "http is redirected to https" "HTTP $code" ;; esac

PASSWORD_FILE="$WORK/claim.json"
node -e '
  const fs = require("fs"), crypto = require("crypto")
  const password = "smoke-" + crypto.randomBytes(18).toString("base64url")
  fs.writeFileSync(process.argv[1], JSON.stringify({ code: process.env.CODE, password }), { mode: 0o600 })
  fs.writeFileSync(process.argv[2], JSON.stringify({ password }), { mode: 0o600 })
  fs.writeFileSync(process.argv[3], JSON.stringify({ password: "wrong-" + crypto.randomUUID() }), { mode: 0o600 })
' "$PASSWORD_FILE" "$WORK/login.json" "$WORK/wrong.json" </dev/null
CODE="$(docker exec "$C" focus-admin setup-token 2>/dev/null)" node -e '
  const fs = require("fs"); const f = process.argv[1]
  fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f)), code: process.env.CODE }), { mode: 0o600 })
' "$PASSWORD_FILE"
post() { # post <path> <body file> <origin> [extra curl options]
  local path="$1" body="$2" origin="$3"
  shift 3
  web -o "$WORK/answer.json" -D "$WORK/headers.txt" -w '%{http_code}' -X POST -H 'x-focus: 1' -H 'content-type: application/json' \
    -H "origin: $origin" --data "@$body" "$@" "$ORIGIN$path"
}
code="$(post /api/setup "$PASSWORD_FILE" https://elsewhere.example)"
[ "$code" = 403 ] && ok "a claim sent from another site's page is refused (403)" || bad "a claim from another origin is refused" "HTTP $code"
code="$(post /api/setup "$PASSWORD_FILE" "$ORIGIN")"
[ "$code" = 200 ] && ok "the owner claims the installation over https" || bad "claim over https" "HTTP $code $(head -c 200 "$WORK/answer.json")"
cookie="$(grep -i '^set-cookie:' "$WORK/headers.txt" | head -1)"
echo "$cookie" | grep -qi '; *secure' && echo "$cookie" | grep -qi 'httponly' && echo "$cookie" | grep -qi 'samesite=strict' \
  && ok "the sign-in cookie is Secure, HttpOnly and SameSite=Strict" || bad "cookie flags" "$(echo "$cookie" | sed -E 's/=[^;]*/=…/')"
code="$(post /api/login "$WORK/login.json" "$ORIGIN")"
[ "$code" = 200 ] && ok "sign-in over https works" || bad "sign-in over https" "HTTP $code"
code="$(post /api/login "$WORK/wrong.json" "$ORIGIN")"
[ "$code" = 401 ] && ok "a wrong password is refused (401)" || bad "a wrong password is refused" "HTTP $code"
# Straight to the container, past the proxy, pretending to be https: the headers must not be believed.
docker run --rm --name focus-rc-test-compose-probe --network "${P_PROXY}_proxy" --entrypoint wget "$(docker inspect "$CADDY" --format '{{.Config.Image}}')" \
  -q -O - -S --header 'x-focus: 1' --header 'content-type: application/json' --header 'x-forwarded-proto: https' \
  --post-data '{"password":"x"}' http://focus-home:8090/api/login >"$WORK/direct.txt" 2>&1 || true
grep -q 'HTTP/1.1 400' "$WORK/direct.txt" \
  && ok "another container on the network that claims \"this was https\" is not believed (400: sign-in needs https)" \
  || bad "forwarded headers from an untrusted address are not believed" "$(grep 'HTTP/' "$WORK/direct.txt" | head -1)"
proxy down --volumes --timeout 20 >/dev/null 2>&1 && ok "docker compose down" || bad "docker compose down"

echo
echo "== Summary"
echo "  passed $PASS, failed $FAIL"
if [ "$FAIL" -gt 0 ]; then
  for f in "${FAILED[@]}"; do echo "  failed: $f"; done
  echo "RESULT: FAILED"
  exit 1
fi
echo "RESULT: PASSED"
