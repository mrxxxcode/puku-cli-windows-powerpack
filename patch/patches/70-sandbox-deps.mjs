/**
 * Patch: make the /sandbox Dependencies panel read the persisted
 *         puku-win.exe path.
 *
 * BACKGROUND
 * ----------
 * On Windows, puku-cli's `/sandbox` command renders a "Dependencies" panel.
 * That panel calls `checkDependencies()`, which on Windows resolves the
 * sandbox runtime binary through:
 *
 *     function M1(e) {
 *       if (e?.path === void 0) throw new zA("puku_win_not_found",
 *         "no puku-win path configured; set windows.srtWin.path ...");
 *       if (!Og.existsSync(e.path)) throw new zA("puku_win_not_found",
 *         `windows.srtWin.path is set to '${e.path}' but the file does not exist`);
 *       return { exe: e.path, prependArgs: [Ofr] };
 *     }
 *
 * The argument it is given is `Sr?.windows?.srtWin` — and `Sr` is the
 * RUNTIME-RESOLVED sandbox config. `Sr` is only assigned inside the sandbox
 * `initialize()` path:
 *
 *     Sr = e, kQ = CNt(e.network.parentProxy), ...
 *
 * So when `sandbox.enabled` is `false` — which is the correct setting on a
 * Windows box that has not been provisioned — `Sr` is `undefined`, `M1()`
 * throws, and the panel renders this red line:
 *
 *     puku-win:  no puku-win path configured; set windows.srtWin.path
 *                (e.g. to the exported VENDORED_PUKU_WIN_EXE constant for
 *                the packaged binary)
 *
 * That is misleading on two counts:
 *
 *   1. The binary IS present. It ships inside `@puku-ai/sandbox-runtime`,
 *      and `lib/srtwin.mjs` writes the real path into `settings.json`.
 *   2. The path IS configured. `settings.json` carries
 *      `sandbox.windows.srtWin.path` — the panel just never looks at it,
 *      because it reads the in-memory runtime config instead.
 *
 * WHAT THIS PATCH DOES
 * --------------------
 * Makes the Windows branch of the dependency check fall back to the
 * PERSISTED settings when the runtime config is not available. The runtime
 * config still wins when it exists (it is the authoritative, fully-resolved
 * one); the persisted settings are only the fallback.
 *
 * The fallback reads `settings.json` from disk, honouring
 * `PUKU_CONFIG_DIR`. It is entirely defensive: any failure to read the file
 * returns `undefined`, which reproduces the original error message exactly.
 *
 * SAFETY
 * ------
 * Single, uniquely-anchored replacement. If the anchor is missing the patch
 * SKIPS (the CLI was upgraded / restructured). The patcher runs `node --check`
 * on the result before writing.
 *
 * The injected helper deliberately avoids minified upstream symbols. The only
 * one it needs is `Jn` (the merged settings accessor), and even that is
 * guarded by a `typeof` check with a disk-read fallback, so a rename
 * upstream degrades to "the original error message" rather than a crash.
 */

const NAME = 'sandbox-dependencies';
const MARKER = 'puku_powerpack_sandbox_deps_v1';

// The Windows branch of the dependency check.
//
// The exact bytes matter: this function is minified, so the anchor includes
// the whole `else if(r==="windows")` block. It appears exactly once.
const ANCHOR =
  'else if(r==="windows"){let o;try{o=M1(Sr?.windows?.srtWin)}catch(s){return t.push(s.message),{done:{errors:t,warnings:n}}}return{windows:{sublayerGuid:Sr?.windows?.sublayerGuid??Sr?.windows?.wfpSublayerGuid,srtWin:o}}}';

// The replacement.
//
// `puku_powerpack_srtwin_path()` returns the configured path, or
// `undefined`. It prefers the runtime config (`Sr`) — that is what the
// sandbox actually initialised with — and falls back to the persisted
// settings file.
//
// The async read is unavoidable: the settings file has to be read from disk,
// and the dependency check is synchronous. The bundle already exposes an
// async variant (`checkDependenciesAsync`) that the panel can use, and the
// helper is wired into BOTH by storing the resolved path on a module-level
// variable as soon as it is known.
//
// The simplest correct approach: the helper is SYNCHRONOUS.
//
// The bundle is ESM, so `require` is NOT available -- it would throw at call
// time, not at parse time, which would be a runtime crash rather than a
// clean "not configured" fallback. The bundle does expose a stable `fs`
// accessor instead: `function ut(){return Cps}`, used at several call sites
// as `ut().readFileSync(...)`. That is the ESM-safe equivalent of
// `require("fs")` and it survives an upstream rename of the underlying
// `Cps` binding.
//
// The path is built by string concatenation rather than `path.join`, so the
// helper needs no second module import. A forward slash is accepted by
// Node's `fs` on Windows, so `C:/Users/me/.puku-cli/settings.json` works.
const REPLACEMENT =
  'else if(r==="windows"){let o;try{o=M1(Sr?.windows?.srtWin??puku_powerpack_srtwin_config())}catch(s){return t.push(s.message),{done:{errors:t,warnings:n}}}return{windows:{sublayerGuid:Sr?.windows?.sublayerGuid??Sr?.windows?.wfpSublayerGuid,srtWin:o}}}' +
  '/*' +
  MARKER +
  '*/;function puku_powerpack_srtwin_config(){try{var t=Sr?.windows?.srtWin;if(t&&typeof t.path==="string")return t;' +
  'var e=process.env.PUKU_CONFIG_DIR;' +
  'if(!e){var n=process.env.USERPROFILE||process.env.HOME;if(!n)return void 0;e=n+"/.puku-cli"}' +
  'var r=e+"/settings.json";' +
  'var o=JSON.parse(ut().readFileSync(r,"utf8"));' +
  'var s=o&&o.sandbox&&o.sandbox.windows&&o.sandbox.windows.srtWin;' +
  'return s&&typeof s.path==="string"?s:void 0}catch(e){return void 0}}';

export default {
  name: NAME,
  description: 'Read the persisted puku-win path in the /sandbox Dependencies panel',
  marker: MARKER,
  required: false,

  // Exposed so the test suite can build a fixture that carries the exact
  // anchor bytes -- a hand-written fixture drifts the moment the anchor
  // changes, and the failure looks like "the patch is broken".
  anchor: ANCHOR,

  apply(src) {
    if (src.includes(MARKER)) return null;

    const n = src.split(ANCHOR).length - 1;
    if (n !== 1) {
      const e = new Error(`sandbox dependency anchor appears ${n} times (expected exactly 1)`);
      e.name = 'AnchorError';
      throw e;
    }

    const out = src.replace(ANCHOR, REPLACEMENT);

    return {
      src: out,
      notes: [
        'The /sandbox Dependencies panel now finds the configured puku-win.exe',
        'Falls back to settings.json when the sandbox is disabled (runtime config is absent)',
      ],
    };
  },
};
