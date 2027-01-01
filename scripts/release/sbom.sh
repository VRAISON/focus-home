#!/usr/bin/env bash
# Writes the dependency inventory (SBOM) for a release into a folder.
#
#   scripts/release/sbom.sh <folder> [--platforms linux/amd64,linux/arm64] [--skip-image]
#
# Two inventories, because they answer different questions:
#   sbom-npm.spdx.json, sbom-npm.cdx.json
#       The packages the application ships, from package-lock.json, without build and test tools.
#       Made by npm itself ("npm sbom"); needs nothing else.
#   sbom-image-<os>-<processor>.spdx.json
#       Everything inside the container image for that processor: the Debian packages and Node from
#       the base image as well as the application. Made by Docker's own scanner while building
#       ("docker buildx build --sbom"), which downloads the image docker/buildkit-syft-scanner.
#       Needs Docker; another processor than this machine's is built under emulation.
# Nothing is pushed or uploaded. The image inventory is not written when Docker is missing or
# --skip-image is given; the release workflow writes it on a hosted runner in that case.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
OUT=""
PLATFORMS=""
SKIP_IMAGE=0
while [ $# -gt 0 ]; do
  case "$1" in
    --platforms) PLATFORMS="$2"; shift 2 ;;
    --skip-image) SKIP_IMAGE=1; shift ;;
    -h | --help) sed -n '2,17p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) echo "unknown option $1" >&2; exit 2 ;;
    *) OUT="$1"; shift ;;
  esac
done
[ -n "$OUT" ] || { echo "usage: sbom.sh <folder> [--platforms a,b] [--skip-image]" >&2; exit 2; }
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd -P)"

cd "$ROOT"
# From the lock file alone, so the result does not depend on what happens to be installed.
npm sbom --package-lock-only --omit dev --sbom-format spdx >"$OUT/sbom-npm.spdx.json"
npm sbom --package-lock-only --omit dev --sbom-format cyclonedx >"$OUT/sbom-npm.cdx.json"
echo "sbom: npm packages -> sbom-npm.spdx.json ($(node -p "JSON.parse(require('fs').readFileSync('$OUT/sbom-npm.spdx.json','utf8')).packages.length") packages), sbom-npm.cdx.json"

if [ "$SKIP_IMAGE" = 1 ]; then
  echo "sbom: image inventory skipped (--skip-image)"
  exit 0
fi
if ! docker info >/dev/null 2>&1; then
  echo "sbom: Docker is not running, so the image inventory was NOT written (it is written by the release workflow)"
  exit 0
fi
[ -n "$PLATFORMS" ] || PLATFORMS="linux/$(docker version --format '{{.Server.Arch}}')"
VERSION="$(node -p "require('./package.json').version")"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/focus-rc-test-sbom-XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
IFS=',' read -r -a LIST <<<"$PLATFORMS"
for platform in "${LIST[@]}"; do
  name="${platform//\//-}"
  # "type=local" writes the image's files and, beside them, the scanner's result. Only the
  # result is kept.
  docker buildx build --platform "$platform" --sbom=true --provenance=false \
    --build-arg "FOCUS_VERSION=$VERSION" --build-arg "FOCUS_LOGO_PACK=${FOCUS_LOGO_PACK:-cleared}" \
    --output "type=local,dest=$WORK/$name" "$ROOT" >"$WORK/$name.log" 2>&1 || { tail -20 "$WORK/$name.log"; exit 1; }
  found="$(find "$WORK/$name" -maxdepth 2 -name 'sbom*.spdx.json' | head -1)"
  [ -n "$found" ] || { echo "sbom: the build for $platform wrote no inventory" >&2; exit 1; }
  cp "$found" "$OUT/sbom-image-$name.spdx.json"
  chmod -R u+w "$WORK/$name" && rm -rf "${WORK:?}/$name"
  echo "sbom: image for $platform -> sbom-image-$name.spdx.json ($(node -p "(JSON.parse(require('fs').readFileSync('$OUT/sbom-image-$name.spdx.json','utf8')).predicate?.packages ?? JSON.parse(require('fs').readFileSync('$OUT/sbom-image-$name.spdx.json','utf8')).packages).length") packages)"
done
