# 📋 Clipboard

Copy, paste and right-click inside the puku-cli composer.

---

## Table of contents

- [What it does](#what-it-does)
- [The keys](#the-keys)
- [Right-click](#right-click)
- [How the clipboard is read](#how-the-clipboard-is-read)
- [OSC 52](#osc-52)
- [The switches](#the-switches)
- [Why right-click was discarded upstream](#why-right-click-was-discarded-upstream)

---

## What it does

The bundle already ships a complete mouse subsystem — SGR mouse
reporting, press / release / drag / double-click / hover dispatch, and
click-to-focus. But **right-click was explicitly discarded**: the mouse
handler read the button mask and returned early on anything that was
not the left button.

So in the stock CLI, a right-click does nothing at all.

This patch turns the two dead ends into working features:

- **right-click pastes** the clipboard into the composer,
- **Ctrl+Shift+V** and **Alt+V** paste as literal text,
- **Ctrl+Shift+C** copies the composer buffer to the clipboard.

---

## The keys

| Key | Action |
|---|---|
| **Ctrl+Shift+V** | Paste the clipboard into the composer |
| **Alt+V** | Paste (for terminals that reserve Alt+Shift) |
| **Ctrl+Shift+C** | Copy the whole composer buffer |
| **Right-click** | Paste the clipboard into the composer |

`Ctrl+Shift+V` and `Alt+V` both work in the terminal emulator's own
paste flow; the difference is that the toolkit's version reads the
**system clipboard** rather than the terminal's paste buffer, so it
works even when the terminal has no paste buffer of its own.

`Ctrl+Shift+C` copies the entire composer buffer, not the current
selection — the composer is a single-line input, so there is no
selection to speak of.

---

## Right-click

A right-button press becomes a synthetic **Ctrl+Shift+V**, which the
composer handler then turns into a paste. The synthetic key goes
through the same code path as the real one, so there is exactly one
paste implementation.

The click is then neutralised (`clickCount = 0`), so the right-click
does not also move the text cursor to the clicked character the way a
left-click does.

Right-click is the one behaviour that could plausibly annoy someone
used to the stock CLI, so it has its own switch:

```powershell
PUKU_POWERPACK_RIGHTCLICK=off puku-cli    # right-click does nothing again
```

---

## How the clipboard is read

On Windows:

```
powershell -NoProfile -NonInteractive -Command "[Console]::Out.Write([string](Get-Clipboard -Raw))"
```

`Get-Clipboard -Raw` returns the whole clipboard as one string, so a
multi-line paste keeps its line breaks.

The read is wrapped in a **3-second timeout**, so a hung PowerShell
cannot freeze the composer.

The pasted text is normalised before it lands in the composer:

| Normalisation | Why |
|---|---|
| `\r\n` → `\n` | Windows line endings would otherwise show as stray characters |
| `\r` → `\n` | same, for a lone carriage return |
| `\t` → four spaces | the composer indents with spaces |
| trailing newlines stripped | a paste must never auto-submit the prompt |

That last rule is the important one: pasting text that ends with a
newline must not submit the prompt.

---

## OSC 52

OSC 52 is the terminal escape sequence for reading and writing the
clipboard:

```
ESC ] 52 ; c ; <base64> BEL
```

Most modern terminals support it, and it is the only clipboard mechanism
that works over SSH — the machine holding the clipboard is not the
machine running the CLI.

The codec lives in `lib/clipboard.mjs`:

```js
import { encodeOsc52, decodeOsc52, isOsc52 } from 'puku-cli-windows-powerpack/lib/clipboard.mjs';

encodeOsc52('hello');   // "\x1b]52;c;aGVsbG8=\x07"
decodeOsc52(payload);   // "hello"
isOsc52(payload);       // true
```

The encoder base64-encodes the text and wraps it in the escape
sequence; the decoder recognises the sequence and extracts it. The
decoder is strict about the terminator, so a stray `\x1b]52;` in some
other output is not mistaken for a clipboard write.

---

## The switches

| Variable | Effect |
|---|---|
| `PUKU_POWERPACK_CLIPBOARD=off` | disables paste **and** copy |
| `PUKU_POWERPACK_RIGHTCLICK=off` | disables right-click paste only |

Both are off only when the value is exactly `off` (case-insensitive).
Anything else — including an unset variable — leaves the feature on.

```powershell
PUKU_POWERPACK_CLIPBOARD=off puku-cli
```

---

## Why right-click was discarded upstream

The bundle's mouse handler looks roughly like this:

```js
s = t.button & 3;
if (s !== 0) { /* ... */ e.clickCount = 0; return; }
```

`button & 3` reduces the SGR button code to its low bits: 0 is the
left button, 1 is the middle button, 2 is the right button, 3 is the
"no button" / release marker.

The `s !== 0` test therefore means *anything that is not the left button
is discarded*. That is a deliberate upstream decision — the right button
is often the terminal's own paste button, and a CLI that hijacks it
breaks workflows where the user expects the terminal to handle it.

The toolkit does not change that default. Right-click paste is **on**,
because that is what was asked for, but it has its own kill switch so
the upstream behaviour is one environment variable away.

Full detail: [`FEATURES.md`](FEATURES.md#clipboard).
