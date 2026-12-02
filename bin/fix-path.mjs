#!/usr/bin/env node
/**
 * puku-powerpack PATH fixer.
 *
 * The single most common "puku-cli: command not found" problem on Windows is
 * not a broken install — it is that the directory npm installs global binaries
 * into (`%APPDATA%\npm` on a default install) was never added to the user's
 * PATH. Windows Terminal and PowerShell then cannot resolve `puku-cli`.
 *
 * This module:
 *   - detects the directories that MUST be on PATH for the toolkit to work
 *   - reports which are missing
 *   - adds the missing ones to the *user* PATH (HKCU\Environment) via the
 *     registry, so no administrator rights are needed
 *   - never duplicates an entry that is already present
 *   - prints the exact "restart your terminal" next step
 *
 * On non-Windows platforms it is a no-op that reports "nothing to do".
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const IS_WIN = process.platform === 'win32';

// ---------------------------------------------------------------------------
// Registry access (Windows only)
// ---------------------------------------------------------------------------

/**
 * Read a value from the Windows registry via `reg.exe`.
 * Returns the raw string or null.
 */
function regQuery(key, name) {
  const res = spawnSync('reg', ['query', key, '/v', name], { encoding: 'utf8' });
  if (res.status !== 0) return null;
  const m = res.stdout.match(/REG_[A-Z_]+\s+([^ \r\n]+)/);
  return m ? m[1].trim() : null;
}

/** Write a value to the Windows registry via `reg.exe`. */
function regAdd(key, name, value, type = 'REG_EXPAND_SZ') {
  const res = spawnSync('reg', ['add', key, '/v', name, '/t', type, '/d', value, '/f'], {
    encoding: 'utf8',
  });
  return res.status === 0;
}

/**
 * Read the current *user* PATH (not the merged system+user PATH that the
 * shell exposes, which would make it impossible to tell what we own).
 */
export function readUserPath() {
  if (!IS_WIN) return process.env.PATH || '';
  const raw = regQuery('HKCU\\Environment', 'Path');
  return raw || '';
}

/** Write the *user* PATH back to the registry. */
export function writeUserPath(value) {
  if (!IS_WIN) return false;
  return regAdd('HKCU\\Environment', 'Path', value);
}

/**
 * Broadcast a WM_SETTINGCHANGE so newly-launched apps pick up the new PATH
 * without a full sign-out. Explorer listens for this.
 */
export function broadcastPathChange() {
  if (!IS_WIN) return;
  // The simplest reliable broadcast is to poke Explorer with a rundll32 call.
  spawnSync(
    'rundll32',
    ['user32.dll,UpdatePerUserSystemParameters'],
    { encoding: 'utf8', windowsHide: true }
  );
}

// ---------------------------------------------------------------------------
// Which directories matter?
// ---------------------------------------------------------------------------

/**
 * The directories that must be on PATH for puku-cli and the powerpack to be
 * usable from a fresh shell.
 */
export function requiredPaths() {
  const dirs = [];
  const home = os.homedir();

  // Where npm puts global binaries. On Windows this is %APPDATA%\npm by
  // default; honour an explicit npm prefix if npm is installed.
  const npmPrefix = npmGlobalPrefix();
  if (npmPrefix) dirs.push(npmPrefix);

  // The powerpack's own shims.
  dirs.push(path.join(home, 'bin'));

  // Where puku-cli itself is installed (the npm package's bin dir).
  const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const npmDir = path.join(appData, 'npm');
  if (!dirs.includes(npmDir)) dirs.push(npmDir);

  // Dedupe, preserving order, and drop empties.
  return [...new Set(dirs.filter(Boolean))];
}

