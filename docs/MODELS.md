# 🤖 Models

Extra models, lower guardrail tiers, per-task profiles and per-project
overrides.

---

## Table of contents

- [What upstream already has](#what-upstream-already-has)
- [The extra models](#the-extra-models)
- [The guardrail tiers](#the-guardrail-tiers)
- [Per-task profiles](#per-task-profiles)
- [Per-project overrides](#per-project-overrides)
- [The switch](#the-switch)
- [Why `Fa` is not touched](#why-fa-is-not-touched)

---

## What upstream already has

puku-cli's `/model` command is not missing. The bundle already ships:

- a **model picker** with a searchable list,
- a **validator** that decides whether a model name may be set,
- a **tier map** (`free`, `test`, `student`, `pro`, `power`, `max`) that
  groups models by guardrail level and drives the usage-limit view,
- `settings.json` keys for a default model and a `pinnedModels` list.

What it does **not** have is a way to reach the models that are already
in the bundle but not on the public list, no tier that exposes them, no
named profiles, and no per-project model.

---

## The extra models

Four models are already registered in the bundle's provider registry —
they are simply absent from the public list `Fa`, so `/model gpt-5.4` is
rejected:

| Model | Tier | What it is for |
|---|---|---|
| `gpt-5.4` | `pp-power` | GPT-5.4 on the Codex backend, high reasoning |
| `gpt-5.3-codex-spark` | `pp-fast` | GPT-5.3 Codex Spark — fast tool loops |
| `gpt-4o` | `pp-fast` | fast multimodal workhorse |
| `gemini-2.5-pro-preview-03-25` | `pp-pro` | Gemini 2.5 Pro — very large context |

Two of them are *almost* reachable upstream: the picker adds them as a
side effect when the session model is already set to one of them. From
a clean start there is no way to get there.

With the powerpack enabled they are listed, selectable and settable like
any other model:

```
> /model gpt-5.4
```

```powershell
puku-powerpack model extras      # list them
```

---

## The guardrail tiers

The tier map groups models by guardrail level. A tier with fewer models
is a stricter tier. The powerpack adds five, with the `pp-` prefix so
they cannot collide with an upstream tier name:

| Tier | Models | For |
|---|---|---|
| `pp-free` | `puku-ai-2.7` | the cheapest model — trivial questions |
| `pp-standard` | the bundle's defaults + `gpt-4o` | the everyday workhorse |
| `pp-fast` | `puku-ai-2.8`, `gpt-4o`, `gpt-5.3-codex-spark` | tool loops, bulk edits |
| `pp-pro` | the bundle's defaults + `gpt-5.4` + `gemini-2.5-pro-preview-03-25` | the hard reasoning passes |
| `pp-max` | everything, including the experimental spark model | when you want the whole list |

```powershell
puku-powerpack model tiers
```

The upstream tiers are **not** modified. `free` still means what it
meant.

---

## Per-task profiles

A profile is a named bundle: a **model**, a **guardrail tier** and a
**thinking level**. Switching models means typing `/model …` over and
over; a profile gives the combination a name.

The shipped profiles:

| Profile | Model | Tier | Thinking | For |
|---|---|---|---|---|
| `plan` | `claude-opus-4-8` | `pp-pro` | high | architecture, design, hard bugs |
| `build` | `puku-ai-2.8` | `pp-standard` | medium | feature work, refactors |
| `fast` | `gpt-5.3-codex-spark` | `pp-fast` | low | tool loops, bulk edits, mechanical changes |
| `quick` | `puku-ai-2.7` | `pp-free` | low | trivial questions |
| `review` | `gemini-2.5-pro-preview-03-25` | `pp-pro` | high | whole-repo reads |

Your own profiles live in `~/.puku-cli/model-profiles.json`:

```json
{
  "profiles": {
    "my-refactor": {
      "model": "puku-ai-2.8",
      "tier": "pp-standard",
      "thinking": "medium",
      "description": "Mechanical refactors"
    }
  }
}
```

A profile with the same name as a shipped one **replaces** it
entirely — merging field-by-field would let a partial profile silently
inherit a default's model, which is surprising.

```powershell
puku-powerpack model profiles
```

A malformed profile is **skipped**, not fatal: the rest of the table
still loads and the error names the offending entry. A malformed file
must never crash the CLI.

---

## Per-project overrides

A project can pin its own model without touching your global setting:

```json
{
  "powerpack": {
    "model": "gpt-5.4",
    "tier": "pp-pro"
  }
}
```

In `.puku-cli/settings.local.json` at the project root. The file is
git-ignored by default, so a per-project model does not leak into the
repository.

The override is **optional** and **narrow**: it sets the model. It does
not change the permission mode, the sandbox, or anything else — a
project cannot widen your own permissions.

---

## The switch

The extra models are **off** unless you opt in:

```powershell
PUKU_POWERPACK_MODELS=on puku-cli
```

A user who never sets it sees no behavioural change at all — the
upstream `/model` behaves exactly as it did.

The switch is also implied by having profiles: if
`~/.puku-cli/model-profiles.json` exists and is non-empty, the extension
turns itself on. Configuring a profile and then finding it does nothing
would be a worse failure than the extra switch.

`PUKU_POWERPACK_MODELS=off` disables the feature entirely, even if
something else would enable it.

```powershell
puku-powerpack model
```

```
Models
  extension            enabled
  tiers                5
  extra models         4
  profiles             5
  project override     gpt-5.4 (pp-pro)
```

---

## Why `Fa` is not touched

`Fa` doubles as the **public** model list. It appears in:

- the `/model` help text ("Available: …"),
- the settings-schema description,
- the error message shown when a model name is mistyped.

Extending it would advertise models that are only reachable with the
powerpack enabled, and would invalidate the "the public list has exactly
N entries" assumption baked into those descriptions.

So the extra models live in their own list, and the powerpack merges
them in at the five points where it matters:

| Point | What it does |
|---|---|
| the validator | the model may be set, pinned, and used in `settings.json` |
| the picker filter | the model is **listed**, not just accepted |
| the static option list | it has a label and a description |
| the tier map | it appears in the right `pp-*` tier |
| the secondary picker | it is offered wherever the smaller list is used |

The powerpack only ever **adds**. It never removes a model from any
list.

Full detail: [`FEATURES.md`](FEATURES.md#models).
