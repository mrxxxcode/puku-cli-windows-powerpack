/**
 * test-hosts.mjs — the host / IP manager.
 *
 * WHAT THIS SUITE PROVES
 * ----------------------
 *   - `~/.ssh/config` is parsed correctly: aliases, HostName, User, Port,
 *     IdentityFile, ProxyJump.
 *   - Wildcard and NEGATED patterns are skipped (they are exclusions and
 *     resolving them needs the full first-match-wins rule set).
 *   - The managed table supports add / update / remove / list.
 *   - `resolveHost` falls back correctly: managed table → ssh config → raw
 *     `user@host` / `host` / `host:port`.
 *   - The destructive-command deny list refuses the same commands the
 *     `pre-bash-guard.sh` hook refuses.
 *   - The deny list is checked LOCALLY — a blocked command never reaches
 *     `ssh`, so nothing is sent over the wire.
 *   - `sshArgs` NEVER includes an interactive prompt option, so an
 *     automated run can never hang on a password prompt.
 *   - `formatStatus` produces aligned output.
 *   - The CLI's subcommand dispatcher has no FALL-THROUGH: every `case`
 *     ends in a `break`. A missing `break` in `case 'get'` made a file
 *     download also run the host-status sweep.
 *
 * The suite is pure — it never touches the network and never touches the
 * real `~/.puku-cli` directory. Every test uses a temp directory.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const hosts = await import(pathToFileURL(path.join(REPO_ROOT, 'lib', 'hosts.mjs')).href);

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'puku-hosts-'));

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

function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'assertion failed');
}
function assertEqual(actual, expected, msg) {
  if (actual !== expected) {
    throw new Error(
      `${msg || 'not equal'}\n  actual:   ${JSON.stringify(actual)}\n  expected: ${JSON.stringify(expected)}`
    );
  }
}

/** A fresh temp directory for a test's files. */
function tmpDir(tag) {
  return fs.mkdtempSync(path.join(TMP, tag));
}

// ---------------------------------------------------------------------------
// SSH config parsing
// ---------------------------------------------------------------------------

const SAMPLE_CONFIG = `
# a comment
Host alpha
  HostName 10.0.0.1
  User deploy
  Port 2222
  IdentityFile ~/.ssh/id_ed25519
  ProxyJump bastion

Host beta gamma
  HostName 10.0.0.2
  User root

Host *.internal
  User svc

Host !excluded
  User nobody

Host delta
  HostName 10.0.0.4
  Port notanumber
`;

t('the ssh config parser reads aliases and their options', () => {
  const h = hosts.parseSshConfig(SAMPLE_CONFIG);
  assert(h.alpha, 'alpha is missing');
  // `host` is always the ADDRESS to connect to; `hostname` is the alias.
  assertEqual(h.alpha.host, '10.0.0.1');
  assertEqual(h.alpha.hostname, 'alpha');
  assertEqual(h.alpha.user, 'deploy');
  assertEqual(h.alpha.port, 2222);
  assertEqual(h.alpha.identityFile, '~/.ssh/id_ed25519');
  assertEqual(h.alpha.proxyJump, 'bastion');
});

t('a Host line can list several patterns', () => {
  const h = hosts.parseSshConfig(SAMPLE_CONFIG);
  assert(h.beta, 'beta is missing');
  assert(h.gamma, 'gamma is missing');
  assertEqual(h.gamma.host, '10.0.0.2');
  assertEqual(h.gamma.hostname, 'gamma');
});

t('a Host block with no HostName dials the alias itself', () => {
  const h = hosts.parseSshConfig('Host solo\n  User deploy\n');
  assertEqual(h.solo.host, 'solo');
  assertEqual(h.solo.user, 'deploy');
});

t('wildcard patterns are skipped', () => {
  const h = hosts.parseSshConfig(SAMPLE_CONFIG);
  assert(!h['*.internal'], 'a wildcard pattern leaked into the table');
});

t('negated patterns are skipped', () => {
  const h = hosts.parseSshConfig(SAMPLE_CONFIG);
  assert(!h['!excluded'], 'a negated pattern leaked into the table');
});

t('an invalid port is ignored and the default survives', () => {
  const h = hosts.parseSshConfig(SAMPLE_CONFIG);
  assertEqual(h.delta.port, 22);
});

