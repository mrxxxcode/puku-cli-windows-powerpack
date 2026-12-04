#!/usr/bin/env node
/**
 * Patcher hardening tests.
 *
 * WHY THIS SUITE EXISTS
 * ---------------------
 * The patcher used to be able to LIE about success. Four separate bugs let
 * it report "✓ patched" on a bundle where nothing had been patched:
 *
 *   1. `inspectBundle().stale` was computed but never surfaced by
 *      `status` / `doctor`. After `npm update` overwrote the bundle, doctor
 *      still printed the patch list.
 *   2. A missing anchor was a SKIP with exit code 0, and `install.ps1`
 *      printed "✓ patches applied" regardless.
 *   3. `restoreBundle` copied the pristine bundle with no md5 check and no
 *      `node --check`, then deleted the marker — a partial copy left an
 *      unrecoverable CLI.
 *   4. The bundle write was not atomic, so a kill mid-write left a
 *      truncated 9.9 MB `cli.mjs`.
 *
 * Each of those is now covered by a behaviour below. The tests exercise the
 * REAL functions against a REAL temp file — not mocks — because the whole
 * point is that the failure modes are filesystem behaviours.
 *
 *   node tests/test-patcher-hardening.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

const patcher = await import(
  pathToFileURL(path.join(REPO_ROOT, 'patch', 'patcher.mjs')).href
);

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
    console.log(`      \x1b[90m${err.message}\\x1b[0m`);
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'assertion failed');
}

function assertEqual(actual, expected, msg) {
  if (actual !== expected) {
    throw new Error(
      `${msg || 'not equal'}\n        expected: ${JSON.stringify(expected)}\n        actual:   ${JSON.stringify(actual)}`
    );
  }
}

function md5(buf) {
  return crypto.createHash('md5').update(buf).digest('hex');
}

// ---------------------------------------------------------------------------
// A temp sandbox
// ---------------------------------------------------------------------------

let sandbox = null;
let sandboxRoot = null;

let sandboxCounter = 0;

function makeSandbox() {
  sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'puku-pp-hard-'));
  sandboxRoot = path.join(sandbox, 'bundle.mjs');
  // A syntactically valid ES module. Small, but real.
  //
  // The content is UNIQUE per sandbox. `findPristineBundle` falls back to
  // scanning the backup directory for a file with the same md5, so two
  // sandboxes with identical content would find each other's backups and
  // the "there is no pristine backup" test would fail for the wrong reason.
  sandboxCounter += 1;
  fs.writeFileSync(
    sandboxRoot,
    `export const version = "1.0.0";\nexport const sandbox = ${sandboxCounter};\n`,
    'utf8'
  );
  return sandboxRoot;
}

function cleanupSandbox() {
  if (!sandbox) return;
  try {
    fs.rmSync(sandbox, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
  sandbox = null;
  sandboxRoot = null;
}

// ---------------------------------------------------------------------------

console.log('\n\x1b[1mpatcher hardening tests\x1b[0m\n');

// ------------------------------------------------------------------- API

await t('the patcher exposes the hardening API', () => {
  for (const fn of [
    'writeFileAtomic',
    'applyPatches',
    'restoreBundle',
    'rotateBackups',
    'detectAnchorConflicts',
    'inspectBundle',
    'syntaxCheck',
    'checkPatchImpl',
    'findUnknownEscapes',
    'ensureBackup',
    'findPristineBundle',
    'readMarker',
    'markerPath',
    'bundleVersion',
    'clearPatchCache',
  ]) {
    assert(typeof patcher[fn] === 'function', `missing export: ${fn}`);
  }
  assert(typeof patcher.AnchorError === 'function', 'missing export: AnchorError');
  assert(Array.isArray(patcher.SUPPORTED_BUNDLE_VERSIONS), 'missing SUPPORTED_BUNDLE_VERSIONS');
});

// --------------------------------------------------------- atomic writes

await t('writeFileAtomic writes the file and reports its md5', () => {
  const file = makeSandbox();
  try {
    const content = 'export const a = 1;\n';
    const res = patcher.writeFileAtomic(file, content);
    assert(res.ok, `writeFileAtomic failed: ${res.error}`);
    assertEqual(res.md5, md5(Buffer.from(content, 'utf8')), 'reported md5 is wrong');
    assertEqual(fs.readFileSync(file, 'utf8'), content, 'the file content is wrong');
  } finally {
    cleanupSandbox();
  }
});

await t('writeFileAtomic leaves no temp file behind', () => {
  const file = makeSandbox();
  try {
    patcher.writeFileAtomic(file, 'export const b = 2;\n');
    assert(
      !fs.existsSync(`${file}.pp-tmp`),
      'the temp file was left on disk'
    );
  } finally {
    cleanupSandbox();
  }
});

await t('writeFileAtomic refuses to write a file that does not parse', () => {
  const file = makeSandbox();
  try {
    const before = fs.readFileSync(file, 'utf8');
    const res = patcher.writeFileAtomic(file, 'this is ( not javascript');
    assert(!res.ok, 'the write was reported as successful');
    assert(/node --check/.test(res.error), `the error does not mention the syntax check: ${res.error}`);
    assertEqual(
      fs.readFileSync(file, 'utf8'),
      before,
      'the original file was modified despite the failure'
    );
  } finally {
    cleanupSandbox();
  }
});

await t('writeFileAtomic does not corrupt the target when the content is broken', () => {
  // The atomic-write contract: the live file is either the OLD content or
  // the NEW content, never a truncated mixture.
  const file = makeSandbox();
  try {
    const good = 'export const ok = true;\n';
    fs.writeFileSync(file, good, 'utf8');
    const res = patcher.writeFileAtomic(file, 'function ( {');
    assert(!res.ok, 'the write was reported as successful');
    assertEqual(fs.readFileSync(file, 'utf8'), good, 'the target file was corrupted');
  } finally {
    cleanupSandbox();
  }
});

await t('writeFileAtomic retries a transient lock and then succeeds', () => {
  const file = makeSandbox();
  try {
    // Windows Defender routinely holds the bundle for a moment right after
    // an npm install. The patcher must retry rather than give up.
    let calls = 0;
    const realRename = fs.renameSync;
    const realOpen = fs.openSync;
    fs.openSync = function (...args) {
      calls++;
      if (calls <= 2) {
        const e = new Error('EBUSY: resource busy or locked');
        e.code = 'EBUSY';
        throw e;
      }
      return realOpen.apply(fs, args);
    };
    try {
      const res = patcher.writeFileAtomic(file, 'export const retry = 1;\n', {
        retries: 5,
        delayMs: 1,
      });
      assert(res.ok, `the write failed after retries: ${res.error}`);
      assert(calls >= 3, `expected at least 3 attempts, got ${calls}`);
    } finally {
      fs.openSync = realOpen;
      fs.renameSync = realRename;
    }
  } finally {
    cleanupSandbox();
  }
});

await t('writeFileAtomic gives up after exhausting its retries', () => {
  const file = makeSandbox();
  try {
    const realOpen = fs.openSync;
    fs.openSync = function () {
      const e = new Error('EBUSY: resource busy or locked');
      e.code = 'EBUSY';
      throw e;
    };
    try {
      const res = patcher.writeFileAtomic(file, 'export const x = 1;\n', {
        retries: 2,
        delayMs: 1,
      });
      assert(!res.ok, 'the write was reported as successful');
      assert(/locked|busy/i.test(res.error), `the error has no lock hint: ${res.error}`);
    } finally {
      fs.openSync = realOpen;
    }
  } finally {
    cleanupSandbox();
  }
});

await t('writeFileAtomic does not leave a temp file after a failed write', () => {
  const file = makeSandbox();
  try {
    const realOpen = fs.openSync;
    fs.openSync = function () {
      const e = new Error('EBUSY: resource busy or locked');
      e.code = 'EBUSY';
      throw e;
    };
    try {
      patcher.writeFileAtomic(file, 'export const x = 1;\n', { retries: 1, delayMs: 1 });
    } finally {
      fs.openSync = realOpen;
    }
    assert(!fs.existsSync(`${file}.pp-tmp`), 'a temp file was left behind');
  } finally {
    cleanupSandbox();
  }
});

// ------------------------------------------------------- verified restore

await t('restoreBundle refuses when there is no pristine backup', () => {
  const file = makeSandbox();
  try {
    const res = patcher.restoreBundle(file);
    assert(!res.ok, 'the restore was reported as successful');
    assert(/pristine/i.test(res.error), `the error is unclear: ${res.error}`);
  } finally {
    cleanupSandbox();
  }
});

await t('restoreBundle restores the original bytes and removes the marker', () => {
  const file = makeSandbox();
  try {
    const original = fs.readFileSync(file, 'utf8');
    const backup = patcher.ensureBackup(file);

    // Simulate a patched bundle: write something else and record the marker.
    const patched = 'export const version = "9.9.9";\n';
    fs.writeFileSync(file, patched, 'utf8');
    fs.writeFileSync(
      patcher.markerPath(file),
      JSON.stringify({
        version: 2,
        bundle: file,
        pristineBackup: backup,
        pristineMd5: md5(Buffer.from(original, 'utf8')),
        applied: ['mode-command'],
      }),
      'utf8'
    );

    const res = patcher.restoreBundle(file);
    assert(res.ok, `the restore failed: ${res.error}`);
    assertEqual(fs.readFileSync(file, 'utf8'), original, 'the bundle was not restored');
    assert(!fs.existsSync(patcher.markerPath(file)), 'the marker was not removed');
  } finally {
    cleanupSandbox();
  }
});

await t('restoreBundle refuses a corrupt backup and leaves the bundle alone', () => {
  const file = makeSandbox();
  try {
    const backup = patcher.ensureBackup(file);
    const patched = 'export const version = "9.9.9";\n';
    fs.writeFileSync(file, patched, 'utf8');
    fs.writeFileSync(
      patcher.markerPath(file),
      JSON.stringify({
        version: 2,
        bundle: file,
        pristineBackup: backup,
        // The recorded checksum deliberately does NOT match the backup.
        pristineMd5: md5(Buffer.from('something else entirely', 'utf8')),
        applied: ['mode-command'],
      }),
      'utf8'
    );

    const res = patcher.restoreBundle(file);
    assert(!res.ok, 'the restore was reported as successful');
    assert(/checksum|corrupt/i.test(res.error), `the error is unclear: ${res.error}`);
    assertEqual(
      fs.readFileSync(file, 'utf8'),
      patched,
      'the live bundle was modified despite the failed restore'
    );
    assert(
      fs.existsSync(patcher.markerPath(file)),
      'the marker was deleted even though the restore failed'
    );
  } finally {
    cleanupSandbox();
  }
});

await t('restoreBundle refuses a backup that does not parse', () => {
  const file = makeSandbox();
  try {
    const backup = patcher.ensureBackup(file);
    // Corrupt the backup so it no longer parses, but keep the recorded
    // checksum consistent with the corrupt content — so the md5 check
    // passes and the syntax check is the one that has to catch it.
    const corrupt = 'this is ( not javascript';
    fs.writeFileSync(backup, corrupt, 'utf8');
    fs.writeFileSync(file, 'export const version = "9.9.9";\n', 'utf8');
    fs.writeFileSync(
      patcher.markerPath(file),
      JSON.stringify({
        version: 2,
        bundle: file,
        pristineBackup: backup,
        pristineMd5: md5(Buffer.from(corrupt, 'utf8')),
        applied: ['mode-command'],
      }),
      'utf8'
    );

    const res = patcher.restoreBundle(file);
    assert(!res.ok, 'the restore was reported as successful');
    assert(/node --check|parses|syntax/i.test(res.error), `the error is unclear: ${res.error}`);
    assert(
      !fs.existsSync(`${file}.pp-restore`),
      'the staged temp file was left behind'
    );
  } finally {
    cleanupSandbox();
  }
});

// -------------------------------------------------------- backup rotation

await t('rotateBackups keeps only the newest N backups', () => {
  const file = makeSandbox();
  try {
    const dir = path.dirname(file);
    const tag = crypto
      .createHash('md5')
      .update(path.resolve(file))
      .digest('hex')
      .slice(0, 8);
    const backupDir = path.join(
      process.env.USERPROFILE || os.homedir(),
      '.puku-cli',
      'backups'
    );
    fs.mkdirSync(backupDir, { recursive: true });
    const created = [];
    for (let i = 0; i < 6; i++) {
      const p = path.join(backupDir, `cli.mjs.orig-${tag}-2026-01-0${i}T00-00-00-000Z`);
      fs.writeFileSync(p, `backup ${i}`, 'utf8');
      created.push(p);
    }
    try {
      const res = patcher.rotateBackups(file, 2);
      assertEqual(res.kept, 2, 'the wrong number of backups was kept');
      assert(res.removed.length === 4, `expected 4 removals, got ${res.removed.length}`);
      assert(fs.existsSync(created[5]), 'the newest backup was removed');
      assert(!fs.existsSync(created[0]), 'the oldest backup was kept');
    } finally {
      for (const p of created) {
        try {
          fs.unlinkSync(p);
        } catch {
          /* ignore */
        }
      }
    }
  } finally {
    cleanupSandbox();
  }
});

