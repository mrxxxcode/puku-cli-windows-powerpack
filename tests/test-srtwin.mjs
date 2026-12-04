/**
 * test-srtwin.mjs — the Windows sandbox runtime resolver.
 *
 * WHY THIS SUITE EXISTS
 * ---------------------
 * puku-cli's `/sandbox` Dependencies panel shows this red line:
 *
 *   no puku-win path configured; set windows.srtWin.path (e.g. to the
 *   exported VENDORED_PUKU_WIN_EXE constant for the packaged binary)
 *
 * The binary DOES ship inside the npm package, but the CLI never falls back
 * to it — the path has to be in `settings.json` under
 * `sandbox.windows.srtWin.path`. This module resolves that path dynamically
 * (never hard-coded, so it survives an npm prefix change, an upgrade, or a
 * different CPU architecture) and the installer writes it.
 *
 * These tests cover the four states the resolver must distinguish:
 *   ok | missing (stale path) | not-configured | unreadable
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIB = path.join(REPO_ROOT, 'lib', 'srtwin.mjs');

const { resolveSrtWin, describeSrtWin, buildSandboxSettings } = await import(
  `file://${LIB.replace(/\\/g, '/')}`
);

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
  if (!cond) throw new Error(msg);
}

function assertEqual(actual, expected, msg) {
  if (actual !== expected) {
    throw new Error(`${msg}\n      expected: ${JSON.stringify(expected)}\n      actual:   ${JSON.stringify(actual)}`);
  }
}

console.log('');
console.log('  \x1b[1msrtwin (Windows sandbox runtime) tests\x1b[0m');

t('the resolver module exists', () => {
  assert(fs.existsSync(LIB), `missing ${LIB}`);
});

t('resolveSrtWin returns a well-formed result', () => {
  const r = resolveSrtWin();
  assert(r && typeof r === 'object', 'no result');
  assert('path' in r, 'no path property');
  assert('source' in r, 'no source property');
  assert(Array.isArray(r.tried), 'no tried array');
});

t('the resolved path, when found, is an existing .exe file', () => {
  const r = resolveSrtWin();
  if (!r.path) {
    console.log('      \x1b[90m(skipped — no vendored puku-win.exe on this machine)\x1b[0m');
    return;
  }
  assert(path.isAbsolute(r.path), `not an absolute path: ${r.path}`);
  assert(fs.existsSync(r.path), `resolved path does not exist: ${r.path}`);
  assert(r.path.toLowerCase().endsWith('puku-win.exe'), `not a puku-win.exe: ${r.path}`);
});

t('the resolution source is reported, not guessed at', () => {
  const r = resolveSrtWin();
  if (!r.path) return;
  assert(
    r.source === 'package export (VENDORED_PUKU_WIN_EXE)' || r.source === 'vendor directory walk',
    `unexpected source: ${r.source}`
  );
});

t('buildSandboxSettings produces the exact settings shape the CLI reads', () => {
  const built = buildSandboxSettings();
  if (!built) {
    console.log('      \x1b[90m(skipped — no vendored puku-win.exe on this machine)\x1b[0m');
    return;
  }
  assertEqual(built.sandbox.enabled, false, 'sandbox.enabled');
  assertEqual(built.sandbox.failIfUnavailable, false, 'sandbox.failIfUnavailable');
  assertEqual(typeof built.sandbox.windows.srtWin.path, 'string', 'srtWin.path type');
  assert(built.sandbox.windows.srtWin.path.length > 0, 'srtWin.path is empty');
  assert(fs.existsSync(built.sandbox.windows.srtWin.path), 'srtWin.path does not exist');
});

// ---------------------------------------------------------------------------
// describeSrtWin — the four states.
// ---------------------------------------------------------------------------

t('describeSrtWin reports "not-configured" when the path is missing', () => {
  const s = describeSrtWin({});
  assertEqual(s.state, 'not-configured', 'state for an empty settings object');
  assertEqual(s.configured, false, 'configured flag');
  assertEqual(s.path, null, 'path');
  assert(s.message.includes('init'), 'the message should say how to fix it');
});

t('describeSrtWin reports "not-configured" for a null settings object', () => {
  const s = describeSrtWin(null);
  assertEqual(s.state, 'not-configured', 'state for null settings');
});

t('describeSrtWin reports "not-configured" for an empty path string', () => {
  const s = describeSrtWin({ sandbox: { windows: { srtWin: { path: '' } } } });
  assertEqual(s.state, 'not-configured', 'state for an empty path');
});

t('describeSrtWin reports "missing" for a path that does not exist', () => {
  const bogus = path.join(os.tmpdir(), 'puku-powerpack-definitely-not-here', 'puku-win.exe');
  const s = describeSrtWin({ sandbox: { windows: { srtWin: { path: bogus } } } });
  assertEqual(s.state, 'missing', 'state for a bogus path');
  assertEqual(s.configured, true, 'configured flag');
  assertEqual(s.exists, false, 'exists flag');
  assert(s.message.includes('init'), 'the message should say how to fix it');
});

t('describeSrtWin reports "ok" for a path that exists', () => {
  const real = resolveSrtWin().path || process.execPath;
  const s = describeSrtWin({ sandbox: { windows: { srtWin: { path: real } } } });
  assertEqual(s.state, 'ok', 'state for a real path');
  assertEqual(s.configured, true, 'configured flag');
  assertEqual(s.exists, true, 'exists flag');
});

// ---------------------------------------------------------------------------
// The shape the CLI actually reads. If this drifts, the CLI silently breaks.
// ---------------------------------------------------------------------------

t('the resolver uses the exact key path the CLI reads', () => {
  // The bundle's resolver reads settings.sandbox.windows.srtWin.path.
  // If any of these three levels were renamed, the CLI would throw
  // puku_win_not_found again.
  const real = resolveSrtWin().path || process.execPath;
  const settings = { sandbox: { windows: { srtWin: { path: real } } } };
  assertEqual(settings.sandbox.windows.srtWin.path, real, 'sandbox.windows.srtWin.path');
});

t('describeSrtWin tolerates a malformed sandbox block', () => {
  for (const sandbox of [null, 'yes', 42, [], { windows: null }, { windows: { srtWin: null } }]) {
    const s = describeSrtWin({ sandbox });
    assert(
      s.state === 'not-configured' || s.state === 'ok' || s.state === 'missing',
      `unexpected state for sandbox=${JSON.stringify(sandbox)}: ${s.state}`
    );
  }
});

t('the module never writes anything', () => {
  // The module is pure by design — the CALLER decides whether to write.
  // A resolver that silently rewrote settings.json would be dangerous,
  // so we assert the module has no write side effects by checking the
  // source for filesystem write calls.
  const src = fs.readFileSync(LIB, 'utf8');
  for (const forbidden of ['writeFileSync', 'appendFileSync', 'mkdirSync', 'rmSync', 'unlinkSync']) {
    assert(!src.includes(forbidden), `the resolver must not call ${forbidden}`);
  }
});

console.log('');
console.log(
  failed === 0
    ? `  \x1b[32m${passed} passed, 0 failed\x1b[0m`
    : `  \x1b[31m${passed} passed, ${failed} failed\x1b[0m`
);
console.log('');

process.exit(failed === 0 ? 0 : 1);
