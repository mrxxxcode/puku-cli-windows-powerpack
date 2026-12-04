/**
 * test-sandbox-deps.mjs — the 70-sandbox-deps bundle patch.
 *
 * WHY THIS SUITE EXISTS
 * ---------------------
 * The `/sandbox` Dependencies panel renders a red line on a default Windows
 * install:
 *
 *     puku-win:  no puku-win path configured; set windows.srtWin.path
 *
 * ...even though the path IS configured in `settings.json` and the binary IS
 * present.
 *
 * The reason is upstream, and it is not a configuration error:
 *
 *   - The dependency check reads the RUNTIME-RESOLVED sandbox config (`Sr`).
 *   - `Sr` is only assigned inside the sandbox `initialize()` path.
 *   - On a box that has not been provisioned, `sandbox.enabled` is `false`
 *     (which is the CORRECT setting -- enabling it unprovisioned makes every
 *     Bash call fail with "Sandbox failed to initialize.").
 *   - So `Sr` is `undefined`, the resolver throws, and the panel reports a
 *     missing path that is not actually missing.
 *
 * The patch makes the Windows branch fall back to the PERSISTED settings.json.
 * The runtime config still wins when it exists.
 *
 * These tests extract the injected helper out of a patched bundle and run it
 * in a harness that mirrors the bundle's ESM environment, so they test the
 * code that actually ships.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PATCHER = path.join(REPO_ROOT, 'patch', 'patcher.mjs');
const PATCH_MODULE = path.join(REPO_ROOT, 'patch', 'patches', '70-sandbox-deps.mjs');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'puku-sandbox-deps-'));

let passed = 0;
let failed = 0;

function t(name, fn) {
  try {
    fn();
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
    throw new Error(`${msg || 'not equal'}\n  actual:   ${actual}\n  expected: ${expected}`);
  }
}

// --------------------------------------------------------------- the patch

const patchModule = await import(pathToFileURL(PATCH_MODULE).href);
const patch = patchModule.default;

// --------------------------------------------------- locating the real bundle

/**
 * Find the installed puku-cli bundle.
 *
 * Deliberately does NOT hardcode a home directory -- the repo-hygiene test
 * greps the test tree for absolute user paths. `npm root -g` is the
 * authoritative answer on every install layout.
 */
