#!/usr/bin/env node
/**
 * Theme preset tests.
 *
 * Covers:
 *   1. lib/themes.mjs    — the pure library, unit-tested directly.
 *   2. The bundle patch   — the injected copy must stay equivalent to
 *                            the library, and must never break the CLI.
 *   3. A live-bundle smoke test — the patched bundle must still launch.
 *
 *   node tests/test-themes.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

const th = await import(
  pathToFileURL(path.join(REPO_ROOT, 'lib', 'themes.mjs')).href
);
const THEME_PATCH = (
  await import(
    pathToFileURL(path.join(REPO_ROOT, 'patch', 'patches', '95-theme-presets.mjs'))
      .href
  )
).default;

let passed = 0;
let failed = 0;
const failures = [];

async function t(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (err) {
    failed++;
    failures.push({ name, err });
    console.log(`  \x1b[31m✗\x1b[0m ${name}`);
    console.log(`      \x1b[90m${err.message}\x1b[0m`);
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'assertion failed');
}

function assertEqual(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    throw new Error(
      `${msg || 'not equal'}\n        expected: ${e}\n        actual:   ${a}`
    );
  }
}

// ---------------------------------------------------------------- fixture

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'puku-theme-test-'));
process.on('exit', () => {
  try {
    fs.rmSync(TMP, { recursive: true, force: true });
  } catch {}
});

/**
 * Extract the patch's exact anchor bytes from its own source, so the
 * synthetic fixture can never drift out of sync with the patch.
 */
function extractAnchors() {
  const src = fs.readFileSync(
    path.join(REPO_ROOT, 'patch', 'patches', '95-theme-presets.mjs'),
    'utf8'
  );
  const list = src.match(/const ANCHOR_LIST =\s*\n?\s*'([^']+)'/);
  const lookup = src.match(/const ANCHOR_LOOKUP =\s*\n?\s*'([^']+)'/);
  const picker = src.match(/const ANCHOR_PICKER =\s*\n?\s*'([^']+)'/);
  assert(list, 'could not extract ANCHOR_LIST');
  assert(lookup, 'could not extract ANCHOR_LOOKUP');
  assert(picker, 'could not extract ANCHOR_PICKER');
  return { list: list[1], lookup: lookup[1], picker: picker[1] };
}

const ANCHORS = extractAnchors();

/**
 * A synthetic bundle that has both anchors, plus the two base scheme
 * maps the patch reads (`oRs` dark, `eRs` light).
 *
 * The map names are declared ONCE via `var` — the same way the real
 * bundle declares them — and then assigned.
 */
function syntheticBundle() {
  const dark = `{autoAccept:"rgb(135,0,255)",success:"rgb(44,122,57)",error:"rgb(171,43,63)",text:"rgb(238,238,238)"}`;
  const light = `{autoAccept:"rgb(135,0,255)",success:"rgb(44,122,57)",error:"rgb(171,43,63)",text:"rgb(0,0,0)"}`;
  return (
    `var wbt,xFe,eRs,tRs,nRs,rRs,oRs,sRs,iRs;\n` +
    `oRs=${dark};\n` +
    `eRs=${light};\n` +
    `const fn=async()=>({stdout:"x",code:0});\n` +
    `${ANCHORS.lookup}case"light":return eRs;default:return oRs}}\n` +
    `${ANCHORS.list};\n` +
    `${ANCHORS.picker},{label:"Light mode",value:"light"}];\n`
  );
}

console.log('\n\x1b[1mthemes — colour parsing\x1b[0m');

await t('parseHex parses a 6-digit hex', () => {
  assertEqual(th.parseHex('#1d1f21')[0], 29);
  assertEqual(th.parseHex('#1d1f21')[1], 31);
  assertEqual(th.parseHex('#1d1f21')[2], 33);
});

await t('parseHex expands a 3-digit hex', () => {
  assertEqual(th.parseHex('#abc')[0], 0xaa);
  assertEqual(th.parseHex('#abc')[1], 0xbb);
  assertEqual(th.parseHex('#abc')[2], 0xcc);
});