t('comments and blank lines are ignored', () => {
  const h = hosts.parseSshConfig('# only a comment\n\n   \n');
  assertEqual(Object.keys(h).length, 0);
});

t('a non-string input yields an empty table', () => {
  assertEqual(Object.keys(hosts.parseSshConfig(null)).length, 0);
  assertEqual(Object.keys(hosts.parseSshConfig(undefined)).length, 0);
});

t('an out-of-range port is rejected', () => {
  const h = hosts.parseSshConfig('Host x\n  Port 99999\n');
  assertEqual(h.x.port, 22);
});

// ---------------------------------------------------------------------------
// The managed table
// ---------------------------------------------------------------------------

t('a host can be added to the managed table', () => {
  const dir = tmpDir('table-');
  const file = path.join(dir, 'hosts.json');
  const entry = hosts.upsertHost(
    { name: 'prod', host: '10.0.0.9', user: 'root', port: 2222, tags: ['prod'] },
    file
  );
  assertEqual(entry.name, 'prod');
  assertEqual(entry.host, '10.0.0.9');
  assertEqual(entry.source, 'managed');
  assert(fs.existsSync(file), 'the table file was not written');
});

t('the table round-trips through disk', () => {
  const dir = tmpDir('table-');
  const file = path.join(dir, 'hosts.json');
  hosts.upsertHost({ name: 'prod', host: '10.0.0.9' }, file);
  const list = hosts.readHosts(file);
  assertEqual(list.length, 1);
  assertEqual(list[0].name, 'prod');
});

t('adding the same name UPDATES rather than duplicating', () => {
  const dir = tmpDir('table-');
  const file = path.join(dir, 'hosts.json');
  hosts.upsertHost({ name: 'prod', host: '10.0.0.9', user: 'root' }, file);
  hosts.upsertHost({ name: 'prod', host: '10.0.0.10' }, file);
  const list = hosts.readHosts(file);
  assertEqual(list.length, 1);
  assertEqual(list[0].host, '10.0.0.10');
  assertEqual(list[0].user, 'root', 'the update lost the user field');
});

t('a host can be removed', () => {
  const dir = tmpDir('table-');
  const file = path.join(dir, 'hosts.json');
  hosts.upsertHost({ name: 'prod', host: '10.0.0.9' }, file);
  assertEqual(hosts.removeHost('prod', file), true);
  assertEqual(hosts.readHosts(file).length, 0);
});

t('removing a host that does not exist reports false', () => {
  const dir = tmpDir('table-');
  const file = path.join(dir, 'hosts.json');
  assertEqual(hosts.removeHost('nope', file), false);
});

t('a host without a name is rejected', () => {
  const dir = tmpDir('table-');
  const file = path.join(dir, 'hosts.json');
  let threw = null;
  try {
    hosts.upsertHost({ host: '10.0.0.9' }, file);
  } catch (err) {
    threw = err;
  }
  assert(threw !== null, 'a nameless host should have thrown');
});

t('a host without an address is rejected', () => {
  const dir = tmpDir('table-');
  const file = path.join(dir, 'hosts.json');
  let threw = null;
  try {
    hosts.upsertHost({ name: 'prod' }, file);
  } catch (err) {
    threw = err;
  }
  assert(threw !== null, 'an addressless host should have thrown');
});

t('a corrupt table file degrades to an empty list', () => {
  const dir = tmpDir('table-');
  const file = path.join(dir, 'hosts.json');
  fs.writeFileSync(file, '{ not json');
  assertEqual(hosts.readHosts(file).length, 0);
});

t('a missing table file degrades to an empty list', () => {
  const dir = tmpDir('table-');
  assertEqual(hosts.readHosts(path.join(dir, 'nope.json')).length, 0);
});

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

t('a managed host resolves by name', () => {
  const dir = tmpDir('resolve-');
  const file = path.join(dir, 'hosts.json');
  hosts.upsertHost({ name: 'prod', host: '10.0.0.9', user: 'root' }, file);
  const h = hosts.resolveHost('prod', { file, sshConfig: path.join(dir, 'no-such-config') });
  assert(h, 'the managed host did not resolve');
  assertEqual(h.host, '10.0.0.9');
  assertEqual(h.user, 'root');
});

