# Changelog

All notable changes to the puku-cli Windows Powerpack.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [Unreleased]

Nothing yet.

## [1.1.0] — 2026-12-02

The keybinding feature is now **self-verifying**, and the published docs no
longer leak local paths.

### Added

#### Keybinding verification suite
- `tests/test-keybindings.mjs` — 13 tests that prove the feature-flag patch
  actually reaches every consumer of the flag, rather than only proving that
  the flag's default was flipped:
  - the async loader (`f3i`) and the sync cached loader (`hWe`) both consult
    the flag
  - the chokidar hot-reload watcher (`Gxr`) is flag-aware and attaches a
    file watcher
  - the `/keybindings` slash command is gated on the flag
  - the flag defaults to **false** in a pristine bundle, so the gate is real
  - the user's `~/.puku-cli/keybindings.json` is well-formed, uses no
    reserved keys, and the shipped template is valid

#### Toolkit-owned keybinding constant
- The keybinding-flag patch now also declares
  `var puku_powerpack_keybinding_enabled = true` in the bundle.
- The `/pp doctor` and `/pp keybindings` reports read that constant first and
  fall back to the upstream minified symbol `eP`.
- **Why:** `eP` is an implementation detail of the current bundle. If upstream
  renames it, the report would silently say "disabled" even though the feature
  is on. A toolkit-owned name stays valid for as long as the patch marker does.

### Fixed

- **An unescaped backtick inside a patch's template literal terminated the
  string early**, producing a syntax error in the generated source. The
  patcher's `node --check` gate caught it (correctly refusing to write), but
  the failure surfaced as `Unexpected identifier 'eP'` with no indication of
  which line was at fault. The regression test now checks every patch file
  with `node --check` and names the offender.

### Changed

- The patcher test suite is now async-aware: `t()` awaits the test body
  before recording a result. Previously an async test body would have been
  counted as a pass before it could reject.
- Test count: 111 → 128, across 10 suites.

### Fixed

- **Hardcoded author paths leaked into the published repo.** Docs and the
  README contained literal Windows home-directory paths. The test suite now
  scans every text file in the repo and fails if any of them hardcodes a
  home directory — placeholders must be generic (`YOUR_NAME`).


---

## [1.0.0] — 2026-12-01

The first public release.

### Added

#### Slash commands
- `/mode` — an interactive permission-mode picker with the current mode marked
- `/mode <name>` — switch directly (`default`, `plan`, `acceptEdits`,
  `dontAsk`, `bypassPermissions`, `auto`)
- `/mode list` — print the mode table
- `/mode reset` — return to `default`
- `/pp` — the powerpack command family, aliased from `/mode`:
  - `/pp doctor` — in-session diagnostics
  - `/pp mouse on|off|clicks-only|status` — live mouse control
  - `/pp keybindings` — keybinding feature state
  - `/pp mode list|reset|<name>`

#### Mouse support
- Click-to-focus for the chat composer — click the input area and start typing
  without first pressing Tab
- Clicking outside the composer does **not** steal focus
- Hover and scroll-wheel events pass through to the existing terminal mouse
  stack (SGR 1006)
- `PUKU_CLI_DISABLE_MOUSE` and `PUKU_CLI_DISABLE_MOUSE_CLICKS` honoured
- `puku-mouse on|off|clicks-only|status` shell helper

#### Keybindings
- The `puku_keybinding_customization_release` feature flag is patched on, so
  `~/.puku-cli/keybindings.json` is honoured
- A worked example with `ctrl+alt+m` → `/mode` and `ctrl+alt+c` → `/compact`

#### PATH repair — the headline fix
- `puku-powerpack fix-path` repairs `HKCU\Environment\Path`, so
  **`puku-cli` resolves in a fresh Windows Terminal or PowerShell** after a
  plain `npm install -g`
- The fixer reads the **registry** PATH rather than the merged process PATH,
  which is what makes the "works here but not in a new terminal" bug visible
- Missing directories are appended without duplicating or reordering existing
  entries
- No administrator rights required
- A `WM_SETTINGCHANGE` broadcast means new windows pick it up without a
  sign-out
- `puku-powerpack doctor` detects a stale or incomplete PATH and tells you how
  to fix it
- Both installers now run the fixer automatically

#### Windows-aware hooks
- `session-start.sh` — announces the mode, git branch, shell, and puku-cli version
- `pre-bash-guard.sh` — blocks destructive commands, including the **PowerShell**
  spellings (`Remove-Item -Recurse -Force`, `format`, `diskpart`, `del /f /s /q`)
