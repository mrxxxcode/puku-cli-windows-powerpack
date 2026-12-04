/**
 * lib/dragdrop.mjs — terminal drag-and-drop payload detection.
 *
 * Pure logic, no side effects beyond the injected filesystem probe. Kept
 * separate from the bundle patch so it can be unit-tested directly; the
 * patch inlines an equivalent (bundle-escaping-safe) copy.
 *
 * WHAT A DROP LOOKS LIKE
 * ---------------------
 * Terminals differ in what they paste when a file is dropped:
 *
 *   Windows Terminal   "C:\Users\you\My File.md"     (double-quoted)
 *   Windows Terminal   C:\Users\you\MyFile.md          (unquoted, no spaces)
 *   Ghostty / ConEmu  "C:\Users\you\My File.md"     (double-quoted)
 *   WezTerm            'C:\Users\you\My File.md'     (single-quoted)
 *   WSL bash           /mnt/c/Users/you/My\ File.md  (shell-escaped)
 *   UNC                "\\server\share\file.txt"
 *
 * A drop that contains spaces is the hard case: some terminals emit it
 * UNQUOTED, which means the raw text is ambiguous — it could be two paths
 * dropped at once, or one path with a space in it.
 *
 * RESOLUTION STRATEGY
 * -------------------
 * We resolve ambiguity by asking the filesystem. A candidate is accepted only
 * if it exists on disk and is a regular file. That makes the unquoted
 * with-spaces case work: `C:\Users\you\My File.md` exists, so it is one
 * path, not two.
 *
 * Only a SINGLE candidate is ever accepted. Multi-file drops paste several
 * paths on one line; we refuse those so nothing is silently swallowed.
 *
 * EXPORTS
 * -------
 *   parseDropPayload(text)  -> { candidates: string[], kind }
 *   detectDroppedFile(text, opts) -> { path, relative, mention } | null
 *   toMention(rel)          -> '@' + rel + ' '
 *   isDropEnabled(env)      -> boolean
 */

/** Windows absolute path: `C:\...` or `C:/...` */
const WIN_ABS = /^[A-Za-z]:[\\/]/;

/** UNC path: `\\server\share\...` */
const UNC_ABS = /^\\\\[^\\/]/;

/** POSIX absolute path (WSL / MSYS) */
const POSIX_ABS = /^\/[^\s/]/;

/**
 * Characters that, when present between two spaces, suggest the text is a
 * single path with spaces rather than several paths.
 * (Not used as the primary signal — the filesystem probe is — but kept for
 * the "trailing separator" heuristic below.)
 */
const TRAILING_SEP = /[\\/]$/;

/**
 * Split a pasted payload into candidate paths.
 *
 * @param {string} text raw pasted text
 * @returns {{ candidates: string[], kind: 'quoted'|'unquoted'|'none' }}
 */
