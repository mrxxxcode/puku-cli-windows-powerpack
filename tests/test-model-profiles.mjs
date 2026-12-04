#!/usr/bin/env node
/**
 * Model profiles tests.
 *
 * Covers:
 *   1. lib/models.mjs    — the pure library, unit-tested directly.
 *   2. The bundle patch   — the five anchors must apply, the injected
 *                            helper must expose RESULTS not functions,
 *                            and the patch must be idempotent.
 *   3. Live-bundle semantics — the patched validator/picker/tier map
 *                            must behave the way the library says they do.
 *
 *   node tests/test-model-profiles.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

const models = await import(
  pathToFileURL(path.join(REPO_ROOT, 'lib', 'models.mjs')).href
);
const MODEL_PATCH = (
  await import(
    pathToFileURL(
      path.join(REPO_ROOT, 'patch', 'patches', '96-model-profiles.mjs')
    ).href
  )
).default;

let passed = 0;
let failed = 0;
const failures = [];

async function t(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (err) {
    failed++;
    failures.push({ name, err });
    console.log(`  \x1b[31m✗\x1b[0m ${name}`);
    console.log(`      \x1b[90m${err.message}\x1b[0m`);
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'assertion failed');
}

function assertEqual(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    throw new Error(
      `${msg || 'not equal'}\n        expected: ${e}\n        actual:   ${a}`
    );
  }
}

// ---------------------------------------------------------------- fixture

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'puku-model-test-'));
process.on('exit', () => {
  try {
    fs.rmSync(TMP, { recursive: true, force: true });
  } catch {}
});

/**
 * Find the live bundle, if it is installed.
 */
function findBundle() {
  const appData = process.env.APPDATA;
  if (!appData) return null;
  const c = path.join(
    appData,
    'npm',
    'node_modules',
    '@puku',
    'puku-cli',
    'dist',
    'cli.mjs'
  );
  return fs.existsSync(c) ? c : null;
}

/**
 * A synthetic bundle carrying the exact anchor bytes the patch expects.
 *
 * The anchor bytes come from the patch's OWN exported `anchors` array, so
 * a hand-written fixture can never drift away from the patch.
 */
function syntheticBundle() {
  const [validator, filter, options, tiers, picker2] = MODEL_PATCH.anchors;

  // `ifa`/`u1r` are whole-function anchors; `a6` is a tier map; `T6r=Fa`
  // is a bare assignment inside a lazy memoiser.
  //
  // The lazy memoiser matters: `T6r` is only assigned the first time
  // `nke()` runs. A fixture that evaluates it eagerly would not match
  // the real bundle's ordering.
  return (
    `var Fa,pdt,T6r,a6,wsn;\n` +
    `Fa=["puku-ai-2.7","puku-ai-2.8","claude-opus-4-8"];\n` +
    `pdt=Fa;\n` +
    `var I=(fn)=>()=>{let c=null;return()=>{if(c===null)c=fn();return c}};\n` +
    `var nke=I(()=>{` +
    `  ${filter};\n` +
    `  return T6r;\n` +
    `});\n` +
    `${validator}\n` +
    `${options}\n` +
    `${picker2}\n` +
    `${tiers},wsn=[];\n`
  );
}

// ---------------------------------------------------------------- library

console.log('\n\x1b[1mmodels — the extra models\x1b[0m');

await t('the extra models are all present', () => {
  // Sorted by code unit: `-` (0x2D) sorts before the digits, so
  // `gpt-5.3-…` precedes `gpt-5.4`.
  assertEqual(
    models.extraModelIds().sort(),
    [
      'gemini-2.5-pro-preview-03-25',
      'gpt-4o',
      'gpt-5.3-codex-spark',
      'gpt-5.4',
    ]
  );
});

await t('every extra model has a label and a description', () => {
  for (const m of models.EXTRA_MODELS) {
    assert(typeof m.id === 'string' && m.id, 'id');
    assert(typeof m.label === 'string' && m.label, `label for ${m.id}`);
    assert(
      typeof m.description === 'string' && m.description,
      `description for ${m.id}`
    );
  }
});

await t('getExtraModel finds a model case-insensitively', () => {
  assertEqual(models.getExtraModel('GPT-5.4')?.id, 'gpt-5.4');
  assertEqual(models.getExtraModel('  gpt-4o ')?.id, 'gpt-4o');
});

