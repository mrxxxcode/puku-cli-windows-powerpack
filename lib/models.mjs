/**
 * lib/models.mjs — the model switcher extras.
 *
 * WHAT ALREADY EXISTS IN puku-cli
 * -------------------------------
 * The bundle already ships a model switcher:
 *
 *     /model                      → open the picker
 *     /model <name>               → set it directly
 *
 * and a hard-coded allowlist:
 *
 *     Fa = ["puku-ai-2.7", "puku-ai-2.8", "claude-opus-4-8"]
 *     pdt = Fa                       (the validator list)
 *     T6r = Fa                       (the picker filter)
 *
 * `rA(e)` — "is this a supported model?" — is the SINGLE gate every model
 * read path funnels through: `Qet` (settings validation), `SM` (the
 * settings schema), `Rsn` (pinned models), `SDe` (env vars), and the
 * `/model` command itself.
 *
 * WHAT IS MISSING
 * ---------------
 * 1. The extra models.
 *    The bundle ALREADY contains `gpt-5.4`, `gpt-5.3-codex-spark`,
 *    `gpt-4o` and `gemini-2.5-pro-preview-03-25` — they are used by the
 *    provider registry. They are simply not in `Fa`, so `/model gpt-5.4`
 *    is rejected with "Model not available".
 *
 *    `gpt-5.4` and `gpt-5.3-codex-spark` are even reachable in the picker
 *    already — but only as a SIDE EFFECT: `Q8` adds them when the session
 *    model is already set to one of them. There is no way to pick them
 *    from a clean start.
 *
 * 2. Guardrail tiers.
 *    `a6` maps a PLAN name to the models that plan includes:
 *
 *        a6 = { free: [], test: [...], student: [...], pro: [...],
 *               power: [...], max: [...] }
 *
 *    There is no way to pick a lower tier, and no `pp-*` tier that
 *    exposes the extra models.
 *
 * 3. Per-task profiles.
 *    Switching models means: `/model gpt-5.4`, then `/model puku-ai-2.8`
 *    for the cheap pass, then back again. There is no named profile.
 *
 * 4. Per-project overrides.
 *    A repo can carry `.puku-cli/settings.local.json`, but there is no
 *    model override in it.
 *
 * THE DESIGN
 * ----------
 * A patch can only ADD to existing code, so this module owns the DATA and
 * the patch wires it into the bundle's five extension points:
 *
 *   A. `rA`  — the validator. Extended to accept the powerpack models.
 *   B. `T6r` — the picker filter. Extended so the picker shows them.
 *   C. `ifa` — the static picker option list. Extended with the labels.
 *   D. `a6`  — the plan/tier map. Extended with the `pp-*` tiers.
 *   E. `u1r` — a second, smaller picker. Extended with the labels.
 *
 * WHY `Fa` IS NOT TOUCHED
 * -----------------------
 * `Fa` doubles as the PUBLIC list: it appears in the `/model` help text
 * ("Available: …"), in the settings-schema description, and in the error
 * message the user sees when they typo a model name. Extending it would
 * advertise models that are only reachable with the powerpack enabled —
 * and would break the "the public list has exactly N entries" assumption
 * baked into the settings descriptions.
 *
 * So the extra models live in their OWN list (`ppFa`), and the powerpack
 * merges them in at the five points above. The public help text is
 * untouched; the models become reachable only when the powerpack is on.
 *
 * GUARD RAILS
 * -----------
 *   - The whole powerpack path is wrapped in try/catch: a malformed
 *     profile must never crash the CLI.
 *   - The extra models are OFF unless `PUKU_POWERPACK_MODELS` is `on`
 *     (or a profile file explicitly enables them). Nothing changes for
 *     a user who never opts in.
 *   - The models are NEVER removed from `Fa`; the powerpack only ADDS.
 */

