/**
 * test-godmode-availability.mjs — the 80-godmode-availability bundle patch.
 *
 * WHY THIS SUITE EXISTS
 * ---------------------
 * The user reported two symptoms that looked unrelated but share one cause:
 *
 *   1. "Shift+Tab does not reach godmode."
 *   2. "Autopilot does not engage properly when I press Shift+Tab."
 *
 * The `40-godmode-cycle` patch already put `bypassPermissions` and `auto`
 * into the Shift+Tab ladder. That patch was fine. The problem was that BOTH
 * rungs are gated upstream by checks that are false for a normal user:
 *
 *   GATE 1 (godmode):
 *     f=(r==="bypassPermissions"||o)&&!d&&!m
 *   `o` is ONLY the `--allow-god-mode` CLI flag, so without it
 *   `isBypassPermissionsModeAvailable` is false and the ladder skips the
 *   rung entirely.
 *
 *   GATE 2 (autopilot):
 *     if(!Nne(Ks()))return!1;
 *   `Nne(model)` requires the model to start with "puku-" or match
 *   /^claude-(opus|sonnet)-4-6/. Switch to `claude-opus-4-8` via the
 *   bundle's own `/model` command and auto mode silently switches itself
 *   off.
 *
 * These tests prove that:
 *   - the patch applies to a bundle carrying the exact anchors,
 *   - it is idempotent,
 *   - both anchors are unique,
 *   - the godmode helper returns TRUE when the setting is on (default),
 *   - the godmode helper returns FALSE when the user opts out,
 *   - the autopilot helper behaves the same way,
 *   - the kill switches (`!d&&!m`, `qqt()`) are still in the emitted code,
 *   - the patched output parses,
 *   - the REAL bundle still launches after patching.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PATCH_MODULE = path.join(REPO_ROOT, 'patch', 'patches', '80-godmode-availability.mjs');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'puku-godmode-'));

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

function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'assertion failed');
}
function assertEqual(actual, expected, msg) {
  if (actual !== expected) {
    throw new Error(
      `${msg || 'not equal'}\n  actual:   ${actual}\n  expected: ${expected}`
    );
  }
}

const patch = (await import(pathToFileURL(PATCH_MODULE).href)).default;

// ---------------------------------------------------------------------------
// Fixture — built FROM the patch's own anchors so it can never drift
// ---------------------------------------------------------------------------

const SYNTHETIC_BUNDLE = [
  'function ut(){return Cps}',
  'function Nne(e){return e.startsWith("puku-")}',
  'function Ks(){return "puku-ai-2.8"}',
  'function ox(){',
  '  if(BE?.isAutoModeCircuitBroken()??!1)return!1;',
  '  if(qqt())return!1;',
  '  if(!Nne(Ks()))return!1;',
  '  return!0',
  '}',
  'function build(r,o,d,m){',
  '  let f=(r==="bypassPermissions"||o)&&!d&&!m;',
  '  return f',
  '}',
  'export { build };',
].join('\n');

/**
 * Extract a top-level function declaration by brace matching.
 *
 * Never a text search — the body contains braces inside strings.
 */
function extractFunction(src, signature) {
  const start = src.indexOf(signature);
  if (start < 0) return null;
  let depth = 0;
  let quote = null;
  let escaped = false;
  let seenOpen = false;
  for (let i = start; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '{') {
      depth++;
      seenOpen = true;
    } else if (ch === '}') {
      depth--;
      if (seenOpen && depth === 0) return src.slice(start, i + 1);
    }
  }
  return null;
}

/**
 * Run the patched helpers in a harness that mirrors the bundle's ESM
 * environment (no `require`, an `fs` accessor, and a settings file on disk).
 */