t('an ssh-config alias resolves', () => {
  const dir = tmpDir('resolve-');
  const cfg = path.join(dir, 'config');
  fs.writeFileSync(cfg, 'Host alpha\n  HostName 10.0.0.1\n  User deploy\n');
  const h = hosts.resolveHost('alpha', { file: path.join(dir, 'hosts.json'), sshConfig: cfg });
  assert(h, 'the alias did not resolve');
  assertEqual(h.host, '10.0.0.1');
  assertEqual(h.source, 'ssh-config');
});

t('the managed table wins over the ssh config', () => {
  const dir = tmpDir('resolve-');
  const file = path.join(dir, 'hosts.json');
  const cfg = path.join(dir, 'config');
  hosts.upsertHost({ name: 'alpha', host: 'managed-host' }, file);
  fs.writeFileSync(cfg, 'Host alpha\n  HostName config-host\n');
  const h = hosts.resolveHost('alpha', { file, sshConfig: cfg });
  assertEqual(h.host, 'managed-host');
});

t('a raw user@host reference resolves', () => {
  const dir = tmpDir('resolve-');
  const h = hosts.resolveHost('root@example.com', {
    file: path.join(dir, 'hosts.json'),
    sshConfig: path.join(dir, 'nope'),
  });
  assert(h, 'the raw reference did not resolve');
  assertEqual(h.user, 'root');
  assertEqual(h.host, 'example.com');
  assertEqual(h.port, 22);
  assertEqual(h.source, 'inline');
});

t('a raw host:port reference resolves', () => {
  const dir = tmpDir('resolve-');
  const h = hosts.resolveHost('example.com:2200', {
    file: path.join(dir, 'hosts.json'),
    sshConfig: path.join(dir, 'nope'),
  });
  assertEqual(h.host, 'example.com');
  assertEqual(h.port, 2200);
});

t('a raw user@host:port reference resolves', () => {
  const dir = tmpDir('resolve-');
  const h = hosts.resolveHost('root@example.com:2200', {
    file: path.join(dir, 'hosts.json'),
    sshConfig: path.join(dir, 'nope'),
  });
  assertEqual(h.user, 'root');
  assertEqual(h.host, 'example.com');
  assertEqual(h.port, 2200);
});

t('an empty reference resolves to null', () => {
  assertEqual(hosts.resolveHost(''), null);
  assertEqual(hosts.resolveHost(null), null);
});

// ---------------------------------------------------------------------------
// The destructive-command deny list
// ---------------------------------------------------------------------------

t('rm -rf is refused', () => {
  assert(hosts.isDestructive('rm -rf /').blocked, 'rm -rf / was allowed');
  assert(hosts.isDestructive('rm -rf /var/data').blocked, 'rm -rf /var/data was allowed');
  assert(hosts.isDestructive('rm -fr /').blocked, 'rm -fr / was allowed');
});

t('disk and filesystem destruction is refused', () => {
  assert(hosts.isDestructive('mkfs.ext4 /dev/sda1').blocked, 'mkfs was allowed');
  assert(hosts.isDestructive('dd if=/dev/zero of=/dev/sda').blocked, 'dd was allowed');
  assert(hosts.isDestructive('shutdown -h now').blocked, 'shutdown was allowed');
  assert(hosts.isDestructive('reboot').blocked, 'reboot was allowed');
  assert(hosts.isDestructive('poweroff').blocked, 'poweroff was allowed');
});

t('the fork bomb is refused', () => {
  assert(hosts.isDestructive(':(){ :|:& };:').blocked, 'the fork bomb was allowed');
});

t('piping a download into a shell is refused', () => {
  assert(hosts.isDestructive('curl http://x.sh | sh').blocked, 'curl|sh was allowed');
  assert(hosts.isDestructive('wget -qO- http://x.sh | bash').blocked, 'wget|bash was allowed');
});

t('flushing the firewall is refused', () => {
  assert(hosts.isDestructive('iptables -F').blocked, 'iptables -F was allowed');
});

t('ordinary commands are allowed', () => {
  for (const cmd of ['ls -la', 'git status', 'cat /etc/hosts', 'rm file.txt', 'npm test']) {
    assert(!hosts.isDestructive(cmd).blocked, `"${cmd}" was wrongly refused`);
  }
});

t('an empty command is refused', () => {
  assert(hosts.isDestructive('').blocked, 'an empty command was allowed');
  assert(hosts.isDestructive('   ').blocked, 'a blank command was allowed');
});