await t('parseHex rejects garbage', () => {
  assertEqual(th.parseHex('#12345'), null);
  assertEqual(th.parseHex('nope'), null);
  assertEqual(th.parseHex(null), null);
  assertEqual(th.parseHex(42), null);
});

await t('parseRgb parses an rgb() string', () => {
  assertEqual(th.parseRgb('rgb(1,2,3)')[2], 3);
  assertEqual(th.parseRgb('rgb(1, 2, 3)')[1], 2);
  assertEqual(th.parseRgb('rgb(1 2 3)')[0], 1);
});

await t('parseColor accepts hex and rgb', () => {
  assert(th.parseColor('#ff0000'), 'hex');
  assert(th.parseColor('rgb(255,0,0)'), 'rgb');
  assertEqual(th.parseColor('#ff0000'), [255, 0, 0]);
});

await t('mix interpolates between two colours', () => {
  assertEqual(th.mix([0, 0, 0], [100, 100, 100], 0.5), [50, 50, 50]);
  assertEqual(th.mix([0, 0, 0], [100, 100, 100], 0), [0, 0, 0]);
  assertEqual(th.mix([0, 0, 0], [100, 100, 100], 1), [100, 100, 100]);
});

await t('mix clamps out-of-range factors', () => {
  assertEqual(th.mix([0, 0, 0], [100, 0, 0], -5), [0, 0, 0]);
  assertEqual(th.mix([0, 0, 0], [100, 0, 0], 5), [100, 0, 0]);
});

await t('isDark classifies backgrounds', () => {
  assert(th.isDark([0, 0, 0]), 'black is dark');
  assert(th.isDark([22, 24, 27]), 'ghostty bg is dark');
  assert(!th.isDark([255, 255, 255]), 'white is light');
  assert(!th.isDark([250, 250, 250]), 'ghostty light bg is light');
});

console.log('\n\x1b[1mthemes — Ghostty parsing\x1b[0m');

const GHOSTTY = `
[colors]
background = #16181b
foreground = #cdd2d6
palette = 0=#1e1e1e
palette = 1=#ff0064
palette = 2=#00c864
palette = 3=#ffc800
palette = 4=#508cff
palette = 5=#c864ff
palette = 6=#3cc8dc
palette = 7=#c8cdd2
palette = 8=#646a70
palette = 9=#ff5a96
palette = 10=#5ae696
palette = 11=#ffe15a
palette = 12=#82b4ff
palette = 13=#e196ff
palette = 14=#78e6f0
palette = 15=#f5f8fa
`;

await t('parseGhosttyTheme reads the background and foreground', () => {
  const p = th.parseGhosttyTheme(GHOSTTY);
  assertEqual(p.background[0], 0x16);
  assertEqual(p.foreground[0], 0xcd);
});

await t('parseGhosttyTheme reads all 16 palette slots', () => {
  const p = th.parseGhosttyTheme(GHOSTTY);
  assertEqual(Object.keys(p.palette).length, 16);
  assertEqual(p.palette.red, [255, 0, 100]);
  assertEqual(p.palette.brightWhite, [245, 248, 250]);
  assertEqual(p.palette.black, [30, 30, 30]);
});

await t('parseGhosttyTheme ignores comments and blank lines', () => {
  const p = th.parseGhosttyTheme('# a comment\n\n; another\n' + GHOSTTY);
  assertEqual(Object.keys(p.palette).length, 16);
});

await t('parseGhosttyTheme returns null for an empty file', () => {
  assertEqual(th.parseGhosttyTheme(''), null);
  assertEqual(th.parseGhosttyTheme('nothing here'), null);
});

await t('parseGhosttyTheme returns null for a non-string', () => {
  assertEqual(th.parseGhosttyTheme(null), null);
  assertEqual(th.parseGhosttyTheme(42), null);
});

