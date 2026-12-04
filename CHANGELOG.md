# Changelog

All notable changes to the puku-cli Windows Powerpack.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [Unreleased]

Nothing yet.

## [1.4.0] — 2026-12-04

**Swarm agent teams.** puku-cli already ships a complete agent-team
implementation — `TeamCreate`, `TeamDelete`, `SendMessage`, in-process
teammates, a mailbox and a shared task list — but gates all of it behind a
single function that is closed for ordinary users. This release opens that
gate, safely.

### Added

#### `puku-powerpack swarm` — the agent-team gate

Upstream's gate is one function, `no()`, used at 102 call sites. It does
**two** different jobs:

1. **Visibility** — `isEnabled()` on `TeamCreate`, `TeamDelete` and
   `SendMessage`; the mailbox hooks; the rendering; the task-owner
   attribution.
2. **Spawn authorisation** — the `Agent` tool refuses a `team_name` when
   `no()` is false.

Its two documented escape hatches are both unusable in practice:
`PUKU_CLI_EXPERIMENTAL_AGENT_TEAMS` is a global env var that grants full
access with no acknowledgement, and `--agent-teams` is rejected by the
CLI's own option parser (`error: unknown option '--agent-teams'`).

The Powerpack supplies the missing piece — a **three-state, settings-based,
opt-in, reversible gate**:

| State | Team tools | Mailbox | Task list | Spawning |
|---|---|---|---|---|
| `off` | ✗ | ✗ | ✓ | ✗ |
| `read-only` | ✓ | ✓ | ✓ | ✗ |
| `full` | ✓ | ✓ | ✓ | ✓ |

- `off` is **byte-identical to upstream** — asserted by the test suite.
- `full` needs **two** explicit acknowledgements (`spawnTeammates` and
  `acknowledgeTokenCost`), because a team costs significantly more tokens
  than a single agent.
- The kill switch is one env var: `PUKU_POWERPACK_SWARM=off`.
- An unrecognised env value and malformed settings both **fail closed** to
  `off`.
- `PUKU_CLI_EXPERIMENTAL_AGENT_TEAMS` is deliberately **ignored** — the
  toolkit does not silently inherit upstream's unacknowledged access.

New commands:

```powershell
puku-powerpack swarm enable           # team tools + mailbox + task list
puku-powerpack swarm enable --full    # …and spawning teammates
puku-powerpack swarm disable
puku-powerpack swarm status
puku-powerpack swarm templates
puku-powerpack swarm create <team> <template>
puku-powerpack swarm show <team>
puku-powerpack swarm list
puku-powerpack swarm path <team>
```

New in-session command: **`/pp swarm`** — the gate state, the backend, the
teams on disk, and the exact command to run next.

New module: `lib/swarm.mjs` — the pure, testable gate, name
normalisation, template catalogue, definition validator and status
snapshot. Every fs function takes an explicit path.

New patches:

| Patch | Marker | Effect |
|---|---|---|
| `97-swarm-teams.mjs` | `puku_powerpack_swarm_teams_v1` | opens `no()` when the gate is not `off` |
| `98-swarm-spawn.mjs` | `puku_powerpack_swarm_spawn_v1` | permits spawning only in `full` |

`98-swarm-spawn.mjs` depends on `97-swarm-teams.mjs`.

#### Team templates — three, deliberately

| Template | Teammates | Shape |
|---|---|---|
| `review` | 3 | all read-only; each reviews a different area |
| `research` | 3 | two readers + one synthesiser, all read-only |
| `refactor` | 2 | each with an explicit, disjoint set of files |

There is deliberately **no parallel-coding template**. Two teammates editing
the same file is the classic agent-team failure mode, and upstream's task
list does not prevent it. A team is capped at 5 teammates; Claude Code
recommends 3–5.

The definition validator **refuses** to create a team that:

- has no teammates, or more than 5;
- has a teammate with no `prompt`;
- has two teammates with the same `name`;
- has a teammate that is not `readOnly` and does not declare a non-empty
  `fileOwnership`;
