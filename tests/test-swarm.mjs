#!/usr/bin/env node
/**
 * Swarm tests — the pure library.
 *
 * Covers:
 *   1. the three-state gate (the full precedence table)
 *   2. team-name normalisation and the N7/Qae path divergence
 *   3. the built-in templates and the validator's ownership rule
 *   4. definition parsing, merging and atomic file writes
 *   5. the status snapshot
 *
 *   node tests/test-swarm.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

const swarm = await import(
  pathToFileURL(path.join(REPO_ROOT, 'lib', 'swarm.mjs')).href
);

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

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'puku-swarm-test-'));
process.on('exit', () => {
  try {
    fs.rmSync(TMP, { recursive: true, force: true });
  } catch {}
});

/**
 * A settings object with the swarm block in the canonical place.
 */
function settings(overrides = {}) {
  return {
    powerpack: {
      swarm: {
        enabled: false,
        spawnTeammates: false,
        acknowledgeTokenCost: false,
        ...overrides,
      },
    },
  };
}

// ------------------------------------------------------------------ the gate

console.log('\n\x1b[1mswarm — the three-state gate\x1b[0m');

await t('the gate is off by default', () => {
  assertEqual(swarm.isSwarmEnabled({}), 'off');
  assertEqual(swarm.isSwarmEnabled({}, {}), 'off');
  assertEqual(swarm.isSwarmEnabled(null), 'off');
});

await t('the gate table is honoured in every row', () => {
  // The full precedence table, one row per rule.
  const rows = [
    // [settings, env, expected]
    [settings({ enabled: true }), { PUKU_POWERPACK_SWARM: 'off' }, 'off'],
    [settings({ enabled: true }), { PUKU_POWERPACK_SWARM: '0' }, 'off'],
    [settings({ enabled: true }), { PUKU_POWERPACK_SWARM: 'false' }, 'off'],
    [settings({ enabled: true }), { PUKU_POWERPACK_SWARM: 'no' }, 'off'],
    [settings({ enabled: true }), { PUKU_POWERPACK_SWARM: 'read-only' }, 'read-only'],
    [settings({ enabled: true }), { PUKU_POWERPACK_SWARM: 'ro' }, 'read-only'],
    [settings({ enabled: true }), { PUKU_POWERPACK_SWARM: '1' }, 'full'],
    [settings({ enabled: true }), { PUKU_POWERPACK_SWARM: 'full' }, 'full'],
    [settings({ enabled: true }), {}, 'read-only'],
    [
      settings({ enabled: true, spawnTeammates: true }),
      {},
      'read-only',
    ],
    [
      settings({ enabled: true, acknowledgeTokenCost: true }),
      {},
      'read-only',
    ],
    [
      settings({ enabled: true, spawnTeammates: true, acknowledgeTokenCost: true }),
      {},
      'full',
    ],
    [settings(), {}, 'off'],
    [settings({ enabled: false }), {}, 'off'],
  ];
  for (const [s, env, expected] of rows) {
    assertEqual(
      swarm.isSwarmEnabled(s, env),
      expected,
      `settings=${JSON.stringify(s.powerpack.swarm)} env=${JSON.stringify(env)}`
    );
  }
});

await t('"full" needs BOTH acknowledgements', () => {
  const both = settings({
    enabled: true,
    spawnTeammates: true,
    acknowledgeTokenCost: true,
  });
  assertEqual(swarm.isSwarmEnabled(both), 'full');

  const one = settings({ enabled: true, spawnTeammates: true });
  assertEqual(swarm.isSwarmEnabled(one), 'read-only');
});

await t('the env var is trimmed and lowercased', () => {
  const s = settings({ enabled: true });
  assertEqual(swarm.isSwarmEnabled(s, { PUKU_POWERPACK_SWARM: '  FULL  ' }), 'full');
  assertEqual(swarm.isSwarmEnabled(s, { PUKU_POWERPACK_SWARM: 'OFF' }), 'off');
});

await t('an unrecognised env value fails CLOSED', () => {
  const s = settings({
    enabled: true,
    spawnTeammates: true,
    acknowledgeTokenCost: true,
  });
  assertEqual(swarm.isSwarmEnabled(s, { PUKU_POWERPACK_SWARM: 'maybe' }), 'off');
  assertEqual(swarm.isSwarmEnabled(s, { PUKU_POWERPACK_SWARM: '' }), 'off');
});