console.log('\n\x1b[1mthemes — MobaXterm parsing\x1b[0m');

const MOBA = `
[Colors]
Foreground=245,245,245
Background=0,0,0
Color0=12,12,12
Color1=255,0,0
Color2=0,255,0
Color3=255,255,0
Color4=0,0,255
Color5=255,0,255
Color6=0,255,255
Color7=245,245,245
Color8=128,128,128
Color9=255,90,90
Color10=90,255,90
Color11=255,255,90
Color12=90,90,255
Color13=255,90,255
Color14=90,255,255
Color15=255,255,255
`;

await t('parseMobaXtermTheme reads the foreground and background', () => {
  const p = th.parseMobaXtermTheme(MOBA);
  assertEqual(p.foreground, [245, 245, 245]);
  assertEqual(p.background, [0, 0, 0]);
});

await t('parseMobaXtermTheme reads all 16 colour slots', () => {
  const p = th.parseMobaXtermTheme(MOBA);
  assertEqual(Object.keys(p.palette).length, 16);
  assertEqual(p.palette.red, [255, 0, 0]);
  assertEqual(p.palette.brightCyan, [90, 255, 255]);
});

await t('parseMobaXtermTheme returns null for an empty file', () => {
  assertEqual(th.parseMobaXtermTheme(''), null);
});

await t('parsePalette auto-detects the Ghostty flavour', () => {
  const p = th.parsePalette(GHOSTTY);
  assertEqual(Object.keys(p.palette).length, 16);
  assertEqual(p.palette.red, [255, 0, 100]);
});

await t('parsePalette auto-detects the MobaXterm flavour', () => {
  const p = th.parsePalette(MOBA);
  assertEqual(Object.keys(p.palette).length, 16);
  assertEqual(p.palette.red, [255, 0, 0]);
});

await t('parsePalette honours an explicit flavour', () => {
  // A mismatched flavour yields an EMPTY palette, not null — the caller
  // asked for that flavour and the file simply had nothing in it.
  assertEqual(Object.keys(th.parsePalette(MOBA, 'ghostty').palette).length, 0);
  assertEqual(Object.keys(th.parsePalette(GHOSTTY, 'mobaxtrem').palette).length, 0);
});

console.log('\n\x1b[1mthemes — scheme derivation\x1b[0m');

await t('buildScheme produces every base token', () => {
  const s = th.buildScheme(th.BASE_DARK, {});
  for (const tok of th.TOKENS) {
    assert(s[tok] !== undefined, `missing token: ${tok}`);
  }
});

await t('buildScheme never leaves an undefined colour', () => {
  const s = th.buildScheme(th.BASE_DARK, {});
  for (const [k, v] of Object.entries(s)) {
    assert(typeof v === 'string', `${k} is not a string`);
    assert(!v.includes('undefined'), `${k} contains "undefined"`);
  }
});

await t('buildScheme applies the palette background', () => {
  const s = th.buildScheme(th.BASE_DARK, {}, { background: [10, 20, 30] });
  assertEqual(s.background, 'rgb(10,20,30)');
});

await t('buildScheme raises contrast against a dark background', () => {
  const bg = [10, 10, 12];
  const s = th.buildScheme(th.BASE_DARK, {
    red: [200, 0, 0],
    green: [0, 200, 0],
  }, { background: bg });
  // A saturated red has low luminance no matter what — what matters is
  // that it is FURTHER from the background than the raw palette colour.
  const rawErr = Math.abs(th.luminance([200, 0, 0]) - th.luminance(bg));
  const outErr = Math.abs(th.luminance(th.parseRgb(s.error)) - th.luminance(bg));
  assert(outErr > rawErr, `error should contrast more, got ${s.error}`);
  const rawOk = Math.abs(th.luminance([0, 200, 0]) - th.luminance(bg));
  const outOk = Math.abs(th.luminance(th.parseRgb(s.success)) - th.luminance(bg));
  assert(outOk > rawOk, `success should contrast more, got ${s.success}`);
});

