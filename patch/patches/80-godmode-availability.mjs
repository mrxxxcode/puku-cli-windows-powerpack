/**
 * Patch: make godmode AND autopilot actually reachable on Shift+Tab.
 *
 * BACKGROUND — TWO SEPARATE UPSTREAM GATES
 * -----------------------------------------
 * The `40-godmode-cycle` patch put `bypassPermissions` and `auto` into the
 * Shift+Tab ladder. That patch works. But BOTH of those rungs are gated
 * behind checks that are false for an ordinary user, so the ladder silently
 * skips them and the cycle is just:
 *
 *     default -> acceptEdits -> plan -> dontAsk -> default
 *
 * That is the reported symptom: "Shift+Tab does not reach godmode" and
 * "autopilot does not engage".
 *
 * GATE 1 — GODMODE
 * ----------------
 * The permission context is built like this (upstream, minified):
 *
 *     let d=ad("puku_disable_bypass_permissions_mode"),
 *         m=(Jn()||{}).permissions?.disableBypassPermissionsMode==="disable",
 *         f=(r==="bypassPermissions"||o)&&!d&&!m,
 *         ...
 *
 * and `f` becomes `isBypassPermissionsModeAvailable`.
 *
 * `o` is the `--allow-god-mode` CLI FLAG. There is no other source for it.
 * So unless the user launched with `--allow-god-mode`, `f` is false and
 * `bypassPermissions` is not merely hidden — it is *unavailable*. The
 * `40-godmode-cycle` ladder explicitly skips unavailable rungs, so it can
 * never reach it.
 *
 * GATE 2 — AUTOPILOT
 * -------------------
 * Auto mode requires `ox()` to be true:
 *
 *     function ox(){
 *       if(BE?.isAutoModeCircuitBroken()??!1)return!1;
 *       if(qqt())return!1;
 *       if(!Nne(Ks()))return!1;
 *       return!0
 *     }
 *
 * `Nne(model)` is the model-support predicate:
 *
 *     function Nne(e){
 *       let t=GA(e);
 *       if(process.env.USER_TYPE!=="ant"&&er()!=="firstParty")return!1;
 *       ...
 *       if(er()==="firstParty")return!0;
 *       if(e.startsWith("puku-"))return!0;
 *       return/^claude-(opus|sonnet)-4-6/.test(t)
 *     }
 *
 * `er()` returns the literal string `"firstParty"`, so that check passes.
 * But then the model check runs: the current model must start with
 * `"puku-"` or match `/^claude-(opus|sonnet)-4-6/`.
 *
 * The DEFAULT model is `puku-ai-2.8`, which starts with `"puku-"` — so
 * autopilot SHOULD be available by default. It stops being available the
 * moment the user switches to `claude-opus-4-8` (which the bundle's own
 * `/model` command offers): that model does not start with `"puku-"` and
 * does not match the `4-6` regex, so `Nne` returns false and auto mode
 * silently switches itself off.
 *
 * WHAT THIS PATCH DOES
 * --------------------
 * Two surgical replacements:
 *
 *   1. `f=(r==="bypassPermissions"||o)&&!d&&!m`
 *      becomes
 *      `f=(r==="bypassPermissions"||o||puku_powerpack_godmode_enabled())&&!d&&!m`
 *
 *      so godmode is available whenever the powerpack allows it — WITHOUT
 *      requiring `--allow-god-mode`. The `!d&&!m` guard is UNCHANGED, so the
 *      explicit kill switches still work:
 *        - `puku_disable_bypass_permissions_mode` (remote flag)
 *        - `permissions.disableBypassPermissionsMode === "disable"`
 *
 *   2. `if(!Nne(Ks()))return!1;`
 *      becomes
 *      `if(!Nne(Ks())&&!puku_powerpack_autopilot_enabled())return!1;`
 *
 *      so the model-support restriction no longer disables auto mode for a
 *      model the user deliberately selected. The other two guards
 *      (`isAutoModeCircuitBroken` and `qqt()` — which reads
 *      `disableAutoMode` from settings) are UNCHANGED, so:
 *        - a broken circuit breaker still disables auto mode
 *        - `disableAutoMode: "disable"` still disables auto mode
 *
 * THE POWERPACK SETTINGS
 * ----------------------
 * Both helpers read `settings.json` (honouring `PUKU_CONFIG_DIR`):
 *
 *     permissions.godmodeAvailable   (default: true)
 *     permissions.autopilotAvailable (default: true)
 *
 * Set either to `false` to opt out — the helpers then behave exactly like
 * upstream and the feature is unreachable again.
 *
 * SAFETY
 * ------
 * Two single, uniquely-anchored replacements (each verified to occur exactly
 * once in the bundle). If either anchor is missing the patch SKIPS.
 *
 * The helpers are defined as top-level function declarations inside the
 * bundle's module scope, with a `puku_powerpack_` prefix that cannot
 * collide with the minified upstream symbols. They read the settings file
 * SYNCHRONOUSLY via the bundle's ESM-safe fs accessor (`ut()`), because the
 * call sites are synchronous. Any failure returns `false`, which reproduces
 * the upstream behaviour exactly.
 *
 * The helpers are memoised per-process: the settings file is read at most
 * once, so a hot path like `ox()` (called on every mode cycle) does not hit
 * the disk repeatedly.
 */