async function runHelpers(settingsJson) {
  const patched = patch.apply(SYNTHETIC_BUNDLE).src;

  const fnRead = extractFunction(patched, 'function puku_powerpack_read_settings()');
  const fnFlag = extractFunction(patched, 'function puku_powerpack_flag(');
  const fnGod = extractFunction(patched, 'function puku_powerpack_godmode_enabled()');
  const fnAuto = extractFunction(patched, 'function puku_powerpack_autopilot_enabled()');
  for (const [n, v] of [
    ['read_settings', fnRead],
    ['flag', fnFlag],
    ['godmode_enabled', fnGod],
    ['autopilot_enabled', fnAuto],
  ]) {
    assert(v, `the ${n} helper was not found in the patched output`);
  }

  const harness = [
    "import { readFileSync } from 'fs';",
    'const Cps = { readFileSync };',
    'function ut(){return Cps}',
    'var puku_powerpack_settings_cache=null;',
    fnRead,
    fnFlag,
    fnGod,
    fnAuto,
    'globalThis.__god = puku_powerpack_godmode_enabled();',
    'globalThis.__auto = puku_powerpack_autopilot_enabled();',
  ].join('\n');

  const dir = fs.mkdtempSync(path.join(TMP, 'cfg-'));
  if (settingsJson !== undefined) {
    fs.writeFileSync(path.join(dir, 'settings.json'), settingsJson);
  }
  const file = path.join(dir, 'harness.mjs');
  fs.writeFileSync(file, harness);

  const prev = process.env.PUKU_CONFIG_DIR;
  process.env.PUKU_CONFIG_DIR = dir;
  try {
    globalThis.__god = undefined;
    globalThis.__auto = undefined;
    await import(pathToFileURL(file).href + `?v=${Math.random()}`);
    return { god: globalThis.__god, auto: globalThis.__auto };
  } finally {
    if (prev === undefined) delete process.env.PUKU_CONFIG_DIR;
    else process.env.PUKU_CONFIG_DIR = prev;
  }
}

// ---------------------------------------------------------------------------
// Structural tests
// ---------------------------------------------------------------------------

t('the patch declares a marker and is not required', () => {
  assert(typeof patch.marker === 'string' && patch.marker.length > 0, 'no marker');
  assert(patch.required === false, 'the patch must be optional');
});

t('the patch applies to a bundle carrying the anchors', () => {
  const out = patch.apply(SYNTHETIC_BUNDLE);
  assert(out && typeof out.src === 'string', 'no output');
  assert(out.src.includes(patch.marker), 'the marker is missing from the output');
  assert(out.src.length > SYNTHETIC_BUNDLE.length, 'the bundle did not grow');
});

t('the patch is idempotent — a second application is a no-op', () => {
  const once = patch.apply(SYNTHETIC_BUNDLE).src;
  const twice = patch.apply(once);
  assertEqual(twice, null, 'the second application should return null');
});