- `pre-file-guard.sh` — warns about `.env`, private keys, lockfiles, and policy files
- `audit-log.sh` — writes a JSONL audit trail to `~/.puku-cli/audit/`
- `stop-tips.sh` — suggests a next action when the turn ends
- All hooks are bash-based and work in Git Bash, WSL, and PowerShell
- Behaviour switches: `PUKU_POWERPACK_GUARD`, `PUKU_POWERPACK_FILEGUARD`,
  `PUKU_POWERPACK_AUDIT`, `PUKU_POWERPACK_TIPS`

#### Configuration
- A curated `settings.json` template: permissions, hooks, `defaultShell`,
  `attribution`
- Three permission packs: `safe-default`, `readonly`, `autopilot`
- Five skills: `security-review`, `commit`, `pr`, `explain-diff`, `windows-check`
- Three agents: `code-reviewer`, `refactorer`, `windows-portability-auditor`
- An MCP server example, disabled by default
- The installer **merges** into an existing `settings.json` instead of
  replacing it — arrays union, objects merge recursively, your values survive

#### Tooling
- `puku-powerpack` — the main CLI: `init`, `status`, `doctor`, `patch`,
  `apply`, `list`, `fix-path`, `uninstall`
- `puku-mode` — the mode switcher, with `list`, `status --json`, `explain`
- `puku-mouse` — the mouse helper
- `doctor/check.mjs` — standalone diagnostics
- A unified, idempotent bundle patcher with a `node --check` syntax gate,
  automatic backups, and a restore path

#### Documentation
- `README.md` — the guide, with the config-vs-patch table and the roadmap
- `INSTALL.md` — three install paths and the full troubleshooting section
- `docs/WINDOWS.md` — the Windows pitfall compendium (15 issues, none of them
  documented upstream)
- `docs/MOUSE.md` — mouse setup and troubleshooting
- `docs/KEYBINDINGS.md` — schema, chords, reserved keys
- `docs/FEATURES.md` — every feature, copy-paste ready

### Fixed
- **`attribution.commit` / `attribution.pr` are strings, not booleans.** A type
  error in any settings key makes puku-cli reject the *entire* settings file,
  which silently disables hooks, skills, and permissions. The template now
  ships the correct shape and the test suite pins it.
- **The PATH bug.** `npm install -g @puku/puku-cli` succeeded but
  `puku-cli` was not found in Windows Terminal or PowerShell.
- `install.ps1` is now valid UTF-8 **with a BOM**. Without it, PowerShell 5.1
  decodes the file as Windows-1252 and the UTF-8 em-dash becomes a stray
  `0x94` — a literal double quote — which terminates every string in the file
  and makes it unparseable.
- The installed `puku-powerpack` copy could no longer find `patch/` and
  `templates/` once it was moved to `~/bin`. It now resolves the repo root
  through `PUKU_POWERPACK_HOME`, a sibling directory, or the
  `~/.puku-cli/powerpack/root.txt` pointer file.
- `puku-mode` and friends are installed as a bash launcher plus a `.mjs`
  copy plus a `.cmd` wrapper, so all three resolve from Git Bash, PowerShell,
  and cmd.exe.

### Tests
- 111 passing tests across five suites and a smoke suite:
  - `test-patcher.mjs` — 18 tests: idempotency, backup/restore round trips,
    broken-anchor refusal, the syntax gate, and the legacy-patch migration
  - `test-settings.mjs` — 23 tests: merge semantics, the hook schema, the
    valid hook-event list, deny-over-allow, and the attribution regression
  - `test-hooks.mjs` — 28 tests: the hook protocol, exit codes, decisions, and
    the Windows command patterns
  - `test-fix-path.mjs` — 18 tests: registry-vs-process PATH, idempotency, no
    duplicates, no reordering, and the installer encoding contract
  - `test-fresh-install.sh` — 20 tests: a full install into a throwaway
    sandbox home, LF-only hooks, a blocked destructive command, an idempotent
    `init`, and all three shim forms present

[Unreleased]: https://github.com/mrxxxcode/puku-cli-windows-powerpack/compare/v1.1.0...HEAD
[1.1.0]: https://github.com/mrxxxcode/puku-cli-windows-powerpack/releases/tag/v1.1.0
[1.0.0]: https://github.com/mrxxxcode/puku-cli-windows-powerpack/releases/tag/v1.0.0
