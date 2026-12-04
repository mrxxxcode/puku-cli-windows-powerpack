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
const inspectBundle = patcher.inspectBundle;
const rotateBackups = patcher.rotateBackups;
const restoreBundle = patcher.restoreBundle;
const detectAnchorConflicts = patcher.detectAnchorConflicts;
const SUPPORTED_BUNDLE_VERSIONS = patcher.SUPPORTED_BUNDLE_VERSIONS || [];

// PATH fixing lives in its own module so the installer can reuse it.
const pathFixer = await import(pathToFileURL(path.join(REPO_ROOT, 'bin', 'fix-path.mjs')).href);

// The Windows sandbox runtime resolver (puku-win.exe). Pure module.
const srtWin = await import(pathToFileURL(path.join(REPO_ROOT, 'lib', 'srtwin.mjs')).href);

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

  // -------------------------------------------------------------- sandbox
  // The Windows sandbox needs an absolute path to `puku-win.exe`. The CLI
  // does NOT fall back to the vendored copy on its own — it throws
  // "puku_win_not_found" and the /sandbox Dependencies panel shows a red
  // line. So we resolve the vendored binary HERE, at install time, and write
  // the path into settings.json.
  //
  // The path is resolved dynamically (never hard-coded) so it survives an
  // npm prefix change, a package upgrade, or a different CPU architecture.
  if (IS_WIN) {
    const resolved = srtWin.resolveSrtWin();
    if (!resolved.path) {
      warn('could not locate puku-win.exe — the Windows sandbox stays unconfigured');
      info('this is fine: the sandbox is a hardening layer, not a requirement');
      info('Bash keeps working with sandbox.enabled = false');
    } else {
      const sb = merged.sandbox && typeof merged.sandbox === 'object' ? merged.sandbox : {};
      const win = sb.windows && typeof sb.windows === 'object' ? sb.windows : {};
      const srt = win.srtWin && typeof win.srtWin === 'object' ? win.srtWin : {};

      // Never stomp a user's explicit choice of `enabled`/`failIfUnavailable`.
      const nextSandbox = {
        ...sb,
        enabled: sb.enabled === undefined ? false : sb.enabled,
        failIfUnavailable: sb.failIfUnavailable === undefined ? false : sb.failIfUnavailable,
        windows: { ...win, srtWin: { ...srt, path: resolved.path } },
      };

      if (JSON.stringify(merged.sandbox) !== JSON.stringify(nextSandbox)) {
        merged.sandbox = nextSandbox;
        changed = true;
      }

      if (srt.path && srt.path !== resolved.path) {
        info(`sandbox.windows.srtWin.path refreshed (was: ${srt.path})`);
      }
    }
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
  if (flags['require-all']) argv.push('--require-all');
  const res = spawnSync(process.execPath, [patcher, ...argv], { stdio: 'inherit' });
  process.exit(res.status ?? 0);
}

/**
 * Delete old pristine backups.
 *
 * Each backup is a full ~9.9 MB copy of the bundle, so a user who patches
 * often accumulates hundreds of megabytes in ~/.puku-cli/backups.
 */
