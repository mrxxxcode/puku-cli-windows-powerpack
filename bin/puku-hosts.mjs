#!/usr/bin/env node
/**
 * puku-hosts — the remote host / IP manager for puku-cli on Windows.
 *
 * puku-cli's settings schema declares an `sshConfigs` array, but it is a
 * SCHEMA STUB: nothing in the bundle ever reads it. So the feature lives
 * here in the powerpack, and the in-session `/pp hosts` command reads the
 * same table.
 *
 * Usage:
 *   puku-hosts                    list every known host
 *   puku-hosts list               same as above
 *   puku-hosts add <name> <host>  add a managed host entry
 *   puku-hosts rm <name>          remove a managed host entry
 *   puku-hosts show <name>        show one host's full spec
 *   puku-hosts exec <name> -- <cmd>   run a command on the remote host
 *   puku-hosts put <name> <local> <remote>   copy a file up
 *   puku-hosts get <name> <remote> <local>   copy a file down
 *   puku-hosts status             reachability dashboard for every host
 *   puku-hosts --json             machine-readable output
 *
 * SECURITY
 * --------
 * The remote-command path reuses the SAME destructive-command deny list as
 * the `pre-bash-guard.sh` hook, so `hosts exec prod -- rm -rf /` is refused
 * LOCALLY rather than being sent over the wire. The SSH client is always
 * run with `BatchMode=yes`, so it can never hang on an interactive password
 * prompt.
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
    if (fs.existsSync(path.join(c, 'lib', 'hosts.mjs'))) return c;
  }
  return path.resolve(__dirname, '..');
}

const REPO_ROOT = findRepoRoot();
const hosts = await import(pathToFileURL(path.join(REPO_ROOT, 'lib', 'hosts.mjs')).href);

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
 * Split a subcommand's arguments into positionals and flags.
 *
 * The `--` separator is NOT consumed here — `exec` and the transfer
 * commands need it to know where the remote command begins. Only a bare
 * `--` with nothing after it is dropped.
 */
function splitArgs(args) {
  const flags = [];
  const positional = [];
  let seenSeparator = false;
  for (const a of args) {
    if (!seenSeparator && a === '--') {
      seenSeparator = true;
      continue;
    }
    if (!seenSeparator && a.startsWith('-')) flags.push(a);
    else positional.push(a);
  }
  return { positional, flags };
}

// ---------------------------------------------------------------------------

function cmdList(json) {
  const all = hosts.allHosts();
  if (json) {
    console.log(JSON.stringify({ count: all.length, hosts: all }, null, 2));
    return;
  }
  if (!all.length) {
    console.log(`${c.gray}no hosts configured${c.reset}`);
    console.log(`${c.gray}add one with:  puku-hosts add prod 10.0.0.5${c.reset}`);
    return;
  }
  head(`Hosts (${all.length})`);
  for (const h of all) {
    const src = h.source === 'managed' ? `${c.cyan}managed${c.reset}` : `${c.gray}ssh-config${c.reset}`;
    const port = h.port && h.port !== 22 ? `:${h.port}` : '';
    const user = h.user ? `${h.user}@` : '';
    const tags = h.tags && h.tags.length ? ` ${c.gray}[${h.tags.join(',')}]${c.reset}` : '';
    console.log(`  ${c.bold}${h.name.padEnd(16)}${c.reset} ${user}${h.host}${port}  ${src}${tags}`);
  }
  console.log('');
}

function cmdAdd(args, json) {
  const { positional } = splitArgs(args);
  const [name, host, ...rest] = positional;
  if (!name) die('a host name is required');
  if (!host) die('a host address (IP or hostname) is required');

  // Optional trailing key=value pairs: user=root port=2222 identityFile=~/.ssh/id
  const opts = { name, host };
  for (const pair of rest) {
    const idx = pair.indexOf('=');
    if (idx < 0) continue;
    const key = pair.slice(0, idx);
    const value = pair.slice(idx + 1);
    if (key === 'user') opts.user = value;
    else if (key === 'port') opts.port = parseInt(value, 10);
    else if (key === 'identityFile' || key === 'identity') opts.identityFile = value;
    else if (key === 'tags') opts.tags = value.split(',').map((s) => s.trim()).filter(Boolean);
  }

  let entry;
  try {
    entry = hosts.upsertHost(opts);
  } catch (err) {
    die(err.message);
  }
  if (json) {
    console.log(JSON.stringify(entry, null, 2));
    return;
  }
  ok(`saved ${c.bold}${entry.name}${c.reset} ${c.gray}→${c.reset} ${entry.user ? `${entry.user}@` : ''}${entry.host}:${entry.port}`);
}

