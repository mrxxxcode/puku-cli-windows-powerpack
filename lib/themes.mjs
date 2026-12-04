/**
 * lib/themes.mjs — palette parsing and theme presets.
 *
 * WHY THIS EXISTS
 * ---------------
 * puku-cli already ships six color schemes ("dark", "light", the two
 * daltonized variants and the two ANSI variants). They live as hard-coded
 * maps of ~70 semantic tokens:
 *
 *     autoAccept, bashBorder, puku, pukuShimmer, permission, planMode,
 *     info, prompt, promptBorder, text, inverseText, inactive, subtle,
 *     suggestion, remember, accent, background, surface, panel, border,
 *     secondary, muted, cursor, success, error, warning, merged,
 *     diffAdded, diffRemoved, ... and the rainbow_* and _FOR_SUBAGENTS_ONLY
 *     families.
 *
 * Users, however, choose their colors in their TERMINAL (Ghostty,
 * MobaXterm, Windows Terminal) — not in puku-cli. Those two palettes
 * disagree, which is why the CLI can look out of place in a carefully
 * themed terminal.
 *
 * This module bridges the gap: it parses a terminal emulator's palette
 * file and derives a complete puku-cli scheme from it, so the CLI's own
 * UI inherits the terminal's colours.
 *
 * DESIGN RULES
 * ------------
 *   1. Pure. No filesystem access at import time, no process spawning.
 *      Parsing takes the file CONTENTS as a string so it is unit-testable.
 *   2. Every preset must define EVERY token. A partial scheme would
 *      render `undefined` colours, so `buildScheme` backfills from a base
 *      scheme rather than leaving holes.
 *   3. A parsed palette is a *source of truth* for the 16 ANSI colours;
 *      the semantic tokens are DERIVED from them, never hand-guessed.
 *
 * EXPORTS
 * -------
 *   parseGhosttyTheme(text)      -> { name, palette } | null
 *   parseMobaXtermTheme(text)    -> { name, palette } | null
 *   parsePalette(text, flavour)  -> { name, palette } | null
 *   buildScheme(base, palette, opts) -> { token: 'rgb(r,g,b)' }
 *   PRESETS                      -> the built-in preset list
 *   listPresets()                -> string[]
 *   categoryFor(token)           -> the content category a token belongs to
 *   CATEGORIES                   -> the category -> token map
 */

// ---------------------------------------------------------------- constants

/**
 * The 16 ANSI colour slots, in the order the terminal palette files use.
 *
 * These are the slots a Ghostty / MobaXterm palette defines. The
 * semantic puku-cli tokens are then derived from them.
 */
export const ANSI_SLOTS = [
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
  'brightBlack',
  'brightRed',
  'brightGreen',
  'brightYellow',
  'brightBlue',
  'brightMagenta',
  'brightCyan',
  'brightWhite',
];

/**
 * The content categories the CLI can colour by.
 *
 * The bundle already assigns each semantic token to a role. This map is
 * the user-facing view of it: "tool output", "errors", "diffs", "file
 * paths" and so on, so the user can say "make errors orange" without
 * knowing the internal token name.
 */
export const CATEGORIES = {
  accent: 'accent',
  prompt: 'prompt',
  border: 'border',
  text: 'text',
  muted: 'muted',
  success: 'success',
  warning: 'warning',
  error: 'error',
  info: 'info',
  diff: 'diff',
  path: 'path',
  agent: 'agent',
};

/**
 * The semantic token that best represents each category.
 *
 * This is the token a category-level colour request is applied to.
 */
export const CATEGORY_TOKENS = {
  accent: 'accent',
  prompt: 'promptBorder',
  border: 'border',
  text: 'text',
  muted: 'muted',
  success: 'success',
  warning: 'warning',
  error: 'error',
  info: 'info',
  diff: 'diffAdded',
  path: 'puku',
  agent: 'purple_FOR_SUBAGENTS_ONLY',
};

/**
 * Every token the bundle's scheme maps define.
 *
 * Kept explicit rather than derived from a live bundle so the library
 * stays pure and testable. A preset that omits one of these is a bug:
 * `buildScheme` backfills from the base scheme, but the list documents
 * the contract.
 */
