#!/usr/bin/env node
/**
 * Swarm patch tests — the two bundle patches and their live semantics.
 *
 * This is the highest-value suite in the toolkit, because the swarm feature
 * is worthless if the patches do not actually open the upstream gate — and
 * "the patch applied" is NOT the same as "the tools appeared".
 *
 * Covers:
 *   1. the anchors       — unique in the live bundle, unique in a fixture
 *   2. the mechanics    — apply, idempotency, AnchorError, node --check
 *   3. the gate         — the embedded gate agrees with lib/swarm.mjs on
 *                         every row of the precedence table
 *   4. the tool list    — a runtime probe of the PATCHED bundle: with the
 *                         gate "full" the team tools are present, with the
 *                         gate "off" they are byte-identical to upstream
 *   5. the kill switch  — PUKU_POWERPACK_SWARM=off restores upstream
 *   6. the regression   — the `Nie` / `NHt` guard that stops a teammate
 *                         spawning another teammate is untouched
 *
 *   node tests/test-swarm-patches.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

const swarm = await import(
  pathToFileURL(path.join(REPO_ROOT, 'lib', 'swarm.mjs')).href
);
const TEAMS_PATCH = (
  await import(
    pathToFileURL(path.join(REPO_ROOT, 'patch', 'patches', '97-swarm-teams.mjs')).href
  )
).default;
const SPAWN_PATCH = (
  await import(
    pathToFileURL(path.join(REPO_ROOT, 'patch', 'patches', '98-swarm-spawn.mjs')).href
  )
).default;
const patcher = await import(
  pathToFileURL(path.join(REPO_ROOT, 'patch', 'patcher.mjs')).href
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

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'puku-swarm-patch-test-'));
process.on('exit', () => {
  try {
    fs.rmSync(TMP, { recursive: true, force: true });
  } catch {}
});

/**
 * Find the live bundle, if it is installed.
 */
function findBundle() {
  const appData = process.env.APPDATA;
  if (!appData) return null;
  const c = path.join(
    appData,
    'npm',
    'node_modules',
    '@puku',
    'puku-cli',
    'dist',
    'cli.mjs'
  );
  return fs.existsSync(c) ? c : null;
}

/**
 * A synthetic bundle carrying the exact anchor bytes both patches expect.
 *
 * The anchor bytes come from the patches' OWN exported `anchors` arrays, so
 * a hand-written fixture can never drift away from the patches.
 */
function syntheticBundle() {
  const teamsAnchor = TEAMS_PATCH.anchors[0];
  const spawnAnchor = SPAWN_PATCH.anchors[0];
  return (
    `var Zfa=()=>({}),ega=()=>({}),tga=()=>({});\n` +
    `function IHi(){return process.argv.includes("--agent-teams")}\n` +
    `function Ke(e){return e===!0||e==="1"||e==="true"||e==="yes"||e==="on"}\n` +
    `function on(e,t){return t}\n` +
    `${teamsAnchor}if(!Ke(process.env.PUKU_CLI_EXPERIMENTAL_AGENT_TEAMS)&&!IHi())return!1;` +
    `if(!on("puku_amber_flint",!0))return!1;return!0}\n` +
    `async function spawn(e,t){` +
    `  ${spawnAnchor}` +
    `  return t\n` +
    `}\n` +
    `var tools=[...tga()];\n`
  );
}

// ------------------------------------------------------------------ anchors

console.log('\n\x1b[1mswarm patches — the anchors\x1b[0m');

const BUNDLE = findBundle();

if (!BUNDLE) {
  console.log('  \x1b[90m- live-bundle checks skipped (no bundle installed)\x1b[0m');
} else {
  const liveSrc = fs.readFileSync(BUNDLE, 'utf8');

  await t('the teams anchor appears exactly once in the live bundle', () => {
    const n = liveSrc.split(TEAMS_PATCH.anchors[0]).length - 1;
    assertEqual(n, 1, 'the teams anchor count');
  });

  await t('the spawn anchor appears exactly once in the live bundle', () => {
    const n = liveSrc.split(SPAWN_PATCH.anchors[0]).length - 1;
    assertEqual(n, 1, 'the spawn anchor count');
  });

  await t('the live bundle still has the upstream no() gate', () => {
    assert(
      liveSrc.includes(
        'function no(){if(process.env.USER_TYPE==="ant")return!0;if(!Ke(process.env.PUKU_CLI_EXPERIMENTAL_AGENT_TEAMS)&&!IHi())return!1;'
      ),
      'the upstream gate changed shape'
    );
  });

  await t('the teams anchor is the real gate definition', () => {
    // The anchor must be the gate's own opening line, not somewhere
    // unrelated that happens to contain the same bytes.
    const i = liveSrc.indexOf(TEAMS_PATCH.anchors[0]);
    assert(i !== -1, 'the anchor is missing');
    const around = liveSrc.slice(i - 20, i + 120);
    assert(
      around.includes('PUKU_CLI_EXPERIMENTAL_AGENT_TEAMS'),
      `not the gate: ${around}`
    );
  });

  await t('the spawn anchor is the real spawn guard', () => {
    const i = liveSrc.indexOf(SPAWN_PATCH.anchors[0]);
    assert(i !== -1, 'the anchor is missing');
    const around = liveSrc.slice(i - 120, i + 120);
    assert(
      around.includes('Team Teams') ||
        around.includes('Agent Teams'),
      `not the spawn guard: ${around}`
    );
  });
}

