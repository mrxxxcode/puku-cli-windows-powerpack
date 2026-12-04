/**
 * test-pp-extras.mjs — the extra /pp subcommands and the permissions verb.
 *
 * WHY THIS SUITE EXISTS
 * ---------------------
 * The original complaint behind all of this was: "plan mode and edit mode
 * keep asking for manual approval even though I made them auto-run any
 * command" and "dontAsk still asks yes/no for a command".
 *
 * The answer is that `dontAsk` never prompts — it DENIES anything that does
 * not match an allow rule. Nothing in the UI says that, so the user has no
 * way to find out short of reading the minified bundle.
 *
 * These tests cover the reports that make that visible:
 *   /pp where  — where am I, and what is wired up
 *   /pp tasks  — background tasks, todos, file tracking
 *   /pp diff   — files edited this session
 *   /pp why    — why the current permission mode behaves as it does
 *
 * plus the shell-side `puku-powerpack permissions` verb.
 *
 * The subcommands are extracted from a patched bundle and evaluated, so they
 * are tested against the code that actually ships — not a copy of it.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(REPO_ROOT, 'bin', 'puku-powerpack.mjs');
const PATCHER = path.join(REPO_ROOT, 'patch', 'patcher.mjs');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'puku-pp-extras-'));

let passed = 0;
let failed = 0;

function t(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (err) {
    failed++;
    console.log(`  \x1b[31m✗\x1b[0m ${name}`);
    console.log(`      \x1b[90m${err.message}\x1b[0m`);
  }
}

async function ta(name, fn) {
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
  if (!cond) throw new Error(msg || 'assertion failed');
}

function assertEqual(actual, expected, msg) {
  if (actual !== expected) {
    throw new Error(`${msg || 'not equal'}\n        expected: ${expected}\n        actual:   ${actual}`);
  }
}

// ------------------------------------------------------------------ helpers

/**
 * Extract the injected command IIFE from a patched bundle by brace matching.
 *
 * A text search for "})();" stops at the first NESTED immediately-invoked
 * function, which is a different function than the one we want, and the
 * extracted expression then fails to parse.
 */
function extractIife(src, fromIndex) {
  let i = fromIndex;
  while (i < src.length && src[i] !== '(') i++;
  if (i >= src.length) return null;

  let depth = 0;
  let quote = null;
  let inLine = false;
  let inBlock = false;
  let escaped = false;

  for (; i < src.length; i++) {
    const ch = src[i];
    const next = src[i + 1];

    if (inLine) { if (ch === '\n') inLine = false; continue; }
    if (inBlock) { if (ch === '*' && next === '/') { inBlock = false; i++; } continue; }
    if (quote) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === quote) quote = null;
      continue;
    }

    if (ch === '/' && next === '/') { inLine = true; i++; continue; }
    if (ch === '/' && next === '*') { inBlock = true; i++; continue; }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }

    if (ch === '(') { depth++; continue; }
    if (ch === ')') {
      depth--;
      if (depth === 0) {
        // The grouping paren closed. An IIFE is invoked immediately, so the
        // expression continues with "()" — consume that too, otherwise the
        // extracted text is a function REFERENCE rather than a call.
        let end = i + 1;
        let j = end;
        while (j < src.length && /\s/.test(src[j])) j++;
        if (src[j] === '(') {
          let callDepth = 0;
          for (; j < src.length; j++) {
            if (src[j] === '(') callDepth++;
            else if (src[j] === ')') {
              callDepth--;
              if (callDepth === 0) { end = j + 1; break; }
            }
          }
        }
        if (src[end] === ';') end++;
        return src.slice(fromIndex, end);
      }
    }
  }

  return null;
}

/**
 * Locate the installed bundle without hard-coding anybody's home directory.
 *
 * The npm global root is the usual place; the repo's own backup directory is
 * the fallback for a machine that has never had puku-cli installed globally.
 */
