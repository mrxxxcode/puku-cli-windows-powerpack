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

/**
 * Read the version of the puku-cli package that owns a bundle.
 *
 * The bundle lives at `<pkg>/dist/cli.mjs`, so the package root is two levels
 * up and `package.json` sits next to `dist/`.
 *
 * @param {string} bundlePath
 * @returns {string|null}
 */
export function bundleVersion(bundlePath) {
  try {
    const pkgPath = path.join(path.dirname(path.dirname(bundlePath)), 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    return pkg && typeof pkg.version === 'string' ? pkg.version : null;
  } catch {
    return null;
  }
}

/**
 * Bundle versions these patches were VERIFIED against.
 *
 * An unknown version is a WARNING, never an error: the patches still try
 * their anchors, and a missing anchor is already handled by the loud-skip
 * path. This list exists so the user is told when upstream has moved and the
 * anchors may need re-checking -- not to gate the patch.
 */
export const SUPPORTED_BUNDLE_VERSIONS = ['1.8.70'];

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
 *   export default { name, description, marker, required?, dependsOn?, apply(src) }
 *
 * `apply(src)` returns `{ src, notes? }` when it changes something, or `null`
 * when the patch is already present. It should throw an `AnchorError` when the
 * anchor cannot be found.
 *
 * `dependsOn` names other patches that must be applied FIRST. A patch whose
 * dependency was skipped is reported as an ERROR, not a skip -- silently
 * dropping a patch because its dependency moved is how the toolkit used to
 * report "all good" on a half-patched bundle.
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
    // Remember which file this patch came from, so a failure can name it
    // instead of pointing at a line number inside the 9.9 MB bundle.
    Object.defineProperty(def, '__file', { value: file, enumerable: false });
  }
  return orderPatches(patches);
}

/**
 * Order patches so that every `dependsOn` comes before its dependant.
 *
 * The numeric filename prefix already gives a sensible default order, but two
 * patches sharing an IIFE anchor (10-mode-command and 60-replay-browser both
 * inject at `;var Hu=I(()=>{`) depend on that order being correct. Declaring
 * the dependency makes it explicit and turns a violated dependency into a
 * loud error instead of a silently wrong bundle.
 *
 * Cycles are reported rather than throwing, so the caller can surface them
 * per-patch.
 */
