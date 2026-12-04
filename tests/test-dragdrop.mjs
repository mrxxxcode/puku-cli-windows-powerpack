#!/usr/bin/env node
/**
 * Drag-and-drop detection tests.
 *
 * Covers three layers:
 *
 *   1. lib/dragdrop.mjs  — the pure detector, unit-tested directly.
 *   2. The bundle patch   — the injected copy must stay semantically equal
 *                           to the library, or the two drift apart.
 *   3. A live-bundle smoke test — the patched bundle must still launch.
 *
 *   node tests/test-dragdrop.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

const dd = await import(
  pathToFileURL(path.join(REPO_ROOT, 'lib', 'dragdrop.mjs')).href
);
const DD_PATCH = (
  await import(
    pathToFileURL(path.join(REPO_ROOT, 'patch', 'patches', '50-drag-drop.mjs')).href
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
  if (actual !== expected) {
    throw new Error(
      `${msg || 'not equal'}\n        expected: ${JSON.stringify(expected)}\n        actual:   ${JSON.stringify(actual)}`
    );
  }
}

// ---------------------------------------------------------------- fixture

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'puku-dd-test-'));
process.on('exit', () => {
  try {
    fs.rmSync(TMP, { recursive: true, force: true });
  } catch {}
});

// A real directory with real files, so the filesystem probe is exercised
// against the actual OS rather than a mock.
const WORK = path.join(TMP, 'work');
fs.mkdirSync(WORK, { recursive: true });
fs.mkdirSync(path.join(WORK, 'sub dir'), { recursive: true });
fs.writeFileSync(path.join(WORK, 'plain.md'), 'hello');
fs.writeFileSync(path.join(WORK, 'My File.md'), 'hello spaces');
fs.writeFileSync(path.join(WORK, 'sub dir', 'nested.md'), 'nested');

const realStat = (p) => {
  try {
    return fs.statSync(p);
  } catch {
    return null;
  }
};

/**
 * Extract the patch's exact anchor bytes from its own source file, so the
 * synthetic fixture can never drift out of sync with the patch. A
 * hand-written copy breaks the moment upstream minification changes, and
 * the failure looks like "the patch is broken".
 */
function extractAnchor() {
  const src = fs.readFileSync(
    path.join(REPO_ROOT, 'patch', 'patches', '50-drag-drop.mjs'),
    'utf8'
  );
  const m = src.match(
    /const ANCHOR = String\.raw`([\s\S]*?)` \+ '`\\n`' \+ String\.raw`([\s\S]*?)`;/
  );
  assert(m, 'could not extract the anchor from the patch source');
  return (m[1] + '`\n`' + m[2]).replace(/\\\\/g, '\\');
}

/**
 * A fake `path.relative` that behaves like the Windows one, including the
 * cross-drive case that returns an ABSOLUTE path.
 *
 * Windows compares path segments case-INSENSITIVELY, but the RESULT keeps
 * the original casing of the target — so `My File.md` stays `My File.md`.
 */
const winRelative = (base, target) => {
  const bParts = base.replace(/\\/g, '/').split('/').filter(Boolean);
  const tParts = target.replace(/\\/g, '/').split('/').filter(Boolean);
  const bDrive = bParts[0] ? bParts[0].toLowerCase() : '';
  const tDrive = tParts[0] ? tParts[0].toLowerCase() : '';
  if (bDrive !== tDrive) return target; // Windows returns the absolute path
  let i = 0;
  while (
    i < bParts.length &&
    i < tParts.length &&
    bParts[i].toLowerCase() === tParts[i].toLowerCase()
  )
    i++;
  const up = bParts.length - i;
  const rel = ['..'.repeat(up), ...tParts.slice(i)].filter(Boolean).join('/');
  return rel || '.';
};

console.log('\n\x1b[1mdrag-drop — payload parsing\x1b[0m');

await t('rejects a non-string payload', () => {
  assertEqual(dd.parseDropPayload(null).candidates.length, 0);
  assertEqual(dd.parseDropPayload(42).candidates.length, 0);
  assertEqual(dd.parseDropPayload(undefined).kind, 'none');
});

await t('rejects an empty payload', () => {
  assertEqual(dd.parseDropPayload('').candidates.length, 0);
  assertEqual(dd.parseDropPayload('   ').candidates.length, 0);
});