await t('the two swarm patches declare no anchor conflict', () => {
  const conflicts = patcher.detectAnchorConflicts([TEAMS_PATCH, SPAWN_PATCH]);
  assertEqual(conflicts, [], 'the swarm patches conflict');
});

await t('the shipped patch set still has no anchor conflicts', () => {
  const conflicts = patcher.detectAnchorConflicts();
  assertEqual(
    conflicts,
    [],
    conflicts.map((c) => `${c.a} <-> ${c.b} (${c.detail})`).join('; ')
  );
});

// --------------------------------------------------------------- mechanics

console.log('\n\x1b[1mswarm patches — the mechanics\x1b[0m');

const fixture = syntheticBundle();

await t('the synthetic bundle carries both anchors', () => {
  for (const anchor of [...TEAMS_PATCH.anchors, ...SPAWN_PATCH.anchors]) {
    assert(fixture.includes(anchor), `missing anchor: ${anchor.slice(0, 48)}`);
  }
});

await t('the teams patch applies to the synthetic bundle', () => {
  const res = TEAMS_PATCH.apply(fixture);
  assert(res, 'the patch returned null');
  assert(res.src.length > fixture.length, 'the bundle did not grow');
});

await t('the teams patch injects its marker', () => {
  const res = TEAMS_PATCH.apply(fixture);
  assert(res.src.includes(TEAMS_PATCH.marker), 'marker missing');
});

await t('the teams patch is idempotent', () => {
  const once = TEAMS_PATCH.apply(fixture);
  assertEqual(TEAMS_PATCH.apply(once.src), null, 'the patch applied twice');
});

await t('the spawn patch applies on top of the teams patch', () => {
  const base = TEAMS_PATCH.apply(fixture).src;
  const res = SPAWN_PATCH.apply(base);
  assert(res, 'the patch returned null');
  assert(res.src.includes(SPAWN_PATCH.marker), 'marker missing');
});

await t('the spawn patch is idempotent', () => {
  const base = SPAWN_PATCH.apply(TEAMS_PATCH.apply(fixture).src).src;
  assertEqual(SPAWN_PATCH.apply(base), null, 'the patch applied twice');
});

await t('the spawn patch declares its dependency', () => {
  assertEqual(SPAWN_PATCH.dependsOn, ['swarm-teams']);
});

await t('both patches report a missing anchor', () => {
  for (const p of [TEAMS_PATCH, SPAWN_PATCH]) {
    let threw = null;
    try {
      p.apply('var x=1;');
    } catch (err) {
      threw = err;
    }
    assert(threw, `${p.name} did not throw`);
    assertEqual(threw.name, 'AnchorError', `${p.name} error name`);
  }
});

await t('both patches report a duplicated anchor', () => {
  for (const p of [TEAMS_PATCH, SPAWN_PATCH]) {
    let threw = null;
    try {
      p.apply(fixture + fixture);
    } catch (err) {
      threw = err;
    }
    assert(threw, `${p.name} did not throw`);
    assertEqual(threw.name, 'AnchorError', `${p.name} error name`);
    assert(threw.message.includes('times'), 'the message counts the hits');
  }
});

await t('the patched fixture parses', () => {
  const base = TEAMS_PATCH.apply(fixture).src;
  const res = SPAWN_PATCH.apply(base);
  const file = path.join(TMP, 'patched-fixture.mjs');
  fs.writeFileSync(file, res.src);
  const out = spawnSync(process.execPath, ['--check', file], {
    encoding: 'utf8',
  });
  assertEqual(out.status, 0, out.stderr || 'node --check failed');
});

await t('the injected helpers use names the bundle cannot collide with', () => {
  const res = TEAMS_PATCH.apply(fixture);
  for (const name of [
    'puku_powerpack_swarm_settings',
    'puku_powerpack_swarm_state',
    'puku_powerpack_swarm_teams_enabled',
    'puku_powerpack_swarm_spawn_enabled',
  ]) {
    assert(res.src.includes(name), `${name} is missing`);
  }
});

// ---------------------------------------------------------------- the gate

console.log('\n\x1b[1mswarm patches — the embedded gate\x1b[0m');

