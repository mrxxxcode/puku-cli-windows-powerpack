/**
 * Patch: clipboard paste/copy and right-click paste.
 *
 * PROBLEM
 * -------
 * The puku-cli bundle can WRITE to the clipboard (OSC 52, plus native
 * pbcopy / xclip / `clip`), but it cannot READ one. Three consequences on
 * Windows:
 *
 *   1. Right-click in the composer does nothing. The mouse handler
 *      (`Xdi`) discards every button other than 1:
 *
 *          if(s!==0){e.clickCount=0;return}
 *
 *      so button 3 (right) is thrown away before it can reach the app.
 *
 *   2. There is no Ctrl+Shift+V / Alt+V "paste as literal text" binding.
 *
 *   3. There is no Ctrl+Shift+C "copy the composer text" binding.
 *
 * WHAT THIS PATCH DOES
 * --------------------
 * Two hooks:
 *
 *   A. The composer key handler (`co`), where we intercept:
 *
 *          co((ft,gn)=>{if(Ea||yu||pa||rd)return;...
 *
 *      `ft` is the input string, `gn` is the parsed key object
 *      (`{ctrl, shift, meta, escape, backspace, delete, ...}`).
 *
 *      We add:
 *        - Ctrl+Shift+V  -> read the clipboard, insert it as literal text
 *        - Alt+V         -> same, for terminals where Alt+Shift is taken
 *        - Ctrl+Shift+C  -> copy the composer text to the clipboard
 *
 *   B. The mouse handler (`Xdi`), where a RIGHT-button press is turned
 *      into the same synthetic Ctrl+Shift+V key event:
 *
 *          if(s!==0){e.clickCount=0;return}
 *
 *      The bridge is `e.internal_eventEmitter` — the terminal instance
 *      already emits key events through it (`Jdi` does
 *      `e.internal_eventEmitter.emit("input", new PQe(o))`), and the app's
 *      key hook subscribes to exactly that event:
 *
 *          o?.on("input",s)
 *
 *      So emitting a synthetic `{name:"v",ctrl:!0,shift:!0,sequence:"\x16"}`
 *      produces a `PQe` whose `.key` is `{ctrl:!0,shift:!0,...}` and whose
 *      `.input` is `"v"` — exactly what the composer handler sees for a
 *      real Ctrl+Shift+V.
 *
 * WHY THE RIGHT-CLICK EVENT NEEDS A SYNTHETIC KEY
 * -----------------------------------------------
 * The mouse handler lives inside the bundled terminal library, which has no
 * access to the composer's text state. The keyboard event bus does, because
 * it is the same bus the terminal already uses for every real keypress.
 *
 * THE HELPER USES THE BUNDLE'S OWN EXEC WRAPPER
 * ----------------------------------------------
 * The bundle is an ES module: there is NO `require`. Calling
 * `require("node:child_process")` would throw a ReferenceError at runtime.
 *
 * Instead we use `fn`, the bundle's own exec wrapper:
 *
 *     function fn(e,t,n={...}){return nr(e,t,{...stdin:n.stdin,input:n.input})}
 *
 * It is a module-scope binding (used 200+ times across the bundle), it
 * already handles the timeout and the `input` -> stdin plumbing, and it
 * returns `{stdout, stderr, code, error}`.
 *
 * GUARD RAILS
 * -----------
 *   - Every clipboard read is wrapped in try/catch: a failing PowerShell
 *     must never crash the CLI.
 *   - The clipboard value is NEVER logged and NEVER included in an error
 *     message. Only its length is reported.
 *   - A trailing newline is stripped from the pasted text, so a paste can
 *     never accidentally submit the prompt.
 *   - `PUKU_POWERPACK_CLIPBOARD=off` disables paste/copy.
 *   - `PUKU_POWERPACK_RIGHTCLICK=off` disables right-click paste only.
 *
 * BUNDLE SYMBOLS USED
 * -------------------
 *   co   — the composer's keypress hook (app scope)
 *   fT   — inserts text into the input buffer at the cursor
 *   d,te — current input text and cursor offset
 *   f    — switches the permission mode (used to force "prompt")
 *   ui   — the notification store
 *   fn   — the bundle's exec wrapper
 *   Xdi  — the terminal's mouse handler (library scope)
 *   PQe  — the key-event wrapper the terminal emits
 *
 * NOTE ON ESCAPING
 * ----------------
 * The patch bodies live inside backtick template literals, so any literal
 * backtick must be written as \`. The replacement strings below use
 * ordinary quotes, so the only backtick is the one that terminates the
 * template itself.
 */

