/**
 * lib/hosts.mjs — the host / IP manager.
 *
 * WHY THIS EXISTS
 * ---------------
 * puku-cli's settings schema declares an `sshConfigs` array:
 *
 *     sshConfigs: St(Pe({ id, name, sshHost, sshPort, sshIdentityFile, ... }))
 *
 * It is a SCHEMA STUB. Grepping the bundle for `ssh` finds only:
 *   - `ssh -T` for the GitHub auth probe,
 *   - `core.sshCommand` for git,
 *   - `/etc/ssh/ssh_config.d` directory scanning,
 *   - `known_hosts` inside an error message.
 *
 * There is no `ssh` command, no host table, and no runtime consumer of
 * `sshConfigs` at all. The schema validates settings that nothing reads.
 *
 * So this feature cannot live in the bundle as a patch — a patch can only
 * ADD to existing code. It lives here, in the powerpack, and the in-session
 * `/pp hosts` command reads the same table.
 *
 * WHAT IT DOES
 * ------------
 *   - Parses `~/.ssh/config` for `Host` aliases and their options.
 *   - Maintains a managed table in `~/.puku-cli/hosts.json` for entries the
 *     user wants to add from inside the powerpack.
 *   - Resolves a host (by alias, by table entry, or by raw host/IP) into a
 *     full connection spec.
 *   - Executes remote commands over SSH, with a deny-list check.
 *   - Transfers files with `scp`.
 *   - Reports reachability for a status dashboard.
 *
 * SECURITY
 * --------
 * The remote-command path reuses the SAME destructive-command deny list as
 * the `pre-bash-guard.sh` hook, so `hosts exec prod -- rm -rf /` is
 * refused locally rather than being sent to the remote machine.
 *
 * THIS MODULE IS PURE for everything except `execRemote`/`transferFile`,
 * which deliberately shell out. Parsing and table management never touch
 * the network.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import net from 'node:net';

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

export function pukuHome(env = process.env) {
  return env.PUKU_HOME || path.join(os.homedir(), '.puku-cli');
}

/** The managed host table. */
export function hostsPath(home = pukuHome()) {
  return path.join(home, 'hosts.json');
}

