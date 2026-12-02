#!/usr/bin/env bash
# puku-powerpack — Stop hook.
#
# Runs when the model finishes responding. Adds a short, situational nudge as
# additional context so the next turn starts from a good place.
#
# It is intentionally quiet: it only speaks when there is something genuinely
# worth saying, and it never blocks or approves anything.
#
# Set PUKU_POWERPACK_TIPS=off to disable.

set -uo pipefail

[ "${PUKU_POWERPACK_TIPS:-on}" = "off" ] && exit 0

PAYLOAD="$(cat 2>/dev/null || true)"

TIP=""

# Tip: if there are uncommitted changes and the last message mentioned tests
# or commits, remind about the commit flow.
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  if [ -n "$(git status --porcelain 2>/dev/null)" ]; then
    TIP="There are uncommitted changes in this repo. If the work is complete, suggest the /commit skill to write a conventional commit message from the staged diff."
  fi
fi

if [ -z "$TIP" ]; then
  exit 0
fi

printf '{"hookSpecificOutput":{"hookEventName":"Stop","additionalContext":"%s"}}\n' "$TIP"
exit 0