const NAME = 'clipboard-rightclick';
const MARKER = 'puku_powerpack_clipboard_rightclick_v1';

/**
 * Anchor A — the composer key handler's opening.
 * Verified unique in the bundle (exactly 1 occurrence).
 */
const ANCHOR_KEY = 'co((ft,gn)=>{if(Ea||yu||pa||rd)return;';

/**
 * Anchor B — the mouse handler's right-button discard.
 * Verified unique in the bundle (exactly 1 occurrence).
 */
const ANCHOR_MOUSE = 'if(s!==0){e.clickCount=0;return}';

/**
 * The shared helper, injected at the top of the composer key handler's
 * body.
 *
 * IMPORTANT — why it lives INSIDE the handler:
 *
 * The anchor `co((ft,gn)=>{...` is not a statement; it is an ARGUMENT in a
 * comma-separated call:
 *
 *     zr({...},{context:"Footer",isActive:!!rl&&!pe}),co((ft,gn)=>{...})
 *
 * so a `var` statement cannot be inserted in front of it. Function
 * DECLARATIONS, on the other hand, are statements and are valid at the
 * top of a function body — and they are hoisted, so the mouse path can
 * rely on them too.
 */
const HELPER =
  String.raw`function pukuPowerpackClipNorm(s){` +
  String.raw`if(typeof s!=="string")return "";` +
  String.raw`s=s.replace(/\r\n/g,"\n").replace(/\r/g,"\n").replace(/\t/g,"    ");` +
  // Strip trailing newlines: a paste must never auto-submit the prompt.
  String.raw`s=s.replace(/\n+$/,"");` +
  String.raw`return s}` +
  String.raw`function pukuPowerpackClipRead(){` +
  String.raw`if(process.env.PUKU_POWERPACK_CLIPBOARD&&String(process.env.PUKU_POWERPACK_CLIPBOARD).toLowerCase()==="off")return Promise.resolve(null);` +
  String.raw`if(process.platform!=="win32")return Promise.resolve(null);` +
  // `fn` is the bundle's exec wrapper: fn(cmd, args, {timeout, input}).
  String.raw`var PS="[Console]::Out.Write([string](Get-Clipboard -Raw))";` +
  String.raw`return fn("powershell",["-NoProfile","-NonInteractive","-Command",PS],{timeout:3000,useCwd:!1}).then(function(r){` +
  // The clipboard VALUE is never logged — only its length.
  String.raw`if(!r||r.code!==0)return null;` +
  String.raw`var t=pukuPowerpackClipNorm(r.stdout);` +
  String.raw`return t?t:null})}` +
  String.raw`function pukuPowerpackClipWrite(text){` +
  String.raw`if(process.env.PUKU_POWERPACK_CLIPBOARD&&String(process.env.PUKU_POWERPACK_CLIPBOARD).toLowerCase()==="off")return Promise.resolve(!1);` +
  String.raw`if(typeof text!=="string"||!text)return Promise.resolve(!1);` +
  String.raw`var cmd=process.platform==="win32"?"clip":process.platform==="darwin"?"pbcopy":"xclip";` +
  String.raw`var args=process.platform==="linux"?["-selection","clipboard"]:[];` +
  String.raw`return fn(cmd,args,{timeout:3000,useCwd:!1,input:text}).then(function(r){` +
  String.raw`return !!r&&r.code===0})}` +
  String.raw`function pukuPowerpackClipInsert(text){` +
  String.raw`if(!text)return;` +
  String.raw`f("prompt");` +
  String.raw`var prev=d[te-1]??" ";` +
  String.raw`fT((/\s/.test(prev)?"":" ")+text)}` +
  String.raw`/*` +
  MARKER +
  String.raw`*/`;

/**
 * The replacement for the composer key handler's opening.
 */
