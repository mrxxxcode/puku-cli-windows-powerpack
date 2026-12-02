#!/usr/bin/env bash
# puku-powerpack — SessionStart hook.
#
# Prints a short environment briefing that is injected into the session as
# additional context, so the model knows the shell, the OS and the git state
# without having to discover it.
#
# Everything here is best-effort: failures are silent.

set -uo pipefail

PAYLOAD="$(cat 2>/dev/null || true)"

HOOK_HOME="${PUKU_HOME:-$HOME/.puku-cli}"

# --- OS / shell --------------------------------------------------------------
case "${OSTYPE:-}" in
  msys|cygwin) OS_DESC="Windows (Git Bash / MSYS2)" ;;
  win32)       OS_DESC="Windows" ;;
  darwin*)     OS_DESC="macOS" ;;
  linux*)      OS_DESC="Linux" ;;
  *)           OS_DESC="${OSTYPE:-unknown}" ;;
esac

SHELL_DESC="unknown"
if [ -n "${MSYSTEM:-}" ]; then
  SHELL_DESC="bash (Git Bash on Windows)"
elif [ -n "${WSL_DISTRO_NAME:-}" ]; then
  SHELL_DESC="bash (WSL: $WSL_DISTRO_NAME)"
elif [ -n "${BASH_VERSION:-}" ]; then
  SHELL_DESC="bash $BASH_VERSION"
fi

# puku-cli's own default shell (can be overridden in settings.json)
PUKU_SHELL="unknown"
if [ -f "$HOOK_HOME/settings.json" ]; then
  if command -v jq >/dev/null 2>&1; then
    PUKU_SHELL="$(jq -r '.defaultShell // "unknown"' "$HOOK_HOME/settings.json" 2>/dev/null || echo unknown)"
  elif command -v node >/dev/null 2>&1; then
    PUKU_SHELL="$(node -e '
      try{const s=require("fs").readFileSync(process.argv[1],"utf8");
      console.log(JSON.parse(s).defaultShell||"unknown");}catch(e){console.log("unknown");}
    ' "$HOOK_HOME/settings.json" 2>/dev/null || echo unknown)"
  fi
fi

# --- git ---------------------------------------------------------------------
GIT_INFO="not a git repository"
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  BRANCH="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo '?')"
  DIRTY=""
  if [ -n "$(git status --porcelain 2>/dev/null)" ]; then DIRTY=" (uncommitted changes)"; fi
  GIT_INFO="branch '$BRANCH'$DIRTY"
fi

# --- mouse -------------------------------------------------------------------
MOUSE="enabled"
[ -n "${PUKU_CLI_DISABLE_MOUSE:-}" ] && MOUSE="disabled"

# --- sandbox -----------------------------------------------------------------
SANDBOX="not enabled"
if [ -n "${PUKU_SANDBOX_ENABLED:-}" ]; then SANDBOX="enabled (env)"; fi

printf '{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"[environment] OS: %s. Shell: %s. puku-cli defaultShell: %s. Git: %s. Mouse tracking: %s. Sandbox: %s."}}\n' \
  "$OS_DESC" "$SHELL_DESC" "$PUKU_SHELL" "$GIT_INFO" "$MOUSE" "$SANDBOX"
exit 0
