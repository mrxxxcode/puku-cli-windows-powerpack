# 🎨 Themes

Colour the puku-cli UI by **what kind of content it is**, and install
presets taken from the terminal emulators you already use.

---

## Table of contents

- [The two layers](#the-two-layers)
- [The shipped presets](#the-shipped-presets)
- [Applying a preset](#applying-a-preset)
- [Reading your terminal's own palette](#reading-your-terminals-own-palette)
- [Content categories](#content-categories)
- [Colourblind mode](#colourblind-mode)
- [Per-project overrides](#per-project-overrides)
- [The theme contract](#the-theme-contract)

---

## The two layers

puku-cli draws everything with **semantic tokens**, never raw RGB. A token
is a *meaning* — `error`, `success`, `diffAdded`, `puku`, `bashBorder` —
and the active theme maps each token to a colour.

That gives you two independent things to change:

| Layer | What it changes | How |
|---|---|---|
| **The token map** | which colour each *meaning* gets | a preset |
| **The palette** | the actual colours behind the tokens | a preset |

A preset changes both at once. The layer underneath — the tokens
themselves — never changes, so any preset composes with any other
setting.

---

## The shipped presets

| Preset | Looks like |
|---|---|
| `pp-ghostty-dark` | Ghostty's default dark scheme |
| `pp-ghostty-light` | Ghostty's default light scheme |
| `pp-mobaxtrem-dark` | MobaXterm's classic dark scheme |
| `pp-mobaxtrem-light` | MobaXterm's classic light scheme |
| `pp-solarized` | Solarized Dark |

```powershell
puku-powerpack themes                    # list every preset
puku-powerpack themes --json             # machine-readable
```

---

## Applying a preset

```powershell
puku-powerpack theme pp-ghostty-dark     # apply
puku-powerpack theme pp-solarized        # apply another
puku-powerpack theme --reset             # back to the upstream theme
```

Inside puku-cli:

```
> /pp theme pp-ghostty-dark
> /pp theme preview                      # render every palette first
> /pp theme list
```

`/pp theme preview` draws each preset's palette **before** you commit to
one, so you can see the difference without leaving the transcript.

---

## Reading your terminal's own palette

If you have already tuned Ghostty or MobaXterm, you do not have to
re-enter the colours — the toolkit parses the config files those apps
write.

```powershell
puku-powerpack theme --from-ghostty      # ~/.config/ghostty/config
puku-powerpack theme --from-mobaxtrem    # MobaXterm.ini
puku-powerpack theme --from <file>       # an explicit palette file
```

| App | Where it looks |
|---|---|
| Ghostty | `%USERPROFILE%\.config\ghostty\config` |
| MobaXterm | `%USERPROFILE%\Documents\MobaXterm\MobaXterm.ini` |

Both parsers are tolerant: a missing file falls back to the built-in
default for that flavour, unknown keys are ignored, and a malformed line
is skipped rather than aborting the parse. A half-broken config file
therefore still gives you a usable palette.

The parsers live in `lib/themes.mjs` and are exported, so you can reuse
them:

```js
import { parseGhosttyTheme, parseMobaXtermTheme } from 'puku-cli-windows-powerpack/lib/themes.mjs';

const palette = parseGhosttyTheme(configText);
```

---

## Content categories

Some output is not "text" — it is an *error*, a *diff*, a *file path*, an
*agent's* output. The toolkit maps each kind to a distinct semantic
token so the categories are visually separable at a glance.

| Category | Token | Used for |
|---|---|---|
| `accent` | `accent` | highlights, the active element |
| `prompt` | `promptBorder` | the input border |
| `border` | `border` | every other frame |
| `text` | `text` | ordinary output |
| `muted` | `muted` | secondary output, timestamps |
| `success` | `success` | a command that succeeded |
| `warning` | `warning` | a command that worked but should be noticed |
| `error` | `error` | a failure |
| `info` | `info` | neutral notices |
| `diff` | `diffAdded` | added lines |
| `path` | `puku` | file paths |
| `agent` | `purple_FOR_SUBAGENTS_ONLY` | subagent output |

The mapping is a plain table in `lib/themes.mjs`:

```js
export const CATEGORY_TOKENS = {
  error: 'error',
  diff: 'diffAdded',
  path: 'puku',
  // …
};
```

Because it maps to *tokens* and not to colours, your preset still
decides what those look like. Change the category map and every theme
picks the change up.

---

## Colourblind mode

Any preset can be layered with a colourblind transform. It is applied
**after** the palette is chosen, so it works with every preset and with
the upstream themes.

```powershell
puku-powerpack theme --daltonize deuteranopia
puku-powerpack theme --daltonize protanopia
puku-powerpack theme --daltonize tritanopia
puku-powerpack theme --daltonize none      # turn it off
```

```
> /pp theme pp-ghostty-dark --daltonize deuteranopia
```

The transform runs in linear RGB, so it shifts hue rather than just
rotating it — which is what makes the result readable rather than merely
different. The maths is in `lib/themes.mjs` (`daltonize`, `daltonizeScheme`)
and is covered by the test suite.

---

## Per-project overrides

A project can pin its own theme without touching your global setting:

```json
{
  "_meta": {
    "powerpack": {
      "theme": "pp-solarized"
    }
  }
}
```

In `.puku-cli/settings.local.json` at the project root. The file is
git-ignored by default, so a per-project theme does not leak into the
repository.

---

## The theme contract

Three rules hold for every scheme the toolkit produces:

1. **No raw RGB in the toolkit's own code.** Colours are named tokens;
   the numeric value lives only in the palette definitions.
2. **Every token is defined.** A preset that omits a token is a bug —
   `buildScheme` backfills from the base scheme, and the test suite
   asserts the full token list is covered.
3. **A preset is a complete, self-contained scheme.** Applying one
   replaces the whole map, so switching presets is deterministic: the
   same preset always produces the same colours, whatever was active
   before.

```powershell
puku-powerpack theme --check     # verify the active theme is coherent
```

Full detail: [`FEATURES.md`](FEATURES.md#themes).