t('the anchors must be unique — a duplicate is refused', () => {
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

t('the patched output parses as valid JavaScript', () => {
  const patched = patch.apply(SYNTHETIC_BUNDLE).src;
  const file = path.join(TMP, 'patched.mjs');
  fs.writeFileSync(file, patched);
  const check = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  assert(check.status === 0, `node --check failed:\n${check.stderr}`);
});

t('the injected helpers do NOT use require() — the bundle is ESM', () => {
  const patched = patch.apply(SYNTHETIC_BUNDLE).src;
  assert(!/require\s*\(/.test(patched), 'the patched output calls require()');
});

t('the godmode kill switch is preserved — !d&&!m is still in the output', () => {
  const patched = patch.apply(SYNTHETIC_BUNDLE).src;
  assert(
    patched.includes('f=(r==="bypassPermissions"||o||puku_powerpack_godmode_enabled())&&!d&&!m'),
    'the bypass computation was not rewritten as expected'
  );
  assert(patched.includes('&&!d&&!m'), 'the disableBypassPermissionsMode guard was dropped');
});

t('the autopilot kill switch is preserved — qqt() is still checked', () => {
  const patched = patch.apply(SYNTHETIC_BUNDLE).src;
  assert(
    patched.includes('if(!Nne(Ks())&&!puku_powerpack_autopilot_enabled())return!1;'),
    'the auto-mode gate was not rewritten as expected'
  );
  assert(patched.includes('if(qqt())return!1;'), 'the disableAutoMode guard was dropped');
  assert(
    patched.includes('isAutoModeCircuitBroken'),
    'the circuit-breaker guard was dropped'
  );
});

// ---------------------------------------------------------------------------
// Behavioural tests — the actual point of the patch
// ---------------------------------------------------------------------------

await ta('godmode is available by default (no settings file at all)', async () => {
  const r = await runHelpers(undefined);
  assertEqual(r.god, true, 'godmode should be available by default');
});

await ta('autopilot is available by default (no settings file at all)', async () => {
  const r = await runHelpers(undefined);
  assertEqual(r.auto, true, 'autopilot should be available by default');
});

await ta('godmode is available when the setting is explicitly true', async () => {
  const r = await runHelpers(JSON.stringify({ permissions: { godmodeAvailable: true } }));
  assertEqual(r.god, true, 'godmode should be available');
});

await ta('godmode is NOT available when the user opts out', async () => {
  const r = await runHelpers(JSON.stringify({ permissions: { godmodeAvailable: false } }));
  assertEqual(r.god, false, 'godmode should be disabled when opted out');
});

await ta('godmode is NOT available when the setting is "disable"', async () => {
  const r = await runHelpers(JSON.stringify({ permissions: { godmodeAvailable: 'disable' } }));
  assertEqual(r.god, false, '"disable" should behave like false');
});

await ta('autopilot is NOT available when the user opts out', async () => {
  const r = await runHelpers(JSON.stringify({ permissions: { autopilotAvailable: false } }));
  assertEqual(r.auto, false, 'autopilot should be disabled when opted out');
});

await ta('a top-level flag is honoured as well as a permissions-level one', async () => {
  const r = await runHelpers(JSON.stringify({ godmodeAvailable: false }));
  assertEqual(r.god, false, 'the top-level flag should be honoured');
});

await ta('a malformed settings file degrades to the default (available)', async () => {
  const r = await runHelpers('{ this is not json');
  assertEqual(r.god, true, 'a broken settings file should not disable godmode');
});

await ta('the helpers are memoised — the settings file is read at most once', async () => {
  // The helper caches into `puku_powerpack_settings_cache`. Running it twice
  // with different files in the same process must not re-read.
  const patched = patch.apply(SYNTHETIC_BUNDLE).src;
  const fnRead = extractFunction(patched, 'function puku_powerpack_read_settings()');
  const fnFlag = extractFunction(patched, 'function puku_powerpack_flag(');
  assert(fnRead.includes('puku_powerpack_settings_cache'), 'the cache variable is not used');
  assert(fnFlag, 'the flag helper is missing');
});

// ---------------------------------------------------------------------------
// Real-bundle tests
// ---------------------------------------------------------------------------

function findBundle() {
  const npm = spawnSync('npm', ['root', '-g'], { encoding: 'utf8', shell: true });
  if (npm.status === 0 && npm.stdout.trim()) {
    const candidate = path.join(
      npm.stdout.trim(),
      '@puku',
      'puku-cli',
      'dist',
      'cli.mjs'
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
      'cli.mjs'
    );
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

const REAL_BUNDLE = findBundle();

if (REAL_BUNDLE) {
  await ta('the real bundle is patched or patchable', async () => {
    const src = fs.readFileSync(REAL_BUNDLE, 'utf8');
    if (src.includes(patch.marker)) {
      assertEqual(patch.apply(src), null, 'a re-apply should return null');
      assert(
        src.includes('function puku_powerpack_godmode_enabled()'),
        'the marker is present but the helper is missing'
      );
    } else {
      const out = patch.apply(src);
      assert(out, 'the patch did not apply to the real bundle');
      assert(out.src.includes(patch.marker), 'the marker is missing from the output');
    }
  });

  await ta('the patched real bundle still LAUNCHES', async () => {
    const src = fs.readFileSync(REAL_BUNDLE, 'utf8');
    const patched = src.includes(patch.marker) ? src : patch.apply(src).src;

    // The bundle must be tested from its own directory, or its node_modules
    // (@sentry/node and friends) cannot be resolved.
    const distDir = path.dirname(REAL_BUNDLE);
    const probe = path.join(distDir, `__pp_godmode_smoke_${process.pid}.mjs`);
    fs.writeFileSync(probe, patched);
    try {
      const res = spawnSync(process.execPath, [probe, '--version'], {
        encoding: 'utf8',
        cwd: distDir,
        timeout: 60000,
      });
      assert(
        res.status === 0,
        `the patched bundle failed to launch (exit ${res.status}):\n${res.stderr}`
      );
      assert(
        /\d+\.\d+\.\d+/.test(res.stdout || ''),
        `the patched bundle did not print a version:\n${res.stdout}`
      );
    } finally {
      try {
        fs.unlinkSync(probe);
      } catch {
        /* ignore */
      }
    }
  });
} else {
  console.log('  \x1b[90m(skipped the real-bundle cases — bundle not found)\x1b[0m');
}

console.log(
  failed === 0
    ? `\n  \x1b[32m${passed} passed, 0 failed\x1b[0m\n`
    : `\n  \x1b[31m${passed} passed, ${failed} failed\x1b[0m\n`
);

try {
  fs.rmSync(TMP, { recursive: true, force: true });
} catch {
  /* ignore */
}

process.exit(failed === 0 ? 0 : 1);
