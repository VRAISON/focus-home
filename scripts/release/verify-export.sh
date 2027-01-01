#!/usr/bin/env bash
# Proves that a stranger's copy builds: makes the public source export in a temporary folder and,
# using nothing but that folder, installs, checks, builds, tests and builds the image.
#
#   scripts/release/verify-export.sh [options]
#
#   --with-untracked   also export files git does not track yet (a rehearsal before a commit;
#                      a real release is exported from committed files only)
#   --logos <mode>     full | cleared | none (default cleared), passed to the export
#   --skip-image       leave out the image build and its smoke test
#   --log <file>       also write everything to this file
#   --keep             keep the temporary folder (its path is printed)
#
# Steps, each reported as passed or failed (a failed step does not hide the later ones, except
# that nothing can follow a failed install):
#   1 export           node scripts/export-public.mjs (includes the privacy scan of the result)
#   2 contents         no private folders, no git history, no databases in the export
#   3 npm ci           from the export's own lock file
#   4 a-d              the four parts of "npm run check": format, lint, types, unit tests
#   5 npm run build    web, server, focus-admin, focus-mcp
#   6 notices          npm run legal:check
#   7 image            docker build from the export, then the export's own smoke-image.sh on it
# The image is called focus-home-rc-test:export and uses ports 127.0.0.1:18530-18539.
# shellcheck disable=SC2015
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
UNTRACKED=()
LOGOS=cleared
SKIP_IMAGE=0
LOG=""
KEEP=0
while [ $# -gt 0 ]; do
  case "$1" in
    --with-untracked) UNTRACKED=(--with-untracked); shift ;;
    --logos) LOGOS="$2"; shift 2 ;;
    --skip-image) SKIP_IMAGE=1; shift ;;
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

WORK="$(mktemp -d "${TMPDIR:-/tmp}/focus-rc-test-export-XXXXXX")"
WORK="$(cd "$WORK" && pwd -P)"
OUT="$WORK/focus-home"
IMAGE=focus-home-rc-test:export
finish() {
  if [ "$KEEP" = 1 ]; then echo "kept: $WORK" >&2; else rm -rf "$WORK"; fi
}
trap finish EXIT

# Temporary paths say nothing useful and name this machine's folders: shown as <temp>.
tidy() { sed "s#$WORK#<temp>#g"; }
RESULTS=()
FAILS=0
record() { # record <step> <exit code> [note]
  local word=passed
  [ "$2" = 0 ] || { word=FAILED; FAILS=$((FAILS + 1)); }
  [ "$2" = skip ] && { word=skipped; FAILS=$((FAILS - 1)); }
  RESULTS+=("$(printf '%-16s %-8s %s' "$1" "$word" "${3:-}")")
  echo "--> $1: $word ${3:-}"
}
run() { # run <step> <log name> <command...>: output goes to a file; the tail is shown on failure
  local step="$1" file="$WORK/$2.log" code=0 started
  shift 2
  started=$(date +%s)
  echo; echo "== $step: $*" | tidy
  "$@" >"$file" 2>&1 || code=$?
  { [ "$code" = 0 ] && tail -4 "$file" || tail -40 "$file"; } | tidy
  record "$step" "$code" "($(($(date +%s) - started)) s)"
  return "$code"
}

echo "FOCUS Home: does the public export build on its own?"
echo "  date     $(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "  source   commit $(git -C "$ROOT" rev-parse HEAD)$([ -z "$(git -C "$ROOT" status --porcelain)" ] || echo ' plus uncommitted changes')"
echo "  export   logos: $LOGOS; untracked files: $([ ${#UNTRACKED[@]} = 0 ] && echo 'left out (tracked files only)' || echo 'included (rehearsal)')"
echo "  tools    node $(node --version), npm $(npm --version), $(uname -sm)"

