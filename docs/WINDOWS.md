# 🪟 Windows: the pitfall compendium

Every item here is something that breaks puku-cli on Windows and is **not**
documented upstream. Most of them have a fix in this toolkit; the rest have
a documented workaround.

---

## 1. `puku-cli: command not found` after a successful install

**Symptom**

```powershell
npm install -g @puku/puku-cli
# added 1 package in 4s
puku-cli
# 'puku-cli' is not recognized as an internal or external command
```

**Why it happens**

npm installs global binaries into `%APPDATA%\npm` on a default Windows
install. That directory is **not** on your PATH unless something added it.

The trap: the shell that ran `npm install -g` usually *already* had
`%APPDATA%\npm` on its PATH (inherited from the installer, or from a
`corepack`/`nvm` bootstrap), so the install "looked" fine. A **new**
Windows Terminal window reads the PATH from the registry — where the
directory is absent.

**The fix**

```powershell
puku-powerpack fix-path
```

This edits `HKCU\Environment\Path` (user scope, no admin required), appends
only what is missing, never duplicates, and broadcasts a `WM_SETTINGCHANGE`
so newly-launched apps pick it up without a sign-out.

**Why it reads the registry, not `$env:PATH`**

`$env:PATH` in a running shell is the **merged** system + user PATH. It can
contain directories injected by the parent process that were never written
to the registry — which is exactly why "it works here but not in a fresh
terminal" is invisible to a naive check. `fix-path` reads
`HKCU\Environment\Path` directly.

**Verify it**

```powershell
puku-powerpack doctor
```

```
  ✓ every required directory is on your user PATH
  ✓ puku-cli resolves in a fresh shell
```

---

## 2. `defaultShell` defaults to `bash` on **every** platform

Upstream puku-cli sets the shell used for `!`-prefixed input-box commands to
`bash` — including on Windows, where `bash` may not exist.

**Symptoms**

- `!dir` in the input box says `bash: dir: command not found`
- Hooks that assume PowerShell fail (or vice versa)

**The fix**

```json
{
  "defaultShell": "powershell"
}
```

```powershell
puku-powerpack init --shell powershell
```

**Note:** `defaultShell` controls the *input box* `!` commands and hook
execution. It does **not** change the shell the Bash tool uses.

---

## 3. Git Bash mangles leading-slash paths

MSYS2/Git Bash converts a leading `/` into a Windows path. This breaks
`--flag /some/path` arguments and any absolute POSIX path.

**Symptoms**

```
puku-cli: unknown option: --output C:/Users/YOUR_NAME/file
```

or

```
/usr/bin/bash: C:/Users/YOUR_NAME/: No such file or directory
```

**The fix**

```bash
export MSYS_NO_PATHCONV=1
```

Or per-command:

```bash
MSYS_NO_PATHCONV=1 puku-cli --output /c/Users/YOUR_NAME/file
```

---

## 4. Hooks are spawned with `bash` — Git Bash must exist

On Windows the bundle auto-prefixes `.sh` hook commands with `bash `, spawns
them with the Git Bash path, and **exits the process if Git Bash is missing**.

**Symptoms**

- The whole puku-cli process dies the moment a hook fires
- `ERROR: spawnSync ... ENOENT`

**The fix**

Install Git for Windows (it ships with Git Bash), or point the hook at a
different shell via the `shell` key:

```json
{ "type": "command", "command": "pwsh -File C:/hooks/guard.ps1", "shell": "powershell" }
```

**Diagnosis**

```powershell
puku-powerpack doctor
# ✓ git-bash found at C:\Program Files\Git\bin\bash.exe
```

---

## 5. `core.autocrlf` silently rewrites your scripts

With `core.autocrlf=true` (the Git-for-Windows default), a shell script
checked out on Windows gets **CRLF line endings**, and bash then fails with:

```
/c/Users/YOUR_NAME/.puku-cli/hooks/pre-bash-guard.sh: line 3: $'...\r': command not found
```

**The fix**

```bash
git config --global core.autocrlf input
```

And add a `.gitattributes` to any repo with shell scripts:

```
*.sh text eol=lf
*.mjs text eol=lf
```

**This toolkit already does the right thing** — every shipped `.sh` hook is
written with LF endings and the installer preserves them.

---

## 6. `chmod` does nothing on NTFS

On Windows, `chmod +x script.sh` is a no-op. Git Bash emulates the exec bit
with a metadata sidecar, but PowerShell and `cmd.exe` ignore it entirely.

**Symptoms**

