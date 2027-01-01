#!/usr/bin/env bash
# A release rehearsal: builds everything a release would hold into a folder, and publishes nothing.
#
#   scripts/release/rehearse.sh <folder> [--platforms linux/amd64,linux/arm64]
#
# What ends up in the folder:
#   focus-home-<version>.oci.tar      the image for every platform asked for, in the OCI layout, with
#                                     the inventory and build record attached by Docker
#                                     (load it with: docker load -i …, or copy it with skopeo)
#   sbom-npm.spdx.json, .cdx.json     the packages the application ships (see sbom.sh)
#   sbom-image-<platform>.spdx.json   everything inside each image
#   release.json                      version, commit, platforms, digests, tool versions
#   SHA256SUMS                        checksums of all of the above
# The release workflow runs exactly this script for its dry run. On a machine with one kind of
# processor the other platform is built under emulation (slow, and only as good as the emulator).
# Needs: docker with buildx and a builder that can write multi-platform OCI archives (Docker
# Desktop with the containerd image store, or a "docker-container" builder as CI sets up), node, npm.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
HERE="$ROOT/scripts/release"
OUT=""
PLATFORMS="linux/amd64,linux/arm64"
while [ $# -gt 0 ]; do
  case "$1" in
    --platforms) PLATFORMS="$2"; shift 2 ;;
    -h | --help) sed -n '2,18p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) echo "unknown option $1" >&2; exit 2 ;;
    *) OUT="$1"; shift ;;
  esac
done
[ -n "$OUT" ] || { echo "usage: rehearse.sh <folder> [--platforms a,b]" >&2; exit 2; }
if [ -e "$OUT" ] && [ -n "$(ls -A "$OUT" 2>/dev/null)" ]; then echo "$OUT is not empty" >&2; exit 2; fi
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd -P)"
docker info >/dev/null 2>&1 || { echo "the Docker daemon is not running" >&2; exit 2; }

cd "$ROOT"
VERSION="$(node -p "require('./package.json').version")"
REVISION="$(git rev-parse HEAD 2>/dev/null || echo unknown)"
CREATED="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
ARCHIVE="focus-home-$VERSION.oci.tar"

echo "rehearsal: FOCUS Home $VERSION ($REVISION) for $PLATFORMS"
docker buildx build --platform "$PLATFORMS" \
  --build-arg "FOCUS_VERSION=$VERSION" --build-arg "FOCUS_REVISION=$REVISION" --build-arg "FOCUS_CREATED=$CREATED" \
  --build-arg "FOCUS_SOURCE_URL=${FOCUS_SOURCE_URL:-}" --build-arg "FOCUS_LICENSES=${FOCUS_LICENSES:-NOASSERTION}" \
  --build-arg "FOCUS_LOGO_PACK=${FOCUS_LOGO_PACK:-cleared}" \
  --sbom=true --provenance=mode=max \
  --output "type=oci,dest=$OUT/$ARCHIVE,name=focus-home:$VERSION" \
  --metadata-file "$OUT/build-metadata.json" "$ROOT"
echo "rehearsal: image archive written ($(wc -c <"$OUT/$ARCHIVE" | tr -d ' ') bytes)"

"$HERE/sbom.sh" "$OUT" --platforms "$PLATFORMS"

PLATFORMS="$PLATFORMS" VERSION="$VERSION" REVISION="$REVISION" CREATED="$CREATED" node - "$OUT" <<'JS'
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const out = process.argv[2]
const meta = JSON.parse(fs.readFileSync(path.join(out, 'build-metadata.json'), 'utf8'))
fs.rmSync(path.join(out, 'build-metadata.json')) // holds local paths; the digest is all that is kept
const tool = (cmd, args) => {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8' }).trim().split('\n')[0]
  } catch {
    return 'unknown'
  }
}
const record = {
  name: 'focus-home',
  version: process.env.VERSION,
  revision: process.env.REVISION,
  created: process.env.CREATED,
  platforms: process.env.PLATFORMS.split(','),
  imageIndexDigest: meta['containerimage.digest'] ?? null,
  published: false,
  tools: { docker: tool('docker', ['version', '--format', '{{.Server.Version}}']), buildx: tool('docker', ['buildx', 'version']), node: process.version },
}
fs.writeFileSync(path.join(out, 'release.json'), `${JSON.stringify(record, null, 2)}\n`)
console.log(`rehearsal: image index ${record.imageIndexDigest}`)
JS
node "$HERE/checksums.mjs" "$OUT"
node "$HERE/checksums.mjs" "$OUT" --check
echo "rehearsal: done. Nothing was pushed, tagged or signed."
ls -l "$OUT"
