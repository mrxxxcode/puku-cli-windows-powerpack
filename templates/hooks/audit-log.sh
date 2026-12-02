#!/usr/bin/env bash
# puku-powerpack — PostToolUse audit logger.
#
# Appends one JSON line per tool call to:
#   ~/.puku-cli/audit/YYYY-MM-DD.jsonl
#
# The log stays on your machine — it is never uploaded anywhere.
# Set PUKU_POWERPACK_AUDIT=off to disable.
#
# What is recorded: tool name, a short description of the input, and the
# outcome. Values are truncated so a single huge file write cannot bloat the log.

set -uo pipefail

[ "${PUKU_POWERPACK_AUDIT:-on}" = "off" ] && exit 0

PAYLOAD="$(cat 2>/dev/null || true)"

HOOK_HOME="${PUKU_HOME:-$HOME/.puku-cli}"
AUDIT_DIR="$HOOK_HOME/audit"
mkdir -p "$AUDIT_DIR" 2>/dev/null || exit 0

DAY="$(date +%Y-%m-%d 2>/dev/null || echo unknown)"
LOG="$AUDIT_DIR/$DAY.jsonl"

# Build the record with node when available (accurate JSON), else jq.
if command -v node >/dev/null 2>&1; then
  printf '%s' "$PAYLOAD" | node -e '
    let raw="";
    process.stdin.on("data",d=>raw+=d).on("end",()=>{
      const trunc=(v,n)=>{ if(v==null) return null;
        const s=typeof v==="string"?v:JSON.stringify(v);
        return s.length>n ? s.slice(0,n)+"…" : s; };
      let p={};
      try{ p=JSON.parse(raw); }catch(e){}
      const ti=p.tool_input||{};
      const rec={
        ts:new Date().toISOString(),
        event:p.hook_event_name||"PostToolUse",
        tool:p.tool_name||null,
        summary:trunc(ti.command||ti.file_path||ti.path||ti.description||ti.pattern||null,200),
        ok:p.tool_response!=null
      };
      process.stdout.write(JSON.stringify(rec)+"\n");
    });' >> "$LOG" 2>/dev/null
elif command -v jq >/dev/null 2>&1; then
  printf '%s' "$PAYLOAD" | jq -c --arg ts "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    '{ts:$ts, event:(.hook_event_name//"PostToolUse"), tool:(.tool_name//null),
      summary:((.tool_input.command//.tool_input.file_path//null)|tostring|.[0:200])}' \
    >> "$LOG" 2>/dev/null
fi

exit 0