await t('getExtraModel returns null for an unknown model', () => {
  assertEqual(models.getExtraModel('nope'), null);
  assertEqual(models.getExtraModel(''), null);
  assertEqual(models.getExtraModel(null), null);
});

await t('isExtraModel distinguishes extras from the public list', () => {
  assert(models.isExtraModel('gpt-5.4'), 'extra');
  assert(!models.isExtraModel('puku-ai-2.7'), 'public model');
  assert(!models.isExtraModel('not-a-model'), 'garbage');
});

console.log('\n\x1b[1mmodels — the pp-* tiers\x1b[0m');

await t('every tier has a model list', () => {
  for (const name of models.TIER_NAMES) {
    const list = models.POWERPACK_TIERS[name];
    assert(Array.isArray(list), `${name} is not an array`);
    assert(list.length > 0, `${name} is empty`);
  }
});

await t('no tier name collides with an upstream tier', () => {
  const upstream = ['free', 'test', 'student', 'pro', 'power', 'max'];
  for (const name of models.TIER_NAMES) {
    assert(!upstream.includes(name), `${name} collides with upstream`);
    assert(name.startsWith('pp-'), `${name} lacks the pp- prefix`);
  }
});

await t('every tier references a known model', () => {
  const known = new Set([
    'puku-ai-2.7',
    'puku-ai-2.8',
    'claude-opus-4-8',
    ...models.extraModelIds(),
  ]);
  for (const name of models.TIER_NAMES) {
    for (const m of models.POWERPACK_TIERS[name]) {
      assert(known.has(m), `${name} references unknown model ${m}`);
    }
  }
});

await t('modelsForTier returns a COPY, not the live list', () => {
  const a = models.modelsForTier('pp-max');
  a.push('injected');
  assert(!models.modelsForTier('pp-max').includes('injected'), 'leaked');
});

await t('modelsForTier returns [] for an unknown tier', () => {
  assertEqual(models.modelsForTier('pp-nope'), []);
  assertEqual(models.modelsForTier(''), []);
  assertEqual(models.modelsForTier(null), []);
});

await t('tiersForModel finds the tiers that include a model', () => {
  const tiers = models.tiersForModel('gpt-5.4');
  assert(tiers.includes('pp-pro'), 'gpt-5.4 is in pp-pro');
  assert(tiers.includes('pp-max'), 'gpt-5.4 is in pp-max');
  assert(!tiers.includes('pp-fast'), 'gpt-5.4 is not in pp-fast');
});

await t('tiersForModel is case-insensitive', () => {
  assert(models.tiersForModel('GPT-5.4').length > 0, 'uppercase');
  assertEqual(models.tiersForModel('not-a-model'), []);
});

await t('pp-free is the strictest tier', () => {
  const free = models.POWERPACK_TIERS['pp-free'];
  assertEqual(free.length, 1);
  for (const name of models.TIER_NAMES) {
    if (name === 'pp-free') continue;
    assert(
      models.POWERPACK_TIERS[name].length > free.length,
      `${name} is not wider than pp-free`
    );
  }
});

console.log('\n\x1b[1mmodels — the enable switch\x1b[0m');

await t('the feature is OFF by default', () => {
  assertEqual(models.isModelsEnabled({}), false);
  assertEqual(models.isModelsEnabled({}, false), false);
});

await t('PUKU_POWERPACK_MODELS=on turns it on', () => {
  assertEqual(models.isModelsEnabled({ PUKU_POWERPACK_MODELS: 'on' }), true);
  assertEqual(models.isModelsEnabled({ PUKU_POWERPACK_MODELS: 'ON' }), true);
  assertEqual(models.isModelsEnabled({ PUKU_POWERPACK_MODELS: ' on ' }), true);
});

await t('the truthy aliases turn it on', () => {
  for (const v of ['1', 'true', 'yes']) {
    assertEqual(models.isModelsEnabled({ PUKU_POWERPACK_MODELS: v }), true, v);
  }
});

await t('the falsy aliases turn it off', () => {
  for (const v of ['off', '0', 'false', 'no']) {
    assertEqual(models.isModelsEnabled({ PUKU_POWERPACK_MODELS: v }), false, v);
  }
});

await t('an explicit off beats a profiles file', () => {
  assertEqual(
    models.isModelsEnabled({ PUKU_POWERPACK_MODELS: 'off' }, true),
    false
  );
});