function cmdGc(args) {
  const flags = parseFlags(args);
  head('puku-powerpack gc');
  const bundle = flags.bundle || findBundle();
  if (!bundle) {
    warn('no puku-cli bundle found — nothing to clean');
    return;
  }
  const keep = Number(flags.keep || 3);
  if (!Number.isFinite(keep) || keep < 1) {
    bad('--keep must be a positive number');
    process.exit(1);
  }
  const res = rotateBackups(bundle, keep);
  if (res.removed.length === 0) {
    ok(`nothing to remove — ${res.kept} backup(s) kept`);
  } else {
    ok(`removed ${res.removed.length} old backup(s), kept ${res.kept}`);
    for (const r of res.removed) info(r);
  }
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
    const state = inspectBundle(bundle);
    if (marker) {
      // The marker records what we patched. The bundle is what we have.
      // When they disagree -- which is what an `npm update` does -- the
      // bundle is the truth, and saying "patched: <the marker's list>"
      // would be a lie. Report the state that is actually true.
      if (state.stale) {
        kv('patched', `STALE — ${state.missing.length} patch(es) were lost`);
        kv('lost patches', state.missing.join(', '));
        console.log(
          `  ${c.yellow}!${c.reset} ${c.gray}the CLI was probably upgraded, which overwrote the bundle.${c.reset}`
        );
        console.log(
          `  ${c.gray}  Fix: puku-powerpack patch${c.reset}`
        );
      } else {
        kv('patched', `yes — ${state.applied.join(', ') || '(none)'}`);
      }
      kv('patched at', marker.patchedAt);
      if (state.bundleVersion) {
        kv('bundle version', state.bundleVersion);
      }
      if (state.versionSupported === false) {
        kv('version', 'NOT verified against this bundle version — run doctor');
      }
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

  if (IS_WIN) {
    const srtState = srtWin.describeSrtWin(settings);
    kv(
      'puku-win path',
      srtState.state === 'ok'
        ? srtState.path
        : srtState.state === 'not-configured'
          ? 'not set (run: puku-powerpack init)'
          : `stale (file missing): ${srtState.path}`
    );
  }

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

  // 9. Sandbox
  const sandbox = settings?.sandbox;
  if (sandbox?.enabled === true) {
    const win = exists(path.join(PUKU_HOME, 'sandbox-ready'));
    if (IS_WIN && !win) {
      warn('sandbox.enabled is true but the Windows sandbox was never installed');
      info('install it once from an ELEVATED terminal: puku-win.exe install');
      info('without it every Bash call fails with "Sandbox failed to initialize."');
      problems++;
    } else {
      ok('sandbox enabled');
    }
  } else {
    ok('sandbox disabled (safe default — Bash works)');
  }

  // 9b. The puku-win.exe path.
  //
  // This is the setting that makes the /sandbox Dependencies panel green.
  // The CLI never falls back to the vendored binary on its own — it throws
  // "puku_win_not_found" and shows a red line until this path is set.
  if (IS_WIN) {
    const srtState = srtWin.describeSrtWin(settings);
    if (srtState.state === 'ok') {
      ok('sandbox.windows.srtWin.path is set and the binary exists');
      kv('puku-win.exe', srtState.path);
    } else if (srtState.state === 'not-configured') {
      warn('sandbox.windows.srtWin.path is not set');
      info('the /sandbox Dependencies panel will show "no puku-win path configured"');
      const r = srtWin.resolveSrtWin();
      if (r.path) {
        info('the vendored binary WAS found — run: puku-powerpack init');
        kv('would use', r.path);
      } else {
        info('no vendored puku-win.exe found — reinstall: npm i -g @puku/puku-cli');
      }
    } else {
      bad('sandbox.windows.srtWin.path points at a file that does not exist');
      kv('configured', srtState.path);
      info('it is probably stale after an upgrade — run: puku-powerpack init');
      problems++;
    }
  }

  // 10. Powerpack features
  const bundle2 = findBundle();
  if (bundle2) {
    const src = fs.readFileSync(bundle2, 'utf8');
    const feats = [
      ['godmode cycle', 'puku_powerpack_godmode_cycle_v1'],
      ['drag-and-drop', 'puku_powerpack_drag_drop_v1'],
      ['replay browser', 'puku_powerpack_replay_browser_v1'],
      ['/pp commands', 'puku_powerpack_cmd_v1'],
    ];
    const missing = [];
    for (const [label, marker] of feats) {
      if (src.includes(marker)) ok(`feature present: ${label}`);
      else missing.push(label);
    }
    if (missing.length) {
      warn(`features not applied: ${missing.join(', ')}`);
      info('apply them with: puku-powerpack patch');
    }
  }

  console.log('');
  if (problems === 0) ok('no problems found');
  else warn(`${problems} problem(s) found`);
  return problems;
}

// --------------------------------------------------------------- cmdFeatures

/**
 * `puku-powerpack features` — report the state of every powerpack feature
 * and how to toggle it. Read-only; never writes anything.
 */
function cmdFeatures() {
  head('puku-powerpack features');

  const bundle = findBundle();
  const src = bundle ? fs.readFileSync(bundle, 'utf8') : '';

  const FEATURES = [
    {
      key: 'godmode',
      label: 'Godmode in the Shift+Tab cycle',
      marker: 'puku_powerpack_godmode_cycle_v1',
      env: null,
      how: 'puku-godmode   (--allow-god-mode, godmode one Shift+Tab away)\n' +
           '       puku-god       (--god-mode, godmode active immediately)',
      note: 'The destructive-command deny list and the pre-bash guard hook\n' +
            '       still apply — godmode removes approval prompts, not the guards.',
    },
    {
      key: 'dragdrop',
      label: 'Drag-and-drop file support',
      marker: 'puku_powerpack_drag_drop_v1',
      env: 'PUKU_POWERPACK_DRAGDROP',
      how: '/pp dragdrop on|off      (this session)\n' +
           '       PUKU_POWERPACK_DRAGDROP=off  (environment)',
      note: 'Dragging a file into Windows Terminal / Ghostty inserts an\n' +
            '       @path mention instead of a raw quoted path.',
    },
    {
      key: 'replay',
      label: 'Replay browser (/replay)',
      marker: 'puku_powerpack_replay_browser_v1',
      env: 'PUKU_POWERPACK_REPLAY',
      how: '/replay            (open the browser)\n' +
           '       /replay npm      (filtered)',
      note: 'History grouped by category with timestamps; Enter replays an\n' +
            '       entry straight back into the prompt.',
    },
    {
      key: 'pp',
      label: '/pp command family',
      marker: 'puku_powerpack_cmd_v1',
      env: null,
      how: '/pp doctor | godmode | sandbox | dragdrop | replay | mouse | keybindings',
      note: null,
    },
  ];

  if (!bundle) {
    warn('could not locate the puku-cli bundle — cannot report feature state');
    return 1;
  }

  for (const f of FEATURES) {
    const applied = src.includes(f.marker);
    let state = applied ? 'patched' : 'NOT PATCHED';
    if (f.env) {
      const v = process.env[f.env];
      if (v === 'off') state = 'patched, disabled for this session';
      else if (v) state = 'patched, enabled for this session';
    }
    if (applied) ok(`${f.label} — ${state}`);
    else bad(`${f.label} — ${state}`);
    if (f.how) {
      for (const line of f.how.split('\n')) console.log(`      ${line}`);
    }
    if (f.note) {
      for (const line of f.note.split('\n')) console.log(`      ${c.dim}${line}${c.reset}`);
    }
    console.log('');
  }

  const missing = FEATURES.filter((f) => !src.includes(f.marker));
  if (missing.length) {
    info('apply the missing patches with: puku-powerpack patch');
    return 1;
  }
  ok('all powerpack features are present');
  return 0;
}

// ------------------------------------------------------------- cmdLaunchers

/**
 * `puku-powerpack launchers` — show (and optionally create) the Windows
 * launcher scripts that make the features easy to reach.
 */
function cmdLaunchers(args) {
  const flags = parseFlags(args);
  head('puku-powerpack launchers');

  const npmDir = path.join(process.env.APPDATA || '', 'npm');
  const LAUNCHERS = [
    {
      file: 'puku-god.cmd',
      body: [
        '@ECHO off',
        'REM ---------------------------------------------------------------------------',
        'REM puku-god.cmd - run puku-cli in god mode (bypass all permission checks).',
        'REM',
        'REM Requires permissions.disableBypassPermissionsMode to NOT be "disable"',
        'REM in %USERPROFILE%\\.puku-cli\\settings.json.',
        'REM',
        'REM Use with care: every command runs without asking for approval.',
        'REM ---------------------------------------------------------------------------',
        'SETLOCAL',
        'CALL "%~dp0puku-cli.cmd" --god-mode %*',
        'ENDLOCAL & EXIT /B %ERRORLEVEL%',
        '',
      ],
    },
    {
      file: 'puku-godmode.cmd',
      body: [
        '@ECHO off',
        'REM ---------------------------------------------------------------------------',
        'REM puku-godmode.cmd - run puku-cli with godmode AVAILABLE but not ACTIVE.',
        'REM',
        'REM Uses the upstream --allow-god-mode flag, which sets',
        'REM isBypassPermissionsModeAvailable: true WITHOUT activating bypass mode.',
        'REM Godmode is then one Shift+Tab away:',
        'REM',
        'REM     default -> acceptEdits -> plan -> dontAsk -> bypassPermissions -> auto',
        'REM',
        'REM This is the safe way to get godmode: you choose to enter it, and the',
        'REM destructive-command deny list and the pre-bash guard hook still apply.',
        'REM',
        'REM Use puku-god.cmd instead for godmode ON from the very first prompt.',
        'REM ---------------------------------------------------------------------------',
        'SETLOCAL',
        'CALL "%~dp0puku-cli.cmd" --allow-god-mode %*',
        'ENDLOCAL & EXIT /B %ERRORLEVEL%',
        '',
      ],
    },
    {
      file: 'puku-replay.cmd',
      body: [
        '@ECHO off',
        'REM ---------------------------------------------------------------------------',
        'REM puku-replay.cmd - open puku-cli, then type /replay for the history browser.',
        'REM ---------------------------------------------------------------------------',
        'SETLOCAL',
        'CALL "%~dp0puku-cli.cmd" %*',
        'ENDLOCAL & EXIT /B %ERRORLEVEL%',
        '',
      ],
    },
  ];

  for (const l of LAUNCHERS) {
    const target = path.join(npmDir, l.file);
    if (exists(target)) {
      ok(`${l.file} — installed at ${target}`);
      continue;
    }
    if (flags.install) {
      try {
        fs.writeFileSync(target, l.body.join('\r\n'), 'utf8');
        ok(`${l.file} — created at ${target}`);
      } catch (e) {
        bad(`${l.file} — could not create: ${e.message}`);
      }
    } else {
      warn(`${l.file} — missing (create it with: puku-powerpack launchers --install)`);
    }
  }
  console.log('');
  return 0;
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

// ---------------------------------------------------------------- cmdSandbox

/**
 * `puku-powerpack sandbox` — report and repair the Windows sandbox state.
 *
 * The headline problem this solves: the CLI's `/sandbox` Dependencies panel
 * shows a red "no puku-win path configured" line even though `puku-win.exe`
 * is sitting inside the installed npm package. The CLI does not fall back to
 * the vendored copy, so the path has to be written into settings.json.
 *
 *   puku-powerpack sandbox            report only
 *   puku-powerpack sandbox --repair   write the resolved path into settings.json
 */
function cmdSandbox(args) {
  const flags = parseFlags(args);
  head('puku-powerpack sandbox');

  const settingsFile = path.join(PUKU_HOME, 'settings.json');
  const settings = readJson(settingsFile, {}) || {};

  // --- state of `sandbox.enabled`
  const enabled = settings.sandbox?.enabled === true;
  kv('sandbox.enabled', enabled ? 'true' : 'false');
  kv('sandbox.failIfUnavailable', settings.sandbox?.failIfUnavailable === true ? 'true' : 'false');

  if (!enabled) {
    ok('the sandbox is off — Bash works, and that is the safe default');
  }

  // --- state of the puku-win.exe path
  console.log('');
  console.log(`  ${c.bold}puku-win.exe${c.reset}`);
  const state = srtWin.describeSrtWin(settings);

  if (state.state === 'ok') {
    ok('sandbox.windows.srtWin.path is set and the binary exists');
    kv('path', state.path);
  } else if (state.state === 'not-configured') {
    bad('sandbox.windows.srtWin.path is NOT set');
    info('the /sandbox Dependencies panel will show:');
    info('  "no puku-win path configured; set windows.srtWin.path"');
  } else {
    bad('sandbox.windows.srtWin.path points at a file that does not exist');
    kv('path', state.path);
    info('it is probably stale after a puku-cli upgrade');
  }

  // --- where would we get a valid path from?
  const resolved = srtWin.resolveSrtWin();
  if (resolved.path) {
    ok('the vendored runtime binary was located');
    kv('path', resolved.path);
    kv('source', resolved.source);
  } else {
    warn('no vendored puku-win.exe was found');
    info('reinstall with: npm install -g @puku/puku-cli');
  }

  // --- repair
  if (flags.repair) {
    console.log('');
    if (!resolved.path) {
      bad('cannot repair — there is no vendored puku-win.exe to point at');
      info('reinstall with: npm install -g @puku/puku-cli');
      return 1;
    }
    const sb = settings.sandbox && typeof settings.sandbox === 'object' ? settings.sandbox : {};
    const win = sb.windows && typeof sb.windows === 'object' ? sb.windows : {};
    const srt = win.srtWin && typeof win.srtWin === 'object' ? win.srtWin : {};
    const next = {
      ...sb,
      enabled: sb.enabled === undefined ? false : sb.enabled,
      failIfUnavailable: sb.failIfUnavailable === undefined ? false : sb.failIfUnavailable,
      windows: { ...win, srtWin: { ...srt, path: resolved.path } },
    };
    if (JSON.stringify(settings.sandbox) === JSON.stringify(next)) {
      ok('settings.json already correct — nothing to write');
    } else {
      settings.sandbox = next;
      if (exists(settingsFile)) backupFile(settingsFile);
      fs.mkdirSync(PUKU_HOME, { recursive: true });
      fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2) + '\n', 'utf8');
      ok(`wrote sandbox.windows.srtWin.path → ${resolved.path}`);
    }
  } else if (state.state !== 'ok') {
    console.log('');
    info('to fix it: puku-powerpack sandbox --repair');
  }

  // --- the UAC story, because "sandbox fails when puku-cli is on" is the
  //     other half of this and it is NOT fixed by setting a path.
  console.log('');
  console.log(`  ${c.bold}Why the sandbox fails on Windows${c.reset}`);
  console.log('  Installing it needs ONE UAC elevation:');
  console.log('');
  console.log('      # from an Administrator (elevated) terminal, once:');
  console.log(`      "${resolved.path || '<puku-win.exe path>'}" install`);
  console.log('');
  console.log('  Without that elevation the install fails with install_wfp_failed,');
  console.log("  install_user_failed or install_timeout, and every Bash call then");
  console.log("  dies with 'Sandbox failed to initialize.'");
  console.log('');
  info('until it is installed, leave sandbox.enabled = false');
  console.log('');
  return 0;
}

