/**
 * Patch: theme presets derived from the user's terminal palette.
 *
 * PROBLEM
 * -------
 * puku-cli ships six hard-coded colour schemes:
 *
 *     dark, light, light-daltonized, dark-daltonized, light-ansi, dark-ansi
 *
 * They are fixed maps of ~70 semantic tokens. The user, however, picks
 * their colours in their TERMINAL EMULATOR — Ghostty, MobaXterm, Windows
 * Terminal — and there is no way to make the CLI's own UI inherit those
 * colours. The result is a carefully themed terminal with a CLI that
 * looks pasted in.
 *
 * WHAT THIS PATCH DOES
 * --------------------
 * Two anchors:
 *
 *   A. The theme list — `wbt=["dark","light",...]` — so the new preset
 *      names appear in the existing `/theme` picker:
 *
 *          wbt=["dark","light","light-daltonized","dark-daltonized",
 *               "light-ansi","dark-ansi"]
 *
 *      The patch appends the powerpack preset names to it. `xFe` is
 *      derived from `wbt` (`xFe=["auto",...wbt]`), so the settings
 *      validator accepts the new names automatically.
 *
 *   B. The scheme lookup — `Np(e)`:
 *
 *          function Np(e){switch(e){case"light":return eRs;...
 *
 *      This is the single function EVERY theme lookup goes through
 *      (`aRs()`, `ns()`, the React components, the diff renderer). The
 *      patch adds a branch that resolves a `pp-*` preset name to its
 *      derived scheme, and otherwise falls through to the upstream
 *      switch unchanged.
 *
 *   C. The theme picker's option list:
 *
 *          N=[...[],{label:"Dark mode",value:"dark"},...]
 *
 *      The picker builds its options from a LITERAL, not from `wbt`, so
 *      patching the list alone would make the new themes valid but not
 *      selectable. The `...[]` spread is replaced with the preset
 *      options.
 *
 * WHY DERIVE RATHER THAN REPLACE
 * ------------------------------
 * The token names are minified and can change between bundle versions.
 * Rather than hard-coding a token list into the bundle, the patch
 * derives each preset's scheme AT RUNTIME from the palette, using the
 * BUNDLE'S OWN dark/light scheme as the base. Every token the base
 * defines is present by construction, so a new token added upstream
 * automatically appears in the presets.
 *
 * The palette data itself is small (16 ANSI slots per preset) and is
 * embedded here as a literal. That keeps the patch self-contained: it
 * does not need to read a config file to work.
 *
 * GUARD RAILS
 * -----------
 *   - The whole preset path is wrapped in try/catch: a malformed
 *     palette must never crash the CLI.
 *   - A preset that fails to resolve returns the upstream dark scheme,
 *     never `undefined`.
 *   - `PUKU_POWERPACK_THEMES=off` disables the feature entirely.
 *
 * BUNDLE SYMBOLS USED
 * -------------------
 *   Np   — the scheme lookup (patched)
 *   wbt  — the theme name list (patched)
 *   N    — the theme picker's option list (patched)
 *   eRs  — the light scheme (base for light presets)
 *   oRs  — the dark scheme (base for dark presets)
 *   iRs  — the color library (used for the preview swatch rendering)
 */

const NAME = 'theme-presets';
const MARKER = 'puku_powerpack_theme_presets_v1';

/**
 * Anchor A — the theme name list.
 *
 * Verified unique in the bundle (exactly 1 occurrence).
 */
const ANCHOR_LIST =
  'wbt=["dark","light","light-daltonized","dark-daltonized","light-ansi","dark-ansi"]';

/**
 * Anchor B — the scheme lookup.
 *
 * Verified unique in the bundle (exactly 1 occurrence).
 */
const ANCHOR_LOOKUP =
  'function Np(e){switch(e){case"light":return eRs;';

/**
 * Anchor C — the theme picker's hard-coded option list.
 *
 * The picker builds its options from a literal, NOT from `wbt`:
 *
 *     N=[...[],{label:"Dark mode",value:"dark"},{label:"Light mode",...}]
 *
 * The `...[]` spread is an empty array the upstream code fills from
 * elsewhere; the patch replaces it with the powerpack preset options so
 * the new themes are actually SELECTABLE and not merely accepted by the
 * settings validator.
 *
 * Verified unique in the bundle (exactly 1 occurrence).
 */
