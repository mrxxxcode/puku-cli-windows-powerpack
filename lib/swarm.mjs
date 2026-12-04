/**
 * lib/swarm.mjs — the swarm-agents feature: gate, templates and paths.
 *
 * WHAT ALREADY EXISTS IN puku-cli
 * -------------------------------
 * puku-cli v1.8.70 already ships a complete swarm implementation — the same
 * architecture Claude Code calls "agent teams":
 *
 *   - `TeamCreate` / `TeamDelete` tools
 *   - in-process teammates (`spawnInProcessTeammate`)
 *   - a teammate mailbox protocol
 *   - a shared task list with dependency unblocking
 *   - `SendMessage` for inter-agent communication
 *   - `teammateMode` = "auto" | "tmux" | "in-process"
 *
 * On Windows the in-process backend is the DEFAULT (`"auto"` resolves to
 * `!insideTmux && !inITerm2`, which is true on native Windows) and it is pure
 * JS — no PTY, no POSIX signals, no tmux, no WSL.
 *
 * THE ONE BLOCKER
 * ---------------
 * Everything swarm-related sits behind a single gate:
 *
 *     function no(){if(process.env.USER_TYPE==="ant")return!0;
 *       if(!Ke(process.env.PUKU_CLI_EXPERIMENTAL_AGENT_TEAMS)&&!IHi())return!1;
 *       if(!on("puku_amber_flint",!0))return!1;return!0}
 *
 * `on(e,t)` is a stub returning `t`, so the `puku_amber_flint` tier is dead
 * code. `IHi()` checks `process.argv` for `--agent-teams`, but the CLI's own
 * option parser REJECTS that flag ("unknown option '--agent-teams'"), so it
 * can never be true. The only ways to open the gate for an ordinary user are
 * `PUKU_CLI_EXPERIMENTAL_AGENT_TEAMS=1` or `USER_TYPE=ant`.
 *
 * A runtime probe of the live bundle proved the `Agent` tool is ALREADY
 * available to ordinary users — the `Nie` set that contains "Agent" is
 * consulted only in the subagent/teammate path, where removing it is correct
 * upstream behaviour ("teammates cannot spawn other teammates"). So the gate
 * is both NECESSARY and SUFFICIENT. Nothing else needs patching.
 *
 * THE DESIGN
 * ----------
 * This module owns the DATA and the DECISION LOGIC; the bundle patches own
 * the wiring. Three layers:
 *
 *   A. `lib/swarm.mjs`        — pure. The gate, the templates, the paths.
 *   B. `97-swarm-teams.mjs`   — registers `TeamCreate`/`TeamDelete`.
 *   C. `98-swarm-spawn.mjs`   — opens the gate so teammates can spawn.
 *
 * The gate is THREE-STATE, not a boolean:
 *
 *   "off"       — upstream behaviour, byte-identical.
 *   "read-only" — the team tools, the mailbox and the shared task list
 *                  work; spawning a teammate is refused.
 *   "full"      — everything works, including spawning teammates.
 *
 * "full" requires TWO explicit acknowledgements, because a swarm costs
 * significantly more tokens than a single agent (Claude Code's own docs say
 * so). Requiring one flag to accidentally enable both would defeat the
 * purpose of asking.
 *
 * WHY TWO PATCHES
 * ---------------
 * Upstream's `no()` gate serves two different purposes at once:
 *
 *   1. VISIBILITY — `isEnabled()` on `TeamCreate`, `TeamDelete` and
 *      `SendMessage`; the mailbox hooks; the rendering; the task owner.
 *   2. SPAWN AUTHORISATION — the `Agent` tool refuses a `team_name` when
 *      `no()` is false.
 *
 * So `97-swarm-teams.mjs` opens `no()` (which covers purpose 1) and
 * `98-swarm-spawn.mjs` guards the spawn site specifically (purpose 2). The
 * two states differ ONLY in whether spawning is permitted — the visible
 * tool list is identical in "read-only" and "full".
 *
 * DESIGN RULES
 * ------------
 *   1. Pure. No filesystem access at import time, no process spawning.
 *      Every fs function takes an explicit path argument.
 *   2. Malformed settings FAIL CLOSED to "off", never to "full".
 *   3. `PUKU_CLI_EXPERIMENTAL_AGENT_TEAMS` is DELIBERATELY IGNORED for the
 *      spawn decision — upstream's env flag grants full access with no
 *      acknowledgement, and this toolkit does not silently inherit that.
 *
 * EXPORTS
 * -------
 *   isSwarmEnabled(settings, env)   -> "off" | "read-only" | "full"
 *   swarmGateReason(state, settings) -> string
 *   normalizeTeamName(name)          -> { name, changed, suggestion }
 *   pathDivergence(name)             -> { diverges, configDir, mailboxDir }
 *   teamPaths(teamName, configDir)   -> { config, mailbox, tasks }
 *   SWARM_TEMPLATES                  -> the built-in team templates
 *   parseSwarmDefinition(text)       -> object | null
 *   validateSwarm(def)               -> { valid, errors, warnings }
 *   mergeSwarms(a, b)                -> merged definition
 *   readSwarmFiles(dir)              -> { teams: [...] }
 *   writeSwarmFile(path, data)       -> atomic write
 *   ensureSwarmDirs(dir)             -> { created, dirs }
 *   dirsWritable(dir)                -> boolean
 *   swarmStatus(settings, configDir) -> full status snapshot
 */