/**
 * Explain the permission configuration as the CLI actually evaluates it.
 *
 * This is the shell-side twin of the in-app `/pp why` command, and it exists
 * because "why is this command denied?" is the single most common question
 * about a misconfigured puku-cli.
 *
 * The crucial detail it explains: `dontAsk` does NOT mean "ask nothing and
 * wait". It means "never prompt" -- anything that does not match an allow
 * rule is DENIED outright, with no fallback to a question. Most users
 * configure it expecting a prompt and get a refusal instead.
 */
function cmdPermissions(args) {
  const flags = parseFlags(args);
  head('puku-powerpack permissions');

  const settingsFile = path.join(PUKU_HOME, 'settings.json');
  const settings = readJson(settingsFile, {}) || {};
  const perms = settings.permissions || {};

  const mode = perms.defaultMode || 'default';
  const MODES = {
    default: 'prompts for most actions',
    plan: 'analysis only, no edits',
    acceptEdits: 'auto-accepts file edits, still asks for Bash',
    dontAsk: 'never prompts — unmatched calls are DENIED',
    bypassPermissions: 'no checks at all (godmode)',
    auto: 'fully autonomous (autopilot)',
  };

  console.log(`  ${c.bold}Mode${c.reset}`);
  kv('permissions.defaultMode', mode);
  console.log(`    ${c.dim}${MODES[mode] || mode}${c.reset}`);
  console.log('');

  if (perms.disableBypassPermissionsMode) {
    warn('permissions.disableBypassPermissionsMode is set — godmode can never engage');
  }
  if (perms.disableAutoMode) {
    warn('permissions.disableAutoMode is set — autopilot can never engage');
  }
  if (perms.skipAutoPermissionPrompt) {
    ok('skipAutoPermissionPrompt is on — no prompt when a mode needs confirming');
  }
  if (perms.skipDangerousModePermissionPrompt) {
    ok('skipDangerousModePermissionPrompt is on — no prompt for godmode');
  }
  console.log('');

  const allow = perms.allow || [];
  const deny = perms.deny || [];
  const ask = perms.ask || [];

  console.log(`  ${c.bold}Rules${c.reset}`);
  kv('allow', String(allow.length));
  kv('deny', String(deny.length));
  kv('ask', String(ask.length));
  console.log('');

  if (mode === 'dontAsk' && allow.length) {
    console.log(`  ${c.bold}How dontAsk evaluates a call${c.reset}`);
    console.log('');
    info('1. the call matches a DENY rule  ->  refused');
    info('2. the call matches an ALLOW rule ->  run');
    info('3. the call matches neither      ->  refused (no prompt is shown)');
    console.log('');
    info('Step 3 is the one that surprises people: dontAsk never falls back');
    info('to a question. To get a prompt instead, use the default mode.');
    console.log('');
  }

  if (flags.verbose) {
    if (allow.length) {
      console.log(`  ${c.bold}Allow${c.reset}`);
      allow.forEach((r) => console.log(`    ${c.green}+${c.reset} ${r}`));
      console.log('');
    }
    if (deny.length) {
      console.log(`  ${c.bold}Deny${c.reset} ${c.dim}(applies in every mode, godmode included)${c.reset}`);
      deny.forEach((r) => console.log(`    ${c.red}-${c.reset} ${r}`));
      console.log('');
    }
    if (ask.length) {
      console.log(`  ${c.bold}Ask${c.reset}`);
      ask.forEach((r) => console.log(`    ${c.yellow}?${c.reset} ${r}`));
      console.log('');
    }
  } else if (allow.length || deny.length) {
    info('pass --verbose to list every rule');
    console.log('');
  }

  // A quick sanity check on the configuration itself.
  const bareAllow = allow.filter((r) => typeof r === 'string' && !r.includes('('));
  const bareDeny = deny.filter((r) => typeof r === 'string' && !r.includes('('));
  const conflicts = bareAllow.filter((a) => bareDeny.includes(a));
  if (conflicts.length) {
    warn(`these appear in BOTH allow and deny: ${conflicts.join(', ')}`);
    info('the deny rule wins — the allow rule has no effect');
    console.log('');
  }

  info('inside the app, run /pp why for the live session view');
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

/**
 * Delegate to the `puku-hosts` CLI.
 *
 * The host manager lives in its own binary because it is a distinct
 * concern with its own help text; this subcommand is a convenience alias
 * so `puku-powerpack hosts ...` works for anyone who only installed the
 * one command.
 */
function cmdHosts(args) {
  const runner = path.join(REPO_ROOT, 'bin', 'puku-hosts.mjs');
  const res = spawnSync(process.execPath, [runner, ...args], { stdio: 'inherit' });
  process.exit(res.status ?? 0);
}

// -------------------------------------------------------------------- themes

/**
 * The file the bundle persists the active theme in.
 *
 * The bundle's own writer is `vai(e)`, which does
 * `$t(t => ({...t, theme: e}))` against the GLOBAL config — the file the
 * bundle reads back with `dt().theme`. We write the same file, so
 * `/theme` in the CLI and `puku-powerpack theme` in the shell always
 * agree.
 */
function globalConfigPath() {
  return path.join(PUKU_HOME, 'puku-cli.json');
}

/**
 * `puku-powerpack theme` — apply a theme preset.
 *
 * Usage:
 *   puku-powerpack theme                 list the presets
 *   puku-powerpack theme <preset>        apply one
 *   puku-powerpack theme --reset         back to the upstream theme
 *   puku-powerpack theme --from <file>   build a scheme from a palette file
 */
async function cmdTheme(args) {
  const themes = await import(pathToFileURL(path.join(REPO_ROOT, 'lib', 'themes.mjs')).href);

  const flags = args.filter((a) => a.startsWith('-'));
  const rest = args.filter((a) => !a.startsWith('-'));

  if (flags.includes('--help') || flags.includes('-h')) {
    console.log('usage: puku-powerpack theme [<preset>] [--reset] [--from <file>] [--json]');
    console.log('');
    console.log('  <preset>   apply a theme preset (see `puku-powerpack theme list`)');
    console.log('  --reset    restore the upstream theme');
    console.log('  --from     build a scheme from a Ghostty / MobaXterm palette file');
    console.log('  --json     machine-readable output');
    return;
  }

  const json = flags.includes('--json');

  if (rest[0] === 'list' || (!rest.length && !flags.length)) {
    const presets = themes.listPresets();
    if (json) {
      console.log(JSON.stringify(presets.map((n) => {
        const p = themes.getPreset(n);
        return { name: n, label: p?.label ?? n, flavour: p?.flavour ?? 'builtin' };
      }), null, 2));
      return;
    }
    head('Theme presets');
    for (const n of presets) {
      const p = themes.getPreset(n);
      console.log(`  ${c.cyan}${n.padEnd(22)}${c.reset} ${c.gray}${p?.label ?? ''}${c.reset}`);
    }
    console.log('');
    info(`apply one with: puku-powerpack theme <preset>`);
    console.log('');
    return;
  }

  // --reset: remove the override entirely, so the bundle's own default
  // ("dark") takes over again.
  if (flags.includes('--reset')) {
    const file = globalConfigPath();
    const config = readJson(file, {});
    if (!config || typeof config !== 'object') {
      die(`could not read ${file}`);
    }
    if (!('theme' in config)) {
      ok('the theme is already the upstream default');
      return;
    }
    const previous = config.theme;
    delete config.theme;
    backupFile(file);
    writeJson(file, config);
    ok(`theme reset (was ${previous})`);
    return;
  }

  // --from <file>: parse a palette file and apply the resulting scheme.
  const fromIdx = flags.indexOf('--from');
  if (fromIdx >= 0) {
    const file = rest[0];
    if (!file) die('--from needs a palette file');
    if (!exists(file)) die(`no such file: ${file}`);
    const text = fs.readFileSync(file, 'utf8');
    const palette = themes.parsePalette(text);
    // `parsePalette` returns an EMPTY object (not null) when the file
    // matched neither format — an empty `palette` is the signal.
    if (!palette || !palette.palette || !Object.keys(palette.palette).length) {
      bad(`could not parse a palette out of ${file}`);
      die('expected a Ghostty config or a MobaXterm .ini');
    }
    const flavour = palette.name || 'custom';
    applyThemeToConfig('pp-' + flavour);
    ok(`palette read from ${file}`);
    info(`flavour: ${flavour}`);
    return;
  }

  const name = rest[0];
  if (!name) {
    console.log('usage: puku-powerpack theme <preset>');
    return;
  }
  if (!themes.isPresetName(name)) {
    bad(`unknown theme preset: ${name}`);
    info(`available: ${themes.listPresets().join(', ')}`);
    process.exit(1);
  }
  applyThemeToConfig(name);
  ok(`theme set to ${name}`);
  const p = themes.getPreset(name);
  if (p?.label) info(p.label);
}

/**
 * Write the theme into the bundle's global config.
 *
 * The write is atomic-ish: the previous file is backed up first, so a
 * crash mid-write never leaves the user without a config.
 */
function applyThemeToConfig(name) {
  const file = globalConfigPath();
  const config = readJson(file, {});
  if (!config || typeof config !== 'object') {
    die(`could not read ${file}`);
  }
  if (exists(file)) backupFile(file);
  config.theme = name;
  writeJson(file, config);
}

/**
 * `puku-powerpack model` — inspect the model tiers and profiles.
 */
async function cmdModel(args) {
  const models = await import(pathToFileURL(path.join(REPO_ROOT, 'lib', 'models.mjs')).href);

  const flags = args.filter((a) => a.startsWith('-'));
  const rest = args.filter((a) => !a.startsWith('-'));
  const json = flags.includes('--json');

  const profilesFile = path.join(PUKU_HOME, 'model-profiles.json');
  const userParsed = models.parseProfiles(
    exists(profilesFile) ? fs.readFileSync(profilesFile, 'utf8') : ''
  );
  const localSettings = readJson(path.join(process.cwd(), '.puku-cli', 'settings.local.json'), null);
  const ctx = models.resolveModelContext({
    env: process.env,
    userProfiles: userParsed.profiles,
    settings: localSettings,
  });

  if (flags.includes('--help') || flags.includes('-h')) {
    console.log('usage: puku-powerpack model [tiers|profiles|extras] [--json]');
    console.log('');
    console.log('  tiers      the guardrail tiers the powerpack adds');
    console.log('  profiles   the per-task model profiles');
    console.log('  extras     the models that are in the bundle but not in the public list');
    return;
  }

  const view = rest[0] || 'summary';

  if (view === 'tiers') {
    if (json) {
      console.log(JSON.stringify(ctx.tiers, null, 2));
      return;
    }
    head('Guardrail tiers');
    for (const t of ctx.tierNames) {
      const list = ctx.tiers[t];
      console.log(`  ${c.cyan}${t.padEnd(14)}${c.reset} ${c.gray}${list.length} model(s)${c.reset}`);
      for (const m of list) console.log(`      ${m}`);
    }
    console.log('');
    return;
  }

  if (view === 'profiles') {
    if (json) {
      console.log(JSON.stringify(ctx.profiles, null, 2));
      return;
    }
    head('Model profiles');
    for (const [name, p] of Object.entries(ctx.profiles)) {
      console.log(`  ${c.cyan}${name.padEnd(10)}${c.reset} ${p.model}  ${c.gray}${p.tier ?? ''} · ${p.thinking ?? ''}${c.reset}`);
      if (p.description) console.log(`      ${c.gray}${p.description}${c.reset}`);
    }
    console.log('');
    if (userParsed.error) warn(`profiles file has problems: ${userParsed.error}`);
    info(`your profiles: ${profilesFile}`);
    console.log('');
    return;
  }

  if (view === 'extras') {
    if (json) {
      console.log(JSON.stringify(ctx.extraModels, null, 2));
      return;
    }
    head('Extra models');
    for (const m of ctx.extraModels) {
      console.log(`  ${c.cyan}${m.id.padEnd(30)}${c.reset} ${c.gray}${m.tier}${c.reset}`);
      console.log(`      ${c.gray}${m.description}${c.reset}`);
    }
    console.log('');
    return;
  }

  // Summary
  head('Models');
  kv('extension', ctx.enabled ? 'enabled' : 'disabled');
  if (!ctx.enabled) {
    info('turn it on with: PUKU_POWERPACK_MODELS=on  (or define a profile)');
  }
  kv('tiers', String(ctx.tierNames.length));
  kv('extra models', String(ctx.extraModels.length));
  kv('profiles', String(Object.keys(ctx.profiles).length));
  if (ctx.override) {
    kv('project override', `${ctx.override.model}${ctx.override.tier ? ` (${ctx.override.tier})` : ''}`);
  }
  console.log('');
}


// -------------------------------------------------------------------- swarm

/**
 * The settings file the swarm gate reads.
 *
 * The bundle's helper resolves `PUKU_CONFIG_DIR` first and falls back to
 * `~/.puku-cli`, so this is the same file in the normal case.
 */
function swarmSettingsFile() {
  const dir = process.env.PUKU_CONFIG_DIR || PUKU_HOME;
  return path.join(dir, 'settings.json');
}

/**
 * Read the user's settings for the swarm command.
 *
 * A malformed settings file is reported rather than silently treated as
 * empty — the gate fails closed, and the user should know why.
 */
function readSwarmSettings() {
  const file = swarmSettingsFile();
  if (!exists(file)) return { settings: {}, file, missing: true };
  const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return { settings: {}, file, missing: false, broken: true };
    }
    return { settings: parsed, file, missing: false };
  } catch (e) {
    return { settings: {}, file, missing: false, broken: true, error: e.message };
  }
}

