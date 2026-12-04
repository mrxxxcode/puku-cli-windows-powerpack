/**
 * Patch: put godmode / autopilot / don't-ask into the Shift+Tab cycle.
 *
 * BACKGROUND
 * ----------
 * puku-cli cycles permission modes with Shift+Tab. The cycle is computed by
 * `dJ(ctx, ...)`:
 *
 *     function dJ(e,t){switch(e.mode){
 *       case"default":if(process.env.USER_TYPE==="ant"){if(e.isBypassPermissionsModeAvailable)return"bypassPermissions";
 *                                                  if(Ann(e))return"auto";return"default"}
 *                      return"acceptEdits";
 *       case"acceptEdits":return"plan";
 *       case"plan":if(e.isBypassPermissionsModeAvailable)return"bypassPermissions";
 *                   if(Ann(e))return"auto";return"default";
 *       case"bypassPermissions":if(Ann(e))return"auto";return"default";
 *       case"dontAsk":return"default";
 *       default:return"default"}}
 *
 * Three problems for a normal (non-`ant`) user:
 *
 *   1. `process.env.USER_TYPE==="ant"` gates the ONLY branch that can reach
 *      `bypassPermissions` (godmode) or `auto` (autopilot). A regular user
 *      therefore cycles `default -> acceptEdits -> plan -> default` forever
 *      and never sees godmode or autopilot at all.
 *
 *   2. `dontAsk` is a dead end: it is never returned by any case, so it is
 *      unreachable by cycling and always falls straight back to `default`.
 *
 *   3. If the model/gate does not support `auto`, `Ann(e)` is false and the
 *      cycle silently skips godmode even when it IS available.
 *
 * WHAT THIS PATCH DOES
 * --------------------
 * Replaces `dJ` with a cycle that:
 *
 *   - walks a fixed ladder: default -> acceptEdits -> plan -> dontAsk ->
 *     bypassPermissions -> auto -> default;
 *   - SKIPS any rung the session cannot actually use, rather than trapping
 *     the cycle (e.g. `bypassPermissions` when `isBypassPermissionsModeAvailable`
 *     is false, `auto` when `Ann(e)` is false);
 *   - always offers `bypassPermissions` when the session allows it —
 *     including for non-`ant` users — which is the whole point of godmode.
 *
 * The upstream CLI already supports `--allow-god-mode`, which sets
 * `isBypassPermissionsModeAvailable: true` WITHOUT activating bypass mode:
 *
 *     let f=(r==="bypassPermissions"||o)&&!d&&!m   // o = allowGodMode
 *
 * So launching with `puku-cli --allow-god-mode` makes godmode reachable via
 * Shift+Tab with zero further configuration.
 *
 * SAFETY
 * ------
 * This patch only changes WHICH MODE IS NEXT. It does not weaken any guard:
 *
 *   - `bypassPermissions` still refuses to engage while
 *     `permissions.disableBypassPermissionsMode === "disable"`.
 *   - The `permissions.deny` rules and the `pre-bash-guard.sh` hook are
 *     evaluated independently of the permission mode, so destructive
 *     operations stay blocked.
 *   - Autopilot still requires `Ann(e)` (model support + the upstream gate).
 *
 * Single, uniquely-anchored replacement. If the anchor is missing the patch
 * SKIPS (the CLI was upgraded / restructured). The patcher runs `node --check`
 * on the result before writing.
 */

const NAME = 'godmode-cycle';
const MARKER = 'puku_powerpack_godmode_cycle_v1';

/**
 * The exact upstream `dJ` implementation. Verified unique in the bundle
 * (exactly 1 occurrence) as of puku-cli 1.8.70.
 */
const ANCHOR =
  'function dJ(e,t){switch(e.mode){case"default":if(process.env.USER_TYPE==="ant"){if(e.isBypassPermissionsModeAvailable)return"bypassPermissions";if(Ann(e))return"auto";return"default"}return"acceptEdits";case"acceptEdits":return"plan";case"plan":if(e.isBypassPermissionsModeAvailable)return"bypassPermissions";if(Ann(e))return"auto";return"default";case"bypassPermissions":if(Ann(e))return"auto";return"default";case"dontAsk":return"default";default:return"default"}}';

/**
 * The replacement.
 *
 * Written in the bundle's own terse style so it survives minifier assumptions
 * and does not depend on any helper that might not exist. It only uses
 * `Ann` (the upstream "can we cycle to auto" predicate) and the context
 * object `e`, both of which the original function already used.
 *
 * The ladder is expressed as an array of candidate modes; `pick()` walks it
 * from the current mode and returns the first one that is actually usable.
 * That guarantees the cycle never gets stuck on a mode the session cannot
 * enter, which was the second half of the original bug.
 */
const REPLACEMENT =
  'function dJ(e,t){var n=["default","acceptEdits","plan","dontAsk","bypassPermissions","auto"]' +
  ',r=e&&e.mode||"default",o=n.indexOf(r);' +
  'if(o<0)o=0;' +
  'for(var i=1;i<=n.length;i++){var s=n[(o+i)%n.length];' +
  'if(s==="bypassPermissions"&&!(e&&e.isBypassPermissionsModeAvailable))continue;' +
  'if(s==="auto"){if(typeof Ann!=="function")continue;if(!Ann(e))continue}' +
  'return s}' +
  'return"default"}/*' +
  MARKER +
  '*/';

export default {
  name: NAME,
  description:
    'Put godmode / autopilot / don\'t-ask into the Shift+Tab permission-mode cycle',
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
        `dJ() permission-cycle anchor appears ${n} times (expected exactly 1)`
      );
      e.name = 'AnchorError';
      throw e;
    }

    const out = src.replace(ANCHOR, REPLACEMENT);

    return {
      src: out,
      notes: [
        'Shift+Tab now cycles default -> acceptEdits -> plan -> dontAsk -> bypassPermissions (godmode) -> auto',
        'Unusable rungs are skipped instead of trapping the cycle',
        'Launch with `puku-cli --allow-god-mode` to make godmode reachable',
      ],
    };
  },
};
