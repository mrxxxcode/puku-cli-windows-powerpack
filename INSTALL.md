# 📦 Installation

Three paths. Pick whichever fits.

---

## Path A — one command (recommended)

### PowerShell

```powershell
irm https://raw.githubusercontent.com/mrxxxcode/puku-cli-windows-powerpack/main/install.ps1 | iex
```

### Git Bash / WSL / MSYS2

```bash
curl -fsSL https://raw.githubusercontent.com/mrxxxcode/puku-cli-windows-powerpack/main/install.sh | bash
```

The installer:

1. checks for Node 20+
2. installs `@puku/puku-cli` if it is missing
3. downloads the toolkit into `~/.puku-cli/powerpack`
4. installs the command shims into `~/bin`
5. **repairs your user PATH** — this is the step that makes `puku-cli` work
   from the very first new terminal
6. installs the config (settings, hooks, skills, agents, packs)
7. applies the bundle patches

> **Open a NEW terminal window when it finishes.** Windows keeps the old PATH
> in already-open windows. That is a Windows limitation, not a bug.

### Options

| PowerShell | Bash | Effect |
|---|---|---|
| `-Shell powershell` | `--shell powershell` | Set `defaultShell` for puku-cli |
| `-NoPatch` | `--no-patch` | Skip the bundle patches (config only) |
| `-NoConfig` | `--no-config` | Skip settings/hooks/skills/agents |
| `-InstallDir <path>` | `PUKU_POWERPACK_DIR=<path>` | Where the toolkit lives |

---

## Path B — from a clone (for development)

```bash
git clone https://github.com/mrxxxcode/puku-cli-windows-powerpack.git
cd puku-cli-windows-powerpack
bash install.sh
```

Or, in PowerShell:

```powershell
git clone https://github.com/mrxxxcode/puku-cli-windows-powerpack.git
cd puku-cli-windows-powerpack
.\install.ps1
```

This is the path to use if you intend to **add features** — see
[Adding a patch](docs/FEATURES.md#adding-a-patch) and
[Adding a skill](docs/FEATURES.md#skills).

### Development loop

```bash
bash tests/run-all.sh        # run the whole suite
node tests/test-patcher.mjs  # just the patcher suite
```

After changing something in `templates/` or `patch/`, re-install the config:

```powershell
node bin/puku-powerpack.mjs init
node bin/puku-powerpack.mjs patch
```

---

## Path C — the native puku-cli binary

If you prefer the native binary over the npm package (no `node_modules`, no
260-char path limit):

```powershell
irm https://raw.githubusercontent.com/mrxxxcode/puku-cli-windows-powerpack/main/install.ps1 | iex
```

The installer detects the native binary and skips the npm install. Re-run the
patcher after switching install methods, because the bundle path changes:

```powershell
puku-powerpack patch
```

---

## Requirements

| | Requirement |
|---|---|
| OS | Windows 10/11 (the toolkit also runs on macOS/Linux, but PATH repair is Windows-only) |
| Node | 20 or newer (only needed for the npm install and for running the toolkit itself) |
| Git for Windows | **Recommended** — the hooks are bash scripts and puku-cli spawns them with Git Bash |
| Terminal | Windows Terminal or VS Code for mouse support |

---

## What gets installed where

```
%USERPROFILE%\
├── .puku-cli\                     ← your puku-cli home
│   ├── settings.json              ← merged with the curated template
│   ├── keybindings.json
│   ├── mcp.example.json
│   ├── hooks\                     ← 5 hook scripts
│   ├── skills\                    ← 5 skills
│   ├── agents\                    ← 3 agents
│   ├── packs\                     ← 3 permission packs
│   ├── powerpack\                 ← the toolkit itself
│   ├── backups\                   ← pristine bundle backups
│   └── audit\                     ← the audit log
└── bin\                           ← the command shims (added to your PATH)
    ├── puku-cli.cmd
    ├── puku-mode        puku-mode.cmd        puku-mode.mjs
    ├── puku-mouse       puku-mouse.cmd       puku-mouse.mjs
    └── puku-powerpack   puku-powerpack.cmd   puku-powerpack.mjs
```

**Your existing `settings.json` is never replaced.** The installer merges the
powerpack's `permissions` and `hooks` blocks into it: arrays are unioned,
objects are merged recursively, and anything you wrote yourself survives.

---

## After installing

```powershell
puku-powerpack doctor     # is everything wired up?
puku-powerpack status     # what is active?
puku-mode list            # the mode table
puku-mouse status         # mouse state
```

Then launch puku-cli:

```powershell
puku-cli
```

```
> /mode          interactive mode picker
> /pp doctor     in-session diagnostics
> /pp mouse on   enable mouse tracking
```

---

## Uninstalling

```powershell
puku-powerpack uninstall
```

This restores the pristine puku-cli bundle and removes the powerpack's config
blocks. Your own settings, skills, and agents are left alone.

To remove everything by hand:

```powershell
# restore the bundle
puku-powerpack patch --restore

# remove the toolkit
Remove-Item -Recurse -Force "$env:USERPROFILE\.puku-cli\powerpack"

# remove the shims
Remove-Item -Force "$env:USERPROFILE\bin\puku-mode*", "$env:USERPROFILE\bin\puku-mouse*", "$env:USERPROFILE\bin\puku-powerpack*"
```

---

## Troubleshooting the install

### `puku-cli` is still not found

```powershell
puku-powerpack fix-path
```

Then open a **new** terminal. If it still fails, sign out and back in —
Windows caches the environment for some shells.

Verify:

```powershell
puku-powerpack doctor
# ✓ every required directory is on your user PATH
# ✓ puku-cli resolves in a fresh shell
```

### `cannot be loaded because running scripts is disabled`

```powershell
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
```

### The hooks never fire

```powershell
puku-powerpack doctor
```

The most common cause is a **type error in `settings.json`** — puku-cli
rejects the whole file silently. The doctor reports the validation errors.

### The CLI dies when a hook fires

Git Bash is missing. Install [Git for Windows](https://gitforwindows.org/),
or switch the hook to PowerShell:

```json
{ "type": "command", "command": "pwsh -File C:/hooks/guard.ps1", "shell": "powershell" }
```

### `bash: line 3: $'...\r': command not found`

CRLF line endings. Fix:

```bash
git config --global core.autocrlf input
```

See [`docs/WINDOWS.md`](docs/WINDOWS.md) for the full pitfall compendium.
