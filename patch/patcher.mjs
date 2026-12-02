#!/usr/bin/env node
/**
 * puku-cli-windows-powerpack — unified bundle patcher.
 *
 * Design rules (non-negotiable; the bundle is a ~9.9 MB minified artifact and
 * a bad write bricks the user's CLI):
 *
 *  1. NEVER write unless every patch validated its anchor.
 *  2. Always back up the pristine bundle before the first write.
 *  3. Always verify the result parses (`node --check`) before committing it.
 *  4. Idempotent — applying twice must produce a byte-identical file.
 *  5. If an anchor is missing (CLI upgraded, minifier changed), SKIP loudly
 *     rather than guessing. A skip is recoverable; a corrupt bundle is not.
 *
 * Patch modules register themselves by assigning to a global registry, which
 * lets us load them synchronously without parsing/minifying ESM by hand:
 *
 *   globalThis.__PUKU_PATCHES__.push({ name, description, marker, required, apply })
 *
 * Usage:
 *   node patch/patcher.mjs --bundle <path> [--check] [--restore] [--json] [--only <name>]
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PATCHES_DIR = path.join(HERE, 'patches');
const require = createRequire(import.meta.url);

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const md5 = (buf) => crypto.createHash('md5').update(buf).digest('hex');

export function pukuHome() {
  return process.env.PUKU_HOME || path.join(os.homedir(), '.puku-cli');
}

function backupDir() {
  return path.join(pukuHome(), 'backups');
}

/**
 * The marker records what we patched.
 *
 * It lives next to the bundle (so it travels with an npm install) but is keyed
 * by the bundle's absolute path, because a directory can legitimately contain
 * more than one bundle — e.g. during testing, where each fixture is a copy in
 * the same temp directory.
 */
export function markerPath(bundlePath) {
  const dir = path.dirname(bundlePath);
  const tag = crypto.createHash('md5').update(path.resolve(bundlePath)).digest('hex').slice(0, 8);
  return path.join(dir, `.puku-powerpack.${tag}.json`);
}

/** Locate the installed puku-cli bundle. */
export function findBundle() {
  const explicit = process.env.PUKU_CLI_BUNDLE;
  if (explicit && fs.existsSync(explicit)) return explicit;

  const candidates = [
    process.env.APPDATA
      ? path.join(process.env.APPDATA, 'npm', 'node_modules', '@puku', 'puku-cli', 'dist', 'cli.mjs')
      : null,
    path.join(os.homedir(), '.npm-global', 'lib', 'node_modules', '@puku', 'puku-cli', 'dist', 'cli.mjs'),
    '/usr/local/lib/node_modules/@puku/puku-cli/dist/cli.mjs',
    '/opt/homebrew/lib/node_modules/@puku/puku-cli/dist/cli.mjs',
  ].filter(Boolean);

  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }

  // Fall back to whatever `puku-cli` resolves to on PATH.
  for (const cmd of ['puku-cli', 'puku']) {
    try {
      const resolved = execFileSync(process.platform === 'win32' ? 'where' : 'which', [cmd], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      })
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)[0];
      if (!resolved) continue;
      const guess = path.join(path.dirname(resolved), 'dist', 'cli.mjs');
      if (fs.existsSync(guess)) return guess;
      if (resolved.endsWith('cli.mjs')) return resolved;
    } catch {
      /* not on PATH */
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Patch registry
// ---------------------------------------------------------------------------

/**
 * Thrown when a patch's anchor is missing from the bundle (usually because the
 * CLI was upgraded and the minified code moved). The patcher converts this
 * into a loud SKIP, never into a write.
 */
export class AnchorError extends Error {
  constructor(patchName, detail) {
    super(
      `anchor not found (${detail}). The CLI was probably upgraded and the ` +
        `minified code moved. This patch is OPTIONAL — it will be skipped, not applied.`
    );
    this.name = 'AnchorError';
    this.patchName = patchName;
  }
}

/**
 * A patch module exports a default object:
 *   export default { name, description, marker, required?, apply(src) }
 *
 * `apply(src)` returns `{ src, notes? }` when it changes something, or `null`
 * when the patch is already present. It should throw an `AnchorError` when the
 * anchor cannot be found.
 */
function loadPatchesSync() {
  const files = fs
    .readdirSync(PATCHES_DIR)
    .filter((f) => f.endsWith('.mjs'))
    .sort();
  const patches = [];
  for (const f of files) {
    const file = path.join(PATCHES_DIR, f);
    // require() of an .mjs fails on older Node, so read + transform to a
    // CommonJS-ish module ourselves. Patch modules are intentionally simple.
    const code = fs.readFileSync(file, 'utf8');
    const body = transformEsmToCjs(code, f);
    const mod = { exports: {} };
    // eslint-disable-next-line no-new-func
    const fn = new Function('exports', 'require', 'module', '__filename', '__dirname', body);
    fn(mod.exports, require, mod, file, path.dirname(file));
    const def = mod.exports.default || mod.exports;
    if (!def || !def.name || typeof def.apply !== 'function') {
      throw new Error(
        `Patch module ${f} must export default { name, description, marker, apply }.`
      );
    }
    patches.push(def);
  }
  return patches;
}

/**
 * Minimal ESM -> CJS transform for our own patch files.
 * Handles: `import X from '...'`, `import {a,b} from '...'`,
 * `export default`, `export const|let|var|function|class`.
 */
function transformEsmToCjs(code, filename) {
  const imports = [];
  let out = code.replace(
    /^\s*import\s+(?:([\w$]+)|\{([^}]*)\})\s+from\s+['"]([^'"]+)['"];?\s*$/gm,
    (_m, def, named, mod) => {
      if (def) imports.push(`const ${def} = require(${JSON.stringify(mod)});`);
      else if (named) {
        const parts = named
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .map((s) => {
            const [orig, alias] = s.split(/\s+as\s+/).map((x) => x.trim());
            return alias ? `${orig}: ${alias}` : orig;
          });
        imports.push(`const { ${parts.join(', ')} } = require(${JSON.stringify(mod)});`);
      }
      return '';
    }
  );

  // Rewrite `export default X` -> `module.exports.default = X`
  out = out.replace(/^\s*export\s+default\s+/gm, 'module.exports.default = ');

  // Rewrite `export const|let|var|function|class NAME` -> `const|let|var|function|class NAME`
  // and collect the names so we can also expose them on module.exports.
  const exported = [];
  out = out.replace(/^\s*export\s+(const|let|var|function|class)\s+([\w$]+)/gm, (_m, kind, name) => {
    exported.push(name);
    return `${kind} ${name}`;
  });

  const tail = exported.length
    ? `\nmodule.exports.__named = { ${exported.join(', ')} };`
    : '';

  return `${out}\n${tail}${imports.length ? '\n' + imports.join('\n') : ''}\n`;
}