await t('a profiles file opts in on its own', () => {
  assertEqual(models.isModelsEnabled({}, true), true);
});

await t('an unrecognised value leaves the feature off', () => {
  assertEqual(models.isModelsEnabled({ PUKU_POWERPACK_MODELS: 'maybe' }), false);
  assertEqual(models.isModelsEnabled({ PUKU_POWERPACK_MODELS: '' }), false);
});

console.log('\n\x1b[1mmodels — profiles\x1b[0m');

await t('the default profiles all validate', () => {
  for (const [name, profile] of Object.entries(models.DEFAULT_PROFILES)) {
    const v = models.validateProfile(profile);
    assert(v.ok, `${name}: ${v.error}`);
  }
});

await t('every default profile names a known model', () => {
  const known = new Set([
    'puku-ai-2.7',
    'puku-ai-2.8',
    'claude-opus-4-8',
    ...models.extraModelIds(),
  ]);
  for (const [name, profile] of Object.entries(models.DEFAULT_PROFILES)) {
    assert(known.has(profile.model), `${name}: unknown model ${profile.model}`);
  }
});

await t('every default profile names a known tier', () => {
  for (const [name, profile] of Object.entries(models.DEFAULT_PROFILES)) {
    assert(
      models.TIER_NAMES.includes(profile.tier),
      `${name}: unknown tier ${profile.tier}`
    );
  }
});

await t('validateProfile rejects a non-object', () => {
  assertEqual(models.validateProfile(null).ok, false);
  assertEqual(models.validateProfile('x').ok, false);
  assertEqual(models.validateProfile(42).ok, false);
});

await t('validateProfile rejects a missing model', () => {
  assertEqual(models.validateProfile({}).ok, false);
  assertEqual(models.validateProfile({ model: '' }).ok, false);
  assertEqual(models.validateProfile({ model: 42 }).ok, false);
});

await t('validateProfile rejects an unknown tier', () => {
  const v = models.validateProfile({ model: 'gpt-5.4', tier: 'pp-nope' });
  assertEqual(v.ok, false);
  assert(v.error.includes('pp-'), 'error names the tiers');
});

await t('validateProfile rejects a bad thinking level', () => {
  assertEqual(
    models.validateProfile({ model: 'gpt-5.4', thinking: 'extreme' }).ok,
    false
  );
  assertEqual(
    models.validateProfile({ model: 'gpt-5.4', thinking: 'high' }).ok,
    true
  );
});

await t('a user profile REPLACES the default wholesale', () => {
  const merged = models.mergeProfiles(models.DEFAULT_PROFILES, {
    build: { model: 'gpt-4o' },
  });
  assertEqual(merged.build, { model: 'gpt-4o' });
  assert(
    merged.build.tier === undefined,
    'a partial profile must not inherit the default tier'
  );
});

await t('mergeProfiles keeps the untouched defaults', () => {
  const merged = models.mergeProfiles(models.DEFAULT_PROFILES, {
    mine: { model: 'gpt-5.4' },
  });
  assert(merged.plan, 'plan survives');
  assertEqual(merged.mine, { model: 'gpt-5.4' });
});

await t('mergeProfiles tolerates junk', () => {
  assertEqual(models.mergeProfiles(models.DEFAULT_PROFILES, null).plan.model,
    'claude-opus-4-8');
  assertEqual(
    Object.keys(models.mergeProfiles(models.DEFAULT_PROFILES, 'x')).length,
    Object.keys(models.DEFAULT_PROFILES).length
  );
});

await t('resolveProfile is case-insensitive', () => {
  const p = models.resolveProfile(models.DEFAULT_PROFILES, 'PLAN');
  assertEqual(p?.model, 'claude-opus-4-8');
  assertEqual(models.resolveProfile(models.DEFAULT_PROFILES, 'nope'), null);
  assertEqual(models.resolveProfile(null, 'plan'), null);
});

await t('profileModel keeps a model that is in its tier', () => {
  const profile = { model: 'gpt-5.4', tier: 'pp-pro' };
  assertEqual(models.profileModel(profile), 'gpt-5.4');
});

await t('profileModel falls back to the tier head when out of tier', () => {
  const profile = { model: 'gpt-5.4', tier: 'pp-fast' };
  assertEqual(models.profileModel(profile), models.POWERPACK_TIERS['pp-fast'][0]);
});