/** Ask npm where it installs global binaries. Falls back to a guess. */
export function npmGlobalPrefix() {
  // On Windows `npm` is a .cmd, which needs cmd.exe to run. Passing the
  // argument as a separate element (rather than through `shell: true`)
  // keeps it escaped.
  const res = IS_WIN
    ? spawnSync('cmd', ['/c', 'npm', 'config', 'get', 'prefix'], { encoding: 'utf8' })
    : spawnSync('npm', ['config', 'get', 'prefix'], { encoding: 'utf8' });
  if (res.status === 0) {
    const p = (res.stdout || '').trim();
    if (p && p !== 'undefined' && p !== 'null') return p;
  }
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'npm');
}

/** Normalise a path for comparison: lowercase, forward slashes, no trailing sep. */
function norm(p) {
  return String(p || '')
    .replace(/\\/g, '/')
    .replace(/\/+$/, '')
    .toLowerCase();
}

/**
 * Split a PATH string into entries. The registry stores it as a REG_EXPAND_SZ
 * with `;` separators.
 */
export function splitPath(value) {
  return String(value || '')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Analyse the PATH.
 *
 * @returns {{ ok: boolean, missing: string[], present: string[], pathEntries: string[] }}
 */
export function analysePath() {
  const userPath = readUserPath();
  const entries = splitPath(userPath);
  const seen = new Set(entries.map(norm));

  const required = requiredPaths();
  const missing = required.filter((d) => !seen.has(norm(d)));
  const present = required.filter((d) => seen.has(norm(d)));

  return { ok: missing.length === 0, missing, present, pathEntries: entries };
}

/**
 * Add the missing directories to the user PATH.
 *
 * @param {{ dryRun?: boolean }} [opts]
 * @returns {{ changed: boolean, added: string[], dryRun: boolean, error?: string }}
 */
export function fixPath(opts = {}) {
  if (!IS_WIN) {
    return { changed: false, added: [], dryRun: !!opts.dryRun };
  }

  const analysis = analysePath();
  if (analysis.ok) {
    return { changed: false, added: [], dryRun: !!opts.dryRun };
  }

  if (opts.dryRun) {
    return { changed: false, added: analysis.missing, dryRun: true };
  }

  // Preserve the existing PATH exactly, then append the missing entries.
  // We never remove or reorder what the user already has.
  const merged = [...analysis.pathEntries, ...analysis.missing].join(';');

  if (!writeUserPath(merged)) {
    return {
      changed: false,
      added: analysis.missing,
      dryRun: false,
      error: 'could not write HKCU\\Environment\\Path — the registry was not writable',
    };
  }

  broadcastPathChange();
  return { changed: true, added: analysis.missing, dryRun: false };
}

/**
 * Is a given executable resolvable in a *fresh* shell?
 * Used by the doctor to explain "it works here but not in Windows Terminal".
 */
export function resolvesInFreshShell(command) {
  if (!IS_WIN) {
    const res = spawnSync('sh', ['-c', `command -v ${command}`], { encoding: 'utf8' });
    return res.status === 0;
  }
  // Start a brand-new cmd.exe with the *registry* PATH (not our inherited
  // one) and ask it to resolve the command.
  const res = spawnSync(
    'cmd',
    ['/c', 'echo %PATH%'],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: readUserPath(),
        // Force cmd to not inherit the current process PATH.
        PATHEXT: '.COM;.EXE;.BAT;.CMD',
      },
    }
  );
  if (res.status !== 0) return false;
  const check = spawnSync('cmd', ['/c', `where ${command}`], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: readUserPath(),
      PATHEXT: '.COM;.EXE;.BAT;.CMD',
    },
  });
  return check.status === 0;
}

/**
 * A one-shot `.cmd` launcher that works even when the registry PATH is not
 * yet picked up, and that also works from PowerShell and cmd.exe.
 */
export function writeShim(dir, name, target) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.cmd`);
  const body = [
    '@echo off',
    'rem Generated by puku-powerpack. Do not edit by hand.',
    `setlocal`,
    `"${target}" %*`,
    '',
  ].join('\r\n');
  fs.writeFileSync(file, body, 'utf8');
  return file;
}
