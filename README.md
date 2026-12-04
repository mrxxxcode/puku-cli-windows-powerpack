<div align="center">

# ⚡ puku-cli Windows Powerpack

**A power-user toolkit for [puku-cli](https://puku.sh) on Windows.**

Slash commands · Mouse-click chat composer · Windows-aware hooks ·
Auto-fixed PATH · Permission packs · Skills · Agents · Keybindings ·
Godmode · Drag-and-drop files · Clipboard & right-click · Colorized
replay browser · Theme presets · Model tiers · Swarm agent teams ·
Host manager · Encrypted credential store

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A520-blue.svg)](https://nodejs.org)
[![Tests](https://img.shields.io/badge/tests-26%20suites%20passing-brightgreen.svg)](tests/run-all.sh)
[![Windows](https://img.shields.io/badge/platform-Windows-0078D4.svg)](docs/WINDOWS.md)

</div>

---

## The problem this solves

You install puku-cli on Windows:

```powershell
npm install -g @puku/puku-cli
```

…then open Windows Terminal and type:

```powershell
puku-cli
```

```
'puku-cli' is not recognized as an internal or external command,
operable program or batch file.
```

**This is the single most common puku-cli-on-Windows failure**, and it is
almost never a broken install. It happens because npm's global bin directory
(`%APPDATA%\npm`) was never added to your **user PATH in the registry**. The
shell that ran the installer *had* it — so the installer thought everything was
fine — but a fresh terminal does not.

The Powerpack fixes that automatically, then adds a lot more.

---

## ✨ What you get

### 1. `/mode` and `/pp` — mode control without the settings spelunking

```
> /mode
  ☐ default        ask before each action
  ☑ dontAsk        auto-approve safe actions, ask for the rest
  ☐ plan           read-only — no edits, no commands
  ☐ acceptEdits    edit files, ask before running commands
  ☐ bypass         ask about nothing
  ☐ auto           autopilot — plan, execute, verify, repeat

> /mode auto
  ✓ Switched to auto (autopilot) mode

> /pp doctor
  mode            auto (autopilot)
  mouse           enabled (SGR 1006)
  keybindings     enabled
  hooks           5 active
  skills          5 installed
  agents          3 installed
  bundle patches  3 applied
```

### 1a. 🧾 The permission explainer — because `dontAsk` does not do what its name says

The single most common puku-cli misunderstanding is what `dontAsk` actually
does. It does **not** mean *"don't ask me about the safe stuff"*. It means:

> **Never prompt. Anything that does not match an allow rule is DENIED.**

The upstream mode picker even says *"auto-approve safe actions, ask for the
rest"* — which is wrong. There is no "ask for the rest" branch. A call that
matches neither an allow rule nor a deny rule is simply refused, with no
question shown. That is why `dontAsk` "still asks yes/no" in some cases (it
is falling through to `default`) and why it silently refuses others.

Two commands make the rules visible:

```
> puku-powerpack permissions

  Mode
  permissions.defaultMode dontAsk
    never prompts — unmatched calls are DENIED

  Rules
  allow                38
  deny                 18
  ask                  5

  How dontAsk evaluates a call

  1. the call matches a DENY rule  ->  refused
  2. the call matches an ALLOW rule ->  run
  3. the call matches neither      ->  refused (no prompt is shown)
```

```
> /pp why

  Why you are seeing dontAsk

  Mode
  - current: `dontAsk` — Don't Ask — never prompts; unmatched calls are denied
  - godmode available: no (launch without --god-mode / --allow-god-mode)
  - autopilot available: yes

  Gates in settings
  - `permissions.defaultMode`: `dontAsk`

  Allow / deny rules
  - allow rules: 38
  - deny rules: 18
  ...
```

Both read the **persisted** `settings.json`, not the in-memory object the CLI
happens to hold — the latter does not carry the `permissions` sub-tree, so a
report built from it would show "0 allow rules" on a configuration that has
dozens.

**The fix for "my commands are being denied":** either add an allow rule, or
use `default` mode when you actually want a prompt. `dontAsk` will never
give you one.

### 1b. 🚀 Godmode — the Shift+Tab ladder that actually works

Upstream puku-cli's permission cycle has two dead ends that make godmode
unreachable on a normal account:

- `dontAsk` is never a cycle target, so you can never *land* on it
- `bypassPermissions` is gated behind `isBypassPermissionsModeAvailable`,
  which is only `true` when the CLI is launched with `--god-mode`

The Powerpack patches the cycle function so **every rung is reachable**:

```
default → acceptEdits → plan → dontAsk → bypassPermissions (godmode) → auto (autopilot)
```

Two launchers, so you choose *when* godmode is available:

| Launcher | Behaviour |
|---|---|
| `puku-godmode` | Godmode **available** — one Shift+Tab away, never auto-engaged |
| `puku-god` | Godmode **ON** from the very first prompt |

Godmode removes *approval prompts*. It does **not** remove the safety net —
the destructive-command `deny` list (`rm -rf`, force-push, `format`, `diskpart`)
and the `pre-bash-guard.sh` hook still fire in every mode.

> The upstream `--allow-god-mode` flag is what makes this possible. The
> Powerpack uses it as-is and adds the cycle patch so the flag is actually
> reachable with Shift+Tab.

### 1c. 📂 Drag-and-drop files straight into the prompt

Drag `README.md` from Explorer into Windows Terminal / Ghostty and you get a
file chip, not a quoted path:

```
> drop README.md in
  @README.md █
```

The drop handler converts the terminal's quoted absolute path into the same
`@relative/path` mention form the IDE `@`-mention pipeline already uses, so
the file renders as a chip and is read through the normal file pipeline.

- Multi-file drops and **directory** drops fall back to plain text
- Large pastes are untouched (the existing size guard still applies)
- Escape hatch: `PUKU_POWERPACK_DRAGDROP=off`

### 1d. 🕘 Colorized replay browser

Your prompt history, grouped by category, with timestamps — in the style of
Ghostty / MobaXterm:

```
  ▌ REPLAY                                    34 entries · C:\Users\you

  ── SLASH COMMANDS ─────────────────────────── 6 ──────────────
   20:14   /mode godmode
   20:02   /pp doctor

  ── SHELL ─────────────────────────────────── 12 ──────────────
   19:48   git status --short
   19:41   npm run build

  ── PROMPTS ────────────────────────────────── 16 ──────────────
   19:33   why is the sandbox failing on Windows?

  ↑↓ navigate · enter replay · / filter · esc close
```

- **↑↓** navigate · **Enter** replays the entry into the prompt
- **`/replay npm`** filters live
- Categories: slash commands, shell, edits, paths/files, questions, prompts
- Uses only the **89 theme tokens** — no hardcoded RGB — so it follows
  `/theme` light/dark automatically
- History comes from `~/.puku-cli/history.jsonl`

### 1e. 📋 Clipboard & right-click

Upstream, right-click is **discarded** — the mouse handler returns early on
anything that is not the left button, so a right-click does nothing at all.
The Powerpack turns it into a paste:

| Key | Action |
|---|---|
| **Ctrl+Shift+V** | Paste the system clipboard into the composer |
| **Alt+V** | Paste (for terminals that reserve Alt+Shift) |
| **Ctrl+Shift+C** | Copy the composer buffer to the clipboard |
| **Right-click** | Paste the system clipboard into the composer |

- The clipboard is read with `Get-Clipboard -Raw` on Windows, behind a
  **3-second timeout** so a hung PowerShell cannot freeze the composer
- Pasted text is normalised: CRLF → LF, tabs → four spaces, and **trailing
  newlines are stripped** so a paste can never auto-submit the prompt
- OSC 52 encode/decode is in `lib/clipboard.mjs` for terminals where the
  clipboard lives on the other side of an SSH connection
- Escape hatches: `PUKU_POWERPACK_CLIPBOARD=off`, `PUKU_POWERPACK_RIGHTCLICK=off`

→ [`docs/CLIPBOARD.md`](docs/CLIPBOARD.md)

### 1f. 🎨 Theme presets

Colour the UI by *what kind of content it is*, and install palettes taken
from the terminal emulators you already use.

```powershell
puku-powerpack theme list              # the presets
puku-powerpack theme pp-ghostty-dark   # apply one
puku-powerpack theme --from <file>     # read a Ghostty / MobaXterm palette
puku-powerpack theme --reset           # back to the upstream theme
```

- Presets: **Ghostty** (dark/light), **MobaXterm** (dark/light), **Solarized**
- Reads your own `~/.config/ghostty/config` or `MobaXterm.ini` if you have one
- Colours are always **semantic tokens** — never raw RGB — so a preset composes
  with everything else
- A **colourblind transform** can be layered on top of any preset
  (deuteranopia / protanopia / tritanopia)

→ [`docs/THEMES.md`](docs/THEMES.md)

### 1g. 🤖 Model tiers & profiles

Four models are already registered in the puku-cli bundle but are **not on the
public model list**, so `/model gpt-5.4` is rejected upstream. The Powerpack
adds them — plus five guardrail tiers and named per-task profiles.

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

- Off unless you opt in: `PUKU_POWERPACK_MODELS=on puku-cli`
- Per-project overrides live in `.puku-cli/settings.local.json`
- The upstream tiers are **not** modified

→ [`docs/MODELS.md`](docs/MODELS.md)

### 1h. 🖥️ Remote host manager

```powershell
puku-hosts list
puku-hosts add prod 10.0.0.5 user=deploy port=2222
puku-hosts exec prod -- systemctl status nginx
puku-hosts put prod .\local.txt /var/tmp/remote.txt
puku-hosts status
```

- Hosts come from **two** sources: the managed table at
  `~/.puku-cli/hosts.json` and every `Host` alias in `~/.ssh/config`
- Destructive commands are refused **locally**, before anything is sent over
  the wire, using the same deny list as the bash guard hook
- SSH always runs with `BatchMode=yes`, so an automated run can never hang
  on a password prompt
- The dashboard probes with a **TCP connect** — no SSH handshake, no
  authentication, no command execution

→ [`docs/HOSTS.md`](docs/HOSTS.md)

### 1i. 🔐 Encrypted credential store

Store API keys where Windows protects them, instead of in a plaintext file
next to your config.

```powershell
puku-secrets backend dpapi                # choose a backend
puku-secrets set GITHUB_TOKEN ghp_...
puku-secrets list                         # the NAMES, never the values
puku-secrets migrate windows-credential   # copy everything into a secure store
puku-secrets doctor                       # check your exposure
```

| Backend | Where it lives | Who can read it |
|---|---|---|
| `windows-credential` | Windows Credential Manager | your Windows account |
| `dpapi` | `~/.puku-cli/.credentials.dpapi.json` | your Windows account |
| `plaintext` | `~/.puku-cli/.credentials.json` | anyone with disk access |

- No native dependency: the Windows backend talks to `CredentialManagement`
  through PowerShell; the DPAPI backend uses `ProtectedData`
- A secret value is **never** written to the console, a log file, the audit
  trail, or an error message
- `doctor` inspects the config directory's Windows DACL for `Everyone` /
  `Users` read access

→ [`docs/SECRETS.md`](docs/SECRETS.md)

### 1j. 🐝 Swarm — agent teams on Windows

puku-cli already ships a complete **agent-team** implementation: `TeamCreate`,
`TeamDelete`, `SendMessage`, in-process teammates, a mailbox and a shared
task list. What it does *not* ship is a way to turn it on — upstream gates
the whole thing behind one function that is closed for ordinary users, and
its two documented escape hatches are a global env var with no
acknowledgement and a `--agent-teams` flag the CLI rejects outright.

The Powerpack supplies the missing piece: a **three-state, settings-based
gate**.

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

- `off` is **byte-identical to upstream** — asserted by the test suite
- `full` needs **two** acknowledgements, because a team costs significantly
  more tokens than a single agent
- The backend is **in-process**: pure JavaScript, no PTY, no `tmux`, no WSL
- The kill switch is one env var: `PUKU_POWERPACK_SWARM=off`
- Upstream's *"teammates cannot spawn teammates"* guard is left untouched

→ [`docs/SWARM.md`](docs/SWARM.md)

### 2. 🖱️ Click-to-focus chat composer

puku-cli already ships a complete terminal mouse stack — SGR 1006 encoding,
a decoder, a hit-test dispatcher, and a focus manager. What it was missing is
**the composer was never registered as a clickable target**.

The Powerpack patches exactly that:

```
┌───────────────────────────────────────────────┐
│                                               │
│  ▍ Type your message here…            ▁▁▁▁   │  ← click anywhere in here
│                                               │
└───────────────────────────────────────────────┘
       ↑ click focuses the input, start typing
```

- Click the composer → the input takes focus, cursor appears
- Click outside → focus is *not* stolen
- Scroll wheel → transcript scrolls
- Hover → hover states fire

See [`docs/MOUSE.md`](docs/MOUSE.md) for terminal setup and troubleshooting.

### 3. 🪝 Windows-aware hooks

Upstream puku-cli ships hooks but the docs have **zero Windows guidance**.
These are built for Windows first:

| Hook | What it does |
|---|---|
| `SessionStart` | Announces mode, git branch, shell, and puku-cli version |
| `PreToolUse` (Bash) | Blocks `rm -rf /`, `format`, `diskpart`, `del /f /s /q` on system paths — **including the PowerShell spellings** |
| `PreToolUse` (Edit/Write) | Warns about `.env`, private keys, lockfiles, policy files |
| `PostToolUse` | Writes a JSONL audit trail to `~/.puku-cli/audit/` |
| `Stop` | Suggests the next useful action |

Every hook is bash-based and works unchanged in Git Bash, WSL, and PowerShell.

### 4. 🔧 The PATH fixer

```powershell
puku-powerpack fix-path
```

```
puku-powerpack fix-path
  on PATH   C:\Users\YOUR_NAME\AppData\Roaming\npm
  on PATH   C:\Users\YOUR_NAME\bin
  ✓ every required directory is already on your PATH
```

It reads the **registry** PATH (`HKCU\Environment\Path`), not the merged
process PATH — that distinction is the whole bug. It never duplicates an
entry, never reorders what you have, and needs no administrator rights.

### 5. 🛡️ Permission packs

```powershell
puku-powerpack apply safe-default   # sensible defaults
puku-powerpack apply readonly       # deny every mutating tool
puku-powerpack apply autopilot       # broad allow, still denies the nuke buttons
```

### 6. 🧩 Skills & agents

```powershell
/security-review   # audit the working tree for secrets and OWASP issues
/commit            # conventional-commit message from the staged diff
/pr                # draft a PR description from the branch diff
/explain-diff      # explain the last diff line by line
/windows-check     # find POSIX-only assumptions in your scripts
```

Agents: `code-reviewer`, `refactorer`, `windows-portability-auditor`.

### 7. ⌨️ Custom keybindings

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

Custom keybindings are **feature-flagged off** upstream, so the Powerpack
flips the flag with a one-token patch. See [`docs/KEYBINDINGS.md`](docs/KEYBINDINGS.md).

---

## 📦 Install

### PowerShell (recommended)

```powershell
irm https://raw.githubusercontent.com/mrxxxcode/puku-cli-windows-powerpack/main/install.ps1 | iex
```

### Git Bash / WSL / MSYS2

```bash
curl -fsSL https://raw.githubusercontent.com/mrxxxcode/puku-cli-windows-powerpack/main/install.sh | bash
```

### From a clone

```bash
git clone https://github.com/mrxxxcode/puku-cli-windows-powerpack.git
cd puku-cli-windows-powerpack
bash install.sh            # or: .\install.ps1
```

**Then open a NEW terminal window.** Windows keeps the old PATH in
already-open windows — that is a Windows limitation, not a bug.

Installer flags:

| Flag | Effect |
|---|---|
| `--shell bash\|powershell` | Set `defaultShell` for puku-cli |
| `--no-patch` | Skip the bundle patches (config only) |
| `--no-config` | Skip settings/hooks/skills/agents |

---

## 🧭 How it works — config vs patch

This is the most important design decision in the toolkit.

```
┌─────────────────────────────────────────────────────────────────┐
│                                                                 │
│   CONFIG LAYER          survives npm install -g ...@latest      │
│   ────────────          settings.json · hooks · skills          │
│                        agents · keybindings · MCP · packs        │
│                                                                 │
│   PATCH LAYER           re-applied automatically after upgrades  │
│   ────────────          /mode + /pp · click-to-focus             │
│                        keybinding flag · godmode cycle           │
│                        drag-and-drop · /replay browser           │
│                                                                 │
└─────────────────────────────────────────────────────────────────┘
```

| Feature | Layer | Survives an upgrade? | Risk if the bundle changes |
|---|---|---|---|
| Permission rules | config | ✅ yes | none |
| Hooks | config | ✅ yes | none |
| Skills & agents | config | ✅ yes | none |
| Permission packs | config | ✅ yes | none |
| Keybindings (file) | config | ✅ yes | none |
| Keybindings (enabled) | **patch** | ⚠️ re-applied | patch skipped, flag stays off |
| `/mode` & `/pp` | **patch** | ⚠️ re-applied | patch skipped, command absent |
| Click-to-focus | **patch** | ⚠️ re-applied | patch skipped, clicks inert |
| Godmode cycle | **patch** | ⚠️ re-applied | patch skipped, ladder stops at `plan` |
| Drag-and-drop | **patch** | ⚠️ re-applied | patch skipped, drops insert raw text |
| `/replay` browser | **patch** | ⚠️ re-applied | patch skipped, command absent |
| PATH fix | config | ✅ yes | none |

Every patch:

- **anchors on exact bytes** and is **skipped, never guessed**, if the anchor
  is gone (i.e. after a major bundle rewrite)
- passes a **`node --check` syntax gate** before the file is written
- **backs up the original** to `~/.puku-cli/backups/`
- is **idempotent** — running it twice changes zero bytes
- can be **restored** to pristine with `puku-powerpack patch --restore`

---

## 🔬 Commands

```powershell
puku-powerpack init            # install config into ~/.puku-cli
puku-powerpack status          # show everything at a glance
puku-powerpack doctor          # diagnose problems
puku-powerpack permissions     # explain the permission rules and how they evaluate
puku-powerpack permissions --verbose   # list every allow / deny / ask rule
puku-powerpack sandbox         # sandbox state + the puku-win path
puku-powerpack sandbox --repair  # write the resolved puku-win path into settings.json
puku-powerpack features        # which powerpack features are patched in
puku-powerpack launchers       # check the puku-godmode / puku-replay shims
puku-powerpack launchers --install
puku-powerpack patch           # apply / re-apply the bundle patches
puku-powerpack patch --check   # show what is applied, change nothing
puku-powerpack patch --restore # restore the pristine bundle
puku-powerpack apply <pack>    # apply a permission pack
puku-powerpack list            # list packs, skills, agents, hooks
puku-powerpack fix-path        # repair the Windows user PATH
puku-powerpack theme list      # the theme presets
puku-powerpack theme <preset>  # apply one
puku-powerpack theme --reset   # back to the upstream theme
puku-powerpack model           # the model tiers, profiles and extra models
puku-powerpack swarm status    # the agent-team gate state
puku-powerpack swarm templates # the team templates
puku-powerpack swarm enable    # turn the swarm on (--full to allow spawning)
puku-powerpack swarm create MyTeam review
puku-powerpack swarm disable   # turn it off again
puku-powerpack hosts list      # the remote hosts
puku-powerpack secrets list    # the stored secret NAMES
puku-powerpack uninstall       # restore everything to pristine

puku-mode list                 # show the mode table
puku-mode status --json        # machine-readable status
puku-mouse status              # mouse state
puku-mouse on | off | clicks-only
puku-hosts list                # the remote hosts
puku-hosts status              # the reachability dashboard
puku-secrets backend           # the credential backend
puku-secrets doctor            # check the secret store's exposure
```

Launcher shims (installed into `%APPDATA%\npm`):

```
puku-godmode                    # puku-cli with godmode available, not active
puku-god                        # puku-cli with godmode ON from the first prompt
puku-replay                     # puku-cli, then type /replay
```

Inside puku-cli:

```
/mode              # interactive mode picker
/mode plan         # switch directly
/pp doctor         # in-session diagnostics
/pp godmode        # is godmode available? how do I reach it?
/pp sandbox        # sandbox state + the UAC-elevation requirement
/pp dragdrop       # drag-and-drop status / on / off
/pp replay         # replay browser status
/pp theme          # list / apply a theme preset
/pp model          # the model tiers and profiles
/pp swarm          # the agent-team gate state and the available teams
/pp theme          # the theme presets and the active palette
/pp hosts          # the configured remote hosts
/pp secrets        # the stored secret names
/pp mouse on       # toggle mouse tracking live
/pp keybindings    # keybinding state
/pp where          # cwd, config dir, session and integration status
/pp tasks          # background tasks, todos and file tracking
/pp diff           # files edited in this session
/pp why            # why the current permission mode behaves as it does
/replay            # open the colorized replay browser
/replay npm        # open it, filtered to "npm"
```

---

## 🧪 Testing

```bash
bash tests/run-all.sh
```

```
  puku-powerpack test suite
  root: /path/to/puku-cli-windows-powerpack

  --- test-patcher.mjs             22 passed, 0 failed
  --- test-patcher-hardening.mjs   29 passed, 0 failed
  --- test-keybindings.mjs         13 passed, 0 failed
  --- test-replay.mjs              34 passed, 0 failed
  --- test-settings.mjs            23 passed, 0 failed
  --- test-hooks.mjs               28 passed, 0 failed
  --- test-fix-path.mjs            22 passed, 0 failed
  --- test-srtwin.mjs              13 passed, 0 failed
  --- test-pp-extras.mjs           14 passed, 0 failed
  --- test-sandbox-deps.mjs        15 passed, 0 failed
  --- test-godmode-availability.mjs 19 passed, 0 failed
  --- test-hosts.mjs               50 passed, 0 failed
  --- test-credentials.mjs         46 passed, 0 failed
  --- test-dragdrop.mjs            44 passed, 0 failed
  --- test-clipboard.mjs           49 passed, 0 failed
  --- test-themes.mjs              56 passed, 0 failed
  --- test-model-profiles.mjs      80 passed, 0 failed
  --- test-swarm.mjs               54 passed, 0 failed
  --- test-swarm-patches.mjs       60 passed, 0 failed
  --- test-fresh-install.sh        20 passed, 0 failed
  --- smoke (bin)                   6 passed

  all 26 suites passed
```

The patcher tests never touch your live bundle — they work on copies and
synthetic fixtures, including a deliberately broken anchor to prove the
patcher **refuses** rather than corrupts.

The **hardening suite** is the one that proves the patcher cannot lie: it
checks that a syntax error never reaches the live bundle, that a locked
file is retried rather than fatal, that a restore refuses a corrupt backup,
that a skipped patch is a non-zero exit, and that two patches competing
for the same anchor are reported.

The **fresh-install suite** is the one that proves the toolkit's promise: it
installs into a throwaway sandbox home, then verifies the config lands, the
hooks are LF-only, a destructive command is blocked, the audit log is
written, `init` is idempotent, and all three shim forms exist. Your real
`~/.puku-cli` is never touched.

---

## 🗺️ Repository layout

```
puku-cli-windows-powerpack/
├── install.sh / install.ps1     one-command installers
├── bin/
│   ├── puku-powerpack.mjs       the main CLI
│   ├── puku-mode.mjs            mode switcher
│   ├── puku-mouse.mjs           mouse helper
│   ├── puku-hosts.mjs           the remote host manager
│   ├── puku-secrets.mjs         the credential manager
│   └── fix-path.mjs             the Windows PATH fixer
├── patch/
│   ├── patcher.mjs              atomic, verified, syntax-gated patcher
│   └── patches/
│       ├── 10-mode-command.mjs  /mode and /pp
│       ├── 20-click-to-focus.mjs
│       ├── 30-keybinding-flag.mjs
│       ├── 40-godmode-cycle.mjs godmode in the Shift+Tab cycle
│       ├── 50-drag-drop.mjs     drag-and-drop file attachment
│       ├── 60-replay-browser.mjs /replay colorized history browser
│       ├── 70-sandbox-deps.mjs  /sandbox panel reads the persisted path
│       ├── 75-windows-sandbox.mjs  the Bash tool is actually sandboxed
│       ├── 80-godmode-availability.mjs  godmode without --allow-god-mode
│       ├── 90-clipboard-rightclick.mjs clipboard + right-click paste
│       ├── 95-theme-presets.mjs  Ghostty / MobaXterm / Solarized presets
│       ├── 96-model-profiles.mjs extra models, pp-* tiers, profiles
│       ├── 97-swarm-teams.mjs   opens the agent-team gate
│       └── 98-swarm-spawn.mjs   teammate spawning, behind an ack
├── lib/                         pure, testable modules
│   ├── srtwin.mjs               resolves the vendored puku-win.exe (read-only)
│   ├── clipboard.mjs            clipboard read/write + OSC 52
│   ├── dragdrop.mjs             terminal file-drop detection
│   ├── themes.mjs               palette parsing + theme presets
│   ├── models.mjs               model tiers + per-task profiles
│   ├── swarm.mjs                the agent-team gate + team templates
│   ├── hosts.mjs                ssh config parsing + host management
│   └── credentials.mjs          three backends, no secret ever logged
├── templates/                   copied into ~/.puku-cli
│   ├── settings.user.json
│   ├── keybindings.json
│   ├── hooks/  skills/  agents/  packs/
├── tools/                       developer helpers for authoring patches
├── doctor/check.mjs             diagnostics
├── tests/                       26 suites
└── docs/
    ├── FEATURES.md              every feature, copy-paste ready
    ├── WINDOWS.md               the Windows pitfall compendium
    ├── MOUSE.md                 mouse setup + troubleshooting
    ├── KEYBINDINGS.md           schema, chords, reserved keys
    ├── GODMODE.md               godmode, the mode ladder, sandbox notes
    ├── REPLAY.md                the replay browser + drag-and-drop
    ├── CLIPBOARD.md             clipboard, right-click, OSC 52
    ├── THEMES.md                theme presets + colourblind mode
    ├── MODELS.md                model tiers + per-task profiles
    ├── SWARM.md                 agent teams: the gate, templates, teams
    ├── HOSTS.md                 the remote host manager
    └── SECRETS.md               the credential store
```

---

## 🛣️ Roadmap

The toolkit is designed to grow without breaking.

**Shipped (v1.4.0)**

- [x] **Swarm agent teams** — puku-cli already ships `TeamCreate`,
      `TeamDelete`, `SendMessage`, in-process teammates, a mailbox and a
      shared task list, but gates all of it behind a function that is closed
      for ordinary users. The powerpack opens it with a **three-state
      gate**: `off` (byte-identical to upstream), `read-only` (team tools +
      mailbox + task list) and `full` (spawning too, behind a second
      acknowledgement because a team costs significantly more tokens).
      Three team templates, a definition validator that refuses
      overlapping `fileOwnership`, and a one-env-var kill switch.

**Shipped (v1.3.0)**

- [x] **Godmode is reachable from Shift+Tab.** The root cause was upstream:
      `isBypassPermissionsModeAvailable` returned `true` *only* when
      `--allow-god-mode` was passed, so the ladder's `bypassPermissions`
      rung was always skipped. The powerpack now honours its own
      "godmode available" setting, and the `disable` semantics
      (`disableBypassPermissionsMode === "disable"`, the
      `puku_disable_bypass_permissions_mode` flag) are untouched.
- [x] **The patcher can no longer report success while failing.** It now
      writes atomically (tmp → fsync → syntax-check → rename → md5
      verify), verifies the restored bundle against the pristine md5,
      retries on `EBUSY`/`EPERM`, refuses overlapping anchors, resolves
      patch dependencies, and **exits non-zero on a skipped patch**.
- [x] **`status` and `doctor` surface `stale`** — after `npm update`
      overwrites the bundle, the marker still lists patches the bundle no
      longer has. That is now reported loudly instead of hidden.
- [x] **`puku-god.cmd` actually exists** — it was advertised in six
      places and never created.
- [x] **Clipboard** — right-click pastes, `Ctrl+Shift+V` / `Alt+V` paste
      as literal text, `Ctrl+Shift+C` copies the composer buffer, and
      OSC 52 is supported for SSH sessions.
- [x] **Theme presets** — Ghostty and MobaXterm palettes parsed from
      their own config files, plus five shipped presets, a content-kind →
      token colour map, a colourblind mode, per-project overrides and a
      preview gallery.
- [x] **Model tiers and profiles** — five `pp-*` guardrail tiers expose
      the models already in the bundle but absent from the public list,
      with per-task profiles and per-project model overrides.
- [x] **Remote host manager** — `~/.ssh/config` parsing, a managed host
      table, remote command execution, file transfer, a reachability
      dashboard and a local destructive-command guard.
- [x] **Encrypted credential store** — Windows Credential Manager and
      DPAPI backends, selectable, with the plaintext file kept only as a
      fallback.
- [x] `/mode` + `/pp` slash commands
- [x] Click-to-focus chat composer
- [x] Keybinding customization enabled — and **self-verifying** (a test proves
      the feature flag reaches all five of its consumers)
- [x] **Godmode** in the Shift+Tab cycle — every rung reachable, with
      `puku-godmode` / `puku-god` launchers
- [x] **Drag-and-drop files** into the prompt as `@mention` chips
- [x] **`/replay`** — colorized, category-grouped history browser
- [x] Windows PATH auto-fix
- [x] 5 Windows-aware hooks
- [x] 5 skills, 3 agents, 3 permission packs
- [x] **Windows sandbox path fixed** — `sandbox.windows.srtWin.path` is
      resolved dynamically and written into `settings.json`, so the
      `/sandbox` Dependencies panel stops reporting
      *"no puku-win path configured"*
- [x] **`/sandbox` panel false negative fixed** — the panel read the
      *runtime-resolved* sandbox config, which is empty while the sandbox is
      disabled, so it reported a missing path that was configured all along.
      It now falls back to the persisted `settings.json`
- [x] **Permission explainer** — `puku-powerpack permissions` and `/pp why`
      say exactly how `dontAsk` evaluates a call, because `dontAsk` **denies**
      anything that does not match an allow rule; it never prompts
- [x] Session inspectors — `/pp where`, `/pp tasks`, `/pp diff`
- [x] Per-patch implementation validation — the patcher checks each patch's
      own code before splicing it, and names the file when it is wrong
- [x] 700+ passing tests across 26 suites
- [x] Audit log, doctor, status, restore
- [x] A repo-hygiene test that fails if any file hardcodes a local path

**Next (v1.5)**

- [ ] Auto-update: a scheduled task that re-applies patches after
      `npm install -g @puku/puku-cli@latest`
- [ ] A patch-registry manifest so new patches can be added without touching
      the patcher
- [ ] More hook events wired up (`UserPromptSubmit`, `PreCompact`)
- [ ] A Windows Terminal profile snippet installer
- [ ] `sftp`-based transfers for the host manager (currently `scp` only)

**Ideas**

- [ ] A GUI for pack selection
- [ ] Hook marketplace (share `~/.puku-cli/hooks/` snippets)
- [ ] Portable mode: run entirely from a USB stick, no registry writes

### Extending it

Adding a feature is deliberately easy. Three ways to do it, in order of
preference:

**1. Config only (no code, upgrade-proof)** — drop a file in `~/.puku-cli`:

```
~/.puku-cli/skills/my-skill/SKILL.md     →  /my-skill
~/.puku-cli/agents/my-agent.md           →  a custom persona
~/.puku-cli/hooks/my-hook.sh             →  wire it in settings.json
~/.puku-cli/packs/my-pack.json           →  puku-powerpack apply my-pack
```

**2. Add a patch** — create `patch/patches/40-my-feature.mjs`:

```js
export default {
  name: 'my-feature',
  description: 'what it does',
  marker: 'puku_powerpack_my_feature_v1',
  required: false,
  apply(src) {
    const anchor = 'function eP(){return on("puku_keybinding_customization_release",!1)}';
    if (!src.includes(anchor)) {
      return { src, notes: [], skipped: 'anchor not found — bundle changed' };
    }
    return { src: src.replace(anchor, '...'), notes: ['enabled my-feature'] };
  },
};
```

The patcher picks it up automatically: it backs up, syntax-checks with
`node --check`, and refuses to write a broken bundle.

**3. Add a hook** — see [`docs/FEATURES.md`](docs/FEATURES.md#hooks).

---

## 📄 License

MIT — see [`LICENSE`](LICENSE).

Built for the puku-cli community. puku-cli itself is a separate project.

<div align="center">

**[⬆ Back to top](#️-puku-cli-windows-powerpack)**

</div>