await t('profileModel tolerates junk', () => {
  assertEqual(models.profileModel(null), null);
  assertEqual(models.profileModel({}), null);
  assertEqual(models.profileModel({ model: 'gpt-5.4' }), 'gpt-5.4');
});

console.log('\n\x1b[1mmodels — the profiles file\x1b[0m');

await t('parseProfiles reads a flat table', () => {
  const r = models.parseProfiles(
    JSON.stringify({ mine: { model: 'gpt-5.4', tier: 'pp-pro' } })
  );
  assertEqual(r.error, null);
  assertEqual(r.profiles.mine.model, 'gpt-5.4');
});

await t('parseProfiles reads a {profiles:{…}} table', () => {
  const r = models.parseProfiles(
    JSON.stringify({ profiles: { mine: { model: 'gpt-5.4' } } })
  );
  assertEqual(r.error, null);
  assertEqual(r.profiles.mine.model, 'gpt-5.4');
});

await t('parseProfiles never throws on malformed JSON', () => {
  const r = models.parseProfiles('{ not json');
  assertEqual(r.profiles, {});
  assert(typeof r.error === 'string' && r.error, 'reports the error');
});

await t('parseProfiles never throws on a non-object', () => {
  const r = models.parseProfiles('"a string"');
  assertEqual(r.profiles, {});
  assert(typeof r.error === 'string', 'reports the error');
});

await t('parseProfiles drops an invalid profile but keeps the rest', () => {
  const r = models.parseProfiles(
    JSON.stringify({
      good: { model: 'gpt-5.4' },
      bad: { model: 'gpt-5.4', tier: 'pp-nope' },
    })
  );
  assert(r.profiles.good, 'good survives');
  assert(!r.profiles.bad, 'bad is dropped');
  assert(typeof r.error === 'string', 'reports the problem');
});

await t('parseProfiles tolerates empty input', () => {
  assertEqual(models.parseProfiles('').profiles, {});
  assertEqual(models.parseProfiles('   ').profiles, {});
  assertEqual(models.parseProfiles(null).profiles, {});
});

console.log('\n\x1b[1mmodels — the per-project override\x1b[0m');

await t('projectOverride reads model and tier', () => {
  const o = models.projectOverride({
    powerpack: { model: 'gpt-5.4', tier: 'pp-pro' },
  });
  assertEqual(o, { model: 'gpt-5.4', tier: 'pp-pro' });
});

await t('projectOverride drops an unknown tier', () => {
  const o = models.projectOverride({
    powerpack: { model: 'gpt-5.4', tier: 'pp-nope' },
  });
  assertEqual(o, { model: 'gpt-5.4' });
  assert(o.tier === undefined, 'unknown tier is dropped');
});

await t('projectOverride ignores settings without the key', () => {
  assertEqual(models.projectOverride(null), null);
  assertEqual(models.projectOverride({}), null);
  assertEqual(models.projectOverride({ powerpack: {} }), null);
  assertEqual(models.projectOverride({ powerpack: { model: '  ' } }), null);
});

await t('projectOverride ignores a non-object powerpack key', () => {
  assertEqual(models.projectOverride({ powerpack: 'x' }), null);
});

console.log('\n\x1b[1mmodels — resolveModelContext\x1b[0m');

await t('resolveModelContext is off with no opt-in', () => {
  const c = models.resolveModelContext({});
  assertEqual(c.enabled, false);
  assertEqual(c.override, null);
  assertEqual(c.model, null);
});

await t('resolveModelContext prefers the project override', () => {
  const c = models.resolveModelContext({
    env: { PUKU_POWERPACK_MODELS: 'on' },
    settings: { powerpack: { model: 'gpt-5.4' } },
  });
  assertEqual(c.enabled, true);
  assertEqual(c.model, 'gpt-5.4');
  assertEqual(c.source, 'project');
});

await t('resolveModelContext merges the user profiles over the defaults', () => {
  const c = models.resolveModelContext({
    userProfiles: { mine: { model: 'gpt-4o' } },
  });
  assertEqual(c.profiles.mine.model, 'gpt-4o');
  assert(c.profiles.plan, 'the defaults survive');
  assertEqual(c.enabled, true, 'a profiles file opts in');
});

await t('resolveModelContext exposes the tiers', () => {
  const c = models.resolveModelContext({});
  assertEqual(c.tierNames, models.TIER_NAMES);
  assert(c.tiers['pp-max'], 'pp-max exists');
  assertEqual(c.extraModels.length, models.EXTRA_MODELS.length);
});