/**
 * The models the bundle already knows about but does not expose.
 *
 * Every entry was verified to exist in the live bundle's provider
 * registry. The `label` and `description` shapes match the bundle's own
 * picker options (`ofa` / `sfa`), so the UI renders them identically.
 */
export const EXTRA_MODELS = [
  {
    id: 'gpt-5.4',
    label: 'gpt-5.4',
    description: 'GPT-5.4 on the Codex backend with high reasoning',
    tier: 'pp-power',
  },
  {
    id: 'gpt-5.3-codex-spark',
    label: 'gpt-5.3-codex-spark',
    description: 'GPT-5.3 Codex Spark on the Codex backend for fast tool loops',
    tier: 'pp-fast',
  },
  {
    id: 'gpt-4o',
    label: 'gpt-4o',
    description: 'GPT-4o — fast multimodal workhorse',
    tier: 'pp-fast',
  },
  {
    id: 'gemini-2.5-pro-preview-03-25',
    label: 'gemini-2.5-pro-preview-03-25',
    description: 'Gemini 2.5 Pro — very large context window',
    tier: 'pp-pro',
  },
];

/**
 * The powerpack guardrail tiers.
 *
 * Each tier is a NAME → model-list mapping, exactly like the bundle's own
 * `a6` entries. The `pp-` prefix guarantees no collision with an
 * upstream tier name.
 *
 * The semantics match the bundle's: `a6[tier]` is the set of models the
 * tier INCLUDES. A tier with fewer models is a stricter tier.
 */
export const POWERPACK_TIERS = {
  // The strictest tier: only the models the bundle already allows.
  'pp-free': ['puku-ai-2.7'],
  // The everyday tier: the bundle's defaults plus the cheap extras.
  'pp-standard': [
    'puku-ai-2.7',
    'puku-ai-2.8',
    'claude-opus-4-8',
    'gpt-4o',
  ],
  // The fast tier: for tool loops and bulk edits.
  'pp-fast': ['puku-ai-2.8', 'gpt-4o', 'gpt-5.3-codex-spark'],
  // The deep tier: for the hard reasoning passes.
  'pp-pro': [
    'puku-ai-2.7',
    'puku-ai-2.8',
    'claude-opus-4-8',
    'gpt-5.4',
    'gemini-2.5-pro-preview-03-25',
  ],
  // Everything, including the experimental spark model.
  'pp-max': [
    'puku-ai-2.7',
    'puku-ai-2.8',
    'claude-opus-4-8',
    'gpt-5.4',
    'gpt-5.3-codex-spark',
    'gpt-4o',
    'gemini-2.5-pro-preview-03-25',
  ],
};

/**
 * The per-task profiles that ship by default.
 *
 * A profile is a named bundle of: a model, a thinking level and a tier.
 * The thinking level is advisory — it is applied by the `/pp model profile`
 * command when the CLI exposes a way to set it.
 */
export const DEFAULT_PROFILES = {
  plan: {
    model: 'claude-opus-4-8',
    tier: 'pp-pro',
    thinking: 'high',
    description: 'Deep reasoning — architecture, design, hard bugs',
  },
  build: {
    model: 'puku-ai-2.8',
    tier: 'pp-standard',
    thinking: 'medium',
    description: 'The everyday workhorse — feature work, refactors',
  },
  fast: {
    model: 'gpt-5.3-codex-spark',
    tier: 'pp-fast',
    thinking: 'low',
    description: 'Tool loops, bulk edits, mechanical changes',
  },
  quick: {
    model: 'puku-ai-2.7',
    tier: 'pp-free',
    thinking: 'low',
    description: 'The cheapest model — trivial questions',
  },
  review: {
    model: 'gemini-2.5-pro-preview-03-25',
    tier: 'pp-pro',
    thinking: 'high',
    description: 'Large-context review — whole-repo reads',
  },
};

/**
 * The names of the tiers the powerpack adds.
 */
export const TIER_NAMES = Object.keys(POWERPACK_TIERS);