- has two teammates whose `fileOwnership` overlaps.

#### The name-normalisation trap, surfaced

Upstream uses two different normalisation functions:

```js
N7(e)  = e.replace(/[^a-zA-Z0-9]/g, "-").toLowerCase()   // config dir
Qae(e) = e.replace(/[^a-zA-Z0-9_-]/g, "-")               // tasks + mailbox
```

For a team named `MyTeam` the config lands at `teams/myteam/` while the
mailbox lands at `teams/MyTeam/` — on a case-sensitive filesystem that
**splits the team in two**. On Windows it works by accident.

The toolkit now *suggests* a lower-case name, *reports* the divergence in
`swarm path` and in the create output, and never silently renames an
existing team (which would orphan a running team's mailbox).

#### The Windows backend is the safe one

Upstream's `teammateMode` is `["auto", "tmux", "in-process"]`. On native
Windows `auto` resolves to **in-process** — pure JavaScript, no PTY, no
POSIX signals, no `tmux`, no WSL. Teardown is `abortController.abort()`.
The swarm feature needs no Windows-specific work.

### Fixed

#### `/pp theme` was advertised but did not exist

`cmdHelp()` advertised `/pp theme`, but `theme` was not in `PP_HEADS` and
there was no `sub === "theme"` dispatcher branch — the command was dead on
arrival. There is now a real `themeReport()` that says whether the theme
presets are installed, disabled (`PUKU_POWERPACK_THEMES=off`), or present,
and lists them.

### Added (tests)

Two new suites, 114 new checks:

- `tests/test-swarm.mjs` — 54 checks: the full three-state gate table,
  name normalisation, the `N7`/`Qae` divergence, template validation,
  deterministic merge, atomic writes, the status snapshot.
- `tests/test-swarm-patches.mjs` — 60 checks: anchor uniqueness against the
  **live** bundle, apply/idempotency/`AnchorError`, `node --check`, the
  live-bundle launch smoke test, and the highest-value test of all — a
  **runtime tool-list probe** that instruments the patched bundle and
  asserts that `TeamCreate`/`TeamDelete` appear when the gate is open and
  are absent when it is `off`, that the `off` tool list is identical to
  upstream's, and that the kill switch restores upstream exactly.

The suite also asserts that upstream's *"teammates cannot spawn other
teammates"* guard — the `Nie` tool-restriction set and the `NHt` function —
is **byte-identical** after patching. The swarm feature does not weaken it.

### Documentation

- `docs/SWARM.md` — the gate, the templates, the team directory, the
  case-sensitivity trap, the environment variables, and an 11-step manual
  verification script.
- `docs/FEATURES.md` — a Swarm section, the `/pp swarm` and `/pp theme`
  rows, and the two new patches in the shipped-patches table.
- `README.md` — a Swarm feature section, the command tables, and the
  roadmap.

## [1.3.0] — 2026-12-04

The patcher stops lying, Shift+Tab reaches godmode, and four new
feature areas ship: clipboard, themes, models and remote hosts.

This release was driven by a research pass over the live bundle
(`dist/cli.mjs`, v1.8.70). That pass found three things worth acting on:
much of what was asked for already existed upstream, the Shift+Tab
complaint had exactly one root cause, and the toolkit itself had
self-inflicted bugs that made it *report success while failing* — worse
than any missing feature.

### Fixed

#### The Shift+Tab ladder never reached godmode

The cycle was `default → acceptEdits → plan → dontAsk → default`. The
`bypassPermissions` rung was built correctly but **always skipped**,
because upstream's availability check reads:

```js
f = (r === "bypassPermissions" || o) && !d && !m
```

`o` is true only when `--allow-god-mode` was passed on the command
line. Without that flag the rung is unreachable — which is why pressing
Shift+Tab again after `dontAsk` never engaged autopilot.

Godmode is now reachable from the cycle **without** `--allow-god-mode`,
via the powerpack's own "godmode available" setting. The upstream deny
semantics are untouched: `disableBypassPermissionsMode === "disable"`
and the `puku_disable_bypass_permissions_mode` flag still win, because
`!d && !m` is preserved exactly.

New patch: `patch/patches/80-godmode-availability.mjs`
(marker `puku_powerpack_godmode_availability_v1`).

#### The patcher reported success while failing

Three separate ways the toolkit could claim a patch was applied when it
was not:

- **A missing anchor was a skip with exit code 0.** `install.ps1` printed
  *"✓ patches applied"* on a completely unpatched bundle. A skipped
  patch now exits non-zero.
- **`restoreBundle` copied the pristine bundle with no md5 check and no
  `node --check`, then deleted the marker.** A partial copy left an
  unrecoverable CLI with no way back. The restore is now verified
  against the recorded pristine md5 and syntax-checked **before** the
  marker is removed.
- **The bundle write was not atomic.** A kill mid-write left a
  truncated 9.9 MB `cli.mjs`. Writes now go tmp → `fsync` → syntax
  check → rename → md5 verify → syntax check of the final file.

Additionally:

- `inspectBundle().stale` was computed but **never surfaced**. After
  `npm update` overwrote the bundle, `doctor` printed *"✓ patched"*
  while every patch was gone. `status` and `doctor` now report `stale`.
- `EBUSY`/`EPERM` on the write (antivirus scanning the bundle) now
  retries with backoff and reports what happened, instead of dumping a
  raw stack trace.
- Two patches claiming the same region of the bundle are now detected
  as an **anchor conflict** and refused.
- Patches may declare `dependsOn`; dependencies are resolved
  topologically and an unmet dependency is an **error**, not a skip.
- A bundle version guard records the version the marker was written
  against and warns loudly when the bundle has moved on.
- Backups rotate — the three newest originals are kept per bundle tag,
  and `puku-powerpack gc` prunes the rest.

#### `puku-god.cmd` was advertised but never created

`/pp godmode` told users to run a command that did not exist. The
launcher is now in the launcher table and is actually written.

#### `lib/` was not in `package.json` `files`

`lib/srtwin.mjs` never shipped in the npm tarball, so the sandbox path
resolver was missing from an installed copy. `lib/` and `tools/` are now
shipped.

#### The host CLI fell through from `get` into `status`

`case 'get':` had no `break`, so downloading a file also ran a full
host-reachability sweep. Fixed, and covered by a static-analysis test
that fails if any subcommand case loses its terminating `break`.

#### Drag-and-drop paths containing spaces

Unquoted Windows paths with spaces were rejected, and `path.relative`
was called with backslash paths without a platform guard. Both fixed.

#### Click-to-focus could steal focus after a blur

The `clicked` flag was set true and never cleared, so the "click
outside → focus is not stolen" guarantee could not hold.

#### The WSL `HOME` bug in the PATH fixer

Under WSL, `os.homedir()` returns the Linux home (`/home/user`), so
`fix-path.mjs` wrote a broken POSIX path into the **Windows** registry
PATH. It now detects WSL and resolves the Windows home instead.

### Added

#### Clipboard (`docs/CLIPBOARD.md`)

The bundle already ships a complete mouse subsystem — SGR reporting,
press/release/drag/double-click/hover dispatch — but **right-click was
explicitly discarded**: the handler read the button mask and returned
early on anything that was not the left button. So in the stock CLI a
right-click did nothing at all.

- **Right-click pastes** the clipboard into the composer. It becomes a
  synthetic `Ctrl+Shift+V`, so there is exactly one paste
  implementation; the click is then neutralised so it does not also
  move the text cursor.
- **`Ctrl+Shift+V`** and **`Alt+V`** paste as literal text. The
  toolkit's version reads the **system clipboard** (PowerShell
  `Get-Clipboard -Raw`, with a 3-second timeout so a hung shell cannot
  freeze the composer), not the terminal's paste buffer, so it works
  even when the terminal has no buffer of its own.