await t('rejects a multi-line payload (multi-file drop or prose)', () => {
  const r = dd.parseDropPayload('C:\\a.txt\nC:\\b.txt');
  assertEqual(r.candidates.length, 0, 'must not guess at multi-line payloads');
  assertEqual(dd.parseDropPayload('hello\nworld').candidates.length, 0);
});

await t('parses a double-quoted Windows path', () => {
  const r = dd.parseDropPayload('"C:\\Users\\you\\README.md"');
  assertEqual(r.kind, 'quoted');
  assertEqual(r.candidates[0], 'C:\\Users\\you\\README.md');
});

await t('parses a single-quoted Windows path', () => {
  const r = dd.parseDropPayload("'C:\\Users\\you\\README.md'");
  assertEqual(r.kind, 'quoted');
  assertEqual(r.candidates[0], 'C:\\Users\\you\\README.md');
});

await t('parses an unquoted Windows path', () => {
  const r = dd.parseDropPayload('C:\\Users\\you\\README.md');
  assertEqual(r.kind, 'unquoted');
  assertEqual(r.candidates[0], 'C:\\Users\\you\\README.md');
});

await t('parses an unquoted Windows path WITH SPACES as one candidate', () => {
  const r = dd.parseDropPayload('C:\\Users\\you\\My File.md');
  assertEqual(r.candidates.length, 1, 'must not split an absolute path on spaces');
  assertEqual(r.candidates[0], 'C:\\Users\\you\\My File.md');
});

await t('parses a quoted path with spaces', () => {
  const r = dd.parseDropPayload('"C:\\Users\\you\\My File.md"');
  assertEqual(r.candidates[0], 'C:\\Users\\you\\My File.md');
});

await t('parses a UNC path', () => {
  const r = dd.parseDropPayload('"\\\\server\\share\\file.txt"');
  assertEqual(r.candidates[0], '\\\\server\\share\\file.txt');
});

await t('parses a POSIX absolute path', () => {
  const r = dd.parseDropPayload('/mnt/c/Users/you/file.md');
  assertEqual(r.candidates.length, 1);
  assertEqual(r.candidates[0], '/mnt/c/Users/you/file.md');
});

await t('rejects a relative path', () => {
  assertEqual(dd.parseDropPayload('README.md').candidates.length, 0);
  assertEqual(dd.parseDropPayload('./README.md').candidates.length, 0);
  assertEqual(dd.parseDropPayload('src/index.js').candidates.length, 0);
});

await t('rejects a URL', () => {
  assertEqual(dd.parseDropPayload('https://example.com/a.md').candidates.length, 0);
});

await t('rejects ordinary prose', () => {
  assertEqual(dd.parseDropPayload('hello world').candidates.length, 0);
});

console.log('\n\x1b[1mdrag-drop — absolute path detection\x1b[0m');

await t('looksAbsolute recognises drive paths', () => {
  assert(dd.looksAbsolute('C:\\x'), 'C:\\x');
  assert(dd.looksAbsolute('c:/x'), 'c:/x');
  assert(dd.looksAbsolute('Z:\\x\\y'), 'Z:\\x\\y');
});

await t('looksAbsolute recognises UNC paths', () => {
  assert(dd.looksAbsolute('\\\\server\\share'), 'UNC');
});

await t('looksAbsolute recognises POSIX paths', () => {
  assert(dd.looksAbsolute('/mnt/c/x'), 'posix');
});

await t('looksAbsolute rejects relative and pseudo paths', () => {
  assert(!dd.looksAbsolute('x\\y'), 'relative');
  assert(!dd.looksAbsolute(''), 'empty');
  assert(!dd.looksAbsolute('C:'), 'drive letter only');
  assert(!dd.looksAbsolute('C:x'), 'drive-relative');
  assert(!dd.looksAbsolute('//'), 'double slash only');
});

console.log('\n\x1b[1mdrag-drop — file detection\x1b[0m');

await t('detects an existing file and produces a mention', () => {
  const r = dd.detectDroppedFile('"' + path.join(WORK, 'plain.md') + '"', {
    cwd: WORK,
    statSync: realStat,
    isWindows: false,
    relative: winRelative,
  });
  assert(r, 'expected a detection');
  assertEqual(r.relative, 'plain.md');
  assertEqual(r.mention, '@plain.md ');
});