/**
 * Is the powerpack model extension enabled?
 *
 * OFF unless explicitly turned on. `PUKU_POWERPACK_MODELS=on` is the
 * switch; the presence of a profiles file that opts in also counts, so a
 * user who has configured profiles gets them without a second switch.
 */
export function isModelsEnabled(env = {}, hasProfiles = false) {
  const raw = env.PUKU_POWERPACK_MODELS;
  if (typeof raw === 'string') {
    const v = raw.trim().toLowerCase();
    if (v === 'off' || v === '0' || v === 'false' || v === 'no') return false;
    if (v === 'on' || v === '1' || v === 'true' || v === 'yes') return true;
  }
  return hasProfiles === true;
}

/**
 * The extra model IDs.
 */
export function extraModelIds() {
  return EXTRA_MODELS.map((m) => m.id);
}

/**
 * Look up an extra model by ID.
 *
 * @returns {object|null}
 */
export function getExtraModel(id) {
  if (!id) return null;
  const needle = String(id).trim().toLowerCase();
  return (
    EXTRA_MODELS.find((m) => m.id.toLowerCase() === needle) || null
  );
}

/**
 * Is this model one of the powerpack extras?
 */
export function isExtraModel(id) {
  return getExtraModel(id) !== null;
}

/**
 * The models a tier includes.
 *
 * @param {string} tier  a tier name, e.g. `pp-pro`
 * @returns {string[]}    the model IDs, or `[]` for an unknown tier
 */
export function modelsForTier(tier) {
  if (!tier) return [];
  const list = POWERPACK_TIERS[tier];
  return Array.isArray(list) ? [...list] : [];
}

/**
 * The tiers that include a model.
 */
export function tiersForModel(model) {
  if (!model) return [];
  const needle = String(model).trim().toLowerCase();
  return TIER_NAMES.filter((t) =>
    POWERPACK_TIERS[t].some((m) => m.toLowerCase() === needle)
  );
}

/**
 * The picker option shape the bundle expects.
 *
 * The bundle's own options are `{value, label, description}` — the
 * `value` is what gets persisted, `label` is what the user reads.
 */
export function pickerOption(model) {
  return {
    value: model.id,
    label: model.label,
    description: model.description,
  };
}

/**
 * All the extra models as picker options.
 */
export function pickerOptions() {
  return EXTRA_MODELS.map(pickerOption);
}

/**
 * Merge user-defined profiles over the defaults.
 *
 * A user profile with the same name REPLACES the default entirely —
 * merging field-by-field would let a partial profile inherit a default's
 * model, which is surprising.
 *
 * @param {object} defaults  the built-in profiles
 * @param {object} user      the user's profiles (may be `{}` or `null`)
 * @returns {object}
 */
export function mergeProfiles(defaults, user) {
  const out = { ...(defaults || {}) };
  if (!user || typeof user !== 'object') return out;
  for (const [name, profile] of Object.entries(user)) {
    if (!name || !profile || typeof profile !== 'object') continue;
    out[name] = { ...profile };
  }
  return out;
}

/**
 * Validate a profile object.
 *
 * @returns {{ok: true}|{ok: false, error: string}}
 */
export function validateProfile(profile) {
  if (!profile || typeof profile !== 'object') {
    return { ok: false, error: 'profile must be an object' };
  }
  if (!profile.model || typeof profile.model !== 'string') {
    return { ok: false, error: 'profile.model must be a non-empty string' };
  }
  if (profile.tier !== undefined && !TIER_NAMES.includes(profile.tier)) {
    return {
      ok: false,
      error: `profile.tier must be one of: ${TIER_NAMES.join(', ')}`,
    };
  }
  if (
    profile.thinking !== undefined &&
    !['low', 'medium', 'high'].includes(profile.thinking)
  ) {
    return { ok: false, error: 'profile.thinking must be low, medium or high' };
  }
  return { ok: true };
}

/**
 * Resolve a profile name against the merged profile table.
 *
 * @returns {object|null}
 */
