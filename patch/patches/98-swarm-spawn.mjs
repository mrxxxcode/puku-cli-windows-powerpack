/**
 * Patch: require the "full" swarm state before a teammate can be spawned.
 *
 * BACKGROUND
 * ----------
 * `97-swarm-teams.mjs` opens the upstream gate `no()`, which makes the team
 * tools visible and the mailbox and shared task list work. That is the
 * "read-only" state.
 *
 * Spawning a teammate is the expensive part. Claude Code's own agent-team
 * documentation says a team costs significantly more tokens than a single
 * agent, so the toolkit requires TWO explicit acknowledgements before a
 * teammate may be spawned:
 *
 *     settings.powerpack.swarm.spawnTeammates      = true
 *     settings.powerpack.swarm.acknowledgeTokenCost = true
 *
 * THE UPSTREAM SPAWN GUARD
 * ------------------------
 * The `Agent` tool refuses to spawn a teammate when the gate is closed:
 *
 *     if(i&&!no())throw Error("Agent Teams is not yet available on your plan.");
 *
 * `i` is the tool's `team_name` argument. This is a uniquely-anchored site
 * (verified to occur exactly once in the bundle) and it is the ONLY place
 * where upstream authorises a teammate spawn.
 *
 * WHAT THIS PATCH DOES
 * --------------------
 * It replaces that guard:
 *
 *     if(i&&!no())throw Error("Agent Teams is not yet available on your plan.");
 *
 * with:
 *
 *     if(i&&!puku_powerpack_swarm_spawn_enabled())throw Error("... ");
 *
 * The helper returns true only in the "full" state. So:
 *
 *   - "off"       — upstream behaviour, byte-identical.
 *   - "read-only" — the team tools work, but spawning a teammate throws a
 *                   clear, actionable error instead of a vague one.
 *   - "full"      — everything works.
 *
 * THE ERROR MESSAGE
 * -----------------
 * Upstream's message — "Agent Teams is not yet available on your plan." —
 * is misleading here: the feature IS available, the user simply has not
 * acknowledged the token cost yet. The replacement says what to do.
 *
 * WHAT THIS PATCH DOES NOT DO
 * ---------------------------
 * It does NOT touch `Nie`, `NHt`, or `Kc`. Upstream's guard that a
 * teammate cannot spawn another teammate ("Teammates cannot spawn other
 * teammates — the team roster is flat") is a DIFFERENT check and stays
 * enforced. A runtime probe of the live bundle proved the `Agent` tool is
 * already available to ordinary users: `Nie` (which contains "Agent") is
 * consulted only in `NHt`, which is reached only from `MF(...)` calls
 * WITHOUT the 4th argument — and both main-loop call sites pass it.
 *
 * SAFETY
 * ------
 * One single, uniquely-anchored replacement (verified to occur exactly once
 * in the bundle). If the anchor is missing the patch SKIPS.
 *
 * This patch `dependsOn: ['swarm-teams']` because it calls
 * `puku_powerpack_swarm_spawn_enabled()`, which the teams patch defines.
 */

const NAME = 'swarm-spawn';
const MARKER = 'puku_powerpack_swarm_spawn_v1';

/**
 * The spawn authorisation site. Verified unique in the bundle (exactly 1
 * occurrence) as of puku-cli 1.8.70.
 */
const ANCHOR =
  'if(i&&!no())throw Error("Agent Teams is not yet available on your plan.");';

/**
 * The replacement.
 *
 * The message is intentionally explicit about what to do next, because
 * upstream's "not yet available on your plan" is wrong — the feature is
 * available, the acknowledgement is missing.
 */
const REPLACEMENT =
  'if(i&&!puku_powerpack_swarm_spawn_enabled())' +
  'throw Error("Spawning a teammate needs the full swarm state: set ' +
  'settings.powerpack.swarm.spawnTeammates and ' +
  'settings.powerpack.swarm.acknowledgeTokenCost to true, ' +
  'or run `puku-powerpack swarm enable --full`.");/*' +
  MARKER +
  '*/';

export default {
  name: NAME,
  description:
    'Require the full swarm state before a teammate can be spawned',
  marker: MARKER,
  required: false,
  dependsOn: ['swarm-teams'],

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

    const out = src.replace(ANCHOR, REPLACEMENT);

    return {
      src: out,
      notes: [
        'Spawning a teammate requires the "full" swarm state',
        '"full" needs both spawnTeammates and acknowledgeTokenCost in settings',
        'PUKU_POWERPACK_SWARM=off restores upstream behaviour exactly',
        'In read-only the error explains exactly how to enable spawning',
      ],
    };
  },
};