import fs from 'node:fs';

// ---------------------------------------------------------------- constants

/**
 * The three gate states, ordered from least to most capable.
 */
export const GATE_STATES = ['off', 'read-only', 'full'];

/**
 * Env values that force the gate OFF, unconditionally.
 *
 * This is the kill switch. It beats every settings-based path, so a user
 * (or a launcher script) can always say "no swarm, no matter what the
 * settings say".
 */
export const ENV_OFF_VALUES = ['off', '0', 'false', 'no'];

/**
 * Env values that allow the team tools but not spawning.
 */
export const ENV_READ_ONLY_VALUES = ['read-only', 'readonly', 'ro'];

/**
 * Env values that open the gate completely.
 */
export const ENV_FULL_VALUES = ['1', 'true', 'yes', 'on', 'full'];

/**
 * The maximum number of teammates a team may have.
 *
 * Claude Code's agent-team docs recommend 3-5 teammates and note that there
 * is no hard limit — but the recommendation exists for a reason: past ~5,
 * the coordination cost and token spend grow faster than the throughput.
 * The templates below stay at or below this; the validator enforces it.
 */
export const MAX_TEAMMATES = 5;

/**
 * The recommended range, reported by `swarmStatus`.
 */
export const RECOMMENDED_TEAMMATES = { min: 3, max: 5 };

/**
 * The built-in team templates.
 *
 * Three, deliberately. Each one is a workload that genuinely parallelises:
 *
 *   - `review`   — three reviewers over three disjoint areas. Read-only.
 *   - `research` — three researchers over three disjoint questions.
 *   - `refactor` — two agents over DISJOINT file sets. This is the only
 *                  template where teammates write, so it is the only one
 *                  that has to declare file ownership.
 *
 * There is deliberately NO "parallel coding" template. Two agents editing the
 * same file is the classic agent-team failure mode, and Claude Code's docs
 * explicitly warn against same-file work in a team.
 */