/**
 * Extract the injected helper block from a patched bundle.
 *
 * The helper is appended at the very end of the module, so it is the text
 * between the start of the helper block and the teams marker comment that
 * terminates it.
 *
 * The marker appears TWICE in the patched output — once as a trailing
 * comment on the patched gate, once at the end of the appended helper
 * block — so the LAST occurrence is the one that terminates the helper.
 */
function helperOf(patched) {
  const marker = `/*${TEAMS_PATCH.marker}*/`;
  const markerIdx = patched.lastIndexOf(marker);
  assert(markerIdx !== -1, 'the teams marker is missing');
  // Walk backwards to the start of the helper block.
  const start = patched.lastIndexOf(
    'function puku_powerpack_swarm_settings(',
    markerIdx
  );
  assert(start !== -1, 'the helper is missing');
  return patched.slice(start, markerIdx);
}

const patchedFixture = SPAWN_PATCH.apply(TEAMS_PATCH.apply(fixture).src).src;
const helper = helperOf(patchedFixture);

/**
 * Evaluate the embedded gate in a scope that mirrors the bundle's.
 *
 * `ut()` is the bundle's ESM-safe fs accessor, so the fixture provides a
 * stub that reads a settings file from a temp dir.
 */
function evaluateGate(settingsObj, env = {}) {
  const settingsDir = path.join(TMP, 'gate', `s${Math.random().toString(36).slice(2)}`);
  fs.mkdirSync(settingsDir, { recursive: true });
  fs.writeFileSync(
    path.join(settingsDir, 'settings.json'),
    typeof settingsObj === 'string' ? settingsObj : JSON.stringify(settingsObj)
  );

  const scope = `
var ut=()=>({readFileSync:(p,e)=>require_fs().readFileSync(p,e)});
function require_fs(){return fsmod}
${helper}
return {
  state:puku_powerpack_swarm_state(),
  teams:puku_powerpack_swarm_teams_enabled(),
  spawn:puku_powerpack_swarm_spawn_enabled()
};
`;
  const fn = new Function(
    'fsmod',
    'process',
    scope
  );
  return fn(fs, { env: { ...process.env, ...env, PUKU_CONFIG_DIR: settingsDir } });
}

await t('the embedded gate returns the same three states as the library', () => {
  const rows = [
    [{}, {}, 'off'],
    [{ powerpack: { swarm: { enabled: true } } }, {}, 'read-only'],
    [
      {
        powerpack: {
          swarm: {
            enabled: true,
            spawnTeammates: true,
            acknowledgeTokenCost: true,
          },
        },
      },
      {},
      'full',
    ],
    [{ powerpack: { swarm: { enabled: true } } }, { PUKU_POWERPACK_SWARM: 'off' }, 'off'],
    [{ powerpack: { swarm: { enabled: true } } }, { PUKU_POWERPACK_SWARM: 'ro' }, 'read-only'],
    [{ powerpack: { swarm: { enabled: true } } }, { PUKU_POWERPACK_SWARM: 'full' }, 'full'],
    [
      {
        powerpack: {
          swarm: {
            enabled: true,
            spawnTeammates: true,
            acknowledgeTokenCost: true,
          },
        },
      },
      { PUKU_POWERPACK_SWARM: 'off' },
      'off',
    ],
    [
      {
        powerpack: {
          swarm: {
            enabled: true,
            spawnTeammates: true,
            acknowledgeTokenCost: true,
          },
        },
      },
      { PUKU_POWERPACK_SWARM: 'maybe' },
      'off',
    ],
  ];

  for (const [s, env, expected] of rows) {
    const libState = swarm.isSwarmEnabled(s, env);
    const patchState = evaluateGate(s, env).state;
    assertEqual(
      patchState,
      expected,
      `patch gate: settings=${JSON.stringify(s)} env=${JSON.stringify(env)}`
    );
    assertEqual(
      patchState,
      libState,
      `gate disagreement: settings=${JSON.stringify(s)} env=${JSON.stringify(env)}`
    );
  }
});

await t('the embedded gate agrees with the library on the whole table', () => {
  const settingsRows = [
    {},
    { powerpack: { swarm: { enabled: true } } },
    { powerpack: { swarm: { enabled: true, spawnTeammates: true } } },
    {
      powerpack: {
        swarm: {
          enabled: true,
          acknowledgeTokenCost: true,
        },
      },
    },
    {
      powerpack: {
        swarm: {
          enabled: true,
          spawnTeammates: true,
          acknowledgeTokenCost: true,
        },
      },
    },
    { swarm: { enabled: true } },
    { powerpack: 'x' },
    { powerpack: { swarm: 'x' } },
  ];
  const envRows = [
    {},
    { PUKU_POWERPACK_SWARM: 'off' },
    { PUKU_POWERPACK_SWARM: 'read-only' },
    { PUKU_POWERPACK_SWARM: '1' },
    { PUKU_POWERPACK_SWARM: 'maybe' },
  ];
  for (const s of settingsRows) {
    for (const env of envRows) {
      const lib = swarm.isSwarmEnabled(s, env);
      const patch = evaluateGate(s, env).state;
      assertEqual(
        patch,
        lib,
        `settings=${JSON.stringify(s)} env=${JSON.stringify(env)}`
      );
    }
  }
});

