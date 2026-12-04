/**
 * lib/srtwin.mjs — resolve the Windows sandbox runtime binary (`puku-win.exe`).
 *
 * WHY THIS EXISTS
 * ---------------
 * puku-cli's sandbox on Windows is driven by `puku-win.exe`, which ships
 * INSIDE the installed npm package at:
 *
 *     @puku/puku-cli/node_modules/@puku-ai/sandbox-runtime/vendor/puku-win/<arch>/puku-win.exe
 *
 * But the CLI's own resolver (`M1()` in the bundle) NEVER falls back to that
 * vendored copy. It reads the path from the settings file and throws if it is
 * missing:
 *
 *     puku_win_not_found: no puku-win path configured; set windows.srtWin.path
 *     (e.g. to the exported VENDORED_PUKU_WIN_EXE constant for the packaged binary)
 *
 * So on a fresh install the `/sandbox` Dependencies panel shows a red line
 * even though the binary is right there on disk. The fix is to write the
 * resolved path into `~/.puku-cli/settings.json` under:
 *
 *     sandbox.windows.srtWin.path
 *
 * WHY WE RESOLVE IT DYNAMICALLY INSTEAD OF HARD-CODING A PATH
 * ---------------------------------------------------------
 * A hard-coded path breaks the moment:
 *   - the user installs puku-cli somewhere else,
 *   - the npm prefix changes,
 *   - the package is upgraded and the vendor layout moves,
 *   - the machine architecture differs (x64 vs arm64).
 *
 * Instead we import `VENDORED_PUKU_WIN_EXE` from the installed
 * `@puku-ai/sandbox-runtime` package via `createRequire`, so whatever the
 * package itself believes the path to be, we use. If that import fails we
 * fall back to a filesystem walk of the known vendor layout.
 *
 * THIS MODULE IS PURE — it never writes anything. The caller decides.
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

/** Candidate arch directory names, most likely first for the current machine. */
function archCandidates() {
  const arch = process.arch;
  const out = [];
  if (arch === 'x64') out.push('x64', 'amd64', 'x86_64');
  else if (arch === 'arm64') out.push('arm64', 'aarch64');
  else if (arch === 'ia32') out.push('ia32', 'x86');
  // Always keep the common ones as a last resort.
  out.push('x64', 'arm64');
  return [...new Set(out)];
}

/**
 * Try `require('@puku-ai/sandbox-runtime/dist/puku/win/puku-win.js')` and
 * read `VENDORED_PUKU_WIN_EXE` off it. This is the authoritative source —
 * the package knows where its own binary is.
 *
 * @param {string} fromDir a directory to resolve relative packages from
 * @returns {string|null} the absolute path to puku-win.exe, or null
 */
function fromPackageExport(fromDir) {
  try {
    const req = createRequire(path.join(fromDir, 'noop.js'));
    const mod = req('@puku-ai/sandbox-runtime/dist/puku/win/puku-win.js');
    const p = mod && (mod.VENDORED_PUKU_WIN_EXE || mod.default?.VENDORED_PUKU_WIN_EXE);
    if (p && typeof p === 'string' && fs.existsSync(p)) return p;
  } catch {
    /* package not installed here — fall through to the walk */
  }
  return null;
}

/**
 * Walk the known vendor layout inside a `node_modules` tree.
 *
 * @param {string} nodeModulesDir
 * @returns {string|null}
 */
function fromVendorWalk(nodeModulesDir) {
  if (!nodeModulesDir || !fs.existsSync(nodeModulesDir)) return null;
  const arches = archCandidates();
  // The runtime package can live at the top level or nested under puku-cli.
  const runtimeDirs = [
    path.join(nodeModulesDir, '@puku-ai', 'sandbox-runtime'),
    path.join(nodeModulesDir, '@puku', 'puku-cli', 'node_modules', '@puku-ai', 'sandbox-runtime'),
    path.join(nodeModulesDir, '@puku', 'puku-cli', 'node_modules', '@puku-ai', 'sandbox-runtime'),
  ];
  for (const runtimeDir of runtimeDirs) {
    if (!fs.existsSync(runtimeDir)) continue;
    for (const arch of arches) {
      const exe = path.join(runtimeDir, 'vendor', 'puku-win', arch, 'puku-win.exe');
      if (fs.existsSync(exe)) return exe;
    }
  }
  return null;
}

