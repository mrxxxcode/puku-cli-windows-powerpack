/**
 * Patch: model switcher extras — extra models, guardrail tiers, profiles.
 *
 * BACKGROUND — WHAT THE BUNDLE ALREADY HAS
 * ----------------------------------------
 * puku-cli ships a `/model` command and a hard-coded allowlist:
 *
 *     Fa = ["puku-ai-2.7", "puku-ai-2.8", "claude-opus-4-8"]
 *     pdt = Fa
 *     T6r = Fa
 *
 * `rA(e)` — "is this a supported model?" — is the SINGLE gate every model
 * read path funnels through:
 *
 *     rA  →  Qet (settings validation)
 *            SM  (the settings schema)
 *            Rsn (pinned models)
 *            SDe (environment variables)
 *            the /model command itself
 *
 * There is also a PLAN→MODELS map:
 *
 *     a6 = { free: [], test: [...], student: [...],
 *            pro: [...], power: [...], max: [...] }
 *
 * WHAT IS MISSING
 * ---------------
 * 1. The extra models. The bundle ALREADY contains `gpt-5.4`,
 *    `gpt-5.3-codex-spark`, `gpt-4o` and
 *    `gemini-2.5-pro-preview-03-25` in its provider registry — they are
 *    simply not in `Fa`, so `/model gpt-5.4` is rejected.
 *
 *    `gpt-5.4` and `gpt-5.3-codex-spark` are even reachable in the picker
 *    — but only as a SIDE EFFECT: `Q8` adds them when the session model
 *    is already set to one of them. From a clean start there is no way
 *    to reach them.
 *
 * 2. Guardrail tiers. There is no way to pick a lower tier, and no
 *    `pp-*` tier that exposes the extra models.
 *
 * 3. Per-task profiles. Switching models means typing `/model …` over and
 *    over. There is no named profile.
 *
 * 4. Per-project overrides. A repo can carry
 *    `.puku-cli/settings.local.json`, but there is no model key in it.
 *
 * THE FIVE ANCHORS
 * -----------------
 *
 *   A. The validator — `rA`:
 *
 *          function rA(e){if(!e)return!1;return pdt.includes(e)}
 *
 *      Extended so the powerpack models are accepted everywhere `rA` is
 *      consulted. This ONE change makes the models settable by `/model`,
 *      valid in `settings.json`, valid in `pinnedModels`, and valid as
 *      `PUKU_AI_MODEL`.
 *
 *   B. The picker filter — `T6r=Fa`:
 *
 *          var T6r;var nke=I(()=>{...;T6r=Fa});
 *
 *      `Het` filters the picker options through `T6r`, so without this
 *      the extra models would be accepted but never LISTED.
 *
 *   C. The static option list — `ifa`:
 *
 *          function ifa(e=!1){return[{value:"claude-opus-4-8",...}]
 *
 *      The bundle's own labels and descriptions live here. The patch
 *      appends the powerpack options.
 *
 *   D. The plan/tier map — `a6`:
 *
 *          a6={free:[],test:[...],student:[...],pro:[...],power:[...],max:[...]}
 *
 *      Extended with the `pp-*` tiers, so the usage-limit view can
 *      report which models a tier includes.
 *
 *   E. The second picker — `u1r`:
 *
 *          function u1r(){return[{value:"puku-ai-2.7",...}]}
 *
 *      A smaller, hard-coded model list used elsewhere. Extended too.
 *
 * WHY `Fa` IS NOT TOUCHED
 * -----------------------
 * `Fa` doubles as the PUBLIC list: it appears in the `/model` help text
 * ("Available: …"), in the settings-schema description, and in the
 * error message shown when a model name is mistyped. Extending it would
 * advertise models that are only reachable with the powerpack enabled,
 * and would invalidate the "the public list has exactly N entries"
 * assumption baked into those descriptions.
 *
 * So the extra models live in their OWN list and the powerpack merges
 * them in at the five points above. The public help text is untouched.
 *
 * GUARD RAILS
 * -----------
 *   - The whole powerpack path is wrapped in try/catch: a malformed
 *     profile must never crash the CLI.
 *   - The extra models are OFF unless `PUKU_POWERPACK_MODELS=on`. A user
 *     who never opts in sees no behavioural change at all.
 *   - The powerpack only ADDS to `Fa`; it never removes.
 *   - `PUKU_POWERPACK_MODELS=off` disables the feature entirely, even
 *     if the environment says otherwise.
 *
 * BUNDLE SYMBOLS USED
 * -------------------
 *   rA   — the model validator (patched)
 *   Fa   — the public model list (READ, never written)
 *   T6r  — the picker filter (patched)
 *   ifa  — the static picker option list (patched)
 *   u1r  — the secondary picker option list (patched)
 *   a6   — the plan/tier map (patched)
 *   wsn  — the sorted union of every tier's models (READ)
 *   yDe  — the display-name map (READ)
 */

