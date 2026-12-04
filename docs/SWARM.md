# 🐝 Swarm — agent teams on Windows

Run **puku-cli's agent teams** on Windows. A team lead spawns teammates with
independent contexts, they talk to each other through a mailbox, and they
share one task list.

> **puku-cli already ships agent teams.** The Powerpack does not build a
> second orchestrator — it opens the upstream gate, adds a safety rail, and
> gives you a way to see what a swarm is doing.

---

## Table of contents

- [What you get](#what-you-get)
- [The three-state gate](#the-three-state-gate)
- [Turning it on](#turning-it-on)
- [The templates](#the-templates)
- [Creating a team](#creating-a-team)
- [Using a team in a session](#using-a-team-in-a-session)
- [The team directory](#the-team-directory)
- [The case-sensitivity trap](#the-case-sensitivity-trap)
- [Environment variables](#environment-variables)
- [Turning it off](#turning-it-off)
- [How it works](#how-it-works)
- [What the patches do](#what-the-patches-do)
- [Manual verification script](#manual-verification-script)
- [Troubleshooting](#troubleshooting)

---

## What you get

Upstream puku-cli v1.8.70 contains a complete agent-team implementation:

| Capability | Upstream symbol | Windows-safe? |
|---|---|---|
| `TeamCreate` tool | `Zfa()` | yes |
| `TeamDelete` tool | `ega()` | yes |
| `SendMessage` tool | `tga()` | yes |
| In-process teammate spawn | `R4t` | yes — pure JS |
| Teammate mailbox | `Rc`, `p4t`, `mYe`, `gYe` | yes |
| Shared task list | `_p` module | yes |
| `TaskCreate` / `TaskGet` / `TaskList` / `TaskUpdate` | `j6r`/`Y6r`/`Z6r`/`oqr` | yes |

The backend is **in-process** — plain JavaScript. No PTY, no POSIX signals,
no `tmux`, no WSL. It is the Windows-safe path, and upstream already picks
it by default on native Windows (`teammateMode: "auto"`).

### What is missing out of the box

**One thing**: upstream gates the whole feature behind a single function.

```js
function no() {
  if (process.env.USER_TYPE === "ant") return true;
  if (!Ke(process.env.PUKU_CLI_EXPERIMENTAL_AGENT_TEAMS) && !IHi()) return false;
  if (!on("puku_amber_flint", true)) return false;
  return true;
}
```

For an ordinary user that returns `false`, so `TeamCreate`, `TeamDelete` and
the mailbox are all switched off. The two documented escape hatches are
both unusable in practice:

- `PUKU_CLI_EXPERIMENTAL_AGENT_TEAMS=1` — works, but it is a **global env
  var** that grants full access with no acknowledgement.
- `--agent-teams` — **dead**. The CLI's own option parser rejects the flag
  with `error: unknown option '--agent-teams'`.

So the Powerpack supplies the missing piece: a **settings-based, opt-in,
reversible, three-state gate** that you control per machine.

---

## The three-state gate

| State | Team tools | Mailbox | Task list | Spawning a teammate |
|---|---|---|---|---|
| `off` | ✗ | ✗ | ✓ | ✗ |
| `read-only` | ✓ | ✓ | ✓ | ✗ |
| `full` | ✓ | ✓ | ✓ | ✓ |

`off` is **byte-identical to upstream** — the patched bundle behaves exactly
as an unpatched one. That is asserted by the test suite.

`read-only` is the interesting middle: the team tools, the mailbox and the
shared task list all work, but the `Agent` tool refuses a `team_name`. That
is enough to *observe* a team and to use the shared task list, without
paying the token cost of actually running teammates.

`full` additionally permits spawning.

### Why two acknowledgements

Claude Code's own documentation warns that teams cost **significantly more
tokens** than a single agent. Opening the gate silently would be a bad
trade, so `full` needs two explicit opt-ins:

- `spawnTeammates` — I understand spawning costs more tokens.
- `acknowledgeTokenCost` — I understand a team is not a single agent.

`read-only` needs only `enabled`.

---

## Turning it on

```powershell
# team tools + mailbox + shared task list, but no spawning
puku-powerpack swarm enable

# everything, including spawning teammates
puku-powerpack swarm enable --full

# check what state you are in
puku-powerpack swarm status
```

This writes to `%USERPROFILE%\.puku-cli\settings.json`:

```json
{
  "powerpack": {
    "swarm": {
      "enabled": true,
      "spawnTeammates": true,
      "acknowledgeTokenCost": true
    }
  }
}
```

The flags are also settable by hand, or per-session with the environment
variable (below).

### In-session

```text
/pp swarm
```

prints the gate state, the backend, the teams on disk, and the exact command
to run next.

---

## The templates

```powershell
puku-powerpack swarm templates
```

| Template | Teammates | Shape |
|---|---|---|
| `review` | 3 | all read-only; each reviews a different area |
| `research` | 3 | two readers + one synthesiser, all read-only |
| `refactor` | 2 | each with an explicit, disjoint set of files |

Three templates, deliberately. Claude Code recommends **3–5 teammates**; the
Powerpack caps a team at **5**.

There is deliberately **no parallel-coding template**. Two teammates editing
the same file is the classic agent-team failure mode, and upstream's task
list does not prevent it. The `refactor` template is the only one that lets
a teammate write, and it must declare disjoint `fileOwnership` — the
validator refuses to create a team where two members can write the same
file.

---

## Creating a team

```powershell
# from a template
puku-powerpack swarm create MyTeam review

# machine-readable
puku-powerpack swarm create MyTeam review --json
```

The definition lands at:

```text
%USERPROFILE%\.puku-cli\teams\MyTeam.swarm.json
```

### A definition, by hand

```json
{
  "name": "MyTeam",
  "teammates": [
    {
      "name": "security",
      "prompt": "Audit the auth module for injection and authz bugs.",
      "readOnly": true
    },
    {
      "name": "api",
      "prompt": "Check the public API for breaking changes.",
      "readOnly": true
    }
  ]
}
```

### Validation rules

`puku-powerpack swarm create` refuses to write a definition that:

- has no teammates, or more than 5;
- has a teammate with no `prompt`;
- has two teammates with the same `name`;
- has a teammate that is **not** `readOnly` and does **not** declare a
  non-empty `fileOwnership`;
- has two teammates whose `fileOwnership` overlaps.

A one-member team is allowed but warns.

### Other subcommands

```powershell
puku-powerpack swarm list          # the teams on disk
puku-powerpack swarm show MyTeam   # one definition
puku-powerpack swarm path MyTeam   # where its config, mailbox and tasks live
```

---

## Using a team in a session

Start `puku-cli` normally. The `TeamCreate` tool is available whenever the
gate is not `off`.

A typical session:

1. Ask for a team: *"create a review team with three members, one per area."*
2. puku-cli calls `TeamCreate` with the team definition.
3. The lead spawns teammates — each with its **own context**, so they do not
   each re-read the whole repo.
4. Teammates communicate through the mailbox (`SendMessage`) and share the
   task list (`TaskCreate` / `TaskUpdate`).
5. The lead collects the results.

**Teammates cannot spawn teammates.** Upstream enforces this with a flat
roster check, and the Powerpack deliberately leaves that guard byte-identical
— it is asserted by the test suite.

---

## The team directory

```text
%USERPROFILE%\.puku-cli\teams\
├── MyTeam.swarm.json      ← the definition (created by the toolkit)
└── MyTeam\                ← upstream's runtime directory
    ├── config.json
    ├── inboxes\
    └── tasks\
```

The runtime directory is created by upstream, not by the toolkit.

---

## The case-sensitivity trap

Upstream uses **two different** name-normalisation functions:

```js
N7(e)  = e.replace(/[^a-zA-Z0-9]/g, "-").toLowerCase()   // config dir
Qae(e) = e.replace(/[^a-zA-Z0-9_-]/g, "-")               // tasks + mailbox
```

For a team named `MyTeam`:

- config → `teams/myteam/config.json` (lower-cased)
- mailbox → `teams/MyTeam/inboxes/` (case preserved)

On a case-sensitive filesystem that **splits the team in two**. On Windows
(case-insensitive NTFS) it happens to work by accident.

The toolkit therefore:

- **suggests** a lower-case name (`MyTeam` → `myteam`) and tells you when the
  two paths diverge;
- **never silently renames** an existing team — that would orphan a running
  team's mailbox;
- reports the divergence in `swarm path <team>` and in the create output.

Use a lower-case name from the start and the trap never applies.

---

## Environment variables

| Variable | Effect |
|---|---|
| `PUKU_POWERPACK_SWARM=off` | **kill switch** — upstream behaviour, unconditionally |
| `PUKU_POWERPACK_SWARM=read-only` | force read-only |
| `PUKU_POWERPACK_SWARM=full` | force full |
| `PUKU_CONFIG_DIR` | where the settings and teams live |

The env var **overrides** the settings file in both directions — it is the
kill switch. An unrecognised value fails **closed** (to `off`), never open.

```powershell
# one-off, full access, ignoring the settings file
$env:PUKU_POWERPACK_SWARM = "full"; puku-cli

# prove the kill switch works
$env:PUKU_POWERPACK_SWARM = "off"; puku-cli
```

### What about `PUKU_CLI_EXPERIMENTAL_AGENT_TEAMS`?

It is **deliberately ignored** by the Powerpack's gate. Upstream's env flag
grants full access with no acknowledgement, and the Powerpack does not
silently inherit that. If you set it, upstream's own gate opens — but the
Powerpack's spawn guard still requires `full`, so
`puku-powerpack swarm enable --full` is the supported path.

---

## Turning it off

```powershell
puku-powerpack swarm disable
```

This clears all three flags and returns you to upstream behaviour. The team
definitions on disk are left alone — they are inert without the gate.

---

## How it works

Upstream's `no()` gate does **two different jobs** across its 102 call
sites:

1. **Visibility** — `isEnabled()` on `TeamCreate`, `TeamDelete` and
   `SendMessage`; the mailbox hooks; the rendering; the task-owner
   attribution.
2. **Spawn authorisation** — the `Agent` tool refuses a `team_name` when
   `no()` is false.

So the Powerpack splits it:

- **`97-swarm-teams.mjs`** patches the *opening* of `no()`. When the gate is
  not `off`, the team tools, the mailbox and the task-owner attribution
  become visible.
- **`98-swarm-spawn.mjs`** patches the *spawn site specifically*. When the
  gate is `full`, a teammate may be spawned; otherwise the tool throws an
  error that tells you exactly what to set.

The visible tool list is therefore **identical** in `read-only` and `full`.
Only the spawn decision differs.

### The three-state gate, precisely

Precedence, highest first:

| # | Condition | State |
|---|---|---|
| 1 | `PUKU_POWERPACK_SWARM` ∈ `{off, 0, false, no}` | **off** |
| 2 | `PUKU_POWERPACK_SWARM` ∈ `{read-only, readonly, ro}` | read-only |
| 3 | `PUKU_POWERPACK_SWARM` ∈ `{1, true, yes, on, full}` | **full** |
| 4 | `settings.powerpack.swarm.enabled === true` | read-only |
| 5 | `enabled && spawnTeammates && acknowledgeTokenCost` | **full** |
| 6 | otherwise | off |

Malformed settings **fail closed** to `off`.

---

## What the patches do

| Patch | File | Effect |
|---|---|---|
| `swarm-teams` | `patch/patches/97-swarm-teams.mjs` | opens `no()` when the gate is not `off` |
| `swarm-spawn` | `patch/patches/98-swarm-spawn.mjs` | permits spawning only in `full` |

Both are `required: false` — the bundle still works without them.

**What the patches deliberately do NOT touch:**

- the `Nie` tool-restriction set — upstream removes `Agent` from *subagent*
  and *teammate* contexts on purpose, so a teammate cannot spawn another
  teammate. Patching it would break that guard.
- the `NHt` function — the flat-roster check, upstream's own
  "Teammates cannot spawn other teammates" guard.

Both are asserted byte-identical after patching, by the test suite.

---

## Manual verification script

A real swarm cannot be CI-verified — it needs a model and API access. Run
this by hand once after installing:

1. `puku-powerpack swarm enable --full` → confirm all three flags are set.
2. `puku-powerpack swarm status` → gate reports `full`.
3. Launch `puku-cli` → confirm `TeamCreate`, `TeamDelete` and `SendMessage`
   are in the tool list (`Agent` was there all along).
4. `/pp swarm` → in-session status shows `full`.
5. `puku-powerpack swarm create ReviewTeam review` → confirm 3 teammates.
6. In-session, ask for a review team → confirm `TeamCreate` succeeds and the
   teammate count is 3.
7. `TaskList` → confirm the teammates' tasks appear in the **shared** list.
8. `SendMessage` between two teammates → confirm it round-trips.
9. Ask a teammate to spawn a sub-teammate → confirm it is **refused** with
   the flat-roster message.
10. `puku-powerpack swarm disable` → relaunch → confirm `TeamCreate` is
    gone.
11. `PUKU_POWERPACK_SWARM=off puku-cli` → confirm upstream behaviour
    exactly.

Steps 10 and 11 are the important ones: they prove the feature is
reversible.

---

## Troubleshooting

**`TeamCreate` is not in the tool list**

The gate is `off`. Run `puku-powerpack swarm status` and `/pp swarm`.

**`Agent Teams is not yet available on your plan.`**

That is upstream's message, which means the spawn patch is not applied.
Run `puku-powerpack status` to check the patch list, then
`puku-powerpack install` and restart puku-cli.

**`Spawning a teammate needs the full swarm state...`**

That is the Powerpack's message. The gate is `read-only`. Run
`puku-powerpack swarm enable --full`.

**The team was created but no teammates appear**

Check the gate is `full` (spawning needs it), then check the team
definition validates: `puku-powerpack swarm show <name>`.

**`ENAMETOOLONG` or a path that does not match**

You used a name whose config dir and mailbox dir diverge — see
[the case-sensitivity trap](#the-case-sensitivity-trap). Use a lower-case
name.

**Everything is off even though I set the env var**

An unrecognised value fails closed. Use exactly `off`, `read-only` or
`full`.

---

## See also

- [FEATURES.md](FEATURES.md) — every feature at a glance
- [THEMES.md](THEMES.md) — theme presets and palettes
- [MODELS.md](MODELS.md) — model tiers and profiles
- [GODMODE.md](GODMODE.md) — permission modes