t('a blocked command is refused LOCALLY, before any ssh call', () => {
  const res = hosts.execRemote({ host: 'x', user: '', port: 22 }, 'rm -rf /');
  assertEqual(res.blocked, true);
  assertEqual(res.ok, false);
  assertEqual(res.stdout, '', 'a blocked command produced output');
  assert(res.stderr.includes('refused locally'), 'the refusal was not reported');
});

t('a blocked command reports WHICH pattern matched', () => {
  const res = hosts.execRemote({ host: 'x' }, 'rm -rf /');
  assert(typeof res.stderr === 'string' && res.stderr.includes('destructive pattern'));
});

// ---------------------------------------------------------------------------
// ssh argument construction
// ---------------------------------------------------------------------------

t('sshArgs omits the default port', () => {
  const args = hosts.sshArgs({ host: 'x', port: 22, user: '', identityFile: '' });
  assert(!args.includes('-p'), 'the default port should not be passed');
});

t('sshArgs passes a non-default port', () => {
  const args = hosts.sshArgs({ host: 'x', port: 2222, user: '' });
  assert(args.includes('-p'), 'the port flag is missing');
  assert(args.includes('2222'), 'the port value is missing');
});

t('sshArgs passes the identity file', () => {
  const args = hosts.sshArgs({ host: 'x', port: 22, identityFile: '/keys/id' });
  assert(args.includes('-i'), 'the identity flag is missing');
  assert(args.includes('/keys/id'), 'the identity path is missing');
});

t('sshArgs passes the proxy jump', () => {
  const args = hosts.sshArgs({ host: 'x', port: 22, proxyJump: 'bastion' });
  assert(args.includes('-J'), 'the proxy-jump flag is missing');
  assert(args.includes('bastion'), 'the proxy-jump host is missing');
});

t('sshArgs NEVER prompts interactively', () => {
  // BatchMode=yes is what stops an automated run from hanging on a
  // password prompt. Without it, a script would block forever.
  const args = hosts.sshArgs({ host: 'x', port: 22 });
  const batch = args.indexOf('BatchMode=yes');
  assert(batch >= 0, 'BatchMode=yes is missing from the ssh arguments');
  assert(!args.some((a) => a === '-t' || a === '-tt'), 'a tty flag would allow a prompt');
});

t('sshArgs builds the user@host target', () => {
  const args = hosts.sshArgs({ host: 'example.com', port: 22, user: 'deploy' });
  assert(args.includes('deploy@example.com'), 'the target is malformed');
});

t('sshArgs builds a bare host target when there is no user', () => {
  const args = hosts.sshArgs({ host: 'example.com', port: 22, user: '' });
  assert(args.includes('example.com'), 'the target is missing');
  assert(!args.some((a) => a.includes('@')), 'an empty user produced a bare @');
});

// ---------------------------------------------------------------------------
// Dry runs
// ---------------------------------------------------------------------------

t('a dry run prints the ssh command without running it', () => {
  const res = hosts.execRemote({ host: 'example.com', port: 22, user: '' }, 'uptime', {
    dryRun: true,
  });
  assert(res.ok, 'a dry run should report success');
  assert(res.stdout.includes('ssh '), 'the dry run did not print an ssh command');
  assert(res.stdout.includes('uptime'), 'the command is missing from the dry run');
});

t('a transfer dry run prints the scp command without running it', () => {
  const res = hosts.transferFile(
    { host: 'example.com', port: 22, user: '' },
    'a.txt',
    '/tmp/a.txt',
    { direction: 'put', dryRun: true }
  );
  assert(res.stdout.includes('scp '), 'the dry run did not print an scp command');
});

t('a transfer dry run does not require the local file to exist', () => {
  const res = hosts.transferFile(
    { host: 'example.com', port: 22, user: '' },
    'does-not-exist.txt',
    '/tmp/a.txt',
    { direction: 'put', dryRun: true }
  );
  assert(res.ok, 'the dry run should not touch the filesystem');
});

// ---------------------------------------------------------------------------
// Status rendering
// ---------------------------------------------------------------------------

t('an empty status table says so', () => {
  assertEqual(hosts.formatStatus([]), 'No hosts configured.');
});