await t('the env kill switch beats the settings', () => {
  const s = settings({
    enabled: true,
    spawnTeammates: true,
    acknowledgeTokenCost: true,
  });
  assertEqual(swarm.isSwarmEnabled(s, { PUKU_POWERPACK_SWARM: 'off' }), 'off');
});

await t('PUKU_CLI_EXPERIMENTAL_AGENT_TEAMS is deliberately ignored', () => {
  // Upstream's flag grants full access with no acknowledgement. The toolkit
  // does not inherit that.
  const s = settings();
  assertEqual(
    swarm.isSwarmEnabled(s, { PUKU_CLI_EXPERIMENTAL_AGENT_TEAMS: '1' }),
    'off'
  );
  const full = settings({
    enabled: true,
    spawnTeammates: true,
    acknowledgeTokenCost: true,
  });
  assertEqual(
    swarm.isSwarmEnabled(full, { PUKU_CLI_EXPERIMENTAL_AGENT_TEAMS: '1' }),
    'full'
  );
});

await t('a flat settings.swarm block is accepted', () => {
  assertEqual(
    swarm.isSwarmEnabled({ swarm: { enabled: true } }, {}),
    'read-only'
  );
  assertEqual(
    swarm.isSwarmEnabled(
      { swarm: { enabled: true, spawnTeammates: true, acknowledgeTokenCost: true } },
      {}
    ),
    'full'
  );
});

await t('a malformed settings block fails CLOSED', () => {
  assertEqual(swarm.isSwarmEnabled({ powerpack: 'x' }), 'off');
  assertEqual(swarm.isSwarmEnabled({ powerpack: { swarm: 'x' } }), 'off');
  assertEqual(swarm.isSwarmEnabled({ swarm: 42 }), 'off');
});

await t('a truthy flag is not a boolean true', () => {
  // The gate demands a literal `true`, not a truthy value — a settings file
  // edited by hand should not accidentally enable spawning.
  const s = { powerpack: { swarm: { enabled: 1, spawnTeammates: 1, acknowledgeTokenCost: 1 } } };
  assertEqual(swarm.isSwarmEnabled(s, {}), 'off');
});

await t('the gate reason explains the current state', () => {
  const off = swarm.swarmGateReason('off', settings());
  assert(typeof off === 'string' && off.length > 0, 'off has a reason');
  const ro = swarm.swarmGateReason('read-only', settings({ enabled: true }));
  assert(ro.includes('spawnTeammates'), 'read-only names the missing flag');
  const full = swarm.swarmGateReason('full', settings({ enabled: true }));
  assert(full.length > 0, 'full has a reason');
});

// ---------------------------------------------------------------- the names

console.log('\n\x1b[1mswarm — team names and paths\x1b[0m');

await t('configDirName matches the bundle N7 helper', () => {
  // N7(e) = e.replace(/[^a-zA-Z0-9]/g,"-").toLowerCase()
  assertEqual(swarm.configDirName('MyTeam'), 'myteam');
  assertEqual(swarm.configDirName('my team'), 'my-team');
  assertEqual(swarm.configDirName('a/b'), 'a-b');
  assertEqual(swarm.configDirName('a_b'), 'a-b');
});

await t('mailboxDirName matches the bundle Qae helper', () => {
  // Qae(e) = e.replace(/[^a-zA-Z0-9_-]/g,"-")
  assertEqual(swarm.mailboxDirName('MyTeam'), 'MyTeam');
  assertEqual(swarm.mailboxDirName('my team'), 'my-team');
  assertEqual(swarm.mailboxDirName('a_b'), 'a_b');
  assertEqual(swarm.mailboxDirName('a/b'), 'a-b');
});

await t('pathDivergence detects the case mismatch', () => {
  const d = swarm.pathDivergence('MyTeam');
  assertEqual(d.diverges, true);
  assertEqual(d.configDir, 'myteam');
  assertEqual(d.mailboxDir, 'MyTeam');
});

await t('a lowercase name does not diverge', () => {
  const d = swarm.pathDivergence('myteam');
  assertEqual(d.diverges, false);
  assertEqual(d.configDir, 'myteam');
  assertEqual(d.mailboxDir, 'myteam');
});

await t('normalizeTeamName reports the MyTeam → myteam suggestion', () => {
  const r = swarm.normalizeTeamName('MyTeam');
  assertEqual(r.name, 'MyTeam');
  assertEqual(r.changed, false);
  assertEqual(r.suggestion, 'myteam');
});

await t('normalizeTeamName changes an illegal name', () => {
  const r = swarm.normalizeTeamName('my team');
  assertEqual(r.name, 'my-team');
  assertEqual(r.changed, true);
});

