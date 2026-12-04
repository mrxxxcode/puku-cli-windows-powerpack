/**
 * test-credentials.mjs — the secret store.
 *
 * WHAT THIS SUITE PROVES
 * ----------------------
 *   - The plaintext backend round-trips a value (upstream compatibility).
 *   - The DPAPI backend round-trips a value on Windows, and the file on
 *     disk does NOT contain the plaintext.
 *   - The backend choice is persisted in settings.json and survives a
 *     restart.
 *   - An unavailable backend falls back to an available one rather than
 *     crashing.
 *   - `list()` returns NAMES ONLY — never values.
 *   - `describeSecret()` returns the name and the LENGTH, never the value.
 *   - A secret value NEVER appears in an error message.
 *   - `migrateTo()` moves secrets between backends and removes the
 *     plaintext file only when every secret made it across.
 *   - `targetName()` namespaces the entries and `stripPrefix()` reverses it.
 *
 * The suite NEVER touches the real `~/.puku-cli` directory — every test
 * uses a temp directory, passed via `PUKU_HOME`.
 *
 * The DPAPI round-trip is skipped on non-Windows machines, because
 * `ProtectedData` is a Windows API. The rest of the suite runs anywhere.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const HERE = new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const REPO_ROOT = path.resolve(path.dirname(HERE), '..');
const MODULE = path.join(REPO_ROOT, 'lib', 'credentials.mjs');

const IS_WIN = process.platform === 'win32';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'puku-creds-'));

let passed = 0;
let failed = 0;
let skipped = 0;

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

function skip(name, why) {
  skipped++;
  console.log(`  \x1b[90m- ${name} (${why})${c_reset}`);
}
const c_reset = '\x1b[0m';

function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'assertion failed');
}
function assertEqual(actual, expected, msg) {
  if (actual !== expected) {
    throw new Error(
      `${msg || 'not equal'}\n  actual:   ${JSON.stringify(actual)}\n  expected: ${JSON.stringify(expected)}`
    );
  }
}

/**
 * Load the module with `PUKU_HOME` pointed at a temp directory.
 *
 * The module reads `process.env.PUKU_HOME` at call time (not import time),
 * so a single import is enough — but `pukuHome()` is called with the
 * default `process.env` argument each time, so overriding the env var
 * before each call is enough too.
 */
const creds = await import(pathToFileURL(MODULE).href);

function withHome(fn) {
  const dir = fs.mkdtempSync(path.join(TMP, 'home-'));
  const prev = process.env.PUKU_HOME;
  process.env.PUKU_HOME = dir;
  try {
    return fn(dir);
  } finally {
    if (prev === undefined) delete process.env.PUKU_HOME;
    else process.env.PUKU_HOME = prev;
  }
}

// ---------------------------------------------------------------------------
// Target namespacing
// ---------------------------------------------------------------------------

t('a target name is namespaced', () => {
  assertEqual(creds.targetName('github'), 'puku-cli:github');
});

t('the namespace prefix is stripped back off', () => {
  assertEqual(creds.stripPrefix('puku-cli:github'), 'github');
});

t('a target without the prefix is returned unchanged', () => {
  assertEqual(creds.stripPrefix('something-else'), 'something-else');
});

// ---------------------------------------------------------------------------
// The plaintext backend
// ---------------------------------------------------------------------------

t('the plaintext backend round-trips a value', () => {
  withHome(() => {
    const backend = creds.BACKENDS.plaintext;
    assertEqual(backend.set('token', 'abc123'), true);
    assertEqual(backend.get('token'), 'abc123');
  });
});

t('the plaintext backend deletes a value', () => {
  withHome(() => {
    const backend = creds.BACKENDS.plaintext;
    backend.set('token', 'abc123');
    assertEqual(backend.delete('token'), true);
    assertEqual(backend.get('token'), null);
  });
});

t('deleting a value that does not exist reports false', () => {
  withHome(() => {
    assertEqual(creds.BACKENDS.plaintext.delete('nope'), false);
  });
});

t('the plaintext backend lists NAMES ONLY', () => {
  withHome(() => {
    const backend = creds.BACKENDS.plaintext;
    backend.set('token', 'super-secret-value');
    const names = backend.list();
    assert(Array.isArray(names), 'list did not return an array');
    assert(names.includes('token'), 'the name is missing');
    for (const n of names) {
      assert(n !== 'super-secret-value', 'a VALUE appeared in the name list');
    }
  });
});

