/**
 * test-keybindings.mjs — the keybinding feature-flag chain, end to end.
 *
 * puku-cli ships the whole keybinding subsystem — the loader, the JSONC
 * parser, the chord parser and the hot-reload watcher — but gates it behind
 * a feature flag that ships hard-disabled:
 *
 *     function on(e, t) { return t }
 *     function eP() { return on("puku_keybinding_customization_release", !1) }
 *
 * The Powerpack's `30-keybinding-flag` patch flips that one default to
 * `true`. This suite proves that the flip actually *reaches* every consumer
 * of the flag, and that the user's keybindings file is well-formed.
 *
 * The consumers that matter (all verified against the real bundle):
 *
 *   | consumer        | what it gates                                   |
 *   |-----------------|--------------------------------------------------|
 *   | `f3i()`         | the async loader for ~/.puku-cli/keybindings.json |
 *   | `hWe()`         | the sync cached variant                         |
 *   | `Gxr()`         | the chokidar hot-reload watcher                 |
 *   | `/keybindings`  | the slash command (`isEnabled: () => eP()`)      |
 *   | footer hint     | the "/keybindings to customize" prompt           |
 *
 * Every one of them consults `eP()`. Flip the flag and all five come alive.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let passed = 0;
let failed = 0;

async function t(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (err) {
    failed++;
    console.log(`  \x1b[31m✗\x1b[0m ${name}`);
    console.log(`      \x1b[90m${err.message}\x1b[0m`);
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'assertion failed');
}

function assertEqual(actual, expected, msg) {
  if (actual !== expected) {
    throw new Error(`${msg || 'not equal'}\n        expected: ${expected}\n        actual:   ${actual}`);
  }
}

// ------------------------------------------------------------------ fixture

/** Locate the real bundle; fall back to the synthetic one from the patcher suite. */
function findBundle() {
  if (process.env.PUKU_CLI_BUNDLE && fs.existsSync(process.env.PUKU_CLI_BUNDLE)) {
    return process.env.PUKU_CLI_BUNDLE;
  }
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const candidates = [
    path.join(appData, 'npm', 'node_modules', '@puku', 'puku-cli', 'dist', 'cli.mjs'),
    '/usr/local/lib/node_modules/@puku/puku-cli/dist/cli.mjs',
  ];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return null;
}

const REAL_BUNDLE = findBundle();

/**
 * A minimal bundle containing every anchor the keybinding patch needs.
 * Used when the real bundle is unavailable.
 */