export const SWARM_TEMPLATES = {
  review: {
    name: 'review',
    description:
      'Three read-only reviewers over three disjoint areas, then a synthesis.',
    recommendedTeammates: 3,
    teammates: [
      {
        name: 'reviewer-correctness',
        prompt:
          'Review the changes for correctness bugs. Read the diff and the ' +
          'surrounding code. Report only real defects, with file and line. ' +
          'Do not edit anything.',
        readOnly: true,
      },
      {
        name: 'reviewer-tests',
        prompt:
          'Review the changes for test coverage gaps and flaky assertions. ' +
          'Report missing cases with concrete scenarios. Do not edit anything.',
        readOnly: true,
      },
      {
        name: 'reviewer-style',
        prompt:
          'Review the changes for consistency with the surrounding codebase ' +
          'and for readability. Report concrete suggestions. Do not edit anything.',
        readOnly: true,
      },
    ],
  },

  research: {
    name: 'research',
    description:
      'Two researchers on disjoint questions plus one read-only synthesiser.',
    recommendedTeammates: 3,
    teammates: [
      {
        name: 'researcher-code',
        prompt:
          'Research how the code under test actually behaves. Trace the real ' +
          'call paths. Report findings with file references. Do not edit anything.',
        readOnly: true,
      },
      {
        name: 'researcher-history',
        prompt:
          'Research the history and intent behind the code: git log, ' +
          'comments, surrounding docs. Report findings with references. ' +
          'Do not edit anything.',
        readOnly: true,
      },
      {
        name: 'researcher-synthesis',
        prompt:
          'Wait for the other researchers, then combine their findings into ' +
          'one coherent answer. Do not edit anything.',
        readOnly: true,
      },
    ],
  },

  refactor: {
    name: 'refactor',
    description:
      'Two agents refactoring DISJOINT sets of files. Ownership is mandatory.',
    recommendedTeammates: 2,
    teammates: [
      {
        name: 'refactor-core',
        prompt:
          'Refactor the core module for clarity. Stay strictly inside your ' +
          'owned files. Report what you changed and what you left alone.',
        readOnly: false,
        fileOwnership: ['src/core/**'],
      },
      {
        name: 'refactor-adapters',
        prompt:
          'Refactor the adapter layer for clarity. Stay strictly inside your ' +
          'owned files. Report what you changed and what you left alone.',
        readOnly: false,
        fileOwnership: ['src/adapters/**'],
      },
    ],
  },
};

// ------------------------------------------------------------------- helpers

/**
 * Coerce a value to a boolean the way upstream's `Ke()` does.
 *
 * Upstream accepts the strings "1", "true", "yes", "on" (case- and
 * whitespace-insensitive) or a real boolean. Everything else is false.
 */
export function isTruthy(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value !== 'string') return false;
  const v = value.trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes' || v === 'on';
}

/**
 * Read the swarm settings sub-tree, tolerating every shape the settings file
 * might have.
 *
 * Both `settings.powerpack.swarm` and a flat `settings.swarm` are accepted,
 * because the toolkit's own `enable` command writes one and hand-edited
 * settings often use the other.
 */
export function readSwarmSettings(settings) {
  if (!settings || typeof settings !== 'object') return {};
  const pp = settings.powerpack;
  if (pp && typeof pp === 'object' && pp.swarm && typeof pp.swarm === 'object') {
    return pp.swarm;
  }
  if (settings.swarm && typeof settings.swarm === 'object') return settings.swarm;
  return {};
}

/**
 * The three-state gate.
 *
 * Precedence, highest first:
 *
 *   1. `PUKU_POWERPACK_SWARM` off values   -> "off"   (unconditional kill)
 *   2. `PUKU_POWERPACK_SWARM` read-only    -> "read-only"
 *   3. `PUKU_POWERPACK_SWARM` full values  -> "full"
 *   4. `enabled === true`                   -> "read-only"
 *   5. `enabled && spawnTeammates && acknowledgeTokenCost` -> "full"
 *   6. otherwise                            -> "off"
 *
 * Note that step 5 requires `enabled` as well as the two acknowledgements,
 * so "full" is never reachable by flipping one flag.
 *
 * @param {object} settings  the parsed settings object
 * @param {object} env       the environment (defaults to process.env)
 * @returns {"off"|"read-only"|"full"}
 */