- **`Ctrl+Shift+C`** copies the whole composer buffer.
- **OSC 52** encoding/decoding for sessions where the clipboard lives on
  another machine (SSH).

Pasted text is normalised: `\r\n` and `\r` → `\n`, tabs → four spaces,
trailing newlines stripped. The last rule matters — **a paste must
never auto-submit the prompt**.

Switch: `PUKU_POWERPACK_CLIPBOARD=off`, `PUKU_POWERPACK_RIGHTCLICK=off`.

New patch: `patch/patches/90-clipboard-rightclick.mjs`
(marker `puku_powerpack_clipboard_rightclick_v1`).

#### Theme presets (`docs/THEMES.md`)

The bundle already has a `/theme` command with six themes and 28+
semantic colour tokens. What it lacked was a way to feed it a palette
you already like.

- **Ghostty and MobaXterm presets**, parsed from those applications' own
  config files when present, with built-in defaults when they are not.
- **Five shipped presets**: `pp-ghostty-dark`, `pp-ghostty-light`,
  `pp-mobaxtrem-dark`, `pp-mobaxtrem-light`, `pp-solarized`.
- **A content-kind → token map**, so tool output, errors, diffs, file
  paths, commands and diff statistics each get a distinct colour rather
  than sharing the foreground.
- **A colourblind/daltonize toggle** layered on top of any preset.
- **Per-project theme overrides** via `.puku-cli/settings.local.json`.
- **A preview gallery** that renders each preset's palette before you
  apply it.