await t('rotateBackups on a missing backup directory is a no-op', () => {
  const file = makeSandbox();
  try {
    const res = patcher.rotateBackups(file, 3);
    assert(Array.isArray(res.removed), 'expected a removed array');
    assertEqual(res.removed.length, 0, 'something was removed');
  } finally {
    cleanupSandbox();
  }
});

// ----------------------------------------------------- anchor conflicts

await t('detectAnchorConflicts finds two patches with the identical anchor', () => {
  const fake = [
    { name: 'alpha', anchor: 'function zz(){}' },
    { name: 'beta', anchor: 'function zz(){}' },
  ];
  const conflicts = patcher.detectAnchorConflicts(fake);
  assert(conflicts.length >= 1, 'no conflict was reported');
  assert(
    conflicts.some((c) => c.a === 'alpha' && c.b === 'beta'),
    'the conflict was not attributed to the right patches'
  );
});

await t('detectAnchorConflicts finds one anchor nested inside another', () => {
  const fake = [
    { name: 'outer', anchor: 'function zz(){return 1}' },
    { name: 'inner', anchor: 'return 1' },
  ];
  const conflicts = patcher.detectAnchorConflicts(fake);
  assert(conflicts.length >= 1, 'no conflict was reported');
});

await t('detectAnchorConflicts reports nothing for disjoint anchors', () => {
  const fake = [
    { name: 'alpha', anchor: 'function alpha(){}' },
    { name: 'beta', anchor: 'function beta(){}' },
  ];
  const conflicts = patcher.detectAnchorConflicts(fake);
  assertEqual(conflicts.length, 0, 'a conflict was reported for disjoint anchors');
});

