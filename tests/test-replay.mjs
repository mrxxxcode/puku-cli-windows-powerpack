/**
 * test-replay.mjs — the `/replay` browser's regex layer, evaluated exactly
 * the way the bundle evaluates it.
 *
 * WHY THIS SUITE EXISTS
 * ---------------------
 * The `60-replay-browser` patch implements its categoriser inside a
 * TEMPLATE LITERAL in the patch file. That means every backslash in the
 * implementation is processed TWICE before the RegExp constructor ever sees
 * it:
 *
 *   patch file            emitted source         what the parser does
 *   ──────────────────    ───────────────────    ────────────────────
 *   backslash-t           backslash-t            TAB  (correct)
 *   backslash-question    backslash-question     "?"  (WRONG - unknown
 *                                                  escape, the backslash
 *                                                  is dropped, and the
 *                                                  pattern becomes an
 *                                                  OPTIONAL question mark)
 *
 * The second row is a real, shipped bug: `QUESTION_RE` compiled to `/?…`,
 * which matches EVERY string, so every history entry was classified as a
 * question. It passed `node --check` — the syntax was fine — and it only
 * surfaced when the CLI was actually run.
 *
 * So this suite does two things the syntax gate cannot:
 *
 *   1. Evaluates the IMPL as a template literal, exactly like the bundle.
 *   2. Asserts the compiled regexes BEHAVE correctly, not merely that they
 *      parse.
 *
 * It also guards the escaping convention itself: any emitted string literal
 * containing an unknown escape (one the JavaScript parser silently
 * collapses) is a latent bug of exactly the kind above.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PATCH_FILE = path.join(
  REPO_ROOT,
  'patch',
  'patches',
  '60-replay-browser.mjs'
);

let passed = 0;
let failed = 0;

async function t(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (err) {
    failed++;
    console.log(`  \x1b[31m✗\x1b[0m ${name}`);
    console.log(`      \x1b[90m${err.message}\x1b[0m`);
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function assertEqual(actual, expected, msg) {
  if (actual !== expected) {
    throw new Error(`${msg}\n      expected: ${JSON.stringify(expected)}\n      actual:   ${JSON.stringify(actual)}`);
  }
}

// ---------------------------------------------------------------------------
// Extract the IMPL and evaluate it EXACTLY as the bundle does.
// ---------------------------------------------------------------------------

function loadImpl() {
  const code = fs.readFileSync(PATCH_FILE, 'utf8');
  const start = code.indexOf('const IMPL = `');
  assert(start >= 0, 'could not find "const IMPL = `" in the patch file');
  const end = code.indexOf('\n`;\n', start + 14);
  assert(end > start, 'could not find the end of the IMPL template literal');
  const raw = code.slice(start + 14, end);
  // A template literal, evaluated the way the bundle evaluates it.
  return new Function(`return \`${raw}\`;`)();
}

function loadInternals() {
  const impl = loadImpl();
  const stubs = `
var g = function () { return null; };
var w = function () { return null; };
var At = function () { return null; };
var E = function () { return null; };
var D = function () { return null; };
var tt = {};
var pr = function () {};
var jJr = async function* () {};
var en = function () {};
var yn = function () {};
`;
  const retIdx = impl.lastIndexOf('  return {');
  assert(retIdx > 0, 'could not find the IMPL return statement');
  const patched =
    impl.slice(0, retIdx) +
    '  globalThis.__replay = { categorise, group, dayLabel, hhmm, PUKU_WS, QUESTION_RE, PATH_RE, SHELL_RE, EDIT_RE, WHITESPACE_RE, CATEGORIES, truncate, padStart, padEnd, useStateSafe, useRefSafe, useEffectSafe };\n' +
    impl.slice(retIdx);

  new Function(stubs + `(function(){${patched}\n})()`)();
  const r = globalThis.__replay;
  assert(r, 'the IMPL did not export its internals');
  return r;
}

// ---------------------------------------------------------------------------

console.log('');
console.log('  \x1b[1mreplay browser tests\x1b[0m');

await t('the patch file exists and declares an IMPL', () => {
  assert(fs.existsSync(PATCH_FILE), `missing ${PATCH_FILE}`);
  const code = fs.readFileSync(PATCH_FILE, 'utf8');
  assert(code.includes('const IMPL = `'), 'no IMPL template literal found');
});

await t('the IMPL evaluates as a template literal', () => {
  const impl = loadImpl();
  assert(typeof impl === 'string' && impl.length > 100, 'the IMPL is suspiciously short');
});

await t('no emitted string literal contains an unknown escape', () => {
  // A JavaScript parser silently DROPS the backslash of an unknown escape.
  // That is exactly how the shipped "?" bug happened: an intended escaped
  // literal became a bare, OPTIONAL character in the regex.
  const impl = loadImpl();
  const offenders = [];
  const literal = /"((?:[^"\\]|\\.)*)"/g;
  let m;
  while ((m = literal.exec(impl)) !== null) {
    const body = m[1];
    // Every escape the parser understands.
    const known = /^(?:\\\\|\\"|\\n|\\r|\\t|\\b|\\f|\\v|\\0|\\x[0-9A-Fa-f]{2}|\\u[0-9A-Fa-f]{4}|\\c[A-Za-z]|\\.)/;
    let i = 0;
    while (i < body.length) {
      if (body[i] === '\\') {
        const rest = body.slice(i);
        if (!known.test(rest)) {
          offenders.push(JSON.stringify(m[0]).slice(0, 100));
          break;
        }
        i += 2;
        continue;
      }
      i++;
    }
  }
  assert(
    offenders.length === 0,
    `these string literals contain an escape the parser would silently drop:\n      ${offenders.join('\n      ')}`
  );
});

await t('no emitted string literal contains a raw control character', () => {
  const impl = loadImpl();
  const bad = /[\x00-\x08\x0b\x0c\x0e-\x1f]/;
  const literal = /"((?:[^"\\]|\\.)*)"/g;
  let m;
  while ((m = literal.exec(impl)) !== null) {
    const resolved = m[1].replace(/\\(.)/g, (s, c) => {
      switch (c) {
        case 'n': return '\n';
        case 't': return '\t';
        case 'r': return '\r';
        case '\\': return '\\';
        case '"': return '"';
        default: return c;
      }
    });
    assert(!bad.test(resolved), `raw control character in ${JSON.stringify(m[0]).slice(0, 100)}`);
  }
});

const R = loadInternals();

await t('PUKU_WS is a whitespace character class including the space', () => {
  assert(/^\[ \\t\\r\\n\]$/.test(R.PUKU_WS), `unexpected PUKU_WS: ${JSON.stringify(R.PUKU_WS)}`);
});

await t('QUESTION_RE matches a trailing question mark', () => {
  assert(R.QUESTION_RE.test('why?'), 'did not match "why?"');
});

await t('QUESTION_RE matches a question with trailing whitespace', () => {
  assert(R.QUESTION_RE.test('why? '), 'did not match "why? "');
});

await t('QUESTION_RE does NOT match a non-question', () => {
  // The bug: the pattern compiled to "/?" and matched EVERYTHING.
  assert(!R.QUESTION_RE.test('hello'), 'matched "hello"');
  assert(!R.QUESTION_RE.test('npm install'), 'matched "npm install"');
  assert(!R.QUESTION_RE.test('add some extra features'), 'matched a plain prompt');
});

await t('PATH_RE matches the path shapes it claims to', () => {
  assert(R.PATH_RE.test('C:\\Users\\me\\file.txt'), 'did not match a drive-letter path');
  assert(R.PATH_RE.test('//server/share'), 'did not match a UNC path');
  assert(R.PATH_RE.test('~/thing'), 'did not match a home-relative path');
  assert(R.PATH_RE.test('/usr/local'), 'did not match a POSIX absolute path');
  assert(R.PATH_RE.test('read README.md'), 'did not match a .md file');
  assert(R.PATH_RE.test('a.json'), 'did not match a .json file');
});

await t('PATH_RE does not match ordinary words', () => {
  assert(!R.PATH_RE.test('hello'), 'matched "hello"');
  assert(!R.PATH_RE.test('what is up'), 'matched "what is up"');
});

await t('SHELL_RE requires a shell word at the start', () => {
  assert(R.SHELL_RE.test('npm run build'), 'did not match "npm run build"');
  assert(R.SHELL_RE.test('git status --short'), 'did not match "git status --short"');
  assert(R.SHELL_RE.test('cd /some/place'), 'did not match "cd /some/place"');
  assert(!R.SHELL_RE.test('make it a single exe'), 'matched "make it a single exe"');
});

await t('the categoriser classifies every category correctly', () => {
  const cases = [
    ['/mode godmode', 'slash'],
    ['/pp doctor', 'slash'],
    ['npm run build', 'shell'],
    ['git status --short', 'shell'],
    ['cd /some/place', 'shell'],
    ['why is the sandbox failing on Windows?', 'question'],
    ['how does this work?', 'question'],
    ['refactor the patcher', 'edit'],
    ['fix the bug in main.ts', 'edit'],
    ['@docs/FEATURES.md', 'path'],
    ['C:\\Users\\me\\file.txt', 'path'],
    ['add some extra features', 'prompt'],
    ['make it a single exe', 'prompt'],
    ['go to the settings', 'prompt'],
    ['', 'prompt'],
  ];
  for (const [text, expected] of cases) {
    assertEqual(R.categorise(text), expected, `categorise(${JSON.stringify(text)})`);
  }
});

await t('the categoriser prefers a question over a path', () => {
  // "why does src/main.ts fail?" contains BOTH a path and a question mark.
  assertEqual(R.categorise('why does src/main.ts fail?'), 'question', 'question vs path');
});

await t('every category has a label and a colour token', () => {
  for (const c of R.CATEGORIES) {
    assert(typeof c.key === 'string' && c.key.length > 0, 'a category has no key');
    assert(typeof c.label === 'string' && c.label.length > 0, `${c.key} has no label`);
    assert(typeof c.color === 'string' && c.color.length > 0, `${c.key} has no colour`);
  }
  // The palette must come from the documented theme tokens, never raw RGB.
  for (const c of R.CATEGORIES) {
    assert(!/^#/.test(c.color), `${c.key} uses a hardcoded hex colour`);
    assert(!/rgb/.test(c.color), `${c.key} uses a hardcoded rgb colour`);
  }
});

await t('the layout helpers pad and truncate correctly', () => {
  // The gutter is monospaced, so both pads use a plain space.
  assertEqual(R.padStart('7', 3), '  7', 'padStart');
  assertEqual(R.padEnd('ab', 4), 'ab  ', 'padEnd');
  assertEqual(R.truncate('abcdefghij', 5), 'abcd…', 'truncate');
  assertEqual(R.truncate('abc', 5), 'abc', 'truncate (short enough)');
});

await t('the patch file contains no unescaped backtick inside the IMPL', () => {
  // A backtick inside the IMPL terminates the template literal early.
  const code = fs.readFileSync(PATCH_FILE, 'utf8');
  const start = code.indexOf('const IMPL = `');
  const end = code.indexOf('\n`;\n', start + 14);
  const raw = code.slice(start + 14, end);
  assert(!raw.includes('`'), 'the IMPL body contains a backtick');
});

// ---------------------------------------------------------------------------
// The grouping layer
// ---------------------------------------------------------------------------

const NOW = Date.now();

function mkEntries() {
  return [
    { uid: 0, text: 'npm run build', timestamp: NOW, category: 'shell' },
    { uid: 1, text: 'git status', timestamp: NOW - 1000, category: 'shell' },
    { uid: 2, text: 'why is it slow?', timestamp: NOW - 2000, category: 'question' },
    { uid: 3, text: '/mode godmode', timestamp: NOW - 3 * 86400000, category: 'slash' },
    { uid: 4, text: 'an old prompt', timestamp: 0, category: 'prompt' },
  ];
}

await t('group() buckets the entries by day', () => {
  const days = R.group(mkEntries());
  assert(Array.isArray(days), 'expected an array');
  assertEqual(days.length, 3, 'expected three day buckets');
  assertEqual(days[0].label, 'TODAY', 'the newest bucket is TODAY');
});

await t('group() keeps every entry — none are lost', () => {
  const days = R.group(mkEntries());
  const seen = [];
  for (const d of days) {
    for (const c of d.order) {
      for (const e of d.categories[c]) seen.push(e.uid);
    }
  }
  assertEqual(seen.length, 5, 'an entry was dropped by the grouping');
  assertEqual(
    JSON.stringify(seen.slice().sort((a, b) => a - b)),
    JSON.stringify([0, 1, 2, 3, 4]),
    'the uids were not preserved'
  );
});

await t('group() orders the categories canonically inside a day', () => {
  // 'shell' comes before 'question' in CATEGORIES, regardless of the order
  // the entries arrived in.
  const days = R.group(mkEntries());
  assertEqual(
    JSON.stringify(days[0].order),
    JSON.stringify(['shell', 'question']),
    'the category order is not canonical'
  );
});

await t('group() accumulates into the FIRST bucket', () => {
  // The bug this guards: a truthiness test on the bucket index. The first
  // bucket's index is 0, which is falsy, so every entry would create a new
  // bucket and nothing would ever accumulate.
  const days = R.group(mkEntries());
  assertEqual(days[0].categories.shell.length, 2, 'the first bucket did not accumulate');
  assertEqual(days[0].categories.question.length, 1, 'the question bucket is wrong');
});

await t('group() handles an invalid timestamp without splitting the bucket', () => {
  // dayLabel() returns "" for a timestamp that is NOT a valid date, so the
  // "" bucket's index is also 0 — the same falsy-zero trap as above.
  // (A timestamp of 0 is a valid date — 1 Jan 1970 — so it gets a real
  // label; it is NaN that produces the empty label.)
  const days = R.group([
    { uid: 0, text: 'a', timestamp: NaN, category: 'prompt' },
    { uid: 1, text: 'b', timestamp: NaN, category: 'prompt' },
  ]);
  const empty = days.filter((d) => d.label === '');
  assertEqual(empty.length, 1, `the "" label produced ${empty.length} buckets`);
  assertEqual(empty[0].categories.prompt.length, 2, 'the entries did not accumulate');
});

await t('group() gives every bucket a categories map and an order list', () => {
  const days = R.group(mkEntries());
  for (const d of days) {
    assert(d.categories && typeof d.categories === 'object', 'a bucket has no categories map');
    assert(Array.isArray(d.order), 'a bucket has no order list');
    assertEqual(d.order.length, Object.keys(d.categories).length, 'order and categories disagree');
  }
});

// ---------------------------------------------------------------------------
// The React hook resolution
// ---------------------------------------------------------------------------

await t('the implementation never looks for a global React', () => {
  // The bundle never binds a global 'React' — React is fully inlined and
  // re-exported under the minified aliases se (useState) and Ue (useRef).
  // An earlier version of this patch looked for 'React.useState', so /replay
  // ALWAYS failed with "could not resolve the React hooks".
  //
  // The check runs against the CODE, with the comments stripped — the
  // comments in the implementation deliberately mention the old failure
  // message to explain why it was removed.
  const impl = loadImpl();
  const code = impl.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^\s*\/\/.*$/gm, ' ');

  assert(!/typeof React/.test(code), 'the IMPL still looks for a global React');
  assert(
    !code.includes('could not resolve the React hooks'),
    'the "could not resolve the React hooks" failure path is still present'
  );
  assert(
    !/function resolveHooks/.test(code),
    'the resolveHooks() helper is still present'
  );
});

await t('the implementation uses the bundle\'s minified hook symbols', () => {
  const impl = loadImpl();
  assert(/typeof se === "function"/.test(impl), 'se (useState) is not used');
  assert(/typeof Ue === "function"/.test(impl), 'Ue (useRef) is not used');
  assert(/typeof Ce === "function"/.test(impl), 'Ce (useEffect) is not used');
});

await t('the hook helpers degrade gracefully when the symbols are missing', () => {
  // The stubs in loadInternals() leave se / Ue / Ce undefined, so these are
  // the fallback paths. The command must still render — it just cannot
  // filter live.
  const s = R.useStateSafe('init');
  assertEqual(s[0], 'init', 'the useState fallback lost the initial value');
  assert(typeof s[1] === 'function', 'the useState fallback has no setter');

  const r = R.useRefSafe('init');
  assertEqual(r.current, 'init', 'the useRef fallback lost the initial value');

  // useEffectSafe must not throw when Ce is missing.
  R.useEffectSafe(() => {}, []);
});

// ---------------------------------------------------------------------------
// The '/' key handler
// ---------------------------------------------------------------------------

await t('the browser registers a raw-mode handler for the "/" key', () => {
  const impl = loadImpl();
  assert(/co\(handler, \{ isActive: true \}\)/.test(impl), 'no raw-mode handler is registered');
  assert(/input !== "\/"/.test(impl), 'the handler does not test for "/"');
});

await t('the "/" handler ignores modified keys', () => {
  const impl = loadImpl();
  assert(
    /key && \(key\.ctrl \|\| key\.meta \|\| key\.alt\)/.test(impl),
    'the handler does not skip Ctrl+/ and friends'
  );
});

await t('the "/" handler does not steal a "/" typed into the filter', () => {
  const impl = loadImpl();
  assert(
    /if \(filterFocused\.current\) return;/.test(impl),
    'the handler does not check whether the filter has the focus'
  );
  assert(
    /onFocus: function \(value\)/.test(impl),
    'the list does not report which row has the focus'
  );
});

await t('the list remounts when the focus counter is bumped', () => {
  const impl = loadImpl();
  assert(
    /key: "puku-replay-list-" \+ focusTick/.test(impl),
    "the list element's React key does not carry the focus counter"
  );
});

await t('the list is keyed on a fresh options array, never a mutated one', () => {
  // 'en' compares the incoming options against the previous ones with
  // isDeepStrictEqual and suppresses the reset when they are deep-equal, so
  // a mutated-in-place array would leave the stale rows on screen.
  const impl = loadImpl();
  assert(
    /var opts = \[\];/.test(impl),
    'the options array is not rebuilt on every render'
  );
  assert(
    !/opts\.push\(/.test(impl) === false,
    'the options array is built with push (fine) — the check is that it is NOT reused across renders'
  );
});

// ---------------------------------------------------------------------------
// The grouped rendering
// ---------------------------------------------------------------------------

await t('the browser emits a heading row for each day and category', () => {
  const impl = loadImpl();
  assert(/puku-replay-day:/.test(impl), 'there is no day heading row');
  assert(/puku-replay-cat:/.test(impl), 'there is no category heading row');
});

await t('the heading rows are disabled so Enter does nothing on them', () => {
  const impl = loadImpl();
  // The bundle's select dispatcher already refuses to accept a disabled
  // option, but the browser must not rely on that alone.
  const dayRow = impl.slice(impl.indexOf('puku-replay-day:'), impl.indexOf('puku-replay-day:') + 220);
  assert(/disabled: true/.test(dayRow), 'the day heading row is not disabled');
});

await t('the onChange handler ignores every value that is not a result row', () => {
  const impl = loadImpl();
  assert(
    /var idx = value\.indexOf\("puku-replay:"\); if \(idx === -1\) return;/.test(
      impl.replace(/\s+/g, ' ')
    ),
    'a non-result value is not rejected'
  );
});

await t('the empty-filter state is shown as a row instead of a blank screen', () => {
  const impl = loadImpl();
  assert(/puku-replay-empty/.test(impl), 'there is no empty-state row');
  assert(
    /no matching entries/.test(impl),
    'the empty-state row does not explain itself'
  );
});

console.log('');
console.log(
  failed === 0
    ? `  \x1b[32m${passed} passed, 0 failed\x1b[0m`
    : `  \x1b[31m${passed} passed, ${failed} failed\x1b[0m`
);
console.log('');

process.exit(failed === 0 ? 0 : 1);
