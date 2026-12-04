/**
 * Patch: open the swarm gate so the team tools become available.
 *
 * BACKGROUND
 * ----------
 * puku-cli v1.8.70 ships a complete agent-team implementation:
 *
 *   - `TeamCreate`  (`Zfa()` -> `TeamCreateTool`)
 *   - `TeamDelete`  (`ega()` -> `TeamDeleteTool`)
 *   - in-process teammates (`spawnInProcessTeammate`)
 *   - a teammate mailbox protocol
 *   - a shared task list with dependency unblocking
 *   - `SendMessage` for inter-agent communication
 *
 * This is the same architecture Claude Code calls "agent teams": a team lead
 * spawns teammates with independent contexts, they talk through a mailbox,
 * and they share a task list.
 *
 * THE ONE BLOCKER
 * ---------------
 * All of it sits behind a single gate function, `no()`:
 *
 *     function no(){if(process.env.USER_TYPE==="ant")return!0;
 *       if(!Ke(process.env.PUKU_CLI_EXPERIMENTAL_AGENT_TEAMS)&&!IHi())return!1;
 *       if(!on("puku_amber_flint",!0))return!1;return!0}
 *
 * `no()` is consulted at 102 places, and they split into two distinct
 * purposes:
 *
 *   1. VISIBILITY — `isEnabled()` on `TeamCreate`, `TeamDelete` and
 *      `SendMessage`; the teammate mailbox and team-context hooks; the
 *      teammate colour/status rendering; the task-owner attribution.
 *   2. SPAWN AUTHORISATION — the `Agent` tool refuses a `team_name` when
 *      `no()` is false: "Agent Teams is not yet available on your plan."
 *
 * `on(e,t)` is a STUB that returns `t`, so the `puku_amber_flint` tier is
 * dead code. `IHi()` checks `process.argv` for `--agent-teams`, but the
 * CLI's own option parser REJECTS that flag ("unknown option
 * '--agent-teams'"), so it can never be true.
 *
 * That leaves `PUKU_CLI_EXPERIMENTAL_AGENT_TEAMS=1` as the only way an
 * ordinary user could open the gate — a global env var with no
 * acknowledgement, no scoping and no way to express "read-only".
 *
 * WHAT THIS PATCH DOES
 * --------------------
 * It replaces the gate's opening line:
 *
 *     function no(){if(process.env.USER_TYPE==="ant")return!0;
 *
 * with:
 *
 *     function no(){if(puku_powerpack_swarm_teams_enabled())return!0;
 *       if(process.env.USER_TYPE==="ant")return!0;
 *
 * The toolkit helper is checked FIRST, so an opted-in swarm short-circuits
 * the whole gate. Everything upstream decided afterwards is preserved:
 *
 *   - `USER_TYPE==="ant"` still opens the gate unconditionally
 *   - `PUKU_CLI_EXPERIMENTAL_AGENT_TEAMS` still opens it
 *   - the `puku_amber_flint` tier (a stub upstream) still applies
 *   - an unrecognised `PUKU_POWERPACK_SWARM` value still resolves to "off"
 *
 * WHY THE HELPER COMES FIRST
 * --------------------------
 * Putting the check first means the powerpack's own settings are the single
 * source of truth when the user has opted in, and upstream's env vars remain
 * an ADDITIONAL way in — never a way out. A user who sets
 * `PUKU_POWERPACK_SWARM=off` still gets upstream's behaviour, because the
 * helper returns false and the original gate runs unchanged.
 *
 * READ-ONLY vs FULL
 * -----------------
 * The helper returns true in BOTH the "read-only" and the "full" state, so
 * the team tools, the mailbox and the shared task list all work. The
 * distinction between the two states is enforced by `98-swarm-spawn.mjs`,
 * which guards the SPAWN specifically and requires the "full" state.
 *
 * Spawning is the expensive part — Claude Code's own agent-team docs say a
 * team costs significantly more tokens than a single agent — so that is
 * where the second acknowledgement is required.
 *
 * SAFETY
 * ------
 * One single, uniquely-anchored replacement (verified to occur exactly once
 * in the bundle). If the anchor is missing the patch SKIPS.
 *
 * This patch defines `puku_powerpack_swarm_spawn_enabled()`, which the
 * spawn patch calls.
 */

const NAME = 'swarm-teams';
const MARKER = 'puku_powerpack_swarm_teams_v1';

/**
 * The gate's opening line. Verified unique in the bundle (exactly 1
 * occurrence) as of puku-cli 1.8.70.
 */
