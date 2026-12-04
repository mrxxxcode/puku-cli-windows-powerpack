/**
 * Patch: drag-and-drop file support in the terminal input.
 *
 * PROBLEM
 * -------
 * Dragging a file from Windows Explorer into Windows Terminal / Ghostty /
 * ConEmu inserts the file's **absolute path** as plain text:
 *
 *     "C:\Users\you\project\README.md"
 *
 * The user then has to hand-edit that into `@README.md` before Puku will
 * treat it as a file reference. On a real terminal the drop is the only
 * way to hand a file to the agent, so this friction is high.
 *
 * WHAT THIS PATCH DOES
 * --------------------
 * Intercepts the chat input's paste handler:
 *
 *     function EH(ft){Hs.current=!1;let gn=Uu(ft).replace(/\r/g,`...`)
 *
 * `EH` receives the raw pasted/dropped text before it reaches the input
 * buffer. The patched version detects a terminal file-drop payload and
 * converts it into the same `@relative/path` mention form that the IDE
 * `@`-mention pipeline already produces:
 *
 *     o8o(b,function(ft){ ... let br=w6o.relative(yt(),ft.filePath); ... gn=`@${br} ` ... })
 *
 * Using the mention form (rather than a raw `compact_file_reference`
 * attachment) means the existing, well-tested read + rendering pipeline is
 * reused and file contents are NOT inlined into the transcript.
 *
 * DETECTION RULES
 * ----------------
 * A payload is treated as a file drop when ALL of the following hold:
 *
 *   1. It is a single line (multi-file drops paste many paths — those keep
 *      the plain-text behaviour so nothing is silently swallowed).
 *   2. It resolves to EXACTLY ONE candidate path:
 *        - a double-quoted string:  "C:\path\to\file.txt"
 *        - a single-quoted string:  'C:\path\to\file.txt'
 *        - an unquoted absolute path, INCLUDING one containing spaces:
 *              C:\path\to\file.txt
 *              C:\path\to\My File.txt
 *   3. The path exists on disk AND is a regular FILE. Directory drops (which
 *      Windows Terminal marks with a trailing separator) and non-existent
 *      paths keep the plain-text behaviour.
 *
 * FIXES IN THIS REVISION (v2)
 * ---------------------------
 * The first implementation had two real bugs, both fixed here:
 *
 *   - **Unquoted paths with spaces.** The old detector split on whitespace,
 *     so `C:\Users\you\My File.md` was seen as two tokens and rejected. We
 *     now never split an absolute-looking payload; the FILESYSTEM decides
 *     whether it is one path or several, by checking that the whole string
 *     exists as a regular file.
 *   - **`path.relative` across drives.** On Windows, `path.relative("C:\\x",
 *     "D:\\y")` returns an ABSOLUTE path, not a `..`-prefixed one. The old
 *     code only checked `a[0]===".."`, so a drive-crossing drop produced a
 *     mention like `@D:\y\file.txt`. We now detect an absolute result and
 *     fall back to the basename.
 *
 * GUARD RAILS
 * -----------
 *   - Large pastes are untouched: the existing size guard (`WYe` / `_Ae`)
 *     still applies to the original path.
 *   - `PUKU_POWERPACK_DRAGDROP=off` disables the feature entirely.
 *   - A failure inside the detector can never break the paste: every step is
 *     wrapped so that the worst case is "the original text is inserted".
 *
 * BUNDLE SYMBOLS USED
 * -------------------
 *   BB   — `import*as BB from "node:fs"` (module scope)  → statSync
 *   w6o  — `import*as w6o from "path"` (module scope)     → relative / basename
 *   yt   — module-scope cwd getter
 *   fT   — inserts text into the input buffer at the cursor
 *   d,te — current input text and cursor offset
 *
 * All are already used by the neighbouring IDE `@`-mention handler, so they
 * are guaranteed to be in the same scope.
 *
 * NOTE ON ESCAPING
 * ----------------
 * Both the anchor and the replacement use `String.raw` template literals so
 * that backslashes are passed through verbatim. The bundle contains literal
 * `\r` / `\t` sequences inside a regex and a string; ordinary JS string
 * literals would silently consume them and the anchor would never match.
 */

const NAME = 'drag-drop';
const MARKER = 'puku_powerpack_drag_drop_v2';

/**
 * The exact upstream paste handler. Verified unique in the bundle
 * (exactly 1 occurrence, 320 chars) as of puku-cli 1.8.70.
 */
const ANCHOR = String.raw`function EH(ft){Hs.current=!1;let gn=Uu(ft).replace(/\r/g,` + '`\n`' + String.raw`).replaceAll("\t","    ");if(d.length===0){let Mi=b0(gn);if(Mi!=="prompt")f(Mi),gn=VP(gn)}let br=_Ae(gn),js=Math.min(AB-10,2);if(gn.length>WYe||br>js){let Mi=Mo.current++,tA={id:Mi,type:"text",content:gn};R((Tp)=>({...Tp,[Mi]:tA})),fT(Znt(Mi,br))}else fT(gn)}`;