- `puku-powerpack theme list | reset | --from <file> | <preset>`.

New patch: `patch/patches/95-theme-presets.mjs`
(marker `puku_powerpack_theme_presets_v1`).
New module: `lib/themes.mjs`.

#### Model tiers and profiles (`docs/MODELS.md`)

puku-cli's `/model` already has a picker, a validator and a tier map
(`free`, `test`, `student`, `pro`, `power`, `max`). What it does not
have is a way to reach the models that are **already in the bundle but
not on the public list** — so `/model gpt-5.4` was rejected.

- **Four extra models** exposed: `gpt-5.4`, `gpt-5.3-codex-spark`,
  `gpt-4o`, `gemini-2.5-pro-preview-03-25`.
- **Five `pp-*` guardrail tiers**: `pp-free`, `pp-standard`, `pp-fast`,
  `pp-pro`, `pp-max`. The upstream tiers are **not** modified.
- **Per-task profiles** — a named bundle of model + tier + thinking
  level. Shipped: `plan`, `build`, `fast`, `quick`, `review`. Your own
  live in `~/.puku-cli/model-profiles.json`. A profile with the same
  name as a shipped one **replaces** it entirely; a malformed profile is
  skipped, not fatal.
- **Per-project model overrides** via `.puku-cli/settings.local.json`.
  The override is narrow — it sets the model, and cannot widen your
  permissions.
- Switch: `PUKU_POWERPACK_MODELS=on` (also implied by having profiles).

New patch: `patch/patches/96-model-profiles.mjs`
(marker `puku_powerpack_model_profiles_v1`).
New module: `lib/models.mjs`.

#### Remote host manager (`docs/HOSTS.md`)

The bundle's `sshConfigs` is a **schema stub with zero runtime**, so the
feature has to live in the powerpack CLI.

- **`~/.ssh/config` parsing** — `Host`, `HostName`, `User`, `Port`,
  `IdentityFile`, `ProxyJump`. Multi-pattern `Host` blocks are
  expanded; negated patterns are skipped.
- **A managed table** in `~/.puku-cli/hosts.json`. A name in both places
  resolves to the managed entry, so an SSH alias can be overridden
  without editing the SSH config.
- **Remote command execution** — `puku-hosts exec <host> -- <cmd>`.
- **File transfer** — `puku-hosts put` / `get`, via `scp`.
- **A reachability dashboard** — a TCP connect per host, with the
  round-trip time. No SSH handshake, no authentication, no command
  execution: the honest answer to "is the machine on?".
- **A destructive-command guard** that refuses dangerous commands
  **locally**, before anything is sent over the wire, so a blocked
  command never reaches the remote host's logs.

