/**
 * Patch: enable custom keybindings.
 *
 * BACKGROUND
 * ----------
 * puku-cli supports a `~/.puku-cli/keybindings.json` file with 21 contexts and
 * ~100 rebindable actions. The loader, the JSONC parser, the chord parser and
 * the hot-reload watcher are ALL present in the bundle:
 *
 *   - `f3i()` — async loader for `~/.puku-cli/keybindings.json`
 *   - `hWe()` — sync cached variant
 *   - `uve()` — chord parser (`ctrl+shift+m`, `alt+enter`, space-separated
 *               chords such as `"ctrl+x ctrl+k"`)
 *   - `Gxr()` — chokidar watcher (add / change / unlink, 500 ms settle)
 *   - `Kxr.Provider` / `An()` / `zr()` — the dispatch layer
 *
 * BUT it is all gated behind a feature flag that is hard-disabled in the
 * shipped build:
 *
 *     function on(e, t) { return t }                       // flag resolver stub
 *     function eP() { return on("puku_keybinding_customization_release", !1) }
 *
 * `on()` returns the literal default, so `eP()` is always `false` and the
 * keybindings file is parsed but never applied.
 *
 * WHAT THIS PATCH DOES
 * --------------------
 * Flips that one flag to `true`, which turns on:
 *   - `~/.puku-cli/keybindings.json` support (user level)
 *   - the `/keybindings` UI, if the CLI exposes one behind the same flag
 *
 * Only the default value of the flag call changes — the resolver `on()` is
 * left alone so that if the vendor later wires up real remote flag delivery
 * (rather than the stub), the patch still works as an override for the
 * shipped default.
 *
 * SAFETY
 * ------
 * Single, uniquely-anchored replacement. If the anchor is missing the patch
 * SKIPS (the CLI was upgraded / restructured). The patcher runs `node --check`
 * on the result before writing.
 */

const NAME = 'keybinding-flag';
const MARKER = 'puku_powerpack_keybinding_flag_v1';

// The exact call site of the flag, including the surrounding function so that
// the match is unambiguous.
const ANCHOR =
  'function eP(){return on("puku_keybinding_customization_release",!1)}';

// The replacement embeds the marker so the patcher can recognise an
// already-patched bundle on a later run (idempotency). The marker lives in a
// string literal so it costs nothing at runtime.
//
// It also exports a stable, human-readable flag that the `/pp keybindings`
// report can read. The minified symbol name (`eP`) is an implementation
// detail of the current bundle and could be renamed by any upstream
// release — relying on it would make the report silently say "disabled"
// even though the feature is on. `puku_powerpack_keybinding_enabled` is a
// name this toolkit owns, so it stays valid for as long as the marker does.
const REPLACEMENT =
  'function eP(){return on("puku_keybinding_customization_release",!0)}/*' +
  MARKER +
  '*/;var puku_powerpack_keybinding_enabled=!0;';

export default {
  name: NAME,
  description: 'Enable ~/.puku-cli/keybindings.json customization (feature-flagged off upstream)',
  marker: MARKER,
  required: false,

  apply(src) {
    if (src.includes(MARKER)) return null;

    const n = src.split(ANCHOR).length - 1;
    if (n !== 1) {
      const e = new Error(`keybinding flag anchor appears ${n} times (expected exactly 1)`);
      e.name = 'AnchorError';
      throw e;
    }

    const out = src.replace(ANCHOR, REPLACEMENT);

    return {
      src: out,
      notes: [
        'Turns on the `puku_keybinding_customization_release` flag',
        '`~/.puku-cli/keybindings.json` is now honoured and hot-reloaded',
      ],
    };
  },
};