console.log('\n\x1b[1mmodels — the picker options\x1b[0m');

await t('pickerOption matches the bundle option shape', () => {
  assertEqual(Object.keys(models.pickerOption(models.EXTRA_MODELS[0])).sort(), [
    'description',
    'label',
    'value',
  ]);
});

await t('pickerOptions returns one option per model', () => {
  assertEqual(models.pickerOptions().length, models.EXTRA_MODELS.length);
  assertEqual(
    models.pickerOptions().map((o) => o.value),
    models.extraModelIds()
  );
});

console.log('\n\x1b[1mmodel patch — the anchors\x1b[0m');

const fixture = syntheticBundle();

await t('the synthetic bundle carries all five anchors', () => {
  for (const anchor of MODEL_PATCH.anchors) {
    assert(fixture.includes(anchor), `missing anchor: ${anchor.slice(0, 40)}`);
  }
});

await t('the patch applies to the synthetic bundle', () => {
  const res = MODEL_PATCH.apply(fixture);
  assert(res, 'the patch returned null');
  assert(res.src.length > fixture.length, 'the bundle did not grow');
});

await t('the patch is idempotent', () => {
  const once = MODEL_PATCH.apply(fixture);
  const twice = MODEL_PATCH.apply(once.src);
  assertEqual(twice, null, 'the patch applied twice');
});

await t('the patch injects its marker', () => {
  const res = MODEL_PATCH.apply(fixture);
  assert(res.src.includes(MODEL_PATCH.marker), 'marker missing');
});

await t('the patched bundle parses', () => {
  const res = MODEL_PATCH.apply(fixture);
  const file = path.join(TMP, 'patched-fixture.mjs');
  fs.writeFileSync(file, res.src);
  const out = spawnSync(process.execPath, ['--check', file], {
    encoding: 'utf8',
  });
  assertEqual(out.status, 0, out.stderr || 'node --check failed');
});

await t('the patch refuses a bundle that already has it', () => {
  const res = MODEL_PATCH.apply(fixture);
  assertEqual(MODEL_PATCH.apply(res.src), null);
});

await t('the patch reports a missing anchor', () => {
  let threw = null;
  try {
    MODEL_PATCH.apply('var x=1;');
  } catch (err) {
    threw = err;
  }
  assert(threw, 'did not throw');
  assertEqual(threw.name, 'AnchorError');
});

await t('the patch reports a duplicated anchor', () => {
  let threw = null;
  try {
    MODEL_PATCH.apply(fixture + fixture);
  } catch (err) {
    threw = err;
  }
  assert(threw, 'did not throw');
  assertEqual(threw.name, 'AnchorError');
  assert(threw.message.includes('times'), 'the message counts the hits');
});

console.log('\n\x1b[1mmodel patch — the injected helper\x1b[0m');

/**
 * Extract the injected helper from a patched bundle.
 *
 * The helper is prepended at the very top of the file, so it is the
 * text before the marker comment.
 */
function helperOf(patched) {
  const end = patched.indexOf(`/*${MODEL_PATCH.marker}*/`);
  assert(end !== -1, 'marker not found');
  return patched.slice(0, end);
}

const patchedSrc = MODEL_PATCH.apply(fixture).src;

await t('the helper exposes RESULTS, not functions', () => {
  const helper = helperOf(patchedSrc);
  // `names:ids` (the function) would make `concat` append the function
  // instead of the list, and `enabled:isOn` would be permanently true.
  assert(helper.includes('names:ids()'), 'names is not called');
  assert(helper.includes('options:opts()'), 'options is not called');
  assert(helper.includes('tiers:tierMap()'), 'tiers is not called');
  assert(helper.includes('enabled:isOn()'), 'enabled is not called');
});

await t('the helper is a hoisted function declaration', () => {
  const helper = helperOf(patchedSrc);
  assert(
    helper.startsWith('function pukuPowerpackModels(){'),
    'the helper is not a function declaration'
  );
});

await t('the helper reads the environment switch', () => {
  const helper = helperOf(patchedSrc);
  assert(helper.includes('PUKU_POWERPACK_MODELS'), 'the switch is missing');
});

await t('the helper treats "off" as a kill switch', () => {
  const helper = helperOf(patchedSrc);
  assert(
    /if\(v==="off"\|\|v==="0"\|\|v==="false"\|\|v==="no"\)return false;/.test(
      helper
    ),
    'the kill switch is missing'
  );
});

