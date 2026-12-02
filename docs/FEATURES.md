# ✨ Features

Every feature, with the exact configuration. Copy-paste ready.

---

## Table of contents

- [Slash commands](#slash-commands)
- [Permission modes](#permission-modes)
- [Permission rules](#permission-rules)
- [Permission packs](#permission-packs)
- [Hooks](#hooks)
- [Skills](#skills)
- [Agents](#agents)
- [Keybindings](#keybindings)
- [MCP servers](#mcp-servers)
- [Mouse](#mouse)
- [PATH repair](#path-repair)
- [The bundle patcher](#the-bundle-patcher)

---

## Slash commands

Available inside puku-cli once the patch is applied.

| Command | What it does |
|---|---|
| `/mode` | Interactive mode picker |
| `/mode <name>` | Switch directly, e.g. `/mode plan` |
| `/mode list` | Print the mode table with the current one marked |
| `/mode reset` | Return to `default` |
| `/pp` | Powerpack help |
| `/pp doctor` | In-session diagnostics |
| `/pp mouse on\|off\|clicks-only` | Toggle mouse tracking live |
| `/pp mouse status` | Show the mouse state |
| `/pp keybindings` | Show whether keybinding customization is enabled |
| `/pp mode list\|reset\|<name>` | The same as `/mode …` |

Aliases: `/mode` is also reachable as `/permissions`, `/perm`, and `/pp`.

---

## Permission modes

| Mode | Behaviour |
|---|---|
| `default` | Ask before each action |
| `plan` | Read-only — no edits, no commands |
| `acceptEdits` | Edit files automatically, ask before running commands |
| `dontAsk` | Auto-approve safe actions, ask for the rest |
| `bypassPermissions` | Ask about nothing (**dangerous**) |
| `auto` | Autopilot — plan, execute, verify, repeat |

Set the default:

```json
{
  "permissions": {
    "defaultMode": "dontAsk"
  }
}
```

Hide the dangerous modes from the Shift+Tab cycle and the `/mode` picker:

```json
{
  "permissions": {
    "disableBypassPermissionsMode": "disable",
    "disableAutoMode": "disable"
  }
}
```

---

## Permission rules

Rule syntax: `Tool` or `Tool(pattern)`.

```json
{
  "permissions": {
    "defaultMode": "dontAsk",
    "allow": [
      "Read",
      "Glob",
      "Grep",
      "Bash(git status:*)",
      "Bash(git diff:*)",
      "Bash(npm test:*)"
    ],
    "deny": [
      "Bash(rm -rf:*)",
      "Bash(git push --force:*)",
      "Bash(format:*)",
      "Read(./.env)"
    ],
    "ask": [
      "Bash(npm publish:*)",
      "Bash(git push:*)"
    ]
  }
}
```

**Precedence:** `deny` always wins, over `allow`, over `ask`, over
`defaultMode`.

**Scope precedence:** `policy < user < project < local < CLI flags`.

### Extra directories

```json
{
  "permissions": {
    "additionalDirectories": ["C:/Users/YOUR_NAME/Documents"]
  }
}
```

---

## Permission packs

A pack is a named block of permission rules. Apply one with:

```powershell
puku-powerpack apply safe-default
puku-powerpack apply readonly
puku-powerpack apply autopilot
```

| Pack | Purpose |
|---|---|
| `safe-default` | Allow safe reads, ask on installs and network, deny destructive ops |
| `readonly` | Deny every mutating tool (`Edit`, `Write`, `NotebookEdit`, `MultiEdit`) — for review-only work |
| `autopilot` | Broad allow for headless/CI, but still denies the irreversibly destructive commands (`rm -rf /`, `format`, `diskpart`, `mkfs`) |

### Adding your own

Drop a JSON file in `~/.puku-cli/packs/`:

```json
{
  "name": "my-pack",
  "description": "What it is for",
  "permissions": {
    "defaultMode": "dontAsk",
    "allow": ["Read", "Grep", "Glob"],
    "deny": ["Bash(rm -rf:*)"],
    "ask": []
  }
}
```

Then `puku-powerpack apply my-pack`.

---

## Hooks

Hooks live in `~/.puku-cli/hooks/` and are wired up in `settings.json`.

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [{ "type": "command", "command": "~/.puku-cli/hooks/session-start.sh", "shell": "bash" }] }
    ],
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [{ "type": "command", "command": "~/.puku-cli/hooks/pre-bash-guard.sh", "shell": "bash" }] }
      },
      {
        "matcher": "FileEdit|FileWrite",
        "hooks": [{ "type": "command", "command": "~/.puku-cli/hooks/pre-file-guard.sh", "shell": "bash" }] }
      }
    ],
    "PostToolUse": [
      {
        "matcher": ".*",
        "hooks": [{ "type": "command", "command": "~/.puku-cli/hooks/audit-log.sh", "shell": "bash" }] }
      }
    ],
    "Stop": [
      { "hooks": [{ "type": "command", "command": "~/.puku-cli/hooks/stop-tips.sh", "shell": "bash" }] }
    ]
  }
}
```

### The shipped hooks

| Hook | Event | What it does |
|---|---|---|
| `session-start.sh` | `SessionStart` | Announces mode, git branch, shell, and the puku-cli version |
| `pre-bash-guard.sh` | `PreToolUse` (Bash) | Blocks destructive commands, including the PowerShell spellings |
| `pre-file-guard.sh` | `PreToolUse` (Edit/Write) | Warns about `.env`, private keys, lockfiles, and policy files |
| `audit-log.sh` | `PostToolUse` | Writes a JSONL record to `~/.puku-cli/audit/<date>.jsonl` |
| `stop-tips.sh` | `Stop` | Suggests a next action |

### The hook protocol

- The hook receives a JSON payload on **stdin**
- **Exit `0`** → continue
- **Exit `2`** → block the tool call
- stdout may be a JSON object with:
  - `decision`: `"approve"` or `"block"`
  - `reason`: why it was blocked
  - `systemMessage`: shown to the user
  - `hookSpecificOutput.additionalContext`: injected into the conversation

```bash
#!/usr/bin/env bash
PAYLOAD="$(cat)"
CMD="$(printf '%s' "$PAYLOAD" | node -e '
  let d=""; process.stdin.on("data",c=>d+=c).on("end",()=>{
    try { console.log(JSON.parse(d).tool_input?.command ?? ""); } catch { console.log(""); }
  });
')"

if printf '%s' "$CMD" | grep -qE 'rm[[:space:]]+-rf[[:space:]]+/'; then
  echo '{"decision":"block","reason":"refusing to run rm -rf /"}'
  exit 2
fi
exit 0
```

### Hook behaviour switches

| Variable | Values | Default |
|---|---|---|
| `PUKU_POWERPACK_GUARD` | `off`, `warn` | `on` (block) |
| `PUKU_POWERPACK_FILEGUARD` | `off`, `warn`, `block` | `warn` |
| `PUKU_POWERPACK_AUDIT` | `off` | on |
| `PUKU_POWERPACK_TIPS` | `off` | on |

Set them in `~/.puku-cli/settings.json` under `env`, or export them before
launching puku-cli.

### Hook events you can use

```
PreToolUse  PostToolUse  PostToolUseFailure  Notification
UserPromptSubmit  SessionStart  SessionEnd  Stop  StopFailure
SubagentStart  SubagentStop  PreCompact  PostCompact
PermissionRequest  PermissionDenied  Setup  TeammateIdle
TaskCreated  TaskCompleted  Elicitation  ElicitationResult
ConfigChange  WorktreeCreate  WorktreeRemove  InstructionsLoaded
CwdChanged  FileChanged
```

---

## Skills

A skill is a directory with a `SKILL.md`:

```
~/.puku-cli/skills/my-skill/SKILL.md
```

```markdown
---
name: my-skill
description: When to use this skill.
---

# My skill

What the agent should do.
```

It becomes `/my-skill`.

### The shipped skills

| Skill | What it does |
|---|---|
| `/security-review` | Audits the working tree for secrets and OWASP issues |
| `/commit` | Generates a conventional-commit message from the staged diff |
| `/pr` | Drafts a PR description from the branch diff |
| `/explain-diff` | Explains the last diff line by line |
| `/windows-check` | Finds POSIX-only assumptions in your scripts |

---

## Agents

An agent is a markdown file with frontmatter:

```
~/.puku-cli/agents/my-agent.md
```

```markdown
---
name: my-agent
description: What this agent is for.
tools: Read, Grep, Glob
---

You are a specialist that …
```

### The shipped agents

| Agent | Tools | Purpose |
|---|---|---|
| `code-reviewer` | read-only | Reviews diffs |
| `refactorer` | file edits | Plans and applies refactors |
| `windows-portability-auditor` | read-only | Finds POSIX-only assumptions in Windows-hostile code |

---

## Keybindings

See [`KEYBINDINGS.md`](KEYBINDINGS.md) for the full guide.

```json
{
  "bindings": [
    {
      "context": "Chat",
      "bindings": {
        "ctrl+alt+m": "command:mode",
        "ctrl+alt+c": "command:compact"
      }
    }
  ]
}
```

---

## MCP servers

Example config in `~/.puku-cli/mcp.example.json` — **everything is disabled
by default**:

```json
{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "."],
      "disabled": true
    },
    "github": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-github"],
      "env": { "GITHUB_PERSONAL_ACCESS_TOKEN": "" },
      "disabled": true
    }
  }
}
```

Enable one by setting `"disabled": false` and filling in the credentials.
Project-level servers go in `.mcp.json` at the repo root.

---

## Mouse

See [`MOUSE.md`](MOUSE.md) for the full guide.

```bash
puku-mouse status
puku-mouse on
puku-mouse off
puku-mouse clicks-only
```

Environment variables:

| Variable | Effect |
|---|---|
| `PUKU_CLI_DISABLE_MOUSE` | disables all mouse tracking |
| `PUKU_CLI_DISABLE_MOUSE_CLICKS` | keeps hover + scroll, disables clicks |

---

## PATH repair

```powershell
puku-powerpack fix-path
puku-powerpack fix-path --dry-run
```

Adds the npm global bin directory and `~/bin` to `HKCU\Environment\Path`.
No admin rights needed. See [`WINDOWS.md`](WINDOWS.md#1-puku-cli-command-not-found-after-a-successful-install).

---

## The bundle patcher

```powershell
puku-powerpack patch             # apply (idempotent)
puku-powerpack patch --check     # report only
puku-powerpack patch --restore   # back to pristine
puku-powerpack uninstall         # restore + remove config
```

### Safety guarantees

| Guarantee | How |
|---|---|
| Never corrupts the bundle | `node --check` gate before any write |
| Never guesses | a missing anchor → the patch is **skipped**, not applied |
| Always recoverable | the original is backed up to `~/.puku-cli/backups/` |
| Idempotent | a second run changes zero bytes |
| Detects staleness | the marker records the pre-patch md5, so an upgrade is detected |

### Adding a patch

Create `patch/patches/40-my-feature.mjs`:

```js
export default {
  name: 'my-feature',
  description: 'what it does',
  marker: 'puku_powerpack_my_feature_v1',
  required: false,
  apply(src) {
    const anchor = '...exact bytes...';
    if (!src.includes(anchor)) {
      return { src, notes: [], skipped: 'anchor not found — the bundle changed' };
    }
    return { src: src.replace(anchor, '...'), notes: ['enabled my-feature'] };
  },
};
```

The patcher picks it up automatically. Files are loaded in numeric order, so
`10-` runs before `20-`.