await t('the embedded gate fails CLOSED on malformed settings', () => {
  const r = evaluateGate('{ not json');
  assertEqual(r.state, 'off');
  assertEqual(r.teams, false);
  assertEqual(r.spawn, false);
});

await t('the embedded gate honours PUKU_CONFIG_DIR', () => {
  // evaluateGate points PUKU_CONFIG_DIR at a temp dir with a settings file,
  // so a "full" answer proves the accessor read that file rather than
  // picking up the real user's settings.
  const r = evaluateGate({
    powerpack: {
      swarm: {
        enabled: true,
        spawnTeammates: true,
        acknowledgeTokenCost: true,
      },
    },
  });
  assertEqual(r.state, 'full');
  assertEqual(r.spawn, true);
});

await t('the teams gate is open in read-only, the spawn gate is not', () => {
  const r = evaluateGate({ powerpack: { swarm: { enabled: true } } });
  assertEqual(r.teams, true, 'the team tools should be registered');
  assertEqual(r.spawn, false, 'spawning must stay closed');
});

await t('the spawn gate opens only in "full"', () => {
  const r = evaluateGate({
    powerpack: {
      swarm: {
        enabled: true,
        spawnTeammates: true,
        acknowledgeTokenCost: true,
      },
    },
  });
  assertEqual(r.teams, true);
  assertEqual(r.spawn, true);
});

await t('the upstream env var does not open the embedded spawn gate', () => {
  // `PUKU_CLI_EXPERIMENTAL_AGENT_TEAMS=1` is upstream's own switch. The
  // toolkit deliberately does not inherit it for the spawn decision.
  const r = evaluateGate(
    { powerpack: { swarm: { enabled: false } } },
    { PUKU_CLI_EXPERIMENTAL_AGENT_TEAMS: '1' }
  );
  assertEqual(r.spawn, false);
});

// ------------------------------------------------------------- the bundle

console.log('\n\x1b[1mswarm patches — the live bundle\x1b[0m');

if (!BUNDLE) {
  console.log('  \x1b[90m- skipped (no bundle installed)\x1b[0m');
} else {
  const liveSrc = fs.readFileSync(BUNDLE, 'utf8');

  await t('both patches apply to the live bundle', () => {
    const a = TEAMS_PATCH.apply(liveSrc);
    assert(a, 'the teams patch returned null');
    const b = SPAWN_PATCH.apply(a.src);
    assert(b, 'the spawn patch returned null');
    assert(b.src.includes(TEAMS_PATCH.marker), 'the teams marker is missing');
    assert(b.src.includes(SPAWN_PATCH.marker), 'the spawn marker is missing');
  });

  await t('the patched live bundle parses', () => {
    const a = TEAMS_PATCH.apply(liveSrc);
    const b = SPAWN_PATCH.apply(a.src);
    const file = path.join(TMP, 'patched-live.mjs');
    fs.writeFileSync(file, b.src);
    const out = spawnSync(process.execPath, ['--check', file], {
      encoding: 'utf8',
    });
    assertEqual(out.status, 0, out.stderr || 'node --check failed');
  });

  await t('the patched live bundle launches', () => {
    const a = TEAMS_PATCH.apply(liveSrc);
    const b = SPAWN_PATCH.apply(a.src);

    // The bundle resolves its own node_modules by its own path, so the
    // copy has to live INSIDE dist/.
    const live = path.join(path.dirname(BUNDLE), 'cli.pp-swarm-test.mjs');
    fs.writeFileSync(live, b.src);
    try {
      const out = spawnSync(process.execPath, [live, '--version'], {
        encoding: 'utf8',
        timeout: 60000,
      });
      assertEqual(out.status, 0, out.stderr || 'the CLI did not start');
    } finally {
      try {
        fs.unlinkSync(live);
      } catch {}
    }
  });
}

// --------------------------------------------------------- the tool list

console.log('\n\x1b[1mswarm patches — the resolved tool list\x1b[0m');

