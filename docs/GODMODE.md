# 🚀 Godmode & the mode ladder

This document explains what godmode actually is, why upstream makes it
hard to reach, and what the Powerpack changes.

---

## The permission modes

puku-cli has six permission modes. They are not all equal, and the
difference between them is where most "it still asked me to approve it"
complaints come from.

| Mode | What it does |
|---|---|
| `default` | Asks before each action |
| `acceptEdits` | Edits files automatically, asks before running commands |
| `plan` | Read-only — no edits, no commands |
| `dontAsk` | Auto-approves anything that matches an **allow rule**, denies the rest |
| `bypassPermissions` | **Godmode** — asks about nothing |
| `auto` | **Autopilot** — plans, executes, verifies, repeats |

### The `dontAsk` trap

`dontAsk` is the most misunderstood mode. It does **not** mean "don't ask
me, just do it". It means:

> Approve anything that matches an allow rule. **Deny** everything else.

It never falls back to a prompt. So if your `settings.json` contains only
narrow per-command rules like `Bash(git status:*)`, then in `dontAsk` mode
`git status` runs and *everything else is denied* — silently, with no
prompt to explain why.

The fix is to ship **blanket allow rules** for the tools you trust:

```json
{
  "permissions": {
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
    ]
  }
}
```

The Powerpack's template does this for you, and the destructive-command
`deny` list is kept separate so it still wins.

To see where you actually stand:

```powershell
puku-powerpack permissions           # mode, gates, rule counts
puku-powerpack permissions --verbose # every allow / deny / ask rule
```

```
> /pp why                            # the in-session view
```

Both read the **persisted** `settings.json`. The in-memory settings object
the CLI holds does not carry the `permissions` sub-tree, so a report built
from it would show *"0 allow rules"* on a configuration that has dozens.

---

## Why godmode is unreachable by default

The Shift+Tab cycle is implemented by one minified function. Upstream, it
reads roughly like this:

```js
case "default":
  if (process.env.USER_TYPE === "ant") {
    if (isBypassPermissionsModeAvailable) return "bypassPermissions";
    if (Ann(e)) return "auto";
    return "default";
  }
  return "acceptEdits";
case "acceptEdits": return "plan";
case "plan":
  if (isBypassPermissionsModeAvailable) return "bypassPermissions";
  if (Ann(e)) return "auto";
  return "default";
case "bypassPermissions":
  if (Ann(e)) return "auto";
  return "default";
case "dontAsk": return "default";
```

Three separate things conspire against you:

1. **`dontAsk` is a dead end.** It is never a *target* of any transition —
   it is only ever an *exit*. You can enter it from the settings, but
   Shift+Tab can never bring you back to it, and Shift+Tab out of it always
   drops you to `default`.

2. **`bypassPermissions` is gated.** It requires
   `isBypassPermissionsModeAvailable`, which upstream only sets to `true`
   when the CLI is launched with `--allow-god-mode`.

3. **`auto` is double-gated.** `Ann(e)` resolves to
   `isAutoModeAvailable && ox()`, and `ox()` is false unless the model
   supports autopilot **and** the `puku_auto_mode_config` gate is on.

And the whole first branch sits behind `process.env.USER_TYPE === "ant"`.

**Net effect for a regular account:** the cycle is only

```
default → acceptEdits → plan → default
```

Godmode and autopilot are simply not on the ladder.

---

## The exact root cause

The gate is a single expression, minified in the live bundle
(`dist/cli.mjs`, v1.8.70) as:

```js
let d = ad("puku_disable_bypass_permissions_mode"),
    m = (Jn() || {}).permissions?.disableBypassPermissionsMode === "disable",
    f = (r === "bypassPermissions" || o) && !d && !m,
    ...
```

`f` becomes `isBypassPermissionsModeAvailable`.

