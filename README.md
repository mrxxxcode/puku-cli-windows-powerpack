<div align="center">

# ⚡ puku-cli Windows Powerpack

**A power-user toolkit for [puku-cli](https://puku.sh) on Windows.**

Slash commands · Mouse-click chat composer · Windows-aware hooks ·
Auto-fixed PATH · Permission packs · Skills · Agents · Keybindings

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A520-blue.svg)](https://nodejs.org)
[![Tests](https://img.shields.io/badge/tests-128%20passing-brightgreen.svg)](tests/run-all.sh)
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
│                        keybinding flag                           │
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
puku-powerpack patch           # apply / re-apply the bundle patches
puku-powerpack patch --check   # show what is applied, change nothing
puku-powerpack patch --restore # restore the pristine bundle
puku-powerpack apply <pack>    # apply a permission pack
puku-powerpack list            # list packs, skills, agents, hooks
puku-powerpack fix-path        # repair the Windows user PATH
puku-powerpack uninstall       # restore everything to pristine

puku-mode list                 # show the mode table
puku-mode status --json        # machine-readable status
puku-mouse status              # mouse state
puku-mouse on | off | clicks-only
```

Inside puku-cli:

```
/mode              # interactive mode picker
/mode plan         # switch directly
/pp doctor         # in-session diagnostics
/pp mouse on       # toggle mouse tracking live
/pp keybindings    # keybinding state
```

---

## 🧪 Testing

```bash
bash tests/run-all.sh
```

```
  puku-powerpack test suite
  root: /path/to/puku-cli-windows-powerpack

  --- test-patcher.mjs         22 passed, 0 failed
  --- test-keybindings.mjs     13 passed, 0 failed
  --- test-settings.mjs        23 passed, 0 failed
  --- test-hooks.mjs           28 passed, 0 failed
  --- test-fix-path.mjs        18 passed, 0 failed
  --- test-fresh-install.sh    20 passed, 0 failed
  --- smoke (bin)               4 passed

  all 10 suites passed
```

The patcher tests never touch your live bundle — they work on copies and
synthetic fixtures, including a deliberately broken anchor to prove the
patcher **refuses** rather than corrupts.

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
│   └── fix-path.mjs             the Windows PATH fixer
├── patch/
│   ├── patcher.mjs              idempotent, syntax-gated patcher
│   └── patches/
│       ├── 10-mode-command.mjs  /mode and /pp
│       ├── 20-click-to-focus.mjs
│       └── 30-keybinding-flag.mjs
├── templates/                   copied into ~/.puku-cli
│   ├── settings.user.json
│   ├── keybindings.json
│   ├── hooks/  skills/  agents/  packs/
├── doctor/check.mjs             diagnostics
├── tests/                       128 tests
└── docs/
    ├── FEATURES.md              every feature, copy-paste ready
    ├── WINDOWS.md               the Windows pitfall compendium
    ├── MOUSE.md                 mouse setup + troubleshooting
    └── KEYBINDINGS.md           schema, chords, reserved keys
```

---

## 🛣️ Roadmap

The toolkit is designed to grow without breaking.

**Shipped (v1.1.0)**

- [x] `/mode` + `/pp` slash commands
- [x] Click-to-focus chat composer
- [x] Keybinding customization enabled — and **self-verifying** (a test proves
      the feature flag reaches all five of its consumers)
- [x] Windows PATH auto-fix
- [x] 5 Windows-aware hooks
- [x] 5 skills, 3 agents, 3 permission packs
- [x] 128 passing tests across 10 suites
- [x] Audit log, doctor, status, restore
- [x] A repo-hygiene test that fails if any file hardcodes a local path

**Next (v1.2)**

- [ ] Auto-update: a scheduled task that re-applies patches after
      `npm install -g @puku/puku-cli@latest`
- [ ] A patch-registry manifest so new patches can be added without touching
      the patcher
- [ ] More hook events wired up (`UserPromptSubmit`, `PreCompact`)
- [ ] A `puku-powerpack themes` command for output styles
- [ ] Windows Terminal profile snippet installer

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