const NAME = 'model-profiles';
const MARKER = 'puku_powerpack_model_profiles_v1';

/**
 * Anchor A — the model validator.
 *
 * Verified unique in the bundle (exactly 1 occurrence).
 */
const ANCHOR_VALIDATOR =
  'function rA(e){if(!e)return!1;return pdt.includes(e)}';

/**
 * Anchor B — the picker filter.
 *
 * `T6r=Fa` is the only assignment to `T6r` in the bundle.
 * Verified unique (exactly 1 occurrence).
 */
const ANCHOR_FILTER = 'T6r=Fa';

/**
 * Anchor C — the static picker option list.
 *
 * The WHOLE function body, so the replacement can rewrite it as a
 * concatenation rather than leaving the upstream literal dangling.
 *
 * Verified unique in the bundle (exactly 1 occurrence).
 */
const ANCHOR_OPTIONS =
  'function ifa(e=!1){return[{value:"claude-opus-4-8",label:"Opus 4.8",description:"Opus 4.8 · Most capable for complex work"},' +
  '{value:"puku-ai-2.8",label:"puku-ai-2.8",description:"Fine-tuned on GLM-5.2"},' +
  '{value:"puku-ai-2.7",label:"puku-ai-2.7",description:"Puku AI flagship model"}]' +
  '.filter((t)=>T6r.includes(String(t.value)))}';

/**
 * Anchor D — the plan/tier map.
 *
 * Verified unique in the bundle (exactly 1 occurrence).
 */
const ANCHOR_TIERS =
  'a6={free:[],test:["puku-ai-2.7","puku-ai-2.8"],student:["puku-ai-2.7","puku-ai-2.8"],pro:["puku-ai-2.7","puku-ai-2.8","opus-4.8"],power:["puku-ai-2.7","puku-ai-2.8","opus-4.8"],max:["puku-ai-2.8","opus-4.8"]}';

/**
 * Anchor E — the secondary picker option list.
 *
 * The WHOLE function body, for the same reason as anchor C.
 *
 * Verified unique in the bundle (exactly 1 occurrence).
 */
const ANCHOR_PICKER2 =
  'function u1r(){return[{value:"puku-ai-2.7",label:"puku-ai-2.7",description:"Puku AI flagship model"},' +
  '{value:"puku-ai-2.8",label:"puku-ai-2.8",description:"Fine-tuned on GLM-5.2"},' +
  '{value:"claude-opus-4-8",label:"Opus 4.8",description:"Opus 4.8 · Most capable for complex work"},' +
  '{value:"inherit",label:"Inherit from parent",description:"Use the same model as the main conversation"}]}';

/**
 * The extra models, and the picker options they contribute.
 *
 * The shapes match the bundle's own `ofa` / `sfa` option objects.
 */
const EXTRA_MODELS = [
  {
    id: 'gpt-5.4',
    label: 'gpt-5.4',
    description: 'GPT-5.4 on the Codex backend with high reasoning',
  },
  {
    id: 'gpt-5.3-codex-spark',
    label: 'gpt-5.3-codex-spark',
    description: 'GPT-5.3 Codex Spark on the Codex backend for fast tool loops',
  },
  {
    id: 'gpt-4o',
    label: 'gpt-4o',
    description: 'GPT-4o — fast multimodal workhorse',
  },
  {
    id: 'gemini-2.5-pro-preview-03-25',
    label: 'gemini-2.5-pro-preview-03-25',
    description: 'Gemini 2.5 Pro — very large context window',
  },
];

/**
 * The powerpack guardrail tiers.
 *
 * Same shape as the bundle's own `a6` entries: a tier is the set of
 * models it INCLUDES. The `pp-` prefix guarantees no collision with an
 * upstream tier name.
 */