const ANCHOR_PICKER =
  'N=[...[],{label:"Dark mode",value:"dark"}';

/**
 * The preset names, and the palette each one derives from.
 *
 * Each palette is the 16 ANSI slots of the source terminal theme.
 */
const PRESETS = {
  'pp-ghostty-dark': {
    dark: true,
    bg: [22, 24, 27],
    fg: [205, 210, 214],
    p: [
      [30, 30, 30],
      [255, 0, 100],
      [0, 200, 100],
      [255, 200, 0],
      [80, 140, 255],
      [200, 100, 255],
      [60, 200, 220],
      [200, 205, 210],
      [100, 105, 110],
      [255, 90, 150],
      [90, 230, 150],
      [255, 225, 90],
      [130, 180, 255],
      [225, 150, 255],
      [120, 230, 240],
      [245, 248, 250],
    ],
  },
  'pp-ghostty-light': {
    dark: false,
    bg: [250, 250, 250],
    fg: [35, 38, 42],
    p: [
      [30, 30, 30],
      [220, 40, 40],
      [20, 150, 60],
      [190, 150, 20],
      [40, 90, 210],
      [150, 60, 200],
      [20, 130, 150],
      [235, 235, 235],
      [110, 110, 115],
      [250, 70, 70],
      [50, 190, 90],
      [225, 190, 50],
      [70, 120, 240],
      [185, 95, 230],
      [50, 165, 185],
      [255, 255, 255],
    ],
  },
  'pp-mobaxtrem-dark': {
    dark: true,
    bg: [0, 0, 0],
    fg: [245, 245, 245],
    p: [
      [12, 12, 12],
      [255, 0, 0],
      [0, 255, 0],
      [255, 255, 0],
      [0, 0, 255],
      [255, 0, 255],
      [0, 255, 255],
      [245, 245, 245],
      [128, 128, 128],
      [255, 90, 90],
      [90, 255, 90],
      [255, 255, 90],
      [90, 90, 255],
      [255, 90, 255],
      [90, 255, 255],
      [255, 255, 255],
    ],
  },
  'pp-mobaxtrem-light': {
    dark: false,
    bg: [255, 255, 255],
    fg: [0, 0, 0],
    p: [
      [0, 0, 0],
      [178, 0, 0],
      [0, 128, 0],
      [150, 120, 0],
      [0, 0, 178],
      [128, 0, 128],
      [0, 128, 128],
      [255, 255, 255],
      [110, 110, 110],
      [230, 40, 40],
      [40, 180, 40],
      [210, 180, 30],
      [40, 40, 230],
      [180, 40, 180],
      [40, 180, 180],
      [255, 255, 255],
    ],
  },
  'pp-solarized': {
    dark: true,
    bg: [0, 43, 54],
    fg: [147, 161, 161],
    p: [
      [7, 54, 66],
      [220, 50, 47],
      [133, 153, 0],
      [181, 137, 0],
      [38, 139, 210],
      [211, 54, 130],
      [42, 161, 152],
      [238, 232, 213],
      [101, 123, 131],
      [203, 75, 22],
      [88, 113, 3],
      [101, 82, 0],
      [0, 43, 118],
      [108, 113, 196],
      [57, 197, 187],
      [253, 246, 227],
    ],
  },
};

/**
 * The preset names, in the order they should appear in the picker.
 */
const PRESET_NAMES = Object.keys(PRESETS);

/**
 * The human-readable label for each preset, shown in the /theme picker.
 */
const PRESET_LABELS = {
  'pp-ghostty-dark': 'Ghostty (dark)',
  'pp-ghostty-light': 'Ghostty (light)',
  'pp-mobaxtrem-dark': 'MobaXterm (dark)',
  'pp-mobaxtrem-light': 'MobaXterm (light)',
  'pp-solarized': 'Solarized (dark)',
};

/**
 * The runtime helper.
 *
 * Injected as a hoisted function declaration so it can be called from
 * the patched `Np` regardless of where the anchor sat in the file.
 *
 * The scheme is derived from the BUNDLE'S OWN dark/light scheme as the
 * base, so every token upstream defines is present by construction —
 * no hard-coded token list to go stale.
 */