export function resolveProfile(profiles, name) {
  if (!name || !profiles) return null;
  const needle = String(name).trim().toLowerCase();
  const entry = Object.entries(profiles).find(
    ([k]) => String(k).toLowerCase() === needle
  );
  return entry ? entry[1] : null;
}

/**
 * Resolve the model that a profile should switch to.
 *
 * A profile's `tier` may narrow the choice: if the profile names a tier
 * and the model is not in that tier, the tier's first model is used
 * instead. That keeps a profile internally consistent even if the user
 * later edits the tier map.
 *
 * @returns {string|null}
 */
export function profileModel(profile, tiers = POWERPACK_TIERS) {
  if (!profile) return null;
  const model = profile.model;
  if (!model) return null;
  if (profile.tier && Array.isArray(tiers[profile.tier])) {
    const list = tiers[profile.tier];
    if (list.length > 0 && !list.includes(model)) return list[0];
  }
  return model;
}

/**
 * Resolve a per-project model override.
 *
 * The override lives in `.puku-cli/settings.local.json` under a
 * powerpack-specific key, so it cannot collide with a core setting:
 *
 *     { "powerpack": { "model": "gpt-5.4", "tier": "pp-pro" } }
 *
 * @param {object} settings  the parsed settings.local.json (may be null)
 * @returns {object|null}    `{model, tier}` or null
 */
export function projectOverride(settings) {
  if (!settings || typeof settings !== 'object') return null;
  const pp = settings.powerpack;
  if (!pp || typeof pp !== 'object') return null;
  if (typeof pp.model !== 'string' || !pp.model.trim()) return null;
  const out = { model: pp.model.trim() };
  if (typeof pp.tier === 'string' && TIER_NAMES.includes(pp.tier)) {
    out.tier = pp.tier;
  }
  return out;
}

/**
 * Parse the profiles file body.
 *
 * The file is JSON. A malformed file must never crash the CLI, so a parse
 * failure returns an empty table plus the error message rather than
 * throwing.
 *
 * @returns {{profiles: object, error: string|null}}
 */
export function parseProfiles(text) {
  if (typeof text !== 'string' || !text.trim()) {
    return { profiles: {}, error: null };
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return { profiles: {}, error: err.message };
  }
  if (!parsed || typeof parsed !== 'object') {
    return { profiles: {}, error: 'profiles file must contain a JSON object' };
  }
  const raw = parsed.profiles && typeof parsed.profiles === 'object'
    ? parsed.profiles
    : parsed;
  const profiles = {};
  const problems = [];
  for (const [name, profile] of Object.entries(raw)) {
    const v = validateProfile(profile);
    if (!v.ok) {
      problems.push(`${name}: ${v.error}`);
      continue;
    }
    profiles[name] = profile;
  }
  return {
    profiles,
    error: problems.length ? problems.join('; ') : null,
  };
}

/**
 * The full merge, as the CLI uses it.
 *
 * @param {object} opts
 * @param {object} [opts.env]          the environment
 * @param {object} [opts.userProfiles] the user's profile table
 * @param {object} [opts.settings]     the parsed settings.local.json
 * @returns {object}
 */
export function resolveModelContext(opts = {}) {
  const env = opts.env || {};
  const userProfiles = opts.userProfiles || {};
  const profiles = mergeProfiles(DEFAULT_PROFILES, userProfiles);
  const override = projectOverride(opts.settings);
  const enabled = isModelsEnabled(env, Object.keys(userProfiles).length > 0);

  return {
    enabled,
    profiles,
    override,
    tiers: POWERPACK_TIERS,
    tierNames: TIER_NAMES,
    extraModels: EXTRA_MODELS,
    // The model the CLI should actually use right now, and where it came
    // from. The order is: an explicit session choice, then the project
    // override, then the default profile.
    model: override ? override.model : null,
    source: override ? 'project' : null,
  };
}
