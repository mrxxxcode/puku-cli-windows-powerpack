#!/usr/bin/env node
/**
 * puku-powerpack — main CLI for the puku-cli Windows Powerpack.
 *
 * Commands:
 *   init          install config templates into ~/.puku-cli (idempotent)
 *   status        show what is installed, patched, and enabled
 *   doctor        diagnose the installation and report problems
 *   apply <pack>  apply a permission pack (safe-default | autopilot | readonly)
 *   patch         apply / check / restore bundle patches
 *   list          list installed packs, skills, agents, hooks, MCP servers
 *   uninstall     restore the bundle and remove installed files
 *   help          show this help
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Locate the toolkit root.
 *
 * This file may run from two places:
 *   1. Inside the repo (e.g. `node bin/puku-powerpack.mjs`) — the root is
 *      the parent of `bin/`.
 *   2. Installed as a shim in `~/bin` — then the repo is elsewhere, so we
 *      read the pointer the installer writes.
 *
 * `PUKU_POWERPACK_HOME` always wins, so a user can point at a checkout.
 */
function findRepoRoot() {
  const candidates = [];

  if (process.env.PUKU_POWERPACK_HOME) {
    candidates.push(path.resolve(process.env.PUKU_POWERPACK_HOME));
  }

  // Sibling of the script: <root>/bin/puku-powerpack.mjs
  candidates.push(path.resolve(__dirname, '..'));

  // The installer writes the absolute repo path into this pointer file.
  try {
    const pointer = path.join(os.homedir(), '.puku-cli', 'powerpack', 'root.txt');
    if (fs.existsSync(pointer)) {
      const value = fs.readFileSync(pointer, 'utf8').trim();
      if (value) candidates.push(path.resolve(value));
    }
  } catch {
    /* ignore */
  }

  for (const c of candidates) {
    try {
      const marker = path.join(c, 'patch', 'patcher.mjs');
      if (fs.existsSync(marker)) return c;
    } catch {
      /* keep looking */
    }
  }

  // Last resort: the script's own parent directory.
  return path.resolve(__dirname, '..');
}

const REPO_ROOT = findRepoRoot();

// Reuse the patcher's marker logic so status/doctor/patch always agree.
const patcher = await import(pathToFileURL(path.join(REPO_ROOT, 'patch', 'patcher.mjs')).href);
const markerPath = patcher.markerPath;

// PATH fixing lives in its own module so the installer can reuse it.
const pathFixer = await import(pathToFileURL(path.join(REPO_ROOT, 'bin', 'fix-path.mjs')).href);

const PUKU_HOME = process.env.PUKU_HOME || path.join(os.homedir(), '.puku-cli');
const TEMPLATES = path.join(REPO_ROOT, 'templates');
const IS_WIN = process.platform === 'win32';

// ---------------------------------------------------------------- utilities

const C = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  cyan: '\x1b[36m',
  gray: '\x1b[90m',
};

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const c = new Proxy(C, {
  get: (t, k) => (useColor ? t[k] ?? '' : ''),
});

const ok = (m) => console.log(`${c.green}✓${c.reset} ${m}`);
const warn = (m) => console.log(`${c.yellow}!${c.reset} ${m}`);
const bad = (m) => console.log(`${c.red}✗${c.reset} ${m}`);
const info = (m) => console.log(`${c.gray}·${c.reset} ${m}`);
const head = (m) => console.log(`\n${c.bold}${m}${c.reset}`);
const kv = (k, v) => console.log(`  ${c.gray}${k.padEnd(20)}${c.reset} ${v}`);

function die(msg, code = 1) {
  console.error(`${c.red}error:${c.reset} ${msg}`);
  process.exit(code);
}

function readJson(file, fallback = null) {
  try {
    const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, null, 2) + '\n', 'utf8');
}

function exists(p) {
  try {
    fs.accessSync(p);
    return true;
  } catch {
    return false;
  }
}

function copyRecursive(src, dest, onFile) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyRecursive(s, d, onFile);
    else if (entry.isFile()) {
      fs.copyFileSync(s, d);
      onFile?.(d);
    }
  }
}

function backupFile(file) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = path.join(PUKU_HOME, 'backups', `${path.basename(file)}.${stamp}.bak`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(file, dest);
  return dest;
}

/** Strip the `$comment*` documentation keys from a template. */
function stripComments(obj) {
  if (Array.isArray(obj)) return obj.map(stripComments);
  if (obj && typeof obj === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      if (k.startsWith('$comment')) continue;
      out[k] = stripComments(v);
    }
    return out;
  }
  return obj;
}