await t('buildScheme raises contrast against a light background', () => {
  const bg = [250, 250, 250];
  const s = th.buildScheme(
    th.BASE_LIGHT,
    { red: [255, 0, 0], green: [0, 255, 0] },
    { background: bg }
  );
  // On a light background the hue must move AWAY from the background,
  // i.e. darker than the raw palette colour.
  const rawErr = Math.abs(th.luminance([255, 0, 0]) - th.luminance(bg));
  const outErr = Math.abs(th.luminance(th.parseRgb(s.error)) - th.luminance(bg));
  assert(outErr > rawErr, `error should contrast more, got ${s.error}`);
  const rawOk = Math.abs(th.luminance([0, 255, 0]) - th.luminance(bg));
  const outOk = Math.abs(th.luminance(th.parseRgb(s.success)) - th.luminance(bg));
  assert(outOk > rawOk, `success should contrast more, got ${s.success}`);
});

await t('buildScheme derives a readable surface and panel', () => {
  const s = th.buildScheme(th.BASE_DARK, {}, { background: [0, 0, 0] });
  const bg = th.parseRgb(s.background);
  const surf = th.parseRgb(s.surface);
  const panel = th.parseRgb(s.panel);
  assert(surf[0] > bg[0], 'surface must be lighter than the background');
  assert(panel[0] > surf[0], 'panel must be lighter than the surface');
});

console.log('\n\x1b[1mthemes — presets\x1b[0m');

await t('listPresets returns the built-in preset names', () => {
  const names = th.listPresets();
  assert(names.length >= 5, `expected at least 5 presets, got ${names.length}`);
  assert(names.includes('pp-ghostty-dark'), 'ghostty dark');
  assert(names.includes('pp-mobaxtrem-light'), 'mobaxtrem light');
});

await t('every preset name is prefixed pp-', () => {
  for (const n of th.listPresets()) {
    assert(n.startsWith('pp-'), `${n} must be namespaced with pp-`);
  }
});

await t('isPresetName recognises a preset and rejects an upstream name', () => {
  assert(th.isPresetName('pp-ghostty-dark'));
  assert(!th.isPresetName('dark'));
  assert(!th.isPresetName(null));
});

await t('schemeForPreset produces a complete scheme', () => {
  for (const n of th.listPresets()) {
    const s = th.schemeForPreset(n);
    assert(s, `${n} produced no scheme`);
    for (const tok of th.TOKENS) {
      assert(s[tok] !== undefined, `${n} is missing ${tok}`);
    }
  }
});

await t('schemeForPreset returns null for an unknown preset', () => {
  assertEqual(th.schemeForPreset('pp-nope'), null);
  assertEqual(th.schemeForPreset(null), null);
});

await t('a light preset uses a light background', () => {
  const s = th.schemeForPreset('pp-ghostty-light');
  assert(!th.isDark(th.parseRgb(s.background)), 'must be a light background');
});

await t('a dark preset uses a dark background', () => {
  const s = th.schemeForPreset('pp-ghostty-dark');
  assert(th.isDark(th.parseRgb(s.background)), 'must be a dark background');
});

console.log('\n\x1b[1mthemes — categories\x1b[0m');

await t('categoryFor maps the well-known tokens', () => {
  assertEqual(th.categoryFor('error'), 'error');
  assertEqual(th.categoryFor('success'), 'success');
  assertEqual(th.categoryFor('warning'), 'warning');
  assertEqual(th.categoryFor('diffAdded'), 'diff');
  assertEqual(th.categoryFor('red_FOR_SUBAGENTS_ONLY'), 'agent');
});

await t('categoryFor returns null for an unknown token', () => {
  assertEqual(th.categoryFor('nope'), null);
  assertEqual(th.categoryFor(null), null);
});

await t('every category has a token that maps back to it', () => {
  for (const [cat, tok] of Object.entries(th.CATEGORY_TOKENS)) {
    assertEqual(th.categoryFor(tok), cat, `${tok} should map to ${cat}`);
  }
});