const ANCHOR =
  'function no(){if(process.env.USER_TYPE==="ant")return!0;';

/**
 * The replacement. The toolkit helper is checked first so that an opted-in
 * swarm short-circuits the gate, while upstream's own conditions remain
 * intact as an additional way in.
 *
 * The marker rides along as a trailing comment so the patcher can detect
 * that this patch is already applied.
 */
const REPLACEMENT =
  'function no(){if(puku_powerpack_swarm_teams_enabled())return!0;' +
  'if(process.env.USER_TYPE==="ant")return!0;/*' +
  MARKER +
  '*/';

/**
 * The helper implementations, appended to the bundle's module scope.
 *
 * Function declarations are hoisted, so the gate — which runs long before
 * the end of the file — can reference them.
 */
const HELPERS =
  'function puku_powerpack_swarm_settings(){' +
  'try{' +
  'if(puku_powerpack_swarm_settings_cache)return puku_powerpack_swarm_settings_cache;' +
  'var t=process.env.PUKU_CONFIG_DIR;' +
  'if(!t){var e=process.env.USERPROFILE||process.env.HOME;if(!e)return {};t=e+"/.puku-cli"}' +
  'var r=t+"/settings.json";' +
  'var o=JSON.parse(ut().readFileSync(r,"utf8"));' +
  'if(!o||typeof o!=="object")o={};' +
  'var n=o.powerpack&&typeof o.powerpack==="object"&&o.powerpack.swarm&&typeof o.powerpack.swarm==="object"' +
  '?o.powerpack.swarm' +
  ':(o.swarm&&typeof o.swarm==="object"?o.swarm:{});' +
  'puku_powerpack_swarm_settings_cache=n;' +
  'return n' +
  '}catch(e){return {}}}' +
  'function puku_powerpack_swarm_state(){' +
  'try{' +
  'var e=process.env.PUKU_POWERPACK_SWARM;' +
  'if(typeof e==="string"){' +
  'var t=e.trim().toLowerCase();' +
  'if(t==="off"||t==="0"||t==="false"||t==="no")return"off";' +
  'if(t==="read-only"||t==="readonly"||t==="ro")return"read-only";' +
  'if(t==="1"||t==="true"||t==="yes"||t==="on"||t==="full")return"full";' +
  'return"off"' +
  '}' +
  'if(e===false)return"off";' +
  'if(e===true)return"full";' +
  'var n=puku_powerpack_swarm_settings();' +
  'if(n.enabled!==true)return"off";' +
  'if(n.spawnTeammates===true&&n.acknowledgeTokenCost===true)return"full";' +
  'return"read-only"' +
  '}catch(e){return"off"}}' +
  'function puku_powerpack_swarm_teams_enabled(){' +
  'try{return puku_powerpack_swarm_state()!=="off"}catch(e){return false}' +
  '}' +
  'function puku_powerpack_swarm_spawn_enabled(){' +
  'try{return puku_powerpack_swarm_state()==="full"}catch(e){return false}' +
  '}' +
  'var puku_powerpack_swarm_settings_cache=null;' +
  '/*' +
  MARKER +
  '*/';

export default {
  name: NAME,
  description:
    'Open the swarm gate so the team tools, mailbox and task list become available',
  marker: MARKER,
  required: false,

  // Exposed so the test suite can build a fixture that carries the exact
  // anchor bytes, and so it can extract the helpers from the patched output.
  anchor: ANCHOR,
  anchors: [ANCHOR],

  apply(src) {
    if (src.includes(MARKER)) return null;

    const n = src.split(ANCHOR).length - 1;
    if (n !== 1) {
      const e = new Error(
        `anchor appears ${n} times (expected exactly 1): ${ANCHOR}`
      );
      e.name = 'AnchorError';
      throw e;
    }

    let out = src.replace(ANCHOR, REPLACEMENT);

    // The helpers have to live somewhere the gate can see. The bundle is a
    // single ESM module, so appending them at the very end puts them in
    // module scope — exactly where `ut()` and the other minified helpers
    // live. A function declaration is hoisted, so the gate can reference
    // them before the declaration is reached.
    out = out + '\n' + HELPERS + '\n';

    return {
      src: out,
      notes: [
        'The team tools, the mailbox and the shared task list work when the swarm gate is on',
        'The gate is off by default — with it off this patch changes nothing',
        'PUKU_POWERPACK_SWARM=off forces it off no matter what the settings say',
        'Upstream env vars still work as an additional way in',
        'Spawning is still gated separately — see 98-swarm-spawn',
      ],
    };
  },
};