function findBundle() {
  const npm = spawnSync('npm', ['root', '-g'], { encoding: 'utf8', shell: true });
  if (npm.status === 0 && npm.stdout.trim()) {
    const candidate = path.join(
      npm.stdout.trim(),
      '@puku',
      'puku-cli',
      'dist',
      'cli.mjs',
    );
    if (fs.existsSync(candidate)) return candidate;
  }

  const home = process.env.USERPROFILE || process.env.HOME;
  if (home) {
    const candidate = path.join(
      home,
      'AppData',
      'Roaming',
      'npm',
      'node_modules',
      '@puku',
      'puku-cli',
      'dist',
      'cli.mjs',
    );
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

const REAL_BUNDLE = findBundle();

// A synthetic stand-in for the bundle, carrying the exact anchor the patch
// targets. Using a fixture rather than the 9.9 MB real bundle keeps the
// suite fast and independent of upstream's minifier output.
//
// The anchor bytes come from the patch module itself, so the fixture can
// never drift out of sync with the patch.
const SYNTHETIC_BUNDLE = [
  'var Sr=void 0;',
  'function M1(e){if(e?.path===void 0)throw new Error("no puku-win path configured");',
  'if(!existsSync(e.path))throw new Error("path does not exist");return{exe:e.path,prependArgs:[]}}',
  'function sgr(e){let t=[],n=[];let r=e.platform;',
  'if(r==="linux"){return{done:{errors:t,warnings:n}}}',
  patch.anchor,
  'return{done:{errors:t,warnings:n}}}',
  'export{sgr};',
].join('\n');

// ------------------------------------------------------- extracting the helper

/**
 * Pull the injected helper function out of patched source.
 *
 * Brace matching, not a text search for a literal terminator -- the helper
 * body contains nested blocks, so a naive search stops at the wrong place.
 */
function extractHelper(src) {
  const start = src.indexOf('function puku_powerpack_srtwin_config()');
  if (start < 0) return null;

  let depth = 0;
  let quote = null;
  let escaped = false;
  for (let i = start; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  return null;
}

/**
 * Build a harness that mirrors the bundle's ESM environment and run it.
 *
 * The bundle has no `require` -- it is ESM. The harness provides the same
 * `ut()` accessor the bundle uses (`function ut(){return Cps}`) so the
 * injected helper runs against the real `fs` module.
 */
async function runHelper(settingsDir) {
  const patched = patch.apply(SYNTHETIC_BUNDLE).src;
  const helperSrc = extractHelper(patched);
  if (!helperSrc) throw new Error('the helper was not found in the patched output');

  const harness = [
    "import { readFileSync, existsSync } from 'fs';",
    'const Cps = { readFileSync, existsSync };',
    'function ut(){return Cps}',
    'let Sr = undefined;', // runtime config absent -- the sandbox is disabled
    helperSrc,
    'globalThis.__out = puku_powerpack_srtwin_config();',
  ].join('\n');

  const file = path.join(settingsDir, `harness-${Math.abs(hash(harness))}.mjs`);
  fs.writeFileSync(file, harness);

  const prev = process.env.PUKU_CONFIG_DIR;
  process.env.PUKU_CONFIG_DIR = settingsDir;
  try {
    globalThis.__out = undefined;
    await import(pathToFileURL(file).href);
    return globalThis.__out;
  } finally {
    if (prev === undefined) delete process.env.PUKU_CONFIG_DIR;
    else process.env.PUKU_CONFIG_DIR = prev;
  }
}

function hash(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (h * 31 + s.charCodeAt(i)) | 0;
  }
  return h;
}

/** Write a settings.json into a fresh temp dir and return the dir. */
function makeSettingsDir(contents) {
  const dir = fs.mkdtempSync(path.join(TMP, 'cfg-'));
  if (contents !== undefined) {
    fs.writeFileSync(path.join(dir, 'settings.json'), contents);
  }
  return dir;
}

// -------------------------------------------------------------------- tests

console.log('\n  sandbox-dependencies patch\n');

t('the patch declares a marker and is not required', () => {
  assert(typeof patch.marker === 'string' && patch.marker.length > 0, 'no marker');
  assert(patch.required === false, 'the patch must be optional');
});

t('the patch applies to a bundle carrying the anchor', () => {
  const out = patch.apply(SYNTHETIC_BUNDLE);
  assert(out && typeof out.src === 'string', 'no output');
  assert(out.src.includes(patch.marker), 'the marker is missing from the output');
  assert(out.src.length > SYNTHETIC_BUNDLE.length, 'the bundle did not grow');
});

t('the patch is idempotent -- a second application is a no-op', () => {
  const once = patch.apply(SYNTHETIC_BUNDLE).src;
  const twice = patch.apply(once);
  assertEqual(twice, null, 'the second application should return null');
});

t('the anchor must be unique -- a duplicate is refused', () => {
  const doubled = SYNTHETIC_BUNDLE + '\n' + SYNTHETIC_BUNDLE;
  let threw = null;
  try {
    patch.apply(doubled);
  } catch (err) {
    threw = err;
  }
  assert(threw !== null, 'a duplicated anchor should have thrown');
  assert(threw.name === 'AnchorError', `expected AnchorError, got ${threw && threw.name}`);
});

t('the injected helper does NOT use require() -- the bundle is ESM', () => {
  const patched = patch.apply(SYNTHETIC_BUNDLE).src;
  const helperSrc = extractHelper(patched);
  assert(helperSrc, 'no helper found');
  assert(!helperSrc.includes('require('), 'the helper must not call require():\n' + helperSrc);
});

t('the patched output parses as valid JavaScript', () => {
  const patched = patch.apply(SYNTHETIC_BUNDLE).src;
  const file = path.join(TMP, 'patched.mjs');
  fs.writeFileSync(file, patched);
  const check = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  assert(check.status === 0, `node --check failed:\n${check.stderr}`);
});

t('the helper source is extractable from the patched output', () => {
  const patched = patch.apply(SYNTHETIC_BUNDLE).src;
  const helperSrc = extractHelper(patched);
  assert(helperSrc, 'the helper was not found');
  assert(helperSrc.startsWith('function puku_powerpack_srtwin_config()'), 'unexpected helper shape');
  assert(helperSrc.endsWith('}'), 'the helper was truncated');
});

console.log('  \x1b[90m(async cases run below)\x1b[0m');

let asyncPassed = 0;
let asyncFailed = 0;

async function ta(name, fn) {
  try {
    await fn();
    asyncPassed++;
    passed++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (err) {
    asyncFailed++;
    failed++;
    console.log(`  \x1b[31m✗\x1b[0m ${name}`);
    console.log(`      \x1b[90m${err.message}\x1b[0m`);
  }
}

await ta('the helper resolves the persisted path when the runtime config is absent', async () => {
  const dir = makeSettingsDir();
  const exe = path.join(dir, 'puku-win.exe');
  fs.writeFileSync(exe, 'stub');
  fs.writeFileSync(
    path.join(dir, 'settings.json'),
    JSON.stringify({
      sandbox: {
        enabled: false,
        windows: { srtWin: { path: exe } },
      },
    }),
  );

  const out = await runHelper(dir);
  assert(out, 'the helper returned nothing');
  assertEqual(out.path, exe, 'the wrong path was resolved');
});

await ta('a missing settings.json degrades to undefined, not a crash', async () => {
  const dir = makeSettingsDir();
  const out = await runHelper(dir);
  assertEqual(out, undefined, 'expected undefined');
});

await ta('a malformed settings.json degrades to undefined, not a crash', async () => {
  const dir = makeSettingsDir('{ this is not json');
  const out = await runHelper(dir);
  assertEqual(out, undefined, 'expected undefined');
});

await ta('a settings.json without sandbox.windows.srtWin degrades to undefined', async () => {
  const dir = makeSettingsDir(JSON.stringify({ sandbox: { enabled: false } }));
  const out = await runHelper(dir);
  assertEqual(out, undefined, 'expected undefined');
});

await ta('PUKU_CONFIG_DIR is honoured -- the helper does not assume ~/.puku-cli', async () => {
  const dir = makeSettingsDir();
  const exe = path.join(dir, 'elsewhere.exe');
  fs.writeFileSync(exe, 'stub');
  fs.writeFileSync(
    path.join(dir, 'settings.json'),
    JSON.stringify({ sandbox: { windows: { srtWin: { path: exe } } } }),
  );

  const out = await runHelper(dir);
  assert(out, 'the helper returned nothing');
  assertEqual(out.path, exe, 'the wrong path was resolved');
});

await ta('the resolved path satisfies the bundle\'s own M1() resolver', async () => {
  const dir = makeSettingsDir();
  const exe = path.join(dir, 'puku-win.exe');
  fs.writeFileSync(exe, 'stub');
  fs.writeFileSync(
    path.join(dir, 'settings.json'),
    JSON.stringify({ sandbox: { windows: { srtWin: { path: exe } } } }),
  );

  const cfg = await runHelper(dir);

  // M1() is the bundle's Windows resolver: it throws "no puku-win path
  // configured" when `path` is undefined. That is the exact red line the
  // panel used to show.
  let threw = null;
  try {
    if (cfg?.path === undefined) throw new Error('no puku-win path configured');
    if (!fs.existsSync(cfg.path)) throw new Error('path does not exist');
  } catch (err) {
    threw = err;
  }
  assert(threw === null, `M1() would still throw: ${threw && threw.message}`);
});

if (REAL_BUNDLE) {
  await ta('the real installed bundle is in one of the two known states', async () => {
    const src = fs.readFileSync(REAL_BUNDLE, 'utf8');
    const alreadyPatched = src.includes(patch.marker);
    if (alreadyPatched) {
      // Already applied -- the patch must be a no-op, and the helper must
      // be present with no require() in it.
      assertEqual(patch.apply(src), null, 'a re-apply should return null');
      assert(
        src.includes('function puku_powerpack_srtwin_config()'),
        'the marker is present but the helper is missing',
      );
      assert(
        !/function puku_powerpack_srtwin_config\(\)\{[\s\S]{0,400}require\(/.test(src),
        'the applied helper must not call require()',
      );
    } else {
      // Not applied yet -- the anchor must be present and the patch must
      // apply cleanly to the real 9.9 MB bundle.
      const out = patch.apply(src);
      assert(out, 'the patch did not apply to the real bundle');
      assert(out.src.includes(patch.marker), 'the marker is missing from the output');
    }
  });

  await ta('the real bundle, once patched, still parses', async () => {
    const src = fs.readFileSync(REAL_BUNDLE, 'utf8');
    const out = src.includes(patch.marker) ? { src } : patch.apply(src);
    const file = path.join(TMP, 'real-patched.mjs');
    fs.writeFileSync(file, out.src);
    const check = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    assert(check.status === 0, `node --check failed:\n${check.stderr}`);
  });
} else {
  console.log('  \x1b[90m(skipped the two real-bundle cases -- bundle not found)\x1b[0m');
}

console.log(
  failed === 0
    ? `\n  \x1b[32m${passed} passed, 0 failed\x1b[0m\n`
    : `\n  \x1b[31m${passed} passed, ${failed} failed\x1b[0m\n`,
);

try {
  fs.rmSync(TMP, { recursive: true, force: true });
} catch {
  /* ignore */
}

process.exit(failed === 0 ? 0 : 1);