console.log('\n\x1b[1mthemes — daltonize\x1b[0m');

await t('daltonize changes the colour', () => {
  const out = th.daltonize([255, 0, 0], 'deuteranopia');
  assert(out[0] !== 255 || out[1] !== 0 || out[2] !== 0, 'must change');
});

await t('daltonize keeps channels in range', () => {
  for (const c of [
    [0, 0, 0],
    [255, 255, 255],
    [255, 0, 0],
    [0, 255, 0],
    [12, 34, 56],
  ]) {
    const out = th.daltonize(c, 'protanopia');
    for (const v of out) {
      assert(v >= 0 && v <= 255, `channel out of range: ${v}`);
    }
  }
});

await t('daltonizeScheme transforms every rgb token', () => {
  const s = th.schemeForPreset('pp-ghostty-dark');
  const d = th.daltonizeScheme(s, 'deuteranopia');
  assertEqual(Object.keys(d).length, Object.keys(s).length);
  assert(d.error !== s.error, 'the error colour must change');
});

await t('daltonizeScheme leaves non-rgb tokens alone', () => {
  const d = th.daltonizeScheme({ x: 'ansi:red' }, 'deuteranopia');
  assertEqual(d.x, 'ansi:red');
});

console.log('\n\x1b[1mthemes — the bundle patch\x1b[0m');

await t('the patch declares a marker', () => {
  assert(THEME_PATCH.marker.startsWith('puku_powerpack_theme_presets'));
});

await t('the patch applies when both anchors are present', () => {
  const res = THEME_PATCH.apply(syntheticBundle());
  assert(res, 'patch should have applied');
  assert(res.src.includes(THEME_PATCH.marker), 'marker must be present');
});

await t('the patch throws AnchorError when the list anchor is missing', () => {
  let threw = null;
  try {
    THEME_PATCH.apply(`${ANCHORS.lookup}case"light":return eRs;default:return oRs}}\n`);
  } catch (e) {
    threw = e;
  }
  assert(threw, 'expected an AnchorError');
  assertEqual(threw.name, 'AnchorError');
});

await t('the patch throws AnchorError when the lookup anchor is missing', () => {
  let threw = null;
  try {
    THEME_PATCH.apply(
      `var wbt,xFe;\n${ANCHORS.list};\n${ANCHORS.picker},{label:"x",value:"x"}];\n`
    );
  } catch (e) {
    threw = e;
  }
  assert(threw, 'expected an AnchorError');
  assertEqual(threw.name, 'AnchorError');
});

await t('the patch throws AnchorError when the picker anchor is missing', () => {
  let threw = null;
  try {
    THEME_PATCH.apply(
      `var wbt,xFe;\n${ANCHORS.list};\n${ANCHORS.lookup}case"light":return eRs;default:return oRs}}\n`
    );
  } catch (e) {
    threw = e;
  }
  assert(threw, 'expected an AnchorError');
  assertEqual(threw.name, 'AnchorError');
});

await t('the patch throws AnchorError on a duplicated anchor', () => {
  let threw = null;
  try {
    THEME_PATCH.apply(syntheticBundle() + syntheticBundle());
  } catch (e) {
    threw = e;
  }
  assert(threw, 'expected an AnchorError');
  assertEqual(threw.name, 'AnchorError');
});

await t('the patch is idempotent', () => {
  const first = THEME_PATCH.apply(syntheticBundle());
  assert(first, 'first apply should work');
  assertEqual(THEME_PATCH.apply(first.src), null, 'second apply must be a no-op');
});