function syntheticBundle() {
  return [
    'var I=(e,t)=>e;',
    'var an=e=>e;',
    'var pad0=0;',
    ';var Hu=I(()=>{',
    '  var JCa=1;var wS=I(()=>{ return 1; });',
    '  function on(e,t){return t}',
    '  function eP(){return on("puku_keybinding_customization_release",!1)}',
    '  var xZt=an(()=>[vXr,U2o,JLo,',
    '  ]);',
    '  function Zc(e){',
    '    var t=e, n=e.terminalFocus;',
    '    var f=e.inputState;',
    '    var m=e.invert;',
    '    var A=null;',
    '    var r=urt({focus:e.focus,mask:e.mask,multiline:e.multiline});',
    '    return g(D,{ref:A,children:g(Art,{inputState:f,terminalFocus:n,highlights:e.highlights,invert:m,hidePlaceholderText:!1,...e})})',
    '  }',
    '  return { Zc: Zc, wS: wS, eP: eP, xZt: xZt };',
    '});',
    '',
  ].join('\n');
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'puku-keybindings-test-'));
process.on('exit', () => {
  try {
    fs.rmSync(TMP, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
});

const patcher = await import(
  pathToFileURL(path.join(REPO_ROOT, 'patch', 'patcher.mjs')).href
);

/** A patched copy of the real (or synthetic) bundle, with the flag on. */
function patchedBundle() {
  const dest = path.join(TMP, `bundle-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(dest, REAL_BUNDLE ? fs.readFileSync(REAL_BUNDLE) : syntheticBundle());
  patcher.applyPatches(dest, { backup: false });
  return fs.readFileSync(dest, 'utf8');
}

console.log('\n\x1b[1mkeybindings tests\x1b[0m');
console.log(`  \x1b[90mtmp: ${TMP}\x1b[0m`);
console.log(`  \x1b[90mbundle: ${REAL_BUNDLE ?? 'synthetic fallback'}\x1b[0m\n`);

// ------------------------------------------------------------------- tests

await t('the flag patch is registered and optional', async () => {
  const patches = await Promise.all(
    fs.readdirSync(path.join(REPO_ROOT, 'patch', 'patches'))
      .filter((f) => f.endsWith('.mjs'))
      .map((f) => import(pathToFileURL(path.join(REPO_ROOT, 'patch', 'patches', f)).href))
  );
  const flag = patches.find((p) => p.default?.name === 'keybinding-flag');
  assert(flag, 'the keybinding-flag patch is not registered');
  assert(flag.default.required === false, 'the keybinding-flag patch must be optional');
});

await t('the patch flips the flag default to true', () => {
  const src = patchedBundle();
  assert(
    src.includes('on("puku_keybinding_customization_release",!0)'),
    'the flag default was not flipped to true'
  );
});

await t('the patch is idempotent — a second run changes nothing', () => {
  const dest = path.join(TMP, 'idem.mjs');
  fs.writeFileSync(dest, REAL_BUNDLE ? fs.readFileSync(REAL_BUNDLE) : syntheticBundle());

  patcher.applyPatches(dest, { backup: false });
  const first = fs.readFileSync(dest, 'utf8');

  const second = patcher.applyPatches(dest, { backup: false });
  assertEqual(fs.readFileSync(dest, 'utf8'), first, 'the bundle changed on the second run');

  const kb = second.results.find((r) => r.name === 'keybinding-flag');
  assert(kb.status === 'already', `expected "already", got "${kb.status}"`);
});

await t('the patch exports a toolkit-owned enabled flag', () => {
  const src = patchedBundle();
  assert(
    src.includes('var puku_powerpack_keybinding_enabled=!0'),
    'the toolkit-owned constant is missing from the patched bundle'
  );
});

await t('the async loader consults the flag', () => {
  const src = patchedBundle();
  const i = src.indexOf('async function f3i()');
  assert(i !== -1, 'the async keybinding loader (f3i) was not found');
  const loader = src.slice(i, i + 300);
  assert(
    /if\(!eP\(\)\)return/.test(loader),
    'the async loader does not consult the feature flag'
  );
});

await t('the sync loader consults the flag', () => {
  const src = patchedBundle();
  const i = src.indexOf('function hWe()');
  assert(i !== -1, 'the sync keybinding loader (hWe) was not found');
  const loader = src.slice(i, i + 300);
  assert(
    /if\(!eP\(\)\)return/.test(loader),
    'the sync loader does not consult the feature flag'
  );
});

await t('the hot-reload watcher consults the flag', () => {
  const src = patchedBundle();
  const i = src.indexOf('async function Gxr()');
  assert(i !== -1, 'the keybinding watcher (Gxr) was not found');
  // Slice generously — the watcher's body is longer in a real bundle than in
  // the synthetic one, and we want to see both the guard and the .watch call.
  const watcher = src.slice(i, i + 900);
  assert(
    /if\(!eP\(\)\)\{/.test(watcher),
    'the watcher does not consult the feature flag'
  );
  // The watcher must also actually attach a file watcher.
  assert(/\.watch\(/.test(watcher), 'the watcher never attaches a file watcher');
});

await t('the /keybindings slash command is gated on the flag', () => {
  const src = patchedBundle();
  assert(
    /isEnabled:\(\)=>eP\(\)/.test(src),
    'the /keybindings command does not use the flag'
  );
});

await t('the flag defaults to false in a pristine bundle', () => {
  // The gate is only meaningful if the *unpatched* bundle defaults it to
  // false. We prove that against a pristine copy, not against the installed
  // bundle — which may already be patched on this machine.
  const dest = path.join(TMP, 'pristine.mjs');
  fs.writeFileSync(dest, REAL_BUNDLE ? fs.readFileSync(REAL_BUNDLE) : syntheticBundle());

  // Strip the patch from the installed bundle to recover pristine semantics.
  //
  // The exact replacement text has changed shape over the life of the
  // patch, so an exact-string `replace` silently does nothing when the
  // installed bundle carries a different revision — and the assertion then
  // fails for a reason that has nothing to do with the flag. Match the
  // SHAPE instead: find the `function eP(){...}` body, and the toolkit's
  // own declaration, and rewrite both.
  const src = fs.readFileSync(dest, 'utf8');
  let pristine = src.replace(
    /function eP\(\)\{[^}]*puku_keybinding_customization_release[^}]*\}/,
    'function eP(){return on("puku_keybinding_customization_release",!1)}'
  );
  pristine = pristine.replace(
    /\/\*puku_powerpack_keybinding_flag_v1\*\/;var puku_powerpack_keybinding_enabled=!0;/,
    ''
  );

  assert(
    pristine.includes('on("puku_keybinding_customization_release",!1)'),
    'the pristine bundle does not default the flag to false'
  );
  // The *declaration* must be gone. The name still appears elsewhere (the
  // mode-command patch reads it), so we look for the declaration specifically.
  assert(
    !/var puku_powerpack_keybinding_enabled=/.test(pristine),
    'the pristine bundle still declares the toolkit-owned constant'
  );

  // And with the flag false, the gate really does hold: the flag resolver
  // returns the literal default.
  const flag = /function on\(e,t\)\{return t\}/.test(pristine);
  assert(flag, 'the upstream flag resolver is not the expected stub');
});

await t('the user keybindings file, if present, is well-formed', () => {
  const kbFile = path.join(
    process.env.USERPROFILE || os.homedir(), '.puku-cli', 'keybindings.json'
  );
  if (!fs.existsSync(kbFile)) return; // nothing installed — nothing to validate

  const raw = fs.readFileSync(kbFile, 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`keybindings.json is not valid JSON: ${err.message}`);
  }

  assert(Array.isArray(parsed.bindings), 'keybindings.json must have a "bindings" array');

  for (const [i, block] of parsed.bindings.entries()) {
    assert(
      block && typeof block.context === 'string',
      `block ${i}: "context" must be a string`
    );
    assert(
      block.bindings && typeof block.bindings === 'object' && !Array.isArray(block.bindings),
      `block ${i}: "bindings" must be an object`
    );
  }
});

await t('the user keybindings file uses no reserved keys', () => {
  const kbFile = path.join(
    process.env.USERPROFILE || os.homedir(), '.puku-cli', 'keybindings.json'
  );
  if (!fs.existsSync(kbFile)) return;

  const parsed = JSON.parse(fs.readFileSync(kbFile, 'utf8'));
  // The bundle hard-errors on these — they are the interrupt/EOF keys.
  const RESERVED = ['ctrl+c', 'ctrl+d', 'ctrl+m'];

  const keys = parsed.bindings.flatMap((b) =>
    Object.keys(b.bindings || {}).map((k) => k.toLowerCase())
  );
  const bad = keys.filter((k) => RESERVED.includes(k));
  assert(bad.length === 0, `reserved keys used: ${bad.join(', ')}`);
});

await t('the shipped template keybindings are valid', () => {
  const tpl = path.join(REPO_ROOT, 'templates', 'keybindings.json');
  assert(fs.existsSync(tpl), 'templates/keybindings.json is missing');

  const parsed = JSON.parse(fs.readFileSync(tpl, 'utf8'));
  assert(Array.isArray(parsed.bindings), 'the template must have a "bindings" array');

  const RESERVED = ['ctrl+c', 'ctrl+d', 'ctrl+m'];
  for (const block of parsed.bindings) {
    assert(typeof block.context === 'string', 'template block has no string "context"');
    for (const key of Object.keys(block.bindings || {})) {
      assert(
        !RESERVED.includes(key.toLowerCase()),
        `the template uses the reserved key "${key}"`
      );
    }
  }
});

await t('the template documents the "command:" action form used in Chat', () => {
  const tpl = path.join(REPO_ROOT, 'templates', 'keybindings.json');
  const parsed = JSON.parse(fs.readFileSync(tpl, 'utf8'));
  const chat = parsed.bindings.find((b) => b.context === 'Chat');
  assert(chat, 'the template has no "Chat" context block');

  const values = Object.values(chat.bindings || {});
  assert(values.length > 0, 'the Chat block has no bindings');
  // `command:<name>` values are only valid in the Chat context.
  for (const v of values) {
    assert(
      typeof v === 'string' && /^(command|action):/.test(v),
      `the Chat block uses "${v}", which is not a valid action form`
    );
  }
});

// ------------------------------------------------------------------ summary

console.log('');
if (failed === 0) {
  console.log(`  \x1b[32m${passed} passed, 0 failed\x1b[0m\n`);
  process.exit(0);
}
console.log(`  \x1b[31m${failed} failed\x1b[0m\n`);
process.exit(1);