- The script runs fine from Git Bash
- Running it from PowerShell says "not recognized as an internal or external
  command"

**The fix**

Always provide a `.cmd` shim next to the script:

```powershell
@ECHO OFF
SETLOCAL
node "%~dp0mytool.mjs" %*
```

The installer generates these for every tool it installs.

---

## 7. Paths are case-insensitive — but your scripts may not be

NTFS is case-insensitive by default. Two consequences:

1. **Git tracks case.** `Settings.json` and `settings.json` are different
   files to git but the same file to Windows. A case-only rename can
   silently delete content.
2. **Linux CI will fail.** A path that works on Windows may break on Linux
   if the case does not match the repo.

```powershell
git config core.ignorecase false
```

---

## 8. Long paths

Windows caps paths at 260 characters unless long paths are enabled. Node's
`fs` calls fail with `ENOENT` on deep `node_modules` trees.

**The fix** — a registry key, or use the native binary:

```
HKLM\SYSTEM\CurrentControlSet\Control\FileSystem
  LongPathsEnabled = 1 (DWORD)
```

The puku-cli **native binary** (not the npm package) does not hit this,
because it does not live inside `node_modules`.

---

## 9. The sandbox needs UAC provisioning

Some puku-cli features run inside a sandbox. On Windows the sandbox needs
the Windows Sandbox / Hyper-V feature, which requires an **administrator**
prompt and a **reboot**.

```powershell
puku-powerpack doctor
# ! sandbox not provisioned — run: puku-powerpack sandbox enable
```

### 9a. The `/sandbox` panel says "no puku-win path configured"

This one is confusing because the binary **is** present — it ships inside the
npm package — but puku-cli does not look there by default.

**Symptom**

The `/sandbox` command's Dependencies panel shows a red line:

```
bubblewrap (bwrap): installed
seccomp filter:   installed
socat:            installed
ripgrep (rg):     found
puku-win:        no puku-win path configured; set windows.srtWin.path
                  (e.g. to the exported VENDORED_PUKU_WIN_EXE constant for
                  the packaged binary)
```

**Why it happens**

This one is an **upstream bug**, not a configuration error. The path is
configured and the binary is present.

puku-cli's Windows sandbox resolver reads the path from the
**runtime-resolved** sandbox config:

```json
{
  "sandbox": {
    "windows": {
      "srtWin": { "path": "C:\\...\\puku-win.exe" }
    }
  }
}
```

That runtime config is only populated inside the sandbox's `initialize()`
path. On a box that has not been provisioned, `sandbox.enabled` is `false` —
which is the **correct** setting, because enabling it unprovisioned makes
every Bash call fail with *"Sandbox failed to initialize."* — so the runtime
config is `undefined`, the resolver throws `puku_win_not_found`, and the
panel reports a path that is not actually missing.

There is also a second, subtler reason it stays missing: puku-cli's own
fallback resolver looks for the binary in the layout of a **standalone
binary** install (`<exe-dir>/vendor/puku-win/<arch>/puku-win.exe`), not the
npm package layout (`node_modules/@puku-ai/sandbox-runtime/vendor/…`). Under
npm, it finds nothing.

**The fix**

The Powerpack's `70-sandbox-deps.mjs` patch makes the panel's Windows branch
fall back to the **persisted** `settings.json` when the runtime config is
absent. The runtime config still wins when it exists, so a provisioned
sandbox behaves exactly as before. The fallback is fully defensive — a
missing or malformed settings file reproduces the original error message
rather than crashing.

To also make the path correct on disk (which is what a provisioned sandbox
actually uses):

```powershell
puku-powerpack sandbox --repair
```

That resolves the real path and writes it into `settings.json`. The resolver
(`lib/srtwin.mjs`) asks the `@puku-ai/sandbox-runtime` package for its
exported `VENDORED_PUKU_WIN_EXE` constant first — the authoritative source —
and falls back to walking `node_modules` for other layouts. It is never
hard-coded, so the path survives an npm prefix change, a puku-cli upgrade,
or a different CPU architecture.

To check without changing anything:

```powershell
puku-powerpack sandbox
```

It reports one of three states: **ok** (set and the file exists),
**not-configured**, or **missing** (set but stale — usually after an
upgrade).

### 9b. Enabling the sandbox still needs one elevated install

Turning the sandbox **on** is a separate step, and it needs **one UAC
elevation**:

```powershell
# from an Administrator (elevated) terminal, once:
puku-win.exe install
```