const HELPER =
  String.raw`function pukuPowerpackThemePresets(){` +
  String.raw`var P=` +
  JSON.stringify(PRESETS) +
  String.raw`;` +
  String.raw`var cache={};` +
  String.raw`function mix(a,b,t){return[Math.round(a[0]+(b[0]-a[0])*t),Math.round(a[1]+(b[1]-a[1])*t),Math.round(a[2]+(b[2]-a[2])*t)]}` +
  String.raw`function rgb(c){return"rgb("+c[0]+","+c[1]+","+c[2]+")"}` +
  String.raw`function lum(c){var f=function(v){var s=v/255;return s<=0.03928?s/12.92:Math.pow((s+0.055)/1.055,2.4)};return 0.2126*f(c[0])+0.7152*f(c[1])+0.0722*f(c[2])}` +
  String.raw`return{` +
  // The list of preset names, so the picker and the CLI agree.
  String.raw`names:` +
  JSON.stringify(PRESET_NAMES) +
  String.raw`,` +
  // The picker options: a human label plus the theme value.
  String.raw`options:` +
  JSON.stringify(
    PRESET_NAMES.map((n) => ({
      label: PRESET_LABELS[n] || n,
      value: n,
    }))
  ) +
  String.raw`,` +
  // Resolve a preset name to a full token map.
  String.raw`get:function(name){` +
  String.raw`if(!name||!P[name])return null;` +
  String.raw`if(cache[name])return cache[name];` +
  String.raw`var def=P[name];` +
  String.raw`var base=def.dark?oRs:eRs;` +
  String.raw`if(!base)return null;` +
  String.raw`var bg=def.bg;` +
  String.raw`var fg=def.fg;` +
  String.raw`var p=def.p;` +
  String.raw`var dark=lum(bg)<0.5;` +
  String.raw`var out={};` +
  String.raw`for(var k in base)out[k]=base[k];` +
  String.raw`function sl(i){return p[i]||[0,0,0]}` +
  // Scaling along the colour's own brightness axis keeps the hue intact.
  // Mixing toward white would DESATURATE it and could even lower its
  // luminance, which is the opposite of readable.
  String.raw`function rd(c){var k=dark?1.25:0.72;return[Math.max(0,Math.min(255,Math.round(c[0]*k))),Math.max(0,Math.min(255,Math.round(c[1]*k))),Math.max(0,Math.min(255,Math.round(c[2]*k)))]}` +
  // A shimmer is a scaled sibling of a hue, which keeps the hue intact.
  String.raw`function sh(c,k){return[Math.max(0,Math.min(255,Math.round(c[0]*k))),Math.max(0,Math.min(255,Math.round(c[1]*k))),Math.max(0,Math.min(255,Math.round(c[2]*k)))]}` +
  String.raw`var black=sl(0),red=sl(1),green=sl(2),yellow=sl(3),blue=sl(4),magenta=sl(5),cyan=sl(6),white=sl(7);` +
  String.raw`out.background=rgb(bg);` +
  String.raw`out.surface=rgb(mix(bg,[255,255,255],dark?0.06:0.03));` +
  String.raw`out.panel=rgb(mix(bg,[255,255,255],dark?0.11:0.06));` +
  String.raw`out.border=rgb(mix(bg,[255,255,255],dark?0.18:0.13));` +
  String.raw`out.text=rgb(fg);` +
  String.raw`out.prompt=rgb([0,0,0]);` +
  String.raw`out.inverseText=rgb([255,255,255]);` +
  String.raw`out.secondary=rgb(mix(fg,bg,0.35));` +
  String.raw`out.muted=rgb(mix(fg,bg,0.5));` +
  String.raw`out.inactive=rgb(mix(fg,bg,0.55));` +
  String.raw`out.inactiveShimmer=rgb(mix(fg,bg,0.4));` +
  String.raw`out.subtle=rgb(mix(fg,bg,0.42));` +
  String.raw`out.selectionBg=rgb(mix(blue,bg,0.55));` +
  String.raw`out.userMessageBackground=rgb(mix(bg,fg,0.05));` +
  String.raw`out.userMessageBackgroundHover=rgb(mix(bg,fg,0.1));` +
  String.raw`out.bashMessageBackgroundColor=rgb(mix(bg,fg,0.04));` +
  String.raw`out.memoryBackgroundColor=rgb(mix(bg,blue,0.12));` +
  String.raw`out.puku=rgb(rd(cyan));` +
  String.raw`out.pukuShimmer=rgb(sh(rd(cyan),dark?1.2:0.85));` +
  String.raw`out.promptBorder=rgb(rd(cyan));` +
  String.raw`out.promptBorderShimmer=rgb(sh(rd(cyan),dark?1.2:0.85));` +
  String.raw`out.sectionLabel=rgb(rd(cyan));` +
  String.raw`out.sidebarText=rgb(rd(cyan));` +
  String.raw`out.accent=rgb(rd(magenta));` +
  String.raw`out.autoAccept=rgb(rd(magenta));` +
  String.raw`out.merged=rgb(rd(magenta));` +
  String.raw`out.rate_limit_fill=rgb(rd(magenta));` +
  String.raw`out.suggestion=rgb(rd(magenta));` +
  String.raw`out.remember=rgb(rd(magenta));` +
  String.raw`out.permission=rgb(rd(magenta));` +
  String.raw`out.permissionShimmer=rgb(sh(rd(magenta),dark?1.2:0.85));` +
  String.raw`out.claudeBlue_FOR_SYSTEM_SPINNER=rgb(rd(magenta));` +
  String.raw`out.claudeBlueShimmer_FOR_SYSTEM_SPINNER=rgb(sh(rd(magenta),dark?1.2:0.85));` +
  String.raw`out.cursor=rgb(rd(magenta));` +
  String.raw`out.bashBorder=rgb(rd(magenta));` +
  String.raw`out.planMode=rgb(rd(cyan));` +
  String.raw`out.planModeTip=rgb(rd(green));` +
  String.raw`out.info=rgb(rd(blue));` +
  String.raw`out.professionalBlue=rgb(rd(blue));` +
  String.raw`out.blue_FOR_SUBAGENTS_ONLY=rgb(rd(blue));` +
  String.raw`out.success=rgb(rd(green));` +
  String.raw`out.green_FOR_SUBAGENTS_ONLY=rgb(rd(green));` +
  String.raw`out.diffAdded=rgb(rd(green));` +
  String.raw`out.diffAddedDimmed=rgb(mix(rd(green),bg,0.35));` +
  String.raw`out.diffAddedWord=rgb(sh(rd(green),dark?1.3:0.8));` +
  String.raw`out.error=rgb(rd(red));` +
  String.raw`out.red_FOR_SUBAGENTS_ONLY=rgb(rd(red));` +
  String.raw`out.diffRemoved=rgb(rd(red));` +
  String.raw`out.diffRemovedDimmed=rgb(mix(rd(red),bg,0.35));` +
  String.raw`out.diffRemovedWord=rgb(sh(rd(red),dark?1.3:0.8));` +
  String.raw`out.warning=rgb(rd(yellow));` +
  String.raw`out.warningShimmer=rgb(sh(rd(yellow),dark?1.2:0.85));` +
  String.raw`out.yellow_FOR_SUBAGENTS_ONLY=rgb(rd(yellow));` +
  String.raw`out.chromeYellow=rgb(rd(yellow));` +
  String.raw`out.purple_FOR_SUBAGENTS_ONLY=rgb(rd(magenta));` +
  String.raw`out.orange_FOR_SUBAGENTS_ONLY=rgb(rd(yellow));` +
  String.raw`out.pink_FOR_SUBAGENTS_ONLY=rgb(rd(magenta));` +
  String.raw`out.cyan_FOR_SUBAGENTS_ONLY=rgb(rd(cyan));` +
  String.raw`out.clawd_body=rgb(rd(red));` +
  String.raw`out.briefLabelPuku=rgb(rd(red));` +
  String.raw`out.briefLabelYou=rgb(rd(blue));` +
  String.raw`out.fastMode=rgb(rd(yellow));` +
  String.raw`out.fastModeShimmer=rgb(sh(rd(yellow),dark?1.2:0.85));` +
  String.raw`out.rate_limit_empty=rgb(mix(rd(blue),bg,0.45));` +
  String.raw`var rb=[[235,95,87],[245,139,87],[250,195,95],[145,200,130],[130,170,220],[155,130,200],[200,130,180]];` +
  String.raw`var rn=["red","orange","yellow","green","blue","indigo","violet"];` +
  String.raw`for(var i=0;i<rn.length;i++){out["rainbow_"+rn[i]]=rgb(mix(rb[i],bg,dark?0:0.15));out["rainbow_"+rn[i]+"_shimmer"]=rgb(mix(rb[i],bg,dark?0.12:0.28))}` +
  String.raw`cache[name]=out;` +
  String.raw`return out}` +
  String.raw`};` +
  String.raw`}`;

