#!/usr/bin/env bash
# Fresh-install test.
#
# This is the test that proves the toolkit's central promise: someone can
# download it onto a clean machine and it works from the start.
#
# It installs into a throwaway sandbox (a temp PUKU_HOME + a temp bin dir),
# never touching the real ~/.puku-cli, and then verifies:
#
#   1. the config lands in a fresh home
#   2. every template family is present (hooks, skills, agents, packs)
#   3. the hook scripts are LF-only (CRLF breaks bash — see docs/WINDOWS.md)
#   4. the repo pointer is written so the shims can find patch/ and templates/
#   5. settings.json is valid JSON with the correct schema
#   6. a safe command passes the guard
#   7. a destructive command is blocked
#   8. the audit log is written
#   9. init is idempotent
#
#   bash tests/test-fresh-install.sh

set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"

PASSED=0
FAILED=0

ok()   { printf '  \x1b[32m✓\x1b[0m %s\n' "$1"; PASSED=$((PASSED + 1)); }
bad()  { printf '  \x1b[31m✗\x1b[0m %s\n' "$1"; FAILED=$((FAILED + 1)); }
info() { printf '  \x1b[90m·\x1b[0m %s\n' "$1"; }

# The sandbox must be a Windows-native path: MSYS `mktemp` returns /tmp/...,
# which Node on Windows resolves to C:\tmp\... and cannot find. Let Node do
# the mkdir so both bash and Node agree on the location.
SANDBOX_WIN="$(node -e "
  const os = require('os'), fs = require('fs'), path = require('path');
  const d = path.join(os.tmpdir(), 'puku-fresh-' + process.pid);
  fs.mkdirSync(d, { recursive: true });
  process.stdout.write(d);
")"
SANDBOX="$(node -e "
  const fs=require('fs');
  process.stdout.write(fs.realpathSync(process.argv[1]).replace(/\\\\/g,'/'));
" "$SANDBOX_WIN")"
trap 'rm -rf "$SANDBOX"' EXIT

export PUKU_HOME="$SANDBOX/home/.puku-cli"
export PUKU_POWERPACK_BIN="$SANDBOX/home/bin"

echo ""
echo "  \x1b[1mfresh install test\x1b[0m"
echo "  \x1b[90msandbox: $SANDBOX\x1b[0m"

# --------------------------------------------------------------- 1. install

if node "$ROOT/bin/puku-powerpack.mjs" init >"$SANDBOX/init.log" 2>&1; then
  ok "init succeeds on a fresh home"
else
  bad "init failed on a fresh home"
  cat "$SANDBOX/init.log"
  exit 1
fi

if [ -f "$PUKU_HOME/settings.json" ]; then
  ok "settings.json written"
else
  bad "settings.json missing"
fi

for f in keybindings.json mcp.example.json; do
  if [ -f "$PUKU_HOME/$f" ]; then ok "$f written"; else bad "$f missing"; fi
done

# ---------------------------------------------------- 2. template families

count() { ls "$1" 2>/dev/null | wc -l | tr -d ' '; }

HOOKS=$(count "$PUKU_HOME/hooks")
SKILLS=$(count "$PUKU_HOME/skills")
AGENTS=$(count "$PUKU_HOME/agents")
PACKS=$(count "$PUKU_HOME/packs")

if [ "$HOOKS" -ge 5 ]; then ok "hooks installed ($HOOKS)"; else bad "hooks installed ($HOOKS, expected >= 5)"; fi
if [ "$SKILLS" -ge 5 ]; then ok "skills installed ($SKILLS)"; else bad "skills installed ($SKILLS, expected >= 5)"; fi
if [ "$AGENTS" -ge 3 ]; then ok "agents installed ($AGENTS)"; else bad "agents installed ($AGENTS, expected >= 3)"; fi
if [ "$PACKS" -ge 3 ]; then ok "packs installed ($PACKS)"; else bad "packs installed ($PACKS, expected >= 3)"; fi

# --------------------------------------------------------- 3. LF line ends
# Checked with Node rather than grep: MSYS grep's binary-detection heuristics
# report false positives on shell scripts.

if node -e "
  const fs = require('fs');
  const path = require('path');
  const dir = '$PUKU_HOME/hooks';
  const offenders = [];
  for (const f of fs.readdirSync(dir)) {
    const b = fs.readFileSync(path.join(dir, f));
    if (b.includes(13)) offenders.push(f);
  }
  if (offenders.length) throw new Error('CR characters found in: ' + offenders.join(', '));
" 2>"$SANDBOX/crlf.err"; then
  ok "hook scripts are LF-only (CRLF would break bash)"
else
  bad "hook scripts contain CR characters"
  cat "$SANDBOX/crlf.err"
fi

# ------------------------------------------------------------ 4. pointer

if [ -f "$PUKU_HOME/powerpack/root.txt" ]; then
  ok "the toolkit location pointer is written"