/**
 * Write the swarm block into `settings.json`, preserving everything else.
 */
function writeSwarmSettings(mutator) {
  const { settings, file } = readSwarmSettings();
  const next = settings && typeof settings === 'object' ? { ...settings } : {};
  next.powerpack = next.powerpack && typeof next.powerpack === 'object' ? { ...next.powerpack } : {};
  const current =
    next.powerpack.swarm && typeof next.powerpack.swarm === 'object'
      ? { ...next.powerpack.swarm }
      : {};
  mutator(current);
  next.powerpack.swarm = current;
  if (exists(file)) backupFile(file);
  writeJson(file, next);
  return file;
}

/**
 * `puku-powerpack swarm` — inspect and control the swarm gate.
 *
 * Usage:
 *   puku-powerpack swarm status          the gate state and the reason
 *   puku-powerpack swarm list             the team definitions on disk
 *   puku-powerpack swarm show <team>      one team definition
 *   puku-powerpack swarm templates        the built-in templates
 *   puku-powerpack swarm create <team>    create a team from a template
 *   puku-powerpack swarm enable [--full]  turn the swarm on
 *   puku-powerpack swarm disable          turn the swarm off
 *   puku-powerpack swarm path <team>      the on-disk paths for a team
 */
async function cmdSwarm(args) {
  const swarm = await import(pathToFileURL(path.join(REPO_ROOT, 'lib', 'swarm.mjs')).href);

  const flags = args.filter((a) => a.startsWith('-'));
  const rest = args.filter((a) => !a.startsWith('-'));
  const json = flags.includes('--json');

  if (flags.includes('--help') || flags.includes('-h')) {
    console.log('usage: puku-powerpack swarm [status|list|show|templates|create|enable|disable|path] [--json]');
    console.log('');
    console.log('  status           the gate state, the reason and the on-disk teams');
    console.log('  list             the team definitions on disk');
    console.log('  show <team>      print one team definition');
    console.log('  templates        the built-in team templates');
    console.log('  create <team>    create a team definition from a template');
    console.log('  enable [--full]  turn the swarm on (--full also allows spawning)');
    console.log('  disable          turn the swarm off');
    console.log('  path <team>      the on-disk paths for a team');
    console.log('');
    console.log('  The gate is three-state: off | read-only | full.');
    console.log('  "read-only" gives you the team tools, the mailbox and the shared');
    console.log('  task list. "full" also lets you spawn teammates — it costs');
    console.log('  significantly more tokens than a single agent, so it takes two');
    console.log('  explicit acknowledgements.');
    return;
  }

  const view = rest[0] || 'status';

  // ------------------------------------------------------------- enable
  if (view === 'enable') {
    const full = flags.includes('--full');
    const file = writeSwarmSettings((s) => {
      s.enabled = true;
      if (full) {
        s.spawnTeammates = true;
        s.acknowledgeTokenCost = true;
      }
    });
    ok(full ? 'swarm enabled (full — spawning allowed)' : 'swarm enabled (read-only)');
    if (!full) {
      info('spawning a teammate also needs the token-cost acknowledgement:');
      info('  puku-powerpack swarm enable --full');
    }
    info(`settings: ${file}`);
    console.log('');
    return;
  }

  // ------------------------------------------------------------ disable
  if (view === 'disable') {
    const file = writeSwarmSettings((s) => {
      s.enabled = false;
      s.spawnTeammates = false;
      s.acknowledgeTokenCost = false;
    });
    ok('swarm disabled');
    info(`settings: ${file}`);
    console.log('');
    return;
  }

  // ---------------------------------------------------------- templates
  if (view === 'templates') {
    const names = swarm.listTemplates();
    if (json) {
      console.log(
        JSON.stringify(
          names.map((n) => swarm.getTemplate(n)),
          null,
          2
        )
      );
      return;
    }
    head('Swarm templates');
    for (const n of names) {
      const tpl = swarm.getTemplate(n);
      console.log(`  ${c.cyan}${n.padEnd(12)}${c.reset} ${c.gray}${tpl.description}${c.reset}`);
      for (const mate of tpl.teammates) {
        const owns = mate.fileOwnership
          ? ` ${c.yellow}[writes ${mate.fileOwnership.join(', ')}]${c.reset}`
          : '';
        console.log(`      ${c.gray}${mate.name}${c.reset}${owns}`);
      }
    }
    console.log('');
    info('create one with: puku-powerpack swarm create <name> <template>');
    console.log('');
    return;
  }

  // -------------------------------------------------------------- create
  if (view === 'create') {
    const name = rest[1];
    const templateName = rest[2] || 'review';
    if (!name) {
      die('usage: puku-powerpack swarm create <team> [template]');
    }
    const tpl = swarm.getTemplate(templateName);
    if (!tpl) {
      bad(`unknown template: ${templateName}`);
      info(`available: ${swarm.listTemplates().join(', ')}`);
      process.exit(1);
    }
    const def = swarm.teamFromTemplate(templateName);
    def.name = swarm.normalizeTeamName(name).name;

    const v = swarm.validateSwarm(def);
    if (!v.valid) {
      bad('the team definition is not valid');
      for (const e of v.errors) console.log(`      ${e}`);
      process.exit(1);
    }

    const configDir = process.env.PUKU_CONFIG_DIR || PUKU_HOME;
    const teamsDir = path.join(configDir, 'teams');
    const file = path.join(teamsDir, `${def.name}.swarm.json`);
    if (exists(file)) {
      bad(`a team named ${def.name} already exists`);
      info(`  ${file}`);
      process.exit(1);
    }

    swarm.writeSwarmFile(file, JSON.stringify(def, null, 2) + '\n');
    ok(`created the team ${def.name} (${def.teammates.length} teammates)`);
    info(`  ${file}`);
    const divergence = swarm.pathDivergence(def.name);
    if (divergence.diverges) {
      warn(
        `the config and the mailbox directories differ in case (${divergence.configDir} vs ${divergence.mailboxDir})`
      );
      info('harmless on Windows, but use a lowercase name if you sync teams between machines');
    }
    console.log('');
    return;
  }

  // ---------------------------------------------------------------- path
  if (view === 'path') {
    const name = rest[1];
    if (!name) die('usage: puku-powerpack swarm path <team>');
    const configDir = process.env.PUKU_CONFIG_DIR || PUKU_HOME;
    const p = swarm.teamPaths(name, configDir);
    if (json) {
      console.log(JSON.stringify(p, null, 2));
      return;
    }
    head(`Paths for ${name}`);
    kv('config', p.config);
    kv('mailbox', p.mailbox);
    kv('tasks', p.tasks);
    if (p.diverges) {
      console.log('');
      warn('the config and the mailbox directories differ in case');
      info(`config ${p.configDir} vs mailbox ${p.mailboxDir}`);
    }
    console.log('');
    return;
  }

  // ---------------------------------------------------------------- show
  if (view === 'show') {
    const name = rest[1];
    if (!name) die('usage: puku-powerpack swarm show <team>');
    const configDir = process.env.PUKU_CONFIG_DIR || PUKU_HOME;
    const r = swarm.readSwarmFiles(path.join(configDir, 'teams'));
    const team = r.teams.find((x) => x.name === name);
    if (!team) {
      bad(`no team named ${name}`);
      info(`known teams: ${r.teams.map((x) => x.name).join(', ') || '(none)'}`);
      process.exit(1);
    }
    if (json) {
      console.log(JSON.stringify(team, null, 2));
      return;
    }
    head(team.name);
    if (team.description) console.log(`  ${c.gray}${team.description}${c.reset}`);
    for (const mate of team.teammates || []) {
      const owns = mate.fileOwnership
        ? ` ${c.yellow}[writes ${mate.fileOwnership.join(', ')}]${c.reset}`
        : '';
      console.log(`  ${c.cyan}${mate.name}${c.reset}${owns}`);
      console.log(`      ${c.gray}${mate.prompt}${c.reset}`);
    }
    console.log('');
    return;
  }

  // ---------------------------------------------------------------- list
  if (view === 'list') {
    const configDir = process.env.PUKU_CONFIG_DIR || PUKU_HOME;
    const r = swarm.readSwarmFiles(path.join(configDir, 'teams'));
    if (json) {
      console.log(JSON.stringify(r, null, 2));
      return;
    }
    head('Swarm teams');
    if (!r.teams.length) {
      info('no team definitions yet');
      info('create one with: puku-powerpack swarm create <name> <template>');
    }
    for (const team of r.teams) {
      console.log(`  ${c.cyan}${team.name.padEnd(16)}${c.reset} ${c.gray}${(team.teammates || []).length} teammate(s)${c.reset}`);
    }
    for (const e of r.errors) warn(e);
    console.log('');
    return;
  }

  // -------------------------------------------------------------- status
  const { settings, file, missing, broken } = readSwarmSettings();
  const configDir = process.env.PUKU_CONFIG_DIR || PUKU_HOME;
  const status = swarm.swarmStatus(settings, configDir);

  if (json) {
    console.log(JSON.stringify({ ...status, settingsFile: file }, null, 2));
    return;
  }

  head('Swarm');
  const stateLabel = {
    off: `${c.gray}off${c.reset}`,
    'read-only': `${c.yellow}read-only${c.reset}`,
    full: `${c.green}full${c.reset}`,
  }[status.state];
  kv('gate', stateLabel);
  kv('backend', status.backend);
  kv('teammate mode', status.teammateMode);
  kv('teams', String(status.teams.length));
  kv('templates', String(status.templates.length));
  console.log('');
  console.log(`  ${c.gray}${status.reason}${c.reset}`);
  console.log('');

  if (broken) {
    warn(`${file} is not valid JSON — the swarm is off and the file was left alone`);
  } else if (missing) {
    info(`no settings file yet: ${file}`);
  }

  for (const w of status.warnings) warn(w);

  if (status.state === 'off') {
    info('turn it on with: puku-powerpack swarm enable');
  } else if (status.state === 'read-only') {
    info('allow spawning with: puku-powerpack swarm enable --full');
  }
  console.log('');
}

