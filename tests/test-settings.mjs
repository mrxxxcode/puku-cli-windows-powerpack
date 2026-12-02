#!/usr/bin/env node
/**
 * Settings merge tests.
 *
 * The installer's job is to ADD the powerpack's rules to the user's existing
 * settings.json without destroying anything they wrote. These tests verify
 * that contract: arrays union, objects merge recursively, scalars from the
 * template win, and existing values survive.
 *
 *   node tests/test-settings.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const TEMPLATES = path.join(REPO_ROOT, 'templates');

let passed = 0;
let failed = 0;
const failures = [];

function t(name, fn) {
  try {
    fn();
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
    throw new Error(`${msg || 'not equal'}\n        expected: ${expected}\n        actual:   ${actual}`);
  }
}

function assertDeep(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${msg || 'not deep-equal'}\n        expected: ${b}\n        actual:   ${a}`);
}

// ------------------------------------------------------- the merge function
// This mirrors the merge used by bin/puku-powerpack.mjs. It is duplicated here
// deliberately so the test pins the contract rather than the implementation.

function mergeInto(base, incoming) {
  if (Array.isArray(incoming)) {
    const existing = Array.isArray(base) ? base : [];
    const seen = new Set(existing.map((x) => JSON.stringify(x)));
    const merged = existing.slice();
    for (const item of incoming) {
      const k = JSON.stringify(item);
      if (!seen.has(k)) {
        merged.push(item);
        seen.add(k);
      }
    }
    return merged;
  }
  if (incoming && typeof incoming === 'object') {
    const out = base && typeof base === 'object' && !Array.isArray(base) ? { ...base } : {};
    for (const [k, v] of Object.entries(incoming)) out[k] = mergeInto(out[k], v);
    return out;
  }
  return incoming;
}

function stripComments(obj) {
  if (Array.isArray(obj)) return obj.map(stripComments);
  if (obj && typeof obj === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      if (k.startsWith('$comment')) continue;
      out[k] = stripComments(v);
    }
    return out;
  }
  return obj;
}

// ------------------------------------------------------------------- tests

console.log('\n\x1b[1msettings merge tests\x1b[0m\n');

t('mergeInto unions arrays without duplicating', () => {
  const merged = mergeInto({ allow: ['Read', 'Glob'] }, { allow: ['Read', 'Edit'] });
  assertDeep(merged.allow, ['Read', 'Glob', 'Edit']);
});

t('mergeInto keeps existing array entries first', () => {
  const merged = mergeInto({ deny: ['Bash(rm:*)'] }, { deny: ['Bash(format:*)'] });
  assertEqual(merged.deny[0], 'Bash(rm:*)', 'existing rule should come first');
  assertEqual(merged.deny.length, 2, 'expected two rules');
});

t('mergeInto creates an array when the base has none', () => {
  const merged = mergeInto({}, { allow: ['Read'] });
  assertDeep(merged.allow, ['Read']);
});

t('mergeInto replaces a non-array with an array', () => {
  const merged = mergeInto({ allow: 'Read' }, { allow: ['Read', 'Glob'] });
  assert(Array.isArray(merged.allow), 'expected an array');
  assertDeep(merged.allow, ['Read', 'Glob']);
});

t('mergeInto recurses into nested objects', () => {
  const merged = mergeInto(
    { permissions: { defaultMode: 'default', allow: ['Read'] } },
    { permissions: { defaultMode: 'plan', ask: ['Bash(git push:*)'] } }
  );
  assertEqual(merged.permissions.defaultMode, 'plan', 'scalar from the template wins');
  assertDeep(merged.permissions.allow, ['Read'], 'existing array preserved');
  assertDeep(merged.permissions.ask, ['Bash(git push:*)'], 'new array added');
});

t('mergeInto does not mutate the base object', () => {
  const base = { permissions: { allow: ['Read'] } };
  const snapshot = JSON.stringify(base);
  mergeInto(base, { permissions: { allow: ['Edit'], defaultMode: 'plan' } });
  assertEqual(JSON.stringify(base), snapshot, 'the base object was mutated');
});

t('stripComments removes every $comment* key', () => {
  const cleaned = stripComments({
    $comment: 'a note',
    $comment_allow: 'another note',
    real: 1,
    nested: { $comment_x: 'note', keep: true },
  });
  assert(!('$comment' in cleaned), '$comment survived');
  assert(!('$comment_allow' in cleaned), '$comment_allow survived');
  assert(!('$comment_x' in cleaned.nested), 'nested $comment_x survived');
  assertEqual(cleaned.real, 1);
  assertEqual(cleaned.nested.keep, true);
});

t('the settings template parses and has no $comment keys left after cleaning', () => {
  const template = JSON.parse(fs.readFileSync(path.join(TEMPLATES, 'settings.user.json'), 'utf8'));
  const cleaned = stripComments(template);
  const json = JSON.stringify(cleaned);
  assert(!json.includes('$comment'), 'a $comment key survived cleaning');
  assert(cleaned.permissions, 'the template has no permissions block');
  assert(Array.isArray(cleaned.permissions.allow), 'permissions.allow must be an array');
  assert(Array.isArray(cleaned.permissions.deny), 'permissions.deny must be an array');
  assert(Array.isArray(cleaned.permissions.ask), 'permissions.ask must be an array');
});

t('attribution.commit and attribution.pr are strings, not booleans', () => {
  // Regression: a type error in ANY settings key makes puku-cli reject the
  // whole settings file, which silently disables hooks, skills and
  // permissions. `attribution` was originally shipped as `{commit:true,pr:true}`
  // and that silently killed every hook.
  const template = JSON.parse(fs.readFileSync(path.join(TEMPLATES, 'settings.user.json'), 'utf8'));
  const cleaned = stripComments(template);
  assert(cleaned.attribution, 'the template has no attribution block');
  for (const key of ['commit', 'pr']) {
    assert(
      typeof cleaned.attribution[key] === 'string',
      `attribution.${key} must be a string, got ${typeof cleaned.attribution[key]}`
    );
  }
});

t('every hook entry in the template matches the puku-cli hook schema', () => {
  const template = JSON.parse(fs.readFileSync(path.join(TEMPLATES, 'settings.user.json'), 'utf8'));
  const cleaned = stripComments(template);
  assert(cleaned.hooks, 'the template has no hooks block');
  for (const [event, groups] of Object.entries(cleaned.hooks)) {
    assert(Array.isArray(groups), `${event}: expected an array of matcher groups`);
    for (const group of groups) {
      if (group.matcher !== undefined) {
        assert(typeof group.matcher === 'string', `${event}: matcher must be a string`);
      }
      assert(Array.isArray(group.hooks), `${event}: each group needs a "hooks" array`);
      for (const hook of group.hooks) {
        assert(hook.type === 'command', `${event}: only "command" hooks are supported`);
        assert(typeof hook.command === 'string', `${event}: hook.command must be a string`);
        assert(
          hook.shell === undefined || hook.shell === 'bash' || hook.shell === 'powershell',
          `${event}: hook.shell must be "bash" or "powershell"`
        );
        assert(!('if' in hook) || typeof hook.if === 'string', `${event}: hook.if must be a string`);
      }
    }
  }
});

t('the hook events used by the template are real puku-cli events', () => {
  // The set of valid hook event names, as defined by the puku-cli bundle.
  const VALID = new Set([
    'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'Notification',
    'UserPromptSubmit', 'SessionStart', 'SessionEnd', 'Stop', 'StopFailure',
    'SubagentStart', 'SubagentStop', 'PreCompact', 'PostCompact',
    'PermissionRequest', 'PermissionDenied', 'Setup', 'TeammateIdle',
    'TaskCreated', 'TaskCompleted', 'Elicitation', 'ElicitationResult',
    'ConfigChange', 'WorktreeCreate', 'WorktreeRemove', 'InstructionsLoaded',
    'CwdChanged', 'FileChanged',
  ]);
  const template = JSON.parse(fs.readFileSync(path.join(TEMPLATES, 'settings.user.json'), 'utf8'));
  const cleaned = stripComments(template);
  for (const event of Object.keys(cleaned.hooks || {})) {
    assert(VALID.has(event), `unknown hook event: ${event}`);
  }
});

t('the template deny list wins over the allow list for the same tool', () => {
  const template = JSON.parse(fs.readFileSync(path.join(TEMPLATES, 'settings.user.json'), 'utf8'));
  const cleaned = stripComments(template);
  const allow = cleaned.permissions.allow;
  const deny = cleaned.permissions.deny;
  // Every denied Bash prefix must not also be allowed.
  for (const d of deny.filter((r) => r.startsWith('Bash('))) {
    const prefix = d.slice(5, d.indexOf(':*'));
    for (const a of allow.filter((r) => r.startsWith('Bash('))) {
      const ap = a.slice(5, a.indexOf(':*'));
      assert(ap !== prefix, `"${prefix}" is both allowed and denied — deny always wins`);
    }
  }
});

t('the template does not deny Read of the whole tree', () => {
  const template = JSON.parse(fs.readFileSync(path.join(TEMPLATES, 'settings.user.json'), 'utf8'));
  const cleaned = stripComments(template);
  assert(
    cleaned.permissions.allow.includes('Read'),
    'Read must be allowed — denying it would break the tool entirely'
  );
});

t('a settings file with a BOM parses correctly', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'puku-settings-'));
  try {
    const f = path.join(tmp, 'settings.json');
    fs.writeFileSync(f, '\uFEFF' + JSON.stringify({ permissions: { defaultMode: 'plan' } }));
    const parsed = JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
    assertEqual(parsed.permissions.defaultMode, 'plan');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

t('the keybindings template has the required shape', () => {
  const kb = JSON.parse(fs.readFileSync(path.join(TEMPLATES, 'keybindings.json'), 'utf8'));
  assert(Array.isArray(kb.bindings), 'expected a top-level "bindings" array');
  assert(kb.bindings.length > 0, 'expected at least one context block');
  for (const block of kb.bindings) {
    assert(typeof block.context === 'string', 'each block needs a "context"');
    assert(block.bindings && typeof block.bindings === 'object', 'each block needs a "bindings" object');
    for (const [key, value] of Object.entries(block.bindings)) {
      assert(/^(ctrl|alt|shift|meta|super)\+/i.test(key), `unexpected key format: ${key}`);
      assert(
        value.startsWith('command:') || value.startsWith('prompt:'),
        `unexpected binding value: ${value}`
      );
    }
  }
});

t('the keybindings template avoids reserved keys', () => {
  const kb = JSON.parse(fs.readFileSync(path.join(TEMPLATES, 'keybindings.json'), 'utf8'));
  const hardErrors = ['ctrl+c', 'ctrl+d', 'ctrl+m'];
  const warnings = ['ctrl+z', 'ctrl+\\'];
  for (const block of kb.bindings) {
    for (const key of Object.keys(block.bindings || {})) {
      const k = key.toLowerCase();
      assert(!hardErrors.includes(k), `reserved key used: ${key}`);
      assert(!warnings.includes(k), `risky key used: ${key}`);
    }
  }
});

t('every permission pack parses and has the expected shape', () => {
  const dir = path.join(TEMPLATES, 'packs');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  assert(files.length >= 3, 'expected at least three packs');
  for (const f of files) {
    const pack = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    assert(pack.name, `${f} has no name`);
    assert(pack.permissions, `${f} has no permissions block`);
    assert(pack.permissions.defaultMode, `${f} has no defaultMode`);
    for (const key of ['allow', 'deny', 'ask']) {
      if (pack.permissions[key] !== undefined) {
        assert(Array.isArray(pack.permissions[key]), `${f}: permissions.${key} must be an array`);
      }
    }
  }
});

t('the readonly pack denies every mutating tool', () => {
  const pack = JSON.parse(fs.readFileSync(path.join(TEMPLATES, 'packs', 'readonly.json'), 'utf8'));
  for (const tool of ['Edit', 'Write', 'NotebookEdit', 'MultiEdit']) {
    assert(pack.permissions.deny.includes(tool), `readonly must deny ${tool}`);
  }
  assert(!pack.permissions.allow.includes('Edit'), 'readonly must not allow Edit');
});

t('the autopilot pack still denies the irreversibly destructive commands', () => {
  const pack = JSON.parse(fs.readFileSync(path.join(TEMPLATES, 'packs', 'autopilot.json'), 'utf8'));
  const denyText = pack.permissions.deny.join(' ');
  for (const danger of ['rm -rf /', 'format', 'diskpart', 'mkfs']) {
    assert(denyText.includes(danger), `autopilot must deny "${danger}"`);
  }
});

t('every skill has a frontmatter block with name and description', () => {
  const dir = path.join(TEMPLATES, 'skills');
  const skills = fs.readdirSync(dir).filter((d) => fs.statSync(path.join(dir, d)).isDirectory());
  assert(skills.length >= 5, 'expected at least five skills');
  for (const s of skills) {
    const file = path.join(dir, s, 'SKILL.md');
    assert(fs.existsSync(file), `${s} has no SKILL.md`);
    const body = fs.readFileSync(file, 'utf8');
    assert(body.startsWith('---\n'), `${s}: SKILL.md must start with frontmatter`);
    assert(/^name:\s*\S+/m.test(body), `${s}: frontmatter needs a name`);
    assert(/^description:\s*\S+/m.test(body), `${s}: frontmatter needs a description`);
    assert(body.includes(s), `${s}: the skill body should mention its own name`);
  }
});

t('every agent has frontmatter with a name and a tools list', () => {
  const dir = path.join(TEMPLATES, 'agents');
  const agents = fs.readdirSync(dir).filter((f) => f.endsWith('.md'));
  assert(agents.length >= 3, 'expected at least three agents');
  for (const a of agents) {
    const body = fs.readFileSync(path.join(dir, a), 'utf8');
    assert(body.startsWith('---\n'), `${a}: must start with frontmatter`);
    assert(/^name:\s*\S+/m.test(body), `${a}: frontmatter needs a name`);
    assert(/^description:\s*\S+/m.test(body), `${a}: frontmatter needs a description`);
    assert(/^tools:\s*\S+/m.test(body), `${a}: frontmatter needs a tools list`);
  }
});

t('the MCP example is valid JSON and everything is disabled by default', () => {
  const mcp = JSON.parse(fs.readFileSync(path.join(TEMPLATES, 'mcp.example.json'), 'utf8'));
  assert(mcp.mcpServers, 'expected an mcpServers object');
  for (const [name, cfg] of Object.entries(mcp.mcpServers)) {
    assert(cfg.disabled === true, `${name} must be disabled by default`);
    assert(typeof cfg.command === 'string', `${name} needs a command`);
    assert(Array.isArray(cfg.args), `${name} needs an args array`);
  }
});

t('no template contains a hardcoded secret', () => {
  const suspicious = [
    /ghp_[A-Za-z0-9]{20,}/,
    /github_pat_[A-Za-z0-9_]{20,}/,
    /sk-[A-Za-z0-9]{20,}/,
    /AKIA[0-9A-Z]{16}/,
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  ];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(p);
        continue;
      }
      const body = fs.readFileSync(p, 'utf8');
      for (const re of suspicious) {
        assert(!re.test(body), `${path.relative(REPO_ROOT, p)} contains a secret-shaped string`);
      }
    }
  };
  walk(TEMPLATES);
});

console.log('');
if (failed === 0) {
  console.log(`\x1b[32m${passed} passed, 0 failed\x1b[0m\n`);
} else {
  console.log(`\x1b[31m${passed} passed, ${failed} failed\x1b[0m\n`);
  for (const f of failures) console.log(`  \x1b[31m${f.name}\x1b[0m: ${f.err.message}`);
  console.log('');
  process.exit(1);
}