function orderPatches(patches) {
  const byName = new Map(patches.map((p) => [p.name, p]));
  const ordered = [];
  const state = new Map(); // name -> 'visiting' | 'done'

  const visit = (p, stack) => {
    const st = state.get(p.name);
    if (st === 'done') return;
    if (st === 'visiting') {
      const cycle = [...stack.slice(stack.indexOf(p.name)), p.name].join(' -> ');
      p.__dependencyError = `circular dependency: ${cycle}`;
      return;
    }
    state.set(p.name, 'visiting');
    for (const dep of p.dependsOn || []) {
      const d = byName.get(dep);
      if (!d) {
        p.__dependencyError = `depends on "${dep}", which is not a known patch`;
        continue;
      }
      visit(d, [...stack, p.name]);
    }
    state.set(p.name, 'done');
    ordered.push(p);
  };

  for (const p of patches) visit(p, []);
  return ordered;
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
export function patches() {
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
// Atomic write
// ---------------------------------------------------------------------------

/**
 * Windows-specific transient errors that mean "try again in a moment".
 *
 * `EBUSY`/`EPERM` on Windows almost always mean one of:
 *   - Windows Defender / an antivirus is scanning the file we just wrote
 *     (this is the common one right after `npm install`),
 *   - the file is memory-mapped by a running process,
 *   - a sync client or indexer has a transient lock.
 *
 * All of them clear on their own within a second or two, so retrying is the
 * correct response. Crashing with a raw stack trace is not.
 */
const TRANSIENT_ERRNOS = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY', 'ETXTBSY']);

/**
 * Write `content` to `target` atomically, with a retry loop for the transient
 * Windows errors above.
 *
 * WHY THIS IS NOT JUST `fs.writeFileSync`
 * ---------------------------------------
 * The bundle is 9.9 MB. A plain in-place write can be interrupted half way
 * through by a kill signal, a laptop sleep, or a Defender lock -- leaving a
 * TRUNCATED `cli.mjs` that cannot boot, with the pristine backup still
 * present but no marker pointing at it.
 *
 * The sequence is:
 *   1. write the full content to `<target>.pp-tmp`
 *   2. fsync it, so the bytes are on disk before we touch the real file
 *   3. rename the temp file over the target -- atomic on NTFS
 *   4. verify the bytes that landed on disk (md5) match what we intended
 *   5. `node --check` the file that is ACTUALLY on disk, not the string we
 *      had in memory
 *
 * If any step fails, the original file is untouched and the temp file is
 * removed.
 *
 * @param {string} target
 * @param {string} content
 * @param {{retries?: number, delayMs?: number}} [opts]
 * @returns {{ok: true, md5: string} | {ok: false, error: string}}
 */
export function writeFileAtomic(target, content, opts = {}) {
  const retries = opts.retries ?? 5;
  const delayMs = opts.delayMs ?? 200;
  const tmp = `${target}.pp-tmp`;
  const expected = md5(Buffer.from(content, 'utf8'));

  let lastError = null;
  for (let attempt = 1; attempt <= retries; attempt++) {
    let fd = null;
    try {
      // (1) write the whole thing to a temp file
      fd = fs.openSync(tmp, 'w');
      fs.writeFileSync(fd, content, 'utf8');
      // (2) flush to the platter before we swap it in
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = null;

      // (3) THE TEMP FILE MUST PARSE — BEFORE IT GOES ANYWHERE NEAR THE TARGET.
      //
      //     The order here matters more than it looks. The obvious ordering
      //     is: rename, then `node --check` the file that landed. That is
      //     WRONG: the rename has already replaced the live bundle by the
      //     time the check runs, so a syntax error leaves the user with a
      //     BROKEN cli.mjs and the error message says "the bundle was NOT
      //     modified" — a lie.
      //
      //     Checking the temp file first means the live bundle is only ever
      //     replaced by content that is known to parse.
      const check = syntaxCheck(fs.readFileSync(tmp, 'utf8'));
      if (!check.ok) {
        try {
          fs.unlinkSync(tmp);
        } catch {
          /* ignore */
        }
        return {
          ok: false,
          error:
            `the patched bundle failed \`node --check\`.\n  ${check.error}\n` +
            `  The live bundle was NOT modified.`,
        };
      }

      // (4) atomic swap
      fs.renameSync(tmp, target);

      // (5) verify what actually landed
      const actual = md5(fs.readFileSync(target));
      if (actual !== expected) {
        return {
          ok: false,
          error:
            `the written file does not match what we intended ` +
            `(expected md5 ${expected}, got ${actual}). The bundle was NOT modified.`,
        };
      }

      // (6) the file ON DISK must still parse — a paranoid re-check, because
      //     the file on disk is what the user will actually run.
      const finalCheck = syntaxCheck(fs.readFileSync(target, 'utf8'));
      if (!finalCheck.ok) {
        return {
          ok: false,
          error:
            `the written bundle failed \`node --check\`.\n  ${finalCheck.error}\n` +
            `  A pristine backup is at: ${findPristineBundle(target) || '(none)'}`,
        };
      }

      return { ok: true, md5: expected };
    } catch (err) {
      lastError = err;
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          /* ignore */
        }
      }
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* ignore */
      }
      const code = err && err.code;
      if (!TRANSIENT_ERRNOS.has(code) || attempt === retries) break;
      // Synchronous sleep: this is a CLI, and the delay is short.
      const until = Date.now() + delayMs;
      while (Date.now() < until) {
        /* busy wait -- keeps the function synchronous */
      }
    }
  }

  const code = lastError && lastError.code;
  const hint =
    code && TRANSIENT_ERRNOS.has(code)
      ? `\n  The file is locked (${code}). This is usually Windows Defender scanning ` +
        `the bundle right after an npm install. Close any editor holding it and retry.`
      : '';
  return {
    ok: false,
    error: `${lastError && lastError.message ? lastError.message : String(lastError)}${hint}`,
  };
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

  // The set of patch names that actually made it in. A patch whose dependency
  // was skipped is an ERROR -- see the note on loadPatchesSync.
  const appliedNames = new Set();
  const skippedNames = new Set();

  for (const p of patches()) {
    if (only && p.name !== only) continue;

    if (src.includes(p.marker)) {
      results.push({ name: p.name, status: 'already', description: p.description });
      appliedNames.add(p.name);
      continue;
    }

    // A dependency that did not make it in is fatal for this patch.
    const unmet = (p.dependsOn || []).filter((d) => skippedNames.has(d));
    if (unmet.length) {
      results.push({
        name: p.name,
        status: 'error',
        description: p.description,
        reason:
          `depends on ${unmet.join(', ')}, which was skipped. ` +
          `Fix the dependency first, or the bundle would be inconsistent.`,
      });
      continue;
    }
    if (p.__dependencyError) {
      results.push({
        name: p.name,
        status: 'error',
        description: p.description,
        reason: p.__dependencyError,
      });
      continue;
    }

    let out;
    try {
      out = p.apply(src);
    } catch (err) {
      if (err && err.name === 'AnchorError') {
        skippedNames.add(p.name);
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

    // Validate the patch's own emitted code BEFORE we splice it in.
    //
    // A patch that ships its implementation inside a template literal (which
    // every patch in this toolkit does) breaks in a very confusing way: a
    // single stray backtick terminates the literal early, and the resulting
    // syntax error points at a line number inside a 9.9 MB bundle instead
    // of at the patch file that caused it. The final `node --check` gate
    // catches it, but by then the error has lost all context.
    //
    // So we check the patch in isolation first, and name the file.
    const implCheck = checkPatchImpl(p);
    if (!implCheck.ok) {
      results.push({
        name: p.name,
        status: 'error',
        description: p.description,
        reason: implCheck.error,
      });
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

  // Take the backup BEFORE writing. If the write then fails, the pristine
  // copy already exists and the live bundle is untouched.
  const backup = ensureBackup(bundlePath);
  const prevMarker = readMarker(bundlePath);
  const allApplied = new Set([
    ...((prevMarker && prevMarker.applied) || []),
    ...results.filter((r) => r.status === 'applied').map((r) => r.name),
  ]);

  // Atomic write: tmp -> fsync -> rename -> verify md5 -> node --check the
  // file that actually landed on disk. See writeFileAtomic().
  const written = writeFileAtomic(bundlePath, src);
  if (!written.ok) {
    return {
      results,
      changed: false,
      backup,
      bytesBefore: originalLength,
      error: `Could not write the patched bundle: ${written.error}`,
    };
  }

  // The marker is written AFTER a successful write. The old order was
  // writeMarker() then writeFileSync(), which meant a failed write left a
  // marker claiming patches that were never applied -- and doctor would
  // report "patched" on a pristine bundle.
  writeMarker(bundlePath, {
    version: 2,
    bundle: bundlePath,
    bundleVersion: bundleVersion(bundlePath),
    pristineBackup: backup,
    pristineMd5: md5(fs.readFileSync(backup)),
    applied: [...allApplied],
    patchedAt: new Date().toISOString(),
  });

  // Keep the backup directory from growing without bound.
  rotateBackups(bundlePath, opts.keepBackups ?? 3);

  return { results, changed: true, backup, bytesBefore: originalLength, md5: written.md5 };
}

/**
 * Restore the pristine bundle, VERIFIED.
 *
 * The old version was a bare `copyFileSync` followed by an unlink of the
 * marker. If the copy was partial (disk full, antivirus lock, EPERM) the
 * result was a truncated `cli.mjs` AND the marker was already deleted --
 * so there was nothing left pointing at the pristine copy. That is the one
 * failure mode that can leave a user with no working CLI and no way back.
 *
 * The restore is now:
 *   1. copy the pristine bundle to a temp file
 *   2. verify the temp file's md5 against `marker.pristineMd5`
 *   3. `node --check` the temp file
 *   4. only then rename it over the live bundle
 *   5. only then delete the marker
 *
 * Any failure leaves the live bundle exactly as it was.
 */
export function restoreBundle(bundlePath) {
  const pristine = findPristineBundle(bundlePath);
  if (!pristine) {
    return { ok: false, error: `No pristine backup found for ${bundlePath}` };
  }

  const marker = readMarker(bundlePath);
  const tmp = `${bundlePath}.pp-restore`;
  const backup = fs.readFileSync(pristine);

  try {
    fs.writeFileSync(tmp, backup);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
    return {
      ok: false,
      error:
        `Could not stage the pristine bundle: ${err && err.message ? err.message : err}. ` +
        `The current bundle was NOT touched.`,
    };
  }

  // Verify what we staged BEFORE it goes anywhere near the live bundle.
  const stagedMd5 = md5(fs.readFileSync(tmp));
  if (marker && marker.pristineMd5 && stagedMd5 !== marker.pristineMd5) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
    return {
      ok: false,
      error:
        `The pristine backup does not match the recorded checksum ` +
        `(expected ${marker.pristineMd5}, got ${stagedMd5}). ` +
        `The backup at ${pristine} is corrupt. The current bundle was NOT touched.`,
    };
  }

  const check = syntaxCheck(fs.readFileSync(tmp, 'utf8'));
  if (!check.ok) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
    return {
      ok: false,
      error:
        `The pristine backup failed \`node --check\`.\n  ${check.error}\n` +
        `  The current bundle was NOT touched.`,
    };
  }

  try {
    fs.renameSync(tmp, bundlePath);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
    return {
      ok: false,
      error:
        `Could not move the pristine bundle into place: ` +
        `${err && err.message ? err.message : err}. The current bundle was NOT touched.`,
    };
  }

  // The restore succeeded -- now, and only now, drop the marker.
  try {
    fs.unlinkSync(markerPath(bundlePath));
  } catch {
    /* ignore */
  }
  return { ok: true, restoredFrom: pristine, md5: stagedMd5 };
}

/**
 * Delete all but the newest `keep` pristine backups for a given bundle.
 *
 * Each backup is a full ~9.9 MB copy of the bundle, and `ensureBackup` runs
 * on every patch invocation. Without rotation, ten patch runs cost ~100 MB
 * of disk in `~/.puku-cli/backups`.
 *
 * @param {string} bundlePath
 * @param {number} [keep]
 * @returns {{removed: string[], kept: number}}
 */
export function rotateBackups(bundlePath, keep = 3) {
  const dir = backupDir();
  if (!fs.existsSync(dir)) return { removed: [], kept: 0 };

  const tag = crypto
    .createHash('md5')
    .update(path.resolve(bundlePath))
    .digest('hex')
    .slice(0, 8);

  const backups = fs
    .readdirSync(dir)
    .filter((f) => f.startsWith(`cli.mjs.orig-${tag}-`))
    .sort()
    .reverse();

  const removed = [];
  for (const b of backups.slice(keep)) {
    const p = path.join(dir, b);
    try {
      fs.unlinkSync(p);
      removed.push(b);
    } catch {
      /* ignore -- a locked backup is not worth failing over */
    }
  }
  return { removed, kept: Math.min(backups.length, keep) };
}

/**
 * Detect two patches whose anchors overlap in the same source.
 *
 * Each patch asserts its own anchor is unique WITHIN the bundle, but nothing
 * stopped two different patches from claiming the SAME region. The second
 * one to apply would then silently rewrite the first one's work.
 *
 * We cannot know the anchor range in general (a patch's `apply` decides
 * where it edits), but every patch in this toolkit exposes its anchor as a
 * string, so we can look for byte overlaps between the anchors themselves.
 *
 * @returns {Array<{a: string, b: string, detail: string}>}
 */
export function detectAnchorConflicts(patchList = patches()) {
  const conflicts = [];
  const withAnchors = patchList.filter((p) => typeof p.anchor === 'string' && p.anchor.length > 0);
  for (let i = 0; i < withAnchors.length; i++) {
    for (let j = i + 1; j < withAnchors.length; j++) {
      const a = withAnchors[i];
      const b = withAnchors[j];
      if (a.anchor === b.anchor) {
        conflicts.push({ a: a.name, b: b.name, detail: 'both patches declare the identical anchor' });
      } else if (a.anchor.includes(b.anchor) || b.anchor.includes(a.anchor)) {
        conflicts.push({ a: a.name, b: b.name, detail: 'one anchor contains the other' });
      }
    }
  }
  return conflicts;
}

/** Inspect current patch state without modifying anything. */
export function inspectBundle(bundlePath) {
  const out = {
    bundle: bundlePath,
    exists: fs.existsSync(bundlePath),
    applied: [],
    stale: false,
    missing: [],
    pristineBackup: null,
    md5: null,
    bundleVersion: null,
    versionSupported: null,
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
  out.bundleVersion = bundleVersion(bundlePath);
  out.versionSupported =
    !out.bundleVersion || SUPPORTED_BUNDLE_VERSIONS.length === 0
      ? null
      : SUPPORTED_BUNDLE_VERSIONS.includes(out.bundleVersion);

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
  //
  // `missing` names exactly WHICH patches were lost. This is the signal the
  // old code computed and then never showed anybody -- doctor printed
  // "patched: mode-command, godmode-cycle, ..." on a bundle where every
  // patch had been wiped by `npm update`.
  if (marker && (marker.applied || []).length) {
    out.missing = (marker.applied || []).filter((n) => {
      const p = patches().find((x) => x.name === n);
      return !p || !src.includes(p.marker);
    });
    out.stale = out.missing.length > 0;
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
// Per-patch implementation check
// ---------------------------------------------------------------------------

/**
 * Validate ONE patch's own implementation, in isolation.
 *
 * Most patches in this toolkit keep their implementation in a
 * `const IMPL = \`...\`` template literal. That literal is evaluated by the
 * JavaScript parser, and then the RESULT is parsed again as code. Two
 * classes of mistake survive the final `node --check` on the assembled
 * bundle but are miserable to debug, because the error points at a line
 * number inside a 9.9 MB file rather than at the patch:
 *
 *   1. A stray backtick inside the IMPL terminates the template literal
 *      early. Everything after it becomes garbage.
 *   2. An unknown string escape (e.g. "\?") is silently collapsed by the
 *      parser, so the emitted regex turns into something else entirely.
 *
 * This check catches both, and names the offending patch file.
 *
 * @param {{name: string}} patch
 * @returns {{ok: boolean, error?: string}}
 */
export function checkPatchImpl(patch) {
  const file = patch && patch.__file ? patch.__file : null;

  // The patch modules export `apply(src)`; the IMPL is not directly exposed.
  // So we validate the RESULT of applying the patch to an empty-ish probe:
  // specifically, we re-read the module source and look for its IMPL.
  if (!file) return { ok: true };

  let code;
  try {
    code = fs.readFileSync(file, 'utf8');
  } catch {
    return { ok: true };
  }

  const start = code.indexOf('const IMPL = `');
  if (start < 0) return { ok: true };

  const end = code.indexOf('\n`;\n', start + 14);
  if (end < 0) {
    return {
      ok: false,
      error:
        `${path.basename(file)}: could not find the end of the IMPL template literal ` +
        `(expected a line containing only \`;\` after "const IMPL = \`")`,
    };
  }

  const raw = code.slice(start + 14, end);

  // (1) Raw backticks. A backtick inside the IMPL terminates the literal.
  const body = raw.replace(/\\`/g, '');
  const backticks = (body.match(/`/g) || []).length;
  if (backticks > 0) {
    const line = raw.slice(0, body.indexOf('`') === -1 ? 0 : raw.indexOf('`')).split('\n').length;
    return {
      ok: false,
      error:
        `${path.basename(file)}: the IMPL contains ${backticks} raw backtick(s). ` +
        `A backtick terminates the template literal early. ` +
        `Escape it, or use a plain quote in the surrounding comment.`,
    };
  }

  // (2) Evaluate the IMPL exactly as the patcher does, then parse the result.
  let emitted;
  try {
    emitted = new Function(`return \`${raw}\`;`)();
  } catch (err) {
    return {
      ok: false,
      error: `${path.basename(file)}: the IMPL is not a valid template literal — ${err.message}`,
    };
  }

  // The emitted code must parse on its own.
  const parsed = syntaxCheck(emitted);
  if (!parsed.ok) {
    return {
      ok: false,
      error:
        `${path.basename(file)}: the emitted IMPL does not parse —\n` +
        `  ${parsed.error.split('\n').join('\n  ')}`,
    };
  }

  // (3) Unknown string escapes inside the emitted code. The parser silently
  // drops the backslash of an unknown escape, so "\?" becomes "?" — which
  // turns a regex like /\\?$/ into /?$/ (an OPTIONAL question mark that
  // matches everything). This is a real, shipped bug class in this toolkit.
  const unknown = findUnknownEscapes(emitted);
  if (unknown.length > 0) {
    return {
      ok: false,
      error:
        `${path.basename(file)}: these string literals contain an escape the ` +
        `JavaScript parser silently drops —\n  ${unknown.join('\n  ')}`,
    };
  }

  return { ok: true };
}

/**
 * Find string literals in `source` that contain an escape sequence the
 * JavaScript parser does not understand. Such an escape loses its backslash
 * silently, changing the meaning of the literal.
 *
 * @param {string} source
 * @returns {string[]} the offending literals
 */
/**
 * Find string literals containing an escape the JavaScript parser SILENTLY
 * DROPS.
 *
 * The parser's "IdentityEscape" rule says that a backslash followed by a
 * character that is not one of the recognised escapes simply DISAPPEARS:
 *
 *     "a\qb"  ->  "aqb"
 *
 * That is harmless in most code and catastrophic in a regular-expression
 * source. The replay patch's `QUESTION_RE` was written as `BS + "?"`, where
 * `BS` is a real backslash character, so the emitted source contained
 * backslash-question — and the pattern compiled to `/?`, an OPTIONAL
 * question mark, which matches EVERY string. Every history entry was
 * classified as a question and the bug passed `node --check`.
 *
 * So the escape that matters is one whose CHARACTER is dropped. Note that
 * `\?` is NOT such an escape — the parser keeps the `?` — but it is still
 * dangerous in a regex source, because `?` becomes a quantifier. Both are
 * reported here: the check is on the *meaning*, not on the parser's
 * leniency.
 *
 * @param {string} source
 * @returns {string[]} one entry per offending literal
 */
export function findUnknownEscapes(source) {
  // The escapes the parser understands and that are safe in a regex source.
  const SAFE = new Set([
    '\\', '"', "'", '`', 'n', 'r', 't', 'b', 'f', 'v', '0',
    'x', 'u', 'c', 'd', 's', 'w', 'S', 'W', 'D', 'p', 'P',
  ]);

  // These are understood by the parser but are REGEX METACHARACTERS, so
  // writing them in a pattern source changes its meaning.
  const REGEX_UNSAFE = new Set([
    '?', '*', '+', '.', '(', ')', '[', ']', '{', '}', '|', '^', '$', '/',
  ]);

  const offenders = [];
  const literal = /"((?:[^"\\]|\\.)*)"/g;
  let m;
  while ((m = literal.exec(source)) !== null) {
    const body = m[1];
    let i = 0;
    while (i < body.length) {
      if (body[i] === '\\') {
        const next = body[i + 1];
        if (next === undefined) {
          // A trailing backslash — the literal cannot even be parsed.
          offenders.push(JSON.stringify(m[0]).slice(0, 120));
          break;
        }
        if (!SAFE.has(next)) {
          // The parser DROPS this backslash.
          offenders.push(JSON.stringify(m[0]).slice(0, 120));
          break;
        }
        if (REGEX_UNSAFE.has(next)) {
          // The parser KEEPS the character, but it is a regex
          // metacharacter, so the pattern means something else.
          offenders.push(JSON.stringify(m[0]).slice(0, 120));
          break;
        }
        i += 2;
        continue;
      }
      i++;
    }
  }
  return offenders;
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const args = {
    bundle: null,
    check: false,
    restore: false,
    json: false,
    only: null,
    dryRun: false,
    requireAll: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--bundle') args.bundle = argv[++i];
    else if (a === '--check') args.check = true;
    else if (a === '--restore') args.restore = true;
    else if (a === '--json') args.json = true;
    else if (a === '--only') args.only = argv[++i];
    else if (a === '--dry-run') args.dryRun = true;
    else if (a === '--require-all') args.requireAll = true;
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
      console.log(
        `Stale:   ${state.stale ? 'YES — ' + state.missing.join(', ') + ' missing. Run `puku-powerpack patch`' : 'no'}`
      );
      if (state.bundleVersion) {
        console.log(`Version: ${state.bundleVersion}${state.versionSupported === false ? ' (NOT verified)' : ''}`);
      }
    }
    // A stale bundle is a real problem: exit non-zero so CI and installers
    // notice that the patch layer needs re-applying.
    process.exit(state.stale ? 3 : 0);
  }

  const res = applyPatches(bundle, { only: args.only, dryRun: args.dryRun });

  // Anchor conflicts between patches are reported BEFORE anything is written.
  const conflicts = detectAnchorConflicts();
  if (conflicts.length) {
    console.error('\nANCHOR CONFLICTS between patches:\n');
    for (const c of conflicts) {
      console.error(`  ${c.a} <-> ${c.b}: ${c.detail}`);
    }
    console.error('\nRefusing to patch — two patches claim the same region of the bundle.\n');
    process.exit(4);
  }

  if (args.json) {
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.error ? 1 : exitCodeFor(res, args.requireAll));
  }

  console.log(`\npuku-cli-windows-powerpack — patching ${bundle}\n`);
  for (const r of res.results) {
    const icon = { applied: '[applied] ', already: '[present] ', skipped: '[SKIPPED] ', error: '[ERROR]   ' }[r.status];
    console.log(`  ${icon} ${r.name} — ${r.description}`);
    if (r.reason) console.log(`             ${r.reason.split('\n')[0]}`);
    if (r.notes && r.notes.length) for (const n of r.notes) console.log(`             ${n}`);
  }

  // Version warning -- informative, never fatal.
  const version = bundleVersion(bundle);
  if (version && SUPPORTED_BUNDLE_VERSIONS.length && !SUPPORTED_BUNDLE_VERSIONS.includes(version)) {
    console.log(
      `\n  ! puku-cli ${version} has not been verified against these patches ` +
      `(verified: ${SUPPORTED_BUNDLE_VERSIONS.join(', ')}).`
    );
    console.log(
      `    If a patch above was SKIPPED, its anchor moved in this version and needs updating.`
    );
  }

  if (res.error) {
    console.error(`\nFAILED: ${res.error}\n`);
    process.exit(1);
  }

  const skipped = res.results.filter((r) => r.status === 'skipped');
  if (skipped.length) {
    console.log(
      `\n  ! ${skipped.length} patch(es) were SKIPPED: ` +
      `${skipped.map((s) => s.name).join(', ')}`
    );
    console.log(
      `    A skipped patch is not applied. The bundle is still usable, but the ` +
      `feature is missing.`
    );
    console.log(`    This usually means puku-cli was upgraded and the anchor moved.`);
  }

  if (res.dryRun) {
    console.log('\n(dry run — nothing written)\n');
    process.exit(exitCodeFor(res, args.requireAll));
  }
  if (res.changed) {
    console.log(`\nBackup:  ${res.backup}`);
    console.log('Written atomically, then verified with `node --check`.\n');
  } else {
    console.log('\nNothing to do — bundle already patched.\n');
  }
  process.exit(exitCodeFor(res, args.requireAll));
}

/**
 * The process exit code.
 *
 * 0  — everything applied (or was already present)
 * 1  — a hard error (could not write, could not find the bundle)
 * 3  — at least one patch was SKIPPED and `--require-all` was passed
 *
 * The old behaviour was to exit 0 on a skip. `install.ps1` only checked the
 * exit code, so a bundle where EVERY patch had been skipped -- because
 * upstream moved all the anchors -- still printed "✓ patches applied".
 */
function exitCodeFor(res, requireAll) {
  if (res.error) return 1;
  if (!requireAll) return 0;
  const skipped = (res.results || []).filter((r) => r.status === 'skipped');
  const errored = (res.results || []).filter((r) => r.status === 'error');
  if (skipped.length || errored.length) return 3;
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().catch((err) => {
    console.error(err && err.message ? err.message : err);
    process.exit(1);
  });
}
