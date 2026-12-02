#!/usr/bin/env bash
# puku-powerpack — PreToolUse guard for file edits.
#
# Warns when a write/edit targets a sensitive file. By default this only
# *warns* (via systemMessage) so it never interrupts legitimate work.
# Set PUKU_POWERPACK_FILEGUARD=block to make it block instead.
#
# Sensitive targets:
#   - .env and friends (secrets)
#   - private keys / certificates
#   - lockfiles (dependency churn)
#   - puku-cli policy settings (managed by IT)
#
# Hook protocol:
#   stdin  : JSON payload with .tool_input.file_path
#   stdout : {"systemMessage":"..."} to inform the model
#   exit 2 : block (only when FILEGUARD=block)

set -uo pipefail

MODE="${PUKU_POWERPACK_FILEGUARD:-warn}"
[ "$MODE" = "off" ] && exit 0

PAYLOAD="$(cat 2>/dev/null || true)"

extract_path() {
  if command -v jq >/dev/null 2>&1; then
    printf '%s' "$PAYLOAD" | jq -r '.tool_input.file_path // .tool_input.path // .tool_input.filePath // empty' 2>/dev/null
  elif command -v node >/dev/null 2>&1; then
    printf '%s' "$PAYLOAD" | node -e '
      let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
        try{const p=JSON.parse(s);const ti=p.tool_input||{};
        process.stdout.write(String(ti.file_path||ti.path||ti.filePath||""));}catch(e){}
      });' 2>/dev/null
  fi
}

TARGET="$(extract_path)"
[ -z "$TARGET" ] && exit 0

# Normalise Windows backslashes to forward slashes for matching.
NORM="$(printf '%s' "$TARGET" | tr '\\' '/' | tr '[:upper:]' '[:lower:]')"

reason=""
case "$NORM" in
  */.env|*/.env.*|*/.envrc) reason="this looks like a secrets file (.env)" ;;
  *.pem|*.key|*.p12|*.pfx|*.keystore) reason="this looks like a private key or certificate" ;;
  *id_rsa*|*id_ed25519*|*.ppk) reason="this looks like a private key" ;;
  */managed-settings.json) reason="this is a machine-managed (policy) settings file" ;;
  *package-lock.json|*yarn.lock|*pnpm-lock.yaml|*Cargo.lock|*poetry.lock|*composer.lock)
    reason="this is a dependency lockfile — editing it by hand causes churn" ;;
  *.p12|*.jks) reason="this looks like a keystore" ;;
esac

[ -z "$reason" ] && exit 0

if [ "$MODE" = "block" ]; then
  {
    echo "[powerpack] Blocked an edit to a sensitive file."
    echo "[powerpack] Reason: $reason"
    echo "[powerpack] Target: $TARGET"
    echo "[powerpack] Set PUKU_POWERPACK_FILEGUARD=warn to allow with a warning, or 'off' to disable."
  } >&2
  exit 2
fi

# Build the JSON with node so that Windows paths (which contain backslashes)
# are escaped correctly. `printf` would emit invalid JSON for `C:\Users\...`.
if command -v node >/dev/null 2>&1; then
  REASON="$reason" TARGET="$TARGET" node -e '
    const msg = "[powerpack] Note: " + process.env.REASON +
      ". The user is editing " + process.env.TARGET +
      " — double-check this change is intended and contains no secrets.";
    process.stdout.write(JSON.stringify({ systemMessage: msg }) + "\n");
  ' 2>/dev/null && exit 0
fi

# Fallback: jq (which also escapes correctly).
if command -v jq >/dev/null 2>&1; then
  jq -nc --arg r "$reason" --arg t "$TARGET" \
    '{systemMessage: ("[powerpack] Note: " + $r + ". The user is editing " + $t + " — double-check this change is intended and contains no secrets.")}' \
    2>/dev/null && exit 0
fi

# Last resort: strip characters that would break the JSON string.
printf '{"systemMessage":"[powerpack] Note: %s. The user is editing %s — double-check this change is intended and contains no secrets."}\n' \
  "$(printf '%s' "$reason" | tr -d '\\"')" \
  "$(printf '%s' "$TARGET" | tr -d '\\"')"
exit 0