Safety properties enforced in code and covered by tests: `BatchMode=yes`
is always passed (so an automated run fails instead of hanging on a
password prompt), no TTY is ever allocated, the SSH config is read-only,
and dry runs never connect.

#### Encrypted credential store (`docs/SECRETS.md`)

The bundle ships a credential store with a macOS `keychain` backend
only.

- **`windows-credential`** — Windows Credential Manager via the
  `CredentialManagement` PowerShell module (`cmdkey` cannot read
  passwords back, so it cannot be used here).
- **`dpapi`** — a file encrypted with `ProtectedData` in `CurrentUser`
  scope, decryptable only by your Windows account.
- **`plaintext`** — the existing `.credentials.json`, kept as a fallback.
- `puku-powerpack secrets backend <name>` chooses; the setting key is
  `credentials.backend`.
- Secret values are **never logged**, by the store or by any command
  that touches it.
- `doctor` checks the DACL on `~/.puku-cli` and `~/.puku-cli/backups`
  for `Everyone` / `Users` access.

New module: `lib/credentials.mjs`.

### Changed

- The bundle's public model list `Fa` is **not** extended. It appears in
  the `/model` help text, the settings-schema description and the
  mistype error, and extending it would advertise models that are only
  reachable with the powerpack enabled. The powerpack merges the extra
  models in at the five points that matter instead.
- `/pp` gained `hosts`, `secrets`, `theme`, `model`, `sandbox`,
  `godmode` and `repair` subcommands, with an updated `buildHelp()`.
- `uninstall` is now complete — it removes `backups/`, `audit/`,
  `mouse.env`, the root marker, the `~/.bin/*.cmd` shims and the
  `.puku-powerpack.*.json` markers, and restores `settings.json`.
- A **real-bundle launch smoke test** was added: `node <patched
  cli.mjs> --version` must exit 0. A patch that parses but throws a
  `ReferenceError` at import time would otherwise ship undetected.

### Tests

24 suites, all passing. New this release:

- `test-patcher-hardening.mjs` — atomic write, `EBUSY` retry, verified
  restore, skip → non-zero exit, anchor-conflict detection, dependency
  ordering, backup rotation.
- `test-godmode-availability.mjs` — the ladder reaches
  `bypassPermissions` with the setting on, and **does not** when
  `disableBypassPermissionsMode === "disable"`.
- `test-clipboard.mjs` — right-click paste, OSC 52 encode/decode, the
  PowerShell clipboard fallback, paste normalisation.
- `test-themes.mjs` — Ghostty/MobaXterm palette parsing, the category →
  token map, the colourblind transform.
- `test-model-profiles.mjs` — tier resolution, profile replacement and
  skip-on-malformed, per-project overrides.
- `test-credentials.mjs` — backend round-trip against a fake store, and
  an assertion that secrets never appear in logs.
- `test-hosts.mjs` — `~/.ssh/config` parsing, host-table CRUD, the
  dispatcher fall-through check.
- `test-dragdrop.mjs` — the detector against real Windows paths
  (quoted, unquoted-with-space, UNC, directory, multi-line).


## [1.2.1] — 2026-12-04

The Windows sandbox stops reporting a missing binary, and the permission
model explains itself.

### Added

#### The Windows sandbox path resolver (`lib/srtwin.mjs`)

puku-cli's `/sandbox` Dependencies panel showed this red line on a default
Windows install:

```
puku-win: no puku-win path configured; set windows.srtWin.path
```

The binary **is** present — it ships inside the npm package — but
puku-cli reads the path from `settings.json`, and its own fallback resolver
looks for the *standalone-binary* layout
(`<exe-dir>/vendor/puku-win/<arch>/puku-win.exe`), not the npm package
layout. Under npm it finds nothing.

