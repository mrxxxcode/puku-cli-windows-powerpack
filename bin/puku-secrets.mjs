#!/usr/bin/env node
/**
 * puku-secrets — manage puku-cli's secrets on Windows.
 *
 * puku-cli keeps its secrets in `~/.puku-cli/.credentials.json` — a PLAIN
 * TEXT file. On macOS the bundle prefers the system keychain; on Windows
 * there is no equivalent backend, so everything falls back to plaintext.
 *
 * This CLI is the front end for `lib/credentials.mjs`, which adds two
 * Windows-native backends:
 *
 *   windows-credential   the Windows Credential Manager (DPAPI-encrypted,
 *                        scoped to your account, invisible to other users)
 *   dpapi                a JSON file whose CONTENTS are encrypted with
 *                        `ProtectedData` (CurrentUser scope)
 *   plaintext            the upstream-compatible fallback (NOT encrypted)
 *
 * Usage:
 *   puku-secrets                    list the stored secret NAMES
 *   puku-secrets list               same as above
 *   puku-secrets set <name> <value> store a secret
 *   puku-secrets get <name>         print a secret value (stdout only)
 *   puku-secrets delete <name>      remove a secret
 *   puku-secrets backend            show the backends and the active one
 *   puku-secrets backend <name>     switch the active backend
 *   puku-secrets migrate <name>     copy every secret into another backend
 *   puku-secrets describe <name>    show the name + length (never the value)
 *   puku-secrets doctor             check the store's directory permissions
 *   puku-secrets --json             machine-readable output
 *
 * SECURITY
 * --------
 * Secret VALUES are never logged, never written to the console by
 * `list`/`describe`, and never included in an error message. `get` is the
 * only command that prints a value, and it prints to stdout so it can be
 * piped into another program.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function findRepoRoot() {
  const candidates = [path.resolve(__dirname, '..')];
  try {
    const pointer = path.join(
      process.env.USERPROFILE || process.env.HOME || '',
      '.puku-cli',
      'powerpack',
      'root.txt'
    );
    if (fs.existsSync(pointer)) {
      const value = fs.readFileSync(pointer, 'utf8').trim();
      if (value) candidates.unshift(path.resolve(value));
    }
  } catch {
    /* ignore */
  }
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, 'lib', 'credentials.mjs'))) return c;
  }
  return path.resolve(__dirname, '..');
}

const REPO_ROOT = findRepoRoot();
const creds = await import(
  pathToFileURL(path.join(REPO_ROOT, 'lib', 'credentials.mjs')).href
);