function cmdRm(args, json) {
  const { positional } = splitArgs(args);
  const [name] = positional;
  if (!name) die('a host name is required');
  const done = hosts.removeHost(name);
  if (!done) die(`no managed host named "${name}"`);
  if (json) {
    console.log(JSON.stringify({ name, removed: true }));
    return;
  }
  ok(`removed ${c.bold}${name}${c.reset}`);
}

function cmdShow(args, json) {
  const { positional } = splitArgs(args);
  const [ref] = positional;
  if (!ref) die('a host reference is required');
  const host = hosts.resolveHost(ref);
  if (!host) die(`unknown host "${ref}"`);
  if (json) {
    console.log(JSON.stringify(host, null, 2));
    return;
  }
  head(host.name);
  console.log(`  host        ${host.host}`);
  console.log(`  port        ${host.port || 22}`);
  console.log(`  user        ${host.user || '-'}`);
  console.log(`  identity    ${host.identityFile || '-'}`);
  console.log(`  proxy jump  ${host.proxyJump || '-'}`);
  console.log(`  source      ${host.source}`);
  console.log(`  tags        ${(host.tags || []).join(', ') || '-'}`);
  console.log(`\n${c.gray}ssh ${hosts.sshArgs(host).join(' ')}${c.reset}\n`);
}

/**
 * Split `--` separated arguments.
 *
 * `hosts exec prod -- rm -rf /` — everything after `--` is the remote
 * command. Without the `--`, the remaining positional args are joined.
 */
function splitCommand(args) {
  const idx = args.indexOf('--');
  if (idx >= 0) {
    return { before: args.slice(0, idx), command: args.slice(idx + 1).join(' ') };
  }
  return { before: args, command: '' };
}

function cmdExec(args, json, dry) {
  const { before, command: afterDash } = splitCommand(args);
  const [ref, ...inline] = before;
  if (!ref) die('a host reference is required');

  // `hosts exec prod -- ls -la` uses the `--` form. `hosts exec prod ls -la`
  // falls back to treating the inline tail as the command.
  let command = afterDash;
  if (!command && inline.length) command = inline.join(' ');
  if (!command) die('a command is required (use `--` before it)');

  const host = hosts.resolveHost(ref);
  if (!host) die(`unknown host "${ref}"`);

  const check = hosts.isDestructive(command);
  if (check.blocked) {
    const msg = `refused locally: the command matched a destructive pattern (${check.pattern})`;
    if (json) {
      console.log(JSON.stringify({ blocked: true, pattern: check.pattern, host: host.name }));
    } else {
      bad(msg);
      console.log(`${c.gray}the same deny list guards the local bash hook${c.reset}`);
    }
    process.exit(2);
  }

  const res = hosts.execRemote(host, command, { dryRun: dry });

  if (json) {
    console.log(JSON.stringify({ host: host.name, command, ...res }, null, 2));
  } else {
    if (res.stdout) process.stdout.write(res.stdout);
    if (res.stderr) process.stderr.write(res.stderr);
    if (!res.ok && !dry) {
      bad(`command failed on ${host.name} (exit ${res.code})`);
      process.exit(res.code || 1);
    }
  }
}

function cmdTransfer(args, json, direction, dry) {
  const { positional } = splitArgs(args);
  const [ref, ...rest] = positional;
  if (!ref) die('a host reference is required');
  if (rest.length < 2) {
    die(
      direction === 'put'
        ? 'usage: puku-hosts put <host> <local-path> <remote-path>'
        : 'usage: puku-hosts get <host> <remote-path> <local-path>'
    );
  }

  const host = hosts.resolveHost(ref);
  if (!host) die(`unknown host "${ref}"`);

  const [a, b] = rest;
  const localPath = direction === 'put' ? a : b;
  const remotePath = direction === 'put' ? b : a;

  if (direction === 'put' && !fs.existsSync(localPath)) {
    die(`no such local file: ${localPath}`);
  }

  const res = hosts.transferFile(host, localPath, remotePath, { direction, dryRun: dry });

  if (json) {
    console.log(JSON.stringify({ host: host.name, direction, localPath, remotePath, ...res }, null, 2));
    return;
  }
  if (dryRun) {
    console.log(res.stdout);
    return;
  }
  if (res.ok) {
    ok(
      direction === 'put'
        ? `copied ${c.bold}${localPath}${c.reset} → ${host.name}:${remotePath}`
        : `copied ${c.bold}${host.name}:${remotePath}${c.reset} → ${localPath}`
    );
  } else {
    bad(`transfer failed (exit ${res.code})`);
    if (res.stderr) console.log(`${c.gray}${res.stderr}${c.reset}`);
    process.exit(res.code || 1);
  }
}

