# 🕘 Replay browser & drag-and-drop

Two input conveniences: hand puku-cli a file without typing a path, and
browse your prompt history by category instead of pressing Up forty times.

---

## 📂 Drag-and-drop files

### The problem

Dragging `README.md` from Explorer into Windows Terminal / Ghostty /
ConEmu inserts the file's **quoted absolute path** as plain text:

```
"C:\Users\you\project\README.md"
```

That is not something puku-cli treats as a file reference. You would have
to hand-edit it into `@README.md` before the agent would actually read the
file — and on a real terminal, dropping the file is the *only* way to hand
one to the agent.

### What the patch does

`50-drag-drop.mjs` intercepts the chat input's paste handler (`EH`) — the
function that receives the raw pasted/dropped text before it reaches the
input buffer — and detects a terminal file-drop payload:

- a single-line string matching `^"(.+)"$` (Windows Terminal drops quoted
  paths), or
- a single-line unquoted absolute Windows path that exists on disk
  (`C:\…`, `\\server\share\…`).

On detection it resolves the path and inserts the same `@relative/path`
mention form the IDE `@`-mention pipeline already produces, so the file
renders as a **chip** and is read through the normal file pipeline.

```
> drop README.md in
  @README.md █
```

### Guard rails

| Case | Behaviour |
|---|---|
| Single file, exists | Converted to an `@mention` chip |
| Multiple files | Plain text (unchanged) |
| Directory | Plain text (unchanged) |
| Path does not exist | Plain text (unchanged) |
| Very large paste | Plain text (unchanged — the existing size guard still applies) |

### Turning it off

```bash
PUKU_POWERPACK_DRAGDROP=off puku-cli
```

Or, inside a session:

```
> /pp dragdrop off
> /pp dragdrop on
> /pp dragdrop
```

---

## 🕘 The replay browser

### Opening it

```
> /replay
```

Aliases: `/history`, `/hist`, `/repl`.

Filter it live by passing a substring:

```
> /replay npm
> /replay git status
```

Or from PowerShell, launch straight into it:

```powershell
puku-replay
```

### The layout

The browser uses puku-cli's own select renderer, so the rows look like
the rest of the CLI's pickers. Entries are grouped **by day, then by
category**:

```
  REPLAY

  TODAY                                   34 entries

  SLASH COMMANDS                               6
    20:14   /mode godmode
    20:02   /pp doctor

  SHELL                                     12
    19:48   git status --short
    19:41   npm run build

  EDITS                                       4
    19:20   refactor the patcher into a module

  QUESTIONS                                   3
    19:33   why is the sandbox failing on Windows?

  PATHS / FILES                               1
    18:02   @docs/FEATURES.md

  PROMPTS                                     8
    17:55   add some extra features

  ↑↓ navigate · enter replay · / filter · esc close
```

The day and category headings are **disabled rows** — the select
renderer has no separate header slot, so a heading has to be a row. They
render dimmed, and pressing Enter on one does nothing: only rows with a
`puku-replay:` value are replayable.

The count next to each category is the number of entries in that
category, for the current day.

### Interaction

| Key | Action |
|---|---|
| **↑ ↓** | Move the focus row |
| **Enter** | Replay the entry into the prompt and submit it |
| **Esc** | Close the browser |
| **/** | Jump to the filter row (the list is remounted so the filter keeps focus) |
| `/replay <text>` | Filter entries (case-insensitive substring match) |

The filter row sits above the list. Pressing `/` from anywhere in the
list returns focus to it, so a long history is reachable without
retyping the command.

When nothing matches, the list is still rendered — with a single
`(no matching entries — edit the filter above)` row — so you can clear
the filter instead of being stuck on an empty screen.

"Replay" means the entry's text is placed in the prompt and **submitted**,
so you can immediately hit it again with a tweak.

### Categories

Each entry is classified by the first rule that matches:

| Category | Rule | Colour token |
|---|---|---|
| Slash commands | starts with `/` | `suggestion` |
| Shell | starts with a known shell word (`git`, `npm`, `cd`, `ls`, `curl`, …) | `bashBorder` |
| Edits | mentions edit / fix / refactor / patch / implement / … | `autoAccept` |
| Questions | ends with `?` | `chromeYellow` |
| Paths / files | contains an absolute path or a known file extension | `info` |
| Prompts | everything else | `text` |

Entries are grouped **by day** first (`TODAY`, `YESTERDAY`, `MON 01`), then
by category. Within a category, entries are newest-first.

### Colour

The browser uses **only the 89 documented theme tokens** — no hardcoded
RGB anywhere. So it automatically follows:

- `/theme light` and `/theme dark`
- the `*-ansi` and `*-daltonized` variants
- any custom theme that defines the same tokens

The focused row uses the `selectionBg` + `inverseText` pair, which is
legible on both light and dark backgrounds.

### Where the data comes from

`~/.puku-cli/history.jsonl` — one JSON object per line:

```json
{"display":"npm run build","timestamp":1796197490476,"project":"C:\\Users\\you","sessionId":"…"}
```

The patch reads it through the bundle's own history enumerator, so it
follows whatever the CLI itself writes. Entries are de-duplicated by
timestamp + text and capped, so a runaway history file cannot make the
browser slow.

### Turning it off

```bash
PUKU_POWERPACK_REPLAY=off puku-cli
```

Or check the status in-session:

```
> /pp replay
```

---

## Troubleshooting

**"The drop inserted a quoted path anyway."**

- The path may be a **directory** — directory drops stay plain text.
- The drop may have contained **multiple** files — multi-file drops stay
  plain text.
- Check the patch landed: `puku-powerpack features` should report
  `drag-drop` as applied. If not, run `puku-powerpack patch`.

**"The replay browser is empty."**

- The browser reads `~/.puku-cli/history.jsonl`. If that file does not
  exist yet, there is nothing to show — send a few prompts first.
- Check the patch landed: `puku-powerpack features` should report
  `replay-browser` as applied.

**"The colours look wrong."**

They follow the active theme. Run `/theme` and pick a variant — the browser
re-reads the tokens on open, so no restart is needed.