/**
 * Merge a template's `permissions` / `hooks` into an existing settings object.
 * - Scalars: template wins when explicitly set
 * - Arrays: template entries are unioned with existing ones, existing first
 * - Objects: recursed
 */
function mergeInto(base, incoming) {
  if (Array.isArray(incoming)) {
    const existing = Array.isArray(base) ? base : [];
    const seen = new Set(existing.map((x) => JSON.stringify(x)));
    const merged = existing.slice();
    for (const item of incoming) {
      const k = JSON.stringify(item);
      if (!seen.has(k)) {
        merged.push(item);
        seen.add(k);
      }
    }
    return merged;
  }
  if (incoming && typeof incoming === 'object') {
    const out = base && typeof base === 'object' && !Array.isArray(base) ? { ...base } : {};
    for (const [k, v] of Object.entries(incoming)) out[k] = mergeInto(out[k], v);
    return out;
  }
  return incoming;
}

// ------------------------------------------------------------ bundle lookup

function findBundle() {
  if (process.env.PUKU_CLI_BUNDLE && exists(process.env.PUKU_CLI_BUNDLE)) {
    return process.env.PUKU_CLI_BUNDLE;
  }
  const roots = [];
  if (IS_WIN) {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    roots.push(path.join(appData, 'npm', 'node_modules', '@puku', 'puku-cli', 'dist', 'cli.mjs'));
    roots.push(path.join(appData, 'npm', 'node_modules', '@puku', 'puku-cli', 'dist', 'index.js'));
  } else {
    roots.push('/usr/local/lib/node_modules/@puku/puku-cli/dist/cli.mjs');
    roots.push('/usr/lib/node_modules/@puku/puku-cli/dist/cli.mjs');
  }
  try {
    const home = path.join(os.homedir(), '.npm-global', 'lib', 'node_modules', '@puku', 'puku-cli', 'dist', 'cli.mjs');
    roots.push(home);
  } catch {
    /* ignore */
  }
  for (const r of roots) if (exists(r)) return r;
  return null;
}

function which(cmd) {
  // `where` on Windows may resolve to a .cmd wrapper, so run it through cmd.exe.
  const res = IS_WIN
    ? spawnSync('cmd', ['/c', 'where', cmd], { encoding: 'utf8' })
    : spawnSync('which', [cmd], { encoding: 'utf8' });
  if (res.status !== 0) return null;
  const line = (res.stdout || '').split(/\r?\n/).find(Boolean);
  return line ? line.trim() : null;
}

/**
 * Locate the real `puku-cli` launcher that npm installed.
 *
 * npm creates two files next to each other:
 *   puku-cli      — a POSIX shell script (works under bash)
 *   puku-cli.cmd  — a Windows batch wrapper (works under cmd.exe/PowerShell)
 *
 * We want the .cmd one on Windows so the shim we generate behaves the same
 * way the user would expect, including argument quoting.
 */
function findCliExecutable() {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const npmDir = path.join(appData, 'npm');
  const cmd = path.join(npmDir, 'puku-cli.cmd');
  if (exists(cmd)) return cmd;
  const sh = path.join(npmDir, 'puku-cli');
  if (exists(sh)) return sh;
  // Fall back to whatever `where` finds.
  const found = which('puku-cli');
  if (found && exists(found)) return found;
  return null;
}

// ------------------------------------------------------------------ commands