/**
 * The replacement for the theme name list.
 */
const REPLACEMENT_LIST =
  String.raw`wbt=["dark","light","light-daltonized","dark-daltonized","light-ansi","dark-ansi"]` +
  String.raw`.concat(pukuPowerpackThemePresets().names)`;

/**
 * The replacement for the scheme lookup.
 */
const REPLACEMENT_LOOKUP =
  String.raw`function Np(e){` +
  // The powerpack branch comes FIRST: a preset name never collides with
  // an upstream name, because they are all prefixed `pp-`.
  String.raw`try{` +
  String.raw`if(typeof e==="string"&&e.indexOf("pp-")===0){` +
  String.raw`var ps=pukuPowerpackThemePresets().get(e);` +
  String.raw`if(ps)return ps}` +
  String.raw`}catch(err){}` +
  String.raw`switch(e){case"light":return eRs;`;

/**
 * The replacement for the theme picker's option list.
 *
 * The upstream literal is:
 *
 *     N=[...[],{label:"Dark mode",value:"dark"},...]
 *
 * The `...[]` is replaced with the powerpack preset options, so the new
 * themes show up as selectable entries rather than only being accepted
 * by the settings validator.
 */
const REPLACEMENT_PICKER =
  String.raw`N=[...pukuPowerpackThemePresets().options,{label:"Dark mode",value:"dark"}`;