`o` is the `--allow-god-mode` **CLI flag**. There is no other source for
it. So unless the CLI was launched with that flag, `f` is false — and
`bypassPermissions` is not merely *hidden*, it is **unavailable**. The
`40-godmode-cycle` ladder explicitly skips unavailable rungs, so it could
never reach it.

> **This is the bug behind "Shift+Tab never engages autopilot."**
> The `40-godmode-cycle` patch built the ladder correctly, but the
> `bypassPermissions` rung was always skipped, so the cycle was
> `default → acceptEdits → plan → dontAsk → default`.

The autopilot side has a separate, subtler cause. `ox()` checks the model:

```js
function ox() {
  if (BE?.isAutoModeCircuitBroken() ?? !1) return !1;
  if (qqt()) return !1;
  if (!Nne(Ks())) return !1;
  return !0;
}
```

and `Nne(model)` requires the model to start with `"puku-"` or match
`/^claude-(opus|sonnet)-4-6/`. The **default** model `puku-ai-2.8`
starts with `"puku-"`, so autopilot is available out of the box — but the
moment you switch to `claude-opus-4-8` (which the bundle's own `/model`
command offers), `Nne` returns false and **auto mode silently switches
itself off**.

---

## What the Powerpack changes

Two patches, each with its own job.

### `40-godmode-cycle.mjs` — the ladder

Replaces the cycle function with one where **every rung is reachable**:

```
default → acceptEdits → plan → dontAsk → bypassPermissions → auto
```

- `dontAsk` becomes a real cycle target instead of a dead end.
- `bypassPermissions` is entered whenever it is *available*, regardless of
  `USER_TYPE`.
- `auto` is entered whenever `Ann(e)` allows it.
- An unavailable mode is **skipped**, not trapped on — the ladder never
  dead-ends.

### `80-godmode-availability.mjs` — the gate

The ladder alone was not enough, because the rung it was trying to reach
was gated off. This patch makes two surgical replacements:

```js
// godmode — available without --allow-god-mode
f = (r === "bypassPermissions" || o || puku_powerpack_godmode_enabled()) && !d && !m

// autopilot — not disabled by a deliberately-chosen model
if (!Nne(Ks()) && !puku_powerpack_autopilot_enabled()) return !1;
```

**The kill switches are untouched.** `!d && !m` is preserved exactly, so:

- `puku_disable_bypass_permissions_mode` still disables godmode,
- `permissions.disableBypassPermissionsMode === "disable"` still disables
  godmode,
- `disableAutoMode: "disable"` still disables autopilot,
- a broken auto-mode circuit breaker still disables autopilot.

The two helpers read `settings.json` (honouring `PUKU_CONFIG_DIR`) and
default to **on**:

| Setting | Default | Effect when `false` |
|---|---|---|
| `permissions.godmodeAvailable` | `true` | Godmode behaves exactly as upstream |
| `permissions.autopilotAvailable` | `true` | Autopilot behaves exactly as upstream |

Both helpers are memoised per-process, so a hot path like `ox()` — called
on every mode cycle — does not hit the disk repeatedly. Any failure to
read the settings returns `false`, which reproduces upstream behaviour
exactly.

Both patches are anchor-checked, syntax-gated (`node --check`), backed up,
and idempotent, exactly like every other patch in the toolkit.

---

## Two launchers, two philosophies

| Launcher | Flag | Behaviour |
|---|---|---|
| `puku-godmode` | `--allow-god-mode` | Godmode is **available**, one Shift+Tab away. You choose to enter it. |
| `puku-god` | `--god-mode` | Godmode is **ON** from the very first prompt. |

### Why `--allow-god-mode` is still worth having

`--allow-god-mode` is an **upstream** flag. It sets
`isBypassPermissionsModeAvailable: true` **without** activating bypass
mode. That means:

- Nothing is bypassed until *you* Shift+Tab into it.
- If the bundle changes underneath us, the flag keeps working — we did not
  invent a private one.
- It is the fallback if you set `permissions.godmodeAvailable: false`.