async function cmdInit(args) {
  const flags = parseFlags(args);
  head('puku-powerpack init');
  const settingsFile = path.join(PUKU_HOME, 'settings.json');
  const existing = readJson(settingsFile, {});
  const template = readJson(path.join(TEMPLATES, 'settings.user.json'), {});
  if (!template) die('templates/settings.user.json not found — is the repo complete?');

  const clean = stripComments(template);
  let changed = false;

  // Merge permissions and hooks into the user's existing settings.
  const merged = { ...existing };
  for (const key of ['permissions', 'hooks', 'attribution', 'defaultShell']) {
    if (clean[key] === undefined) continue;
    if (key === 'defaultShell' && flags.shell) {
      merged[key] = flags.shell;
      changed = true;
      continue;
    }
    const before = JSON.stringify(merged[key]);
    merged[key] = mergeInto(merged[key], clean[key]);
    if (JSON.stringify(merged[key]) !== before) changed = true;
  }
  if (flags.shell) merged.defaultShell = flags.shell;

  // Preserve a user-authored defaultShell unless overridden.
  if (!flags.shell && existing.defaultShell === undefined && clean.defaultShell !== undefined) {
    merged.defaultShell = clean.defaultShell;
  }

  if (!exists(settingsFile)) {
    fs.mkdirSync(PUKU_HOME, { recursive: true });
    fs.writeFileSync(settingsFile, JSON.stringify(merged, null, 2) + '\n', 'utf8');
    ok(`created ${settingsFile}`);
    changed = true;
  } else if (changed) {
    backupFile(settingsFile);
    fs.writeFileSync(settingsFile, JSON.stringify(merged, null, 2) + '\n', 'utf8');
    ok(`updated ${settingsFile} (existing values preserved)`);
  } else {
    ok(`${settingsFile} already up to date`);
  }

  // Hooks
  const hooksSrc = path.join(TEMPLATES, 'hooks');
  const hooksDest = path.join(PUKU_HOME, 'hooks');
  if (exists(hooksSrc)) {
    fs.mkdirSync(hooksDest, { recursive: true });
    for (const f of fs.readdirSync(hooksSrc)) {
      const dest = path.join(hooksDest, f);
      const src = path.join(hooksSrc, f);
      const srcStat = fs.statSync(src);
      let same = false;
      if (exists(dest)) {
        const destStat = fs.statSync(dest);
        same = destStat.size === srcStat.size && fs.readFileSync(dest, 'utf8') === fs.readFileSync(src, 'utf8');
      }
      if (same) {
        info(`hooks/${f} (unchanged)`);
        continue;
      }
      if (exists(dest)) backupFile(dest);
      fs.copyFileSync(src, dest);
      try {
        fs.chmodSync(dest, 0o755);
      } catch {
        /* no-op on Windows */
      }
      ok(`hooks/${f}`);
    }
  }

  // Skills
  const skillsSrc = path.join(TEMPLATES, 'skills');
  const skillsDest = path.join(PUKU_HOME, 'skills');
  if (exists(skillsSrc)) {
    for (const name of fs.readdirSync(skillsSrc)) {
      const src = path.join(skillsSrc, name);
      const dest = path.join(skillsDest, name);
      if (!fs.statSync(src).isDirectory()) continue;
      fs.mkdirSync(dest, { recursive: true });
      const file = path.join(dest, 'SKILL.md');
      if (exists(file)) {
        if (fs.readFileSync(file, 'utf8') === fs.readFileSync(path.join(src, 'SKILL.md'), 'utf8')) {
          info(`skills/${name} (unchanged)`);
          continue;
        }
        backupFile(file);
      }
      fs.copyFileSync(path.join(src, 'SKILL.md'), file);
      ok(`skills/${name}`);
    }
  }

  // Agents
  const agentsSrc = path.join(TEMPLATES, 'agents');
  const agentsDest = path.join(PUKU_HOME, 'agents');
  if (exists(agentsSrc)) {
    fs.mkdirSync(agentsDest, { recursive: true });
    for (const f of fs.readdirSync(agentsSrc)) {
      const dest = path.join(agentsDest, f);
      if (exists(dest)) {
        if (fs.readFileSync(dest, 'utf8') === fs.readFileSync(path.join(agentsSrc, f), 'utf8')) {
          info(`agents/${f} (unchanged)`);
          continue;
        }
        backupFile(dest);
      }
      fs.copyFileSync(path.join(agentsSrc, f), dest);
      ok(`agents/${f}`);
    }
  }

  // Keybindings
  const kbSrc = path.join(TEMPLATES, 'keybindings.json');
  const kbDest = path.join(PUKU_HOME, 'keybindings.json');
  if (exists(kbSrc)) {
    if (exists(kbDest)) {
      if (fs.readFileSync(kbDest, 'utf8') === fs.readFileSync(kbSrc, 'utf8')) info('keybindings.json (unchanged)');
      else {
        backupFile(kbDest);
        fs.copyFileSync(kbSrc, kbDest);
        ok('keybindings.json');
      }
    } else {
      fs.copyFileSync(kbSrc, kbDest);
      ok('keybindings.json');
    }
  }

  // MCP example
  const mcpSrc = path.join(TEMPLATES, 'mcp.example.json');
  const mcpDest = path.join(PUKU_HOME, 'mcp.example.json');
  if (exists(mcpSrc) && !exists(mcpDest)) {
    fs.copyFileSync(mcpSrc, mcpDest);
    ok('mcp.example.json (disabled by default — edit to enable)');
  }

  // Packs
  const packsSrc = path.join(TEMPLATES, 'packs');
  const packsDest = path.join(PUKU_HOME, 'packs');
  if (exists(packsSrc)) {
    fs.mkdirSync(packsDest, { recursive: true });
    for (const f of fs.readdirSync(packsSrc)) {
      const dest = path.join(packsDest, f);
      if (exists(dest)) {
        info(`packs/${f} (unchanged)`);
        continue;
      }
      fs.copyFileSync(path.join(packsSrc, f), dest);
      ok(`packs/${f}`);
    }
  }

  // Bin shims
  const binDest = process.env.PUKU_POWERPACK_BIN || path.join(os.homedir(), 'bin');
  fs.mkdirSync(binDest, { recursive: true });

  // Record where the toolkit lives, so the shims in ~/bin can find
  // patch/ and templates/ no matter where they are invoked from.
  const pointerFile = path.join(PUKU_HOME, 'powerpack', 'root.txt');
  fs.mkdirSync(path.dirname(pointerFile), { recursive: true });
  const pointerValue = REPO_ROOT + '\n';
  if (!exists(pointerFile) || fs.readFileSync(pointerFile, 'utf8') !== pointerValue) {
    fs.writeFileSync(pointerFile, pointerValue, 'utf8');
    ok(`recorded toolkit location → ${pointerFile}`);
  } else {
    info(`toolkit location unchanged`);
  }

  for (const name of ['puku-mode', 'puku-mouse', 'puku-powerpack']) {
    const src = path.join(REPO_ROOT, 'bin', `${name}.mjs`);
    if (!exists(src)) continue;

    // The extension-less file is the POSIX entry point. It is a tiny bash
    // launcher rather than a copy, so the installed file never drifts from
    // the repo and stays readable.
    const bashDest = path.join(binDest, name);
    const bashBody = [
      '#!/usr/bin/env bash',
      '# Generated by puku-powerpack. Do not edit by hand.',
      `exec node "$(dirname "$(readlink -f "$0")")/${name}.mjs" "$@"`,
      '',
    ].join('\n');
    if (!exists(bashDest) || fs.readFileSync(bashDest, 'utf8') !== bashBody) {
      if (exists(bashDest)) backupFile(bashDest);
      fs.writeFileSync(bashDest, bashBody, 'utf8');
      try {
        fs.chmodSync(bashDest, 0o755);
      } catch {
        /* no-op on Windows */
      }
      ok(`~/bin/${name}`);
    } else {
      info(`~/bin/${name} (unchanged)`);
    }

    // The .mjs copy is what the launcher and the .cmd wrapper both invoke.
    const mjsDest = path.join(binDest, `${name}.mjs`);
    let same = false;
    if (exists(mjsDest)) {
      same =
        fs.statSync(mjsDest).size === fs.statSync(src).size &&
        fs.readFileSync(mjsDest, 'utf8') === fs.readFileSync(src, 'utf8');
    }
    if (same) {
      info(`~/bin/${name}.mjs (unchanged)`);
      continue;
    }
    if (exists(mjsDest)) backupFile(mjsDest);
    fs.copyFileSync(src, mjsDest);
    try {
      fs.chmodSync(mjsDest, 0o755);
    } catch {
      /* no-op */
    }
    ok(`~/bin/${name}.mjs`);
  }

  // Windows shims (.cmd) so the tools work from cmd.exe, PowerShell and
  // Windows Terminal alike — not just from a bash shell.
  if (IS_WIN) {
    const cliExe = findCliExecutable();
    if (cliExe) {
      for (const name of ['puku-cli', 'puku-mode', 'puku-mouse', 'puku-powerpack']) {
        const isNative = name === 'puku-cli';
        const target = isNative ? cliExe : path.join(binDest, `${name}.mjs`);
        const cmdFile = path.join(binDest, `${name}.cmd`);
        const body = [
          '@echo off',
          'rem Generated by puku-powerpack. Do not edit by hand.',
          'setlocal',
          isNative ? `"${target}" %*` : `node "${target}" %*`,
          '',
        ].join('\r\n');
        if (exists(cmdFile) && fs.readFileSync(cmdFile, 'utf8') === body) {
          info(`~/bin/${name}.cmd (unchanged)`);
          continue;
        }
        fs.writeFileSync(cmdFile, body, 'utf8');
        ok(`~/bin/${name}.cmd`);
      }
    }
  }

  console.log('');
  ok('init complete');
  info('next: puku-powerpack patch     (apply the bundle patches)');
  info('      puku-powerpack doctor    (verify everything)');
}

