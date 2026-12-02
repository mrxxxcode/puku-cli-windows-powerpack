#!/usr/bin/env node
/**
 * puku-mode — switch and inspect puku-cli's permission mode from the shell.
 *
 * The mode lives in ~/.puku-cli/settings.json under
 *   permissions.defaultMode
 *
 * The bundled puku-cli reads that value at startup, so switching the mode
 * here takes effect on the next `puku-cli` launch.
 *
 * Usage:
 *   puku-mode              show the current mode
 *   puku-mode <mode>       switch mode
 *   puku-mode list         list every mode and whether it is available
 *   puku-mode status       show the current mode plus why it applies
 *   puku-mode explain      explain which rule decides the current mode
 *   puku-mode --json       machine-readable output
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';

const PUKU_HOME = process.env.PUKU_HOME || path.join(os.homedir(), '.puku-cli');
const SETTINGS = path.join(PUKU_HOME, 'settings.json');
const IS_WIN = process.platform === 'win32';

const C = {
  reset: '\x1b[0m', bold: '\x1b[1m', dim: '\x1b[2m',
  red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m', cyan: '\x1b[36m', gray: '\x1b[90m',
};
const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const c = new Proxy(C, { get: (t, k) => (useColor ? t[k] ?? '' : '') });

const MODES = {
  default: {
    label: 'Default',
    desc: 'Ask before every tool call that is not explicitly allowed.',
    risky: false,
  },
  acceptEdits: {
    label: 'Accept Edits',
    desc: 'File edits are auto-accepted; shell commands still prompt.',
    risky: false,
  },
  plan: {
    label: 'Plan',
    desc: 'Read-only. The model plans and asks before changing anything.',
    risky: false,
  },
  dontAsk: {
    label: "Don't Ask",
    desc: 'Never prompt. Runs any tool the permission rules permit.',
    risky: true,
  },
  bypassPermissions: {
    label: 'Bypass Permissions',
    desc: 'All permission checks are skipped. Requires --god-mode at launch.',
    risky: true,
  },
  auto: {
    label: 'Auto',
    desc: 'Autopilot. Works continuously with self-directed tool use.',
    risky: true,
  },
};

const ALIASES = {
  manual: 'default',
  ask: 'default',
  normal: 'default',
  edits: 'acceptEdits',
  acceptedit: 'acceptEdits',
  'accept-edits': 'acceptEdits',
  readonly: 'plan',
  'read-only': 'plan',
  noask: 'dontAsk',
  'no-ask': 'dontAsk',
  never: 'dontAsk',
  bypass: 'bypassPermissions',
  god: 'bypassPermissions',
  'god-mode': 'bypassPermissions',
  autopilot: 'auto',
};

function readSettings() {
  try {
    return JSON.parse(fs.readFileSync(SETTINGS, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return {};
  }
}

function writeSettings(obj) {
  fs.mkdirSync(PUKU_HOME, { recursive: true });
  fs.writeFileSync(SETTINGS, JSON.stringify(obj, null, 2) + '\n', 'utf8');
}

function currentMode(settings = readSettings()) {
  return settings?.permissions?.defaultMode || 'default';
}

function isDisabled(settings, key) {
  const v = settings?.permissions?.[key];
  return v === 'disable' || v === true;
}

function currentProfile() {
  // The CLI reads settings from a profile-aware location; on Windows that is
  // the user profile we are already pointed at via PUKU_HOME.
  return process.env.PUKU_PROFILE || 'user';
}

function cliVersion() {
  const res = spawnSync('puku-cli', ['--version'], { encoding: 'utf8' });
  if (res.status !== 0) return null;
  return (res.stdout || '').trim().split(/\r?\n/)[0] || null;
}

function cmdList(json) {
  const settings = readSettings();
  const cur = currentMode(settings);
  const list = Object.entries(MODES).map(([id, m]) => ({
    id,
    label: m.label,
    description: m.desc,
    risky: m.risky,
    current: id === cur,
    available: available(id, settings),
  }));
  if (json) {
    console.log(JSON.stringify({ current: cur, profile: currentProfile(), modes: list }, null, 2));
    return;
  }
  console.log(`\n${c.bold}puku-cli permission modes${c.reset}  ${c.gray}(profile: ${currentProfile()})${c.reset}\n`);
  for (const m of list) {
    const marker = m.current ? `${c.green}*${c.reset}` : ' ';
    const id = m.current ? `${c.bold}${m.id.padEnd(18)}${c.reset}` : `${m.id.padEnd(18)}`;
    const avail = m.available ? '' : `${c.yellow} (unavailable)${c.reset}`;
    console.log(`${marker} ${id} ${c.gray}${m.description}${c.reset}${avail}`);
  }
  console.log(`\n${c.gray}Switch with:  puku-mode <mode>${c.reset}`);
  console.log(`${c.gray}Riskier modes can be disabled in settings.json:${c.reset}`);
  console.log(`${c.gray}  permissions.disableBypassPermissionsMode = "disable"${c.reset}`);
  console.log(`${c.gray}  permissions.disableAutoMode = "disable"${c.reset}\n`);
}

function available(id, settings) {
  if (id === 'bypassPermissions') {
    if (isDisabled(settings, 'disableBypassPermissionsMode')) return false;
    return true;
  }
  if (id === 'auto') {
    if (isDisabled(settings, 'disableAutoMode')) return false;
    return true;
  }
  return true;
}

function cmdSwitch(mode, json) {
  const settings = readSettings();
  const resolved = ALIASES[mode] || mode;
  const meta = MODES[resolved];
  if (!meta) {
    console.error(`${c.red}error:${c.reset} unknown mode "${mode}"`);
    console.error(`Valid modes: ${Object.keys(MODES).join(', ')}`);
    process.exit(1);
  }
  if (!available(resolved, settings)) {
    console.error(`${c.red}error:${c.reset} mode "${resolved}" is disabled in ${SETTINGS}`);
    const key = resolved === 'bypassPermissions' ? 'disableBypassPermissionsMode' : 'disableAutoMode';
    console.error(`Remove permissions.${key} = "disable" to enable it.`);
    process.exit(1);
  }

  const before = currentMode(settings);
  settings.permissions = settings.permissions || {};
  settings.permissions.defaultMode = resolved;
  writeSettings(settings);

  if (json) {
    console.log(JSON.stringify({ before, after: resolved, profile: currentProfile() }));
    return;
  }
  console.log(`${c.green}✓${c.reset} mode: ${c.bold}${before}${c.reset} ${c.gray}→${c.reset} ${c.bold}${resolved}${c.reset}`);
  if (resolved === 'bypassPermissions') {
    console.log(`${c.yellow}!${c.reset} launch with ${c.bold}puku-cli --god-mode${c.reset} for bypass permissions to take effect.`);
  }
  if (resolved === 'auto' || resolved === 'dontAsk') {
    console.log(`${c.yellow}!${c.reset} ${meta.desc}`);
  }
  console.log(`${c.gray}  takes effect on the next puku-cli launch${c.reset}`);
}

function cmdStatus(json) {
  const settings = readSettings();
  const mode = currentMode(settings);
  const perms = settings.permissions || {};
  const payload = {
    mode,
    label: MODES[mode]?.label ?? mode,
    profile: currentProfile(),
    settingsFile: SETTINGS,
    exists: fs.existsSync(SETTINGS),
    allow: (perms.allow || []).length,
    deny: (perms.deny || []).length,
    ask: (perms.ask || []).length,
    bypassDisabled: isDisabled(settings, 'disableBypassPermissionsMode'),
    autoDisabled: isDisabled(settings, 'disableAutoMode'),
    defaultShell: settings.defaultShell || 'bash',
    cliVersion: cliVersion(),
  };
  if (json) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }
  console.log(`\n${c.bold}Mode${c.reset}       ${c.bold}${payload.mode}${c.reset} ${c.gray}(${payload.label})${c.reset}`);
  console.log(`${c.bold}Profile${c.reset}    ${payload.profile}`);
  console.log(`${c.bold}Settings${c.reset}   ${payload.settingsFile}${payload.exists ? '' : ` ${c.yellow}(missing)${c.reset}`}`);
  console.log(`${c.bold}Rules${c.reset}       ${c.green}${payload.allow} allow${c.reset} / ${c.red}${payload.deny} deny${c.reset} / ${c.yellow}${payload.ask} ask${c.reset}`);
  console.log(`${c.bold}Shell${c.reset}       ${payload.defaultShell}`);
  if (payload.cliVersion) console.log(`${c.bold}CLI${c.reset}         ${payload.cliVersion}`);
  console.log('');
}

function cmdExplain(json) {
  const settings = readSettings();
  const mode = currentMode(settings);
  const perms = settings.permissions || {};

  const layers = [
    { scope: 'policy', source: 'managed settings / OS policy', present: false },
    { scope: 'user', source: SETTINGS, present: fs.existsSync(SETTINGS) },
    { scope: 'project', source: '<project>/.puku-cli/settings.json', present: false },
    { scope: 'local', source: '<project>/.puku-cli/settings.local.json', present: false },
    { scope: 'flags', source: 'CLI flags (--mode, --god-mode)', present: false },
  ];
  const rules = [
    { key: 'defaultMode', value: perms.defaultMode ?? '(unset)' },
    { key: 'allow', value: `${(perms.allow || []).length} rule(s)` },
    { key: 'ask', value: `${(perms.ask || []).length} rule(s)` },
    { key: 'deny', value: `${(perms.deny || []).length} rule(s)` },
  ];

  if (json) {
    console.log(JSON.stringify({ mode, precedence: 'deny > allow > ask > defaultMode', layers, rules }, null, 2));
    return;
  }
  console.log(`\n${c.bold}Why the mode is "${mode}"${c.reset}\n`);
  console.log(`  ${c.bold}Scope precedence${c.reset} ${c.gray}(later wins)${c.reset}`);
  for (const l of layers) {
    const mark = l.present ? `${c.green}✓${c.reset}` : `${c.gray}·${c.reset}`;
    console.log(`    ${mark} ${l.scope.padEnd(9)} ${c.gray}${l.source}${c.reset}`);
  }
  console.log(`\n  ${c.bold}Permission rules${c.reset}`);
  for (const r of rules) console.log(`    ${r.key.padEnd(14)} ${r.value}`);
  console.log(`\n  ${c.gray}Precedence: deny > allow > ask > defaultMode.${c.reset}`);
  console.log(`${c.gray}A denied rule always wins, whatever the mode.${c.reset}\n`);
}

function cmdHelp() {
  console.log(`
${c.bold}puku-mode${c.reset} — switch puku-cli's permission mode

${c.bold}Usage${c.reset}
  puku-mode              show the current mode
  puku-mode <mode>       switch mode
  puku-mode list         list modes and availability
  puku-mode status       detailed status
  puku-mode explain      explain which scope/rule decides the mode
  puku-mode --json       machine-readable output

${c.bold}Modes${c.reset}
  default             ask before each non-allowed tool call
  acceptEdits         auto-accept file edits, prompt for shell
  plan                read-only, plan first
  dontAsk             never prompt (runs whatever the rules allow)
  bypassPermissions   skip all checks (needs puku-cli --god-mode)
  auto                autopilot, self-directed

${c.bold}Aliases${c.reset}
  manual|ask|normal      -> default
  edits|acceptedits      -> acceptEdits
  readonly               -> plan
  noask|never            -> dontAsk
  bypass|god|god-mode    -> bypassPermissions
  autopilot              -> auto

${c.bold}Note${c.reset}
  The mode is stored in ${SETTINGS} and takes effect on the next puku-cli launch.
`);
}

const args = process.argv.slice(2);
const json = args.includes('--json');
const positional = args.filter((a) => !a.startsWith('-'));

if (!positional.length || positional[0] === 'help') {
  if (!positional.length) {
    const s = readSettings();
    const m = currentMode(s);
    console.log(`${c.bold}${m}${c.reset} ${c.gray}(${MODES[m]?.label ?? m})${c.reset}`);
    console.log(`${c.gray}puku-mode list   puku-mode status   puku-mode explain${c.reset}`);
  } else {
    cmdHelp();
  }
} else if (positional[0] === 'list') {
  cmdList(json);
} else if (positional[0] === 'status') {
  cmdStatus(json);
} else if (positional[0] === 'explain') {
  cmdExplain(json);
} else {
  cmdSwitch(positional[0], json);
}