if (!BUNDLE) {
  console.log('  \x1b[90m- skipped (no bundle installed)\x1b[0m');
} else {
  const liveSrc = fs.readFileSync(BUNDLE, 'utf8');

  /**
   * Run a bundle copy and dump the resolved main-loop tool list.
   *
   * `gy` is the registry filter the main loop uses to resolve the tool
   * list, so instrumenting it and dumping to stderr reveals exactly what
   * the user would see. This is the same technique used to discover the
   * `no()` blocker in the first place — turned into a regression test.
   *
   * @param {string} src      the bundle source to run
   * @param {object} env      extra environment variables
   * @returns {string[]}       the resolved tool names
   */
  function probeTools(src, env = {}) {
    // `gy` is the registry filter: it resolves the candidate tools and
    // returns the enabled ones. Replacing its body with a wrapper that
    // delegates to the original and dumps the result to stderr reveals
    // exactly what the user would see.
    const marker = 'gy=(e)=>{';
    const i = src.indexOf(marker);
    assert(i !== -1, 'the registry filter (gy) is missing from the bundle');

    const endIdx = src.indexOf('};', i);
    assert(endIdx !== -1, 'could not find the end of gy');
    const body = src.slice(i + marker.length, endIdx);

    const wrapped =
      src.slice(0, i) +
      'gy=(e)=>{var __r=(e=>{' +
      body +
      '})(e);' +
      'try{console.error("__PP_TOOLS__"+JSON.stringify(__r.map(function(s){return s&&s.name?s.name:String(s)})))}catch(__e){}' +
      'return __r};' +
      src.slice(endIdx + 2);

    // The copy has to live inside dist/ so relative node_modules resolve.
    const copy = path.join(path.dirname(BUNDLE), 'cli.pp-probe.mjs');
    fs.writeFileSync(copy, wrapped);
    try {
      const out = spawnSync(process.execPath, [copy, '--print', 'hi'], {
        encoding: 'utf8',
        timeout: 90000,
        env: { ...process.env, ...env },
      });
      const stderr = out.stderr || '';
      const m = stderr.match(/__PP_TOOLS__(\[[^\]]*\])/);
      if (!m) {
        throw new Error(
          `the probe produced no tool list\n        stderr: ${stderr.slice(0, 400)}`
        );
      }
      return JSON.parse(m[1]);
    } finally {
      try {
        fs.unlinkSync(copy);
      } catch {}
    }
  }

  let upstreamTools = null;
  let fullTools = null;
  let offTools = null;

  await t('the upstream bundle resolves its tool list', () => {
    upstreamTools = probeTools(liveSrc);
    assert(upstreamTools.length > 0, 'no tools were resolved');
  });

  await t('upstream does NOT ship TeamCreate for an ordinary user', () => {
    assert(
      !upstreamTools.includes('TeamCreate'),
      `upstream leaked TeamCreate: ${upstreamTools.join(', ')}`
    );
    assert(!upstreamTools.includes('TeamDelete'), 'upstream leaked TeamDelete');
  });

  await t('upstream DOES ship the Agent tool already', () => {
    // This is the finding that overturned the original design: the Agent
    // tool already reaches the main loop. If this ever stops being true,
    // the swarm patches would need a third layer.
    assert(
      upstreamTools.includes('Agent'),
      `Agent is missing: ${upstreamTools.join(', ')}`
    );
  });

  await t('the patched bundle with the gate OFF is identical to upstream', () => {
    const patched = SPAWN_PATCH.apply(TEAMS_PATCH.apply(liveSrc).src).src;
    offTools = probeTools(patched, { PUKU_POWERPACK_SWARM: 'off' });
    assertEqual(
      offTools.sort(),
      upstreamTools.slice().sort(),
      'the off gate changed the tool list'
    );
  });

  await t('the patched bundle with the gate FULL registers TeamCreate', () => {
    const patched = SPAWN_PATCH.apply(TEAMS_PATCH.apply(liveSrc).src).src;
    fullTools = probeTools(patched, { PUKU_POWERPACK_SWARM: 'full' });
    assert(
      fullTools.includes('TeamCreate'),
      `TeamCreate is missing: ${fullTools.join(', ')}`
    );
    assert(
      fullTools.includes('TeamDelete'),
      `TeamDelete is missing: ${fullTools.join(', ')}`
    );
  });

  await t('the patched bundle with the gate FULL keeps every upstream tool', () => {
    assert(fullTools && upstreamTools, 'the probes did not run');
    for (const tool of upstreamTools) {
      assert(
        fullTools.includes(tool),
        `${tool} disappeared when the gate opened`
      );
    }
  });

  await t('the patched bundle with the gate READ-ONLY registers the team tools', () => {
    // Read-only means the team tools, the mailbox and the task list work.
    // Only SPAWNING is refused, and that is guarded separately.
    const patched = SPAWN_PATCH.apply(TEAMS_PATCH.apply(liveSrc).src).src;
    const roTools = probeTools(patched, { PUKU_POWERPACK_SWARM: 'read-only' });
    assert(
      roTools.includes('TeamCreate'),
      `TeamCreate is missing in read-only: ${roTools.join(', ')}`
    );
    assert(
      roTools.includes('TeamDelete'),
      `TeamDelete is missing in read-only: ${roTools.join(', ')}`
    );
  });

  await t('the READ-ONLY and FULL tool lists are the same', () => {
    // Read-only differs from full only in the SPAWN decision, not in which
    // tools are visible. If these ever diverge, the visibility gate and the
    // spawn gate have drifted apart.
    const patched = SPAWN_PATCH.apply(TEAMS_PATCH.apply(liveSrc).src).src;
    const roTools = probeTools(patched, { PUKU_POWERPACK_SWARM: 'read-only' });
    const full = probeTools(patched, { PUKU_POWERPACK_SWARM: 'full' });
    assertEqual(
      roTools.slice().sort(),
      full.slice().sort(),
      'read-only and full resolve to different tools'
    );
  });

  await t('the kill switch restores upstream behaviour exactly', () => {
    // With PUKU_POWERPACK_SWARM=off the teams helper returns false, so the
    // registration site collapses to the upstream expression.
    const patched = SPAWN_PATCH.apply(TEAMS_PATCH.apply(liveSrc).src).src;
    const off = probeTools(patched, { PUKU_POWERPACK_SWARM: 'off' });
    assert(!off.includes('TeamCreate'), 'TeamCreate leaked through the kill switch');
    assertEqual(off.slice().sort(), upstreamTools.slice().sort());
  });
}

