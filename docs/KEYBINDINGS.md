# ⌨️ Custom keybindings

puku-cli can bind keyboard chords to slash commands. **Out of the box the
feature is switched off upstream** — the file is parsed, but the flag that
enables it is hard-coded to `false`. The Powerpack flips that flag.

---

## Quick start

Create `~/.puku-cli/keybindings.json`:

```json
{
  "bindings": [
    {
      "context": "Chat",
      "bindings": {
        "ctrl+alt+m": "command:mode",
        "ctrl+alt+c": "command:compact"
      }
    }
  ]
}
```

Then apply the patch that enables the feature:

```powershell
puku-powerpack patch
```

or inside puku-cli:

```
/pp keybindings
```

```
keybindings   enabled
```

---

## Schema

```json
{
  "bindings": [
    {
      "context": "Chat",
      "bindings": {
        "<chord>": "command:<slash-command>" | "prompt:<text>"
      }
    }
  ]
}
```

| Field | Type | Notes |
|---|---|---|
| `bindings` | array | **Required.** The top level must be an array. |
| `context` | string | Where the binding is active. `command:` values are only valid in `"Chat"`. |
| `bindings` | object | The chord → action map. |

### Key format

```
ctrl+alt+shift+meta+super+<key>
```

- Modifiers: `ctrl`, `alt`, `shift`, `meta`, `super`
- Keys: letters, digits, and the named specials `esc`, `return`, `space`
- Arrow aliases: `up`, `down`, `left`, `right`
- **Chords** are space-separated: `"ctrl+k ctrl+s"`

### Action format

| Prefix | Behaviour |
|---|---|
| `command:<name>` | Runs the slash command `<name>`. **Only valid in the `Chat` context.** |
| `prompt:<text>` | Submits `<text>` as a prompt. |

---

## Reserved keys

These are **hard errors** — the keybindings file will be rejected.

| Key | Why |
|---|---|
| `ctrl+c` | interrupt |
| `ctrl+d` | EOF / quit |
| `ctrl+m` | same as Enter |

These produce **warnings**:

| Key | Why |
|---|---|
| `ctrl+z` | suspend |
| `ctrl+\` | quit |

On macOS the equivalent reserved set is `cmd+c`, `cmd+v`, `cmd+x`, `cmd+q`,
`cmd+w`, `cmd+tab`, and `cmd+space`.

---

## Contexts

| Context | Meaning | `command:` allowed |
|---|---|---|
| `Chat` | the main chat input | ✅ |
| `Terminal` | a terminal-focused region | ❌ |
| `Global` | everywhere | ❌ |

A binding in the wrong context is silently ignored — put `command:` bindings
in `"Chat"`.

---

## How the flag patch works

Upstream, the feature gate is a stub:

```js
function on(e, t) { return t; }   // returns the literal default
function eP() { return on("puku_keybinding_customization_release", !1); }
```

`on()` returns its second argument unchanged, so `eP()` is hard-coded to
`false`. The keybindings file is parsed and then ignored.

The patch rewrites the `!1` to `!0`:

```js
function eP() { return on("puku_keybinding_customization_release", !0); }
```

That is a **one-token** change, anchored on the exact function text. If
upstream ever changes the stub, the patch is **skipped, not applied** — the
bundle is never corrupted.

The patch marker is embedded in the same line, so the patcher can detect
that it has already been applied:

```js
function eP(){return on("puku_keybinding_customization_release",!0)}/*puku_powerpack_keybinding_flag_v1*/
```

### The toolkit-owned constant

The same patch also declares a name **this toolkit owns**:

```js
var puku_powerpack_keybinding_enabled = true;
```

`eP` is a minified implementation detail. If upstream renames it, the
`/pp doctor` and `/pp keybindings` reports would silently say "disabled" even
though the feature is on. The reports therefore read
`puku_powerpack_keybinding_enabled` first and fall back to `eP` — so they
keep working for as long as the patch marker does.

### What the flag actually gates

Five things consult the flag. Flipping it turns on all of them at once:

| Consumer | What it gates |
|---|---|
| `f3i()` | the async loader for `~/.puku-cli/keybindings.json` |
| `hWe()` | the sync cached variant |
| `Gxr()` | the chokidar hot-reload watcher |
| `/keybindings` | the slash command (`isEnabled: () => eP()`) |
| footer hint | the "/keybindings to customize" prompt |

`tests/test-keybindings.mjs` asserts each of these against the real bundle,
so a silent upstream change to any one of them is caught by the test suite
rather than discovered by the user.

---

## Hot reload

The bundle watches `keybindings.json` with chokidar. You can edit the file
and the new bindings take effect **without restarting puku-cli**.

---

## Examples

### Cycle the permission mode

```json
{
  "bindings": [
    {
      "context": "Chat",
      "bindings": {
        "ctrl+alt+m": "command:mode"
      }
    }
  ]
}
```

### Compact the conversation

```json
{
  "bindings": [
    {
      "context": "Chat",
      "bindings": {
        "ctrl+alt+c": "command:compact"
      }
    }
  ]
}
```

### A prompt shortcut

```json
{
  "bindings": [
    {
      "context": "Chat",
      "bindings": {
        "ctrl+alt+r": "prompt:/security-review"
      }
    }
  ]
}
```

### A two-key chord

```json
{
  "bindings": [
    {
      "context": "Chat",
      "bindings": {
        "ctrl+k ctrl+s": "command:mode"
      }
    }
  ]
}
```

---

## Troubleshooting

### The bindings do nothing

1. **Is the flag on?**

   ```powershell
   puku-powerpack doctor
   # ✓ keybinding-flag  applied
   ```

   Or inside puku-cli: `/pp keybindings`

2. **Is the file in the right place?**

   ```
   ~/.puku-cli/keybindings.json
   ```

   Not `~/.puku-cli/config/keybindings.json`.

3. **Is the top level an array?**

   ```json
   { "bindings": [ ... ] }
   ```

   Not `{ "bindings": { ... } }`.

4. **Is the context right?**

   `command:` bindings only work in `"Chat"`.

5. **Did the terminal eat the chord?**

   Windows Terminal and many editors reserve `ctrl+alt+<letter>`. Try
   `ctrl+shift+<letter>` or a chord like `ctrl+k ctrl+s` instead.

### The file is rejected

The keybindings file is validated strictly. A single unknown key rejects the
whole file. Run `puku-powerpack doctor` for the validation errors.

---

## The test suite pins this contract

`tests/test-settings.mjs`:

```js
t('the keybindings template has the required shape', () => {
  const kb = JSON.parse(fs.readFileSync(path.join(TEMPLATES, 'keybindings.json'), 'utf8'));
  assert(Array.isArray(kb.bindings), 'expected a top-level "bindings" array');
  for (const block of kb.bindings) {
    assert(typeof block.context === 'string', 'each block needs a "context"');
    assert(block.bindings && typeof block.bindings === 'object', 'each block needs a "bindings" object');
    for (const [key, value] of Object.entries(block.bindings)) {
      assert(/^(ctrl|alt|shift|meta|super)\+/i.test(key), `unexpected key format: ${key}`);
      assert(value.startsWith('command:') || value.startsWith('prompt:'), `unexpected binding value: ${value}`);
    }
  }
});

t('the keybindings template avoids reserved keys', () => { /* ... */ });
```

So the shipped template can never regress into using `ctrl+c`.