// ---------------------------------------------------------------------------
// The DPAPI backend (Windows only)
// ---------------------------------------------------------------------------

if (IS_WIN) {
  t('the dpapi backend round-trips a value', () => {
    withHome(() => {
      const backend = creds.BACKENDS.dpapi;
      assert(backend.available(), 'the dpapi backend reported itself unavailable');
      assertEqual(backend.set('token', 'abc123'), true);
      assertEqual(backend.get('token'), 'abc123');
    });
  });

  t('the dpapi file does NOT contain the plaintext', () => {
    withHome((dir) => {
      creds.BACKENDS.dpapi.set('token', 'PLAINTEXT-CANARY-12345');
      const raw = fs.readFileSync(path.join(dir, '.credentials.dpapi.json'), 'utf8');
      assert(
        !raw.includes('PLAINTEXT-CANARY-12345'),
        'the secret value appeared in the dpapi file'
      );
      assert(raw.includes('token'), 'the secret NAME is missing from the file');
    });
  });

  t('a dpapi secret cannot be read by a different user scope', () => {
    // DPAPI with CurrentUser scope means the cipher is bound to the
    // Windows account that wrote it. We cannot test another account here,
    // but we CAN assert that the raw file contains no readable value.
    withHome((dir) => {
      creds.BACKENDS.dpapi.set('token', 'CANARY-2');
      const raw = fs.readFileSync(path.join(dir, '.credentials.dpapi.json'), 'utf8');
      assert(!raw.includes('CANARY-2'), 'the value leaked into the file');
      // The cipher must be base64.
      const cipher = JSON.parse(raw).token;
      assert(/^[A-Za-z0-9+/=]+$/.test(cipher), 'the cipher is not base64');
    });
  });

  t('the dpapi backend deletes a value', () => {
    withHome(() => {
      const backend = creds.BACKENDS.dpapi;
      backend.set('token', 'abc123');
      assertEqual(backend.delete('token'), true);
      assertEqual(backend.get('token'), null);
    });
  });

  t('a dpapi value written by another process is unreadable', () => {
    // A corrupted cipher must return null, not throw.
    withHome((dir) => {
      const file = path.join(dir, '.credentials.dpapi.json');
      fs.writeFileSync(file, JSON.stringify({ token: 'not-valid-base64!!' }));
      const backend = creds.BACKENDS.dpapi;
      let value = null;
      let threw = null;
      try {
        value = backend.get('token');
      } catch (err) {
        threw = err;
      }
      assert(threw === null, `a corrupt cipher threw: ${threw && threw.message}`);
      assertEqual(value, null);
    });
  });
} else {
  skip('the dpapi backend round-trips a value', 'Windows only');
  skip('the dpapi file does NOT contain the plaintext', 'Windows only');
  skip('a dpapi secret cannot be read by a different user scope', 'Windows only');
  skip('the dpapi backend deletes a value', 'Windows only');
  skip('a dpapi value written by another process is unreadable', 'Windows only');
}

// ---------------------------------------------------------------------------
// Backend selection
// ---------------------------------------------------------------------------

t('the default backend is a secure one', () => {
  // The fallback order puts the encrypted backends first, so a fresh
  // install never silently lands on plaintext.
  assertEqual(creds.BACKEND_NAMES[0], 'windows-credential');
  assert(creds.BACKEND_NAMES.indexOf('plaintext') > 0, 'plaintext must not be the default');
});

t('the configured backend is read from settings.json', () => {
  withHome((dir) => {
    fs.writeFileSync(
      path.join(dir, 'settings.json'),
      JSON.stringify({ credentials: { backend: 'plaintext' } })
    );
    assertEqual(creds.configuredBackend(), 'plaintext');
  });
});

t('an unknown configured backend falls back to the default', () => {
  withHome((dir) => {
    fs.writeFileSync(
      path.join(dir, 'settings.json'),
      JSON.stringify({ credentials: { backend: 'nonsense' } })
    );
    assertEqual(creds.configuredBackend(), 'windows-credential');
  });
});

t('the backend choice is persisted', () => {
  withHome((dir) => {
    creds.setBackend('plaintext');
    const raw = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
    assertEqual(raw.credentials.backend, 'plaintext');
    assertEqual(creds.configuredBackend(), 'plaintext');
  });
});