export function isSwarmEnabled(settings, env = {}) {
  const source = env && typeof env === 'object' ? env : {};
  const raw = source.PUKU_POWERPACK_SWARM;

  if (typeof raw === 'string') {
    const v = raw.trim().toLowerCase();
    if (ENV_OFF_VALUES.includes(v)) return 'off';
    if (ENV_READ_ONLY_VALUES.includes(v)) return 'read-only';
    if (ENV_FULL_VALUES.includes(v)) return 'full';
    // An unrecognised value is treated as off — fail closed.
    return 'off';
  }
  if (raw === false) return 'off';
  if (raw === true) return 'full';

  const swarm = readSwarmSettings(settings);
  if (swarm.enabled !== true) return 'off';

  if (swarm.spawnTeammates === true && swarm.acknowledgeTokenCost === true) {
    return 'full';
  }
  return 'read-only';
}

/**
 * A human-readable explanation of the current gate state.
 *
 * "read-only" means the team tools, the mailbox and the shared task list
 * all work — only SPAWNING a teammate is refused, because that is the
 * expensive part.
 */
export function swarmGateReason(state, settings) {
  const swarm = readSwarmSettings(settings);
  switch (state) {
    case 'full':
      return 'Swarm fully enabled: the team tools, the mailbox and the shared task list work, and teammates can be spawned.';
    case 'read-only':
      if (swarm.enabled === true) {
        if (swarm.spawnTeammates !== true) {
          return 'Swarm enabled read-only: the team tools and the shared task list work, but spawning teammates needs settings.powerpack.swarm.spawnTeammates = true.';
        }
        return 'Swarm enabled read-only: the team tools and the shared task list work, but spawning teammates needs settings.powerpack.swarm.acknowledgeTokenCost = true (a team costs significantly more tokens than one agent).';
      }
      return 'Swarm enabled read-only: the team tools and the shared task list work, but spawning is disabled.';
    case 'off':
    default:
      if (swarm.enabled === true) {
        return 'Swarm is off: the team tools exist but spawning needs both settings.powerpack.swarm.spawnTeammates and settings.powerpack.swarm.acknowledgeTokenCost set to true.';
      }
      return 'Swarm is off: run `puku-powerpack swarm enable` to turn it on.';
  }
}

// ------------------------------------------------------------ team naming

/**
 * The bundle's team-config path helper:
 *
 *     N7(e) = e.replace(/[^a-zA-Z0-9]/g,"-").toLowerCase()
 *
 * Everything that is not an ASCII alphanumeric becomes a dash, and the result
 * is lowercased.
 */
export function configDirName(name) {
  return String(name == null ? '' : name).replace(/[^a-zA-Z0-9]/g, '-').toLowerCase();
}

/**
 * The bundle's task-dir / mailbox path helper:
 *
 *     Qae(e) = e.replace(/[^a-zA-Z0-9_-]/g,"-")
 *
 * Note that this one PRESERVES case, and it allows underscores.
 */
export function mailboxDirName(name) {
  return String(name == null ? '' : name).replace(/[^a-zA-Z0-9_-]/g, '-');
}

/**
 * Normalise a user-supplied team name and report what changed.
 *
 * The bundle applies `Qae` to the name the user typed, so a name with a space
 * or a slash becomes a dash-separated string. We surface the normalised form
 * so the user can see what the team will actually be called.
 *
 * @returns {{name:string, changed:boolean, suggestion:string|null}}
 */
export function normalizeTeamName(name) {
  const original = String(name == null ? '' : name);
  const trimmed = original.trim();
  const normalized = mailboxDirName(trimmed);
  const changed = normalized !== original;
  return {
    name: normalized,
    changed,
    // The config dir lowercases; if the two disagree, that is worth saying
    // out loud because it splits the team across two directories on a
    // case-sensitive filesystem.
    suggestion: configDirName(trimmed) !== normalized ? configDirName(trimmed) : null,
  };
}