await t('the shipped patches have no anchor conflicts', () => {
  // This is a regression gate: two patches claiming the same region would
  // silently rewrite each other's work.
  const conflicts = patcher.detectAnchorConflicts();
  if (conflicts.length) {
    throw new Error(
      `conflicting patches: ${conflicts
        .map((c) => `${c.a} <-> ${c.b} (${c.detail})`)
        .join('; ')}`
    );
  }
});

// ------------------------------------------------------- stale detection

await t('inspectBundle reports a missing bundle without throwing', () => {
  const res = patcher.inspectBundle(path.join(os.tmpdir(), 'definitely-not-here.mjs'));
  assertEqual(res.exists, false, 'the missing bundle was reported as present');
  assertEqual(res.stale, false, 'a missing bundle was reported as stale');
  assert(Array.isArray(res.patches), 'expected a patches array');
});

await t('inspectBundle detects a stale bundle after an upgrade', () => {
  const file = makeSandbox();
  try {
    const backup = patcher.ensureBackup(file);
    // The marker says we patched two things...
    fs.writeFileSync(
      patcher.markerPath(file),
      JSON.stringify({
        version: 2,
        bundle: file,
        pristineBackup: backup,
        pristineMd5: md5(fs.readFileSync(backup)),
        applied: ['mode-command', 'godmode-cycle'],
      }),
      'utf8'
    );
    // ...but the bundle carries NEITHER marker (npm update overwrote it).
    const res = patcher.inspectBundle(file);
    assertEqual(res.stale, true, 'the stale bundle was not detected');
    assertEqual(res.missing.length, 2, `expected 2 missing patches, got ${res.missing.length}`);
    assert(res.missing.includes('mode-command'), 'the missing patch is not named');
  } finally {
    cleanupSandbox();
  }
});