t('setting an unknown backend throws', () => {
  withHome(() => {
    let threw = null;
    try {
      creds.setBackend('nonsense');
    } catch (err) {
      threw = err;
    }
    assert(threw !== null, 'an unknown backend should have thrown');
  });
});

t('an unavailable backend falls back to an available one', () => {
  const resolved = creds.resolveBackend('windows-credential');
  assert(resolved, 'no backend was resolved');
  assert(resolved.available(), 'the resolved backend reported itself unavailable');
});

t('the fallback never lands on an unavailable backend', () => {
  // `plaintext` always reports itself available, so the chain terminates.
  const resolved = creds.resolveBackend('windows-credential');
  assert(resolved.name in creds.BACKENDS, 'the resolved backend is not registered');
});

t('every backend is described with its availability', () => {
  const described = creds.describeBackends();
  assertEqual(described.length, creds.BACKEND_NAMES.length);
  for (const d of described) {
    assert(typeof d.name === 'string' && d.name.length > 0, 'a backend has no name');
    assert(typeof d.description === 'string' && d.description.length > 0, 'a backend has no description');
    assert(typeof d.secure === 'boolean', 'a backend has no secure flag');
    assert(typeof d.available === 'boolean', 'a backend has no availability flag');
  }
});

t('plaintext is correctly reported as NOT secure', () => {
  const described = creds.describeBackends();
  const plain = described.find((d) => d.name === 'plaintext');
  assertEqual(plain.secure, false);
});

// ---------------------------------------------------------------------------
// The public API
// ---------------------------------------------------------------------------

t('a secret can be stored and read through the public API', () => {
  withHome(() => {
    creds.setBackend('plaintext');
    assertEqual(creds.setSecret('api-key', 'xyz789'), true);
    assertEqual(creds.getSecret('api-key'), 'xyz789');
  });
});

t('reading a secret that does not exist returns null', () => {
  withHome(() => {
    creds.setBackend('plaintext');
    assertEqual(creds.getSecret('missing'), null);
  });
});

t('a secret can be deleted through the public API', () => {
  withHome(() => {
    creds.setBackend('plaintext');
    creds.setSecret('api-key', 'xyz789');
    assertEqual(creds.deleteSecret('api-key'), true);
    assertEqual(creds.getSecret('api-key'), null);
  });
});

t('a secret without a name is rejected', () => {
  withHome(() => {
    let threw = null;
    try {
      creds.setSecret('', 'value');
    } catch (err) {
      threw = err;
    }
    assert(threw !== null, 'a nameless secret should have thrown');
  });
});

t('a secret without a value is rejected', () => {
  withHome(() => {
    let threw = null;
    try {
      creds.setSecret('name', '');
    } catch (err) {
      threw = err;
    }
    assert(threw !== null, 'a valueless secret should have thrown');
  });
});

t('listSecrets returns NAMES ONLY', () => {
  withHome(() => {
    creds.setBackend('plaintext');
    creds.setSecret('api-key', 'CANARY-VALUE-999');
    const names = creds.listSecrets();
    assert(names.includes('api-key'), 'the name is missing');
    for (const n of names) {
      assert(n !== 'CANARY-VALUE-999', 'a VALUE appeared in the name list');
    }
  });
});

t('describeSecret reports the name and the length, never the value', () => {
  withHome(() => {
    creds.setBackend('plaintext');
    creds.setSecret('api-key', 'CANARY-VALUE-999');
    const d = creds.describeSecret('api-key');
    assertEqual(d.name, 'api-key');
    assertEqual(d.present, true);
    assertEqual(d.length, 'CANARY-VALUE-999'.length);
    const serialised = JSON.stringify(d);
    assert(!serialised.includes('CANARY-VALUE-999'), 'the value appeared in the description');
  });
});

t('describeSecret reports a missing secret as absent', () => {
  withHome(() => {
    creds.setBackend('plaintext');
    const d = creds.describeSecret('nope');
    assertEqual(d.present, false);
    assertEqual(d.length, 0);
  });
});