await t('normalizeTeamName trims', () => {
  assertEqual(swarm.normalizeTeamName('  team  ').name, 'team');
});

await t('teamPaths places the config and the mailbox apart when they diverge', () => {
  const p = swarm.teamPaths('MyTeam', '/cfg');
  assertEqual(p.config, '/cfg/teams/myteam');
  assertEqual(p.mailbox, '/cfg/teams/MyTeam');
  assertEqual(p.tasks, '/cfg/teams/MyTeam/tasks');
});

await t('teamPaths agrees when the name is already lowercase', () => {
  const p = swarm.teamPaths('myteam', '/cfg');
  assertEqual(p.config, '/cfg/teams/myteam');
  assertEqual(p.mailbox, '/cfg/teams/myteam');
});

// -------------------------------------------------------------- the templates

console.log('\n\x1b[1mswarm — templates\x1b[0m');

await t('there are exactly three templates', () => {
  assertEqual(swarm.listTemplates().sort(), ['refactor', 'research', 'review']);
});

await t('every template validates', () => {
  for (const name of swarm.listTemplates()) {
    const def = swarm.teamFromTemplate(name);
    const v = swarm.validateSwarm(def);
    assert(v.valid, `${name}: ${v.errors.join('; ')}`);
  }
});

await t('every template stays within the teammate limit', () => {
  for (const name of swarm.listTemplates()) {
    const def = swarm.teamFromTemplate(name);
    assert(
      def.teammates.length <= swarm.MAX_TEAMMATES,
      `${name} has ${def.teammates.length} teammates`
    );
  }
});

await t('the read-only templates declare no file ownership', () => {
  for (const name of ['review', 'research']) {
    const def = swarm.teamFromTemplate(name);
    for (const mate of def.teammates) {
      assertEqual(mate.readOnly, true, `${name}/${mate.name}`);
      assertEqual(mate.fileOwnership, undefined, `${name}/${mate.name}`);
    }
  }
});

await t('the refactor template declares DISJOINT ownership', () => {
  const def = swarm.teamFromTemplate('refactor');
  assertEqual(def.teammates.length, 2);
  const all = def.teammates.flatMap((m) => m.fileOwnership || []);
  assertEqual(new Set(all).size, all.length, 'ownership overlaps');
});

await t('teamFromTemplate returns a copy, not the template', () => {
  const a = swarm.teamFromTemplate('review');
  a.teammates.push({ name: 'injected', prompt: 'x', readOnly: true });
  assertEqual(swarm.teamFromTemplate('review').teammates.length, 3);
});

await t('getTemplate is case-insensitive', () => {
  assertEqual(swarm.getTemplate('REVIEW')?.name, 'review');
  assertEqual(swarm.getTemplate('nope'), null);
  assertEqual(swarm.teamFromTemplate('nope'), null);
});

// ------------------------------------------------------------- the validator

console.log('\n\x1b[1mswarm — the validator\x1b[0m');

await t('a non-readOnly teammate without fileOwnership is REJECTED', () => {
  const v = swarm.validateSwarm({
    teammates: [{ name: 'a', prompt: 'do the thing' }],
  });
  assertEqual(v.valid, false);
  assert(
    v.errors.some((e) => e.includes('fileOwnership')),
    `errors: ${v.errors.join('; ')}`
  );
});

await t('a non-readOnly teammate WITH fileOwnership is accepted', () => {
  const v = swarm.validateSwarm({
    teammates: [
      { name: 'a', prompt: 'do the thing', fileOwnership: ['src/a/**'] },
    ],
  });
  assertEqual(v.valid, true, v.errors.join('; '));
});

await t('an empty fileOwnership array is REJECTED', () => {
  const v = swarm.validateSwarm({
    teammates: [{ name: 'a', prompt: 'x', fileOwnership: [] }],
  });
  assertEqual(v.valid, false);
});

await t('two teammates claiming the same file is REJECTED', () => {
  const v = swarm.validateSwarm({
    teammates: [
      { name: 'a', prompt: 'x', fileOwnership: ['src/**'] },
      { name: 'b', prompt: 'y', fileOwnership: ['src/**'] },
    ],
  });
  assertEqual(v.valid, false);
  assert(
    v.errors.some((e) => e.includes('claimed by both')),
    `errors: ${v.errors.join('; ')}`
  );
});

await t('too many teammates is REJECTED', () => {
  const mates = [];
  for (let i = 0; i < swarm.MAX_TEAMMATES + 1; i++) {
    mates.push({ name: `m${i}`, prompt: 'x', readOnly: true });
  }
  const v = swarm.validateSwarm({ teammates: mates });
  assertEqual(v.valid, false);
  assert(v.errors.some((e) => e.includes('too many teammates')), v.errors.join('; '));
});