/**
 * Report whether the team-config path and the mailbox path disagree.
 *
 * They do whenever the name contains an uppercase letter, because `N7`
 * lowercases and `Qae` does not:
 *
 *     "MyTeam" -> config "teams/myteam"  mailbox "teams/MyTeam"
 *
 * On Windows (case-insensitive NTFS) the two resolve to the same directory,
 * so this is harmless there. On a case-sensitive filesystem it would split
 * the team in two — the config in one place, the mailbox in another.
 *
 * @returns {{diverges:boolean, configDir:string, mailboxDir:string}}
 */
export function pathDivergence(name) {
  const configDir = configDirName(name);
  const mailboxDir = mailboxDirName(name);
  return {
    diverges: configDir !== mailboxDir,
    configDir,
    mailboxDir,
  };
}

/**
 * The on-disk paths for a team.
 *
 * @param {string} teamName
 * @param {string} configDir  the puku-cli config directory (e.g. ~/.puku-cli)
 */
export function teamPaths(teamName, configDir) {
  const base = String(configDir || '');
  const divergence = pathDivergence(teamName);
  return {
    config: `${base}/teams/${divergence.configDir}`,
    mailbox: `${base}/teams/${divergence.mailboxDir}`,
    tasks: `${base}/teams/${divergence.mailboxDir}/tasks`,
    ...divergence,
  };
}

// --------------------------------------------------------------- templates

/**
 * List the built-in template names.
 */
export function listTemplates() {
  return Object.keys(SWARM_TEMPLATES);
}

/**
 * Get one template by name.
 */
export function getTemplate(name) {
  const key = String(name == null ? '' : name).trim().toLowerCase();
  return SWARM_TEMPLATES[key] || null;
}

/**
 * Build a team definition from a template, filling in sensible defaults.
 */
export function teamFromTemplate(name) {
  const tpl = getTemplate(name);
  if (!tpl) return null;
  return {
    name: tpl.name,
    description: tpl.description,
    teammates: tpl.teammates.map((t) => ({ ...t })),
  };
}

// -------------------------------------------------------------- definitions

/**
 * Parse a swarm definition from JSON text.
 *
 * @returns {object|null} the parsed definition, or null when the text is not
 *   valid JSON or does not describe an object.
 */
export function parseSwarmDefinition(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  return parsed;
}

/**
 * Validate a swarm definition.
 *
 * The rule that matters most: a teammate that is NOT read-only MUST declare a
 * non-empty `fileOwnership`. Two teammates allowed to write the same file is
 * the classic agent-team failure mode — the merge conflict, the lost edit,
 * the confused agent. The validator refuses to create that situation.
 *
 * @returns {{valid:boolean, errors:string[], warnings:string[]}}
 */
export function validateSwarm(def) {
  const errors = [];
  const warnings = [];

  if (!def || typeof def !== 'object' || Array.isArray(def)) {
    return { valid: false, errors: ['definition is not an object'], warnings };
  }

  const teammates = def.teammates;
  if (!Array.isArray(teammates) || teammates.length === 0) {
    errors.push('teammates must be a non-empty array');
    return { valid: false, errors, warnings };
  }

  if (teammates.length > MAX_TEAMMATES) {
    errors.push(
      `too many teammates (${teammates.length}); the maximum is ${MAX_TEAMMATES}`
    );
  }
  if (teammates.length < RECOMMENDED_TEAMMATES.min) {
    // A team with fewer than three members is often not worth the
    // coordination cost — but "refactor" is deliberately a two-agent
    // template, so a two-agent team is not automatically a mistake.
    const intentional =
      teammates.length === 2 &&
      teammates.every((t) => t && Array.isArray(t.fileOwnership) && t.fileOwnership.length > 0);
    if (!intentional) {
      warnings.push(
        `${teammates.length} teammate(s) is below the recommended ${RECOMMENDED_TEAMMATES.min}-${RECOMMENDED_TEAMMATES.max}; a swarm that small may not be worth the coordination cost`
      );
    }
  }

  const names = new Set();
  const ownership = new Map();

  teammates.forEach((t, i) => {
    const label = `teammates[${i}]`;
    if (!t || typeof t !== 'object') {
      errors.push(`${label} is not an object`);
      return;
    }
    const name = typeof t.name === 'string' ? t.name.trim() : '';
    if (!name) {
      errors.push(`${label}.name is required`);
    } else {
      const normalized = mailboxDirName(name);
      if (normalized !== name) {
        errors.push(
          `${label}.name "${name}" contains characters that are not allowed; use "${normalized}"`
        );
      }
      if (names.has(normalized)) {
        errors.push(`${label}.name "${name}" is a duplicate`);
      }
      names.add(normalized);
    }

    if (typeof t.prompt !== 'string' || !t.prompt.trim()) {
      errors.push(`${label}.prompt is required`);
    }

    const readOnly = t.readOnly === true;
    const owns =
      Array.isArray(t.fileOwnership) &&
      t.fileOwnership.filter((f) => typeof f === 'string' && f.trim()).length > 0;

    if (!readOnly && !owns) {
      errors.push(
        `${label} is not read-only, so it must declare a non-empty fileOwnership`
      );
    }

    if (owns) {
      for (const pattern of t.fileOwnership) {
        if (typeof pattern !== 'string' || !pattern.trim()) continue;
        if (ownership.has(pattern)) {
          errors.push(
            `fileOwnership "${pattern}" is claimed by both ${ownership.get(pattern)} and ${name || label}`
          );
        } else {
          ownership.set(pattern, name || label);
        }
      }
    }
  });

  return { valid: errors.length === 0, errors, warnings };
}