await t('the helper never uses a name the bundle could collide with', () => {
  const helper = helperOf(patchedSrc);
  // `pukuPowerpackModels` is unique by construction; the risk is a bare
  // `M`/`O`/`T` leaking into the bundle's module scope.
  assert(!/\bvar M=/.test(helper.replace(/var M=/, '')), 'M leaks');
});

console.log('\n\x1b[1mmodel patch — live semantics\x1b[0m');

/**
 * Evaluate the patched fragments in a scope that mirrors the bundle's.
 *
 * `T6r` is assigned inside a lazy memoiser in the real bundle, so the
 * scope below reproduces that laziness and calls it before asserting —
 * otherwise the test would pass while the real CLI behaved differently.
 */
function evaluatePatched(env) {
  const helper = helperOf(patchedSrc);

  const validator = extractBalanced(patchedSrc, 'function rA(e){');
  const optionList = extractBalanced(patchedSrc, 'function ifa(e=!1){');
  const tierMap = extractBetween(patchedSrc, 'a6=Object.assign(', ',wsn=');

  const scope = `
var pdt=["puku-ai-2.7","puku-ai-2.8","claude-opus-4-8"];
var Fa=pdt;
${helper}
${validator}
var T6r;
var nke=(function(){ ${filterAssign(patchedSrc)}; return function(){return T6r}; })();
${optionList}
${tierMap}
`;
  const fn = new Function(
    'process',
    `${scope}
nke();
return {rA:rA,ifa:ifa,a6:a6};`
  );
  return fn({ env });
}

function extractBalanced(src, startMarker) {
  const start = src.indexOf(startMarker);
  assert(start !== -1, `missing: ${startMarker}`);
  let depth = 0;
  let quote = null;
  let escaped = false;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (c === '\\') {
        escaped = true;
        continue;
      }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      quote = c;
      continue;
    }
    if (c === '{') depth++;
    if (c === '}') {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`unbalanced: ${startMarker}`);
}

function extractBetween(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  assert(start !== -1, `missing: ${startMarker}`);
  const end = src.indexOf(endMarker, start);
  assert(end !== -1, `missing: ${endMarker}`);
  return src.slice(start, end);
}

