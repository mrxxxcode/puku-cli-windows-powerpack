# 🖱️ Mouse support

puku-cli already ships a complete terminal mouse stack. This document
explains what that stack does, what the Powerpack adds on top, and how to
make it work in your terminal.

---

## What already works upstream

Before patching anything, we read the puku-cli bundle. Mouse support is
**already live** — this is not a feature the Powerpack invents:

| Component | What it does | Where |
|---|---|---|
| SGR 1006 encoding | Terminal → app mouse coordinates | `MOUSE_SGR: 1006` |
| `Prn` renderer wrapper | Writes the enable/disable escape sequences on mount/unmount | writes `CSI ?1006 h` / `CSI ?1006 l` |
| `Gtr()` decoder | Parses `ESC [ < btn ; col ; row M\|m` into press/release events | — |
| `Xdi()` dispatcher | Routes press / release / drag / double-click / hover | — |
| `pir()` | Walks the React tree and **bubbles `onClick` upward** | — |
| `mir()` | Dispatches hover events | — |
| Focus manager | Tracks the active element, `focusNext` / `focusPrevious` | — |

Two environment variables control it:

| Variable | Default | Effect |
|---|---|---|
| `PUKU_CLI_DISABLE_MOUSE` | unset (mouse **on**) | disables all mouse tracking |
| `PUKU_CLI_DISABLE_MOUSE_CLICKS` | unset (clicks **on**) | disables click dispatch, keeps hover + scroll |

---

## What was missing

The terminal side was complete, but **the chat composer was never registered
as a clickable target**.

The bundle's click dispatcher (`pir`) only focuses an element when its
`tabIndex` attribute is a number:

```js
if (typeof a.attributes.tabIndex === "number") {
  this.focusManager.handleClickFocus(a);
}
```

The composer had no `tabIndex`, so clicking it did nothing.

There was also a second subtlety. The composer's props are spread like this:

```js
g(D, { ref: A, children: g(Art, { ... }) })
```

The spread `...e` comes **last**, so a `focus` prop injected at the JSX level
would be **overwritten**. The injection had to land in the `urt()` call
instead, where the focus value is computed:

```js
urt({ focus: e.focus, mask: e.mask, multiline: e.multiline })
```

---

## What the Powerpack patches

Two surgical injections into the composer:

**1. Register the composer as focusable and clickable**

```js
g(D, {
  ref: A,
  tabIndex: 0,
  onClick: function () { puku_powerpack_click_to_focus_v1.clicked = !0; },
  onFocus: function () { puku_powerpack_click_to_focus_v1.clicked = !0; },
  children: g(Art, { ... })
})
```

**2. Feed the click into the focus computation**

```js
urt({ focus: e.focus || puku_powerpack_click_to_focus_v1.clicked, ... })
```

A small module-level flag carries the click event from the DOM handler to
the render function:

```js
var puku_powerpack_click_to_focus_v1 = { clicked: !1 };
```

---

## Behaviour

```
┌────────────────────────────────────────────────────────┐
│                                                        │
│   ☐ Todo item              hover → highlight           │
│                                                        │
│   ☐ Another todo          click → toggle               │
│                                                        │
│   ▍Type your message…                    ▁▁▁▁         │
│    ↑                                                       │
│    click here → the input takes focus, cursor appears    │
│                                                        │
└────────────────────────────────────────────────────────┘
```

- **Click the composer** → the input takes focus, you can type immediately
- **Click outside** → focus is *not* stolen; clicking a todo item still
  toggles it
- **Hover** → hover states fire on registered elements
- **Scroll wheel** → the transcript scrolls

---

## Enabling and disabling

### Per session

```bash
PUKU_CLI_DISABLE_MOUSE=1 puku-cli          # no mouse at all
PUKU_CLI_DISABLE_MOUSE_CLICKS=1 puku-cli   # hover + scroll, no clicks
```

### Live, from inside puku-cli

```
/pp mouse status
/pp mouse on
/pp mouse off
/pp mouse clicks-only
```

### From the shell

```powershell
puku-mouse status
puku-mouse on
puku-mouse off
puku-mouse clicks-only
```

`puku-mouse on` writes `~/.puku-cli/mouse.env` so you can source it:

```bash
source ~/.puku-cli/mouse.env
```

---

## Terminal setup

The terminal must send **SGR 1006** mouse reports. This is the modern
encoding; the older X10 encoding is not supported.

| Terminal | SGR 1006 | How to enable |
|---|---|---|
| **Windows Terminal** | ✅ default | nothing to do |
| **VS Code** terminal | ✅ default | nothing to do |
| **conhost** (legacy cmd) | ⚠️ partial | prefer Windows Terminal |
| **Git Bash** (mintty) | ✅ default | nothing to do |
| **WSL + Windows Terminal** | ✅ default | nothing to do |
| **Alacritty / WezTerm / Kitty** | ✅ default | nothing to do |

If clicks do not register, verify the terminal is actually emitting reports —
see the troubleshooting section.

---

## Troubleshooting

### Clicks do nothing

1. **Check the patch is applied**

   ```powershell
   puku-powerpack doctor
   # ✓ click-to-focus  applied
   ```

2. **Check clicks are not disabled**

   ```powershell
   puku-mouse status
   ```

3. **Check the terminal emits mouse reports.** Open a terminal and run:

   ```bash
   # You should see escape sequences like ESC [ < 0 ; 40 ; 12 M
   # when you move the mouse.
   cat -v | head -c 200
   ```

   No output → your terminal has mouse reporting disabled. Check its
   settings for an "enable mouse reporting" toggle.

4. **Make sure you are in the alt screen.** Click dispatch early-returns
   `false` when the alt screen is not active. The renderer enables the alt
   screen on mount, so this is normally satisfied — but some terminal modes
   (e.g. a very short window) can interfere.

### The cursor blinks but the input is not focused

This is a focus-manager quirk. Click **twice** — the first click focuses the
window, the second focuses the input.

### Scrolling jumps past the end

The scroll handler clamps to the transcript bounds. If it overshoots, the
window was resized while scrolled; scroll back up to resync.

### The mouse stops working after an npm upgrade

An upgrade replaces the bundle and wipes the patch.

```powershell
puku-powerpack patch     # re-apply
```

`puku-powerpack doctor` detects the stale patch and says so.

---

## Safety

The click-to-focus patch does **not**:

- steal focus when you click outside the composer
- change keyboard handling in any way
- enable any network behaviour
- alter the raw-mode input path

It only sets a flag that the existing focus computation reads. If you want to
be certain, disable it entirely:

```bash
PUKU_CLI_DISABLE_MOUSE_CLICKS=1 puku-cli
```

---

## How the patch is verified

The patcher test suite proves the injection lands in the right place — not
just that the string exists somewhere in the bundle:

```js
t('the click-to-focus patch injects focus into the urt() call, not the JSX', () => {
  const src = fs.readFileSync(copy, 'utf8');
  // The JSX spread (...e) comes last and would override a JSX-level `focus`,
  // so the injection must land in the urt({...}) argument list.
  assert(
    /urt\(\{focus:e\.focus\|\|puku_powerpack_click_to_focus_v1\.clicked/.test(src),
    'focus was not OR-ed into the urt() call'
  );
  assert(/tabIndex:0/.test(src), 'tabIndex was not injected into the box');
  assert(/onClick:function\(\)\{puku_powerpack_click_to_focus_v1\.clicked=!0\}/.test(src), 'onClick handler not injected');
});
```

Plus the patched bundle must still pass `node --check`, and the whole thing
must round-trip to the pristine original on restore.