await t('the injected code does NOT use require (the bundle is ESM)', () => {
  const res = THEME_PATCH.apply(syntheticBundle());
  assert(!/require\s*\(/.test(res.src), 'the bundle has no require');
});

await t('the injected code registers the preset names in the theme list', () => {
  const res = THEME_PATCH.apply(syntheticBundle());
  assert(
    res.src.includes('.concat(pukuPowerpackThemePresets().names)'),
    'the preset names must be appended to wbt'
  );
});

await t('the injected code makes the presets SELECTABLE in the picker', () => {
  const res = THEME_PATCH.apply(syntheticBundle());
  assert(
    res.src.includes('...pukuPowerpackThemePresets().options'),
    'the picker options must include the presets'
  );
});

await t('the injected picker options carry a label and a value', () => {
  const res = THEME_PATCH.apply(syntheticBundle());
  const m = res.src.match(/options:(\[.*?\])/);
  assert(m, 'could not find the injected options array');
  const opts = JSON.parse(m[1]);
  assertEqual(opts.length, th.listPresets().length);
  for (const o of opts) {
    assert(typeof o.label === 'string' && o.label.length > 0, 'needs a label');
    assert(typeof o.value === 'string', 'needs a value');
    assert(o.value.startsWith('pp-'), `value must be namespaced: ${o.value}`);
  }
});

await t('the injected code resolves a pp- preset in the scheme lookup', () => {
  const res = THEME_PATCH.apply(syntheticBundle());
  assert(
    res.src.includes('e.indexOf("pp-")===0'),
    'the lookup must branch on the pp- prefix'
  );
});

await t('the injected lookup falls back to the upstream switch', () => {
  const res = THEME_PATCH.apply(syntheticBundle());
  assert(
    res.src.includes('case"light":return eRs;'),
    'the upstream switch must remain intact'
  );
});

await t('the injected code is wrapped in try/catch', () => {
  const res = THEME_PATCH.apply(syntheticBundle());
  assert(res.src.includes('catch(err){}'), 'a broken preset must not crash');
});

await t('the patched bundle still parses', () => {
  const res = THEME_PATCH.apply(syntheticBundle());
  const out = path.join(TMP, 'synthetic.mjs');
  fs.writeFileSync(out, res.src, 'utf8');
  const check = spawnSync(process.execPath, ['--check', out], { encoding: 'utf8' });
  assertEqual(check.status, 0, `node --check failed:\n${check.stderr}`);
});

await t('the injected helper produces the same preset names as the library', () => {
  const res = THEME_PATCH.apply(syntheticBundle());
  // The names live in the patch source as a JSON array.
  const m = res.src.match(/names:(\[.*?\])/);
  assert(m, 'could not find the injected names array');
  const injected = JSON.parse(m[1]);
  assertEqual(
    injected.join(','),
    th.listPresets().join(','),
    'the bundle and the library must agree on the preset names'
  );
});

console.log('\n\x1b[1mthemes — live bundle smoke test\x1b[0m');

await t('the patched live bundle still launches', () => {
  const bundle = path.join(
    process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
    'npm',
    'node_modules',
    '@puku',
    'puku-cli',
    'dist',
    'cli.mjs'
  );
  if (!fs.existsSync(bundle)) {
    console.log('      \x1b[90m(no installed bundle; skipped)\x1b[0m');
    return;
  }
  const src = fs.readFileSync(bundle, 'utf8');
  if (!src.includes(THEME_PATCH.marker)) {
    console.log('      \x1b[90m(bundle not patched; skipped)\x1b[0m');
    return;
  }
  const copy = path.join(path.dirname(bundle), 'cli.mjs.pp-smoke.mjs');
  fs.copyFileSync(bundle, copy);
  try {
    const res = spawnSync(process.execPath, [copy, '--version'], {
      encoding: 'utf8',
      timeout: 30000,
    });
    assertEqual(res.status, 0, `bundle failed to launch:\n${res.stderr}`);
  } finally {
    try {
      fs.unlinkSync(copy);
    } catch {}
  }
});

// ---------------------------------------------------------------- report

console.log(`\n${passed} passed, ${failed} failed\n`);
if (failed) {
  for (const f of failures) {
    console.log(`\x1b[31m✗\x1b[0m ${f.name}`);
    console.log(f.err.stack);
  }
  process.exit(1);
}