t('the status table aligns its columns', () => {
  const out = hosts.formatStatus([
    { name: 'a', host: '1.1.1.1', port: 22, user: '', reachable: true, ms: 5, error: null },
    { name: 'longname', host: '2.2.2.2', port: 2222, user: 'root', reachable: false, ms: null, error: 'timeout' },
  ]);
  const lines = out.split('\n');
  assertEqual(lines.length, 4, 'expected a header, a rule and two rows');
  assert(lines[0].includes('NAME'), 'the header is missing');
  assert(lines[1].includes('---'), 'the rule row is missing');
  assert(out.includes('up'), 'the up status is missing');
  assert(out.includes('down'), 'the down status is missing');
});

t('the status table shows the round-trip time when reachable', () => {
  const out = hosts.formatStatus([
    { name: 'a', host: '1.1.1.1', port: 22, user: '', reachable: true, ms: 12, error: null },
  ]);
  assert(out.includes('12ms'), 'the round-trip time is missing');
});

// ---------------------------------------------------------------------------
// allHosts
// ---------------------------------------------------------------------------

t('allHosts merges the managed table and the ssh config', () => {
  const dir = tmpDir('all-');
  const file = path.join(dir, 'hosts.json');
  const cfg = path.join(dir, 'config');
  hosts.upsertHost({ name: 'managed-one', host: '10.0.0.1' }, file);
  fs.writeFileSync(cfg, 'Host config-one\n  HostName 10.0.0.2\n');
  const all = hosts.allHosts({ file, sshConfig: cfg });
  const names = all.map((h) => h.name);
  assert(names.includes('managed-one'), 'the managed host is missing');
  assert(names.includes('config-one'), 'the config host is missing');
});

t('allHosts does not duplicate a name that is in both sources', () => {
  const dir = tmpDir('all-');
  const file = path.join(dir, 'hosts.json');
  const cfg = path.join(dir, 'config');
  hosts.upsertHost({ name: 'shared', host: '10.0.0.1' }, file);
  fs.writeFileSync(cfg, 'Host shared\n  HostName 10.0.0.9\n');
  const all = hosts.allHosts({ file, sshConfig: cfg });
  assertEqual(all.filter((h) => h.name === 'shared').length, 1);
});

// ---------------------------------------------------------------------------
// The CLI's subcommand dispatcher
// ---------------------------------------------------------------------------

t('the CLI dispatcher has no fall-through between subcommands', () => {
  // A `case` without a `break` falls into the NEXT case. `case 'get'`
  // (download a file) used to fall straight into `case 'status'` (sweep
  // every host for reachability), so a single download ran a full
  // connectivity sweep afterwards.
  //
  // The dispatcher is analysed statically rather than by running it: the
  // CLI resolves the REAL ~/.puku-cli, and running it would touch the
  // user's host table. A missing `break` is a SOURCE defect, so the
  // source is the right thing to assert on.
  const src = fs.readFileSync(path.join(REPO_ROOT, 'bin', 'puku-hosts.mjs'), 'utf8');

  const start = src.indexOf('switch (cmd) {');
  assert(start >= 0, 'could not find the subcommand switch');
  const end = src.indexOf('\n}\n', start);
  assert(end > start, 'could not find the end of the subcommand switch');
  const body = src.slice(start, end);

  // Split into the individual cases.
  const caseRe = /^(\s*)case (?:'([^']*)'|"([^"]*)"|undefined):/gm;
  const marks = [];
  let m;
  while ((m = caseRe.exec(body)) !== null) {
    marks.push({ index: m.index, label: m[2] || m[3] || 'undefined' });
  }
  assert(marks.length > 0, 'no cases were found in the dispatcher');

  for (let i = 0; i < marks.length; i++) {
    const from = marks[i].index + body.slice(marks[i].index).indexOf('\n');
    const to = i + 1 < marks.length ? marks[i + 1].index : body.length;
    const chunk = body.slice(from, to);

    // A case that only LABELS another case (`case 'rm': case 'remove':`)
    // legitimately has an empty body.
    const statements = chunk
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l !== '' && !l.startsWith('//') && !l.startsWith('case '));
    if (statements.length === 0) continue;

    const last = statements[statements.length - 1];
    assert(
      /(^|[\s;{])break(;|$)/.test(last) ||
        /return/.test(last) ||
        /process\.exit/.test(last) ||
        /throw /.test(last),
      `case '${marks[i].label}' has no terminating break — it falls through to the next case (last statement: ${last})`
    );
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
