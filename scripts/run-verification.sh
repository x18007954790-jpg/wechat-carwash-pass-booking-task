#!/usr/bin/env bash
# Re-run every recorded check and keep raw output plus exit codes.
# Logs are sanitised so no host name, user name or absolute local path leaks.
# This script only writes the check logs; the four-gate self-check needs a
# clean git work tree and is run separately:
#   python tools/verify_delivery.py .        (raw output -> verification/four-gates.log)
# Set RUN_FOUR_GATES=1 to append it to this run as well (dirty tree expected
# while logs are being regenerated, so G4 reports dirty until committed).
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
mkdir -p verification

sanitize() {
  sed -E \
    -e 's#[A-Za-z]:[\\/][^ "'"'"']*delivery-18729#<delivery-root>#g' \
    -e 's#/c/[^ "'"'"']*delivery-18729#<delivery-root>#g' \
    -e 's#[A-Za-z]:[\\/][^ "'"'"']*[/\\]WorkBuddy[/\\][^ "'"'"']*#<local-path>#g'
}

run() {
  name="$1"; shift
  tmp="verification/.tmp-$name"
  { echo "\$ $*"; "$@" 2>&1; ec=$?; echo "exit code: $ec"; } > "$tmp"
  ec=$(tail -n 1 "$tmp" | sed 's/^exit code: //')
  sanitize < "$tmp" > "verification/$name.log"
  rm -f "$tmp"
  echo "$name -> exit $ec"
}

{
  echo "date: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "os: $(uname -s -r -m) (host name omitted)"
  echo "node: $(node --version)"
  echo "git: $(git --version)"
  echo "python: $(python --version 2>&1)"
  echo "delivery root: <delivery-root> (all paths in logs are relative to it)"
  echo "npm dependencies: none (Node.js built-ins only)"
  echo "network used by checks: none (deterministic injected gateway; page smoke stubs wx.request)"
} > verification/environment.txt

run solution node verifier/verify.js solution/miniprogram/services/bookingService.js
run checks node verifier/verify.js solution/miniprogram/services/bookingService.js --verbose
run solution-repeat node verifier/verify.js solution/miniprogram/services/bookingService.js
run fixtures node verifier/verify.js --fixtures
run stub node verifier/verify.js workspace/miniprogram/services/bookingService.js
run cheat node verifier/verify.js verifier/cheat-impl.js
run cheat-dynamic node verifier/verify.js verifier/dynamic-cheat-probe.js
run smoke node scripts/smoke.js
run page-smoke node scripts/page-smoke.js
run mutants-make node scripts/make_mutants.js
run mutants-run node scripts/run_mutants.js
if [ "${RUN_FOUR_GATES:-0}" = "1" ]; then
  run four-gates python tools/verify_delivery.py "$ROOT"
fi
