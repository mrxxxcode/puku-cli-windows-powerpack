#!/usr/bin/env node
/**
 * Standalone diagnostic checks. Runs without the rest of the toolkit so it can
 * be used on a fresh machine or from CI.
 *
 * Usage:
 *   node doctor/check.mjs            human-readable output
 *   node doctor/check.mjs --json     machine-readable output
 *
 * Exit code 0 = all checks passed, 1 = one or more failed.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const patcher = await import(pathToFileURL(path.join(REPO_ROOT, 'patch', 'patcher.mjs')).href);
const markerPath = patcher.markerPath;

const PUKU_HOME = process.env.PUKU_HOME || path.join(os.homedir(), '.puku-cli');
const IS_WIN = process.platform === 'win32';
const json = process.argv.includes('--json');

const results = [];
function record(name, status, detail) {
  results.push({ name, status, detail });
}

function check(name, fn) {
  try {
    const detail = fn();
    record(name, 'pass', detail);
  } catch (err) {
    record(name, 'fail', err?.message || String(err));
  }
}

function findBundle() {
  if (process.env.PUKU_CLI_BUNDLE && fs.existsSync(process.env.PUKU_CLI_BUNDLE)) return process.env.PUKU_CLI_BUNDLE;
  const roots = [];
  if (IS_WIN) {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    roots.push(path.join(appData, 'npm', 'node_modules', '@puku', 'puku-cli', 'dist', 'cli.mjs'));
  } else {
    roots.push('/usr/local/lib/node_modules/@puku/puku-cli/dist/cli.mjs');
  }
  for (const r of roots) if (fs.existsSync(r)) return r;
  return null;
}

const bundle = findBundle();

// ------------------------------------------------------------------- checks

check('node version', () => {
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 20) throw new Error(`node v${process.versions.node} — need v20 or newer`);
  return `v${process.versions.node}`;
});

check('puku-cli installed', () => {
  const cmd = IS_WIN ? 'where' : 'which';
  const res = spawnSync(cmd, ['puku-cli'], { encoding: 'utf8', shell: IS_WIN });
  if (res.status !== 0) throw new Error('puku-cli not found on PATH — npm install -g @puku/puku-cli');
  return res.stdout.split(/\r?\n/)[0].trim();
});

check('bundle located', () => {
  if (!bundle) throw new Error('could not find cli.mjs — set PUKU_CLI_BUNDLE');
  return bundle;
});

check('bundle syntax valid', () => {
  if (!bundle) throw new Error('skipped — no bundle');
  const res = spawnSync(process.execPath, ['--check', bundle], { encoding: 'utf8' });
  if (res.status !== 0) throw new Error(res.stderr?.trim() || 'node --check failed');
  return 'node --check passed';
});

check('patches applied', () => {
  if (!bundle) throw new Error('skipped — no bundle');
  const mp = markerPath(bundle);
  if (!fs.existsSync(mp)) throw new Error('not patched — run: puku-powerpack patch');
  const marker = JSON.parse(fs.readFileSync(mp, 'utf8'));
  const current = crypto.createHash('md5').update(fs.readFileSync(bundle)).digest('hex');
  if (current === marker.pristineMd5) throw new Error('bundle matches the pristine copy — the patch was reverted');
  return `applied: ${(marker.applied || []).join(', ') || '(none)'}`;
});

check('patch backup present', () => {
  if (!bundle) throw new Error('skipped — no bundle');
  const mp = markerPath(bundle);
  if (!fs.existsSync(mp)) throw new Error('skipped — no patch marker');
  const marker = JSON.parse(fs.readFileSync(mp, 'utf8'));
  if (!marker.pristineBackup || !fs.existsSync(marker.pristineBackup)) {
    throw new Error(`the pristine backup referenced by the marker is missing: ${marker.pristineBackup}`);
  }
  return marker.pristineBackup;
});

check('settings.json valid', () => {
  const f = path.join(PUKU_HOME, 'settings.json');
  if (!fs.existsSync(f)) throw new Error(`not found: ${f} — run: puku-powerpack init`);
  const raw = fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '');
  const parsed = JSON.parse(raw);
  if (parsed.permissions && !Array.isArray(parsed.permissions.allow) && parsed.permissions.allow !== undefined) {
    throw new Error('permissions.allow must be an array');
  }
  return `${f} (${Object.keys(parsed).length} top-level key(s))`;
});

check('keybindings.json valid', () => {
  const f = path.join(PUKU_HOME, 'keybindings.json');
  if (!fs.existsSync(f)) throw new Error(`not found: ${f} — run: puku-powerpack init`);
  const parsed = JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
  if (!Array.isArray(parsed.bindings)) throw new Error('expected a top-level "bindings" array');
  const reserved = ['ctrl+c', 'ctrl+d', 'ctrl+m'];
  for (const block of parsed.bindings) {
    for (const key of Object.keys(block.bindings || {})) {
      if (reserved.includes(key.toLowerCase())) throw new Error(`reserved key binding: ${key}`);
    }
  }
  return `${parsed.bindings.length} context block(s)`;
});

check('hook scripts LF endings', () => {
  const dir = path.join(PUKU_HOME, 'hooks');
  if (!fs.existsSync(dir)) throw new Error(`not found: ${dir} — run: puku-powerpack init`);
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sh'));
  if (!files.length) throw new Error('no .sh hook scripts found');
  const bad = files.filter((f) => fs.readFileSync(path.join(dir, f), 'utf8').includes('\r\n'));
  if (bad.length) throw new Error(`CRLF line endings in: ${bad.join(', ')}`);
  return `${files.length} script(s)`;
});

check('jq available (optional)', () => {
  const cmd = IS_WIN ? 'where' : 'which';
  const res = spawnSync(cmd, ['jq'], { encoding: 'utf8', shell: IS_WIN });
  if (res.status !== 0) throw new Error('jq not found — hooks fall back to node (this is fine)');
  return res.stdout.split(/\r?\n/)[0].trim();
});

check('git identity', () => {
  const res = spawnSync('git', ['config', '--get', 'user.name'], { encoding: 'utf8', shell: IS_WIN });
  if (res.status !== 0) throw new Error('git user.name is not set');
  return res.stdout.trim();
});

check('gh authenticated (optional)', () => {
  const res = spawnSync('gh', ['auth', 'status'], { encoding: 'utf8', shell: IS_WIN });
  if (res.status !== 0) throw new Error('gh is not authenticated (optional)');
  return 'ok';
});

// ------------------------------------------------------------------- output

if (json) {
  console.log(JSON.stringify({ results, failed: results.filter((r) => r.status === 'fail').length }, null, 2));
} else {
  const mark = { pass: '\x1b[32m✓\x1b[0m', fail: '\x1b[31m✗\x1b[0m' };
  console.log('\n\x1b[1mpuku-cli doctor\x1b[0m\n');
  for (const r of results) {
    console.log(`  ${mark[r.status]} ${r.name.padEnd(24)} \x1b[90m${r.detail}\x1b[0m`);
  }
  const failed = results.filter((r) => r.status === 'fail').length;
  console.log(`\n  ${results.length - failed} passed, ${failed} failed\n`);
}

process.exit(results.some((r) => r.status === 'fail' && !r.detail.startsWith('skipped') && r.name !== 'jq available (optional)' && r.name !== 'gh authenticated (optional)') ? 1 : 0);