function cmdApply(args) {
  const name = args.find((a) => !a.startsWith('-'));
  if (!name) die('usage: puku-powerpack apply <pack>');
  const packFile = path.join(PUKU_HOME, 'packs', `${name}.json`);
  const pack = readJson(packFile) || readJson(path.join(TEMPLATES, 'packs', `${name}.json`));
  if (!pack) die(`pack not found: ${name} (available: ${listPacks().join(', ') || 'none'})`);

  const settingsFile = path.join(PUKU_HOME, 'settings.json');
  const existing = readJson(settingsFile, {});
  const merged = { ...existing, permissions: mergeInto(existing.permissions, pack.permissions || {}) };
  if (exists(settingsFile)) backupFile(settingsFile);
  fs.mkdirSync(PUKU_HOME, { recursive: true });
  fs.writeFileSync(settingsFile, JSON.stringify(merged, null, 2) + '\n', 'utf8');
  ok(`applied pack "${name}"`);
  kv('defaultMode', pack.permissions?.defaultMode ?? '(unchanged)');
  kv('allow rules', (pack.permissions?.allow || []).length);
  kv('deny rules', (pack.permissions?.deny || []).length);
  kv('ask rules', (pack.permissions?.ask || []).length);
  info('restart puku-cli for the new permissions to take effect');
}