let _patchCache = null;
function patches() {
  if (!_patchCache) _patchCache = loadPatchesSync();
  return _patchCache;
}

/**
 * Drop the cached patch list so the next call re-reads the patches directory.
 * Used by the test suite after it adds or removes a temporary patch file.
 */
export function clearPatchCache() {
  _patchCache = null;
}

// ---------------------------------------------------------------------------
// Backup / restore
// ---------------------------------------------------------------------------

export function readMarker(bundlePath) {
  try {
    return JSON.parse(fs.readFileSync(markerPath(bundlePath), 'utf8'));
  } catch {
    return null;
  }
}

function writeMarker(bundlePath, data) {
  fs.writeFileSync(markerPath(bundlePath), JSON.stringify(data, null, 2) + '\n', 'utf8');
}

/** Find the pristine (pre-patch) bundle. */
export function findPristineBundle(bundlePath) {
  const marker = readMarker(bundlePath);
  if (marker && marker.pristineBackup && fs.existsSync(marker.pristineBackup)) {
    return marker.pristineBackup;
  }
  const dir = backupDir();
  if (!fs.existsSync(dir)) return null;
  const backups = fs
    .readdirSync(dir)
    .filter((f) => f.startsWith('cli.mjs.orig-'))
    .sort()
    .reverse();
  let cur = null;
  try {
    cur = md5(fs.readFileSync(bundlePath));
  } catch {
    return null;
  }
  for (const b of backups) {
    const p = path.join(dir, b);
    try {
      if (md5(fs.readFileSync(p)) === cur) return p;
    } catch {
      /* ignore */
    }
  }
  return null;
}

/**
 * Ensure a pristine backup exists for this bundle. Returns the backup path.
 *
 * The backup is created from the bundle's CURRENT content. If the bundle is
 * already patched, the marker is consulted first so that we keep pointing at
 * the original pristine copy rather than a backup of a patched bundle.
 */