await t('inspectBundle is not stale when every patch is still present', () => {
  const file = makeSandbox();
  try {
    const backup = patcher.ensureBackup(file);
    fs.writeFileSync(
      patcher.markerPath(file),
      JSON.stringify({
        version: 2,
        bundle: file,
        pristineBackup: backup,
        pristineMd5: md5(fs.readFileSync(backup)),
        applied: [],
      }),
      'utf8'
    );
    const res = patcher.inspectBundle(file);
    assertEqual(res.stale, false, 'a clean bundle was reported as stale');
  } finally {
    cleanupSandbox();
  }
});

// ------------------------------------------------------ syntax + impl

await t('syntaxCheck accepts valid JavaScript', () => {
  const res = patcher.syntaxCheck('export const a = 1;\n');
  assert(res.ok, `valid code was rejected: ${res.error}`);
});

await t('syntaxCheck rejects invalid JavaScript', () => {
  const res = patcher.syntaxCheck('export const = ;\n');
  assert(!res.ok, 'invalid code was accepted');
  assert(typeof res.error === 'string' && res.error.length > 0, 'there is no error message');
});

await t('findUnknownEscapes flags an escape the parser would silently drop', () => {
  // "\?" is an unknown escape: the parser drops the backslash and the
  // string becomes "?" — which, in a regex source, turns a literal question
  // mark into an OPTIONAL one that matches everything.
  const found = patcher.findUnknownEscapes('var re = new RegExp("a\\?b");');
  assert(Array.isArray(found), 'expected an array');
  assert(found.length > 0, 'the unknown escape was not detected');
});