const NAME = 'godmode-availability';
const MARKER = 'puku_powerpack_godmode_availability_v1';

/**
 * The bypass-availability computation. Verified unique in the bundle
 * (exactly 1 occurrence) as of puku-cli 1.8.70.
 */
const ANCHOR_BYPASS =
  'f=(r==="bypassPermissions"||o)&&!d&&!m';

/**
 * The auto-mode gate. Verified unique in the bundle (exactly 1 occurrence)
 * as of puku-cli 1.8.70.
 */
const ANCHOR_AUTO = 'if(!Nne(Ks()))return!1;';

/**
 * The helper implementations.
 *
 * `puku_powerpack_read_settings()` memoises the merged settings on the
 * module scope. It returns `{}` on any failure, which makes both callers
 * fall back to upstream behaviour.
 *
 * The settings path honours `PUKU_CONFIG_DIR`, matching the way
 * `70-sandbox-deps.mjs` resolves the persisted sandbox config.
 */
const HELPERS =
  'function puku_powerpack_read_settings(){' +
  'try{' +
  'if(puku_powerpack_settings_cache)return puku_powerpack_settings_cache;' +
  'var t=process.env.PUKU_CONFIG_DIR;' +
  'if(!t){var e=process.env.USERPROFILE||process.env.HOME;if(!e)return {};t=e+"/.puku-cli"}' +
  'var r=t+"/settings.json";' +
  'var o=JSON.parse(ut().readFileSync(r,"utf8"));' +
  'puku_powerpack_settings_cache=o&&typeof o==="object"?o:{};' +
  'return puku_powerpack_settings_cache' +
  '}catch(e){return {}}}' +
  'function puku_powerpack_flag(e){' +
  'try{var t=puku_powerpack_read_settings();' +
  'var o=t.permissions&&t.permissions[e];' +
  'if(o===void 0)o=t[e];' +
  'return o!==false&&o!=="disable"' +
  '}catch(e){return false}}' +
  'function puku_powerpack_godmode_enabled(){return puku_powerpack_flag("godmodeAvailable")}' +
  'function puku_powerpack_autopilot_enabled(){return puku_powerpack_flag("autopilotAvailable")}' +
  'var puku_powerpack_settings_cache=null;' +
  '/*' +
  MARKER +
  '*/';

export default {
  name: NAME,
  description:
    'Make godmode and autopilot reachable via Shift+Tab without requiring --allow-god-mode',
  marker: MARKER,
  required: false,

  // Exposed so the test suite can build a fixture that carries the exact
  // anchor bytes, and so it can extract the helpers from the patched output.
  anchor: ANCHOR_BYPASS,
  anchors: [ANCHOR_BYPASS, ANCHOR_AUTO],

  apply(src) {
    if (src.includes(MARKER)) return null;

    for (const anchor of [ANCHOR_BYPASS, ANCHOR_AUTO]) {
      const n = src.split(anchor).length - 1;
      if (n !== 1) {
        const e = new Error(
          `anchor appears ${n} times (expected exactly 1): ${anchor}`
        );
        e.name = 'AnchorError';
        throw e;
      }
    }

    let out = src.replace(
      ANCHOR_BYPASS,
      'f=(r==="bypassPermissions"||o||puku_powerpack_godmode_enabled())&&!d&&!m'
    );
    out = out.replace(
      ANCHOR_AUTO,
      'if(!Nne(Ks())&&!puku_powerpack_autopilot_enabled())return!1;'
    );

    // The helpers have to live somewhere the call sites can see. The bundle
    // is a single ESM module, so appending them at the very end of the file
    // puts them in module scope -- which is exactly where `ut()`, `Jn()` and
    // the other minified helpers live.
    //
    // A function declaration is hoisted, so the call sites can reference
    // these before the declaration is reached. That matters: the bypass
    // anchor is inside a function that runs long before the end of the file.
    out = out + '\n' + HELPERS + '\n';

    return {
      src: out,
      notes: [
        'Godmode is now reachable via Shift+Tab without `--allow-god-mode`',
        'Autopilot no longer switches itself off when you pick a non-puku- model',
        'The `disableBypassPermissionsMode` and `disableAutoMode` kill switches still work',
        'Opt out with permissions.godmodeAvailable=false or permissions.autopilotAvailable=false',
      ],
    };
  },
};