/**
 * The replacement paste handler.
 *
 * The original body is preserved verbatim; the only addition is the
 * drag-and-drop probe between the "normalise" step and the size guard.
 *
 * Written in the bundle's terse style. It uses `try/catch` around the whole
 * probe so a thrown error can never prevent the paste from working.
 */
const REPLACEMENT =
  String.raw`function EH(ft){Hs.current=!1;let gn=Uu(ft).replace(/\r/g,` +
  '`\n`' +
  String.raw`).replaceAll("\t","    ");if(d.length===0){let Mi=b0(gn);if(Mi!=="prompt")f(Mi),gn=VP(gn)}` +
  // ---- powerpack: drag-and-drop file detection (v2) --------------------
  String.raw`try{if(!process.env.PUKU_POWERPACK_DRAGDROP||process.env.PUKU_POWERPACK_DRAGDROP!=="off"){` +
  String.raw`var pukuDD=(function(e){` +
  String.raw`if(typeof e!=="string")return null;` +
  String.raw`var t=e.trim();` +
  String.raw`if(!t||/[\r\n]/.test(t))return null;` +
  // Resolve the payload to exactly ONE candidate path.
  String.raw`var n=null;` +
  String.raw`var q=t.match(/^(["'])([\s\S]+)\1$/);` +
  String.raw`if(q){n=q[2]}else{` +
  String.raw`var isAbs=/^[A-Za-z]:[\\/]/.test(t)||/^\\\\[^\\/]/.test(t)||/^\/[^\s/]/.test(t);` +
  // An absolute-looking payload is NEVER split on whitespace: the
  // filesystem probe below decides whether it is one path with spaces.
  String.raw`if(isAbs){n=t}else{` +
  String.raw`var tk=t.split(/\s+/).filter(Boolean);` +
  String.raw`var allAbs=tk.length>1&&tk.every(function(x){return /^[A-Za-z]:[\\/]/.test(x)||/^\\\\[^\\/]/.test(x)||/^\/[^\s/]/.test(x)});` +
  // More than one absolute path means a multi-file drop: refuse it.
  String.raw`if(!allAbs)return null;return null}` +
  String.raw`}` +
  String.raw`if(!n)return null;` +
  // A trailing separator marks a DIRECTORY drop — refuse it.
  String.raw`if(/[\\/]$/.test(n))return null;` +
  String.raw`var o;try{o=BB.statSync(n)}catch{return null}` +
  String.raw`if(!o||typeof o.isFile!=="function")return null;` +
  String.raw`try{if(!o.isFile())return null}catch{return null}` +
  String.raw`var a;` +
  String.raw`try{a=w6o.relative(yt(),n)}catch{a=""}` +
  String.raw`if(!a)return null;` +
  // On Windows path.relative across drives returns an ABSOLUTE path;
  // fall back to the basename in that case.
  String.raw`if(process.platform==="win32"&&(/^[A-Za-z]:[\\/]/.test(a)||/^\\\\[^\\/]/.test(a))){` +
  String.raw`try{a=w6o.basename(n)}catch{return null}}` +
  String.raw`if(!a)return null;` +
  String.raw`return a})(gn);` +
  String.raw`if(pukuDD){f("prompt");` +
  String.raw`var pukuDDPrev=d[te-1]??" ";` +
  String.raw`var pukuDDText=(/\s/.test(pukuDDPrev)?"":" ")+"@"+pukuDD+" ";` +
  String.raw`fT(pukuDDText);return}}}` +
  String.raw`catch(e){}` +
  // ---- original body continues ------------------------------------------
  String.raw`let br=_Ae(gn),js=Math.min(AB-10,2);` +
  String.raw`if(gn.length>WYe||br>js){let Mi=Mo.current++,tA={id:Mi,type:"text",content:gn};` +
  String.raw`R((Tp)=>({...Tp,[Mi]:tA})),fT(Znt(Mi,br))}else fT(gn)}/*` +
  MARKER +
  '*/';

export default {
  name: NAME,
  description: 'Convert terminal drag-and-drop file paths into @file mentions',
  marker: MARKER,
  required: false,

  // Published so the patcher can detect that two patches are competing for
  // the same region of the bundle.
  anchor: ANCHOR,
  anchors: [ANCHOR],

  apply(src) {
    if (src.includes(MARKER)) return null;

    const n = src.split(ANCHOR).length - 1;
    if (n !== 1) {
      const e = new Error(
        `paste-handler anchor appears ${n} times (expected exactly 1)`
      );
      e.name = 'AnchorError';
      throw e;
    }

    const out = src.replace(ANCHOR, REPLACEMENT);

    return {
      src: out,
      notes: [
        'Dropping a file into Windows Terminal / Ghostty now inserts `@path` instead of a raw quoted path',
        'Unquoted drops whose path contains spaces are handled correctly',
        'Directory drops and multi-file drops keep the original plain-text behaviour',
        'Set PUKU_POWERPACK_DRAGDROP=off to disable',
      ],
    };
  },
};