echo; echo "== 1 export"
code=0
node "$ROOT/scripts/export-public.mjs" --out "$OUT" --logos "$LOGOS" ${UNTRACKED[@]+"${UNTRACKED[@]}"} >"$WORK/export.log" 2>&1 || code=$?
# The export prints places and kinds only, never the text it found.
head -60 "$WORK/export.log" | tidy
[ "$(wc -l <"$WORK/export.log")" -le 60 ] || echo "  … ($(wc -l <"$WORK/export.log" | tr -d ' ') lines in all)"
case "$code" in
  0) record "1 export" 0 "privacy scan clean" ;;
  1) record "1 export" 1 "the export was written, but its privacy scan has findings (listed above): not ready to publish" ;;
  *) record "1 export" "$code" "the export could not be made"; OUT="" ;;
esac

if [ -n "$OUT" ] && [ -d "$OUT" ]; then
  echo; echo "== 2 contents"
  problems=0
  for p in .git .release data .claude node_modules dist .env; do
    if [ -e "$OUT/$p" ]; then echo "  present but must not be: $p"; problems=$((problems + 1)); fi
  done
  found="$(find "$OUT" \( -name '*.db' -o -name '*.sqlite' -o -name '*.bak' -o -name '.DS_Store' \) ! -path '*/tests/fixtures/*' | sed "s|$OUT/||")"
  if [ -n "$found" ]; then echo "  databases or stray files: $found"; problems=$((problems + 1)); fi
  for p in package.json package-lock.json Dockerfile .dockerignore docker-compose.yml .env.example scripts/release/smoke-image.sh .github/workflows/ci.yml; do
    if [ ! -e "$OUT/$p" ]; then echo "  missing: $p"; problems=$((problems + 1)); fi
  done
  ls "$OUT"/LICENSE* >/dev/null 2>&1 && echo "  licence file: $(cd "$OUT" && ls LICENSE*)" || { echo "  missing: LICENSE"; problems=$((problems + 1)); }
  echo "  $(find "$OUT" -type f | wc -l | tr -d ' ') files, $(du -sh "$OUT" | cut -f1)"
  record "2 contents" "$problems"

  cd "$OUT" || exit 2
  if run "3 npm ci" npm-ci npm ci --no-audit --no-fund; then
    # "npm run check" is these four in a row and stops at the first failure. Run one by one, a
    # failure in the first does not hide the state of the others.
    run "4a format" format npm run format:check
    run "4b lint" lint npm run lint
    run "4c types" types npm run typecheck
    run "4d unit tests" test npm test
    run "5 npm run build" build npm run build
    run "6 notices" legal npm run legal:check
  else
    record "4 checks" skip "npm ci failed"
    record "5 npm run build" skip "npm ci failed"
    record "6 notices" skip "npm ci failed"
  fi

  if [ "$SKIP_IMAGE" = 1 ]; then
    record "7 image" skip "--skip-image"
  elif ! docker info >/dev/null 2>&1; then
    record "7 image" skip "Docker is not running: NOT RUN"
  else
    if run "7 image build" image-build docker build -t "$IMAGE" --build-arg "FOCUS_VERSION=$(node -p "require('./package.json').version")" --build-arg FOCUS_REVISION=export "$OUT"; then
      echo "  image: $(docker image inspect "$IMAGE" --format '{{.Architecture}}, {{.Size}} bytes')"
      if [ -x "$OUT/scripts/release/smoke-image.sh" ]; then
        run "7 image smoke" image-smoke "$OUT/scripts/release/smoke-image.sh" --image "$IMAGE" --port 18530
        grep -E '^\s+(FAIL|skip)|passed [0-9]+, failed' "$WORK/image-smoke.log" | sed 's/^/    /'
      else
        record "7 image smoke" skip "the export has no scripts/release/smoke-image.sh"
      fi
    fi
  fi
  cd "$ROOT" || exit 2
fi

echo
echo "== Summary"
for r in "${RESULTS[@]}"; do echo "  $r"; done
if [ "$FAILS" -gt 0 ]; then echo "RESULT: $FAILS step(s) failed"; exit 1; fi
echo "RESULT: PASSED"