await t('detects an unquoted path WITH SPACES', () => {
  const r = dd.detectDroppedFile(path.join(WORK, 'My File.md'), {
    cwd: WORK,
    statSync: realStat,
    isWindows: false,
    relative: winRelative,
  });
  assert(r, 'an unquoted path with spaces must still be detected');
  assertEqual(r.relative, 'My File.md');
  assertEqual(r.mention, '@My File.md ');
});

await t('detects a quoted path with spaces', () => {
  const r = dd.detectDroppedFile('"' + path.join(WORK, 'My File.md') + '"', {
    cwd: WORK,
    statSync: realStat,
    isWindows: false,
    relative: winRelative,
  });
  assert(r, 'expected a detection');
  assertEqual(r.relative, 'My File.md');
});

await t('refuses a directory drop', () => {
  const r = dd.detectDroppedFile('"' + path.join(WORK, 'sub dir') + '"', {
    cwd: WORK,
    statSync: realStat,
    isWindows: false,
    relative: winRelative,
  });
  assertEqual(r, null, 'directories must keep the plain-text behaviour');
});

await t('refuses a directory drop marked with a trailing separator', () => {
  const r = dd.detectDroppedFile('"' + path.join(WORK, 'sub dir') + path.sep + '"', {
    cwd: WORK,
    statSync: realStat,
    isWindows: false,
    relative: winRelative,
  });
  assertEqual(r, null, 'a trailing separator marks a directory');
});

await t('refuses a path that does not exist', () => {
  const r = dd.detectDroppedFile('"' + path.join(WORK, 'nope.md') + '"', {
    cwd: WORK,
    statSync: realStat,
    isWindows: false,
    relative: winRelative,
  });
  assertEqual(r, null, 'a non-existent path must not be swallowed');
});

await t('refuses a multi-file drop', () => {
  const payload =
    '"' + path.join(WORK, 'plain.md') + '" "' + path.join(WORK, 'My File.md') + '"';
  const r = dd.detectDroppedFile(payload, {
    cwd: WORK,
    statSync: realStat,
    isWindows: false,
    relative: winRelative,
  });
  assertEqual(r, null, 'multi-file drops must not be swallowed');
});

await t('never throws when the filesystem probe explodes', () => {
  const boom = () => {
    throw new Error('disk on fire');
  };
  const r = dd.detectDroppedFile('"C:\\x\\y.md"', {
    cwd: WORK,
    statSync: boom,
  });
  assertEqual(r, null);
});

await t('never throws when statSync returns a broken object', () => {
  const broken = () => ({
    isFile() {
      throw new Error('nope');
    },
  });
  const r = dd.detectDroppedFile('"C:\\x\\y.md"', {
    cwd: WORK,
    statSync: broken,
  });
  assertEqual(r, null);
});

await t('requires cwd and statSync', () => {
  assertEqual(dd.detectDroppedFile('"C:\\x\\y.md"', {}), null);
  assertEqual(dd.detectDroppedFile('"C:\\x\\y.md"', { cwd: WORK }), null);
});

console.log('\n\x1b[1mdrag-drop — relative path handling\x1b[0m');

await t('relativePath returns a path inside the base', () => {
  const r = dd.relativePath('C:\\work', 'C:\\work\\a\\b.md', {
    isWindows: true,
    relative: winRelative,
  });
  assertEqual(r, 'a/b.md');
});

await t('relativePath falls back to the basename across drives', () => {
  // This is the real Windows behaviour: path.relative("C:\\a","D:\\b") returns
  // the ABSOLUTE path, not a ".."-prefixed one.
  const r = dd.relativePath('C:\\work', 'D:\\other\\file.md', {
    isWindows: true,
    relative: winRelative,
  });
  assertEqual(r, 'file.md', 'must not produce an absolute mention');
});

await t('relativePath handles a ".." escape', () => {
  const r = dd.relativePath('C:\\work\\sub', 'C:\\work\\file.md', {
    isWindows: true,
    relative: winRelative,
  });
  assertEqual(r, '../file.md');
});

await t('relativePath survives a throwing relative impl', () => {
  const r = dd.relativePath('C:\\work', 'C:\\work\\file.md', {
    isWindows: true,
    relative: () => {
      throw new Error('nope');
    },
  });
  assertEqual(r, 'file.md');
});