export function ensureBackup(bundlePath) {
  // If we have already patched THIS bundle, the pristine copy is the one we
  // recorded in its marker — never overwrite it with a patched copy.
  const marker = readMarker(bundlePath);
  if (
    marker &&
    marker.bundle &&
    path.resolve(marker.bundle) === path.resolve(bundlePath) &&
    marker.pristineBackup &&
    fs.existsSync(marker.pristineBackup)
  ) {
    return marker.pristineBackup;
  }

  fs.mkdirSync(backupDir(), { recursive: true });
  // Include a hash of the bundle path so two different bundles (e.g. during
  // testing) never share a backup file.
  const tag = crypto.createHash('md5').update(path.resolve(bundlePath)).digest('hex').slice(0, 8);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let target = path.join(backupDir(), `cli.mjs.orig-${tag}-${stamp}`);
  let n = 0;
  while (fs.existsSync(target)) {
    n += 1;
    target = path.join(backupDir(), `cli.mjs.orig-${tag}-${stamp}-${n}`);
  }
  fs.copyFileSync(bundlePath, target);
  return target;
}

// ---------------------------------------------------------------------------
// Apply
// ---------------------------------------------------------------------------

export function applyPatches(bundlePath, opts = {}) {
  const results = [];
  const only = opts.only || null;

  if (!fs.existsSync(bundlePath)) {
    return { results, changed: false, backup: null, error: `Bundle not found: ${bundlePath}` };
  }

  let src = fs.readFileSync(bundlePath, 'utf8');
  const originalLength = src.length;

  for (const p of patches()) {
    if (only && p.name !== only) continue;

    if (src.includes(p.marker)) {
      results.push({ name: p.name, status: 'already', description: p.description });
      continue;
    }

    let out;
    try {
      out = p.apply(src);
    } catch (err) {
      if (err && err.name === 'AnchorError') {
        results.push({
          name: p.name,
          status: 'skipped',
          description: p.description,
          reason: err.message,
          required: !!p.required,
        });
        continue;
      }
      results.push({
        name: p.name,
        status: 'error',
        description: p.description,
        reason: err && err.message ? err.message : String(err),
      });
      continue;
    }

    if (!out || out.src === src) {
      results.push({ name: p.name, status: 'already', description: p.description });
      continue;
    }

    src = out.src;
    results.push({
      name: p.name,
      status: 'applied',
      description: p.description,
      notes: out.notes || [],
    });
  }

  const changed = src !== fs.readFileSync(bundlePath, 'utf8');
  if (!changed) {
    return { results, changed: false, backup: null, bytesBefore: originalLength };
  }

  // Gate: the patched bundle MUST parse before we are allowed to write it.
  const syntaxOk = syntaxCheck(src);
  if (!syntaxOk.ok) {
    return {
      results,
      changed: false,
      backup: null,
      bytesBefore: originalLength,
      error: 'Patched bundle failed `node --check` — nothing was written.\n  ' + syntaxOk.error,
    };
  }

  if (opts.dryRun) {
    return { results, changed: true, backup: null, bytesBefore: originalLength, dryRun: true };
  }

  const backup = ensureBackup(bundlePath);
  const prevMarker = readMarker(bundlePath);
  const appliedNames = new Set([
    ...((prevMarker && prevMarker.applied) || []),
    ...results.filter((r) => r.status === 'applied').map((r) => r.name),
  ]);

  writeMarker(bundlePath, {
    version: 1,
    bundle: bundlePath,
    pristineBackup: backup,
    pristineMd5: md5(fs.readFileSync(backup)),
    applied: [...appliedNames],
    patchedAt: new Date().toISOString(),
  });

  fs.writeFileSync(bundlePath, src, 'utf8');
  return { results, changed: true, backup, bytesBefore: originalLength };
}

/** Restore the pristine bundle. */
export function restoreBundle(bundlePath) {
  const pristine = findPristineBundle(bundlePath);
  if (!pristine) {
    return { ok: false, error: `No pristine backup found for ${bundlePath}` };
  }
  fs.copyFileSync(pristine, bundlePath);
  try {
    fs.unlinkSync(markerPath(bundlePath));
  } catch {
    /* ignore */
  }
  return { ok: true, restoredFrom: pristine };
}