await t('a missing prompt is REJECTED', () => {
  const v = swarm.validateSwarm({ teammates: [{ name: 'a', readOnly: true }] });
  assertEqual(v.valid, false);
});

await t('a duplicate teammate name is REJECTED', () => {
  const v = swarm.validateSwarm({
    teammates: [
      { name: 'a', prompt: 'x', readOnly: true },
      { name: 'a', prompt: 'y', readOnly: true },
    ],
  });
  assertEqual(v.valid, false);
});

await t('an empty teammates array is REJECTED', () => {
  assertEqual(swarm.validateSwarm({ teammates: [] }).valid, false);
  assertEqual(swarm.validateSwarm({}).valid, false);
  assertEqual(swarm.validateSwarm(null).valid, false);
});

await t('a one-member team warns about the coordination cost', () => {
  const v = swarm.validateSwarm({
    teammates: [{ name: 'a', prompt: 'x', readOnly: true }],
  });
  assertEqual(v.valid, true);
  assert(v.warnings.length > 0, 'no warning');
});

await t('a two-member team with ownership does NOT warn', () => {
  // The `refactor` template is deliberately two members.
  const v = swarm.validateSwarm(swarm.teamFromTemplate('refactor'));
  assertEqual(v.valid, true);
  assertEqual(v.warnings, []);
});

// -------------------------------------------------------------- definitions

console.log('\n\x1b[1mswarm — definitions\x1b[0m');

await t('parseSwarmDefinition parses a valid definition', () => {
  const d = swarm.parseSwarmDefinition(
    '{"name":"x","teammates":[{"name":"a","prompt":"p"}]}'
  );
  assertEqual(d.name, 'x');
  assertEqual(d.teammates.length, 1);
});

await t('parseSwarmDefinition returns null on junk', () => {
  assertEqual(swarm.parseSwarmDefinition('{ not json'), null);
  assertEqual(swarm.parseSwarmDefinition(''), null);
  assertEqual(swarm.parseSwarmDefinition(null), null);
  assertEqual(swarm.parseSwarmDefinition('[1,2]'), null);
  assertEqual(swarm.parseSwarmDefinition('"a string"'), null);
});

await t('mergeSwarms is deterministic', () => {
  const a = { name: 'x', teammates: [{ name: 'b', prompt: 'b' }] };
  const b = { teammates: [{ name: 'a', prompt: 'a' }] };
  const one = swarm.mergeSwarms(a, b);
  const two = swarm.mergeSwarms(a, b);
  assertEqual(one, two);
  assertEqual(
    one.teammates.map((t) => t.name),
    ['a', 'b']
  );
});

await t('mergeSwarms lets the right-hand side win', () => {
  const merged = swarm.mergeSwarms(
    { teammates: [{ name: 'a', prompt: 'old' }] },
    { teammates: [{ name: 'a', prompt: 'new' }] }
  );
  assertEqual(merged.teammates.length, 1);
  assertEqual(merged.teammates[0].prompt, 'new');
});

await t('mergeSwarms tolerates junk', () => {
  const merged = swarm.mergeSwarms(null, undefined);
  assertEqual(merged.teammates, []);
  assertEqual(merged.name, 'swarm');
});

// -------------------------------------------------------------- file I/O

console.log('\n\x1b[1mswarm — files\x1b[0m');

await t('writeSwarmFile writes atomically and leaves no temp file', () => {
  const dir = path.join(TMP, 'atomic');
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, 'team.swarm.json');
  swarm.writeSwarmFile(target, '{"name":"x"}');
  assertEqual(fs.readFileSync(target, 'utf8'), '{"name":"x"}');
  assertEqual(fs.existsSync(`${target}.tmp`), false, 'the temp file survived');
});

await t('writeSwarmFile overwrites cleanly', () => {
  const dir = path.join(TMP, 'atomic2');
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, 'team.swarm.json');
  swarm.writeSwarmFile(target, '{"name":"one"}');
  swarm.writeSwarmFile(target, '{"name":"two"}');
  assertEqual(fs.readFileSync(target, 'utf8'), '{"name":"two"}');
  assertEqual(fs.existsSync(`${target}.tmp`), false, 'the temp file survived');
});

