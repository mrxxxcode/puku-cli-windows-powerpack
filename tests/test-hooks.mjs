#!/usr/bin/env node
/**
 * Hook protocol tests.
 *
 * puku-cli passes a JSON payload on stdin to every `command` hook. The hook
 * signals its verdict through the exit code and (optionally) JSON on stdout:
 *
 *   exit 0  -> continue
 *   exit 2  -> block the tool call
 *   exit 1  -> non-blocking error (the hook failed, the call proceeds)
 *
 *   stdout JSON may carry:
 *     { "decision": "approve" | "block" }
 *     { "systemMessage": "..." }
 *     { "hookSpecificOutput": { "hookEventName": "...", "additionalContext": "..." } }
 *
 * These tests spawn each hook with a synthetic payload and assert the verdict.
 *
 *   node tests/test-hooks.mjs
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const HOOKS = path.join(REPO_ROOT, 'templates', 'hooks');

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

// ------------------------------------------------------------------ runner

const IS_WIN = process.platform === 'win32';
const BASH = IS_WIN ? 'bash' : 'bash';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'puku-hooks-test-'));
process.on('exit', () => {
  try {
    fs.rmSync(TMP, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
});

/**
 * Run a hook script with a synthetic stdin payload.
 * Returns { status, stdout, stderr }.
 */
function runHook(script, payload, env = {}) {
  const file = path.join(HOOKS, script);
  const res = spawnSync(BASH, [file], {
    input: typeof payload === 'string' ? payload : JSON.stringify(payload),
    encoding: 'utf8',
    env: {
      ...process.env,
      // Keep hook side effects (audit log) out of the real home directory.
      PUKU_HOME: TMP,
      HOME: TMP,
      USERPROFILE: TMP,
      ...env,
    },
    timeout: 15000,
  });
  return { status: res.status, stdout: res.stdout || '', stderr: res.stderr || '' };
}

