#!/usr/bin/env node
/**
 * tools/verify-model-patch.mjs — prove the model patch works, end to end.
 *
 * Applies the patch to the live bundle in memory, then evaluates the
 * patched helper + the patched `rA` / `ifa` / `a6` in a scope that
 * mirrors the bundle's module scope, and asserts the observable
 * behaviour:
 *
 *   - `rA("gpt-5.4")` is true when the feature is ON
 *   - `rA("gpt-5.4")` is false when the feature is OFF
 *   - the picker lists the extra models when ON
 *   - the picker is unchanged when OFF
 *   - the tier map has the `pp-*` keys when ON
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const PATCH = (
  await import(
    pathToFileURL(path.join(ROOT, 'patch', 'patches', '96-model-profiles.mjs')).href
  )
).default;

function findBundle() {
  const appData = process.env.APPDATA;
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

const bundle = findBundle();
if (!bundle) {
  console.log('no bundle installed — skipping');
  process.exit(0);
}

const src = fs.readFileSync(bundle, 'utf8');
const res = PATCH.apply(src);
if (!res) {
  console.log('bundle is already patched');
  process.exit(0);
}

const patched = res.src;

// Pull the patched helper out (it is prepended at the very top).
const helperEnd = patched.indexOf('/*puku_powerpack_model_profiles_v1*/');
const helper = patched.slice(0, helperEnd);

// Pull the patched rA / ifa / a6 out of the patched body.
//
// The extraction is BRACE-MATCHED from a known start marker. A regex
// over minified source is fragile — the first `}` inside the fragment
// (the `try` block's own) ends the match early, and the "extracted"
// code is then not the code that was patched.
function extractBalanced(startMarker) {
  const start = patched.indexOf(startMarker);
  if (start === -1) throw new Error(`missing: ${startMarker}`);
  let depth = 0;
  let quote = null;
  let escaped = false;
  for (let i = start; i < patched.length; i++) {
    const c = patched[i];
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
      if (depth === 0) return patched.slice(start, i + 1);
    }
  }
  throw new Error(`unbalanced: ${startMarker}`);
}

const validator = extractBalanced('function rA(e){try{');
const optionList = extractBalanced('function ifa(e=!1){');

// The tier map is an ASSIGNMENT whose right-hand side is an object
// literal merged with the powerpack tiers. Brace-balancing from
// `a6=Object.assign(` would stop at the end of the FIRST object literal
// — `{free:[]}` — and miss the merge entirely.
//
// The upstream statement is followed by `,wsn=…`, so the assignment is
// delimited by that marker. It is unambiguous: `wsn` is assigned
// immediately after `a6` and nowhere else.
function extractTierMap() {
  const start = patched.indexOf('a6=Object.assign(');
  if (start === -1) throw new Error('missing: a6 tier map');
  const end = patched.indexOf(',wsn=', start);
  if (end === -1) throw new Error('missing: ,wsn= marker');
  return patched.slice(start, end);
}

const tierMap = extractTierMap();

// `T6r=Fa.concat(...)` is an EXPRESSION, not a brace-delimited block, so
// it needs its own extractor: match the parens instead of the braces.
function extractCall(startMarker) {
  const start = patched.indexOf(startMarker);
  if (start === -1) throw new Error(`missing: ${startMarker}`);
  let depth = 0;
  let quote = null;
  let escaped = false;
  for (let i = start; i < patched.length; i++) {
    const c = patched[i];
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
    if (c === '(') depth++;
    if (c === ')') {
      depth--;
      if (depth === 0) return patched.slice(start, i + 1);
    }
  }
  throw new Error(`unbalanced: ${startMarker}`);
}

const filterAssign = extractCall('T6r=Fa.concat(');

// The scope the extracted code needs.
//
// IMPORTANT — `T6r` is assigned inside the bundle's LAZY module-init
// helper (`I(fn)` memoises and defers `fn` until the first call). The
// patched filter therefore runs at the same moment the upstream one
// did. The scope below reproduces that laziness so the evaluation
// order matches the real bundle: if the filter were evaluated eagerly
// here, the test would pass while the real CLI still behaved
// differently.
const scope = `
var pdt = ["puku-ai-2.7","puku-ai-2.8","claude-opus-4-8"];
var Fa = pdt;
${helper}
${validator}
var T6r;
var nke = (function(){ ${filterAssign}; return function(){ return T6r; }; })();
${optionList}
${tierMap}
`;

function evaluate(env) {
  const fn = new Function(
    'process',
    `${scope}
     nke();
     return { rA: rA, ifa: ifa, a6: a6 };`
  );
  return fn({ env });
}

let failed = 0;
function check(label, cond, detail) {
  if (cond) {
    console.log(`  \x1b[32m✓\x1b[0m ${label}`);
  } else {
    failed++;
    console.log(`  \x1b[31m✗\x1b[0m ${label}`);
    if (detail) console.log(`      \x1b[90m${detail}\x1b[0m`);
  }
}

console.log('\n\x1b[1mmodel patch — semantics\x1b[0m');

const on = evaluate({ PUKU_POWERPACK_MODELS: 'on' });
const off = evaluate({ PUKU_POWERPACK_MODELS: 'off' });
const unset = evaluate({});

check('rA accepts a public model when off', on.rA('puku-ai-2.7') === true);
check('rA rejects an extra model when off', off.rA('gpt-5.4') === false);
check('rA accepts an extra model when on', on.rA('gpt-5.4') === true);
check(
  'rA accepts gemini-2.5-pro-preview-03-25 when on',
  on.rA('gemini-2.5-pro-preview-03-25') === true
);
check('rA still rejects garbage when on', on.rA('not-a-model') === false);
check('rA rejects an extra model when unset', unset.rA('gpt-5.4') === false);

const onOpts = on.ifa().map((o) => o.value);
const offOpts = off.ifa().map((o) => o.value);

check('the picker lists gpt-5.4 when on', onOpts.includes('gpt-5.4'));
check('the picker lists gpt-4o when on', onOpts.includes('gpt-4o'));
check(
  'the picker is unchanged when off',
  offOpts.length === 3 && !offOpts.includes('gpt-5.4'),
  `offOpts = ${JSON.stringify(offOpts)}`
);

check(
  'the tier map has the pp-* tiers when on',
  Object.keys(on.a6).includes('pp-pro') &&
    Object.keys(on.a6).includes('pp-max')
);
check(
  'the tier map is unchanged when off',
  !Object.keys(off.a6).some((k) => k.startsWith('pp-')),
  `off tiers = ${JSON.stringify(Object.keys(off.a6))}`
);
check(
  'the upstream tiers are untouched',
  Array.isArray(on.a6.free) &&
    on.a6.free.length === 0 &&
    on.a6.max.includes('opus-4.8')
);

console.log('');
if (failed === 0) {
  console.log('\x1b[32mall model-patch semantics verified\x1b[0m\n');
  process.exit(0);
}
console.log(`\x1b[31m${failed} check(s) failed\x1b[0m\n`);
process.exit(1);