function cmdPatch(args) {
  const flags = parseFlags(args);
  const patcher = path.join(REPO_ROOT, 'patch', 'patcher.mjs');
  const argv = [];
  if (flags.check) argv.push('--check');
  if (flags.restore) argv.push('--restore');
  if (flags.dryRun) argv.push('--dry-run');
  if (flags.only) argv.push('--only', flags.only);
  if (flags.json) argv.push('--json');
  if (flags.bundle) argv.push('--bundle', flags.bundle);
  const res = spawnSync(process.execPath, [patcher, ...argv], { stdio: 'inherit' });
  process.exit(res.status ?? 0);
}

function cmdStatus() {
  head('puku-powerpack status');
  const settings = readJson(path.join(PUKU_HOME, 'settings.json'), {});
  const perms = settings.permissions || {};

  kv('puku home', PUKU_HOME);
  kv('platform', `${process.platform}${IS_WIN ? ' (Windows)' : ''}`);

  const bundle = findBundle();
  kv('bundle', bundle || 'not found');
  if (bundle) {
    const marker = readJson(markerPath(bundle));
    if (marker) {
      kv('patched', `yes — ${(marker.applied || []).join(', ')}`);
      kv('patched at', marker.patchedAt);
    } else {
      kv('patched', 'no');
    }
  }

  kv('default mode', perms.defaultMode || 'default');
  kv('default shell', settings.defaultShell || 'bash (puku-cli default on all platforms)');
  kv('allow rules', (perms.allow || []).length);
  kv('deny rules', (perms.deny || []).length);
  kv('ask rules', (perms.ask || []).length);

  const hooksDir = path.join(PUKU_HOME, 'hooks');
  const hooks = exists(hooksDir) ? fs.readdirSync(hooksDir).filter((f) => !f.startsWith('.')) : [];
  kv('hooks installed', hooks.length ? hooks.join(', ') : 'none');

  const skillsDir = path.join(PUKU_HOME, 'skills');
  const skills = exists(skillsDir) ? fs.readdirSync(skillsDir).filter((d) => fs.existsSync(path.join(skillsDir, d, 'SKILL.md'))) : [];
  kv('skills installed', skills.length ? skills.map((s) => `/${s}`).join(', ') : 'none');

  const agentsDir = path.join(PUKU_HOME, 'agents');
  const agents = exists(agentsDir) ? fs.readdirSync(agentsDir).filter((f) => f.endsWith('.md')) : [];
  kv('agents installed', agents.length ? agents.map((a) => a.replace(/\.md$/, '')).join(', ') : 'none');

  kv('keybindings', exists(path.join(PUKU_HOME, 'keybindings.json')) ? 'file present' : 'not installed');

  const mcpFiles = ['puku-cli.json', 'mcp.example.json']
    .map((f) => path.join(PUKU_HOME, f))
    .filter(exists);
  kv('mcp config', mcpFiles.length ? mcpFiles.map((f) => path.basename(f)).join(', ') : 'none');

  const packs = listPacks();
  kv('packs', packs.length ? packs.join(', ') : 'none');

  const mouseEnv = {
    PUKU_CLI_DISABLE_MOUSE: process.env.PUKU_CLI_DISABLE_MOUSE,
    PUKU_CLI_DISABLE_MOUSE_CLICKS: process.env.PUKU_CLI_DISABLE_MOUSE_CLICKS,
  };
  const mouse = mouseEnv.PUKU_CLI_DISABLE_MOUSE
    ? 'disabled by env'
    : mouseEnv.PUKU_CLI_DISABLE_MOUSE_CLICKS
      ? 'tracking on, clicks off'
      : 'enabled';
  kv('mouse', mouse);

  const cli = which('puku-cli');
  kv('puku-cli bin', cli || 'not on PATH');

  if (pathFixer.IS_WIN) {
    const p = pathFixer.analysePath();
    kv('PATH complete', p.ok ? 'yes' : `missing ${p.missing.length} dir(s) — run fix-path`);
  }
}

