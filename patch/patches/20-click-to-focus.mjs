/**
 * Patch: mouse click-to-focus in the chat composer.
 *
 * BACKGROUND (reverse-engineered from the puku-cli bundle)
 * ------------------------------------------------------
 * The bundle already ships a complete mouse subsystem:
 *
 *   - SGR mouse reporting (mode 1006) is enabled on mount by the renderer
 *     wrapper `Prn` and disabled on unmount.
 *   - `Gtr()` decodes `ESC [ < btn ; col ; row M|m` into a mouse event.
 *   - `Xdi()` dispatches press / release / drag / double-click / hover.
 *   - `pir()` walks the React tree and bubbles `onClick` upward.
 *   - `mir()` dispatches `onMouseEnter` / `onMouseLeave`.
 *   - `ink-box` forwards `onClick`, `onFocus`, `onBlur`, `onMouseEnter`,
 *     `onMouseLeave`, `tabIndex` and `autoFocus`.
 *   - `pir()` ALSO contains native click-to-focus:
 *
 *         if (e.focusManager) {
 *           let a = o;
 *           while (a) {
 *             if (typeof a.attributes.tabIndex === "number") {
 *               e.focusManager.handleClickFocus(a);
 *               break;
 *             }
 *             a = a.parentNode;
 *           }
 *         }
 *
 *     i.e. clicking any node with a numeric `tabIndex` focuses it.
 *
 * So the plumbing is all present. Two things are missing:
 *
 *   1. The shared text-input component `Zc` renders its Box WITHOUT a
 *      `tabIndex`, so the input is not click-focusable.
 *   2. `Zc` feeds `focus` into the input-state builder `urt(...)`:
 *
 *        let f = urt({ ..., focus: e.focus, ... });
 *
 *      and `Art` then calls the raw-mode stdin hook with that flag:
 *
 *        // Pmi (aliased `co`)
 *        if (t.isActive === false) return;   // <- no keystrokes when not focused
 *        ...
 *        // Art
 *        co(f, { isActive: a.focus });
 *
 *      So `focus` directly controls whether the composer receives keystrokes.
 *
 * The composer already has an `onClick` handler (`Xd`) that moves the text
 * cursor to the clicked character — that part works today. What is missing is
 * that a click does not *focus* the input, so keystrokes may not land there.
 *
 * WHAT THIS PATCH DOES
 * --------------------
 * Rewrites `Zc` so that:
 *
 *   - its Box gets `tabIndex: 0` (native click-to-focus now applies), and
 *   - an `onClick` / `onFocus` handler flips a shared `clicked` flag which is
 *     OR-ed into the `focus` value passed to `urt(...)`.
 *
 * ORDERING NOTE (important):
 * `Zc` renders `g(Art, { ..., ...e })` — the spread `...e` comes LAST, so it
 * would override any `focus` key we injected into the JSX. We therefore inject
 * the flag into the `urt({ focus: e.focus, ... })` call instead, which is the
 * value that actually reaches `Art`'s `co(f, { isActive: a.focus })`.
 * The JSX injection is limited to `tabIndex` + handlers only.
 *
 * SAFETY
 * ------
 * Single, uniquely-anchored string replacement. If the anchor is missing (CLI
 * upgraded / minifier changed) the patch SKIPS instead of guessing. The
 * patcher runs `node --check` on the result before writing.
 *
 * Opt-out: set `PUKU_CLI_DISABLE_MOUSE_CLICKS=1` to disable click dispatch
 * entirely (the bundle already honours this).
 */

const NAME = 'click-to-focus';
const MARKER = 'puku_powerpack_click_to_focus_v1';

// ---------------------------------------------------------------------------
// Anchor 1 — the `urt(...)` call inside `Zc` that builds the input state.
// We replace `focus:e.focus,` with `focus:e.focus||<FLAG>.clicked,`.
// ---------------------------------------------------------------------------
const FOCUS_ANCHOR = 'focus:e.focus,mask:e.mask,multiline:e.multiline';

// ---------------------------------------------------------------------------
// Anchor 2 — `Zc`'s JSX render. We add `tabIndex:0` plus click/focus handlers
// to the Box so the bundle's native click-to-focus path can find it.
// ---------------------------------------------------------------------------
const BOX_ANCHOR =
  'return g(D,{ref:A,children:g(Art,{inputState:f,terminalFocus:n,highlights:e.highlights,invert:m,hidePlaceholderText:!1,...e})})';

const BOX_REPLACEMENT =
  'return g(D,{ref:A,tabIndex:0,' +
  'onClick:function(){puku_powerpack_click_to_focus_v1.clicked=!0},' +
  'onFocus:function(){puku_powerpack_click_to_focus_v1.clicked=!0},' +
  // The flag must be CLEARED when the input loses focus.
  //
  // Without this, `clicked` latches true forever after the first click,
  // and the composer then claims focus permanently: clicking away to
  // scroll the transcript, open a picker or run a slash command does not
  // hand the terminal back, so every keystroke still lands in the prompt.
  // That is exactly the "click outside → focus not stolen" guarantee this
  // patch exists to provide, so the reset is not optional.
  'onBlur:function(){puku_powerpack_click_to_focus_v1.clicked=!1},' +
  'children:g(Art,{inputState:f,terminalFocus:n,highlights:e.highlights,invert:m,hidePlaceholderText:!1,...e})})';

// ---------------------------------------------------------------------------
// Anchor 3 — where we declare the shared flag. `Zc` is followed by `var JCa=1;`
// ---------------------------------------------------------------------------
const FLAG_ANCHOR = 'var JCa=1;var wS=I(()=>{';

export default {
  name: NAME,
  description: 'Click the chat composer to focus the input (click-to-position already works upstream)',
  marker: MARKER,
  required: false,

  // The anchors this patch claims, published so the patcher can detect
  // that two patches are competing for the same region of the bundle.
  //
  // The primary anchor is the one the patch is really keyed on. For this
  // patch the JSX render is the most distinctive — the input-state anchor
  // is a short, generic-looking fragment that could plausibly appear in a
  // second place after a bundle upgrade.
  anchor: BOX_ANCHOR,
  anchors: [BOX_ANCHOR, FOCUS_ANCHOR, FLAG_ANCHOR],

  apply(src) {
    if (src.includes(MARKER)) return null;

    const check = (anchor, label) => {
      const n = src.split(anchor).length - 1;
      if (n !== 1) {
        const e = new Error(`${label} anchor appears ${n} times (expected exactly 1)`);
        e.name = 'AnchorError';
        throw e;
      }
    };

    check(FOCUS_ANCHOR, 'input-state focus');
    check(BOX_ANCHOR, 'text-input box render');
    check(FLAG_ANCHOR, 'flag declaration');

    let out = src;

    // 1. Flip the shared flag when the input is clicked or focused.
    out = out.replace(
      BOX_ANCHOR,
      BOX_REPLACEMENT
    );

    // 2. OR the flag into the `focus` value that reaches the stdin hook.
    out = out.replace(
      FOCUS_ANCHOR,
      'focus:e.focus||puku_powerpack_click_to_focus_v1.clicked,mask:e.mask,multiline:e.multiline'
    );

    // 3. Declare the shared flag.
    out = out.replace(
      FLAG_ANCHOR,
      `var ${MARKER}={clicked:!1};var JCa=1;var wS=I(()=>{`
    );

    return {
      src: out,
      notes: [
        'Adds `tabIndex:0` + click/focus handlers to the shared text input',
        'Clicking the composer now focuses it so keystrokes land in the prompt',
        'Click-to-position-the-cursor (already upstream) keeps working',
      ],
    };
  },
};