async function cmdStatus(json) {
  const rows = await hosts.hostStatus();
  if (json) {
    console.log(JSON.stringify({ count: rows.length, hosts: rows }, null, 2));
    return;
  }
  if (!rows.length) {
    console.log(`${c.gray}no hosts configured${c.reset}`);
    return;
  }
  head('Host status');
  for (const r of rows) {
    const mark = r.reachable ? `${c.green}up${c.reset}` : `${c.red}down${c.reset}`;
    const time = r.reachable ? `${c.gray}${r.ms}ms${c.reset}` : `${c.gray}${r.error || '-'}${c.reset}`;
    const port = r.port && r.port !== 22 ? `:${r.port}` : '';
    console.log(`  ${c.bold}${r.name.padEnd(16)}${c.reset} ${(r.user ? `${r.user}@` : '') + r.host + port}  ${mark} ${time}`);
  }
  console.log('');
}

function cmdHelp() {
  console.log(`
${c.bold}puku-hosts${c.reset} — manage remote hosts for puku-cli

${c.bold}Usage${c.reset}
  puku-hosts                          list every known host
  puku-hosts list                     list every known host
  puku-hosts add <name> <host>        add a managed host
  puku-hosts rm <name>                remove a managed host
  puku-hosts show <name>              show one host's full spec
  puku-hosts exec <name> -- <cmd>     run a command remotely
  puku-hosts put <name> <l> <r>       copy a file up
  puku-hosts get <name> <r> <l>       copy a file down
  puku-hosts status                   reachability dashboard
  puku-hosts --json                   machine-readable output

${c.bold}Add options${c.reset}
  puku-hosts add prod 10.0.0.5 user=root port=2222 identityFile=~/.ssh/id_ed25519

${c.bold}Where hosts come from${c.reset}
  1. the managed table at ~/.puku-cli/hosts.json
  2. aliases in ~/.ssh/config
  3. a raw reference: user@host, host, or host:port

${c.bold}Safety${c.reset}
  Destructive commands are refused LOCALLY, using the same deny list as the
  bash guard hook — nothing is sent over the wire.
  SSH always runs with BatchMode=yes, so it never hangs on a password prompt.
`);
}

const argv = process.argv.slice(2);
const json = argv.includes('--json');
const dryRun = argv.includes('--dry-run');

// The FIRST non-flag argument is the subcommand. Everything after it is
// handed to the subcommand RAW, because `exec` and the transfer commands
// need to see the `--` separator and the flags that follow it.
const cmdIndex = argv.findIndex((a) => !a.startsWith('-'));
const cmd = cmdIndex >= 0 ? argv[cmdIndex] : undefined;
const rest = cmdIndex >= 0 ? argv.slice(cmdIndex + 1) : [];

switch (cmd) {
  case undefined:
  case 'help':
  case '--help':
    cmdHelp();
    break;
  case 'list':
    cmdList(json);
    break;
  case 'add':
    cmdAdd(rest, json);
    break;
  case 'rm':
  case 'remove':
    cmdRm(rest, json);
    break;
  case 'show':
    cmdShow(rest, json);
    break;
  case 'exec':
    cmdExec(rest, json, dryRun);
    break;
  case 'put':
  case 'scp':
    cmdTransfer(rest, json, 'put', dryRun);
    break;
  case 'get':
    cmdTransfer(rest, json, 'get', dryRun);
    break;
  case 'status':
    await cmdStatus(json);
    break;
  default:
    console.error(`${c.red}error:${c.reset} unknown command: ${cmd}`);
    console.log('');
    cmdHelp();
    process.exit(1);
}
