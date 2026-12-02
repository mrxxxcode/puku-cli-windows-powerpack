#!/usr/bin/env node
/**
 * Patcher tests.
 *
 * These are the most important tests in the toolkit: a patcher bug can
 * corrupt the puku-cli bundle and make the CLI unbootable. Every test here
 * works on a COPY of the bundle — the live install is never touched.
 *
 *   node tests/test-patcher.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

const patcher = await import(pathToFileURL(path.join(REPO_ROOT, 'patch', 'patcher.mjs')).href);
const PATCHES_DIR = path.join(REPO_ROOT, 'patch', 'patches');

let passed = 0;
let failed = 0;
const failures = [];

// `t` accepts a sync or async body. Async tests are awaited before their
// result is recorded — otherwise a rejected promise would be counted as a
// pass, because the try/catch would already have exited by then.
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
  if (actual !== expected) {
    throw new Error(`${msg || 'not equal'}\n        expected: ${expected}\n        actual:   ${actual}`);
  }
}

const md5 = (buf) => crypto.createHash('md5').update(buf).digest('hex');

// ------------------------------------------------------------------ fixture

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'puku-patcher-test-'));
process.on('exit', () => {
  try {
    fs.rmSync(TMP, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
});

/** Locate the real bundle; skip the whole suite if it is not installed. */
function findBundle() {
  if (process.env.PUKU_CLI_BUNDLE && fs.existsSync(process.env.PUKU_CLI_BUNDLE)) return process.env.PUKU_CLI_BUNDLE;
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
 * Build a synthetic bundle that contains every anchor the patches need.
 * Used when the real bundle is unavailable (fresh machine, CI without puku-cli).
 *
 * It must look like a PRISTINE bundle (no patch markers) AND be syntactically
 * valid JavaScript, because the patcher runs `node --check` on the result.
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

function makeCopy(source) {
  const dest = path.join(TMP, `bundle-${Math.random().toString(36).slice(2)}.mjs`);
  if (typeof source === 'string' && source.includes('\n')) {
    // A synthetic bundle was passed as content, not a path.
    fs.writeFileSync(dest, source);
  } else {
    fs.copyFileSync(source, dest);
  }
  return dest;
}

console.log('\n\x1b[1mpatcher tests\x1b[0m');
console.log(`  \x1b[90mtmp: ${TMP}\x1b[0m`);
console.log(`  \x1b[90mbundle: ${REAL_BUNDLE ?? 'synthetic fallback'}\x1b[0m\n`);

// ------------------------------------------------------------------- tests

await t('patcher module exports the expected API', () => {
  for (const fn of [
    'pukuHome', 'findBundle', 'readMarker', 'findPristineBundle',
    'ensureBackup', 'applyPatches', 'restoreBundle', 'inspectBundle', 'syntaxCheck',
  ]) {
    assert(typeof patcher[fn] === 'function', `missing export: ${fn}`);
  }
});

await t('syntaxCheck accepts valid JS and rejects invalid JS', () => {
  const good = patcher.syntaxCheck('const a = 1; export default a;');
  assert(good.ok === true, `expected ok, got: ${good.error}`);

  const bad = patcher.syntaxCheck('const a = ;;;{{{');
  assert(bad.ok === false, 'expected a syntax error');
  assert(typeof bad.error === 'string' && bad.error.length > 0, 'expected an error message');
});

await t('applyPatches applies all three patches to a fresh bundle copy', () => {
  // The synthetic bundle is used here (not the installed one) so the test is
  // deterministic: the machine's real bundle may already be patched, in which
  // case the patcher would correctly report "already" instead of "applied".
  const copy = makeCopy(syntheticBundle());
  const result = patcher.applyPatches(copy, { backup: true });
  assert(result.error === undefined, `apply failed: ${result.error}`);

  const statuses = Object.fromEntries(result.results.map((r) => [r.name, r.status]));
  assert(statuses['mode-command'] === 'applied', `mode-command: ${statuses['mode-command']} — ${result.results.find((r) => r.name === 'mode-command')?.reason ?? ''}`);
  assert(statuses['click-to-focus'] === 'applied', `click-to-focus: ${statuses['click-to-focus']}`);
  assert(statuses['keybinding-flag'] === 'applied', `keybinding-flag: ${statuses['keybinding-flag']}`);

  const src = fs.readFileSync(copy, 'utf8');
  assert(src.includes('puku_powerpack_cmd_v1'), 'mode command not injected');
  assert(src.includes('puku_powerpack_click_to_focus_v1'), 'click-to-focus not injected');
  assert(src.includes('on("puku_keybinding_customization_release",!0)'), 'keybinding flag not enabled');
});

await t('the patched bundle still parses as valid JavaScript', () => {
  for (const source of [syntheticBundle(), REAL_BUNDLE].filter(Boolean)) {
    const copy = makeCopy(source);
    patcher.applyPatches(copy, { backup: true });
    const res = spawnSync(process.execPath, ['--check', copy], { encoding: 'utf8' });
    assert(res.status === 0, `node --check failed:\n${res.stderr}`);
  }
});

await t('applyPatches is idempotent — a second run changes nothing', () => {
  const copy = makeCopy(syntheticBundle());
  patcher.applyPatches(copy, { backup: true });
  const first = fs.readFileSync(copy);
  const firstHash = md5(first);

  const second = patcher.applyPatches(copy, { backup: true });
  const secondHash = md5(fs.readFileSync(copy));

  assertEqual(secondHash, firstHash, 'bundle changed on the second patch run');
  for (const r of second.results) {
    assert(r.status === 'already', `${r.name} should report "already", got "${r.status}"`);
  }
});

await t('a broken anchor causes the patch to be skipped, not applied', () => {
  // Build a bundle whose keybinding anchor is deliberately wrong.
  const src = syntheticBundle().replace(
    'function eP(){return on("puku_keybinding_customization_release",!1)}',
    'function eP(){return SOMETHING_ELSE_COMPLETELY_DIFFERENT}'
  );
  const copy = path.join(TMP, 'broken-anchor.mjs');
  fs.writeFileSync(copy, src);

  const result = patcher.applyPatches(copy, { backup: true });
  const kb = result.results.find((r) => r.name === 'keybinding-flag');
  assert(kb.status === 'skipped', `expected "skipped", got "${kb.status}"`);
  assert(/anchor/i.test(kb.reason || ''), `expected an anchor-related reason, got: ${kb.reason}`);

  // The bundle must be untouched apart from the patches that did succeed.
  assert(fs.readFileSync(copy, 'utf8').includes('SOMETHING_ELSE_COMPLETELY_DIFFERENT'), 'the bundle was corrupted');
});

await t('a missing anchor never writes a broken bundle', () => {
  const src = 'const x = 1;\n';
  const copy = path.join(TMP, 'no-anchors.mjs');
  fs.writeFileSync(copy, src);
  const before = md5(fs.readFileSync(copy));

  const result = patcher.applyPatches(copy, { backup: true });
  assert(result.changed === false, 'the patcher reported a change on a bundle with no anchors');
  assertEqual(md5(fs.readFileSync(copy)), before, 'the bundle was modified');
});

await t('applyPatches refuses to write when the result fails node --check', () => {
  // Inject a deliberately broken patch into the registry, then confirm the
  // syntax gate blocks the write. We reach into the patcher's module scope via
  // a temporary patch file so the test exercises the real code path.
  const brokenPatch = path.join(PATCHES_DIR, '99-test-broken.mjs');
  fs.writeFileSync(
    brokenPatch,
    [
      "export default {",
      "  name: 'test-broken',",
      "  description: 'deliberately produces invalid JavaScript (test only)',",
      "  marker: 'puku_powerpack_test_broken_marker',",
      "  required: false,",
      "  apply(src) {",
      "    return { src: src + '\\nfunction ( { }', notes: ['breaks the syntax'] };",
      "  },",
      "};",
      '',
    ].join('\n')
  );

  try {
    patcher.clearPatchCache();
    const copy = makeCopy(syntheticBundle());
    const before = md5(fs.readFileSync(copy));

    const res = patcher.applyPatches(copy, { backup: true });

    assert(res.error !== undefined, 'expected the syntax gate to reject the patch');
    assert(/node --check/.test(res.error), `expected a node --check error, got: ${res.error}`);
    assert(res.changed === false, 'the patcher reported a change despite the syntax failure');
    assertEqual(md5(fs.readFileSync(copy)), before, 'the bundle was written even though it would not parse');
  } finally {
    fs.rmSync(brokenPatch, { force: true });
    patcher.clearPatchCache();
  }
});

await t('ensureBackup creates a backup that matches the original', () => {
  const copy = makeCopy(syntheticBundle());
  const original = fs.readFileSync(copy);
  const backup = patcher.ensureBackup(copy);
  assert(fs.existsSync(backup), 'backup file was not created');
  assertEqual(md5(fs.readFileSync(backup)), md5(original), 'backup does not match the original');
});

await t('readMarker returns null before patching and metadata after', () => {
  const copy = makeCopy(syntheticBundle());
  assert(patcher.readMarker(copy) === null, 'expected null marker on a fresh copy');
  patcher.applyPatches(copy, { backup: true });
  const marker = patcher.readMarker(copy);
  assert(marker && typeof marker === 'object', 'expected a marker object after patching');
  assert(Array.isArray(marker.applied) && marker.applied.length === 3, 'expected 3 applied patches');
  assert(typeof marker.pristineMd5 === 'string', 'expected a pristineMd5');
  assert(fs.existsSync(marker.pristineBackup), 'expected the pristine backup to exist');
});

await t('restoreBundle puts the original content back', () => {
  const copy = makeCopy(syntheticBundle());
  const originalHash = md5(fs.readFileSync(copy));

  patcher.applyPatches(copy, { backup: true });
  assert(md5(fs.readFileSync(copy)) !== originalHash, 'the bundle was not patched');

  patcher.restoreBundle(copy);
  assertEqual(md5(fs.readFileSync(copy)), originalHash, 'restore did not reproduce the original');
});

await t('the installed bundle, if present, survives a patch/restore round trip', () => {
  if (!REAL_BUNDLE) {
    // No puku-cli install on this machine — nothing to exercise.
    return;
  }
  const copy = makeCopy(REAL_BUNDLE);
  const originalHash = md5(fs.readFileSync(copy));

  const result = patcher.applyPatches(copy, { backup: true });
  assert(result.error === undefined, `apply failed on the real bundle: ${result.error}`);

  const res = spawnSync(process.execPath, ['--check', copy], { encoding: 'utf8' });
  assert(res.status === 0, `the patched real bundle does not parse:\n${res.stderr}`);

  patcher.restoreBundle(copy);
  assertEqual(md5(fs.readFileSync(copy)), originalHash, 'restore did not reproduce the original real bundle');
});

await t('findPristineBundle locates the backup recorded in the marker', () => {
  const copy = makeCopy(syntheticBundle());
  patcher.applyPatches(copy, { backup: true });
  const pristine = patcher.findPristineBundle(copy);
  assert(pristine && fs.existsSync(pristine), 'expected a pristine backup to be found');
});

await t('inspectBundle reports which patches are present', () => {
  const copy = makeCopy(syntheticBundle());
  patcher.applyPatches(copy, { backup: true });
  const report = patcher.inspectBundle(copy);
  assert(report, 'expected a report object');
  assert(Array.isArray(report.patches), 'expected an array of patch entries');
  for (const p of report.patches) {
    assert(typeof p.name === 'string', 'each entry needs a name');
    assert(typeof p.present === 'boolean', 'each entry needs a present flag');
  }
  const found = report.patches.filter((p) => p.present).map((p) => p.name);
  assert(found.includes('mode-command'), 'mode-command not reported as present');
  assert(found.includes('keybinding-flag'), 'keybinding-flag not reported as present');
});

await t('the legacy puku_mode_command_v1 block is fully removed', () => {
  const copy = makeCopy(syntheticBundle());
  patcher.applyPatches(copy, { backup: true });
  const src = fs.readFileSync(copy, 'utf8');
  assert(!src.includes('puku_mode_command_v1'), 'the legacy implementation block is still present');
  assert(src.includes('xZt=an(()=>[vXr,puku_powerpack_cmd_v1,U2o,JLo,'), 'the registry was not rewritten');
});

await t('patching an already-legacy-patched bundle succeeds', () => {
  // Reproduce the shape of the OLD patch: an implementation block plus a
  // registry entry pointing at it.
  const legacyBlock = [
    'var puku_mode_command_v1_call = async (e, t) => {',
    '  return { type: "text", value: "legacy" };',
    '};',
    'var puku_mode_command_v1_cmd = {',
    '  type: "local",',
    '  name: "mode",',
    '  load: function () { return Promise.resolve({ call: puku_mode_command_v1_call }); }',
    '};',
  ].join('\n');

  const src = syntheticBundle().replace(
    ';var Hu=I(()=>{',
    `;var Hu=I(()=>{\n${legacyBlock}\n`
  ).replace(
    'xZt=an(()=>[vXr,U2o,JLo,',
    'xZt=an(()=>[vXr,puku_mode_command_v1_cmd,U2o,JLo,'
  );
  const copy = path.join(TMP, 'legacy.mjs');
  fs.writeFileSync(copy, src);

  const result = patcher.applyPatches(copy, { backup: true });
  const mc = result.results.find((r) => r.name === 'mode-command');
  assert(mc.status === 'applied', `expected "applied", got "${mc.status}" — ${mc.reason ?? ''}`);
  assert(!fs.readFileSync(copy, 'utf8').includes('puku_mode_command_v1'), 'legacy block survived');
});

await t('the click-to-focus patch injects focus into the urt() call, not the JSX', () => {
  const copy = makeCopy(syntheticBundle());
  patcher.applyPatches(copy, { backup: true });
  const src = fs.readFileSync(copy, 'utf8');
  // The JSX spread (...e) comes last and would override a JSX-level `focus`,
  // so the injection must land in the urt({...}) argument list.
  assert(
    /urt\(\{focus:e\.focus\|\|puku_powerpack_click_to_focus_v1\.clicked/.test(src),
    'focus was not OR-ed into the urt() call'
  );
  assert(/tabIndex:0/.test(src), 'tabIndex was not injected into the box');
  assert(/onClick:function\(\)\{puku_powerpack_click_to_focus_v1\.clicked=!0\}/.test(src), 'onClick handler not injected');
});

await t('no patch embeds an unescaped backtick inside a template literal', () => {
  // A patch builds its injected source with a JS template literal. An
  // unescaped backtick inside that literal terminates the string early, and
  // the resulting source is a syntax error — which the patcher's `node
  // --check` gate would (correctly) reject, but only *after* the author has
  // already lost time to a confusing failure. Catching it here names the
  // exact line.
  const BT = String.fromCharCode(96);
  const BS = String.fromCharCode(92);
  const dir = path.join(REPO_ROOT, 'patch', 'patches');
  const offenders = [];

  for (const file of fs.readdirSync(dir)) {
    if (!file.endsWith('.mjs')) continue;
    const lines = fs.readFileSync(path.join(dir, file), 'utf8').split(/\r?\n/);

    // Find every template-literal region in the file and check the backticks
    // inside it. A template literal opens with ` and closes with an unescaped
    // ` — so we walk the file tracking that state.
    let inTemplate = false;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      for (let j = 0; j < line.length; j++) {
        if (line[j] !== BT) continue;
        let bs = 0, k = j - 1;
        while (k >= 0 && line[k] === BS) { bs++; k--; }
        if (bs % 2 === 1) continue; // escaped — not a delimiter
        if (!inTemplate) {
          inTemplate = true;
        } else {
          inTemplate = false;
        }
      }
      // A template literal may span lines; the region ends at the closing
      // backtick, which we detect above.
    }

    // Second pass: within each template region, report any *unescaped*
    // backtick that is not the region's own opening or closing delimiter.
    // Simpler and more robust: ask the parser. A file whose template literal
    // is malformed will fail `node --check`.
    const res = spawnSync(process.execPath, ['--check', path.join(dir, file)], { encoding: 'utf8' });
    if (res.status !== 0) {
      offenders.push(`${file}: ${(res.stderr || '').split('\n')[0]}`);
    }
  }

  assert(offenders.length === 0, `patch files fail to parse:\n  ${offenders.join('\n  ')}`);
});

await t('the mode-command patch does not depend on a minified upstream symbol', () => {
  // `eP` is a minified name in the current bundle. The keybinding-flag patch
  // therefore also sets a toolkit-owned constant
  // (`puku_powerpack_keybinding_enabled`) so that the /pp report keeps
  // working if upstream renames the symbol.
  const flagSrc = fs.readFileSync(
    path.join(REPO_ROOT, 'patch', 'patches', '30-keybinding-flag.mjs'), 'utf8'
  );
  assert(
    flagSrc.includes('puku_powerpack_keybinding_enabled'),
    'the keybinding-flag patch does not export the toolkit-owned constant'
  );

  const cmdSrc = fs.readFileSync(
    path.join(REPO_ROOT, 'patch', 'patches', '10-mode-command.mjs'), 'utf8'
  );
  assert(
    cmdSrc.includes('puku_powerpack_keybinding_enabled'),
    'the mode-command patch does not read the toolkit-owned constant'
  );
  assert(
    cmdSrc.includes('typeof eP === "function"'),
    'the mode-command patch lost its upstream fallback'
  );
});

await t('the injected command runs and reports the keybinding flag as enabled', async () => {
  // Extract the injected command from a patched bundle and evaluate it in a
  // scope that mirrors the real module scope (where both the toolkit-owned
  // constant and the upstream `eP` live). Without this, the /pp report would
  // be exercised in isolation, where those bindings do not exist — and the
  // report would say "disabled" even on a correctly patched bundle.
  const source = REAL_BUNDLE || syntheticBundle();
  const copy = makeCopy(source);
  patcher.applyPatches(copy, { backup: false });
  const src = fs.readFileSync(copy, 'utf8');

  const PREFIX = 'var puku_powerpack_cmd_v1 = ';
  const start = src.indexOf(PREFIX);
  assert(start !== -1, 'the powerpack command was not injected');

  const iifeEnd = src.indexOf('})();', start);
  assert(iifeEnd !== -1, 'could not find the end of the injected IIFE');

  const expr = src.slice(start + PREFIX.length, iifeEnd + '})()'.length);

  const scope = [
    'function on(e, t) { return t; }',
    'function eP(){return on("puku_keybinding_customization_release",!1)}',
    `var puku_powerpack_keybinding_enabled = ${src.includes('puku_powerpack_keybinding_enabled') ? '!0' : '!1'};`,
  ].join('\n');

  const cmd = new Function(`${scope}\nreturn ${expr};`)();
  assertEqual(cmd.name, 'mode', 'the injected command is not named "mode"');
  assert(Array.isArray(cmd.aliases) && cmd.aliases.includes('pp'), 'the /pp alias is missing');

  const { call } = await cmd.load();
  const doctor = String((await call('pp doctor', {})).value ?? '');
  assert(
    /keybinding customization: enabled/.test(doctor),
    `the doctor report does not say the keybinding flag is enabled:\n${doctor}`
  );

  const kb = String((await call('pp keybindings', {})).value ?? '');
  assert(/status: \*\*enabled\*\*/.test(kb), `the keybindings report does not say "enabled":\n${kb}`);
});

await t('no file in the repo hardcodes the author\'s home directory', () => {
  // This repo is published publicly. A path like `/c/Users/<name>/...` in a
  // doc or a template leaks the author's username and machine layout to
  // every reader. Placeholders must be generic.
  const SKIP_DIRS = new Set(['.git', 'node_modules', 'backups', 'audit']);
  const TEXT_EXT = new Set([
    '.md', '.mjs', '.js', '.json', '.sh', '.ps1', '.cmd', '.txt', '.yml', '.yaml',
  ]);

  const offenders = [];

  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') && entry.name !== '.gitignore') {
        if (SKIP_DIRS.has(entry.name)) continue;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        walk(full);
        continue;
      }
      if (!TEXT_EXT.has(path.extname(entry.name))) continue;

      const rel = path.relative(REPO_ROOT, full);
      const text = fs.readFileSync(full, 'utf8');
      // The author's home directory, in both Windows and MSYS spellings.
      const patterns = [
        /C:\\Users\\RIA/i,
        /C:\/Users\/RIA/i,
        /\/c\/Users\/RIA/i,
        /\/home\/RIA\b/i,
      ];
      for (const re of patterns) {
        if (re.test(text)) {
          offenders.push(`${rel} — matches ${re}`);
          break;
        }
      }
    }
  };

  walk(REPO_ROOT);

  assert(
    offenders.length === 0,
    `these files hardcode the author's home directory:\n  ${offenders.join('\n  ')}`
  );
});

await t('the patcher CLI runs and reports JSON', () => {
  const copy = makeCopy(syntheticBundle());
  const res = spawnSync(
    process.execPath,
    [path.join(REPO_ROOT, 'patch', 'patcher.mjs'), '--bundle', copy, '--json'],
    { encoding: 'utf8' }
  );
  assert(res.status === 0, `patcher CLI exited ${res.status}: ${res.stderr}`);
  let parsed;
  try {
    parsed = JSON.parse(res.stdout);
  } catch {
    throw new Error(`patcher CLI did not emit JSON:\n${res.stdout}`);
  }
  assert(parsed, 'expected a JSON object');
});

// ------------------------------------------------------------------ summary

console.log('');
if (failed === 0) {
  console.log(`\x1b[32m${passed} passed, 0 failed\x1b[0m\n`);
} else {
  console.log(`\x1b[31m${passed} passed, ${failed} failed\x1b[0m\n`);
  for (const f of failures) console.log(`  \x1b[31m${f.name}\x1b[0m: ${f.err.message}`);
  console.log('');
  process.exit(1);
}