const C = {
  reset: '\x1b[0m', bold: '\x1b[1m', dim: '\x1b[2m',
  red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m', cyan: '\x1b[36m', gray: '\x1b[90m',
};
const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const c = new Proxy(C, { get: (t, k) => (useColor ? t[k] ?? '' : '') });

const ok = (m) => console.log(`${c.green}✓${c.reset} ${m}`);
const warn = (m) => console.log(`${c.yellow}!${c.reset} ${m}`);
const bad = (m) => console.log(`${c.red}✗${c.reset} ${m}`);
const info = (m) => console.log(`${c.gray}·${c.reset} ${m}`);
const head = (m) => console.log(`\n${c.bold}${m}${c.reset}\n`);

function die(msg, code = 1) {
  console.error(`${c.red}error:${c.reset} ${msg}`);
  process.exit(code);
}

/**
 * Read a secret value from stdin so it never appears in the shell history
 * or in the process argument list.
 */
function readStdinSecret(prompt) {
  if (!process.stdin.isTTY) {
    const fsSync = fs.readFileSync(0, 'utf8');
    return fsSync.replace(/\r?\n$/, '');
  }
  // No TTY and no piped input — fall back to an argument.
  return null;
}

function cmdList(json) {
  const names = creds.listSecrets();
  const active = creds.resolveBackend();
  if (json) {
    console.log(JSON.stringify({ backend: active.name, count: names.length, names }, null, 2));
    return;
  }
  if (!names.length) {
    console.log(`${c.gray}no secrets stored${c.reset}`);
    return;
  }
  head(`Secrets (${names.length}) — ${active.name}`);
  for (const n of names) console.log(`  ${n}`);
  console.log('');
}

function cmdSet(args, json) {
  const [name, ...rest] = args;
  if (!name) die('a secret name is required');

  let value = rest.join(' ');
  if (!value) {
    const piped = readStdinSecret();
    if (piped === null) {
      die('a secret value is required (pass it as an argument or pipe it on stdin)');
    }
    value = piped;
  }

  const done = creds.setSecret(name, value);
  if (!done) die(`could not store "${name}" in the active backend`);

  if (json) {
    console.log(JSON.stringify({ name, stored: true }));
    return;
  }
  ok(`stored ${c.bold}${name}${c.reset} ${c.gray}(${creds.resolveBackend().name})${c.reset}`);
}

function cmdGet(args, json) {
  const [name] = args;
  if (!name) die('a secret name is required');
  const value = creds.getSecret(name);
  if (value === null) die(`no secret named "${name}"`);
  if (json) {
    console.log(JSON.stringify({ name, value }));
    return;
  }
  // The value goes to stdout so it can be piped. Diagnostics go to stderr.
  process.stdout.write(value.endsWith('\n') ? value : value + '\n');
}

function cmdDelete(args, json) {
  const [name] = args;
  if (!name) die('a secret name is required');
  const done = creds.deleteSecret(name);
  if (!done) die(`no secret named "${name}"`);
  if (json) {
    console.log(JSON.stringify({ name, deleted: true }));
    return;
  }
  ok(`deleted ${c.bold}${name}${c.reset}`);
}

function cmdDescribe(args, json) {
  const [name] = args;
  if (!name) die('a secret name is required');
  const d = creds.describeSecret(name);
  if (json) {
    console.log(JSON.stringify(d, null, 2));
    return;
  }
  if (!d.present) {
    console.log(`${c.gray}${name}: not present${c.reset}`);
    return;
  }
  console.log(`${c.bold}${name}${c.reset} ${c.gray}· ${d.length} characters (value hidden)${c.reset}`);
}

function cmdBackend(args, json) {
  const target = args[0];
  const described = creds.describeBackends();
  const active = creds.resolveBackend();

  if (!target) {
    if (json) {
      console.log(JSON.stringify({ active: active.name, backends: described }, null, 2));
      return;
    }
    head('Credential backends');
    for (const b of described) {
      const mark = b.name === active.name ? `${c.green}*${c.reset}` : ' ';
      const state = b.available ? `${c.green}available${c.reset}` : `${c.gray}unavailable${c.reset}`;
      const sec = b.secure ? `${c.green}encrypted${c.reset}` : `${c.yellow}NOT encrypted${c.reset}`;
      console.log(`${mark} ${b.name.padEnd(22)} ${state}  ${sec}`);
      console.log(`  ${c.gray}${b.description}${c.reset}`);
    }
    console.log(`\n${c.gray}Switch with:  puku-secrets backend <name>${c.reset}`);
    console.log(`${c.gray}Names:        ${creds.BACKEND_NAMES.join(', ')}${c.reset}\n`);
    return;
  }

  if (!creds.BACKENDS[target]) {
    die(`unknown backend "${target}" (choose from ${creds.BACKEND_NAMES.join(', ')})`);
  }
  if (!creds.BACKENDS[target].available()) {
    die(`the ${target} backend is not available on this machine`);
  }
  creds.setBackend(target);
  if (json) {
    console.log(JSON.stringify({ backend: target }));
    return;
  }
  ok(`backend: ${c.bold}${target}${c.reset}`);
  if (target === 'plaintext') {
    warn('plaintext stores secrets unencrypted — prefer windows-credential or dpapi');
  }
}

function cmdMigrate(args, json) {
  const target = args[0];
  if (!target) die('a target backend name is required');
  if (!creds.BACKENDS[target]) {
    die(`unknown backend "${target}" (choose from ${creds.BACKEND_NAMES.join(', ')})`);
  }

  let result;
  try {
    result = creds.migrateTo(target);
  } catch (err) {
    die(err.message);
  }

  if (json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (!result.migrated.length) {
    warn('nothing to migrate — the plaintext store is empty');
    return;
  }
  ok(`migrated ${result.migrated.length} secret(s) to ${c.bold}${target}${c.reset}`);
  if (result.failed.length) {
    bad(`failed to migrate: ${result.failed.join(', ')}`);
  }
  if (result.removedPlaintext) {
    ok('removed the plaintext credentials file');
  } else {
    warn('the plaintext file was kept — not every secret migrated');
  }
}

function cmdDoctor(json) {
  const active = creds.resolveBackend();
  const perms = creds.checkDirectoryPermissions();
  const home = creds.pukuHome();

  const payload = {
    backend: active.name,
    secure: !!active.secure,
    home,
    directorySecure: perms.secure,
    directoryDetail: perms.detail,
  };

  if (json) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  head('Secret store');
  console.log(`  backend        ${active.name}${active.secure ? ` ${c.green}(encrypted)${c.reset}` : ` ${c.yellow}(plaintext)${c.reset}`}`);
  console.log(`  home           ${home}`);
  console.log(`  dir readable   ${perms.secure ? `${c.green}only your account${c.reset}` : `${c.red}other local accounts can read it${c.reset}`}`);
  if (!perms.secure) console.log(`  ${c.gray}${perms.detail}${c.reset}`);
  console.log('');
}

function cmdHelp() {
  console.log(`
${c.bold}puku-secrets${c.reset} — manage puku-cli's secrets on Windows

${c.bold}Usage${c.reset}
  puku-secrets                    list secret names
  puku-secrets list               list secret names
  puku-secrets set <n> <value>    store a secret
  puku-secrets get <n>            print a secret value to stdout
  puku-secrets delete <n>         remove a secret
  puku-secrets describe <n>       show the name + length, never the value
  puku-secrets backend            show the backends and the active one
  puku-secrets backend <name>     switch the active backend
  puku-secrets migrate <name>     copy every secret into another backend
  puku-secrets doctor             check the store's directory permissions
  puku-secrets --json             machine-readable output

${c.bold}Backends${c.reset}
  windows-credential   Windows Credential Manager (DPAPI, per-user)
  dpapi                DPAPI-encrypted file (per Windows account)
  plaintext            upstream-compatible, NOT encrypted

${c.bold}Examples${c.reset}
  puku-secrets backend dpapi
  puku-secrets migrate windows-credential
  echo "$TOKEN" | puku-secrets set github-token
  puku-secrets get github-token | pnpm publish
`);
}

const argv = process.argv.slice(2);
const json = argv.includes('--json');
const positional = argv.filter((a) => !a.startsWith('-'));

const cmd = positional[0];
const rest = positional.slice(1);

switch (cmd) {
  case undefined:
  case 'help':
  case '--help':
    cmdHelp();
    break;
  case 'list':
    cmdList(json);
    break;
  case 'set':
    cmdSet(rest, json);
    break;
  case 'get':
    cmdGet(rest, json);
    break;
  case 'delete':
  case 'rm':
    cmdDelete(rest, json);
    break;
  case 'describe':
    cmdDescribe(rest, json);
    break;
  case 'backend':
    cmdBackend(rest, json);
    break;
  case 'migrate':
    cmdMigrate(rest, json);
    break;
  case 'doctor':
    cmdDoctor(json);
    break;
  default:
    console.error(`${c.red}error:${c.reset} unknown command: ${cmd}`);
    console.log('');
    cmdHelp();
    process.exit(1);
}