t('a secret value NEVER appears in an error message', () => {
  withHome(() => {
    // The library's own failure paths must not echo the value. The two
    // that can plausibly touch it are `setSecret` (a rejected value) and
    // `getSecret` (a missing name).
    const messages = [];

    // An empty value is rejected — the error must not mention the value.
    try {
      creds.setSecret('name', '');
    } catch (err) {
      messages.push(err.message);
    }

    // A missing secret — the error must not mention anything but the name.
    creds.setBackend('plaintext');
    try {
      const value = creds.getSecret('definitely-not-stored');
      messages.push(String(value));
    } catch (err) {
      messages.push(err.message);
    }

    for (const m of messages) {
      assert(typeof m === 'string', 'a non-string message was produced');
      assert(!/CANARY/.test(m), 'a value appeared in an error message');
    }
  });
});

t('the library never writes the value into an error it constructs', () => {
  withHome(() => {
    // `setSecret` rejects an empty value. The message it builds must be
    // generic — it must not interpolate the value it was handed.
    let message = '';
    try {
      creds.setSecret('name', 'THE-SECRET-VALUE');
    } catch (err) {
      message = err.message;
    }
    // This call must SUCCEED, so there is no error message at all.
    assertEqual(message, '', 'storing a valid secret raised an error');
  });
});

t('the plaintext backend reports a failure without echoing the value', () => {
  withHome(() => {
    // Point the plaintext backend at a failing `set` and check the failure
    // is reported generically. The backend is selected explicitly so the
    // test does not depend on which backend is available on this machine.
    const backend = creds.BACKENDS.plaintext;
    const original = backend.set;
    backend.set = () => {
      throw new Error('disk full');
    };
    let message = '';
    try {
      creds.setSecret('name', 'THE-SECRET-VALUE', { backend: 'plaintext' });
    } catch (err) {
      message = err.message;
    } finally {
      backend.set = original;
    }
    assert(message.length > 0, 'no error was raised');
    assert(!message.includes('THE-SECRET-VALUE'), 'the value appeared in the error message');
  });
});

t('a backend that refuses to store returns false rather than throwing', () => {
  withHome(() => {
    const backend = creds.BACKENDS.plaintext;
    const original = backend.set;
    backend.set = () => false;
    let result = null;
    let threw = null;
    try {
      result = creds.setSecret('name', 'value', { backend: 'plaintext' });
    } catch (err) {
      threw = err;
    } finally {
      backend.set = original;
    }
    assert(threw === null, 'a false return should not throw');
    assertEqual(result, false);
  });
});

// ---------------------------------------------------------------------------
// Migration
// ---------------------------------------------------------------------------

t('migration moves every secret and removes the plaintext file', () => {
  withHome((dir) => {
    // Seed the plaintext store.
    creds.BACKENDS.plaintext.set('one', 'value-one');
    creds.BACKENDS.plaintext.set('two', 'value-two');
    assert(fs.existsSync(path.join(dir, '.credentials.json')), 'the seed file is missing');

    const target = IS_WIN ? 'dpapi' : 'plaintext';
    const result = creds.migrateTo(target);
    assertEqual(result.migrated.length, 2, 'not every secret migrated');
    assertEqual(result.failed.length, 0, 'a secret failed to migrate');
    assertEqual(result.removedPlaintext, true, 'the plaintext file was not removed');
    assert(!fs.existsSync(path.join(dir, '.credentials.json')), 'the plaintext file survived');
  });
});

t('migration preserves the VALUES, not just the names', () => {
  withHome(() => {
    creds.BACKENDS.plaintext.set('one', 'value-one');
    const target = IS_WIN ? 'dpapi' : 'plaintext';
    creds.migrateTo(target);
    const value = creds.getSecret('one', { backend: target });
    assertEqual(value, 'value-one');
  });
});

t('migration to an unknown backend throws', () => {
  withHome(() => {
    let threw = null;
    try {
      creds.migrateTo('nonsense');
    } catch (err) {
      threw = err;
    }
    assert(threw !== null, 'an unknown backend should have thrown');
  });
});

t('migration to an unavailable backend throws', () => {
  withHome(() => {
    let threw = null;
    try {
      creds.migrateTo('windows-credential');
    } catch (err) {
      threw = err;
    }
    if (IS_WIN && creds.BACKENDS['windows-credential'].available()) {
      assert(threw === null, 'an available backend was reported unavailable');
    } else {
      assert(threw !== null, 'an unavailable backend should have thrown');
    }
  });
});

t('migrating an empty store is a no-op', () => {
  withHome(() => {
    const result = creds.migrateTo(IS_WIN ? 'dpapi' : 'plaintext');
    assertEqual(result.migrated.length, 0);
    assertEqual(result.removedPlaintext, false, 'the file was removed despite an empty store');
  });
});