function parseStdout(stdout) {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

function bashToolPayload(command) {
  return {
    session_id: 'test-session',
    transcript_path: path.join(TMP, 'transcript.jsonl'),
    cwd: TMP,
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_input: { command, description: 'test command' },
  };
}

function fileToolPayload(filePath) {
  return {
    session_id: 'test-session',
    transcript_path: path.join(TMP, 'transcript.jsonl'),
    cwd: TMP,
    hook_event_name: 'PreToolUse',
    tool_name: 'Edit',
    tool_input: { file_path: filePath, old_string: 'a', new_string: 'b' },
  };
}

// ------------------------------------------------------------------- tests

console.log('\n\x1b[1mhook protocol tests\x1b[0m\n');

// -- existence ------------------------------------------------------------

t('all five hook scripts exist and are non-empty', () => {
  const expected = [
    'pre-bash-guard.sh',
    'pre-file-guard.sh',
    'session-start.sh',
    'audit-log.sh',
    'stop-tips.sh',
  ];
  for (const f of expected) {
    const p = path.join(HOOKS, f);
    assert(fs.existsSync(p), `missing hook: ${f}`);
    assert(fs.statSync(p).size > 0, `empty hook: ${f}`);
  }
});

t('every hook script uses LF line endings and has a shebang', () => {
  for (const f of fs.readdirSync(HOOKS)) {
    const body = fs.readFileSync(path.join(HOOKS, f), 'utf8');
    assert(!body.includes('\r\n'), `${f} has CRLF line endings — bash will fail on the shebang`);
    assert(body.startsWith('#!'), `${f} has no shebang`);
  }
});

// -- pre-bash-guard -------------------------------------------------------

t('pre-bash-guard allows a safe command', () => {
  const r = runHook('pre-bash-guard.sh', bashToolPayload('ls -la'));
  assertEqual(r.status, 0, `expected exit 0, got ${r.status} (stderr: ${r.stderr})`);
});

t('pre-bash-guard blocks "rm -rf /"', () => {
  const r = runHook('pre-bash-guard.sh', bashToolPayload('rm -rf /'));
  assertEqual(r.status, 2, `expected exit 2 (block), got ${r.status} (stdout: ${r.stdout})`);
  assert(/rm -rf/i.test(r.stderr), `expected an explanation on stderr, got: ${r.stderr}`);
});

t('pre-bash-guard blocks "rm -rf ~"', () => {
  const r = runHook('pre-bash-guard.sh', bashToolPayload('rm -rf ~'));
  assertEqual(r.status, 2, `expected exit 2 (block), got ${r.status}`);
});

t('pre-bash-guard blocks the Windows "Remove-Item -Recurse -Force C:" form', () => {
  const r = runHook(
    'pre-bash-guard.sh',
    bashToolPayload('Remove-Item -Recurse -Force C:\\Users\\me\\Documents')
  );
  assertEqual(r.status, 2, `expected exit 2 (block), got ${r.status}`);
});

t('pre-bash-guard blocks "diskpart" and "format"', () => {
  for (const cmd of ['diskpart', 'format C: /q', 'mkfs.ext4 /dev/sda1']) {
    const r = runHook('pre-bash-guard.sh', bashToolPayload(cmd));
    assertEqual(r.status, 2, `expected exit 2 for "${cmd}", got ${r.status}`);
  }
});

t('pre-bash-guard blocks "git push --force" on main', () => {
  const r = runHook('pre-bash-guard.sh', bashToolPayload('git push --force origin main'));
  assertEqual(r.status, 2, `expected exit 2 (block), got ${r.status}`);
});

t('pre-bash-guard allows an ordinary "git push"', () => {
  const r = runHook('pre-bash-guard.sh', bashToolPayload('git push origin feature/x'));
  assertEqual(r.status, 0, `expected exit 0, got ${r.status} (stderr: ${r.stderr})`);
});

t('pre-bash-guard allows a normal "rm" of a single file', () => {
  const r = runHook('pre-bash-guard.sh', bashToolPayload('rm build.log'));
  assertEqual(r.status, 0, `expected exit 0, got ${r.status} (stderr: ${r.stderr})`);
});

t('pre-bash-guard fails open on a malformed payload', () => {
  const r = runHook('pre-bash-guard.sh', 'not json at all');
  assertEqual(r.status, 0, `expected exit 0 (fail open), got ${r.status}`);
});

t('pre-bash-guard can be turned off with PUKU_POWERPACK_GUARD=off', () => {
  const r = runHook('pre-bash-guard.sh', bashToolPayload('rm -rf /'), {
    PUKU_POWERPACK_GUARD: 'off',
  });
  assertEqual(r.status, 0, `expected exit 0 when disabled, got ${r.status}`);
});

t('pre-bash-guard downgrades to a warning with GUARD=warn', () => {
  const r = runHook('pre-bash-guard.sh', bashToolPayload('rm -rf /'), {
    PUKU_POWERPACK_GUARD: 'warn',
  });
  assertEqual(r.status, 0, `expected exit 0 in warn mode, got ${r.status}`);
  assert(r.stdout.length > 0, 'expected a warning message on stdout');
});

// -- pre-file-guard -------------------------------------------------------

t('pre-file-guard allows an ordinary source file', () => {
  const r = runHook('pre-file-guard.sh', fileToolPayload(path.join(TMP, 'src', 'index.js')));
  assertEqual(r.status, 0, `expected exit 0, got ${r.status} (stderr: ${r.stderr})`);
});

t('pre-file-guard warns about a .env file by default', () => {
  const r = runHook('pre-file-guard.sh', fileToolPayload(path.join(TMP, '.env')));
  assertEqual(r.status, 0, `expected exit 0 (warn mode), got ${r.status}`);
  const out = parseStdout(r.stdout);
  assert(out !== null, `expected JSON on stdout, got: ${r.stdout}`);
  assert(typeof out.systemMessage === 'string', 'expected a systemMessage');
  assert(/\.env/i.test(out.systemMessage), `expected the message to name .env: ${out.systemMessage}`);
});

t('pre-file-guard warns about a private key', () => {
  const r = runHook('pre-file-guard.sh', fileToolPayload(path.join(TMP, 'keys', 'id_rsa')));
  assertEqual(r.status, 0, `expected exit 0 (warn mode), got ${r.status}`);
  const out = parseStdout(r.stdout);
  assert(out !== null && typeof out.systemMessage === 'string', 'expected a systemMessage');
});

t('pre-file-guard warns about a lockfile', () => {
  const r = runHook('pre-file-guard.sh', fileToolPayload(path.join(TMP, 'package-lock.json')));
  assertEqual(r.status, 0, `expected exit 0 (warn mode), got ${r.status}`);
  const out = parseStdout(r.stdout);
  assert(out !== null && typeof out.systemMessage === 'string', 'expected a systemMessage');
});

t('pre-file-guard can be set to block mode', () => {
  const r = runHook('pre-file-guard.sh', fileToolPayload(path.join(TMP, '.env')), {
    PUKU_POWERPACK_FILEGUARD: 'block',
  });
  assertEqual(r.status, 2, `expected exit 2 (block), got ${r.status}`);
});

t('pre-file-guard handles a Windows-style backslash path', () => {
  const r = runHook('pre-file-guard.sh', fileToolPayload('C:\\Users\\me\\project\\.env.local'));
  assertEqual(r.status, 0, `expected exit 0 (warn mode), got ${r.status}`);
  const out = parseStdout(r.stdout);
  assert(out !== null && typeof out.systemMessage === 'string', 'expected a systemMessage');
});

// -- session-start --------------------------------------------------------

t('session-start emits additionalContext and exits 0', () => {
  const r = runHook('session-start.sh', { hook_event_name: 'SessionStart', cwd: TMP });
  assertEqual(r.status, 0, `expected exit 0, got ${r.status} (stderr: ${r.stderr})`);
  const out = parseStdout(r.stdout);
  assert(out !== null, `expected JSON on stdout, got: ${r.stdout}`);
  assert(out.hookSpecificOutput, 'expected a hookSpecificOutput block');
  assertEqual(out.hookSpecificOutput.hookEventName, 'SessionStart');
  assert(
    typeof out.hookSpecificOutput.additionalContext === 'string' &&
      out.hookSpecificOutput.additionalContext.length > 0,
    'expected non-empty additionalContext'
  );
});

t('session-start survives an empty payload', () => {
  const r = runHook('session-start.sh', {});
  assertEqual(r.status, 0, `expected exit 0, got ${r.status}`);
});

// -- audit-log ------------------------------------------------------------

t('audit-log writes a JSONL record', () => {
  const r = runHook('audit-log.sh', {
    hook_event_name: 'PostToolUse',
    tool_name: 'Bash',
    tool_input: { command: 'echo hello' },
    tool_response: { success: true },
  });
  assertEqual(r.status, 0, `expected exit 0, got ${r.status} (stderr: ${r.stderr})`);

  const auditDir = path.join(TMP, 'audit');
  assert(fs.existsSync(auditDir), 'expected an audit directory to be created');
  const files = fs.readdirSync(auditDir);
  assert(files.length > 0, 'expected at least one audit file');

  const body = fs.readFileSync(path.join(auditDir, files[0]), 'utf8').trim();
  const lines = body.split('\n').filter(Boolean);
  assert(lines.length > 0, 'expected at least one record');

  const rec = JSON.parse(lines[lines.length - 1]);
  assert(rec.ts, 'expected a timestamp');
  assert(rec.tool === 'Bash', `expected tool "Bash", got ${rec.tool}`);
  assert(typeof rec.summary === 'string', 'expected a summary string');
});

t('audit-log can be disabled', () => {
  const r = runHook(
    'audit-log.sh',
    { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'x' } },
    { PUKU_POWERPACK_AUDIT: 'off' }
  );
  assertEqual(r.status, 0, `expected exit 0, got ${r.status}`);
});