// ------------------------------------------------------------ the regression

console.log('\n\x1b[1mswarm patches — the upstream guard is intact\x1b[0m');

if (!BUNDLE) {
  console.log('  \x1b[90m- skipped (no bundle installed)\x1b[0m');
} else {
  const liveSrc = fs.readFileSync(BUNDLE, 'utf8');
  const patched = SPAWN_PATCH.apply(TEAMS_PATCH.apply(liveSrc).src).src;

  await t('the Nie set literal is byte-identical after patching', () => {
    // `Nie` is the set that strips "Agent" for a teammate, so a teammate
    // cannot spawn another teammate. It must NOT be touched.
    const start = liveSrc.indexOf('Nie=new Set([');
    assert(start !== -1, 'the Nie literal is missing from the bundle');
    const end = liveSrc.indexOf('])', start);
    const literal = liveSrc.slice(start, end + 2);
    assert(
      patched.includes(literal),
      'the Nie literal was changed by the swarm patches'
    );
  });

  await t('the NHt function is byte-identical after patching', () => {
    // `NHt` is where `Nie` is consulted. It must not be touched either.
    const start = liveSrc.indexOf('function NHt(');
    assert(start !== -1, 'the NHt function is missing from the bundle');
    let depth = 0;
    let end = -1;
    for (let i = start; i < liveSrc.length; i++) {
      const c = liveSrc[i];
      if (c === '{') depth++;
      if (c === '}') {
        depth--;
        if (depth === 0) {
          end = i + 1;
          break;
        }
      }
    }
    assert(end !== -1, 'could not find the end of NHt');
    const body = liveSrc.slice(start, end);
    assert(
      patched.includes(body),
      'the NHt function was changed by the swarm patches'
    );
  });

  await t('the upstream gate body survives outside the patched opening', () => {
    // The teams patch prepends one line to `no()`. Everything after it must
    // still be the upstream gate, so the env vars remain an additional way
    // in and the amber-flint tier still applies.
    assert(
      patched.includes(
        'if(!Ke(process.env.PUKU_CLI_EXPERIMENTAL_AGENT_TEAMS)&&!IHi())return!1;if(!on("puku_amber_flint",!0))return!1;return!0}'
      ),
      'the upstream gate body was changed'
    );
  });

  await t('the teams helper is checked BEFORE the upstream conditions', () => {
    const i = patched.indexOf('function no(){');
    assert(i !== -1, 'the gate is missing');
    const opening = patched.slice(i, i + 200);
    assert(
      opening.indexOf('puku_powerpack_swarm_teams_enabled()') <
        opening.indexOf('process.env.USER_TYPE==="ant"'),
      'the helper is not checked first'
    );
  });

  await t('the spawn guard now consults the spawn helper', () => {
    const i = patched.indexOf('if(i&&!puku_powerpack_swarm_spawn_enabled())');
    assert(i !== -1, 'the spawn guard was not patched');
    const around = patched.slice(i, i + 300);
    assert(
      !around.includes('!no()'),
      `the old guard survived: ${around.slice(0, 80)}`
    );
  });

  await t('the spawn error message names the fix', () => {
    assert(
      patched.includes('puku-powerpack swarm enable --full'),
      'the error message does not say how to fix it'
    );
  });

  await t('the upstream "teammates cannot spawn teammates" guard is intact', () => {
    assert(
      patched.includes(
        'Teammates cannot spawn other teammates — the team roster is flat.'
      ),
      'the flat-roster guard was removed'
    );
  });
}

// ------------------------------------------------------------- the /pp surface

console.log('\n\x1b[1mswarm patches — the /pp swarm surface\x1b[0m');