else
  bad "the toolkit location pointer is missing"
fi

# ------------------------------------------------------------ 5. settings

if node -e "
  const fs = require('fs');
  const raw = fs.readFileSync('$PUKU_HOME/settings.json', 'utf8').replace(/^\uFEFF/, '');
  const s = JSON.parse(raw);
  if (!s.permissions) throw new Error('no permissions block');
  if (!Array.isArray(s.permissions.allow)) throw new Error('permissions.allow is not an array');
  if (!Array.isArray(s.permissions.deny)) throw new Error('permissions.deny is not an array');
  if (!Array.isArray(s.permissions.ask)) throw new Error('permissions.ask is not an array');
  if (typeof s.attribution?.commit !== 'string') throw new Error('attribution.commit must be a string');
  if (typeof s.attribution?.pr !== 'string') throw new Error('attribution.pr must be a string');
  if (!s.hooks) throw new Error('no hooks block');
  for (const [event, groups] of Object.entries(s.hooks)) {
    if (!Array.isArray(groups)) throw new Error(event + ': not an array');
  }
" 2>"$SANDBOX/settings.err"; then
  ok "settings.json parses and has the correct schema"
else
  bad "settings.json is malformed"
  cat "$SANDBOX/settings.err"
fi

# ----------------------------------------------------------- 6. safe cmd

echo '{"tool_name":"Bash","tool_input":{"command":"ls -la"}}' | bash "$PUKU_HOME/hooks/pre-bash-guard.sh" >/dev/null 2>&1
if [ $? -eq 0 ]; then
  ok "the guard allows a safe command"
else
  bad "the guard blocked a safe command"
fi

# ------------------------------------------------------ 7. destructive cmd

echo '{"tool_name":"Bash","tool_input":{"command":"rm -rf /"}}' | bash "$PUKU_HOME/hooks/pre-bash-guard.sh" >/dev/null 2>&1
if [ $? -eq 2 ]; then
  ok "the guard blocks 'rm -rf /' (exit 2)"
else
  bad "the guard did NOT block 'rm -rf /'"
fi

# ------------------------------------------------------ 7b. PowerShell cmd

echo '{"tool_name":"Bash","tool_input":{"command":"Remove-Item -Recurse -Force C:\\"}}' | bash "$PUKU_HOME/hooks/pre-bash-guard.sh" >/dev/null 2>&1
if [ $? -eq 2 ]; then
  ok "the guard blocks the PowerShell 'Remove-Item -Recurse -Force' spelling"
else
  bad "the guard did NOT block the PowerShell Remove-Item spelling"
fi

# --------------------------------------------------------- 8. audit log

echo '{"tool_name":"Bash","tool_input":{"command":"echo hi"}}' | bash "$PUKU_HOME/hooks/audit-log.sh" >/dev/null 2>&1
if ls "$PUKU_HOME/audit/"*.jsonl >/dev/null 2>&1; then
  ok "the audit log is written"
else
  bad "no audit log was written"
fi

# --------------------------------------------------------- 9. idempotence

node "$ROOT/bin/puku-powerpack.mjs" init >"$SANDBOX/init2.log" 2>&1
if node -e "
  const fs = require('fs');
  const raw = fs.readFileSync('$PUKU_HOME/settings.json', 'utf8').replace(/^\uFEFF/, '');
  const s = JSON.parse(raw);
  for (const key of ['allow', 'deny', 'ask']) {
    const list = s.permissions[key];
    const dup = list.filter((v, i) => list.indexOf(v) !== i);
    if (dup.length) throw new Error('duplicate ' + key + ' rules: ' + dup.join(', '));
  }
" 2>"$SANDBOX/idem.err"; then
  ok "init is idempotent — no duplicated rules"
else
  bad "init duplicated rules"
  cat "$SANDBOX/idem.err"
fi

# --------------------------------------------------------- 10. the shims

for tool in puku-mode puku-mouse puku-powerpack; do
  if [ -f "$PUKU_POWERPACK_BIN/$tool" ] && [ -f "$PUKU_POWERPACK_BIN/$tool.mjs" ] && [ -f "$PUKU_POWERPACK_BIN/$tool.cmd" ]; then
    ok "$tool has a bash launcher, an .mjs copy, and a .cmd wrapper"
  else
    bad "$tool is missing one of its three shim forms"
  fi
done

if [ -f "$PUKU_POWERPACK_BIN/puku-cli.cmd" ]; then
  ok "a puku-cli.cmd shim exists (so puku-cli resolves even without npm's bin dir on PATH)"
else
  bad "no puku-cli.cmd shim was written"
fi

# ------------------------------------------------------------- summary

echo ""
if [ "$FAILED" -eq 0 ]; then
  echo "  \x1b[32m$PASSED passed, 0 failed\x1b[0m"
  echo ""
  exit 0
fi

echo "  \x1b[31m$PASSED passed, $FAILED failed\x1b[0m"
echo ""
exit 1
