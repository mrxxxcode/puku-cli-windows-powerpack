/**
 * lib/clipboard.mjs — text clipboard read/write for the Windows terminal.
 *
 * WHY THIS EXISTS
 * ---------------
 * The puku-cli bundle can WRITE to the clipboard (OSC 52 + native pbcopy /
 * xclip / `clip`), but it cannot READ one. That is why right-click in the
 * composer is a no-op: there is nothing to paste.
 *
 * This module provides the missing read side, plus the small amount of
 * policy the CLI needs:
 *
 *   - a platform-correct read command per OS
 *   - a safe way to run it (no shell interpolation of user data)
 *   - OSC 52 encode/decode so the terminal's OWN clipboard can be used
 *     where a native read is unavailable or blocked
 *
 * DESIGN RULES
 * ------------
 *   1. NEVER log a clipboard value. `clipboard` contents routinely include
 *      passwords and API keys.
 *   2. NEVER pass user data through a shell string. Commands are given as
 *      argv arrays so a path or a snippet with a quote in it cannot break
 *      out.
 *   3. Always cap the read size. A 200 MB clipboard should not be able to
 *      wedge the CLI.
 *
 * EXPORTS
 * -------
 *   readCommand(platform)   -> { command, args } | null
 *   writeCommand(platform)  -> { command, args } | null
 *   encodeOsc52(text)       -> string
 *   decodeOsc52(payload)    -> string
 *   isOsc52(payload)        -> boolean
 *   normalizeText(text)     -> string
 *   clipText(text, opts)    -> Promise<{ ok, method, bytes, error? }>
 *   readClipboard(opts)     -> Promise<{ ok, text, method, error? }>
 */

import { spawn } from 'node:child_process';

/** Maximum number of characters we will read from the clipboard. */
export const MAX_CLIPBOARD_CHARS = 1_000_000;

/** Default per-command timeout for a clipboard round trip. */
export const DEFAULT_TIMEOUT_MS = 3000;

/**
 * The platform command that prints the clipboard to stdout.
 *
 * Returned as argv so nothing is ever interpreted by a shell.
 *
 * @param {string} [platform]
 * @returns {{ command: string, args: string[] } | null}
 */
export function readCommand(platform = process.platform) {
  switch (platform) {
    case 'win32':
      // Get-Clipboard -Raw preserves the exact text including newlines.
      // `-Raw` is required: without it PowerShell returns the clipboard as
      // an array of lines and the trailing newline is lost.
      return {
        command: 'powershell',
        args: [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          '[Console]::Out.Write([string](Get-Clipboard -Raw))',
        ],
      };
    case 'darwin':
      return { command: 'pbpaste', args: [] };
    case 'linux':
      // wl-paste first (Wayland), then xclip, then xsel.
      return {
        command: 'sh',
        args: [
          '-c',
          'wl-paste --no-newline 2>/dev/null || xclip -selection clipboard -t text/plain -o 2>/dev/null || xsel --clipboard --input 2>/dev/null',
        ],
      };
    default:
      return null;
  }
}

/**
 * The platform command that writes stdin to the clipboard.
 *
 * @param {string} [platform]
 * @returns {{ command: string, args: string[] } | null}
 */
export function writeCommand(platform = process.platform) {
  switch (platform) {
    case 'win32':
      return { command: 'clip', args: [] };
    case 'darwin':
      return { command: 'pbcopy', args: [] };
    case 'linux':
      return {
        command: 'sh',
        args: [
          '-c',
          'if command -v wl-copy >/dev/null 2>&1; then wl-copy; elif command -v xclip >/dev/null 2>&1; then xclip -selection clipboard; else xsel --clipboard --input; fi',
        ],
      };
    default:
      return null;
  }
}

/**
 * Encode text as an OSC 52 clipboard payload.
 *
 * The wire format is:
 *
 *     ESC ] 52 ; c ; <base64> BEL
 *
 * The BEL terminator is used rather than ST because it is what terminals
 * accept most reliably for OSC 52.
 *
 * @param {string} text
 * @returns {string}
 */
export function encodeOsc52(text) {
  const s = typeof text === 'string' ? text : String(text ?? '');
  const b64 = Buffer.from(s, 'utf8').toString('base64');
  return `\x1b]52;c;${b64}\x07`;
}

/**
 * Is this string an OSC 52 clipboard payload?
 *
 * Accepts both the BEL and the ST terminator.
 *
 * @param {string} payload
 * @returns {boolean}
 */
export function isOsc52(payload) {
  if (typeof payload !== 'string') return false;
  return /^\x1b\]52;[^\x07\x1b]*;[\s\S]*?(\x07|\x1b\\)$/.test(payload);
}

/**
 * Decode an OSC 52 payload back to text.
 *
 * @param {string} payload
 * @returns {string}
 */
export function decodeOsc52(payload) {
  if (typeof payload !== 'string') return '';
  const m = payload.match(/^\x1b\]52;[^\x07\x1b]*;([\s\S]*?)(\x07|\x1b\\)$/);
  if (!m) return '';
  try {
    return Buffer.from(m[1], 'base64').toString('utf8');
  } catch {
    return '';
  }
}