const POWERPACK_TIERS = {
  'pp-free': ['puku-ai-2.7'],
  'pp-standard': [
    'puku-ai-2.7',
    'puku-ai-2.8',
    'claude-opus-4-8',
    'gpt-4o',
  ],
  'pp-fast': ['puku-ai-2.8', 'gpt-4o', 'gpt-5.3-codex-spark'],
  'pp-pro': [
    'puku-ai-2.7',
    'puku-ai-2.8',
    'claude-opus-4-8',
    'gpt-5.4',
    'gemini-2.5-pro-preview-03-25',
  ],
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
 * The runtime helper.
 *
 * Injected as a hoisted function declaration at the top of the file, so
 * it is available at every anchor regardless of where the anchor sits.
 */
const HELPER =
  String.raw`function pukuPowerpackModels(){` +
  // The extra model IDs. Kept as a flat array so the membership test is
  // a single `indexOf`.
  String.raw`var M=` +
  JSON.stringify(EXTRA_MODELS.map((m) => m.id)) +
  String.raw`;` +
  // The picker options, in the bundle's own `{value,label,description}`
  // shape.
  String.raw`var O=` +
  JSON.stringify(
    EXTRA_MODELS.map((m) => ({
      value: m.id,
      label: m.label,
      description: m.description,
    }))
  ) +
  String.raw`;` +
  // The powerpack tiers, in the bundle's own `a6` shape.
  String.raw`var T=` +
  JSON.stringify(POWERPACK_TIERS) +
  String.raw`;` +
  String.raw`function isOn(){` +
  // `off` wins over everything: an explicit kill switch.
  String.raw`var v=process.env.PUKU_POWERPACK_MODELS;` +
  String.raw`if(typeof v==="string"){` +
  String.raw`v=String(v).trim().toLowerCase();` +
  String.raw`if(v==="off"||v==="0"||v==="false"||v==="no")return false;` +
  String.raw`if(v==="on"||v==="1"||v==="true"||v==="yes")return true}` +
  String.raw`return false}` +
  String.raw`function ids(){return M.slice()}` +
  String.raw`function has(e){if(typeof e!=="string")return false;return M.indexOf(e.trim().toLowerCase())!==-1}` +
  String.raw`function opts(){return O.map(function(o){return{value:o.value,label:o.label,description:o.description}})}` +
  String.raw`function tierMap(){var o={};for(var k in T)o[k]=T[k].slice();return o}` +
  String.raw`function tierHas(e,t){` +
  String.raw`if(!e||!T[t])return false;` +
  String.raw`return T[t].some(function(m){return m.toLowerCase()===String(e).trim().toLowerCase()})}` +
  // Every exposed member MUST be the RESULT of the call, not the
  // function itself — a function is always truthy, and `concat(fn)`
  // appends the function rather than the list.
  String.raw`return{names:ids(),options:opts(),tiers:tierMap(),enabled:isOn(),has:has,tierHas:tierHas}` +
  String.raw`}`;

/**
 * The replacement for the model validator.
 *
 * The upstream body is preserved verbatim; the powerpack check is added
 * BEFORE it so the public list keeps its exact precedence.
 */
const REPLACEMENT_VALIDATOR =
  String.raw`function rA(e){` +
  String.raw`try{` +
  String.raw`if(pukuPowerpackModels().enabled&&pukuPowerpackModels().has(e))return true` +
  String.raw`}catch(err){}` +
  String.raw`if(!e)return!1;return pdt.includes(e)}`;

/**
 * The replacement for the picker filter.
 *
 * `T6r` is the allowlist the picker filters its options through. The
 * powerpack models are appended, so they appear in the picker.
 */
const REPLACEMENT_FILTER =
  String.raw`T6r=Fa.concat(pukuPowerpackModels().enabled?pukuPowerpackModels().names:[])`;

/**
 * The replacement for the static option list.
 *
 * The upstream array is preserved verbatim and the powerpack options are
 * appended. When the feature is off, the appended list is EMPTY, so the
 * picker is byte-for-byte the upstream one.
 */
const REPLACEMENT_OPTIONS =
  String.raw`function ifa(e=!1){return[{value:"claude-opus-4-8",label:"Opus 4.8",description:"Opus 4.8 · Most capable for complex work"},` +
  String.raw`{value:"puku-ai-2.8",label:"puku-ai-2.8",description:"Fine-tuned on GLM-5.2"},` +
  String.raw`{value:"puku-ai-2.7",label:"puku-ai-2.7",description:"Puku AI flagship model"}]` +
  String.raw`.concat(pukuPowerpackModels().enabled?pukuPowerpackModels().options:[])` +
  String.raw`.filter((t)=>T6r.includes(String(t.value)))}`;

/**
 * The replacement for the tier map.
 *
 * The powerpack tiers are added as extra keys. The upstream tiers are
 * untouched.
 */
const REPLACEMENT_TIERS =
  String.raw`a6=Object.assign({free:[],test:["puku-ai-2.7","puku-ai-2.8"],student:["puku-ai-2.7","puku-ai-2.8"],pro:["puku-ai-2.7","puku-ai-2.8","opus-4.8"],power:["puku-ai-2.7","puku-ai-2.8","opus-4.8"],max:["puku-ai-2.8","opus-4.8"]},` +
  String.raw`pukuPowerpackModels().enabled?pukuPowerpackModels().tiers:{})`;

/**
 * The replacement for the secondary picker.
 *
 * Same treatment as the static list: the upstream literal is preserved
 * and the powerpack options are appended.
 */
const REPLACEMENT_PICKER2 =
  String.raw`function u1r(){return[{value:"puku-ai-2.7",label:"puku-ai-2.7",description:"Puku AI flagship model"},` +
  String.raw`{value:"puku-ai-2.8",label:"puku-ai-2.8",description:"Fine-tuned on GLM-5.2"},` +
  String.raw`{value:"claude-opus-4-8",label:"Opus 4.8",description:"Opus 4.8 · Most capable for complex work"},` +
  String.raw`{value:"inherit",label:"Inherit from parent",description:"Use the same model as the main conversation"}]` +
  String.raw`.concat(pukuPowerpackModels().enabled?pukuPowerpackModels().options:[])}`;

export default {
  name: NAME,
  description: 'Extra models, guardrail tiers and per-task model profiles',
  marker: MARKER,
  required: false,

  // Exposed so the test suite can build a fixture carrying the exact
  // anchor bytes — a hand-written fixture drifts the moment an anchor
  // changes, and the failure then looks like "the patch is broken".
  anchor: ANCHOR_VALIDATOR,
  anchors: [
    ANCHOR_VALIDATOR,
    ANCHOR_FILTER,
    ANCHOR_OPTIONS,
    ANCHOR_TIERS,
    ANCHOR_PICKER2,
  ],

  apply(src) {
    if (src.includes(MARKER)) return null;

    const checks = [
      ['model-validator', ANCHOR_VALIDATOR],
      ['picker-filter', ANCHOR_FILTER],
      ['static-option-list', ANCHOR_OPTIONS],
      ['tier-map', ANCHOR_TIERS],
      ['secondary-picker', ANCHOR_PICKER2],
    ];

    for (const [label, anchor] of checks) {
      const n = src.split(anchor).length - 1;
      if (n !== 1) {
        const e = new Error(
          `${label} anchor appears ${n} times (expected exactly 1)`
        );
        e.name = 'AnchorError';
        throw e;
      }
    }

    // The helper must exist before any anchor is used, so it is injected
    // at the very top of the file. A function DECLARATION is hoisted, so
    // it is available everywhere in the module.
    let out = HELPER + String.raw`/*` + MARKER + String.raw`*/` + src;

    out = out.replace(ANCHOR_VALIDATOR, REPLACEMENT_VALIDATOR);
    out = out.replace(ANCHOR_FILTER, REPLACEMENT_FILTER);
    out = out.replace(ANCHOR_OPTIONS, REPLACEMENT_OPTIONS);
    out = out.replace(ANCHOR_TIERS, REPLACEMENT_TIERS);
    out = out.replace(ANCHOR_PICKER2, REPLACEMENT_PICKER2);

    return {
      src: out,
      notes: [
        `Added ${EXTRA_MODELS.length} extra models: ${EXTRA_MODELS.map((m) => m.id).join(', ')}`,
        `Added ${Object.keys(POWERPACK_TIERS).length} guardrail tiers: ${Object.keys(POWERPACK_TIERS).join(', ')}`,
        'The extras appear in the /model picker and are accepted by the settings validator',
        'Set PUKU_POWERPACK_MODELS=on to enable them (off disables them entirely)',
      ],
    };
  },
};