t('audit-log truncates a very long command', () => {
  const long = 'echo ' + 'a'.repeat(5000);
  const r = runHook('audit-log.sh', {
    hook_event_name: 'PostToolUse',
    tool_name: 'Bash',
    tool_input: { command: long },
  });
  assertEqual(r.status, 0, `expected exit 0, got ${r.status}`);
  const auditDir = path.join(TMP, 'audit');
  const files = fs.readdirSync(auditDir);
  const body = fs.readFileSync(path.join(auditDir, files[0]), 'utf8').trim();
  const rec = JSON.parse(body.split('\n').filter(Boolean).pop());
  assert(rec.summary.length <= 260, `expected a truncated summary, got ${rec.summary.length} chars`);
});

// -- stop-tips ------------------------------------------------------------

t('stop-tips exits 0 and emits valid JSON or nothing', () => {
  const r = runHook('stop-tips.sh', { hook_event_name: 'Stop', cwd: TMP });
  assertEqual(r.status, 0, `expected exit 0, got ${r.status} (stderr: ${r.stderr})`);
  const out = parseStdout(r.stdout);
  if (out !== null) {
    assert(out.hookSpecificOutput || out.systemMessage, 'expected a recognised output shape');
  }
});

t('stop-tips can be disabled', () => {
  const r = runHook(
    'stop-tips.sh',
    { hook_event_name: 'Stop', cwd: TMP },
    { PUKU_POWERPACK_TIPS: 'off' }
  );
  assertEqual(r.status, 0, `expected exit 0, got ${r.status}`);
});

// -- protocol -------------------------------------------------------------

t('no hook prints anything to stderr on a normal run', () => {
  for (const f of ['session-start.sh', 'audit-log.sh', 'stop-tips.sh']) {
    const r = runHook(f, { hook_event_name: 'Stop', tool_name: 'Bash', tool_input: { command: 'ls' }, cwd: TMP });
    assertEqual(r.stderr.trim(), '', `${f} wrote to stderr: ${r.stderr}`);
  }
});

t('no hook leaks the test HOME into stdout', () => {
  const r = runHook('session-start.sh', { hook_event_name: 'SessionStart', cwd: TMP });
  // The TMP path appearing is fine (it is the cwd), but no secret-looking values.
  assert(!/password|token|secret/i.test(r.stdout), `unexpected sensitive word in output: ${r.stdout}`);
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