That installs the WFP filters and provisions the `puku-sandbox` account.
Without it the install fails with `install_wfp_failed`, `install_user_failed`
or `install_timeout` — and then **every Bash call dies** with:

```
Sandbox failed to initialize.
```

Until that has been run, leave `sandbox.enabled: false` in `settings.json`.
The sandbox is a hardening layer, not a requirement for puku-cli to work.

---

## 10. A type error anywhere in `settings.json` disables everything

This is the nastiest one, and it is upstream.

`settings.json` is validated as a whole. If **one** key has the wrong type,
puku-cli rejects the **entire file** — silently. Hooks stop firing, skills
stop loading, permissions stop applying, and there is no error message.

**The classic instance:** `attribution` was commonly written as

```json
{ "attribution": { "commit": true, "pr": true } }
```

but the schema defines both as **strings** (attribution trailer text):

```json
{ "attribution": { "commit": "", "pr": "" } }
```

**How to spot it**

```powershell
puku-powerpack doctor
# ✗ settings.json has 2 validation error(s)
#   Expected string, but received boolean
```

**This toolkit pins the schema with tests** — see
`tests/test-settings.mjs`, which asserts `attribution.commit` is a string
and that every hook entry matches the hook schema.

---

## 11. `npm` global installs vs the native binary

| | npm package | native binary |
|---|---|---|
| Install | `npm i -g @puku/puku-cli` | `irm .../install.sh \| bash` |
| Path issues | yes (see §1) | usually no |
| Long paths | hits 260-char limit | fine |
| Upgrades | `npm i -g ...@latest` | `puku-cli update` |
| Bundle patches | supported | supported |

If you switch between them, re-run the patcher — the bundle path changes.

---

## 12. Terminal mouse support varies

Mouse reporting in a terminal needs SGR 1006 mode. Support:

| Terminal | SGR mouse | Notes |
|---|---|---|
| Windows Terminal | ✅ | enable "experimental rendering" not needed; mouse works by default |
| VS Code terminal | ✅ | works, but the window border steals some events |
| conhost (legacy) | ⚠️ | limited; use Windows Terminal instead |
| Git Bash (mintty) | ✅ | works |
| WSL + Windows Terminal | ✅ | works |

See [`MOUSE.md`](MOUSE.md) for the full setup and troubleshooting matrix.

---

## 13. Terminal resize and the `TIOCSWINSZ` trick

Some Windows terminals do not send a resize event to child processes, so a
full-screen TUI renders at the wrong size until you resize the window.

**The fix** — a shell hook that forces a redraw:

```bash
# ~/.bashrc
resize() { printf '\e[8;%s;%st' "$(tput lines)" "$(tput cols)"; }
trap resize WINCH
```

puku-cli re-renders on the next tick, so a manual resize also fixes it.

---

## 14. `npm` shims are `.cmd` files

npm creates `puku-cli`, `puku-cli.cmd`, and `puku-cli.ps1` in the global bin
dir. **PowerShell resolves `.ps1` first**, which can be blocked by
ExecutionPolicy.

**Symptoms**

```
puku-cli : cannot be loaded because running scripts is disabled on this
system.
```

**The fix**

```powershell
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
```

Or bypass it for one command:

```powershell
puku-cli.cmd --version
```

The Powerpack's own shims are `.cmd` files with a `.ps1`-free layout, so
they are never blocked by ExecutionPolicy.

---

## 15. `corepack` can shadow `npm` and `npx`

If you use `corepack`, it can intercept `npm`/`npx` and change the global
prefix, which moves `%APPDATA%\npm` to a different path.

**Check**

```powershell
npm config get prefix
puku-powerpack doctor
```

If the prefix is not on PATH, `fix-path` adds whatever the prefix actually
is — it never assumes `%APPDATA%\npm`.

---

## Quick reference

| Symptom | Likely cause | Fix |
|---|---|---|
| `command not found` after install | npm bin dir not on PATH | `puku-powerpack fix-path` |
| `!cmd` fails in the input box | `defaultShell` is `bash` | `puku-powerpack init --shell powershell` |
| Hooks never fire | `settings.json` type error | `puku-powerpack doctor` |
| Hook kills the CLI | Git Bash missing | install Git for Windows |
| `$'\r': command not found` | CRLF line endings | `core.autocrlf input` |
| `cannot be loaded because running scripts is disabled` | ExecutionPolicy | `Set-ExecutionPolicy RemoteSigned` |
| `spawnSync ENOENT` on a hook | missing shell | `puku-powerpack doctor` |
| TUI renders at the wrong size | no resize event | resize the window |