const REPLACEMENT_KEY =
  String.raw`co((ft,gn)=>{if(Ea||yu||pa||rd)return;` +
  // ---- powerpack: clipboard helper functions ----------------------------
  HELPER +
  // ---- powerpack: clipboard paste / copy --------------------------------
  String.raw`try{` +
  String.raw`var pukuPPIsPaste=gn.ctrl&&gn.shift&&(ft==="v"||ft==="V");` +
  // Alt+V is the fallback for terminals that reserve Alt+Shift.
  String.raw`var pukuPPIsAltPaste=gn.meta&&!gn.ctrl&&(ft==="v"||ft==="V");` +
  String.raw`var pukuPPIsCopy=gn.ctrl&&gn.shift&&(ft==="c"||ft==="C");` +
  String.raw`if(pukuPPIsPaste||pukuPPIsAltPaste){` +
  String.raw`pukuPowerpackClipRead().then(function(t){if(t)pukuPowerpackClipInsert(t)});` +
  String.raw`return}` +
  String.raw`if(pukuPPIsCopy){` +
  // Copy the whole composer buffer. The value is never logged.
  String.raw`pukuPowerpackClipWrite(d);` +
  String.raw`ui({key:"puku-clipboard-copied",text:"Copied composer text to clipboard ("+d.length+" chars)",color:"suggestion",priority:"immediate",timeoutMs:2000});` +
  String.raw`return}` +
  String.raw`}catch(e){}`;

/**
 * The replacement for the mouse handler's right-button discard.
 */
const REPLACEMENT_MOUSE =
  String.raw`if(s!==0){` +
  String.raw`if(s===3&&t.action==="press"){` +
  // A right-button press becomes a synthetic Ctrl+Shift+V, which the
  // composer handler above turns into a paste.
  String.raw`try{` +
  String.raw`if(!process.env.PUKU_POWERPACK_RIGHTCLICK||String(process.env.PUKU_POWERPACK_RIGHTCLICK).toLowerCase()!=="off"){` +
  String.raw`if(e.internal_eventEmitter&&e.internal_eventEmitter.emit){` +
  String.raw`e.internal_eventEmitter.emit("input",new PQe({name:"v",ctrl:!0,shift:!0,sequence:"\x16"}));` +
  String.raw`}}` +
  String.raw`}catch(e){}` +
  String.raw`}` +
  String.raw`e.clickCount=0;return}`;

export default {
  name: NAME,
  description: 'Clipboard paste/copy bindings and right-click paste',
  marker: MARKER,
  required: false,

  // Exposed so the test suite can build a fixture carrying the exact
  // anchor bytes — a hand-written fixture drifts the moment an anchor
  // changes, and the failure then looks like "the patch is broken".
  anchor: ANCHOR_KEY,
  anchors: [ANCHOR_KEY, ANCHOR_MOUSE],

  apply(src) {
    if (src.includes(MARKER)) return null;

    const keyCount = src.split(ANCHOR_KEY).length - 1;
    if (keyCount !== 1) {
      const e = new Error(
        `composer key-handler anchor appears ${keyCount} times (expected exactly 1)`
      );
      e.name = 'AnchorError';
      throw e;
    }

    const mouseCount = src.split(ANCHOR_MOUSE).length - 1;
    if (mouseCount !== 1) {
      const e = new Error(
        `mouse-handler anchor appears ${mouseCount} times (expected exactly 1)`
      );
      e.name = 'AnchorError';
      throw e;
    }

    // The helper lives inside the key handler's body (function declarations
    // are statements, so they are valid there and are hoisted).
    let out = src.replace(ANCHOR_KEY, REPLACEMENT_KEY);
    out = out.replace(ANCHOR_MOUSE, REPLACEMENT_MOUSE);

    return {
      src: out,
      notes: [
        'Ctrl+Shift+V (or Alt+V) pastes the system clipboard into the composer as literal text',
        'Ctrl+Shift+C copies the composer text to the system clipboard',
        'Right-click in the composer pastes the system clipboard',
        'A pasted value never auto-submits — trailing newlines are stripped',
        'Clipboard values are never logged; only their length is reported',
        'Set PUKU_POWERPACK_CLIPBOARD=off or PUKU_POWERPACK_RIGHTCLICK=off to disable',
      ],
    };
  },
};
