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
 * The WINDOWS home directory.
 *
 * `os.homedir()` is NOT reliable here. Under WSL (or Git Bash with a
 * POSIX-ish environment) it returns the LINUX home — `/home/user` — and
 * `path.join(home, 'bin')` then produces `/home/user/bin`, a path that
 * means nothing to the Windows shell. Writing that into the Windows
 * registry PATH produces a silently broken PATH: the entry is present
 * but unusable, and the user is left with "command not found" for
 * puku-cli even though the fix "succeeded".
 *
 * So on Windows we resolve the home from Windows' own environment
 * variables, and only fall back to `os.homedir()` if none of them are
 * present.
 */
export function windowsHome() {
  if (!IS_WIN) return os.homedir();

  // USERPROFILE is the canonical one. HOMEDRIVE + HOMEPATH is the
  // fallback for the (rare) case where USERPROFILE is unset.
  const profile = process.env.USERPROFILE;
  if (profile && path.isAbsolute(profile)) return path.normalize(profile);

  const drive = process.env.HOMEDRIVE;
  const homePath = process.env.HOMEPATH;
  if (drive && homePath) return path.normalize(drive + homePath);

  // Last resort. If os.homedir() still returns a POSIX path, it is
  // useless on Windows — return '' so the caller can skip the entry
  // rather than write a broken one.
  const h = os.homedir();
  if (path.isAbsolute(h) && !/^\/[a-z]/i.test(h.replace(/\\/g, '/'))) {
    return path.normalize(h);
  }
  return '';
}

/**
 * The directories that must be on PATH for puku-cli and the powerpack to be
 * usable from a fresh shell.
 */
export function requiredPaths() {
  const dirs = [];
  const home = windowsHome();

  // Where npm puts global binaries. On Windows this is %APPDATA%\npm by
  // default; honour an explicit npm prefix if npm is installed.
  const npmPrefix = npmGlobalPrefix();
  if (npmPrefix) dirs.push(npmPrefix);

  // The powerpack's own shims.
  if (home) dirs.push(path.join(home, 'bin'));

  // Where puku-cli itself is installed (the npm package's bin dir).
  const appData = process.env.APPDATA || (home ? path.join(home, 'AppData', 'Roaming') : '');
  if (appData) {
    const npmDir = path.join(appData, 'npm');
    if (!dirs.includes(npmDir)) dirs.push(npmDir);
  }

  // Dedupe, preserving order, and drop empties.
  return [...new Set(dirs.filter(Boolean))];
}

/**
 * Is this path usable by the WINDOWS shell?
 *
 * A POSIX absolute path (`/home/user/bin`) is not: Windows will not
 * resolve it, and it silently breaks the PATH it is added to.
 */
export function isWindowsUsablePath(p) {
  if (!p) return false;
  const s = String(p);
  if (/^\/[a-z]/i.test(s)) return false; // /home/…, /mnt/c/…
  if (s.startsWith('\\\\')) return true; // UNC
  return /^[a-z]:[\\/]/i.test(s) || s.includes('\\');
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
    if (p && p !== 'undefined' && p !== 'null') {
      // npm run under WSL can report the LINUX prefix. It is not usable
      // from the Windows shell, so it is rejected here.
      if (!IS_WIN || isWindowsUsablePath(p)) return p;
    }
  }
  const home = windowsHome();
  const appData =
    process.env.APPDATA || (home ? path.join(home, 'AppData', 'Roaming') : '');
  return appData ? path.join(appData, 'npm') : '';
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

  // Never write a path the Windows shell cannot resolve. A POSIX path in
  // the registry PATH is worse than a missing entry: it looks fixed but
  // silently breaks every lookup that reaches it.
  const unusable = analysis.missing.filter((d) => !isWindowsUsablePath(d));
  if (unusable.length) {
    return {
      changed: false,
      added: [],
      dryRun: !!opts.dryRun,
      error:
        `refusing to write unusable Windows PATH entries: ${unusable.join(', ')}`,
    };
  }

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