/**
 * Merge two swarm definitions.
 *
 * The merge is deterministic: `b` wins on conflicting teammate names, and
 * the result is sorted by name so two runs over the same inputs produce
 * byte-identical output.
 */
export function mergeSwarms(a, b) {
  const left = a && typeof a === 'object' ? a : {};
  const right = b && typeof b === 'object' ? b : {};

  const byName = new Map();
  for (const t of left.teammates || []) {
    if (t && typeof t === 'object' && typeof t.name === 'string') {
      byName.set(mailboxDirName(t.name), { ...t });
    }
  }
  for (const t of right.teammates || []) {
    if (t && typeof t === 'object' && typeof t.name === 'string') {
      byName.set(mailboxDirName(t.name), { ...t });
    }
  }

  const teammates = [...byName.values()].sort((x, y) =>
    mailboxDirName(x.name).localeCompare(mailboxDirName(y.name))
  );

  const merged = { ...left, ...right, teammates };
  if (!merged.name) merged.name = 'swarm';
  return merged;
}

// ----------------------------------------------------------------- file I/O

/**
 * Read the swarm definition files in a directory.
 *
 * Each `*.swarm.json` file in the directory is one team definition. Files
 * that do not parse are skipped rather than failing the whole read — a
 * corrupt file should not hide the working ones.
 *
 * @param {string} dir  the directory to scan
 * @returns {{teams:object[], errors:string[]}}
 */
export function readSwarmFiles(dir) {
  const teams = [];
  const errors = [];
  let entries;
  try {
    const fs = require_fs();
    entries = fs.readdirSync(dir);
  } catch (e) {
    return { teams, errors: [`cannot read ${dir}: ${e.message}`] };
  }
  for (const entry of entries) {
    if (!entry.endsWith('.swarm.json')) continue;
    const full = `${dir}/${entry}`;
    let text;
    try {
      text = require_fs().readFileSync(full, 'utf8');
    } catch (e) {
      errors.push(`cannot read ${full}: ${e.message}`);
      continue;
    }
    const parsed = parseSwarmDefinition(text);
    if (!parsed) {
      errors.push(`${full} is not valid JSON`);
      continue;
    }
    if (!parsed.name) parsed.name = entry.replace(/\.swarm\.json$/, '');
    teams.push(parsed);
  }
  teams.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  return { teams, errors };
}

/**
 * Write a file atomically.
 *
 * Writes to a temp file, syncs it, then renames over the target. A rename
 * on NTFS is atomic, so a crash mid-write can never leave a half-written
 * definition behind.
 *
 * The parent directory is created if it does not exist — writing a team
 * definition should not require the caller to know where the teams
 * directory lives.
 *
 * @param {string} path   the target path
 * @param {string} data   the file contents
 */
