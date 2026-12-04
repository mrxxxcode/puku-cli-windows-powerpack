# ✨ Features

Every feature, with the exact configuration. Copy-paste ready.

---

## Table of contents

- [Slash commands](#slash-commands)
- [Permission modes](#permission-modes)
- [Godmode](#godmode)
- [Permission rules](#permission-rules)
- [Permission packs](#permission-packs)
- [Hooks](#hooks)
- [Skills](#skills)
- [Agents](#agents)
- [Keybindings](#keybindings)
- [MCP servers](#mcp-servers)
- [Mouse](#mouse)
- [Drag-and-drop files](#drag-and-drop-files)
- [Clipboard](#clipboard)
- [Replay browser](#replay-browser)
- [Themes](#themes)
- [Models](#models)
- [Swarm](#swarm)
- [Hosts](#hosts)
- [Credentials](#credentials)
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
| `/pp godmode` | Godmode availability + the Shift+Tab ladder |
| `/pp sandbox` | Sandbox state + the UAC-elevation requirement |
| `/pp dragdrop` | Drag-and-drop status, how it works, how to disable it |
| `/pp dragdrop on\|off` | Toggle drag-and-drop for the session |
| `/pp replay` | Replay browser status and usage |
| `/pp mouse on\|off\|clicks-only` | Toggle mouse tracking live |
| `/pp mouse status` | Show the mouse state |
| `/pp keybindings` | Show whether keybinding customization is enabled |
| `/pp theme` | List / apply a theme preset, or preview the palettes |
| `/pp model` | Show the model tiers, profiles and extra models |
| `/pp swarm` | The agent-team gate state and the available teams |
| `/pp theme` | The theme presets and the active palette |
| `/pp hosts` | List the configured remote hosts |
| `/pp secrets` | List the stored secret names |
| `/pp where` | cwd, config dir, mode, MCP servers, plugins, agents |
| `/pp tasks` | Background tasks, todo lists, tracked files |
| `/pp diff` | Files edited in this session |
| `/pp why` | Why the current permission mode behaves as it does |
| `/pp mode list\|reset\|<name>` | The same as `/mode …` |
| `/replay` | Open the colorized replay/history browser |
| `/replay <text>` | Open it, filtered to a substring |

Aliases: `/mode` is also reachable as `/permissions`, `/perm`, and `/pp`.
`/replay` is also reachable as `/history`, `/hist`, and `/repl`.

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

### The `dontAsk` trap

`dontAsk` **denies** anything that does not match an allow rule — it never
falls back to a prompt. If your allow list only has narrow per-command
rules, every other tool is denied silently.

Two commands show you exactly where you stand:

```powershell
puku-powerpack permissions           # the shell-side view
puku-powerpack permissions --verbose # every allow / deny / ask rule
```

```
> /pp why                            # the in-session view
```

Both read the **persisted** `settings.json`. The in-memory settings object
the CLI holds does not carry the `permissions` sub-tree, so a report built
from it would show "0 allow rules" on a configuration that has dozens.

Ship **blanket allow rules** for the tools you trust, and keep the
destructive `deny` list separate so it still wins:

```json
{
  "permissions": {
    "defaultMode": "dontAsk",
    "allow": [
      "Bash",
      "Read",
      "Write",
      "Edit",
      "Glob",
      "Grep",
      "LS",
      "WebFetch",
      "WebSearch",
      "Task",
      "Agent",
      "NotebookEdit"
    ],
    "deny": [
      "Bash(rm -rf /*)",
      "Bash(git push --force*)",
      "Bash(format*)",
      "Bash(diskpart*)"
    ]
  }
}
```

---

## Godmode

Godmode is `bypassPermissions`: it asks about nothing.

Upstream, it is hard to reach. The Shift+Tab cycle makes `dontAsk` a dead
end (it is never a cycle *target*), gates `bypassPermissions` behind a
flag that only `--god-mode` sets, and gates `auto` behind model support.
For a regular account the cycle is only:

```
default → acceptEdits → plan → default
```

The Powerpack's `40-godmode-cycle.mjs` patch makes **every rung reachable**:

```
default → acceptEdits → plan → dontAsk → bypassPermissions → auto
```

An unavailable mode is skipped, not trapped on.

### Launchers

| Launcher | Flag | Behaviour |
|---|---|---|
| `puku-godmode` | `--allow-god-mode` | Godmode **available**, one Shift+Tab away |
| `puku-god` | `--god-mode` | Godmode **ON** from the first prompt |

```powershell
puku-powerpack launchers --install
```

`--allow-god-mode` is an upstream flag that sets
`isBypassPermissionsModeAvailable: true` **without** activating bypass
mode — the safe way to make godmode reachable.

### What godmode does *not* disable

The `permissions.deny` list and the `pre-bash-guard.sh` / `pre-file-guard.sh`
hooks still fire in every mode. Godmode removes *approval prompts*, not the
guard rails.

Full detail: [`GODMODE.md`](GODMODE.md).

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

## Drag-and-drop files

Drag a file from Explorer into Windows Terminal / Ghostty and it lands in the
prompt as an `@mention` chip instead of a quoted absolute path:

```
> drop README.md in
  @README.md █
```

| Case | Behaviour |
|---|---|
| Single file, exists | Converted to an `@mention` chip |
| Multiple files | Plain text |
| Directory | Plain text |
| Path does not exist | Plain text |

```bash
PUKU_POWERPACK_DRAGDROP=off puku-cli    # disable
```

```
> /pp dragdrop off                     # disable for the session
> /pp dragdrop on                      # re-enable
> /pp dragdrop                         # status
```

Full detail: [`REPLAY.md`](REPLAY.md).

---

## Replay browser

Your prompt history, grouped by category, with timestamps — in the style of
Ghostty / MobaXterm:

```
  REPLAY

  TODAY                                   34 entries

  SLASH COMMANDS                               6
    20:14   /mode godmode

  SHELL                                     12
    19:48   git status --short

  ↑↓ navigate · enter replay · / filter · esc close
```

| Key | Action |
|---|---|
| **↑ ↓** | Move the focus row |
| **Enter** | Replay the entry into the prompt and submit it |
| **Esc** | Close the browser |
| **/** | Jump to the filter row |

```
> /replay            # open it
> /replay npm        # open it, filtered
```

Aliases: `/history`, `/hist`, `/repl`.

```bash
PUKU_POWERPACK_REPLAY=off puku-cli    # disable
```

```powershell
puku-replay                           # launcher
```

Colours come from the **89 theme tokens** only — no hardcoded RGB — so the
browser follows `/theme` automatically.

Full detail: [`REPLAY.md`](REPLAY.md).

---

## Clipboard

Copy, paste and right-click inside the composer.

| Key | Action |
|---|---|
| **Ctrl+Shift+V** | Paste the system clipboard into the composer |
| **Alt+V** | Paste (for terminals that reserve Alt+Shift) |
| **Ctrl+Shift+C** | Copy the composer buffer to the clipboard |
| **Right-click** | Paste the system clipboard into the composer |

```powershell
PUKU_POWERPACK_CLIPBOARD=off puku-cli    # disable paste + copy
PUKU_POWERPACK_RIGHTCLICK=off puku-cli   # disable right-click paste only
```

The paste is normalised — CRLF and CR become LF, tabs become four
spaces, and trailing newlines are stripped so a paste can never
auto-submit the prompt. The read has a 3-second timeout, so a hung
PowerShell cannot freeze the composer.

Full detail: [`CLIPBOARD.md`](CLIPBOARD.md).

---

## Themes

Colour the UI by *what kind of content it is*, and install presets taken
from the terminal emulators you already use.

```powershell
puku-powerpack theme list              # the presets
puku-powerpack theme pp-ghostty-dark   # apply one
puku-powerpack theme --reset           # back to the upstream theme
puku-powerpack theme --from <file>     # read a Ghostty / MobaXterm palette
```

| Preset | Looks like |
|---|---|
| `pp-ghostty-dark` | Ghostty's default dark scheme |
| `pp-ghostty-light` | Ghostty's default light scheme |
| `pp-mobaxtrem-dark` | MobaXterm's classic dark scheme |
| `pp-mobaxtrem-light` | MobaXterm's classic light scheme |
| `pp-solarized` | Solarized Dark |

Colours are always **semantic tokens**, never raw RGB, so a preset
composes with every other setting — including the colourblind
transform, which is layered on top of any preset.

Full detail: [`THEMES.md`](THEMES.md).

---

## Models

Extra models, lower guardrail tiers, per-task profiles and per-project
overrides.

```powershell
puku-powerpack model extras             # the extra models
puku-powerpack model tiers              # the guardrail tiers
puku-powerpack model profiles           # the per-task profiles
```

| Tier | For |
|---|---|
| `pp-free` | the cheapest model — trivial questions |
| `pp-standard` | the everyday workhorse |
| `pp-fast` | tool loops, bulk edits |
| `pp-pro` | the hard reasoning passes |
| `pp-max` | everything, including the experimental models |

The four extra models (`gpt-5.4`, `gpt-5.3-codex-spark`, `gpt-4o`,
`gemini-2.5-pro-preview-03-25`) are already in the bundle but not on
the public list. They stay **off** unless you opt in:

```powershell
PUKU_POWERPACK_MODELS=on puku-cli
```

Full detail: [`MODELS.md`](MODELS.md).

---

## Swarm

Run puku-cli's **agent teams** on Windows. A team lead spawns teammates
with independent contexts; they talk through a mailbox and share one task
list.

puku-cli already ships the whole implementation — the Powerpack supplies the
missing piece: upstream gates it behind one function that is closed for
ordinary users, and its two documented escape hatches are a global env var
with no acknowledgement and a `--agent-teams` flag the CLI rejects. The
Powerpack replaces that with a **three-state, settings-based gate**.

```powershell
puku-powerpack swarm enable           # team tools + mailbox + task list
puku-powerpack swarm enable --full    # …and spawning teammates
puku-powerpack swarm status           # the current state
puku-powerpack swarm templates        # the three team templates
puku-powerpack swarm create MyTeam review
puku-powerpack swarm disable
```

| State | Team tools | Mailbox | Task list | Spawning |
|---|---|---|---|---|
| `off` | ✗ | ✗ | ✓ | ✗ |
| `read-only` | ✓ | ✓ | ✓ | ✗ |
| `full` | ✓ | ✓ | ✓ | ✓ |

`off` is byte-identical to upstream. `full` needs **two** acknowledgements
(`spawnTeammates` and `acknowledgeTokenCost`) because a team costs
significantly more tokens than a single agent.

The backend is **in-process** — pure JavaScript, no PTY, no `tmux`, no WSL.
It is the Windows-safe path, and upstream already picks it by default on
native Windows.

The kill switch is one env var:

```powershell
$env:PUKU_POWERPACK_SWARM = "off"; puku-cli
```

Full detail: [`SWARM.md`](SWARM.md).

---

## Hosts

A remote-host manager: a managed table, an SSH-config reader, remote
command execution, file transfer, and a reachability dashboard.

```powershell
puku-hosts list
puku-hosts add prod 10.0.0.5 user=deploy port=2222
puku-hosts exec prod -- systemctl status nginx
puku-hosts put prod .\local.txt /var/tmp/remote.txt
puku-hosts get prod /var/tmp/remote.txt .\local.txt
puku-hosts status
```

Hosts come from two places: the managed table at
`~/.puku-cli/hosts.json` and every `Host` alias in `~/.ssh/config`. A
name in both resolves to the **managed** entry.

Destructive commands are refused **locally**, before anything is sent
over the wire, using the same deny list as the bash guard hook. SSH
always runs with `BatchMode=yes`, so an automated run can never hang on
a password prompt.

Full detail: [`HOSTS.md`](HOSTS.md).

---

## Credentials

Store API keys where Windows protects them.

```powershell
puku-secrets backend                      # show the current backend
puku-secrets backend dpapi                # switch
puku-secrets set GITHUB_TOKEN ghp_...
puku-secrets list                         # the NAMES, never the values
puku-secrets get GITHUB_TOKEN
puku-secrets migrate dpapi
puku-secrets doctor
```

| Backend | Where it lives | Who can read it |
|---|---|---|
| `windows-credential` | Windows Credential Manager | your Windows account |
| `dpapi` | `~/.puku-cli/.credentials.dpapi.json` | your Windows account |
| `plaintext` | `~/.puku-cli/.credentials.json` | anyone with disk access |

The first two need no native dependency — the Windows backend talks to
`CredentialManagement` through PowerShell, and the DPAPI backend uses
`ProtectedData`. The plaintext fallback exists so a migration *out* of a
secure backend is always possible.

A secret value is never written to the console, a log file, the audit
trail, or an error message. `puku-secrets doctor` checks the config
directory's Windows DACL for `Everyone` / `Users` read access.

Full detail: [`SECRETS.md`](SECRETS.md).

---

## The Windows sandbox

```powershell
puku-powerpack sandbox            # report the state
puku-powerpack sandbox --repair   # write the resolved puku-win path
```

puku-cli's `/sandbox` Dependencies panel shows a red line on a default
Windows install:

```
puku-win: no puku-win path configured; set windows.srtWin.path
```

The binary **is** present — it ships inside the npm package — and the path
**is** configured. The red line is an upstream bug, not a configuration
error:

- The panel reads the **runtime-resolved** sandbox config, which is only
  populated inside the sandbox's `initialize()` path.
- On an unprovisioned box `sandbox.enabled` is `false` (the correct
  setting), so that runtime config is `undefined`, the resolver throws, and
  the panel reports a path that is not actually missing.

The `70-sandbox-deps.mjs` patch makes the Windows branch fall back to the
**persisted** `settings.json`. The runtime config still wins when it exists,
so a provisioned sandbox behaves exactly as before. The fallback is fully
defensive — a missing or malformed settings file reproduces the original
error message rather than crashing.

`puku-powerpack sandbox --repair` resolves the real path and writes it:

```json
{
  "sandbox": {
    "enabled": false,
    "failIfUnavailable": false,
    "windows": {
      "srtWin": {
        "path": "C:\\...\\@puku-ai\\sandbox-runtime\\vendor\\puku-win\\x64\\puku-win.exe"
      }
    }
  }
}
```

The resolver (`lib/srtwin.mjs`) asks `@puku-ai/sandbox-runtime` for its
exported `VENDORED_PUKU_WIN_EXE` constant first, and falls back to walking
`node_modules`. It is never hard-coded, so it survives an npm prefix change,
a puku-cli upgrade, or a different CPU architecture. It also **never
writes** — `init` does the writing, and a test enforces that.

`init` writes it automatically, so a fresh install never shows the red line.

**Turning the sandbox on** is a separate, elevated step:

```powershell
# from an Administrator terminal, once:
puku-win.exe install
```

Until that has run, leave `sandbox.enabled: false` — the sandbox is a
hardening layer, not a requirement, and enabling it without provisioning
makes every Bash call fail with *"Sandbox failed to initialize."*

Full detail: [`WINDOWS.md`](WINDOWS.md#9-the-sandbox-needs-uac-provisioning).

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
| Never corrupts the bundle | the write is atomic, and `node --check` runs on the **temp file before** the rename |
| Never guesses | a missing anchor → the patch is **skipped**, not applied |
| Never lies about success | a skipped patch exits **non-zero** — `install.ps1` cannot report "✓ patches applied" on an unpatched bundle |
| Always recoverable | the original is backed up to `~/.puku-cli/backups/`, and the restore verifies the md5 **and** the syntax before removing the marker |
| Idempotent | a second run changes zero bytes |
| Detects staleness | `status` and `doctor` compare the live bundle against the marker, so an `npm update` that wiped the patches is reported |
| Survives a locked file | an EBUSY/EPERM write is retried 5× with a backoff, and the failure names antivirus rather than dumping a stack trace |
| Refuses competing patches | every patch publishes its anchors; two patches claiming the same region are reported as a conflict |
| Names the culprit | each patch's own code is validated **before** it is spliced in |

### Per-patch implementation validation

A patch's implementation lives inside a `const IMPL = \`…\`` template
literal, and that literal is then parsed again as code. Two classes of
mistake survive the final `node --check` on the assembled 9.9 MB bundle —
because the error points at a line number inside a giant file rather than at
the patch:

1. **A stray backtick** inside the IMPL terminates the template literal
   early. Everything after it becomes garbage.
2. **An unknown string escape** is silently collapsed by the parser, so
   `"\?"` becomes `"?"` — which turns a regex like `/\?$/` into `/?$/` (an
   *optional* question mark that matches everything).

So the patcher validates **each patch on its own** before splicing it:

- no raw backticks in the IMPL,
- the emitted IMPL must parse,
- no unknown escapes in the emitted string literals.

When a patch fails, the error names the file:

```
  [ERROR]    mode-command — /mode and /pp slash commands …
             10-mode-command.mjs: the emitted IMPL does not parse —
```

### The shipped patches

| Patch | What it adds | Marker |
|---|---|---|
| `10-mode-command.mjs` | `/mode` and `/pp` | `puku_powerpack_cmd_v1` |
| `20-click-to-focus.mjs` | click-to-focus composer | `puku_powerpack_click_to_focus_v1` |
| `30-keybinding-flag.mjs` | keybinding feature flag | `puku_powerpack_keybinding_flag_v1` |
| `40-godmode-cycle.mjs` | godmode in the Shift+Tab cycle | `puku_powerpack_godmode_cycle_v1` |
| `50-drag-drop.mjs` | drag-and-drop file attachment | `puku_powerpack_drag_drop_v2` |
| `60-replay-browser.mjs` | `/replay` colorized browser | `puku_powerpack_replay_browser_v1` |
| `70-sandbox-deps.mjs` | `/sandbox` panel reads the persisted puku-win path | `puku_powerpack_sandbox_deps_v1` |
| `75-windows-sandbox.mjs` | the Bash tool is actually sandboxed on Windows | `puku_powerpack_windows_sandbox_v1` |
| `80-godmode-availability.mjs` | godmode is reachable without `--allow-god-mode` | `puku_powerpack_godmode_availability_v1` |
| `90-clipboard-rightclick.mjs` | clipboard paste/copy and right-click paste | `puku_powerpack_clipboard_rightclick_v1` |
| `95-theme-presets.mjs` | Ghostty / MobaXterm / Solarized theme presets | `puku_powerpack_theme_presets_v1` |
| `96-model-profiles.mjs` | extra models, `pp-*` tiers, model profiles | `puku_powerpack_model_profiles_v1` |
| `97-swarm-teams.mjs` | the agent-team gate: `TeamCreate` / `TeamDelete` / mailbox | `puku_powerpack_swarm_teams_v1` |
| `98-swarm-spawn.mjs` | teammate spawning, behind a second acknowledgement | `puku_powerpack_swarm_spawn_v1` |

Check what is applied:

```powershell
puku-powerpack features
puku-powerpack patch --check
```

### Adding a patch

Create `patch/patches/40-my-feature.mjs`:

```js
export default {
  name: 'my-feature',
  description: 'what it does',
  marker: 'puku_powerpack_my_feature_v1',
  required: false,

  // Publish your anchors so the patcher can detect that two patches are
  // competing for the same region of the bundle.
  anchor: ANCHOR,
  anchors: [ANCHOR],

  apply(src) {
    if (src.includes(MARKER)) return null;   // already applied

    const n = src.split(ANCHOR).length - 1;
    if (n !== 1) {
      const e = new Error(`anchor appears ${n} times (expected exactly 1)`);
      e.name = 'AnchorError';
      throw e;                                // → a loud SKIP, exit 3
    }

    return {
      src: src.replace(ANCHOR, REPLACEMENT),
      notes: ['enabled my-feature'],
    };
  },
};
```

The patcher picks it up automatically. Files are loaded in numeric order, so
`10-` runs before `20-`.

**Anchor rules:**

- An anchor must appear **exactly once** in the bundle. Zero means the
  CLI was upgraded; more than one means the anchor is too generic.
- Throw an `AnchorError` for both cases. The patch is then **skipped**
  loudly and the run exits non-zero.
- Publish every anchor you claim. Two patches whose anchor ranges overlap
  are reported as a conflict before anything is written.

**Dependency rules:**

```js
dependsOn: ['mode-command'],
```

An unmet dependency is an **error**, not a skip — a patch that cannot
work should not be silently dropped. Only add a dependency when the
patch genuinely cannot function without the other one.