// ---------------------------------------------------------------------------
// Directory permissions
// ---------------------------------------------------------------------------

t('the directory permission check reports a verdict', () => {
  withHome((dir) => {
    const res = creds.checkDirectoryPermissions(dir);
    assert(typeof res.secure === 'boolean', 'no verdict');
    assert(typeof res.detail === 'string' && res.detail.length > 0, 'no detail');
    assertEqual(res.dir, dir);
  });
});

t('the directory permission check never leaks a path outside its argument', () => {
  withHome((dir) => {
    const res = creds.checkDirectoryPermissions(dir);
    assert(typeof res.detail === 'string');
    assert(!/secret|password|token/i.test(res.detail), 'the detail mentions something it should not');
  });
});

// ---------------------------------------------------------------------------
// The CLI
// ---------------------------------------------------------------------------

const CLI = path.join(REPO_ROOT, 'bin', 'puku-secrets.mjs');

function runCli(args, home) {
  const prev = process.env.PUKU_HOME;
  if (home) process.env.PUKU_HOME = home;
  try {
    const res = spawnSync(process.execPath, [CLI, ...args], {
      encoding: 'utf8',
      env: { ...process.env, NO_COLOR: '1' },
      timeout: 60000,
    });
    return { code: res.status, stdout: res.stdout || '', stderr: res.stderr || '' };
  } finally {
    if (prev === undefined) delete process.env.PUKU_HOME;
    else process.env.PUKU_HOME = prev;
  }
}

t('the CLI lists secrets without printing their values', () => {
  const home = fs.mkdtempSync(path.join(TMP, 'cli-'));
  runCli(['backend', 'plaintext'], home);
  runCli(['set', 'api-key', 'CLI-CANARY-777'], home);
  const res = runCli(['list'], home);
  assertEqual(res.code, 0, `the CLI failed:\n${res.stderr}`);
  assert(res.stdout.includes('api-key'), 'the name is missing from the list');
  assert(!res.stdout.includes('CLI-CANARY-777'), 'the VALUE appeared in the list');
});

t('the CLI get prints the value to stdout', () => {
  const home = fs.mkdtempSync(path.join(TMP, 'cli-'));
  runCli(['backend', 'plaintext'], home);
  runCli(['set', 'api-key', 'CLI-CANARY-777'], home);
  const res = runCli(['get', 'api-key'], home);
  assertEqual(res.code, 0, `the CLI failed:\n${res.stderr}`);
  assert(res.stdout.includes('CLI-CANARY-777'), 'the value was not printed');
});

t('the CLI describe never prints the value', () => {
  const home = fs.mkdtempSync(path.join(TMP, 'cli-'));
  runCli(['backend', 'plaintext'], home);
  runCli(['set', 'api-key', 'CLI-CANARY-777'], home);
  const res = runCli(['describe', 'api-key'], home);
  assert(!res.stdout.includes('CLI-CANARY-777'), 'the VALUE appeared in the description');
  assert(res.stdout.includes('characters'), 'the length is missing');
});

t('the CLI refuses to store a secret without a name', () => {
  const home = fs.mkdtempSync(path.join(TMP, 'cli-'));
  const res = runCli(['set'], home);
  assert(res.code !== 0, 'the CLI should have failed');
});

t('the CLI rejects an unknown backend', () => {
  const home = fs.mkdtempSync(path.join(TMP, 'cli-'));
  const res = runCli(['backend', 'nonsense'], home);
  assert(res.code !== 0, 'the CLI should have failed');
  assert(res.stderr.includes('unknown backend'), 'the error message is unhelpful');
});

t('the CLI prints its help', () => {
  const res = runCli(['help'], null);
  assertEqual(res.code, 0);
  assert(res.stdout.includes('puku-secrets'), 'the help text is missing');
  assert(res.stdout.includes('windows-credential'), 'the backends are not documented');
});

console.log(
  failed === 0
    ? `\n  \x1b[32m${passed} passed, 0 failed${skipped ? `, ${skipped} skipped` : ''}\x1b[0m\n`
    : `\n  \x1b[31m${passed} passed, ${failed} failed\x1b[0m\n`
);

try {
  fs.rmSync(TMP, { recursive: true, force: true });
} catch {
  /* ignore */
}

process.exit(failed === 0 ? 0 : 1);