export const TOKENS = [
  'autoAccept',
  'bashBorder',
  'puku',
  'pukuShimmer',
  'claudeBlue_FOR_SYSTEM_SPINNER',
  'claudeBlueShimmer_FOR_SYSTEM_SPINNER',
  'permission',
  'permissionShimmer',
  'planMode',
  'info',
  'prompt',
  'promptBorder',
  'promptBorderShimmer',
  'text',
  'inverseText',
  'inactive',
  'inactiveShimmer',
  'subtle',
  'suggestion',
  'remember',
  'accent',
  'background',
  'surface',
  'panel',
  'border',
  'secondary',
  'muted',
  'cursor',
  'success',
  'error',
  'warning',
  'merged',
  'warningShimmer',
  'diffAdded',
  'diffRemoved',
  'diffAddedDimmed',
  'diffRemovedDimmed',
  'diffAddedWord',
  'diffRemovedWord',
  'red_FOR_SUBAGENTS_ONLY',
  'blue_FOR_SUBAGENTS_ONLY',
  'green_FOR_SUBAGENTS_ONLY',
  'yellow_FOR_SUBAGENTS_ONLY',
  'purple_FOR_SUBAGENTS_ONLY',
  'orange_FOR_SUBAGENTS_ONLY',
  'pink_FOR_SUBAGENTS_ONLY',
  'cyan_FOR_SUBAGENTS_ONLY',
  'professionalBlue',
  'chromeYellow',
  'clawd_body',
  'userMessageBackground',
  'userMessageBackgroundHover',
  'selectionBg',
  'bashMessageBackgroundColor',
  'memoryBackgroundColor',
  'rate_limit_fill',
  'rate_limit_empty',
  'fastMode',
  'fastModeShimmer',
  'briefLabelYou',
  'briefLabelPuku',
  'rainbow_red',
  'rainbow_orange',
  'rainbow_yellow',
  'rainbow_green',
  'rainbow_blue',
  'rainbow_indigo',
  'rainbow_violet',
  'rainbow_red_shimmer',
  'rainbow_orange_shimmer',
  'rainbow_yellow_shimmer',
  'rainbow_green_shimmer',
  'rainbow_blue_shimmer',
  'rainbow_indigo_shimmer',
  'rainbow_violet_shimmer',
  'sectionLabel',
  'planModeTip',
  'sidebarText',
];

// ---------------------------------------------------------------- helpers

/**
 * Format an [r,g,b] triple as the `rgb(r,g,b)` string the bundle uses.
 *
 * @param {[number, number, number]} rgb
 * @returns {string}
 */
export function rgb(r, g, b) {
  return `rgb(${Math.round(r)},${Math.round(g)},${Math.round(b)})`;
}

/**
 * Parse an `#rrggbb` / `#rgb` hex string into an [r,g,b] triple.
 *
 * @param {string} hex
 * @returns {[number, number, number] | null}
 */