const MODE_PATCH = (
  await import(
    pathToFileURL(path.join(REPO_ROOT, 'patch', 'patches', '10-mode-command.mjs')).href
  )
).default;

/**
 * The /pp surface lives in a DIFFERENT patch from the two swarm patches, so
 * it needs its own checks. The rendered report must agree with
 * lib/swarm.mjs on the gate state — a disagreement here would tell the user
 * the swarm is on when the bundle says it is off.
 */
function extractBalanced(src, startMarker) {
  const i = src.indexOf(startMarker);
  assert(i !== -1, `${startMarker} is missing`);
  let depth = 0;
  let started = false;
  for (let j = i; j < src.length; j++) {
    const c = src[j];
    if (c === '{') {
      depth++;
      started = true;
    } else if (c === '}') {
      depth--;
      if (started && depth === 0) return src.slice(i, j + 1);
    }
  }
  throw new Error(`unbalanced braces after ${startMarker}`);
}

/**
 * Build the /pp swarm scope from the mode patch's IMPL, then render the
 * report against a given settings object and config dir.
 */
function ppScope() {
  const src = MODE_PATCH.__testImpl || '';
  assert(src.length > 0, 'the mode patch does not expose its IMPL');
  return (
    extractBalanced(src, 'function swarmGateState(') +
    '\n' +
    extractBalanced(src, 'function swarmConfigDir(') +
    '\n' +
    extractBalanced(src, 'function swarmReport(') +
    '\nreturn swarmReport();\n'
  );
}

function renderPP(scope, configDir, settings) {
  if (settings) {
    fs.writeFileSync(
      path.join(configDir, 'settings.json'),
      JSON.stringify(settings, null, 2)
    );
  } else {
    try {
      fs.unlinkSync(path.join(configDir, 'settings.json'));
    } catch {}
  }
  const env = { ...process.env, PUKU_CONFIG_DIR: configDir };
  const fn = new Function('process', 'ut', scope);
  return fn(
    { env },
    () => ({
      existsSync: (p) => fs.existsSync(p),
      readFileSync: (p, e) => fs.readFileSync(p, e),
      readdirSync: (p) => fs.readdirSync(p),
    })
  );
}