/**
 * Locate puku-win.exe.
 *
 * @param {object} [opts]
 * @param {string} [opts.cliDir] directory of the puku-cli package (to resolve
 *        the runtime package from). Defaults to the global npm root.
 * @returns {{path: string|null, source: string, tried: string[]}}
 */
export function resolveSrtWin(opts = {}) {
  const tried = [];

  const candidates = [];
  if (opts.cliDir) candidates.push(opts.cliDir);

  // The npm global root is the usual home for a global install.
  const appData = process.env.APPDATA || path.join(process.env.HOME || '', 'AppData', 'Roaming');
  const npmRoot = path.join(appData, 'npm', 'node_modules');
  candidates.push(path.join(npmRoot, '@puku', 'puku-cli'));

  // A local install in the current project.
  candidates.push(path.join(process.cwd(), 'node_modules', '@puku', 'puku-cli'));

  for (const dir of candidates) {
    if (!dir) continue;
    tried.push(dir);
    const hit = fromPackageExport(dir);
    if (hit) return { path: hit, source: 'package export (VENDORED_PUKU_WIN_EXE)', tried };
  }

  for (const dir of candidates) {
    if (!dir) continue;
    const nm = path.join(dir, 'node_modules');
    const hit = fromVendorWalk(nm) || fromVendorWalk(path.dirname(nm));
    if (hit) return { path: hit, source: 'vendor directory walk', tried };
  }

  return { path: null, source: 'not found', tried };
}

/**
 * Describe the CURRENT state of the srtWin path in the user's settings.
 *
 * @param {object|null} settings the parsed settings.json (or null)
 * @returns {{
 *   configured: boolean,
 *   path: string|null,
 *   exists: boolean,
 *   state: 'ok'|'missing'|'not-configured'|'unreadable',
 *   message: string
 * }}
 */
export function describeSrtWin(settings) {
  const sb = settings && typeof settings === 'object' ? settings.sandbox : null;
  const win = sb && typeof sb === 'object' ? sb.windows : null;
  const srt = win && typeof win === 'object' ? win.srtWin : null;
  const p = srt && typeof srt === 'object' ? srt.path : null;

  if (!p || typeof p !== 'string') {
    return {
      configured: false,
      path: null,
      exists: false,
      state: 'not-configured',
      message:
        'sandbox.windows.srtWin.path is not set — the CLI cannot find puku-win.exe. ' +
        'Run `puku-powerpack init` to write the vendored path automatically.',
    };
  }

  const exists = fs.existsSync(p);
  if (!exists) {
    return {
      configured: true,
      path: p,
      exists: false,
      state: 'missing',
      message:
        'sandbox.windows.srtWin.path points at a file that does not exist. ' +
        'It is probably stale after an upgrade — run `puku-powerpack init` to refresh it.',
    };
  }

  return {
    configured: true,
    path: p,
    exists: true,
    state: 'ok',
    message: 'sandbox.windows.srtWin.path is set and the binary exists.',
  };
}

/**
 * Build the settings block that should live under `sandbox` in settings.json.
 * Returns `null` when the binary cannot be located (we then leave the user's
 * settings alone rather than writing a broken path).
 *
 * @param {object} [opts]
 * @returns {{sandbox: object, resolvedPath: string, source: string}|null}
 */
export function buildSandboxSettings(opts = {}) {
  const r = resolveSrtWin(opts);
  if (!r.path) return null;
  return {
    sandbox: {
      enabled: false,
      failIfUnavailable: false,
      windows: {
        srtWin: {
          path: r.path,
        },
      },
    },
    resolvedPath: r.path,
    source: r.source,
  };
}
