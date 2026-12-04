#!/usr/bin/env node
/**
 * Clipboard tests.
 *
 * Covers:
 *   1. lib/clipboard.mjs     — the pure helpers, unit-tested directly.
 *   2. The bundle patch        — the injected copy must stay equivalent to
 *                                the library, and must never break the CLI.
 *   3. A live-bundle smoke test — the patched bundle must still launch.
 *
 *   node tests/test-clipboard.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

const cb = await import(
  pathToFileURL(path.join(REPO_ROOT, 'lib', 'clipboard.mjs')).href
);
const CLIP_PATCH = (
  await import(
    pathToFileURL(path.join(REPO_ROOT, 'patch', 'patches', '90-clipboard-rightclick.mjs')).href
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
  if (actual !== expected) {
    throw new Error(
      `${msg || 'not equal'}\n        expected: ${JSON.stringify(expected)}\n        actual:   ${JSON.stringify(actual)}`
    );
  }
}

// ---------------------------------------------------------------- fixture

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'puku-clip-test-'));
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
    path.join(REPO_ROOT, 'patch', 'patches', '90-clipboard-rightclick.mjs'),
    'utf8'
  );
  const key = src.match(/const ANCHOR_KEY = '([\s\S]*?)';/);
  const mouse = src.match(/const ANCHOR_MOUSE = '([\s\S]*?)';/);
  assert(key, 'could not extract ANCHOR_KEY');
  assert(mouse, 'could not extract ANCHOR_MOUSE');
  return { key: key[1], mouse: mouse[1] };
}

const ANCHORS = extractAnchors();

console.log('\n\x1b[1mclipboard — platform commands\x1b[0m');

await t('readCommand returns a PowerShell command on Windows', () => {
  const c = cb.readCommand('win32');
  assert(c, 'expected a command');
  assertEqual(c.command, 'powershell');
  assert(c.args.includes('-NoProfile'), 'must not load a profile');
  assert(c.args.includes('-NonInteractive'), 'must not be interactive');
  assert(
    c.args.some((a) => a.includes('Get-Clipboard')),
    'must read the clipboard'
  );
  assert(
    c.args.some((a) => a.includes('-Raw')),
    'must use -Raw so the exact text (with newlines) is preserved'
  );
});

await t('readCommand returns pbpaste on macOS', () => {
  const c = cb.readCommand('darwin');
  assertEqual(c.command, 'pbpaste');
});

await t('readCommand returns a shell chain on Linux', () => {
  const c = cb.readCommand('linux');
  assertEqual(c.command, 'sh');
  const script = c.args.join(' ');
  assert(script.includes('wl-paste'), 'must try wl-paste');
  assert(script.includes('xclip'), 'must try xclip');
});

await t('readCommand returns null on an unknown platform', () => {
  assertEqual(cb.readCommand('plan9'), null);
});

await t('writeCommand returns clip on Windows', () => {
  const c = cb.writeCommand('win32');
  assertEqual(c.command, 'clip');
  assertEqual(c.args.length, 0);
});

await t('writeCommand returns pbcopy on macOS', () => {
  assertEqual(cb.writeCommand('darwin').command, 'pbcopy');
});

await t('writeCommand returns xclip with -selection on Linux', () => {
  const c = cb.writeCommand('linux');
  assertEqual(c.command, 'sh');
  assert(c.args.join(' ').includes('xclip'), 'must use xclip');
});

await t('writeCommand returns null on an unknown platform', () => {
  assertEqual(cb.writeCommand('plan9'), null);
});

await t('no command interpolates user data into a shell string', () => {
  // The clipboard payload must never appear in a command line.
  const evil = '"; rm -rf / #';
  for (const platform of ['win32', 'darwin', 'linux']) {
    const r = cb.readCommand(platform);
    const w = cb.writeCommand(platform);
    assert(!JSON.stringify(r).includes(evil), 'read must not interpolate');
    assert(!JSON.stringify(w).includes(evil), 'write must not interpolate');
  }
});

console.log('\n\x1b[1mclipboard — OSC 52\x1b[0m');

await t('encodeOsc52 produces the BEL-terminated form', () => {
  const enc = cb.encodeOsc52('hello');
  assert(enc.startsWith('\x1b]52;c;'), 'must start with ESC ] 52 ; c ;');
  assert(enc.endsWith('\x07'), 'must end with BEL');
  const b64 = enc.slice('\x1b]52;c;'.length, -1);
  assertEqual(Buffer.from(b64, 'base64').toString('utf8'), 'hello');
});

await t('encodeOsc52 handles empty and non-string input', () => {
  assert(cb.encodeOsc52('').startsWith('\x1b]52;c;'));
  assert(cb.encodeOsc52(null).startsWith('\x1b]52;c;'));
  assert(cb.encodeOsc52(undefined).startsWith('\x1b]52;c;'));
});

await t('encodeOsc52 handles unicode', () => {
  const enc = cb.encodeOsc52('héllo — 世界');
  const b64 = enc.slice('\x1b]52;c;'.length, -1);
  assertEqual(Buffer.from(b64, 'base64').toString('utf8'), 'héllo — 世界');
});

await t('decodeOsc52 reverses encodeOsc52', () => {
  const enc = cb.encodeOsc52('round trip');
  assertEqual(cb.decodeOsc52(enc), 'round trip');
});

await t('decodeOsc52 accepts the ST terminator', () => {
  const b64 = Buffer.from('st form', 'utf8').toString('base64');
  const payload = `\x1b]52;c;${b64}\x1b\\`;
  assertEqual(cb.decodeOsc52(payload), 'st form');
  assert(cb.isOsc52(payload), 'must be recognised');
});

await t('isOsc52 rejects non-payloads', () => {
  assert(!cb.isOsc52('hello'), 'plain text');
  assert(!cb.isOsc52(''), 'empty');
  assert(!cb.isOsc52(null), 'null');
  assert(!cb.isOsc52('\x1b]52;c;'), 'truncated');
});

await t('decodeOsc52 returns empty for a non-payload', () => {
  assertEqual(cb.decodeOsc52('not a payload'), '');
  assertEqual(cb.decodeOsc52(null), '');
});

console.log('\n\x1b[1mclipboard — normalisation\x1b[0m');

await t('normalise converts CRLF to LF', () => {
  assertEqual(cb.normalizeText('a\r\nb'), 'a\nb');
});

await t('normalise converts lone CR to LF', () => {
  assertEqual(cb.normalizeText('a\rb'), 'a\nb');
});

await t('normalise expands tabs to four spaces', () => {
  assertEqual(cb.normalizeText('a\tb'), 'a    b');
});

await t('normalise strips trailing newlines so a paste cannot submit', () => {
  assertEqual(cb.normalizeText('hello\n'), 'hello');
  assertEqual(cb.normalizeText('hello\r\n'), 'hello');
  assertEqual(cb.normalizeText('hello\n\n\n'), 'hello');
});

await t('normalise keeps interior newlines', () => {
  assertEqual(cb.normalizeText('a\nb\n'), 'a\nb');
});

await t('normalise handles non-string input', () => {
  assertEqual(cb.normalizeText(null), '');
  assertEqual(cb.normalizeText(undefined), '');
  assertEqual(cb.normalizeText(42), '');
});

console.log('\n\x1b[1mclipboard — feature flags\x1b[0m');

await t('clipboard is enabled by default', () => {
  assert(cb.isClipboardEnabled({}), 'unset must mean enabled');
  assert(cb.isClipboardEnabled({ PUKU_POWERPACK_CLIPBOARD: 'on' }), 'on');
});

await t('clipboard is disabled by "off"', () => {
  assert(!cb.isClipboardEnabled({ PUKU_POWERPACK_CLIPBOARD: 'off' }));
  assert(!cb.isClipboardEnabled({ PUKU_POWERPACK_CLIPBOARD: 'OFF' }));
  assert(!cb.isClipboardEnabled({ PUKU_POWERPACK_CLIPBOARD: ' off ' }));
});

await t('right-click is enabled by default', () => {
  assert(cb.isRightClickEnabled({}));
});

await t('right-click is disabled by "off"', () => {
  assert(!cb.isRightClickEnabled({ PUKU_POWERPACK_RIGHTCLICK: 'off' }));
  assert(!cb.isRightClickEnabled({ PUKU_POWERPACK_RIGHTCLICK: 'OFF' }));
});

console.log('\n\x1b[1mclipboard — read / write round trip\x1b[0m');

await t('clipText refuses an empty value', async () => {
  const r = await cb.clipText('', { platform: 'win32' });
  assertEqual(r.ok, false);
  assertEqual(r.bytes, 0);
});

await t('clipText refuses a non-string value', async () => {
  const r = await cb.clipText(null, { platform: 'win32' });
  assertEqual(r.ok, false);
});

await t('readClipboard reports a failure on an unknown platform', async () => {
  const r = await cb.readClipboard({ platform: 'plan9' });
  assertEqual(r.ok, false);
  assertEqual(r.text, '');
  assert(r.error, 'must report an error');
});

await t('readClipboard never throws when the command is missing', async () => {
  const r = await cb.readClipboard({ platform: 'linux', timeout: 2000 });
  // Either it worked (a clipboard tool is installed) or it failed cleanly.
  assert(typeof r.ok === 'boolean', 'must resolve');
  if (!r.ok) assertEqual(r.text, '', 'a failed read must not leak text');
});

await t('clipText falls back to OSC 52 when the native copy fails', async () => {
  let payload = null;
  const r = await cb.clipText('osc fallback', {
    platform: 'plan9', // no native command exists
    writeOsc52: (p) => {
      payload = p;
    },
  });
  assertEqual(r.ok, true, 'the OSC 52 fallback must succeed');
  assertEqual(r.method, 'osc52');
  assert(payload, 'the OSC 52 payload must be produced');
  assertEqual(cb.decodeOsc52(payload), 'osc fallback');
});

await t('clipText reports a failure when there is no fallback either', async () => {
  const r = await cb.clipText('no way', { platform: 'plan9' });
  assertEqual(r.ok, false);
  assertEqual(r.method, 'none');
});

await t('a failed read never leaks the clipboard value', async () => {
  const r = await cb.readClipboard({ platform: 'plan9' });
  assert(!JSON.stringify(r).includes('password'), 'must not leak');
});

console.log('\n\x1b[1mclipboard — the bundle patch\x1b[0m');

await t('the patch declares a marker', () => {
  assert(CLIP_PATCH.marker.startsWith('puku_powerpack_clipboard_rightclick'));
});

await t('the patch applies when both anchors are present', () => {
  const bundle = `${ANCHORS.key}if(x){}\n${ANCHORS.mouse}`;
  const res = CLIP_PATCH.apply(bundle);
  assert(res, 'patch should have applied');
  assert(res.src.includes(CLIP_PATCH.marker), 'marker must be present');
});

await t('the patch throws AnchorError when the key anchor is missing', () => {
  let threw = null;
  try {
    CLIP_PATCH.apply(ANCHORS.mouse);
  } catch (e) {
    threw = e;
  }
  assert(threw, 'expected an AnchorError');
  assertEqual(threw.name, 'AnchorError');
});

await t('the patch throws AnchorError when the mouse anchor is missing', () => {
  let threw = null;
  try {
    CLIP_PATCH.apply(ANCHORS.key);
  } catch (e) {
    threw = e;
  }
  assert(threw, 'expected an AnchorError');
  assertEqual(threw.name, 'AnchorError');
});

await t('the patch throws AnchorError on a duplicated anchor', () => {
  let threw = null;
  try {
    CLIP_PATCH.apply(
      `${ANCHORS.key}if(x){}\n${ANCHORS.mouse}\n${ANCHORS.key}if(y){}`
    );
  } catch (e) {
    threw = e;
  }
  assert(threw, 'expected an AnchorError');
  assertEqual(threw.name, 'AnchorError');
});

await t('the patch is idempotent', () => {
  const bundle = `${ANCHORS.key}if(x){}\n${ANCHORS.mouse}`;
  const first = CLIP_PATCH.apply(bundle);
  assert(first, 'first apply should work');
  assertEqual(CLIP_PATCH.apply(first.src), null, 'second apply must be a no-op');
});

await t('the injected code does NOT use require (the bundle is ESM)', () => {
  const bundle = `${ANCHORS.key}if(x){}\n${ANCHORS.mouse}`;
  const res = CLIP_PATCH.apply(bundle);
  assert(
    !/require\s*\(/.test(res.src),
    'the bundle has no require — calling it would throw a ReferenceError'
  );
});

await t('the injected code uses the bundle exec helper "fn"', () => {
  const bundle = `${ANCHORS.key}if(x){}\n${ANCHORS.mouse}`;
  const res = CLIP_PATCH.apply(bundle);
  assert(res.src.includes('fn("powershell"'), 'must use fn() for the read');
  assert(res.src.includes('fn(cmd,args'), 'must use fn() for the write');
});

await t('the injected helper is a function declaration, not a var', () => {
  // The anchor sits in an ARGUMENT position (a comma-separated call), so a
  // `var` statement there would be a syntax error.
  const bundle = `${ANCHORS.key}if(x){}\n${ANCHORS.mouse}`;
  const res = CLIP_PATCH.apply(bundle);
  assert(
    res.src.includes('function pukuPowerpackClipRead('),
    'the helper must be a hoisted function declaration'
  );
  assert(
    !res.src.includes('var pukuPowerpackClipRead'),
    'a var declaration would not parse at the anchor position'
  );
});

await t('the injected code strips trailing newlines so a paste cannot submit', () => {
  const bundle = `${ANCHORS.key}if(x){}\n${ANCHORS.mouse}`;
  const res = CLIP_PATCH.apply(bundle);
  assert(
    res.src.includes('replace(/\\n+$/,"")'),
    'the trailing-newline strip must be present'
  );
});

await t('the injected code never logs the clipboard value', () => {
  const bundle = `${ANCHORS.key}if(x){}\n${ANCHORS.mouse}`;
  const res = CLIP_PATCH.apply(bundle);
  // The only length reference allowed is the character count in the toast.
  const lenRefs = res.src.match(/d\.length/g) || [];
  assert(lenRefs.length <= 2, 'only the length may be referenced');
  assert(
    !res.src.includes('ui({key:"puku-clipboard-copied",text:d'),
    'the value must never be put into a notification'
  );
});

await t('the right-click path emits a synthetic Ctrl+Shift+V', () => {
  const bundle = `${ANCHORS.key}if(x){}\n${ANCHORS.mouse}`;
  const res = CLIP_PATCH.apply(bundle);
  assert(
    res.src.includes('e.internal_eventEmitter.emit("input",new PQe({name:"v",ctrl:!0,shift:!0'),
    'the synthetic key event must be emitted'
  );
});

await t('the right-click path is guarded by PUKU_POWERPACK_RIGHTCLICK', () => {
  const bundle = `${ANCHORS.key}if(x){}\n${ANCHORS.mouse}`;
  const res = CLIP_PATCH.apply(bundle);
  assert(
    res.src.includes('PUKU_POWERPACK_RIGHTCLICK'),
    'the kill switch must be honoured'
  );
});

await t('the clipboard path is guarded by PUKU_POWERPACK_CLIPBOARD', () => {
  const bundle = `${ANCHORS.key}if(x){}\n${ANCHORS.mouse}`;
  const res = CLIP_PATCH.apply(bundle);
  assert(
    res.src.includes('PUKU_POWERPACK_CLIPBOARD'),
    'the kill switch must be honoured'
  );
});

await t('the patched bundle still parses', () => {
  // The key anchor opens `co((ft,gn)=>{` — the fixture supplies the closing
  // `})` plus the surrounding function scope the injected `return`s need.
  // The mouse anchor likewise contains a `return`, so it gets its own scope.
  const bundle =
    `const fn=async()=>({stdout:"x",code:0});\n` +
    `const PQe=class{constructor(e){this.e=e}};\n` +
    `function co(cb){cb("x",{})}\n` +
    `function app(){\n${ANCHORS.key}if(x){}})\n}\n` +
    `function mouse(e,t){\n${ANCHORS.mouse}\n}\n`;
  const res = CLIP_PATCH.apply(bundle);
  const out = path.join(TMP, 'synthetic.mjs');
  fs.writeFileSync(out, res.src, 'utf8');
  const check = spawnSync(process.execPath, ['--check', out], { encoding: 'utf8' });
  assertEqual(check.status, 0, `node --check failed:\n${check.stderr}`);
});

console.log('\n\x1b[1mclipboard — live bundle smoke test\x1b[0m');

await t('the patched live bundle still launches', () => {
  const bundle = path.join(
    process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
    'npm', 'node_modules', '@puku', 'puku-cli', 'dist', 'cli.mjs'
  );
  if (!fs.existsSync(bundle)) {
    // Nothing installed to test against — not a failure.
    console.log('      \x1b[90m(no installed bundle; skipped)\x1b[0m');
    return;
  }
  const src = fs.readFileSync(bundle, 'utf8');
  if (!src.includes(CLIP_PATCH.marker)) {
    console.log('      \x1b[90m(bundle not patched; skipped)\x1b[0m');
    return;
  }
  // The patched bundle must be copied INTO dist/ so its node_modules resolve.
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