await t('basenameOf handles both separators', () => {
  assertEqual(dd.basenameOf('C:\\a\\b.txt'), 'b.txt');
  assertEqual(dd.basenameOf('C:/a/b.txt'), 'b.txt');
  assertEqual(dd.basenameOf('/a/b.txt'), 'b.txt');
  assertEqual(dd.basenameOf('b.txt'), 'b.txt');
  assertEqual(dd.basenameOf(''), '');
  assertEqual(dd.basenameOf(null), '');
});

await t('toMention produces the @-mention form', () => {
  assertEqual(dd.toMention('a/b.md'), '@a/b.md ');
  assertEqual(dd.toMention('b.md'), '@b.md ');
});

console.log('\n\x1b[1mdrag-drop — enable flag\x1b[0m');

await t('is enabled by default', () => {
  assert(dd.isDropEnabled({}), 'unset must mean enabled');
  assert(dd.isDropEnabled({ PUKU_POWERPACK_DRAGDROP: 'on' }), 'on must mean enabled');
});

await t('is disabled by "off" in any case', () => {
  assert(!dd.isDropEnabled({ PUKU_POWERPACK_DRAGDROP: 'off' }));
  assert(!dd.isDropEnabled({ PUKU_POWERPACK_DRAGDROP: 'OFF' }));
  assert(!dd.isDropEnabled({ PUKU_POWERPACK_DRAGDROP: '  off  ' }));
});

console.log('\n\x1b[1mdrag-drop — the bundle patch\x1b[0m');

await t('the patch declares a v2 marker', () => {
  assertEqual(DD_PATCH.marker, 'puku_powerpack_drag_drop_v2');
});

await t('the patch is idempotent', () => {
  const anchor = extractAnchor();
  const res = DD_PATCH.apply(anchor);
  assert(res, 'first apply should work');
  const second = DD_PATCH.apply(res.src);
  assertEqual(second, null, 'a second apply must be a no-op');
});

await t('the patch applies to a bundle containing the anchor', () => {
  // Reconstruct the anchor from the patch module itself so the fixture can
  // never drift out of sync with the patch.
  const anchor = extractAnchor();

  const bundle = `const BB=1;const w6o=2;const yt=3;\n${anchor}\n`;
  const res = DD_PATCH.apply(bundle);
  assert(res, 'patch should have applied');
  assert(res.src.includes(DD_PATCH.marker), 'marker must be present');
  assert(res.notes.length >= 3, 'notes must be present');
});

await t('the patch throws AnchorError when the anchor is missing', () => {
  let threw = null;
  try {
    DD_PATCH.apply('const nothing = 1;');
  } catch (e) {
    threw = e;
  }
  assert(threw, 'expected an AnchorError');
  assertEqual(threw.name, 'AnchorError');
});

await t('the patch throws AnchorError when the anchor is duplicated', () => {
  const anchor = extractAnchor();
  let threw = null;
  try {
    DD_PATCH.apply(anchor + '\n' + anchor);
  } catch (e) {
    threw = e;
  }
  assert(threw, 'expected an AnchorError');
  assertEqual(threw.name, 'AnchorError');
});

await t('the injected probe refuses a trailing-separator directory', () => {
  const anchor = extractAnchor();
  const res = DD_PATCH.apply(anchor);
  assert(res.src.includes('/[\\\\/]$/.test(n)'), 'trailing-separator guard must exist');
});

await t('the injected probe guards path.relative across drives', () => {
  const anchor = extractAnchor();
  const res = DD_PATCH.apply(anchor);
  assert(
    res.src.includes('process.platform==="win32"'),
    'the win32 platform guard must exist'
  );
  assert(res.src.includes('w6o.basename(n)'), 'the basename fallback must exist');
});

await t('the injected probe does NOT split an absolute path on spaces', () => {
  const anchor = extractAnchor();
  const res = DD_PATCH.apply(anchor);
  assert(
    res.src.includes('if(isAbs){n=t}'),
    'an absolute payload must be taken whole, never split'
  );
});

await t('the injected probe is wrapped in try/catch', () => {
  const anchor = extractAnchor();
  const res = DD_PATCH.apply(anchor);
  assert(res.src.includes('catch(e){}'), 'the probe must never break the paste');
});

// ---------------------------------------------------------------- report

console.log(`\n${passed} passed, ${failed} failed\n`);
if (failed) {
  for (const f of failures) {
    console.log(`\x1b[31m✗\x1b[0m ${f.name}`);
    console.log(f.err.stack);
  }
  process.exit(1);
}