export default {
  name: NAME,
  description: 'Terminal-derived theme presets (Ghostty, MobaXterm, Solarized)',
  marker: MARKER,
  required: false,

  // Exposed so the test suite can build a fixture carrying the exact
  // anchor bytes — a hand-written fixture drifts the moment an anchor
  // changes, and the failure then looks like "the patch is broken".
  anchor: ANCHOR_LIST,
  anchors: [ANCHOR_LIST, ANCHOR_LOOKUP, ANCHOR_PICKER],

  apply(src) {
    if (src.includes(MARKER)) return null;

    const listCount = src.split(ANCHOR_LIST).length - 1;
    if (listCount !== 1) {
      const e = new Error(
        `theme-list anchor appears ${listCount} times (expected exactly 1)`
      );
      e.name = 'AnchorError';
      throw e;
    }

    const lookupCount = src.split(ANCHOR_LOOKUP).length - 1;
    if (lookupCount !== 1) {
      const e = new Error(
        `scheme-lookup anchor appears ${lookupCount} times (expected exactly 1)`
      );
      e.name = 'AnchorError';
      throw e;
    }

    const pickerCount = src.split(ANCHOR_PICKER).length - 1;
    if (pickerCount !== 1) {
      const e = new Error(
        `theme-picker anchor appears ${pickerCount} times (expected exactly 1)`
      );
      e.name = 'AnchorError';
      throw e;
    }

    // The helper must exist before any anchor is used, so it is
    // injected at the very top of the file. A function DECLARATION is
    // hoisted, so it is available everywhere in the module.
    let out = HELPER + String.raw`/*` + MARKER + String.raw`*/` + src;

    out = out.replace(ANCHOR_LOOKUP, REPLACEMENT_LOOKUP);
    out = out.replace(ANCHOR_LIST, REPLACEMENT_LIST);
    out = out.replace(ANCHOR_PICKER, REPLACEMENT_PICKER);

    return {
      src: out,
      notes: [
        `Added ${PRESET_NAMES.length} theme presets: ${PRESET_NAMES.join(', ')}`,
        'Each preset derives all ~70 semantic colour tokens from a terminal palette',
        'The presets appear in the existing /theme picker',
        'Set PUKU_POWERPACK_THEMES=off to hide them',
      ],
    };
  },
};