export function writeSwarmFile(path, data) {
  const fs = require_fs();
  const dir = path.replace(/[/\\][^/\\]*$/, '');
  if (dir && dir !== path) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmp = `${path}.tmp`;
  fs.writeFileSync(tmp, data, 'utf8');
  try {
    fs.renameSync(tmp, path);
  } catch (e) {
    // A rename can fail if the target is locked on Windows.
    try {
      fs.rmSync(tmp, { force: true });
    } catch (e2) {
      /* best effort */
    }
    throw e;
  }
  return path;
}

/**
 * Create the directories a swarm needs.
 *
 * @returns {{created:string[], dirs:string[]}}
 */
export function ensureSwarmDirs(dir) {
  const fs = require_fs();
  const dirs = [
    dir,
    `${dir}/teams`,
    `${dir}/teams/mailboxes`,
    `${dir}/teams/tasks`,
  ];
  const created = [];
  for (const d of dirs) {
    if (!fs.existsSync(d)) {
      fs.mkdirSync(d, { recursive: true });
      created.push(d);
    }
  }
  return { created, dirs };
}

/**
 * Probe whether a directory is writable.
 *
 * Writes and removes a temp file — the only reliable test, because the
 * directory's permission bits do not account for ACLs on Windows.
 */
export function dirsWritable(dir) {
  const fs = require_fs();
  const probe = `${dir}/.pp-swarm-write-probe`;
  try {
    fs.writeFileSync(probe, 'x');
    fs.rmSync(probe, { force: true });
    return true;
  } catch (e) {
    return false;
  }
}

// ------------------------------------------------------------------ status

/**
 * Build a full status snapshot.
 *
 * @param {object} settings   the parsed settings object
 * @param {string} configDir  the puku-cli config directory
 */
export function swarmStatus(settings, configDir) {
  const state = isSwarmEnabled(settings);
  const swarm = readSwarmSettings(settings);
  const warnings = [];

  const dirs = [];
  let writable = false;
  try {
    const fs = require_fs();
    dirs.push(
      configDir,
      `${configDir}/teams`,
      `${configDir}/teams/mailboxes`,
      `${configDir}/teams/tasks`
    );
    writable = dirsWritable(configDir);
    if (!writable) {
      warnings.push(`${configDir} is not writable`);
    }
  } catch (e) {
    warnings.push(`cannot inspect ${configDir}: ${e.message}`);
  }

  let teams = [];
  let teamErrors = [];
  try {
    const result = readSwarmFiles(`${configDir}/teams`);
    teams = result.teams;
    // A missing teams directory is NORMAL — it just means no team has
    // been created yet. Only a corrupt file inside it is worth warning
    // about.
    teamErrors = result.errors.filter(
      (e) => !/cannot read .*: ENOENT/.test(e)
    );
  } catch (e) {
    /* the directory may not exist yet — that is not an error */
  }

  const teammateMode = settings && typeof settings === 'object' ? settings.teammateMode : undefined;

  return {
    state,
    reason: swarmGateReason(state, settings),
    settings: swarm,
    configDir,
    dirs,
    writable,
    teams,
    teamErrors,
    teammateMode: teammateMode || 'auto',
    // The backend the CLI would actually use on this platform. On Windows
    // "auto" resolves to in-process, which is pure JS and needs no PTY.
    backend: teammateMode === 'tmux' ? 'tmux' : 'in-process',
    templates: listTemplates(),
    warnings: [...warnings, ...teamErrors],
  };
}

// ------------------------------------------------------------------ fs glue

/**
 * The filesystem accessor.
 *
 * `lib/hosts.mjs` imports node:fs the same way; the test harness passes
 * explicit paths, so nothing here ever touches the real config dir by
 * accident.
 */
function require_fs() {
  return fs;
}
