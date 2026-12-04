#!/usr/bin/env bash
# puku-powerpack — run the whole test suite.
#
#   bash tests/run-all.sh
#
# Exits non-zero if any suite fails. Each suite is a standalone node script, so
# you can also run them individually (e.g. `node tests/test-patcher.mjs`).

set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"

SUITES=(
  "test-patcher.mjs"
  "test-patcher-hardening.mjs"
  "test-keybindings.mjs"
  "test-replay.mjs"
  "test-settings.mjs"
  "test-hooks.mjs"
  "test-fix-path.mjs"
  "test-srtwin.mjs"
  "test-pp-extras.mjs"
  "test-sandbox-deps.mjs"
  "test-godmode-availability.mjs"
  "test-hosts.mjs"
  "test-credentials.mjs"
  "test-dragdrop.mjs"
  "test-clipboard.mjs"
  "test-themes.mjs"
  "test-model-profiles.mjs"
  "test-swarm.mjs"
  "test-swarm-patches.mjs"
)

FAILED=0
PASSED=0

echo ""
echo "  puku-powerpack test suite"
echo "  root: $ROOT"
echo ""

for suite in "${SUITES[@]}"; do
  if [ ! -f "$HERE/$suite" ]; then
    echo "  MISSING  $suite"
    FAILED=$((FAILED + 1))
    continue
  fi
  echo "  --- $suite"
  if node "$HERE/$suite"; then
    PASSED=$((PASSED + 1))
  else
    FAILED=$((FAILED + 1))
  fi
  echo ""
done

# The fresh-install suite is a shell script, not a node script, because it
# exercises the installer end to end in a throwaway sandbox.
if [ -f "$HERE/test-fresh-install.sh" ]; then
  echo "  --- test-fresh-install.sh"
  if bash "$HERE/test-fresh-install.sh"; then
    PASSED=$((PASSED + 1))
  else
    FAILED=$((FAILED + 1))
  fi
  echo ""
else
  echo "  MISSING  test-fresh-install.sh"
  FAILED=$((FAILED + 1))
fi

# ---------------------------------------------------------------- smoke test
echo "  --- smoke (bin)"
if [ -f "$ROOT/bin/puku-powerpack.mjs" ]; then
  if node "$ROOT/bin/puku-powerpack.mjs" help >/dev/null 2>&1; then
    echo "  \x1b[32m✓\x1b[0m puku-powerpack help"
    PASSED=$((PASSED + 1))
  else
    echo "  \x1b[31m✗\x1b[0m puku-powerpack help"
    FAILED=$((FAILED + 1))
  fi
else
  echo "  MISSING  bin/puku-powerpack.mjs"
  FAILED=$((FAILED + 1))
fi

if [ -f "$ROOT/bin/puku-mode.mjs" ]; then
  if node "$ROOT/bin/puku-mode.mjs" list >/dev/null 2>&1; then
    echo "  \x1b[32m✓\x1b[0m puku-mode list"
    PASSED=$((PASSED + 1))
  else
    echo "  \x1b[31m✗\x1b[0m puku-mode list"
    FAILED=$((FAILED + 1))
  fi
else
  echo "  MISSING  bin/puku-mode.mjs"
  FAILED=$((FAILED + 1))
fi

if [ -f "$ROOT/bin/puku-mouse.mjs" ]; then
  if node "$ROOT/bin/puku-mouse.mjs" status >/dev/null 2>&1; then
    echo "  \x1b[32m✓\x1b[0m puku-mouse status"
    PASSED=$((PASSED + 1))
  else
    echo "  \x1b[31m✗\x1b[0m puku-mouse status"
    FAILED=$((FAILED + 1))
  fi
else
  echo "  MISSING  bin/puku-mouse.mjs"
  FAILED=$((FAILED + 1))
fi

if [ -f "$ROOT/bin/puku-hosts.mjs" ]; then
  if node "$ROOT/bin/puku-hosts.mjs" list >/dev/null 2>&1; then
    echo "  \x1b[32m✓\x1b[0m puku-hosts list"
    PASSED=$((PASSED + 1))
  else
    echo "  \x1b[31m✗\x1b[0m puku-hosts list"
    FAILED=$((FAILED + 1))
  fi
else
  echo "  MISSING  bin/puku-hosts.mjs"
  FAILED=$((FAILED + 1))
fi

if [ -f "$ROOT/bin/puku-secrets.mjs" ]; then
  if node "$ROOT/bin/puku-secrets.mjs" list >/dev/null 2>&1; then
    echo "  \x1b[32m✓\x1b[0m puku-secrets list"
    PASSED=$((PASSED + 1))
  else
    echo "  \x1b[31m✗\x1b[0m puku-secrets list"
    FAILED=$((FAILED + 1))
  fi
else
  echo "  MISSING  bin/puku-secrets.mjs"
  FAILED=$((FAILED + 1))
fi

if [ -f "$ROOT/doctor/check.mjs" ]; then
  # doctor exits non-zero when it finds unconfigured state (expected before
  # `puku-powerpack init`). We only assert that it runs and prints a report.
  DOCTOR_OUT="$(mktemp)"
  node "$ROOT/doctor/check.mjs" >"$DOCTOR_OUT" 2>&1
  if grep -q "puku-cli doctor" "$DOCTOR_OUT"; then
    echo "  \x1b[32m✓\x1b[0m doctor check runs"
    PASSED=$((PASSED + 1))
  else
    echo "  \x1b[31m✗\x1b[0m doctor check runs"
    FAILED=$((FAILED + 1))
  fi
  rm -f "$DOCTOR_OUT"
else
  echo "  MISSING  doctor/check.mjs"
  FAILED=$((FAILED + 1))
fi

echo ""
if [ "$FAILED" -eq 0 ]; then
  echo "  \x1b[32mall $PASSED suites passed\x1b[0m"
  echo ""
  exit 0
fi

echo "  \x1b[31m$FAILED suite(s) failed\x1b[0m (out of $((PASSED + FAILED)))"
echo ""
exit 1