/**
 * Delegate to the `puku-secrets` CLI.
 */
function cmdSecrets(args) {
  const runner = path.join(REPO_ROOT, 'bin', 'puku-secrets.mjs');
  const res = spawnSync(process.execPath, [runner, ...args], { stdio: 'inherit' });
  process.exit(res.status ?? 0);
}

/**
 * Remove the hook paths from `settings.json`.
 *
 * The hooks directory is about to be deleted, so any `hooks` entry that
 * points inside it would leave a dangling path and make puku-cli warn on
 * every launch. The user's permission rules are untouched.
 */
function unhookSettings() {
  const s = path.join(PUKU_HOME, 'settings.json');
  if (!exists(s)) return;
  let settings;
  try {
    settings = JSON.parse(fs.readFileSync(s, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    warn('settings.json is not valid JSON — left as-is');
    return;
  }
  if (!settings || typeof settings !== 'object') return;

  const hooks = settings.hooks;
  if (!hooks || typeof hooks !== 'object') return;

  const before = JSON.stringify(hooks);
  const cleaned = {};
  for (const [event, entries] of Object.entries(hooks)) {
    if (!Array.isArray(entries)) {
      cleaned[event] = entries;
      continue;
    }
    const kept = entries.filter((e) => {
      const p = typeof e === 'string' ? e : e && e.command ? e.command : '';
      // Only drop entries that point INTO the powerpack's own hooks
      // directory. A user's own hook elsewhere is left alone.
      return !String(p).includes(path.join(PUKU_HOME, 'hooks'));
    });
    if (kept.length) cleaned[event] = kept;
  }

  if (JSON.stringify(cleaned) === before) return;

  settings.hooks = cleaned;
  backupFile(s);
  fs.writeFileSync(s, JSON.stringify(settings, null, 2) + '\n', 'utf8');
  ok('removed the powerpack hook entries from settings.json');
}

function cmdUninstall(args) {
  const flags = parseFlags(args);
  if (!flags.yes && !flags.force) {
    console.log('This will:');
    console.log('  - restore the original puku-cli bundle');
    console.log('  - remove installed hooks, skills, agents, keybindings from ' + PUKU_HOME);
    console.log('  - remove the backups/, audit/ and powerpack/ directories');
    console.log('  - remove the ~/bin command shims');
    console.log('  - leave settings.json permissions intact unless --purge is given');
    console.log('');
    const res = spawnSync(IS_WIN ? 'cmd' : 'sh', IS_WIN ? ['/c', 'echo Y | more'] : ['-c', 'echo Y'], { stdio: 'inherit' });
    if (res.status !== 0) die('aborted');
  }

  // The bundle is restored through the patcher's VERIFIED restore path, so
  // a truncated copy can never be left behind and the marker is only
  // deleted once the pristine file is confirmed in place.
  const bundle = findBundle();
  if (bundle) {
    const res = restoreBundle(bundle);
    if (res?.ok) ok('restored the pristine bundle');
    else warn(`bundle not restored: ${res?.error || 'unknown reason'}`);
  } else {
    warn('the puku-cli bundle was not found — nothing to restore');
  }

  for (const dir of ['hooks', 'skills', 'agents']) {
    const d = path.join(PUKU_HOME, dir);
    if (exists(d)) {
      fs.rmSync(d, { recursive: true, force: true });
      ok(`removed ${dir}/`);
    }
  }

  for (const file of ['keybindings.json', 'mouse.env']) {
    const f = path.join(PUKU_HOME, file);
    if (exists(f)) {
      fs.rmSync(f, { force: true });
      ok(`removed ${file}`);
    }
  }

  for (const dir of ['backups', 'audit', 'powerpack']) {
    const d = path.join(PUKU_HOME, dir);
    if (exists(d)) {
      fs.rmSync(d, { recursive: true, force: true });
      ok(`removed ${dir}/`);
    }
  }

  // The command shims the installer wrote into ~/bin.
  const shimDir = path.join(os.homedir(), 'bin');
  const shimNames = ['puku-powerpack', 'puku-mode', 'puku-mouse', 'puku-hosts', 'puku-secrets'];
  let removedShims = 0;
  for (const name of shimNames) {
    for (const suffix of ['', '.mjs', '.cmd']) {
      const f = path.join(shimDir, name + suffix);
      if (exists(f)) {
        fs.rmSync(f, { force: true });
        removedShims++;
      }
    }
  }
  if (removedShims) ok(`removed ${removedShims} command shim(s) from ${shimDir}`);

  // The Windows launchers in the npm bin dir.
  const npmDir = path.join(process.env.APPDATA || '', 'npm');
  for (const name of ['puku-god.cmd', 'puku-godmode.cmd', 'puku-replay.cmd']) {
    const f = path.join(npmDir, name);
    if (exists(f)) {
      fs.rmSync(f, { force: true });
      ok(`removed ${name}`);
    }
  }

  // Any leftover patch markers, so a later install starts clean.
  if (bundle) {
    const m = markerPath(bundle);
    if (exists(m)) {
      fs.rmSync(m, { force: true });
      ok('removed the patch marker');
    }
  }

  unhookSettings();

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
  features          Report the state of every powerpack feature
  launchers         Report (or --install) the Windows launcher scripts
  sandbox           Report (or --repair) the Windows sandbox + puku-win path
  permissions       Explain the permission rules and how they are evaluated
  apply <pack>      Apply a permission pack (safe-default | autopilot | readonly)
  patch             Apply / check / restore the bundle patches
  gc                Remove old pristine bundle backups
  fix-path          Add the directories puku-cli needs to your Windows PATH
  hosts             Manage remote hosts (list | add | rm | exec | put | get | status)
  secrets           Manage the secret store (list | set | get | delete | backend | migrate)
  theme             Apply a theme preset (list | <preset> | --reset | --from <file>)
  model             Inspect the model tiers, profiles and extra models
  swarm             Control the agent-team gate (status | list | templates | create | enable | disable)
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
  --install         launchers: create the missing launcher scripts
  --repair          sandbox: write the resolved puku-win path into settings.json
  --verbose         permissions: list every allow / deny / ask rule
  --reset           theme: restore the upstream theme
  --from <file>     theme: build a scheme from a Ghostty / MobaXterm palette
  --purge           uninstall: also remove settings.json
  --yes             uninstall: skip the confirmation prompt

${c.bold}In-session commands${c.reset}
  /mode <mode>      Switch permission mode (also via /pp mode)
  /pp doctor        In-session diagnostics
  /pp godmode       Godmode availability + how to enable it
  /pp sandbox       Sandbox state + the UAC-elevation fix
  /pp dragdrop      Toggle drag-and-drop file support
  /pp replay        Replay browser status
  /pp hosts         List the configured remote hosts
  /pp secrets       List the stored secret names
  /pp theme         Apply a theme preset (or preview the palettes)
  /pp model         Show the model tiers and profiles
  /pp swarm         Show the agent-team gate state and the available teams
  /pp where         cwd, config dir, session and integration status
  /pp tasks         Background tasks, todos and file tracking
  /pp diff          Files edited in this session
  /pp why           Why the current permission mode behaves as it does
  /replay [filter]  Colourised, category-grouped history browser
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
    if (['check', 'restore', 'dry-run', 'json', 'yes', 'force', 'purge', 'install'].includes(key)) flags[key] = true;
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
  gc: cmdGc,
  'fix-path': cmdFixPath,
  features: cmdFeatures,
  launchers: cmdLaunchers,
  sandbox: cmdSandbox,
  permissions: cmdPermissions,
  hosts: cmdHosts,
  secrets: cmdSecrets,
  theme: cmdTheme,
  model: cmdModel,
  swarm: cmdSwarm,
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