function findBundle() {
  const candidates = [];
  try {
    const npmRoot = spawnSync('npm', ['root', '-g'], { encoding: 'utf8' });
    if (npmRoot.status === 0) {
      const root = npmRoot.stdout.trim();
      if (root) {
        candidates.push(path.join(root, '@puku', 'puku-cli', 'dist', 'cli.mjs'));
      }
    }
  } catch {
    /* npm may not be on PATH */
  }

  const home = process.env.USERPROFILE || process.env.HOME || '';
  if (home) {
    candidates.push(path.join(
      home, 'AppData', 'Roaming', 'npm', 'node_modules',
      '@puku', 'puku-cli', 'dist', 'cli.mjs'
    ));
  }

  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

const REAL_BUNDLE = findBundle();

if (!REAL_BUNDLE) {
  console.log('  \x1b[33m!\x1b[0m no installed bundle found — skipping the in-bundle tests');
  console.log(`  \x1b[32m${passed} passed, 0 failed\x1b[0m\n`);
  process.exit(0);
}

let cmdPromise = null;

/** Patch a copy of the bundle and return the evaluated /pp command. */
async function loadCommand() {
  if (cmdPromise) return cmdPromise;
  cmdPromise = (async () => {
    const patcher = await import(`file://${PATCHER.replace(/\\/g, '/')}`);
    const copy = path.join(TMP, `bundle-${Math.random().toString(36).slice(2)}.mjs`);
    fs.copyFileSync(REAL_BUNDLE, copy);
    patcher.applyPatches(copy, { backup: false });
    const src = fs.readFileSync(copy, 'utf8');

    const PREFIX = 'var puku_powerpack_cmd_v1 = ';
    const start = src.indexOf(PREFIX);
    assert(start !== -1, 'the powerpack command was not injected');
    const expr = extractIife(src, start + PREFIX.length);
    assert(expr, 'could not extract the injected IIFE');

    const scope = [
      'function on(e, t) { return t; }',
      'function eP(){return on("puku_keybinding_customization_release",!1)}',
      'var puku_powerpack_keybinding_enabled = !0;',
    ].join('\n');

    return new Function(`${scope}\nreturn ${expr};`)();
  })();
  return cmdPromise;
}

/** A fake app state that exercises every branch of the new reports. */
function fakeState(overrides = {}) {
  return {
    toolPermissionContext: {
      mode: 'dontAsk',
      isBypassPermissionsModeAvailable: false,
      isAutoModeAvailable: true,
    },
    fastMode: false,
    mcp: { clients: [{ name: 'a' }, { name: 'b' }], tools: new Array(17).fill({}) },
    plugins: { enabled: ['one'] },
    agentDefinitions: { activeAgents: [{ agentType: 'x' }], allAgents: [{ agentType: 'x' }, { agentType: 'y' }] },
    todos: { s1: [{ status: 'pending' }, { status: 'completed' }], s2: [{ status: 'pending' }] },
    tasks: { t1: { status: 'running', description: 'build' }, t2: { status: 'completed' } },
    fileHistory: { snapshots: [{ a: 1 }], trackedFiles: new Set(['a.txt', 'b.txt']) },
    ...overrides,
  };
}

function fakeApi(state) {
  return { getAppState: () => state };
}

// -------------------------------------------------------------------- tests

console.log('\x1b[1mpp extras tests\x1b[0m');
console.log(`  \x1b[90mtmp: ${TMP}\x1b[0m\n`);

await t('the CLI exposes a permissions verb', () => {
  const res = spawnSync(process.execPath, [CLI, 'help'], { encoding: 'utf8' });
  assert(res.status === 0, `help exited ${res.status}: ${res.stderr}`);
  assert(/permissions\s+Explain the permission rules/.test(res.stdout),
    'the permissions command is not listed in the help output');
  assert(/--verbose/.test(res.stdout), 'the --verbose flag is not listed in the help output');
});

await ta('the permissions verb explains how dontAsk evaluates a call', async () => {
  const res = spawnSync(process.execPath, [CLI, 'permissions'], { encoding: 'utf8' });
  assert(res.status === 0, `permissions exited ${res.status}: ${res.stderr}`);
  assert(/permissions\.defaultMode/.test(res.stdout), 'the mode is not reported');
  assert(/dontAsk/i.test(res.stdout), 'the dontAsk explanation is missing');
  assert(/never falls back/i.test(res.stdout) || /refused \(no prompt/i.test(res.stdout),
    'the "no prompt is shown" explanation is missing');
});

await ta('the permissions verb lists the rules with --verbose', async () => {
  const res = spawnSync(process.execPath, [CLI, 'permissions', '--verbose'], { encoding: 'utf8' });
  assert(res.status === 0, `permissions --verbose exited ${res.status}: ${res.stderr}`);
  assert(/Allow/i.test(res.stdout), 'the allow section is missing');
  assert(/Deny/i.test(res.stdout), 'the deny section is missing');
});

await t('the mode-command patch declares every extra subcommand', () => {
  const src = fs.readFileSync(
    path.join(REPO_ROOT, 'patch', 'patches', '10-mode-command.mjs'), 'utf8'
  );
  for (const head of ['where', 'tasks', 'diff', 'why']) {
    assert(src.includes(`"${head}"`), `PP_HEADS is missing "${head}"`);
  }
  assert(src.includes('whereReport'), 'whereReport is missing');
  assert(src.includes('tasksReport'), 'tasksReport is missing');
  assert(src.includes('diffReport'), 'diffReport is missing');
  assert(src.includes('whyReport'), 'whyReport is missing');
});

await ta('/pp where reports the session location and integrations', async () => {
  const cmd = await loadCommand();
  const { call } = await cmd.load();
  const out = String((await call('pp where', fakeApi(fakeState()))).value ?? '');
  assert(/cwd:/.test(out), 'the cwd is not reported:\n' + out);
  assert(/config dir:/.test(out), 'the config dir is not reported:\n' + out);
  assert(/mcp servers: 2/.test(out), 'the mcp server count is wrong:\n' + out);
  assert(/agents: 1 active \/ 2 defined/.test(out), 'the agent counts are wrong:\n' + out);
  assert(/autopilot available: \*\*yes\*\*/.test(out), 'autopilot availability is wrong:\n' + out);
});

await ta('/pp tasks reports todos, background tasks and file tracking', async () => {
  const cmd = await loadCommand();
  const { call } = await cmd.load();
  const out = String((await call('pp tasks', fakeApi(fakeState()))).value ?? '');
  assert(/todo lists: 2/.test(out), 'the todo list count is wrong:\n' + out);
  assert(/todos: 3 total, 2 open/.test(out), 'the todo counts are wrong:\n' + out);
  assert(/background tasks: 2/.test(out), 'the background task count is wrong:\n' + out);
  assert(/tracked files: 2/.test(out), 'the tracked file count is wrong:\n' + out);
});

await ta('/pp diff lists the files edited in this session', async () => {
  const cmd = await loadCommand();
  const { call } = await cmd.load();
  const out = String((await call('pp diff', fakeApi(fakeState()))).value ?? '');
  assert(/tracked files: 2/.test(out), 'the tracked file count is wrong:\n' + out);
  assert(/a\.txt/.test(out), 'the edited files are not listed:\n' + out);
  assert(/b\.txt/.test(out), 'the edited files are not listed:\n' + out);
});

await ta('/pp diff says so when nothing has been edited', async () => {
  const cmd = await loadCommand();
  const { call } = await cmd.load();
  const state = fakeState({ fileHistory: { snapshots: [], trackedFiles: new Set() } });
  const out = String((await call('pp diff', fakeApi(state))).value ?? '');
  assert(/No files have been edited/i.test(out), 'the empty case is not handled:\n' + out);
});

await ta('/pp why explains the current mode and its gates', async () => {
  const cmd = await loadCommand();
  const { call } = await cmd.load();
  const out = String((await call('pp why', fakeApi(fakeState()))).value ?? '');
  assert(/Why you are seeing dontAsk/.test(out), 'the mode is not named:\n' + out);
  assert(/godmode available: no/.test(out), 'godmode availability is wrong:\n' + out);
  assert(/autopilot available: yes/.test(out), 'autopilot availability is wrong:\n' + out);
  assert(/allow rules/.test(out), 'the allow rule count is missing:\n' + out);
  assert(/deny rules/.test(out), 'the deny rule count is missing:\n' + out);
});

await ta('/pp why reads the allow/deny counts from settings.json on disk', async () => {
  // The in-scope userSettings object does NOT carry the permissions sub-tree,
  // so the report has to read the file. This writes a settings file with a
  // known number of rules and checks that the report agrees with it.
  const home = fs.mkdtempSync(path.join(TMP, 'home-'));
  fs.writeFileSync(
    path.join(home, 'settings.json'),
    JSON.stringify({
      permissions: {
        defaultMode: 'dontAsk',
        allow: ['Bash', 'Read', 'Write'],
        deny: ['Bash(rm -rf:*)'],
      },
    })
  );

  const cmd = await loadCommand();
  const { call } = await cmd.load();
  const prev = process.env.PUKU_CONFIG_DIR;
  process.env.PUKU_CONFIG_DIR = home;
  let out;
  try {
    out = String((await call('pp why', fakeApi(fakeState()))).value ?? '');
  } finally {
    if (prev === undefined) delete process.env.PUKU_CONFIG_DIR;
    else process.env.PUKU_CONFIG_DIR = prev;
  }

  assert(/allow rules: 3/.test(out), `the allow count is not read from disk:\n${out}`);
  assert(/deny rules: 1/.test(out), `the deny count is not read from disk:\n${out}`);
  assert(/permissions\.defaultMode.*dontAsk/.test(out),
    `the mode gate is not read from disk:\n${out}`);
});

await ta('/pp why survives a missing settings.json', async () => {
  const home = fs.mkdtempSync(path.join(TMP, 'empty-'));
  const cmd = await loadCommand();
  const { call } = await cmd.load();
  const prev = process.env.PUKU_CONFIG_DIR;
  process.env.PUKU_CONFIG_DIR = home;
  let out;
  try {
    out = String((await call('pp why', fakeApi(fakeState()))).value ?? '');
  } finally {
    if (prev === undefined) delete process.env.PUKU_CONFIG_DIR;
    else process.env.PUKU_CONFIG_DIR = prev;
  }
  assert(/Why you are seeing/.test(out), 'the report did not render at all:\n' + out);
});

await ta('the extra subcommands work through the "pp" alias form too', async () => {
  // "/pp where" arrives as "where" (the CLI strips the alias). Both the
  // bare form and the "pp "-prefixed form must work.
  const cmd = await loadCommand();
  const { call } = await cmd.load();
  const bare = String((await call('where', fakeApi(fakeState()))).value ?? '');
  const prefixed = String((await call('pp where', fakeApi(fakeState()))).value ?? '');
  assert(/cwd:/.test(bare), 'the bare form does not work:\n' + bare);
  assert(/cwd:/.test(prefixed), 'the prefixed form does not work:\n' + prefixed);
});

await ta('an unknown subcommand is reported, not silently ignored', async () => {
  const cmd = await loadCommand();
  const { call } = await cmd.load();
  const out = String((await call('pp definitely-not-a-command', fakeApi(fakeState()))).value ?? '');
  assert(/Unknown subcommand/.test(out), 'the unknown subcommand is not reported:\n' + out);
});

await ta('/pp help lists the new subcommands', async () => {
  const cmd = await loadCommand();
  const { call } = await cmd.load();
  const out = String((await call('pp', fakeApi(fakeState()))).value ?? '');
  for (const sub of ['where', 'tasks', 'diff', 'why']) {
    assert(out.includes(`/pp ${sub}`), `the help does not mention /pp ${sub}:\n${out}`);
  }
});

console.log(
  failed === 0
    ? `\n  \x1b[32m${passed} passed, 0 failed\x1b[0m\n`
    : `\n  \x1b[31m${passed} passed, ${failed} failed\x1b[0m\n`
);

try {
  fs.rmSync(TMP, { recursive: true, force: true });
} catch {
  /* ignore */
}

process.exit(failed === 0 ? 0 : 1);