export function parseHex(hex) {
  if (typeof hex !== 'string') return null;
  let s = hex.trim().replace(/^#/, '');
  if (s.length === 3) {
    s = s
      .split('')
      .map((c) => c + c)
      .join('');
  }
  if (!/^[0-9a-fA-F]{6}$/.test(s)) return null;
  return [
    parseInt(s.slice(0, 2), 16),
    parseInt(s.slice(2, 4), 16),
    parseInt(s.slice(4, 6), 16),
  ];
}

/**
 * Parse an `rgb(r,g,b)` / `rgb(r g b)` string into a triple.
 *
 * @param {string} value
 * @returns {[number, number, number] | null}
 */
export function parseRgb(value) {
  if (typeof value !== 'string') return null;
  const m = value.match(/rgba?\(\s*(\d+)\s*[,\s]\s*(\d+)\s*[,\s]\s*(\d+)/i);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/**
 * Parse any colour notation the palette files use.
 *
 * @param {string} value
 * @returns {[number, number, number] | null}
 */
export function parseColor(value) {
  return parseHex(value) || parseRgb(value);
}

/**
 * Mix two colours. `t` of 0 returns `a`, 1 returns `b`.
 *
 * @param {[number, number, number]} a
 * @param {[number, number, number]} b
 * @param {number} t
 * @returns {[number, number, number]}
 */
export function mix(a, b, t) {
  const k = Math.max(0, Math.min(1, t));
  return [
    a[0] + (b[0] - a[0]) * k,
    a[1] + (b[1] - a[1]) * k,
    a[2] + (b[2] - a[2]) * k,
  ];
}

/**
 * Relative luminance, per WCAG.
 *
 * @param {[number, number, number]} c
 * @returns {number} 0..1
 */
export function luminance(c) {
  const f = (v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
}

/**
 * Is this colour dark? (luminance below 0.5)
 *
 * @param {[number, number, number]} c
 * @returns {boolean}
 */
export function isDark(c) {
  return luminance(c) < 0.5;
}

// ---------------------------------------------------------------- parsing

/**
 * Parse a Ghostty theme file.
 *
 * The format is INI-like:
 *
 *     [colors]
 *     background = #1d1f21
 *     foreground = #c5c8c6
 *     palette = 0=#1d1f21
 *     palette = 1=#c4746e
 *     ...
 *
 * @param {string} text the file contents
 * @returns {{ name: string, palette: Record<string, [number,number,number]> } | null}
 */
export function parseGhosttyTheme(text) {
  if (typeof text !== 'string') return null;

  let name = 'ghostty';
  let background = null;
  let foreground = null;
  const palette = {};

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;

    const eq = line.indexOf('=');
    if (eq < 0) {
      // A [section] header may carry the theme name: [colors] / [name]
      const sec = line.match(/^\[(.+)\]$/);
      if (sec && sec[1].trim().toLowerCase() === 'name') name = 'ghostty';
      continue;
    }

    const key = line.slice(0, eq).trim().toLowerCase();
    const val = line.slice(eq + 1).trim();

    if (key === 'background') {
      background = parseColor(val);
    } else if (key === 'foreground') {
      foreground = parseColor(val);
    } else if (key === 'palette') {
      // `palette = 0=#1d1f21`
      const m = val.match(/^(\d+)\s*=\s*(.+)$/);
      if (m) {
        const idx = Number(m[1]);
        const c = parseColor(m[2]);
        if (c && idx >= 0 && idx < ANSI_SLOTS.length) {
          palette[ANSI_SLOTS[idx]] = c;
        }
      }
    }
  }

  if (!background && !foreground && Object.keys(palette).length === 0) return null;

  return { name, palette, background, foreground };
}

/**
 * Parse a MobaXterm `.ini` theme / the MobaXterm default colours.
 *
 * MobaXterm stores its colours as a 16-slot RGB table:
 *
 *     [Colors]
 *     Color0=0,0,0
 *     Color1=12,12,12
 *     ...
 *
 * and the foreground/background as a pair:
 *
 *     [Colors]
 *     Foreground=255,255,255
 *     Background=0,0,0
 *
 * @param {string} text
 * @returns {{ name: string, palette: Record<string, [number,number,number]> } | null}
 */
export function parseMobaXtermTheme(text) {
  if (typeof text !== 'string') return null;

  let name = 'mobaxtrem';
  let background = null;
  let foreground = null;
  const palette = {};

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;

    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim().toLowerCase();
    const val = line.slice(eq + 1).trim();

    if (key === 'background') {
      background = parseMobaRgb(val);
    } else if (key === 'foreground') {
      foreground = parseMobaRgb(val);
    } else if (key.startsWith('color')) {
      const m = key.match(/^color(\d+)$/);
      const idx = m ? Number(m[1]) : NaN;
      const c = parseMobaRgb(val);
      if (c && Number.isInteger(idx) && idx >= 0 && idx < ANSI_SLOTS.length) {
        palette[ANSI_SLOTS[idx]] = c;
      }
    }
  }

  if (!background && !foreground && Object.keys(palette).length === 0) return null;

  return { name, palette, background, foreground };
}

/**
 * Parse a MobaXterm `r,g,b` triple.
 *
 * @param {string} value
 * @returns {[number, number, number] | null}
 */
export function parseMobaRgb(value) {
  if (typeof value !== 'string') return null;
  const m = value.match(/(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/**
 * Parse a palette file, auto-detecting the flavour.
 *
 * When an explicit flavour is given and the file does not match it, an
 * EMPTY palette is returned rather than null — the caller asked for
 * that flavour and got nothing, which is different from "no file".
 *
 * @param {string} text
 * @param {'ghostty'|'mobaxtrem'|'auto'} [flavour]
 * @returns {{ name: string, palette: Record<string, [number,number,number]> } | null}
 */
export function parsePalette(text, flavour = 'auto') {
  const empty = { name: flavour, palette: {}, background: null, foreground: null };

  if (flavour === 'ghostty') return parseGhosttyTheme(text) || empty;
  if (flavour === 'mobaxtrem') return parseMobaXtermTheme(text) || empty;
  if (flavour !== 'auto') return null;

  // Ghostty files use `palette = 0=#rrggbb`; MobaXterm uses `Color0=r,g,b`.
  if (/^\s*palette\s*=\s*\d+\s*=/im.test(text)) {
    return parseGhosttyTheme(text);
  }
  if (/^\s*color\d+\s*=/im.test(text)) {
    return parseMobaXtermTheme(text);
  }
  // Fall back to whichever parser finds something.
  return parseGhosttyTheme(text) || parseMobaXtermTheme(text);
}

// ---------------------------------------------------------------- schemes

/**
 * The dark base scheme — the bundle's own "dark" theme.
 *
 * Used as the backfill source so a derived scheme is never missing a
 * token.
 */
export const BASE_DARK = {
  autoAccept: 'rgb(135,0,255)',
  bashBorder: 'rgb(255,0,135)',
  puku: 'rgb(138,190,183)',
  pukuShimmer: 'rgb(168,210,203)',
  claudeBlue_FOR_SYSTEM_SPINNER: 'rgb(196,93,255)',
  claudeBlueShimmer_FOR_SYSTEM_SPINNER: 'rgb(216,143,255)',
  permission: 'rgb(196,93,255)',
  permissionShimmer: 'rgb(216,143,255)',
  planMode: 'rgb(0,102,102)',
  info: 'rgb(37,99,235)',
  prompt: 'rgb(0,0,0)',
  promptBorder: 'rgb(138,190,183)',
  promptBorderShimmer: 'rgb(168,210,203)',
  text: 'rgb(238,238,238)',
  inverseText: 'rgb(0,0,0)',
  inactive: 'rgb(102,102,102)',
  inactiveShimmer: 'rgb(142,142,142)',
  subtle: 'rgb(175,175,175)',
  suggestion: 'rgb(196,93,255)',
  remember: 'rgb(196,93,255)',
  accent: 'rgb(0,153,153)',
  background: 'rgb(0,0,0)',
  surface: 'rgb(20,20,20)',
  panel: 'rgb(30,30,30)',
  border: 'rgb(52,52,52)',
  secondary: 'rgb(190,190,190)',
  muted: 'rgb(113,113,122)',
  cursor: 'rgb(147,51,234)',
  success: 'rgb(44,122,57)',
  error: 'rgb(171,43,63)',
  warning: 'rgb(150,108,30)',
  merged: 'rgb(135,0,255)',
  warningShimmer: 'rgb(200,158,80)',
  diffAdded: 'rgb(105,219,124)',
  diffRemoved: 'rgb(255,168,180)',
  diffAddedDimmed: 'rgb(199,225,203)',
  diffRemovedDimmed: 'rgb(253,210,216)',
  diffAddedWord: 'rgb(47,157,68)',
  diffRemovedWord: 'rgb(209,69,75)',
  red_FOR_SUBAGENTS_ONLY: 'rgb(220,38,38)',
  blue_FOR_SUBAGENTS_ONLY: 'rgb(37,99,235)',
  green_FOR_SUBAGENTS_ONLY: 'rgb(22,163,74)',
  yellow_FOR_SUBAGENTS_ONLY: 'rgb(202,138,4)',
  purple_FOR_SUBAGENTS_ONLY: 'rgb(147,51,234)',
  orange_FOR_SUBAGENTS_ONLY: 'rgb(234,88,12)',
  pink_FOR_SUBAGENTS_ONLY: 'rgb(219,39,119)',
  cyan_FOR_SUBAGENTS_ONLY: 'rgb(8,145,178)',
  professionalBlue: 'rgb(106,155,204)',
  chromeYellow: 'rgb(251,188,4)',
  clawd_body: 'rgb(215,119,87)',
  userMessageBackground: 'rgb(30,30,30)',
  userMessageBackgroundHover: 'rgb(40,40,40)',
  selectionBg: 'rgb(60,60,80)',
  bashMessageBackgroundColor: 'rgb(24,24,24)',
  memoryBackgroundColor: 'rgb(24,32,40)',
  rate_limit_fill: 'rgb(196,93,255)',
  rate_limit_empty: 'rgb(39,47,111)',
  fastMode: 'rgb(255,106,0)',
  fastModeShimmer: 'rgb(255,150,50)',
  briefLabelYou: 'rgb(37,99,235)',
  briefLabelPuku: 'rgb(215,119,87)',
  rainbow_red: 'rgb(235,95,87)',
  rainbow_orange: 'rgb(245,139,87)',
  rainbow_yellow: 'rgb(250,195,95)',
  rainbow_green: 'rgb(145,200,130)',
  rainbow_blue: 'rgb(130,170,220)',
  rainbow_indigo: 'rgb(155,130,200)',
  rainbow_violet: 'rgb(200,130,180)',
  rainbow_red_shimmer: 'rgb(250,155,147)',
  rainbow_orange_shimmer: 'rgb(255,185,137)',
  rainbow_yellow_shimmer: 'rgb(255,225,155)',
  rainbow_green_shimmer: 'rgb(185,230,180)',
  rainbow_blue_shimmer: 'rgb(180,205,240)',
  rainbow_indigo_shimmer: 'rgb(195,180,230)',
  rainbow_violet_shimmer: 'rgb(230,180,210)',
  sectionLabel: 'rgb(138,190,183)',
  planModeTip: 'rgb(74,222,128)',
  sidebarText: 'rgb(138,190,183)',
};

/**
 * The light base scheme — the bundle's own "light" theme.
 */
export const BASE_LIGHT = {
  ...BASE_DARK,
  prompt: 'rgb(0,0,0)',
  text: 'rgb(0,0,0)',
  inverseText: 'rgb(255,255,255)',
  background: 'rgb(255,255,255)',
  surface: 'rgb(250,250,252)',
  panel: 'rgb(244,244,246)',
  border: 'rgb(228,228,231)',
  secondary: 'rgb(82,82,91)',
  muted: 'rgb(113,113,122)',
  inactive: 'rgb(102,102,102)',
  userMessageBackground: 'rgb(240,240,242)',
  userMessageBackgroundHover: 'rgb(248,248,250)',
  selectionBg: 'rgb(180,213,255)',
  bashMessageBackgroundColor: 'rgb(248,248,250)',
  memoryBackgroundColor: 'rgb(230,245,250)',
};

/**
 * The ANSI-only base scheme — no truecolor, so every token is an
 * `ansi:<name>` string.
 */
export const BASE_ANSI = {
  ...BASE_DARK,
  autoAccept: 'ansi:magenta',
  bashBorder: 'ansi:magenta',
  puku: 'ansi:cyan',
  pukuShimmer: 'ansi:brightCyan',
  permission: 'ansi:magenta',
  permissionShimmer: 'ansi:brightMagenta',
  planMode: 'ansi:cyan',
  info: 'ansi:blue',
  prompt: 'ansi:black',
  promptBorder: 'ansi:cyan',
  promptBorderShimmer: 'ansi:brightCyan',
  text: 'ansi:white',
  inverseText: 'ansi:black',
  inactive: 'ansi:brightBlack',
  inactiveShimmer: 'ansi:gray',
  subtle: 'ansi:brightBlack',
  suggestion: 'ansi:magenta',
  remember: 'ansi:magenta',
  accent: 'ansi:cyan',
  background: 'ansi:black',
  surface: 'ansi:black',
  panel: 'ansi:brightBlack',
  border: 'ansi:brightBlack',
  secondary: 'ansi:white',
  muted: 'ansi:brightBlack',
  cursor: 'ansi:magenta',
  success: 'ansi:green',
  error: 'ansi:red',
  warning: 'ansi:yellow',
  merged: 'ansi:magenta',
  diffAdded: 'ansi:green',
  diffRemoved: 'ansi:red',
  diffAddedDimmed: 'ansi:green',
  diffRemovedDimmed: 'ansi:red',
  diffAddedWord: 'ansi:green',
  diffRemovedWord: 'ansi:red',
};

/**
 * Build a full semantic scheme from a terminal palette.
 *
 * The derivation rules:
 *
 *   - `background` / `surface` / `panel` come from the palette's
 *     background, lightened in steps.
 *   - `text` comes from the palette's foreground.
 *   - the semantic hues (success/error/warning/info) come from the
 *     palette's green/red/yellow/blue, BRIGHTENED when the background is
 *     dark and darkened when it is light — otherwise a dark-theme
 *     palette's error red would be unreadable on a light background.
 *   - the "rainbow" family is a fixed hue rotation of the accent, so it
 *     stays legible in any palette.
 *
 * @param {Record<string, string>} base the base scheme to backfill from
 * @param {Record<string, [number,number,number]>} palette
 * @param {object} [opts]
 * @param {[number,number,number]} [opts.background]
 * @param {[number,number,number]} [opts.foreground]
 * @returns {Record<string, string>} the complete token map
 */
export function buildScheme(base, palette, opts = {}) {
  const out = { ...base };

  const bg = opts.background || palette.background || base.background || [0, 0, 0];
  const fg = opts.foreground || palette.foreground || base.text || [238, 238, 238];
  const dark = isDark(bg);

  const slot = (name, fallback) => palette[name] || fallback;

  const black = slot('black', [0, 0, 0]);
  const red = slot('red', [205, 49, 49]);
  const green = slot('green', [13, 188, 121]);
  const yellow = slot('yellow', [229, 229, 16]);
  const blue = slot('blue', [36, 114, 200]);
  const magenta = slot('magenta', [188, 63, 188]);
  const cyan = slot('cyan', [17, 168, 205]);
  const white = slot('white', [229, 229, 229]);
  const brightBlack = slot('brightBlack', [102, 102, 102]);
  const brightRed = slot('brightRed', [241, 76, 76]);
  const brightGreen = slot('brightGreen', [35, 209, 139]);
  const brightYellow = slot('brightYellow', [245, 245, 67]);
  const brightBlue = slot('brightBlue', [59, 142, 234]);
  const brightMagenta = slot('brightMagenta', [214, 112, 214]);
  const brightCyan = slot('brightCyan', [41, 184, 219]);
  const brightWhite = slot('brightWhite', [255, 255, 255]);

  // Nudge a hue towards the readable end of the range.
  //
  // Mixing toward white DESATURATES: pure red (255,0,0) becomes a muddy
  // (204,56,56) and its luminance actually DROPS. What readability
  // needs is distance from the BACKGROUND, so the hue is scaled along
  // its own brightness axis instead:
  //
  //   dark background  -> scale the colour UP   (brighter hue)
  //   light background -> scale the colour DOWN (darker hue)
  //
  // This preserves the hue exactly while moving it away from the
  // background, which is what the eye needs to read it.
  // A shimmer is a lighter (or darker) sibling of a hue. Scaling keeps
  // the hue intact; mixing toward white would desaturate it.
  const shade = (c, k) => [
    Math.max(0, Math.min(255, Math.round(c[0] * k))),
    Math.max(0, Math.min(255, Math.round(c[1] * k))),
    Math.max(0, Math.min(255, Math.round(c[2] * k))),
  ];

  const readable = (c) => {
    const scale = dark ? 1.25 : 0.72;
    return [
      Math.max(0, Math.min(255, Math.round(c[0] * scale))),
      Math.max(0, Math.min(255, Math.round(c[1] * scale))),
      Math.max(0, Math.min(255, Math.round(c[2] * scale))),
    ];
  };

  const accent = readable(magenta);
  const surface = dark ? mix(bg, [255, 255, 255], 0.06) : mix(bg, [0, 0, 0], 0.03);
  const panel = dark ? mix(bg, [255, 255, 255], 0.11) : mix(bg, [0, 0, 0], 0.06);
  const border = dark ? mix(bg, [255, 255, 255], 0.18) : mix(bg, [0, 0, 0], 0.13);

  out.background = rgb(...bg);
  out.surface = rgb(...surface);
  out.panel = rgb(...panel);
  out.border = rgb(...border);

  out.text = rgb(...fg);
  out.prompt = rgb(...(dark ? [0, 0, 0] : [0, 0, 0]));
  out.inverseText = rgb(...(dark ? [255, 255, 255] : [255, 255, 255]));
  out.secondary = rgb(...mix(fg, bg, 0.35));
  out.muted = rgb(...mix(fg, bg, 0.5));
  out.inactive = rgb(...mix(fg, bg, 0.55));
  out.inactiveShimmer = rgb(...mix(fg, bg, 0.4));
  out.subtle = rgb(...mix(fg, bg, 0.42));
  out.selectionBg = rgb(...mix(blue, bg, 0.55));
  out.userMessageBackground = rgb(...mix(bg, fg, 0.05));
  out.userMessageBackgroundHover = rgb(...mix(bg, fg, 0.1));
  out.bashMessageBackgroundColor = rgb(...mix(bg, fg, 0.04));
  out.memoryBackgroundColor = rgb(...mix(bg, blue, 0.12));

  out.puku = rgb(...readable(cyan));
  out.pukuShimmer = rgb(...shade(readable(cyan), dark ? 1.2 : 0.85));
  out.promptBorder = rgb(...readable(cyan));
  out.promptBorderShimmer = rgb(...shade(readable(cyan), dark ? 1.2 : 0.85));
  out.sectionLabel = rgb(...readable(cyan));
  out.sidebarText = rgb(...readable(cyan));

  out.accent = rgb(...accent);
  out.autoAccept = rgb(...accent);
  out.merged = rgb(...accent);
  out.rate_limit_fill = rgb(...accent);
  out.suggestion = rgb(...accent);
  out.remember = rgb(...accent);
  out.permission = rgb(...readable(magenta));
  out.permissionShimmer = rgb(...shade(readable(magenta), dark ? 1.2 : 0.85));
  out.claudeBlue_FOR_SYSTEM_SPINNER = rgb(...readable(magenta));
  out.claudeBlueShimmer_FOR_SYSTEM_SPINNER = rgb(...shade(readable(magenta), dark ? 1.2 : 0.85));
  out.cursor = rgb(...readable(magenta));
  out.bashBorder = rgb(...readable(magenta));

  out.planMode = rgb(...readable(cyan));
  out.planModeTip = rgb(...readable(green));

  out.info = rgb(...readable(blue));
  out.professionalBlue = rgb(...readable(blue));
  out.blue_FOR_SUBAGENTS_ONLY = rgb(...readable(blue));

  out.success = rgb(...readable(green));
  out.green_FOR_SUBAGENTS_ONLY = rgb(...readable(green));
  out.diffAdded = rgb(...readable(green));
  out.diffAddedDimmed = rgb(...mix(readable(green), bg, 0.35));
  out.diffAddedWord = rgb(...shade(readable(green), dark ? 1.3 : 0.8));

  out.error = rgb(...readable(red));
  out.red_FOR_SUBAGENTS_ONLY = rgb(...readable(red));
  out.diffRemoved = rgb(...readable(red));
  out.diffRemovedDimmed = rgb(...mix(readable(red), bg, 0.35));
  out.diffRemovedWord = rgb(...shade(readable(red), dark ? 1.3 : 0.8));

  out.warning = rgb(...readable(yellow));
  out.warningShimmer = rgb(...shade(readable(yellow), dark ? 1.2 : 0.85));
  out.yellow_FOR_SUBAGENTS_ONLY = rgb(...readable(yellow));
  out.chromeYellow = rgb(...readable(yellow));

  out.purple_FOR_SUBAGENTS_ONLY = rgb(...readable(magenta));
  out.orange_FOR_SUBAGENTS_ONLY = rgb(...readable(yellow));
  out.pink_FOR_SUBAGENTS_ONLY = rgb(...readable(magenta));
  out.cyan_FOR_SUBAGENTS_ONLY = rgb(...readable(cyan));
  out.clawd_body = rgb(...readable(red));
  out.briefLabelPuku = rgb(...readable(red));
  out.briefLabelYou = rgb(...readable(blue));
  out.fastMode = rgb(...readable(yellow));
  out.fastModeShimmer = rgb(...shade(readable(yellow), dark ? 1.2 : 0.85));
  out.rate_limit_empty = rgb(...mix(readable(blue), bg, 0.45));

  // The rainbow family is a fixed hue rotation so it reads the same in
  // every palette.
  const rainbow = [
    [235, 95, 87],
    [245, 139, 87],
    [250, 195, 95],
    [145, 200, 130],
    [130, 170, 220],
    [155, 130, 200],
    [200, 130, 180],
  ];
  rainbow.forEach((c, i) => {
    const name = ['red', 'orange', 'yellow', 'green', 'blue', 'indigo', 'violet'][i];
    out[`rainbow_${name}`] = rgb(...mix(c, bg, dark ? 0 : 0.15));
    out[`rainbow_${name}_shimmer`] = rgb(
      ...mix(c, bg, dark ? 0.12 : 0.28)
    );
  });

  return out;
}

// ---------------------------------------------------------------- presets

/**
 * The built-in presets.
 *
 * Each preset carries a `flavour` (where the palette came from), the
 * terminal colours it was built from, and the derived scheme.
 */
export const PRESETS = {
  'pp-ghostty-dark': {
    label: 'Ghostty (dark)',
    flavour: 'ghostty',
    palette: {
      black: [30, 30, 30],
      red: [255, 0, 100],
      green: [0, 200, 100],
      yellow: [255, 200, 0],
      blue: [80, 140, 255],
      magenta: [200, 100, 255],
      cyan: [60, 200, 220],
      white: [200, 205, 210],
      brightBlack: [100, 105, 110],
      brightRed: [255, 90, 150],
      brightGreen: [90, 230, 150],
      brightYellow: [255, 225, 90],
      brightBlue: [130, 180, 255],
      brightMagenta: [225, 150, 255],
      brightCyan: [120, 230, 240],
      brightWhite: [245, 248, 250],
    },
    background: [22, 24, 27],
    foreground: [205, 210, 214],
  },

  'pp-ghostty-light': {
    label: 'Ghostty (light)',
    flavour: 'ghostty',
    palette: {
      black: [30, 30, 30],
      red: [220, 40, 40],
      green: [20, 150, 60],
      yellow: [190, 150, 20],
      blue: [40, 90, 210],
      magenta: [150, 60, 200],
      cyan: [20, 130, 150],
      white: [235, 235, 235],
      brightBlack: [110, 110, 115],
      brightRed: [250, 70, 70],
      brightGreen: [50, 190, 90],
      brightYellow: [225, 190, 50],
      brightBlue: [70, 120, 240],
      brightMagenta: [185, 95, 230],
      brightCyan: [50, 165, 185],
      brightWhite: [255, 255, 255],
    },
    background: [250, 250, 250],
    foreground: [35, 38, 42],
  },

  'pp-mobaxtrem-dark': {
    label: 'MobaXterm (dark)',
    flavour: 'mobaxtrem',
    palette: {
      black: [12, 12, 12],
      red: [255, 0, 0],
      green: [0, 255, 0],
      yellow: [255, 255, 0],
      blue: [0, 0, 255],
      magenta: [255, 0, 255],
      cyan: [0, 255, 255],
      white: [245, 245, 245],
      brightBlack: [128, 128, 128],
      brightRed: [255, 90, 90],
      brightGreen: [90, 255, 90],
      brightYellow: [255, 255, 90],
      brightBlue: [90, 90, 255],
      brightMagenta: [255, 90, 255],
      brightCyan: [90, 255, 255],
      brightWhite: [255, 255, 255],
    },
    background: [0, 0, 0],
    foreground: [245, 245, 245],
  },

  'pp-mobaxtrem-light': {
    label: 'MobaXterm (light)',
    flavour: 'mobaxtrem',
    palette: {
      black: [0, 0, 0],
      red: [178, 0, 0],
      green: [0, 128, 0],
      yellow: [150, 120, 0],
      blue: [0, 0, 178],
      magenta: [128, 0, 128],
      cyan: [0, 128, 128],
      white: [255, 255, 255],
      brightBlack: [110, 110, 110],
      brightRed: [230, 40, 40],
      brightGreen: [40, 180, 40],
      brightYellow: [210, 180, 30],
      brightBlue: [40, 40, 230],
      brightMagenta: [180, 40, 180],
      brightCyan: [40, 180, 180],
      brightWhite: [255, 255, 255],
    },
    background: [255, 255, 255],
    foreground: [0, 0, 0],
  },

  'pp-solarized': {
    label: 'Solarized (dark)',
    flavour: 'builtin',
    palette: {
      black: [7, 54, 66],
      red: [220, 50, 47],
      green: [133, 153, 0],
      yellow: [181, 137, 0],
      blue: [38, 139, 210],
      magenta: [211, 54, 130],
      cyan: [42, 161, 152],
      white: [238, 232, 213],
      brightBlack: [101, 123, 131],
      brightRed: [203, 75, 22],
      brightGreen: [88, 113, 3],
      brightYellow: [101, 82, 0],
      brightBlue: [0, 43, 118],
      brightMagenta: [108, 113, 196],
      brightCyan: [57, 197, 187],
      brightWhite: [253, 246, 227],
    },
    background: [0, 43, 54],
    foreground: [147, 161, 161],
  },
};

/**
 * The names of every built-in preset.
 *
 * @returns {string[]}
 */
export function listPresets() {
  return Object.keys(PRESETS);
}

/**
 * Get a preset by name.
 *
 * @param {string} name
 * @returns {object | null}
 */
export function getPreset(name) {
  if (typeof name !== 'string') return null;
  return PRESETS[name] || null;
}

/**
 * Build the complete scheme for a built-in preset.
 *
 * @param {string} name
 * @returns {Record<string, string> | null}
 */
export function schemeForPreset(name) {
  const p = getPreset(name);
  if (!p) return null;
  const base = isDark(p.background) ? BASE_DARK : BASE_LIGHT;
  return buildScheme(base, p.palette, {
    background: p.background,
    foreground: p.foreground,
  });
}

/**
 * Which content category does a token belong to?
 *
 * @param {string} token
 * @returns {string | null} one of CATEGORIES' values
 */
export function categoryFor(token) {
  if (typeof token !== 'string') return null;
  const t = token.trim();
  if (t in CATEGORY_TOKENS) return t;
  for (const [cat, tok] of Object.entries(CATEGORY_TOKENS)) {
    if (tok === t) return cat;
  }
  if (t.startsWith('diffAdded')) return 'diff';
  if (t.startsWith('diffRemoved')) return 'diff';
  if (t.endsWith('_FOR_SUBAGENTS_ONLY')) return 'agent';
  if (t.startsWith('rainbow_')) return 'accent';
  return null;
}

// ---------------------------------------------------------------- daltonize

/**
 * Apply a colour-blindness simulation to a colour.
 *
 * Uses the Brettel/Viénot machado-style matrices, which is what the
 * bundle's own "dark-daltonized" theme is built on.
 *
 * @param {[number, number, number]} c
 * @param {'deuteranopia'|'protanopia'|'tritanopia'} [kind]
 * @returns {[number, number, number]}
 */
export function daltonize(c, kind = 'deuteranopia') {
  const matrices = {
    deuteranopia: [
      [0.625, 0.375, 0],
      [0.7, 0.3, 0],
      [0, 0.3, 0.7],
    ],
    protanopia: [
      [0.567, 0.433, 0],
      [0.558, 0.442, 0],
      [0, 0.242, 0.758],
    ],
    tritanopia: [
      [0.95, 0.05, 0],
      [0, 0.433, 0.567],
      [0, 0.475, 0.525],
    ],
  };
  const m = matrices[kind] || matrices.deuteranopia;
  const lin = c.map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  const out = m.map((row) => row[0] * lin[0] + row[1] * lin[1] + row[2] * lin[2]);
  return out.map((v) => {
    const s = v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055;
    return Math.max(0, Math.min(255, Math.round(s * 255)));
  });
}

/**
 * Apply daltonization to every colour in a scheme.
 *
 * @param {Record<string, string>} scheme
 * @param {'deuteranopia'|'protanopia'|'tritanopia'} [kind]
 * @returns {Record<string, string>}
 */
export function daltonizeScheme(scheme, kind = 'deuteranopia') {
  const out = {};
  for (const [token, value] of Object.entries(scheme)) {
    const c = parseColor(value);
    out[token] = c ? rgb(...daltonize(c, kind)) : value;
  }
  return out;
}

/**
 * Does this theme name refer to a powerpack preset?
 *
 * @param {string} name
 * @returns {boolean}
 */
export function isPresetName(name) {
  return typeof name === 'string' && Object.hasOwn(PRESETS, name);
}