> There was a **second**, deeper cause here, and it was an upstream bug
> rather than a configuration error — see
> [The `/sandbox` panel false negative](#the-sandbox-panel-false-negative)
> below. The path was configured all along; the panel was reading the wrong
> place.

`lib/srtwin.mjs` resolves the path dynamically:

- asks `@puku-ai/sandbox-runtime` for its exported `VENDORED_PUKU_WIN_EXE`
  constant — the authoritative source,
- falls back to walking `node_modules` for other layouts,
- tries every plausible CPU architecture.

Nothing is hard-coded, so the path survives an npm prefix change, a
puku-cli upgrade, or a different CPU architecture. The module **never
writes** — a test enforces that.

- `puku-powerpack sandbox` — reports the sandbox state and the
  `puku-win.exe` path in one of three states: **ok**, **not-configured**, or
  **missing** (set but stale, usually after an upgrade).
- `puku-powerpack sandbox --repair` — writes the resolved path into
  `settings.json`.
- `puku-powerpack init` — now writes the path on a fresh install, so a new
  machine never shows the red line.
- `puku-powerpack doctor` — new check reporting the `srtWin` state,
  including the stale-path case.
- `puku-powerpack status` — now reports the `puku-win path`.
- `/pp sandbox` — now reports the real path and whether the binary is
  present, plus the UAC-elevation instructions.
- `templates/settings.user.json` — carries a `sandbox` block.

#### The `/sandbox` panel false negative (`70-sandbox-deps.mjs`)

Writing the path into `settings.json` was **not enough** to clear the red
line, because the panel never read `settings.json` in the first place.

The Dependencies panel resolves the binary through the **runtime-resolved**
sandbox config — the object the sandbox assigns during its `initialize()`
path. On a box that has not been provisioned, `sandbox.enabled` is `false`,
so that runtime config is `undefined`, the resolver throws
`puku_win_not_found`, and the panel reports a path that is not missing.

That is a genuine upstream bug: the *correct* setting for an unprovisioned
box is the one that triggers it.

The patch makes the Windows branch of the dependency check fall back to the
**persisted** `settings.json` when the runtime config is absent:

- the runtime config still wins when it exists, so a provisioned sandbox
  behaves exactly as before,
- the fallback honours `PUKU_CONFIG_DIR`,
- it is entirely defensive — a missing or malformed settings file returns
  `undefined` and reproduces the original error message rather than
  crashing.

The bundle is ESM, so the injected helper uses the bundle's own `fs`
accessor (`ut()`) rather than `require("fs")`, and builds the path by string
concatenation so it needs no second module import.

A new suite, `tests/test-sandbox-deps.mjs`, extracts the injected helper
out of a patched bundle and runs it in a harness that mirrors the bundle's
environment — covering the resolved path, a missing settings file, a
malformed one, and a settings file with no `srtWin` block.

#### The permission explainer

`dontAsk` does **not** mean *"don't ask me about the safe stuff"*. It means
**never prompt** — anything that does not match an allow rule is **denied**,
with no fallback to a question. The upstream mode picker even says *"ask for
the rest"*, which is wrong. That is the single most common puku-cli
misunderstanding, and it is why commands get silently refused.

Two commands now make the rules visible:

- `puku-powerpack permissions` — the mode, the gates, and the rule counts.
- `puku-powerpack permissions --verbose` — every allow / deny / ask rule.
- `/pp why` — the same information, in-session.

Both read the **persisted** `settings.json`, not the in-memory object the
CLI holds — the latter does not carry the `permissions` sub-tree, so a
report built from it would show *"0 allow rules"* on a configuration that
has dozens.

#### Session inspectors

- `/pp where` — cwd, config dir, node version, platform, current mode,
  godmode/autopilot availability, fast mode, MCP servers and tools, plugins,
  agents.
- `/pp tasks` — todo lists, todo counts, background tasks, tracked files,
  file snapshots.
- `/pp diff` — the files edited in this session.

#### Per-patch implementation validation (`patch/patcher.mjs`)

A patch's implementation lives inside a `const IMPL = \`…\`` template
literal, and that literal is parsed again as code. Two classes of mistake
survive the final `node --check` on the assembled 9.9 MB bundle, because the
error points at a line number inside a giant file rather than at the patch:

1. **A stray backtick** inside the IMPL terminates the template literal
   early. Everything after it becomes garbage.
2. **An unknown string escape** is silently collapsed by the parser, so
   `"\?"` becomes `"?"` — which turns a regex like `/\?$/` into `/?$/` (an
   *optional* question mark that matches everything).

The patcher now validates **each patch on its own** before splicing it in:
no raw backticks, the emitted IMPL must parse, and no unknown escapes in
the emitted string literals. When a patch fails, the error names the file:

```
  [ERROR]    mode-command — /mode and /pp slash commands …
             10-mode-command.mjs: the emitted IMPL does not parse —
```

### Fixed

- `/pp sandbox` fell through to the mode handler and printed
  *"Unknown mode: `doctor`"*. The CLI resolves a command name at the first
  space and passes the **rest** as the argument, so `/pp doctor` arrives as
  `"doctor"` (the `pp` alias is matched and stripped), not `"pp doctor"`.
  The dispatch now recognises a bare known subcommand as well as the
  `pp `-prefixed form.
- `/pp sandbox` reported *"not configured"* even when the path **was** in
  `settings.json`, because it read the in-memory settings object. It now
  reads the file from disk, honouring `PUKU_CONFIG_DIR`.
- The `/pp` handler used `require("fs")`, which does not exist in the ESM
  bundle. It now uses dynamic `await import(...)`.
- `test-patcher.mjs` extracted the injected command by searching for the
  first `})();`, which stops at a *nested* immediately-invoked function and
  produced an expression that did not parse. The extraction now brace-matches.

### Changed

- The patcher tags each patch with its source file, so a failure names the
  file instead of a line number inside the bundle.

## [1.2.0] — 2026-12-03

Three new features land, and the permission model stops lying to you.

### Added

#### Godmode in the Shift+Tab cycle (`40-godmode-cycle.mjs`)
Upstream puku-cli's permission cycle has two structural problems that make
godmode unreachable on a normal (non-`ant`) account:

- `dontAsk` is **never a cycle target** — it is a dead end that always exits
  to `default`.
- `bypassPermissions` requires `isBypassPermissionsModeAvailable`, which is
  only `true` when the CLI is launched with `--god-mode`. The whole first
  branch is additionally gated behind `process.env.USER_TYPE === "ant"`.

Net effect for a regular user: the cycle was only
`default → acceptEdits → plan → default`. Godmode and autopilot could never
be reached.

The patch replaces the cycle function with one where **every rung is
reachable**:

```
default → acceptEdits → plan → dontAsk → bypassPermissions → auto
```

An unavailable mode is *skipped* rather than trapping the cycle, so the
ladder never dead-ends.

**Why `--allow-god-mode` and not `--god-mode`:** the upstream
`--allow-god-mode` flag sets `isBypassPermissionsModeAvailable: true`
**without** activating bypass mode. That is the clean, upstream-sanctioned
way to make godmode *available* — the user then chooses to enter it with
Shift+Tab. `puku-godmode.cmd` uses that flag; `puku-god.cmd` (pre-existing)
still passes `--god-mode` for godmode ON from the first prompt.

**Safety is unchanged:** godmode removes *approval prompts*, not the guard
rails. The destructive-command `deny` list (`rm -rf`, force-push, `format`,
`diskpart`) and the `pre-bash-guard.sh` hook still fire in every mode.

#### Drag-and-drop file attachment (`50-drag-drop.mjs`)
Dragging a file from Explorer into Windows Terminal / Ghostty inserts the
file's **quoted absolute path** as plain text, which the user then has to
hand-edit into `@README.md`.

The patch intercepts the chat input's paste handler (`EH`) and converts a
terminal file-drop payload into the same `@relative/path` mention form the
IDE `@`-mention pipeline already produces, so the file renders as a chip and
is read through the normal file pipeline.

Guard rails:

- Only a **single** path triggers the conversion — a multi-file drop keeps
  the plain-text behaviour.
- The path must resolve via `statSync` to an existing **file** — directory
  drops keep plain text.
- The existing paste-size guard (`WYe` / `_Ae`) is untouched, so large pastes
  behave exactly as before.
- Escape hatch: `PUKU_POWERPACK_DRAGDROP=off`.

#### Colorized replay browser (`60-replay-browser.mjs`)
A new `/replay` slash command (aliases `history`, `hist`, `repl`) implemented
as a `local-jsx` command, in the style of Ghostty / MobaXterm.

```
  ▌ REPLAY                                    34 entries · C:\Users\you

  ── SLASH COMMANDS ─────────────────────────── 6 ──────────────
   20:14   /mode godmode

  ── SHELL ─────────────────────────────────── 12 ──────────────
   19:48   git status --short

  ↑↓ navigate · enter replay · / filter · esc close
```

- Data source: the bundle's own `jJr()` history enumerator, falling back to
  the raw `history.jsonl` file.
- Categorisation by rule, in priority order: slash command → shell → edit →
  question → path → prompt.
- Entries are grouped **by day**, then by category; categories are ordered
  by most-recent activity; entries within a category are newest-first.
- **↑↓** navigate, **Enter** replays the entry into the prompt
  (`nextInput` + `submitNextInput`), **Esc** closes, `/replay <text>` filters.
- Palette uses only the **89 documented theme tokens** — no hardcoded RGB —
  so the browser follows `/theme` light/dark automatically.
- Escape hatch: `PUKU_POWERPACK_REPLAY=off`.

#### Extended `/pp` subcommands
`10-mode-command.mjs` gains:

| Subcommand | Reports |
|---|---|
| `/pp godmode` | current mode, whether godmode is available, the Shift+Tab ladder, the safety note |
| `/pp sandbox` | sandbox state, the settings values, and the **UAC-elevation requirement** |
| `/pp dragdrop` | drag-and-drop status, how it works, how to disable it |
| `/pp dragdrop on\|off` | toggle it for the session |
| `/pp replay` | replay browser status and usage |
| `/pp doctor` | extended with the godmode / drag-drop / replay checks |

#### Powerpack CLI verbs
- `puku-powerpack features` — reports each feature's patched/unpatched state,
  its env-var state, how to enable it, and returns exit code 1 if anything is
  missing.
- `puku-powerpack launchers [--install]` — reports the `puku-godmode.cmd` and
  `puku-replay.cmd` shims in `%APPDATA%\npm`, and can create them.

#### New launcher shims
- `puku-godmode.cmd` — `puku-cli --allow-god-mode` (godmode one Shift+Tab away)
- `puku-replay.cmd` — `puku-cli` (then `/replay`)

### Fixed

#### The sandbox no longer breaks every Bash call
Enabling the Windows sandbox non-elevated installs broken WFP filters and
fails with `install_wfp_failed` / `install_user_failed` / `install_timeout`.
Every Bash call then dies with `Sandbox failed to initialize.`

`sandbox.enabled` is now `false` by default. `/pp sandbox` explains that the
sandbox requires `puku-win.exe install` from an **Administrator** terminal
(once), and only then should `sandbox.enabled` be turned on.

#### `dontAsk` no longer silently denies everything
`dontAsk` **denies** anything that does not match an allow rule — it never
falls back to a prompt. With a `settings.json` holding only narrow per-command
rules, every Bash call was denied even though the user had configured the
mode for auto-approval.

The Powerpack's settings template now ships **blanket allow rules** for
`Bash`, `Read`, `Write`, `Edit`, `Glob`, `Grep`, `LS`, `WebFetch`,
`WebSearch`, `Task`, `Agent`, and `NotebookEdit`, so `dontAsk` and the other
modes behave the way their names suggest.

### Changed

- The patcher test suite's synthetic bundle gained the permission-cycle and
  paste-handler anchors, so the new patches are covered by the same
  anchor-check → `node --check` → idempotency assertions as the old ones.
- `tests/test-patcher.mjs` now expects 6 applied patches and asserts the
  replay command's registry entry explicitly.
- `README.md` documents the new features, the config-vs-patch layering for
  them, the new CLI verbs, and the new launchers.
- New docs: `docs/GODMODE.md` and `docs/REPLAY.md`.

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