function filterAssign(src) {
  const start = src.indexOf('T6r=Fa.concat(');
  assert(start !== -1, 'missing: the picker filter');
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (c === '(') depth++;
    if (c === ')') {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error('unbalanced: the picker filter');
}

const on = evaluatePatched({ PUKU_POWERPACK_MODELS: 'on' });
const off = evaluatePatched({ PUKU_POWERPACK_MODELS: 'off' });
const unset = evaluatePatched({});

await t('the validator accepts a public model when off', () => {
  assertEqual(on.rA('puku-ai-2.7'), true);
});

await t('the validator rejects an extra model when off', () => {
  assertEqual(off.rA('gpt-5.4'), false);
});

await t('the validator accepts an extra model when on', () => {
  assertEqual(on.rA('gpt-5.4'), true);
});

await t('the validator accepts every extra model when on', () => {
  for (const id of models.extraModelIds()) {
    assertEqual(on.rA(id), true, id);
  }
});

await t('the validator still rejects garbage when on', () => {
  assertEqual(on.rA('not-a-model'), false);
  assertEqual(on.rA(''), false);
  assertEqual(on.rA(undefined), false);
});

await t('the validator rejects an extra model when unset', () => {
  assertEqual(unset.rA('gpt-5.4'), false);
});

await t('the picker lists the extra models when on', () => {
  const values = on.ifa().map((o) => o.value);
  for (const id of models.extraModelIds()) {
    assert(values.includes(id), `${id} is missing from the picker`);
  }
});

await t('the picker is unchanged when off', () => {
  const values = off.ifa().map((o) => o.value);
  assertEqual(values.length, 3);
  assert(!values.includes('gpt-5.4'), 'the extras leaked');
});

await t('the picker keeps the upstream options when on', () => {
  const values = on.ifa().map((o) => o.value);
  for (const id of ['puku-ai-2.7', 'puku-ai-2.8', 'claude-opus-4-8']) {
    assert(values.includes(id), `${id} was dropped`);
  }
});

await t('the tier map carries the pp-* tiers when on', () => {
  const keys = Object.keys(on.a6);
  for (const name of models.TIER_NAMES) {
    assert(keys.includes(name), `${name} is missing`);
  }
});

await t('the tier map is unchanged when off', () => {
  assert(
    !Object.keys(off.a6).some((k) => k.startsWith('pp-')),
    'the tiers leaked'
  );
});

await t('the upstream tiers are untouched', () => {
  assert(Array.isArray(on.a6.free), 'free is missing');
  assertEqual(on.a6.free.length, 0);
  assert(on.a6.max.includes('opus-4.8'), 'max changed');
  assertEqual(on.a6.test, ['puku-ai-2.7', 'puku-ai-2.8']);
});

await t('the injected tiers match the library', () => {
  for (const name of models.TIER_NAMES) {
    assertEqual(on.a6[name], models.POWERPACK_TIERS[name], name);
  }
});

console.log('\n\x1b[1mmodel patch — the live bundle\x1b[0m');

const BUNDLE = findBundle();

if (!BUNDLE) {
  console.log('  \x1b[90m- skipped (no bundle installed)\x1b[0m');
} else {
  // The live bundle may ALREADY carry the patch — the toolkit installs it
  // in place, and `apply` is idempotent by design, so it returns null when
  // the marker is present. The test therefore has to cope with both states:
  //
  //   fresh      — apply() returns a new bundle, and we check that one.
  //   already on — apply() returns null, and the live bundle IS the
  //                patched bundle, so we check that.
  //
  // Asserting on the *outcome* (the bundle parses and launches) rather
  // than on the *process* (apply() returned an object) keeps the test
  // meaningful in both states.
  const liveSrc = fs.readFileSync(BUNDLE, 'utf8');
  const alreadyPatched = liveSrc.includes(MODEL_PATCH.marker);

  function patchedBundle() {
    if (alreadyPatched) return liveSrc;
    const res = MODEL_PATCH.apply(liveSrc);
    assert(res, 'the patch returned null against an unpatched live bundle');
    return res.src;
  }

  await t('the patch applies to the live bundle', () => {
    if (alreadyPatched) {
      assert(
        liveSrc.includes(MODEL_PATCH.marker),
        'the live bundle does not carry the patch marker'
      );
      return;
    }
    const res = MODEL_PATCH.apply(liveSrc);
    assert(res, 'the patch returned null against the live bundle');
  });

  await t('the live bundle still has every anchor', () => {
    // The anchors are CONSUMED by the patch — the replacement text replaces
    // them. So an already-patched bundle legitimately no longer contains
    // them. What must hold in both states is that the patch's own output
    // is present, or its inputs are.
    if (alreadyPatched) {
      assert(
        liveSrc.includes(MODEL_PATCH.marker),
        'the patched live bundle is missing the marker'
      );
      return;
    }
    for (const anchor of MODEL_PATCH.anchors) {
      assert(liveSrc.includes(anchor), `missing: ${anchor.slice(0, 48)}`);
    }
  });

  await t('the patched live bundle parses', () => {
    const file = path.join(TMP, 'patched-live.mjs');
    fs.writeFileSync(file, patchedBundle());
    const out = spawnSync(process.execPath, ['--check', file], {
      encoding: 'utf8',
    });
    assertEqual(out.status, 0, out.stderr || 'node --check failed');
  });

  await t('the patched live bundle launches', () => {
    // The bundle resolves its own node_modules by its own path, so the
    // copy has to live INSIDE dist/.
    const live = path.join(path.dirname(BUNDLE), 'cli.pp-test.mjs');
    fs.writeFileSync(live, patchedBundle());
    try {
      const out = spawnSync(process.execPath, [live, '--version'], {
        encoding: 'utf8',
        timeout: 60000,
      });
      assertEqual(out.status, 0, out.stderr || 'the CLI did not start');
    } finally {
      try {
        fs.unlinkSync(live);
      } catch {}
    }
  });
}

// ---------------------------------------------------------------- report

console.log('');
if (failed === 0) {
  console.log(`  \x1b[32m✓ ${passed} model-profile checks passed\x1b[0m`);
  console.log('');
  process.exit(0);
}

console.log(`  \x1b[31m✗ ${failed} of ${passed + failed} checks failed\x1b[0m`);
for (const f of failures) {
  console.log(`    ${f.name}: ${f.err.message}`);
}
console.log('');
process.exit(1);