await t('findUnknownEscapes does not flag a known escape', () => {
  const found = patcher.findUnknownEscapes('var s = "a\\nb";');
  assertEqual(found.length, 0, `a known escape was flagged: ${JSON.stringify(found)}`);
});

// ------------------------------------------- the shipped patches are sane

await t('every shipped patch declares a marker and a description', () => {
  const list = patcher.patches ? patcher.patches() : [];
  assert(list.length > 0, 'no patches were found');
  for (const p of list) {
    assert(typeof p.name === 'string' && p.name, 'a patch has no name');
    assert(typeof p.marker === 'string' && p.marker, `${p.name} has no marker`);
    assert(typeof p.description === 'string' && p.description, `${p.name} has no description`);
    assert(typeof p.apply === 'function', `${p.name} has no apply()`);
  }
});

await t('no two shipped patches share a marker', () => {
  const list = patcher.patches ? patcher.patches() : [];
  const seen = new Map();
  for (const p of list) {
    assert(!seen.has(p.marker), `${p.name} shares its marker with ${seen.get(p.marker)}`);
    seen.set(p.marker, p.name);
  }
});

await t('every shipped patch passes its own implementation check', () => {
  const list = patcher.patches ? patcher.patches() : [];
  const problems = [];
  for (const p of list) {
    const res = patcher.checkPatchImpl(p);
    if (!res.ok) problems.push(`${p.name}: ${res.error}`);
  }
  assert(
    problems.length === 0,
    `these patches have a broken implementation:\n      ${problems.join('\n      ')}`
  );
});

await t('every shipped patch declares at least one anchor', () => {
  // A patch with no anchor cannot be verified against the live bundle, so
  // a broken anchor silently becomes a skip.
  const list = patcher.patches ? patcher.patches() : [];
  for (const p of list) {
    const has =
      (typeof p.anchor === 'string' && p.anchor.length > 0) ||
      (Array.isArray(p.anchors) && p.anchors.length > 0);
    assert(has, `${p.name} declares no anchor`);
  }
});

console.log('');
if (failed === 0) {
  console.log(`\x1b[32m${passed} passed, 0 failed\x1b[0m\n`);
} else {
  console.log(`\x1b[31m${passed} passed, ${failed} failed\x1b[0m\n`);
  for (const f of failures) console.log(`  \x1b[31m${f.name}\x1b[0m: ${f.err.message}`);
  console.log('');
  process.exit(1);
}