function cmdDoctor() {
  head('puku-powerpack doctor');
  let problems = 0;

  // 1. CLI present
  const cli = which('puku-cli');
  if (cli) ok(`puku-cli found at ${cli}`);
  else {
    bad('puku-cli not found on PATH');
    info('install with: npm install -g @puku/puku-cli');
    problems++;
  }

  // 1b. PATH completeness — the usual cause of "works here, not there".
  if (pathFixer.IS_WIN) {
    const p = pathFixer.analysePath();
    if (p.ok) {
      ok('every required directory is on your user PATH');
    } else {
      bad('these directories are missing from your user PATH:');
      for (const d of p.missing) console.log(`      ${d}`);
      info('fix it with: puku-powerpack fix-path');
      problems++;
    }
    if (cli && !pathFixer.resolvesInFreshShell('puku-cli')) {
      warn('puku-cli resolves in this shell but NOT in a fresh shell —');
      info('a new Windows Terminal / PowerShell window will not find it yet');
      info('fix it with: puku-powerpack fix-path');
    }
  }

  // 2. Node version
  const major = Number(process.versions.node.split('.')[0]);
  if (major >= 20) ok(`node v${process.versions.node}`);
  else {
    bad(`node v${process.versions.node} is too old — need v20+`);
    problems++;
  }

  // 3. Bundle + patch state
  const bundle = findBundle();
  if (!bundle) {
    bad('could not locate the puku-cli bundle');
    info('set PUKU_CLI_BUNDLE to the cli.mjs path');
    problems++;
  } else {
    ok(`bundle at ${bundle}`);
    const marker = readJson(markerPath(bundle));
    const current = crypto.createHash('md5').update(fs.readFileSync(bundle)).digest('hex');
    if (!marker) {
      warn('bundle is not patched — run: puku-powerpack patch');
    } else if (marker.pristineMd5 === current) {
      warn('bundle was patched but its content matches the pristine copy — the patch appears to have been reverted');
      problems++;
    } else if (marker.applied?.length) {
      ok(`patched: ${marker.applied.join(', ')}`);
      if (marker.pristineBackup && exists(marker.pristineBackup)) {
        const pristine = crypto.createHash('md5').update(fs.readFileSync(marker.pristineBackup)).digest('hex');
        if (pristine !== marker.pristineMd5) {
          warn('the pristine backup has changed — keeping the current backup anyway');
        }
      } else {
        warn('the pristine backup referenced by the marker is missing');
      }
    }
  }

  // 4. Settings
  const settingsFile = path.join(PUKU_HOME, 'settings.json');
  const settings = readJson(settingsFile);
  if (!settings) {
    warn(`no settings.json at ${settingsFile} — run: puku-powerpack init`);
    problems++;
  } else {
    ok('settings.json present');
    const perms = settings.permissions || {};
    if (!perms.allow?.length && !perms.deny?.length) {
      warn('no permission rules configured — run: puku-powerpack init');
    }
    if (settings.defaultShell === 'bash' && IS_WIN) {
      info('defaultShell is "bash" — fine for Git Bash, but native PowerShell users may want "powershell"');
    }
  }

  // 5. Hooks executable + shell
  const hooksDir = path.join(PUKU_HOME, 'hooks');
  if (exists(hooksDir)) {
    const hooks = fs.readdirSync(hooksDir).filter((f) => f.endsWith('.sh'));
    let badHooks = 0;
    for (const h of hooks) {
      const content = fs.readFileSync(path.join(hooksDir, h), 'utf8');
      if (content.includes('\r\n')) {
        warn(`${h} has CRLF line endings — bash may fail on the shebang`);
        badHooks++;
      }
    }
    if (!badHooks) ok(`${hooks.length} hook script(s) look healthy`);
  } else {
    warn('no hooks installed — run: puku-powerpack init');
  }

  // 6. Keybindings + flag
  const kb = path.join(PUKU_HOME, 'keybindings.json');
  if (exists(kb)) {
    const parsed = readJson(kb);
    if (!parsed) {
      bad('keybindings.json is not valid JSON');
      problems++;
    } else if (!Array.isArray(parsed.bindings)) {
      bad('keybindings.json must have a top-level "bindings" array');
      problems++;
    } else {
      ok(`keybindings.json valid (${parsed.bindings.length} context block(s))`);
    }
  } else {
    info('no keybindings.json — the keybinding flag patch is a no-op without it');
  }

  // 7. Tools
  const jq = which('jq');
  info(jq ? 'jq present (hooks will use it)' : 'jq not present — hooks fall back to node (fine)');
  if (IS_WIN) {
    const ps = which('powershell');
    info(ps ? 'powershell present' : 'powershell not found on PATH');
  }
  const git = which('git');
  if (git) {
    const res = spawnSync('git', ['config', '--get', 'user.name'], { encoding: 'utf8' });
    if (res.status === 0) ok(`git identity: ${res.stdout.trim()}`);
    else warn('git user.name is not set — commits will fail');
  } else {
    info('git not found on PATH');
  }
  const gh = which('gh');
  if (gh) {
    const res = spawnSync('gh', ['auth', 'status'], { encoding: 'utf8' });
    if (res.status === 0) ok('gh is authenticated');
    else info('gh is installed but not authenticated (run: gh auth login)');
  }

  // 8. Mouse
  if (!process.env.PUKU_CLI_DISABLE_MOUSE) ok('mouse tracking enabled');
  else info('mouse tracking disabled via PUKU_CLI_DISABLE_MOUSE');

  console.log('');
  if (problems === 0) ok('no problems found');
  else warn(`${problems} problem(s) found`);
  return problems;
}

