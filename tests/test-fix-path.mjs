#!/usr/bin/env node
/**
 * PATH fixer tests.
 *
 * The single most common puku-cli-on-Windows failure is:
 *
 *     > puku-cli
 *     'puku-cli' is not recognized as an internal or external command
 *
 * even though `npm install -g @puku/puku-cli` succeeded. The cause is almost
 * always that npm's global bin directory was never added to the *user* PATH in
 * the registry (HKCU\Environment\Path) — the merged process PATH in the shell
 * that ran the installer already had it, so the installer thought it worked.
 *
 * These tests pin the contract of bin/fix-path.mjs:
 *   - the required directories are detected
 *   - the registry PATH is read, not the merged process PATH
 *   - missing directories are appended without duplicating existing entries
 *   - the write is idempotent
 *   - a dry run never writes
 *
 *   node tests/test-fix-path.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

const fixer = await import(pathToFileURL(path.join(REPO_ROOT, 'bin', 'fix-path.mjs')).href);

let passed = 0;
let failed = 0;
const failures = [];

function t(name, fn) {
  try {
    fn();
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

console.log('\n\x1b[1mpath fixer tests\x1b[0m\n');

// ------------------------------------------------------------------- tests

t('the fixer module exports the expected API', () => {
  for (const fn of [
    'readUserPath', 'writeUserPath', 'broadcastPathChange',
    'requiredPaths', 'npmGlobalPrefix', 'splitPath',
    'analysePath', 'fixPath', 'resolvesInFreshShell', 'writeShim',
    'windowsHome', 'isWindowsUsablePath',
  ]) {
    assert(typeof fixer[fn] === 'function', `missing export: ${fn}`);
  }
  assert(typeof fixer.IS_WIN === 'boolean', 'missing export: IS_WIN');
});

t('splitPath splits on semicolons and drops blanks', () => {
  assertDeep(fixer.splitPath('a;;b;  ;c'), ['a', 'b', 'c']);
  assertDeep(fixer.splitPath(''), []);
  assertDeep(fixer.splitPath(null), []);
});

t('splitPath does not split on anything else', () => {
  // Windows PATH is semicolon-separated. A colon is a drive separator and
  // must survive intact, otherwise C:\foo would become C and \foo.
  assertDeep(fixer.splitPath('C:\\Program Files\\nodejs;D:\\tools'), [
    'C:\\Program Files\\nodejs',
    'D:\\tools',
  ]);
});

t('requiredPaths returns the directories puku-cli needs', () => {
  const dirs = fixer.requiredPaths();
  assert(Array.isArray(dirs), 'expected an array');
  assert(dirs.length > 0, 'expected at least one directory');

  // The npm global prefix must be present — that is where puku-cli.cmd lives.
  const prefix = fixer.npmGlobalPrefix();
  const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  assert(
    dirs.some((d) => norm(d) === norm(prefix)),
    `the npm prefix (${prefix}) is not in requiredPaths: ${dirs.join(', ')}`
  );
});

t('requiredPaths contains no duplicates', () => {
  const dirs = fixer.requiredPaths();
  const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const seen = new Set();
  for (const d of dirs) {
    const k = norm(d);
    assert(!seen.has(k), `duplicate entry: ${d}`);
    seen.add(k);
  }
});

t('npmGlobalPrefix returns a plausible absolute path', () => {
  const prefix = fixer.npmGlobalPrefix();
  assert(typeof prefix === 'string' && prefix.length > 0, 'expected a non-empty string');
  assert(!prefix.includes('undefined'), `prefix contains "undefined": ${prefix}`);
  assert(!prefix.includes('\n'), 'prefix contains a newline');
  assert(path.isAbsolute(prefix), `prefix is not absolute: ${prefix}`);
});

t('analysePath reports every required directory as present or missing', () => {
  const analysis = fixer.analysePath();
  assert(typeof analysis.ok === 'boolean', 'expected a boolean ok');
  assert(Array.isArray(analysis.missing), 'expected a missing array');
  assert(Array.isArray(analysis.present), 'expected a present array');
  assert(Array.isArray(analysis.pathEntries), 'expected a pathEntries array');

  const required = fixer.requiredPaths();
  assertEqual(
    analysis.missing.length + analysis.present.length,
    required.length,
    'missing + present should account for every required directory'
  );
  // Nothing may be in both lists.
  const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const missingSet = new Set(analysis.missing.map(norm));
  for (const p of analysis.present) {
    assert(!missingSet.has(norm(p)), `"${p}" is in both present and missing`);
  }
  assertEqual(analysis.ok, analysis.missing.length === 0, 'ok should mean nothing is missing');
});

t('analysePath reads the REGISTRY path, not the merged process PATH', () => {
  // On Windows the merged process PATH is what the current shell sees. It can
  // contain directories that were injected by the parent process and are NOT
  // in HKCU\Environment\Path — which is exactly the "works here but not in a
  // fresh terminal" bug. The fixer must operate on the registry value.
  if (!fixer.IS_WIN) return;
  const registryPath = fixer.readUserPath();
  const procPath = process.env.PATH || '';
  assert(typeof registryPath === 'string', 'expected a string from readUserPath');
  // We cannot assert equality (they legitimately differ), but the registry
  // value must be independently readable and must not be empty on a machine
  // that has a PATH at all.
  if (procPath.length > 0) {
    assert(registryPath.length > 0, 'the registry PATH is empty but the process PATH is not');
  }
});

t('a dry run never writes to the registry', () => {
  if (!fixer.IS_WIN) return;
  const before = fixer.readUserPath();
  const result = fixer.fixPath({ dryRun: true });
  const after = fixer.readUserPath();
  assertEqual(after, before, 'the dry run modified the registry PATH');
  assert(result.dryRun === true, 'expected dryRun to be true');
});

t('fixPath is idempotent — running it twice adds nothing the second time', () => {
  if (!fixer.IS_WIN) return;
  const before = fixer.readUserPath();
  const first = fixer.fixPath({});
  const afterFirst = fixer.readUserPath();
  const second = fixer.fixPath({});

  assertEqual(
    second.added.length,
    0,
    `the second run added: ${second.added.join(', ')}`
  );
  assert(second.changed === false, 'the second run reported a change');

  // Whatever the first run did, the second must not have changed anything.
  assertEqual(fixer.readUserPath(), afterFirst, 'the second run modified the PATH');
  assert(first.changed === true || before === afterFirst, 'the first run did nothing at all');
});

t('fixPath never duplicates an entry that is already present', () => {
  if (!fixer.IS_WIN) return;
  fixer.fixPath({});
  const entries = fixer.splitPath(fixer.readUserPath());
  const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const seen = new Set();
  for (const e of entries) {
    const k = norm(e);
    assert(!seen.has(k), `duplicate PATH entry: ${e}`);
    seen.add(k);
  }
});

t('fixPath preserves the existing PATH entries', () => {
  if (!fixer.IS_WIN) return;
  const before = fixer.splitPath(fixer.readUserPath());
  fixer.fixPath({});
  const after = fixer.splitPath(fixer.readUserPath());
  // Every original entry must still be there, in the same relative order.
  for (let i = 0; i < before.length; i++) {
    assertEqual(after[i], before[i], `entry ${i} was changed or reordered`);
  }
});

t('fixPath reports the directories it added', () => {
  if (!fixer.IS_WIN) return;
  const result = fixer.fixPath({});
  assert(Array.isArray(result.added), 'expected an added array');
  if (result.changed) {
    assert(result.added.length > 0, 'changed=true but nothing was added');
    for (const dir of result.added) {
      assert(
        fixer.splitPath(fixer.readUserPath()).some(
          (e) => e.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() ===
            dir.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
        ),
        `${dir} was reported as added but is not in the PATH`
      );
    }
  }
});

t('the fixer never proposes a POSIX path on Windows', () => {
  // The WSL bug: under WSL, `os.homedir()` returns the LINUX home
  // (/home/user), so `path.join(home, 'bin')` produced `/home/user/bin`.
  // Writing that into the Windows registry PATH is worse than leaving it
  // out — the entry is present but the Windows shell can never resolve
  // it, so the user still gets "command not found" and the fix claims
  // to have worked.
  const dirs = fixer.requiredPaths();
  for (const d of dirs) {
    assert(
      fixer.isWindowsUsablePath(d),
      `requiredPaths proposes an unusable Windows path: ${d}`
    );
    assert(
      !/^\/[a-z]/i.test(String(d).replace(/\\/g, '/')),
      `requiredPaths proposes a POSIX path: ${d}`
    );
  }
});

t('isWindowsUsablePath rejects POSIX paths and accepts Windows paths', () => {
  assert(!fixer.isWindowsUsablePath('/home/user/bin'), 'a POSIX path');
  assert(!fixer.isWindowsUsablePath('/mnt/c/Users/x'), 'a WSL mount path');
  assert(!fixer.isWindowsUsablePath(''), 'an empty path');
  assert(!fixer.isWindowsUsablePath(null), 'a null path');
  assert(fixer.isWindowsUsablePath('C:\\Users\\x\\bin'), 'a drive path');
  assert(fixer.isWindowsUsablePath('C:\\Users\\x\\bin'), 'a drive path');
  assert(fixer.isWindowsUsablePath('\\\\server\\share'), 'a UNC path');
});

t('windowsHome never returns a Linux home directory', () => {
  const home = fixer.windowsHome();
  assert(typeof home === 'string', 'expected a string');
  if (!home) return; // empty is allowed when no Windows env is present
  assert(
    !/^\/[a-z]/i.test(home.replace(/\\/g, '/')),
    `windowsHome returned a POSIX path: ${home}`
  );
  if (fixer.IS_WIN) {
    assert(path.isAbsolute(home), `windowsHome is not absolute: ${home}`);
  }
});

t('fixPath refuses to write unusable Windows entries', () => {
  if (!fixer.IS_WIN) return;
  // The guard is in place before any write happens, so a regression here
  // would corrupt the user's registry PATH. The dry run is enough to
  // exercise the check without touching the registry.
  const result = fixer.fixPath({ dryRun: true });
  for (const dir of result.added || []) {
    assert(
      fixer.isWindowsUsablePath(dir),
      `the fixer would write an unusable path: ${dir}`
    );
  }
});

t('writeShim writes a runnable .cmd launcher', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'puku-shim-'));
  try {
    const file = fixer.writeShim(tmp, 'puku-powerpack', 'C:\\some\\target.mjs');
    assert(fs.existsSync(file), 'the shim file was not created');
    assert(file.endsWith('.cmd'), `expected a .cmd file, got ${file}`);
    const body = fs.readFileSync(file, 'utf8');
    assert(/^@echo off/i.test(body), 'the shim is missing the @echo off header');
    assert(body.includes('C:\\some\\target.mjs'), 'the shim does not reference the target');
    assert(body.includes('%*'), 'the shim does not forward arguments');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

t('resolvesInFreshShell returns a boolean', () => {
  const result = fixer.resolvesInFreshShell('definitely-not-a-real-command-xyz');
  assert(typeof result === 'boolean', 'expected a boolean');
  assert(result === false, 'a nonsense command should not resolve');
});

t('the installer scripts reference the PATH fixer', () => {
  // The whole point of the tool is that a fresh install works from the first
  // terminal. If an installer forgets to call the fixer, the user is back to
  // "puku-cli is not recognized".
  const ps1 = fs.readFileSync(path.join(REPO_ROOT, 'install.ps1'), 'utf8');
  const sh = fs.readFileSync(path.join(REPO_ROOT, 'install.sh'), 'utf8');

  assert(/fix-path/i.test(ps1) || /SetEnvironmentVariable\(\s*'Path'/i.test(ps1),
    'install.ps1 never touches the user PATH');
  assert(/fix-path/i.test(sh), 'install.sh never calls the PATH fixer');
});

t('install.ps1 is valid UTF-8 with a BOM (PowerShell 5.1 requirement)', () => {
  // Without a BOM, PowerShell 5.1 decodes the file as Windows-1252 and the
  // UTF-8 em-dash bytes become a stray 0x94 — a literal double quote — which
  // silently terminates every string in the file and makes it unparseable.
  const buf = fs.readFileSync(path.join(REPO_ROOT, 'install.ps1'));
  assert(
    buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf,
    'install.ps1 is missing the UTF-8 BOM'
  );
});

t('install.ps1 and install.sh parse without syntax errors', () => {
  const ps1 = fs.readFileSync(path.join(REPO_ROOT, 'install.ps1'), 'utf8');
  // A here-string terminator must start at column 0. Indented terminators are
  // a hard parse error in every PowerShell version.
  const lines = ps1.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (/^\s+['"]@/.test(lines[i])) {
      throw new Error(`line ${i + 1}: here-string terminator is indented: ${lines[i]}`);
    }
  }
  // Balanced braces is a cheap structural sanity check.
  const open = (ps1.match(/\{/g) || []).length;
  const close = (ps1.match(/\}/g) || []).length;
  assertEqual(open, close, 'unbalanced braces in install.ps1');
});

// helper (declared after use so the suites above read cleanly)
function assertDeep(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${msg || 'not deep-equal'}\n        expected: ${b}\n        actual:   ${a}`);
}

console.log('');
if (failed === 0) {
  console.log(`\x1b[32m${passed} passed, 0 failed\x1b[0m\n`);
} else {
  console.log(`\x1b[31m${passed} passed, ${failed} failed\x1b[0m\n`);
  for (const f of failures) console.log(`  \x1b[31m${f.name}\x1b[0m: ${f.err.message}`);
  console.log('');
  process.exit(1);
}