/**
 * Normalise clipboard text for insertion into the composer.
 *
 *   - CRLF and lone CR become LF (the composer inserts LF for Enter)
 *   - a trailing newline is stripped: pasting a value that ends with a
 *     newline would otherwise submit the prompt
 *   - tabs become four spaces, matching the paste handler's own rule
 *
 * @param {string} text
 * @returns {string}
 */
export function normalizeText(text) {
  if (typeof text !== 'string') return '';
  let s = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  s = s.replace(/\t/g, '    ');
  // Strip trailing newlines so a paste never auto-submits.
  s = s.replace(/\n+$/, '');
  return s;
}

/**
 * Run a command and collect stdout.
 *
 * @param {string} command
 * @param {string[]} args
 * @param {object} [opts]
 * @param {string} [opts.input]
 * @param {number} [opts.timeout]
 * @returns {Promise<{ code: number | null, stdout: string, stderr: string, error?: string }>}
 */
function run(command, args, opts = {}) {
  const timeout = opts.timeout ?? DEFAULT_TIMEOUT_MS;
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (e) {
      resolve({ code: null, stdout: '', stderr: '', error: e.message });
      return;
    }

    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill();
      } catch {}
      resolve({ code: null, stdout, stderr, error: 'timed out' });
    }, timeout);

    child.stdout?.on('data', (d) => {
      stdout += d.toString('utf8');
      if (stdout.length > MAX_CLIPBOARD_CHARS * 4) {
        try {
          child.kill();
        } catch {}
      }
    });
    child.stderr?.on('data', (d) => {
      stderr += d.toString('utf8');
    });

    child.on('error', (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: null, stdout, stderr, error: e.message });
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });

    if (opts.input !== undefined && child.stdin) {
      child.stdin.on('error', () => {});
      child.stdin.end(opts.input);
    } else {
      child.stdin?.end();
    }
  });
}

/**
 * Copy text to the clipboard.
 *
 * @param {string} text
 * @param {object} [opts]
 * @param {string} [opts.platform]
 * @param {number} [opts.timeout]
 * @param {(payload: string) => void} [opts.writeOsc52] called with the OSC 52
 *   payload when the native copy failed, so the caller can emit it to the
 *   terminal as a fallback
 * @returns {Promise<{ ok: boolean, method: string, bytes: number, error?: string }>}
 */
export async function clipText(text, opts = {}) {
  const s = typeof text === 'string' ? text : String(text ?? '');
  if (!s) {
    return { ok: false, method: 'none', bytes: 0, error: 'nothing to copy' };
  }

  const platform = opts.platform ?? process.platform;
  const cmd = writeCommand(platform);

  if (cmd) {
    const res = await run(cmd.command, cmd.args, {
      input: s,
      timeout: opts.timeout,
    });
    if (res.error === undefined && res.code === 0) {
      return { ok: true, method: 'native', bytes: Buffer.byteLength(s, 'utf8') };
    }
  }

  // Native copy failed — fall back to OSC 52, which the terminal itself
  // will honour (Windows Terminal, Ghostty, WezTerm, iTerm2, kitty).
  if (typeof opts.writeOsc52 === 'function') {
    try {
      opts.writeOsc52(encodeOsc52(s));
      return {
        ok: true,
        method: 'osc52',
        bytes: Buffer.byteLength(s, 'utf8'),
      };
    } catch {
      /* fall through to the error return */
    }
  }

  return {
    ok: false,
    method: 'none',
    bytes: 0,
    error: 'clipboard write failed',
  };
}

/**
 * Read text from the clipboard.
 *
 * @param {object} [opts]
 * @param {string} [opts.platform]
 * @param {number} [opts.timeout]
 * @returns {Promise<{ ok: boolean, text: string, method: string, error?: string }>}
 */
export async function readClipboard(opts = {}) {
  const platform = opts.platform ?? process.platform;
  const cmd = readCommand(platform);

  if (!cmd) {
    return { ok: false, text: '', method: 'none', error: 'no clipboard command' };
  }

  const res = await run(cmd.command, cmd.args, { timeout: opts.timeout });

  if (res.error) {
    return { ok: false, text: '', method: 'native', error: res.error };
  }
  if (res.code !== 0) {
    return {
      ok: false,
      text: '',
      method: 'native',
      error: res.stderr?.trim() || `exit ${res.code}`,
    };
  }

  return {
    ok: true,
    text: normalizeText(res.stdout),
    method: 'native',
  };
}

/**
 * Is the clipboard feature enabled?
 *
 * Disabled when `PUKU_POWERPACK_CLIPBOARD` is exactly `off`.
 *
 * @param {Record<string, string | undefined>} [env]
 */
export function isClipboardEnabled(env = process.env) {
  const v = env.PUKU_POWERPACK_CLIPBOARD;
  if (!v) return true;
  return String(v).trim().toLowerCase() !== 'off';
}

/**
 * Is the right-click paste feature enabled?
 *
 * Disabled when `PUKU_POWERPACK_RIGHTCLICK` is exactly `off`.
 *
 * @param {Record<string, string | undefined>} [env]
 */
export function isRightClickEnabled(env = process.env) {
  const v = env.PUKU_POWERPACK_RIGHTCLICK;
  if (!v) return true;
  return String(v).trim().toLowerCase() !== 'off';
}