function cmdFixPath(args) {
  const flags = parseFlags(args);
  head('puku-powerpack fix-path');

  if (!pathFixer.IS_WIN) {
    info('not Windows — nothing to fix');
    return;
  }

  const analysis = pathFixer.analysePath();

  if (analysis.present.length) {
    for (const d of analysis.present) kv('on PATH', d);
  }

  if (analysis.ok) {
    ok('every required directory is already on your PATH');
    info('if puku-cli still is not found, restart Windows Terminal / PowerShell');
    return;
  }

  for (const d of analysis.missing) {
    warn(`missing from PATH: ${d}`);
  }

  const result = pathFixer.fixPath({ dryRun: !!flags['dry-run'] });

  if (result.error) {
    bad(result.error);
    info('you can add the directories manually:');
    for (const d of analysis.missing) console.log(`    ${d}`);
    process.exitCode = 1;
    return;
  }

  if (result.dryRun) {
    info('dry run — re-run without --dry-run to apply');
    return;
  }

  if (!result.changed) {
    ok('PATH already up to date');
    return;
  }

  for (const d of result.added) ok(`added to your user PATH: ${d}`);
  console.log('');
  ok('PATH updated');
  info('open a NEW Windows Terminal / PowerShell window for it to take effect');
  info('(existing windows keep the old PATH — this is a Windows limitation, not a bug)');
}

function cmdList() {
  head('Installed components');
  const packs = listPacks();
  console.log(`  ${c.bold}Permission packs${c.reset}`);
  console.log(packs.length ? packs.map((p) => `    ${p}`).join('\n') : '    none');

  const skillsDir = path.join(PUKU_HOME, 'skills');
  const skills = exists(skillsDir) ? fs.readdirSync(skillsDir).filter((d) => fs.existsSync(path.join(skillsDir, d, 'SKILL.md'))) : [];
  console.log(`\n  ${c.bold}Skills${c.reset}`);
  console.log(skills.length ? skills.map((s) => `    /${s}`).join('\n') : '    none');

  const agentsDir = path.join(PUKU_HOME, 'agents');
  const agents = exists(agentsDir) ? fs.readdirSync(agentsDir).filter((f) => f.endsWith('.md')) : [];
  console.log(`\n  ${c.bold}Agents${c.reset}`);
  console.log(agents.length ? agents.map((a) => `    ${a.replace(/\.md$/, '')}`).join('\n') : '    none');

  const hooksDir = path.join(PUKU_HOME, 'hooks');
  const hooks = exists(hooksDir) ? fs.readdirSync(hooksDir) : [];
  console.log(`\n  ${c.bold}Hooks${c.reset}`);
  console.log(hooks.length ? hooks.map((h) => `    ${h}`).join('\n') : '    none');

  console.log(`\n  ${c.bold}Available packs (templates)${c.reset}`);
  const packDir = path.join(TEMPLATES, 'packs');
  if (exists(packDir)) console.log(fs.readdirSync(packDir).map((f) => `    ${f.replace(/\.json$/, '')}`).join('\n'));
}