/** Inspect current patch state without modifying anything. */
export function inspectBundle(bundlePath) {
  const out = {
    bundle: bundlePath,
    exists: fs.existsSync(bundlePath),
    applied: [],
    stale: false,
    pristineBackup: null,
    md5: null,
    patches: [],
  };
  if (!out.exists) {
    out.patches = patches().map((p) => ({
      name: p.name,
      description: p.description,
      marker: p.marker,
      present: false,
    }));
    return out;
  }

  out.md5 = md5(fs.readFileSync(bundlePath));
  const marker = readMarker(bundlePath);
  const src = fs.readFileSync(bundlePath, 'utf8');

  out.patches = patches().map((p) => ({
    name: p.name,
    description: p.description,
    marker: p.marker,
    present: src.includes(p.marker),
  }));

  if (marker) {
    out.pristineBackup = marker.pristineBackup || null;
    out.applied = (marker.applied || []).filter((n) => {
      const p = patches().find((x) => x.name === n);
      return p ? src.includes(p.marker) : false;
    });
  }

  // Detect patches present in the bundle but not recorded in the marker.
  for (const p of patches()) {
    if (src.includes(p.marker) && !out.applied.includes(p.name)) {
      out.applied.push(p.name);
    }
  }

  // Stale = the marker says we patched, but the current bundle no longer has
  // all the markers (i.e. the CLI was upgraded and overwrote our patch).
  if (marker && (marker.applied || []).length) {
    out.stale = !(marker.applied || []).every((n) => {
      const p = patches().find((x) => x.name === n);
      if (!p) return false;
      return src.includes(p.marker);
    });
  }

  return out;
}

// ---------------------------------------------------------------------------
// Syntax check
// ---------------------------------------------------------------------------

export function syntaxCheck(source) {
  const tmp = path.join(os.tmpdir(), `puku-pp-check-${process.pid}-${Date.now()}.mjs`);
  try {
    fs.writeFileSync(tmp, source, 'utf8');
    execFileSync(process.execPath, ['--check', tmp], { stdio: ['ignore', 'pipe', 'pipe'] });
    return { ok: true };
  } catch (err) {
    const msg = (err.stderr && err.stderr.toString()) || err.message || String(err);
    return { ok: false, error: msg.split('\n').slice(0, 6).join('\n') };
  } finally {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
  }
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const args = { bundle: null, check: false, restore: false, json: false, only: null, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--bundle') args.bundle = argv[++i];
    else if (a === '--check') args.check = true;
    else if (a === '--restore') args.restore = true;
    else if (a === '--json') args.json = true;
    else if (a === '--only') args.only = argv[++i];
    else if (a === '--dry-run') args.dryRun = true;
    else if (a.startsWith('--bundle=')) args.bundle = a.slice(9);
    else if (a.startsWith('--only=')) args.only = a.slice(7);
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const bundle = args.bundle || findBundle();

  if (!bundle) {
    const msg =
      'Could not locate the puku-cli bundle.\n' +
      'Set PUKU_CLI_BUNDLE=/path/to/cli.mjs or pass --bundle <path>.';
    if (args.json) console.log(JSON.stringify({ ok: false, error: msg }, null, 2));
    else console.error(msg);
    process.exit(1);
  }

  if (args.restore) {
    const r = restoreBundle(bundle);
    if (args.json) console.log(JSON.stringify(r, null, 2));
    else if (r.ok) console.log(`Restored pristine bundle from ${r.restoredFrom}`);
    else console.error(r.error);
    process.exit(r.ok ? 0 : 1);
  }

  if (args.check) {
    const state = inspectBundle(bundle);
    if (args.json) console.log(JSON.stringify(state, null, 2));
    else {
      console.log(`Bundle:  ${state.bundle}`);
      console.log(`Applied: ${state.applied.length ? state.applied.join(', ') : '(none)'}`);
      console.log(`Stale:   ${state.stale ? 'YES — run `puku-powerpack patch` to re-apply' : 'no'}`);
    }
    process.exit(0);
  }

  const res = applyPatches(bundle, { only: args.only, dryRun: args.dryRun });

  if (args.json) {
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.error ? 1 : 0);
  }

  console.log(`\npuku-cli-windows-powerpack — patching ${bundle}\n`);
  for (const r of res.results) {
    const icon = { applied: '[applied] ', already: '[present] ', skipped: '[SKIPPED] ', error: '[ERROR]   ' }[r.status];
    console.log(`  ${icon} ${r.name} — ${r.description}`);
    if (r.reason) console.log(`             ${r.reason.split('\n')[0]}`);
    if (r.notes && r.notes.length) for (const n of r.notes) console.log(`             ${n}`);
  }
  if (res.error) {
    console.error(`\nFAILED: ${res.error}\n`);
    process.exit(1);
  }
  if (res.dryRun) {
    console.log('\n(dry run — nothing written)\n');
    process.exit(0);
  }
  if (res.changed) {
    console.log(`\nBackup:  ${res.backup}`);
    console.log('Verified with `node --check` before writing.\n');
  } else {
    console.log('\nNothing to do — bundle already patched.\n');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().catch((err) => {
    console.error(err && err.message ? err.message : err);
    process.exit(1);
  });
}