With `80-godmode-availability` in place you do **not** need the flag to
reach godmode — but it remains the more conservative choice, because it
is upstream and survives a bundle change. `puku-god` still exists for
people who genuinely want it on from the start. Both live in
`%APPDATA%\npm` after `puku-powerpack launchers --install`.

---

## Safety is not the same as permission

Godmode removes **approval prompts**. It does not remove **guard rails**.

The following still apply in *every* mode, including godmode:

| Guard | What it blocks |
|---|---|
| `permissions.deny` list | `rm -rf`, force-push, `format`, `diskpart`, `del /f /s /q` on system paths |
| `pre-bash-guard.sh` hook | The same destructive commands, including the PowerShell spellings (`Remove-Item -Recurse -Force`) |
| `pre-file-guard.sh` hook | Writes to `.env`, private keys, lockfiles, policy files |

The `pre-bash-guard.sh` hook fires **before** the permission check, so it
blocks a destructive command even when nothing would have prompted you.

> **Do not remove the `deny` list to "make godmode work faster."** Godmode
> already works with it in place.

---

## Checking the state

```
> /pp godmode
```

Reports the current mode, whether godmode is available in this session, the
full Shift+Tab ladder, and the safety note above.

```
> /pp doctor
```

Reports the same godmode check alongside mouse, keybindings, hooks, skills,
agents, sandbox, drag-and-drop, and replay state.

From PowerShell:

```powershell
puku-powerpack features
```

Reports which powerpack features are patched into the installed bundle.

---

## Troubleshooting

**"Godmode does not appear when I press Shift+Tab."**

1. Run `/pp godmode` — it tells you whether godmode is available *in this
   session*.
2. Check both patches landed: `puku-powerpack features`. You need
   **`godmode-cycle`** (the ladder) **and** **`godmode-availability`** (the
   gate). With only the ladder, the rung is built but always skipped —
   which was the original bug. If either is missing, run
   `puku-powerpack patch`.
3. Check the kill switches in `settings.json`:
   - `permissions.disableBypassPermissionsMode: "disable"` — godmode is off.
   - `permissions.godmodeAvailable: false` — you opted out.
   - `puku_disable_bypass_permissions_mode` in the remote config — godmode
     is off.
4. If the bundle was upgraded since the patch was applied, the patches are
   **stale**. `puku-powerpack status` reports this; re-apply with
   `puku-powerpack patch`.

**"Autopilot never appears."**

Autopilot (`auto`) needs `isAutoModeAvailable` and the
`puku_auto_mode_config` gate. With `godmode-availability` applied, the
model-support restriction is relaxed too — but two gates remain and both
are deliberate:

- `disableAutoMode: "disable"` in `settings.json`,
- a broken auto-mode circuit breaker.

If you set `permissions.autopilotAvailable: false`, autopilot is off by
your own choice and the ladder correctly skips it. That is not a patch
problem.

**"It still asks me to approve a command."**

Check which mode you are actually in with `/mode`. `default` and
`acceptEdits` prompt by design. If you are in `dontAsk` and a command is
denied rather than prompted, it did not match an allow rule — see
"The `dontAsk` trap" above.

Run `/pp why` for the live answer: it names the mode, the settings gates
that apply, and the exact allow / deny rule counts.

**"The sandbox says 'no puku-win path configured'."**

That is a separate issue from the mode. The binary ships inside the npm
package and the path *is* configured — the `/sandbox` panel reads the
runtime-resolved sandbox config, which is empty while the sandbox is
disabled. The `70-sandbox-deps.mjs` patch makes the panel fall back to the
persisted `settings.json`, so the red line goes away.

```powershell
puku-powerpack sandbox --repair
```

Turning the sandbox **on** is a separate, elevated step — run
`puku-win.exe install` from an Administrator terminal once. Until then,
leave `sandbox.enabled: false`; the sandbox is a hardening layer, not a
requirement, and enabling it unprovisioned makes every Bash call fail with
*"Sandbox failed to initialize."*