/** The user's SSH config. */
export function sshConfigPath(env = process.env) {
  return path.join(env.USERPROFILE || env.HOME || os.homedir(), '.ssh', 'config');
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function readJson(file, fallback) {
  try {
    const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

/**
 * A destructive-command deny list.
 *
 * This mirrors `templates/hooks/pre-bash-guard.sh` so that a command
 * refused locally is also refused remotely. It is a SECOND line of defence
 * — the real guard is the hook — but it stops an obvious `rm -rf` from
 * being sent over the wire at all.
 */
export const DESTRUCTIVE_PATTERNS = [
  /\brm\s+(-[a-z]*\s+)*-[a-z]*r[a-z]*f/i,
  /\brm\s+(-[a-z]*\s+)*-[a-z]*f[a-z]*r/i,
  /\bmkfs(\.[a-z0-9]+)?\b/i,
  /\bdd\s+.*of=\/dev\//i,
  /\bshutdown\b/i,
  /\breboot\b/i,
  /\bhalt\b/i,
  /\bpoweroff\b/i,
  /\binit\s+0\b/i,
  /\bchmod\s+-R\s+777\s+\//i,
  /\bchown\s+-R\b.*\s\/\s*$/i,
  // The fork bomb, in its usual shapes:
  //   :(){ :|:& };:
  //   :() { : | : & }; :
  //   .() { . | . & }; .
  /:\s*\(\s*\)\s*\{[^}]*\}\s*;?\s*[:.]/,
  /\bcurl\b[^|]*\|\s*(ba)?sh\b/i,
  /\bwget\b[^|]*\|\s*(ba)?sh\b/i,
  /\bhistory\s+-c\b/i,
  /\biptables\b.*-F\b/i,
  /\bformat\s+[a-zA-Z]:/i,
];

/**
 * Is a remote command destructive?
 *
 * @param {string} command
 * @returns {{blocked: boolean, pattern?: string}}
 */
export function isDestructive(command) {
  if (typeof command !== 'string' || command.trim() === '') {
    return { blocked: true, pattern: 'empty command' };
  }
  for (const pattern of DESTRUCTIVE_PATTERNS) {
    if (pattern.test(command)) {
      return { blocked: true, pattern: pattern.source };
    }
  }
  return { blocked: false };
}

// ---------------------------------------------------------------------------
// SSH config parsing
// ---------------------------------------------------------------------------

/**
 * Parse an OpenSSH config file.
 *
 * Handles the parts that matter for a host manager:
 *   Host, HostName, User, Port, IdentityFile, ProxyJump
 *
 * `Host` blocks can list several patterns on one line
 * (`Host alpha beta`) and can be negated (`Host !alpha`). Negated
 * patterns are ignored — they are exclusions, and resolving them
 * correctly requires the full first-match-wins rule set.
 *
 * FIELD SEMANTICS
 * ---------------
 * `host` is ALWAYS the address to connect to, and `hostname` is ALWAYS the
 * alias it was reached by. This is the opposite of OpenSSH's own naming
 * (`HostName` is the address, `Host` is the pattern), and it is deliberate:
 * every consumer in this module — `resolveHost`, `execRemote`,
 * `transferFile`, `checkReachable`, `allHosts` — reads `host.host` as the
 * address. Keeping one canonical meaning avoids a class of bug where a
 * config alias is dialled instead of its address.
 *
 * @param {string} content
 * @returns {Record<string, {host: string, hostname: string, user: string, port: number, identityFile: string, proxyJump: string}>}
 */
export function parseSshConfig(content) {
  const hosts = {};
  if (typeof content !== 'string') return hosts;

  let current = null;
  const lines = content.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const m = line.match(/^([A-Za-z][A-Za-z0-9]*)\s+(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const value = m[2].trim();

    if (key === 'host') {
      // A new Host block. Patterns may be space-separated.
      const patterns = value.split(/\s+/).filter((p) => p && !p.startsWith('!'));
      current = null;
      for (const pattern of patterns) {
        if (pattern.includes('*') || pattern.includes('?')) continue;
        hosts[pattern] = hosts[pattern] || {
          // The address defaults to the alias — OpenSSH behaves the same
          // way when no HostName is given.
          host: pattern,
          hostname: pattern,
          user: '',
          port: 22,
          identityFile: '',
          proxyJump: '',
        };
        current = hosts[pattern];
      }
      continue;
    }

    if (!current) continue;

    switch (key) {
      case 'hostname':
        // OpenSSH's HostName is the ADDRESS, so it lands in `host`.
        current.host = value;
        break;
      case 'user':
        current.user = value;
        break;
      case 'port': {
        const port = parseInt(value, 10);
        if (Number.isFinite(port) && port > 0 && port < 65536) current.port = port;
        break;
      }
      case 'identityfile':
        current.identityFile = value;
        break;
      case 'proxyjump':
        current.proxyJump = value;
        break;
      default:
        break;
    }
  }

  return hosts;
}

/**
 * Read and parse the user's SSH config.
 *
 * @param {string} [file]
 * @returns {Record<string, object>}
 */
export function readSshConfig(file = sshConfigPath()) {
  try {
    return parseSshConfig(fs.readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

// ---------------------------------------------------------------------------
// The managed table
// ---------------------------------------------------------------------------

/**
 * Read the managed host table.
 *
 * @param {string} [file]
 * @returns {Array<object>}
 */
export function readHosts(file = hostsPath()) {
  const data = readJson(file, { hosts: [] });
  return Array.isArray(data.hosts) ? data.hosts : [];
}

/**
 * Write the managed host table.
 *
 * @param {Array<object>} hosts
 * @param {string} [file]
 */
export function writeHosts(hosts, file = hostsPath()) {
  writeJson(file, { version: 1, hosts });
}

/**
 * Add or update a managed host entry.
 *
 * @param {object} entry
 * @param {string} [file]
 * @returns {object} the stored entry
 */
export function upsertHost(entry, file = hostsPath()) {
  const hosts = readHosts(file);
  const name = entry.name;
  if (!name) throw new Error('a host name is required');

  const existing = hosts.find((h) => h.name === name);
  const merged = {
    name,
    host: entry.host || (existing && existing.host) || '',
    user: entry.user || (existing && existing.user) || '',
    port: entry.port || (existing && existing.port) || 22,
    identityFile: entry.identityFile || (existing && existing.identityFile) || '',
    tags: Array.isArray(entry.tags) ? entry.tags : (existing && existing.tags) || [],
    source: 'managed',
  };
  if (!merged.host) throw new Error('a host address (IP or hostname) is required');

  const idx = hosts.findIndex((h) => h.name === name);
  if (idx >= 0) hosts[idx] = merged;
  else hosts.push(merged);

  writeHosts(hosts, file);
  return merged;
}

/**
 * Remove a managed host entry.
 *
 * @param {string} name
 * @param {string} [file]
 * @returns {boolean} true if it existed
 */
export function removeHost(name, file = hostsPath()) {
  const hosts = readHosts(file);
  const next = hosts.filter((h) => h.name !== name);
  if (next.length === hosts.length) return false;
  writeHosts(next, file);
  return true;
}

/**
 * Every known host: the managed table plus the SSH config aliases.
 *
 * @param {object} [opts]
 * @returns {Array<object>}
 */
export function allHosts(opts = {}) {
  const managed = readHosts(opts.file);
  const config = readSshConfig(opts.sshConfig);
  const seen = new Set();
  const out = [];

  for (const h of managed) {
    seen.add(h.name);
    out.push(h);
  }
  for (const [name, h] of Object.entries(config)) {
    if (seen.has(name)) continue;
    seen.add(name);
    // The map key is the alias. The parsed entry does not carry a `name`
    // field of its own, so it is added here — otherwise every SSH-config
    // host would render with an undefined name.
    out.push({ ...h, name, source: 'ssh-config', tags: [] });
  }
  return out;
}

/**
 * Resolve a host reference into a full connection spec.
 *
 * The lookup order is:
 *   1. the managed table (by exact name)
 *   2. the SSH config (by exact alias)
 *   3. a raw `user@host` / `host` / `host:port` string
 *
 * @param {string} ref
 * @param {object} [opts]
 * @returns {object|null}
 */
export function resolveHost(ref, opts = {}) {
  if (!ref) return null;

  const managed = readHosts(opts.file);
  const byName = managed.find((h) => h.name === ref);
  if (byName) return { ...byName };

  const config = readSshConfig(opts.sshConfig);
  if (config[ref]) return { ...config[ref], source: 'ssh-config' };

  // Raw: [user@]host[:port]
  let rest = ref;
  let user = '';
  if (rest.includes('@')) {
    const idx = rest.indexOf('@');
    user = rest.slice(0, idx);
    rest = rest.slice(idx + 1);
  }
  let port = 22;
  if (rest.includes(':') && !rest.includes(']')) {
    const idx = rest.lastIndexOf(':');
    const maybe = rest.slice(idx + 1);
    if (/^\d+$/.test(maybe)) {
      port = parseInt(maybe, 10);
      rest = rest.slice(0, idx);
    }
  }
  if (!rest) return null;

  return {
    name: ref,
    host: rest,
    user,
    port,
    identityFile: '',
    proxyJump: '',
    tags: [],
    source: 'inline',
  };
}

/**
 * Build the `ssh` argument list for a resolved host.
 *
 * @param {object} host
 * @returns {string[]}
 */
export function sshArgs(host) {
  const args = [];
  if (host.port && host.port !== 22) args.push('-p', String(host.port));
  if (host.identityFile) args.push('-i', host.identityFile);
  if (host.proxyJump) args.push('-J', host.proxyJump);
  // Never prompt interactively — the manager is for scripted use, and a
  // hanging password prompt in an automated context is worse than a failure.
  args.push('-o', 'BatchMode=yes');
  args.push('-o', 'StrictHostKeyChecking=accept-new');
  args.push(`${host.user ? `${host.user}@` : ''}${host.host}`);
  return args;
}

// ---------------------------------------------------------------------------
// Execution
// ---------------------------------------------------------------------------

/**
 * Run a command on a remote host.
 *
 * The destructive-command check happens LOCALLY, before anything is sent.
 *
 * @param {object} host a resolved host
 * @param {string} command
 * @param {object} [opts]
 * @param {boolean} [opts.dryRun] build the command but do not run it
 * @returns {{ok: boolean, code: number|null, stdout: string, stderr: string, blocked?: boolean}}
 */
export function execRemote(host, command, opts = {}) {
  const check = isDestructive(command);
  if (check.blocked) {
    return {
      ok: false,
      code: null,
      stdout: '',
      stderr: `refused locally: the command matched a destructive pattern (${check.pattern})`,
      blocked: true,
    };
  }

  const args = [...sshArgs(host), command];
  if (opts.dryRun) {
    return { ok: true, code: null, stdout: `ssh ${args.join(' ')}`, stderr: '' };
  }

  const res = spawnSync('ssh', args, {
    encoding: 'utf8',
    timeout: opts.timeout ?? 120000,
    // The command runs on the REMOTE machine — Git Bash's POSIX-to-Windows
    // path rewriting would corrupt it before it ever reaches the shell.
    env: { ...process.env, MSYS_NO_PATHCONV: '1', MSYS2_ARG_CONV_EXCL: '*' },
  });
  return {
    ok: res.status === 0,
    code: res.status,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
  };
}

/**
 * Copy a file to or from a remote host.
 *
 * @param {object} host
 * @param {string} localPath
 * @param {string} remotePath
 * @param {object} [opts]
 * @param {'put'|'get'} [opts.direction]
 * @returns {{ok: boolean, code: number|null, stdout: string, stderr: string}}
 */
export function transferFile(host, localPath, remotePath, opts = {}) {
  const direction = opts.direction || 'put';
  const remote = `${host.user ? `${host.user}@` : ''}${host.host}:${remotePath}`;

  let args;
  if (direction === 'put') {
    args = ['-p', String(host.port || 22)];
    if (host.identityFile) args.push('-i', host.identityFile);
    args.push('-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new');
    args.push(localPath, remote);
  } else {
    args = ['-P', String(host.port || 22)];
    if (host.identityFile) args.push('-i', host.identityFile);
    args.push('-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new');
    args.push(remote, localPath);
  }

  if (opts.dryRun) {
    return { ok: true, code: null, stdout: `scp ${args.join(' ')}`, stderr: '' };
  }

  const res = spawnSync('scp', args, {
    encoding: 'utf8',
    timeout: opts.timeout ?? 300000,
    // Git Bash (MSYS2) rewrites POSIX-looking arguments into Windows paths
    // before they reach the program — so a remote path of `/tmp/x` arrives
    // as `C:/Users/.../Temp/x`. The remote side is not this machine, so the
    // translation must be disabled.
    env: { ...process.env, MSYS_NO_PATHCONV: '1', MSYS2_ARG_CONV_EXCL: '*' },
  });
  return {
    ok: res.status === 0,
    code: res.status,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
  };
}

/**
 * Check whether a host's SSH port accepts connections.
 *
 * A plain TCP connect — no authentication, no banner parsing. It answers
 * "is this machine up and the port open", which is what a status dashboard
 * needs.
 *
 * @param {object} host
 * @param {object} [opts]
 * @param {number} [opts.timeout] in milliseconds
 * @returns {Promise<{reachable: boolean, ms: number|null, error: string|null}>}
 */
export function checkReachable(host, opts = {}) {
  const timeout = opts.timeout ?? 3000;
  const port = host.port || 22;

  return new Promise((resolve) => {
    const started = Date.now();
    const socket = new net.Socket();
    let settled = false;

    const finish = (reachable, error) => {
      if (settled) return;
      settled = true;
      try {
        socket.destroy();
      } catch {
        /* ignore */
      }
      resolve({ reachable, ms: reachable ? Date.now() - started : null, error });
    };

    socket.setTimeout(timeout);
    socket.once('connect', () => finish(true, null));
    socket.once('timeout', () => finish(false, 'timed out'));
    socket.once('error', (err) => finish(false, err.code || err.message));

    try {
      socket.connect(port, host.host);
    } catch (err) {
      finish(false, err.message);
    }
  });
}

/**
 * Check every known host and return a status report.
 *
 * @param {object} [opts]
 * @returns {Promise<Array<object>>}
 */
export async function hostStatus(opts = {}) {
  const hosts = allHosts(opts);
  const out = [];
  for (const h of hosts) {
    const status = await checkReachable(h, opts);
    out.push({
      name: h.name,
      host: h.host,
      port: h.port || 22,
      user: h.user || '',
      source: h.source || 'managed',
      tags: h.tags || [],
      reachable: status.reachable,
      ms: status.ms,
      error: status.error,
    });
  }
  return out;
}

/**
 * Render the status report as a plain-text table.
 *
 * @param {Array<object>} rows
 * @returns {string}
 */
export function formatStatus(rows) {
  if (!rows.length) return 'No hosts configured.';

  const header = ['NAME', 'HOST', 'PORT', 'USER', 'STATUS', 'TIME'];
  const body = rows.map((r) => [
    r.name,
    r.host,
    String(r.port),
    r.user || '-',
    r.reachable ? 'up' : 'down',
    r.ms !== null ? `${r.ms}ms` : (r.error || '-'),
  ]);

  const widths = header.map((h, i) =>
    Math.max(h.length, ...body.map((row) => row[i].length))
  );

  const line = (cells) => cells.map((c, i) => c.padEnd(widths[i])).join('  ').trimEnd();
  return [line(header), line(widths.map((w) => '-'.repeat(w))), ...body.map(line)].join('\n');
}