export function parseDropPayload(text) {
  if (typeof text !== 'string') return { candidates: [], kind: 'none' };

  const trimmed = text.trim();
  if (!trimmed) return { candidates: [], kind: 'none' };

  // Multi-line payloads are multi-file drops or a paste of prose.
  if (/[\r\n]/.test(trimmed)) return { candidates: [], kind: 'none' };

  // ---- 1. Fully quoted -------------------------------------------------
  // "C:\path\to\file.txt"  or  'C:\path\to\file.txt'
  const quoted = trimmed.match(/^(["'])([\s\S]+)\1$/);
  if (quoted) {
    return { candidates: [quoted[2]], kind: 'quoted' };
  }

  // ---- 2. Unquoted absolute path --------------------------------------
  // If the whole line looks like an absolute path, take it whole. This is
  // the case that handles unquoted paths WITH spaces: we never split on
  // spaces here, we let the filesystem decide.
  if (looksAbsolute(trimmed)) {
    return { candidates: [trimmed], kind: 'unquoted' };
  }

  // ---- 3. Multiple unquoted paths -------------------------------------
  // "a.txt b.txt" — only meaningful if every token is itself absolute.
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (tokens.length > 1) {
    const allAbsolute = tokens.every(looksAbsolute);
    if (allAbsolute) return { candidates: tokens, kind: 'unquoted' };
    return { candidates: [], kind: 'none' };
  }

  return { candidates: [], kind: 'none' };
}

/**
 * Is this string an absolute filesystem path on any supported platform?
 * @param {string} s
 */
export function looksAbsolute(s) {
  if (typeof s !== 'string' || !s) return false;
  if (WIN_ABS.test(s)) return true;
  if (UNC_ABS.test(s)) return true;
  if (POSIX_ABS.test(s)) return true;
  return false;
}

/**
 * Normalise a path for filesystem probing.
 *
 * On Windows a forward-slash path (`C:/x/y`) is understood by Node's fs, so
 * we can pass it straight through. We keep the ORIGINAL for display and only
 * produce a probe variant.
 *
 * @param {string} p
 * @returns {string}
 */
export function probePath(p) {
  return p;
}

/**
 * Compute the path relative to a base directory.
 *
 * `path.relative` on Windows returns a backslash-separated path and, when
 * the two paths are on different drives, returns an ABSOLUTE path (not
 * `..`-prefixed). We detect that case and fall back to the basename.
 *
 * @param {string} base
 * @param {string} target
 * @param {object} [opts]
 * @param {boolean} [opts.isWindows]
 * @param {(a: string, b: string) => string} [opts.relative]
 * @returns {string}
 */
export function relativePath(base, target, opts = {}) {
  const isWindows =
    opts.isWindows ?? process.platform === 'win32';
  const relative =
    opts.relative ??
    ((a, b) => {
      // Lazily required so this module stays importable on POSIX for tests.
      // eslint-disable-next-line no-undef
      return nodePathRelative(a, b);
    });

  let rel = '';
  try {
    rel = relative(base, target);
  } catch {
    rel = '';
  }

  if (!rel) return basenameOf(target);

  // On Windows, path.relative returns an absolute path when the paths are
  // on different drives (e.g. `D:\x` relative to `C:\y`).
  if (isWindows && looksAbsolute(rel)) return basenameOf(target);

  // A path that escapes the base directory is still usable, but the
  // mention form reads better as a plain name when it is a direct child
  // of the drive root.
  if (rel.startsWith('..' + '/') || rel.startsWith('..' + '\\')) {
    return rel;
  }

  return rel;
}

/**
 * Last path segment, tolerating both separators.
 * @param {string} p
 */
export function basenameOf(p) {
  if (typeof p !== 'string' || !p) return '';
  const parts = p.split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : '';
}

/**
 * Convert a relative path into the mention form the CLI understands.
 * @param {string} rel
 */
export function toMention(rel) {
  return '@' + rel + ' ';
}

// A tiny indirection so `relativePath` can be tested without node:path.
let nodePathRelative = (a, b) => {
  throw new Error('path.relative not available');
};

/**
 * Inject the real `path.relative`. Called by the consumers that have the
 * platform in hand. Exposed so tests can inject a fake.
 * @param {(a: string, b: string) => string} fn
 */
export function setRelativeImpl(fn) {
  nodePathRelative = fn;
}

/**
 * Detect a dropped file in a pasted payload.
 *
 * @param {string} text raw pasted text
 * @param {object} opts
 * @param {string} opts.cwd base directory for the relative path
 * @param {(p: string) => { isFile: () => boolean } | null} opts.statSync filesystem probe
 * @param {boolean} [opts.isWindows]
 * @param {(a: string, b: string) => string} [opts.relative]
 * @returns {{ path: string, relative: string, mention: string } | null}
 */
export function detectDroppedFile(text, opts) {
  const { cwd, statSync } = opts || {};
  if (!cwd || typeof statSync !== 'function') return null;

  const { candidates } = parseDropPayload(text);
  if (candidates.length !== 1) return null; // 0 = not a drop, >1 = multi-file

  const candidate = candidates[0];

  // A trailing separator means a DIRECTORY was dropped. Windows Terminal
  // appends one for directories; we deliberately refuse directories so the
  // plain-text behaviour is preserved.
  if (TRAILING_SEP.test(candidate)) return null;

  let stat = null;
  try {
    stat = statSync(probePath(candidate));
  } catch {
    stat = null;
  }
  if (!stat || typeof stat.isFile !== 'function') return null;
  try {
    if (!stat.isFile()) return null;
  } catch {
    return null;
  }

  const rel = relativePath(cwd, candidate, {
    isWindows: opts.isWindows,
    relative: opts.relative,
  });
  if (!rel) return null;

  return {
    path: candidate,
    relative: rel,
    mention: toMention(rel),
  };
}

/**
 * Is the drag-and-drop feature enabled for this process?
 *
 * Disabled when `PUKU_POWERPACK_DRAGDROP` is exactly `off` (case-insensitive).
 * Any other value — including unset — leaves it enabled.
 *
 * @param {Record<string, string | undefined>} [env]
 */
export function isDropEnabled(env = process.env) {
  const v = env.PUKU_POWERPACK_DRAGDROP;
  if (!v) return true;
  return String(v).trim().toLowerCase() !== 'off';
}