await t('readSwarmFiles reads the definitions', () => {
  const dir = path.join(TMP, 'read');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'alpha.swarm.json'),
    JSON.stringify({ name: 'alpha', teammates: [] })
  );
  fs.writeFileSync(
    path.join(dir, 'beta.swarm.json'),
    JSON.stringify({ name: 'beta', teammates: [] })
  );
  fs.writeFileSync(path.join(dir, 'ignored.txt'), 'nope');
  const r = swarm.readSwarmFiles(dir);
  assertEqual(r.teams.map((t) => t.name), ['alpha', 'beta']);
  assertEqual(r.errors, []);
});

await t('readSwarmFiles skips a corrupt file but keeps the good ones', () => {
  const dir = path.join(TMP, 'read-corrupt');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'good.swarm.json'), '{"name":"good"}');
  fs.writeFileSync(path.join(dir, 'bad.swarm.json'), '{ not json');
  const r = swarm.readSwarmFiles(dir);
  assertEqual(r.teams.map((t) => t.name), ['good']);
  assert(r.errors.length === 1, `errors: ${r.errors.join('; ')}`);
});

await t('readSwarmFiles survives a missing directory', () => {
  const r = swarm.readSwarmFiles(path.join(TMP, 'does-not-exist'));
  assertEqual(r.teams, []);
  assert(r.errors.length === 1, 'the error is reported');
});

await t('ensureSwarmDirs creates the tree', () => {
  const dir = path.join(TMP, 'dirs', 'config');
  const r = swarm.ensureSwarmDirs(dir);
  assert(fs.existsSync(path.join(dir, 'teams')), 'teams');
  assert(fs.existsSync(path.join(dir, 'teams', 'mailboxes')), 'mailboxes');
  assert(fs.existsSync(path.join(dir, 'teams', 'tasks')), 'tasks');
  assert(r.created.length > 0, 'nothing was created');
});

await t('ensureSwarmDirs is idempotent', () => {
  const dir = path.join(TMP, 'dirs', 'config');
  swarm.ensureSwarmDirs(dir);
  const r = swarm.ensureSwarmDirs(dir);
  assertEqual(r.created, []);
});

await t('dirsWritable probes the directory', () => {
  const dir = path.join(TMP, 'writable');
  fs.mkdirSync(dir, { recursive: true });
  assertEqual(swarm.dirsWritable(dir), true);
  // The probe file must not survive.
  assertEqual(
    fs.readdirSync(dir).filter((f) => f.includes('probe')).length,
    0,
    'the probe file survived'
  );
});

// ----------------------------------------------------------------- status

console.log('\n\x1b[1mswarm — status\x1b[0m');

await t('swarmStatus reports the state and the reason', () => {
  const dir = path.join(TMP, 'status');
  fs.mkdirSync(dir, { recursive: true });
  const s = swarm.swarmStatus(
    settings({ enabled: true, spawnTeammates: true, acknowledgeTokenCost: true }),
    dir
  );
  assertEqual(s.state, 'full');
  assert(typeof s.reason === 'string' && s.reason.length > 0, 'no reason');
  assertEqual(s.templates.length, 3);
});

await t('swarmStatus reports the backend', () => {
  const dir = path.join(TMP, 'status2');
  fs.mkdirSync(dir, { recursive: true });
  assertEqual(swarm.swarmStatus({}, dir).backend, 'in-process');
  assertEqual(
    swarm.swarmStatus({ teammateMode: 'tmux' }, dir).backend,
    'tmux'
  );
  assertEqual(
    swarm.swarmStatus({ teammateMode: 'in-process' }, dir).backend,
    'in-process'
  );
});

await t('swarmStatus warns about a corrupt definition', () => {
  const dir = path.join(TMP, 'status3');
  fs.mkdirSync(path.join(dir, 'teams'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'teams', 'bad.swarm.json'), '{ nope');
  const s = swarm.swarmStatus({}, dir);
  assert(s.warnings.length > 0, 'no warning');
});

await t('swarmStatus survives a missing config dir', () => {
  const s = swarm.swarmStatus({}, path.join(TMP, 'nope', 'never-created'));
  assertEqual(s.state, 'off');
  assertEqual(s.teams, []);
});

// ---------------------------------------------------------------- report

console.log('');
if (failed === 0) {
  console.log(`  \x1b[32m✓ ${passed} swarm checks passed\x1b[0m`);
  console.log('');
  process.exit(0);
}

console.log(`  \x1b[31m✗ ${failed} of ${passed + failed} checks failed\x1b[0m`);
for (const f of failures) {
  console.log(`    ${f.name}: ${f.err.message}`);
}
console.log('');
process.exit(1);