function cmdUninstall(args) {
  const flags = parseFlags(args);
  if (!flags.yes && !flags.force) {
    console.log('This will:');
    console.log('  - restore the original puku-cli bundle');
    console.log('  - remove installed hooks, skills, agents, keybindings from ' + PUKU_HOME);
    console.log('  - leave settings.json permissions intact unless --purge is given');
    console.log('');
    const res = spawnSync(IS_WIN ? 'cmd' : 'sh', IS_WIN ? ['/c', 'echo Y | more'] : ['-c', 'echo Y'], { stdio: 'inherit' });
    if (res.status !== 0) die('aborted');
  }

  const bundle = findBundle();
  if (bundle) {
    const marker = readJson(markerPath(bundle));
    if (marker?.pristineBackup && exists(marker.pristineBackup)) {
      fs.copyFileSync(marker.pristineBackup, bundle);
      ok('restored the pristine bundle');
    } else {
      warn('no pristine backup found — bundle left as-is');
    }
  }

  for (const dir of ['hooks', 'skills', 'agents']) {
    const d = path.join(PUKU_HOME, dir);
    if (exists(d)) {
      fs.rmSync(d, { recursive: true, force: true });
      ok(`removed ${dir}/`);
    }
  }
  const kb = path.join(PUKU_HOME, 'keybindings.json');
  if (exists(kb)) {
    fs.rmSync(kb, { force: true });
    ok('removed keybindings.json');
  }
  if (flags.purge) {
    const s = path.join(PUKU_HOME, 'settings.json');
    if (exists(s)) {
      backupFile(s);
      fs.rmSync(s, { force: true });
      ok('removed settings.json (backed up)');
    }
  }
  ok('uninstall complete');
}

function cmdHelp() {
  console.log(`
${c.bold}puku-powerpack${c.reset} — upgrade-safe customization toolkit for puku-cli

${c.bold}Usage${c.reset}
  puku-powerpack <command> [options]

${c.bold}Commands${c.reset}
  init              Install templates into ~/.puku-cli (idempotent, backs up)
  status            Show what is installed, patched, and enabled
  doctor            Diagnose the installation and report problems
  apply <pack>      Apply a permission pack (safe-default | autopilot | readonly)
  patch             Apply / check / restore the bundle patches
  fix-path          Add the directories puku-cli needs to your Windows PATH
  list              List installed packs, skills, agents, hooks
  uninstall         Restore the bundle and remove installed files
  help              This message

${c.bold}Options${c.reset}
  --shell <sh>      defaultShell for init: bash | powershell
  --only <name>     patch: apply a single patch by name
  --check           patch: report state without writing
  --restore         patch: restore the pristine bundle
  --dry-run         patch: show what would change
  --json            patch: machine-readable output
  --bundle <path>   patch: explicit bundle path
  --purge           uninstall: also remove settings.json
  --yes             uninstall: skip the confirmation prompt
`);
}

// ------------------------------------------------------------------ helpers

function listPacks() {
  const dir = path.join(PUKU_HOME, 'packs');
  if (!exists(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, ''));
}

function parseFlags(args) {
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    if (['check', 'restore', 'dry-run', 'json', 'yes', 'force', 'purge'].includes(key)) flags[key] = true;
    else if (key === 'only' || key === 'shell' || key === 'bundle') flags[key] = args[++i];
    else flags[key] = true;
  }
  return flags;
}

function require_crypto() {
  return crypto;
}

// --------------------------------------------------------------------- main

const COMMANDS = {
  init: cmdInit,
  status: cmdStatus,
  doctor: cmdDoctor,
  apply: cmdApply,
  patch: cmdPatch,
  'fix-path': cmdFixPath,
  list: cmdList,
  uninstall: cmdUninstall,
  help: cmdHelp,
  '--help': cmdHelp,
  '-h': cmdHelp,
};

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  if (!cmd) {
    cmdHelp();
    return;
  }
  const fn = COMMANDS[cmd];
  if (!fn) {
    bad(`unknown command: ${cmd}`);
    console.log('');
    cmdHelp();
    process.exit(1);
  }
  await fn(args);
}

main().catch((err) => {
  bad(err?.stack || String(err));
  process.exit(1);
});
