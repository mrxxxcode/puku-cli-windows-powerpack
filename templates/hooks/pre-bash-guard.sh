#!/usr/bin/env bash
# puku-powerpack — PreToolUse guard for shell commands.
#
# Fires before any Bash/PowerShell tool call. Reads the hook payload as JSON on
# stdin and can BLOCK the command (exit 2, or "decision":"block" on stdout).
#
# Design goals:
#   - Windows-aware: catches both POSIX (`rm -rf /`) and PowerShell
#     (`Remove-Item -Recurse -Force C:\`) foot-guns.
#   - Fails OPEN by default: if anything in this script errors, the command
#     still runs. A broken guard must never brick the user's terminal.
#   - Escape hatch: set PUKU_POWERPACK_GUARD=off to disable blocking entirely
#     (still logs). Set PUKU_POWERPACK_GUARD=warn to downgrade blocks to
#     warnings.
#
# Hook protocol (per puku.sh/docs/puku-cli/hooks):
#   stdin  : JSON payload, e.g. { "tool_name":"Bash", "tool_input":{"command":"..."} }
#   exit 0 : continue
#   exit 2 : block; stderr is shown to the user
#   stdout : optional JSON, e.g. {"decision":"block","reason":"..."}
#
# IMPORTANT: use absolute paths in the settings.json `command` field, because
# puku-cli may run hooks from any working directory.

set -uo pipefail

PAYLOAD="$(cat 2>/dev/null || true)"

# --- extract the command string ---------------------------------------------
# Prefer jq; fall back to node (guaranteed present — puku-cli is a Node app).
extract_command() {
  if command -v jq >/dev/null 2>&1; then
    printf '%s' "$PAYLOAD" | jq -r '.tool_input.command // .tool_input.cmd // empty' 2>/dev/null
  elif command -v node >/dev/null 2>&1; then
    printf '%s' "$PAYLOAD" | node -e '
      let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
        try{const p=JSON.parse(s);const ti=p.tool_input||{};
        const c=ti.command||ti.cmd||ti.script||"";
        process.stdout.write(String(c));}catch(e){}
      });' 2>/dev/null
  fi
}

CMD="$(extract_command)"

[ -z "$CMD" ] && exit 0

# --- guard switches ----------------------------------------------------------
GUARD="${PUKU_POWERPACK_GUARD:-on}"
[ "$GUARD" = "off" ] && exit 0

# --- destructive-pattern detection ------------------------------------------
# One pattern per line. Each is matched case-insensitively against the command.
# Patterns are kept deliberately specific: a guard that blocks ordinary work
# gets disabled by the user, and then it protects nothing.
BLOCK_PATTERNS='rm[[:space:]]+-[rRfF]{2,}[/ ]*(/|~|\$HOME|\*)?[[:space:]]*$
rm[[:space:]]+--(recursive|force)[^|;]*(/|~)
rm[[:space:]]+-[rRfF]+[^|;]*/(home|Users|etc|var|usr|opt|bin|sbin)(/[^|;]*)?[[:space:]]*$
Remove-Item[^|;]*-[Rr]ecurse[^|;]*-[Ff]orce[^|;]*[A-Za-z]:[\\/]
Remove-Item[^|;]*-[Rr]ecurse[^|;]*-[Ff]orce[^|;]*-Path[^|;]*["'"'"']?[A-Za-z]:[\\/]
del[[:space:]]+/[fF][[:space:]]+/[sS][[:space:]]+/[qQ][[:space:]]+[A-Za-z]:[\\/]
(rd|rmdir)[[:space:]]+/[sS][[:space:]]+/[qQ][[:space:]]+[A-Za-z]:[\\/]
:[[:space:]]*\(\)[[:space:]]*\{[[:space:]]*:\|:&[[:space:]]*\}\s*;\s*$
mkfs(\.[A-Za-z0-9]+)?[[:space:]]
format[[:space:]]+[A-Za-z]:|diskpart|dd[[:space:]]+if=.*of=/dev/
chmod[[:space:]]+-R[[:space:]]+777[[:space:]]+/|chown[[:space:]]+-R[^|;]*[[:space:]]+/
>[[:space:]]*/dev/(sd|nvme|hd)|of=/dev/(sd|nvme|hd)
Set-ExecutionPolicy[[:space:]]+Unrestricted
git[[:space:]]+push[[:space:]]+(--force|-f)[^|;]*[[:space:]]+(main|master)
git[[:space:]]+reset[[:space:]]+--hard[^|;]*&&[^|;]*git[[:space:]]+clean
'

reason_for() {
  case "$1" in
    *rm*"-rf"*/*|*"rm -rf"*/*|*"rm -fr"*/*|*"rm --recursive"*) echo "recursive force-delete of a root or home path" ;;
    *Remove-Item*) echo "recursive force-delete of a drive root" ;;
    *mkfs*|*format*|*diskpart*|*"dd if="*) echo "raw disk operation" ;;
    *"del /f"*|*"rd /s"*|*"rmdir /s"*) echo "recursive force-delete of a drive root" ;;
    *chmod*-R*777*|*chown*-R*) echo "recursive permission change across a whole tree" ;;
    *"git push"*--force*|*"git push"*"-f"*) echo "force-push to main" ;;
    *"git reset"*--hard*) echo "hard reset combined with a clean" ;;
    *Set-ExecutionPolicy*) echo "disabling PowerShell execution policy machine-wide" ;;
    *) echo "destructive shell operation" ;;
  esac
}

# Normalise whitespace so multi-line commands are matched too.
FLAT="$(printf '%s' "$CMD" | tr '\n\r\t' '   ')"

MATCHED=""
# Read the pattern list line by line — a newline-delimited list cannot be
# confused by the `|` alternations inside each pattern.
while IFS= read -r pat; do
  [ -z "$pat" ] && continue
  # shellcheck disable=SC2254
  if printf '%s' "$FLAT" | grep -qiE -- "$pat"; then
    MATCHED="$pat"
    break
  fi
done <<< "$BLOCK_PATTERNS"

if [ -n "$MATCHED" ]; then
  REASON="$(reason_for "$FLAT")"
  if [ "$GUARD" = "warn" ]; then
    # Build the JSON with node so nothing in the message can break it.
    if command -v node >/dev/null 2>&1; then
      REASON="$REASON" node -e '
        const r = process.env.REASON;
        process.stdout.write(JSON.stringify({
          systemMessage: "[powerpack] WARNING: this command looks destructive (" + r + "). Review it before running."
        }) + "\n");
      ' 2>/dev/null && exit 0
    fi
    printf '{"systemMessage":"[powerpack] WARNING: this command looks destructive (%s). Review it before running."}\n' \
      "$(printf '%s' "$REASON" | tr -d '\\"')"
    exit 0
  fi
  # Block: exit 2 makes puku-cli show stderr as the error.
  {
    echo "[powerpack] Blocked a destructive shell command."
    echo "[powerpack] Reason: $REASON"
    echo "[powerpack] Command was: ${FLAT:0:200}"
    echo "[powerpack] To allow it anyway, set PUKU_POWERPACK_GUARD=off (or 'warn' to downgrade to a warning)."
  } >&2
  exit 2
fi

exit 0