if (MODE_PATCH.__testImpl) {
  const scope = ppScope();
  const PP_CFG = fs.mkdtempSync(path.join(TMP, 'ppcfg-'));
  fs.mkdirSync(path.join(PP_CFG, 'teams'), { recursive: true });

  await t('the /pp surface exposes a swarm report', () => {
    const out = renderPP(scope, PP_CFG, null);
    assert(out.includes('Swarm (agent teams)'), 'the report has no title');
    assert(out.includes('- gate: off'), 'the gate line is missing');
  });

  await t('the /pp report shows the read-only gate', () => {
    const out = renderPP(scope, PP_CFG, {
      powerpack: { swarm: { enabled: true } },
    });
    assert(out.includes('- gate: **read-only**'), 'the gate line is wrong');
    assert(
      out.includes('swarm enable --full'),
      'the read-only report does not say how to go full'
    );
  });

  await t('the /pp report shows the full gate', () => {
    const out = renderPP(scope, PP_CFG, {
      powerpack: {
        swarm: { enabled: true, spawnTeammates: true, acknowledgeTokenCost: true },
      },
    });
    assert(out.includes('- gate: **full**'), 'the gate line is wrong');
  });

  await t('the /pp report lists the teams on disk', () => {
    fs.writeFileSync(
      path.join(PP_CFG, 'teams', 'alpha.swarm.json'),
      JSON.stringify({ name: 'alpha', teammates: [{ name: 'a' }, { name: 'b' }] })
    );
    const out = renderPP(scope, PP_CFG, {
      powerpack: {
        swarm: { enabled: true, spawnTeammates: true, acknowledgeTokenCost: true },
      },
    });
    assert(out.includes('- teams: 1'), 'the team count is wrong');
    assert(out.includes('`alpha`'), 'the team name is missing from the table');
    try {
      fs.unlinkSync(path.join(PP_CFG, 'teams', 'alpha.swarm.json'));
    } catch {}
  });

  await t('the /pp report and lib/swarm.mjs agree on the gate', () => {
    const cases = [
      [null, 'off'],
      [{ powerpack: { swarm: { enabled: true } } }, 'read-only'],
      [
        {
          powerpack: {
            swarm: {
              enabled: true,
              spawnTeammates: true,
              acknowledgeTokenCost: true,
            },
          },
        },
        'full',
      ],
      [
        {
          powerpack: {
            swarm: { enabled: true, spawnTeammates: true, acknowledgeTokenCost: false },
          },
        },
        'read-only',
      ],
      [{ powerpack: { swarm: { enabled: false } } }, 'off'],
    ];
    for (const [settings, expected] of cases) {
      const libState = swarm.isSwarmEnabled(settings || {});
      assertEqual(libState, expected, `lib/swarm.mjs for ${JSON.stringify(settings)}`);
      const out = renderPP(scope, PP_CFG, settings);
      const line = out.split('\n').find((l) => l.startsWith('- gate:'));
      const ppState = line.includes('**full**')
        ? 'full'
        : line.includes('**read-only**')
          ? 'read-only'
          : 'off';
      assertEqual(ppState, expected, `the /pp report for ${JSON.stringify(settings)}`);
    }
  });

  await t('the /pp report survives a corrupt team definition', () => {
    fs.writeFileSync(
      path.join(PP_CFG, 'teams', 'broken.swarm.json'),
      '{ this is not json'
    );
    const out = renderPP(scope, PP_CFG, {
      powerpack: {
        swarm: { enabled: true, spawnTeammates: true, acknowledgeTokenCost: true },
      },
    });
    assert(out.includes('- gate: **full**'), 'a corrupt file broke the report');
    try {
      fs.unlinkSync(path.join(PP_CFG, 'teams', 'broken.swarm.json'));
    } catch {}
  });

  await t('the /pp report survives a missing config dir', () => {
    const out = renderPP(scope, path.join(PP_CFG, 'does-not-exist'), null);
    assert(out.includes('- gate: off'), 'a missing config dir broke the report');
  });

  await t('the mode patch registers the swarm subcommand', () => {
    const src = MODE_PATCH.__testImpl || '';
    assert(
      src.includes('if (sub === "swarm"'),
      'the dispatcher branch is missing'
    );
    assert(src.includes('value: swarmReport()'), 'the report is not dispatched');
  });

  await t('the mode patch advertises /pp swarm in its help', () => {
    const src = MODE_PATCH.__testImpl || '';
    assert(src.includes('/pp swarm'), 'the help entry is missing');
  });

  await t('the mode patch lists swarm among the recognised heads', () => {
    const src = MODE_PATCH.__testImpl || '';
    const i = src.indexOf('var PP_HEADS = [');
    assert(i !== -1, 'PP_HEADS is missing');
    const head = src.slice(i, src.indexOf('];', i));
    assert(head.includes('"swarm"'), 'swarm is not in PP_HEADS');
  });

  // ---- /pp theme (the pre-existing advertised-but-missing subcommand) ----

  const themeScope =
    extractBalanced(MODE_PATCH.__testImpl, 'function themeReport(') +
    '\nreturn themeReport();\n';

  function renderTheme(presetHelper, env) {
    const fn = new Function('process', 'pukuPowerpackThemePresets', themeScope);
    return fn(
      { env: { ...process.env, ...(env || {}) } },
      presetHelper
    );
  }

  await t('the /pp theme report exists', () => {
    const out = renderTheme(undefined, {});
    assert(out.includes('**Themes**'), 'the report has no title');
  });

  await t('/pp theme says when the presets are disabled', () => {
    const out = renderTheme(undefined, { PUKU_POWERPACK_THEMES: 'off' });
    assert(out.includes('disabled'), 'the disabled state is not reported');
  });

  await t('/pp theme says when the patch is not applied', () => {
    const out = renderTheme(undefined, {});
    assert(out.includes('not installed'), 'the missing-patch state is not reported');
  });

  await t('/pp theme lists the presets when the patch is applied', () => {
    const out = renderTheme(() => ({ names: ['pp-ghostty-dark', 'pp-solarized-dark'] }), {});
    assert(out.includes('2'), 'the preset count is wrong');
    assert(out.includes('pp-ghostty-dark'), 'a preset name is missing');
    assert(out.includes('pp-solarized-dark'), 'a preset name is missing');
  });

  await t('the mode patch registers the theme subcommand', () => {
    const src = MODE_PATCH.__testImpl || '';
    assert(src.includes('if (sub === "theme")'), 'the dispatcher branch is missing');
  });

  await t('the mode patch lists theme among the recognised heads', () => {
    const src = MODE_PATCH.__testImpl || '';
    const i = src.indexOf('var PP_HEADS = [');
    const head = src.slice(i, src.indexOf('];', i));
    assert(head.includes('"theme"'), 'theme is not in PP_HEADS');
  });
} else {
  await t('the mode patch exposes its IMPL for testing', () => {
    throw new Error('MODE_PATCH.__testImpl is missing');
  });
}

// ---------------------------------------------------------------- report

console.log('');
if (failed === 0) {
  console.log(`  \x1b[32m✓ ${passed} swarm-patch checks passed\x1b[0m`);
  console.log('');
  process.exit(0);
}

console.log(`  \x1b[31m✗ ${failed} of ${passed + failed} checks failed\x1b[0m`);
for (const f of failures) {
  console.log(`    ${f.name}: ${f.err.message}`);
}
console.log('');
process.exit(1);
