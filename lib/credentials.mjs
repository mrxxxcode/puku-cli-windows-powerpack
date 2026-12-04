/**
 * lib/credentials.mjs — secret storage for the Windows Powerpack.
 *
 * WHY THIS EXISTS
 * ---------------
 * puku-cli keeps its secrets in `~/.puku-cli/.credentials.json` — a PLAIN
 * TEXT file. On macOS the bundle prefers the system keychain; on Windows
 * there is no equivalent backend, so everything falls back to the plaintext
 * file.
 *
 * That is a real weakness on a Windows box, because:
 *   - the file inherits the ACL of `~/.puku-cli`, which on a default
 *     install is readable by other local users,
 *   - it is copied into `~/.puku-cli/backups/` on every `init`, so secrets
 *     multiply,
 *   - it is picked up by cloud-sync folders (OneDrive, Dropbox) that sync
 *     the home directory.
 *
 * This module provides two better Windows backends:
 *
 *   windows-credential  the native Windows Credential Manager (the same
 *                       store that backs `cmdkey` and "Windows Credentials").
 *                       Encrypted with DPAPI, scoped to your Windows
 *                       account, invisible to other users.
 *
 *   dpapi              a JSON file whose CONTENTS are encrypted with
 *                       `ProtectedData` (DPAPI, CurrentUser scope). The
 *                       file is still a readable JSON shell, so the reader
 *                       can list the secret NAMES, but the values decrypt
 *                       only under the Windows account that wrote them.
 *
 * Both are selectable, and the plaintext file remains available as a
 * fallback for machines where neither is usable (e.g. a Linux CI box).
 *
 * SECURITY RULES
 * --------------
 *   - Secret VALUES are never logged, never printed, and never included in
 *     an error message.
 *   - `list()` returns NAMES only.
 *   - The `get()` call is the only way to obtain a value, and the caller
 *     is responsible for not echoing it.
 *   - The backend choice is persisted in `~/.puku-cli/settings.json` under
 *     `credentials.backend`.
 *
 * THIS MODULE IS PURE — it never writes on import. Every write goes
 * through an explicit call.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';

const IS_WIN = process.platform === 'win32';

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

/** The powerpack home directory. */
export function pukuHome(env = process.env) {
  return env.PUKU_HOME || path.join(os.homedir(), '.puku-cli');
}

/** Where the plaintext credentials file lives. */
export function credentialsPath(home = pukuHome()) {
  return path.join(home, '.credentials.json');
}

/** Where the DPAPI-encrypted credentials file lives. */
export function dpapiPath(home = pukuHome()) {
  return path.join(home, '.credentials.dpapi.json');
}

/** The settings file, used to persist the backend choice. */
export function settingsPath(home = pukuHome()) {
  return path.join(home, 'settings.json');
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function readJson(file, fallback) {
  try {
    const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

/** The credential "target name" prefix — keeps our entries namespaced. */
const TARGET_PREFIX = 'puku-cli:';

/**
 * The Windows Credential Manager target name for a secret.
 *
 * Credential Manager target names are case-insensitive and have a 32,767
 * character limit, so a name is used verbatim with a namespace prefix.
 */
export function targetName(name) {
  return `${TARGET_PREFIX}${name}`;
}

/** Strip the namespace prefix back off a target name. */
export function stripPrefix(target) {
  return target.startsWith(TARGET_PREFIX) ? target.slice(TARGET_PREFIX.length) : target;
}

// ---------------------------------------------------------------------------
// Backend: plaintext file (the upstream-compatible fallback)
// ---------------------------------------------------------------------------

const plaintextBackend = {
  name: 'plaintext',
  description: 'Plain-text file (upstream-compatible, NOT encrypted)',
  secure: false,

  available() {
    return true;
  },

  list() {
    const data = readJson(credentialsPath(), {});
    return Object.keys(data);
  },

  get(name) {
    const data = readJson(credentialsPath(), {});
    return Object.prototype.hasOwnProperty.call(data, name) ? data[name] : null;
  },

  set(name, value) {
    const file = credentialsPath();
    const data = readJson(file, {});
    data[name] = value;
    writeJson(file, data);
    return true;
  },

  delete(name) {
    const file = credentialsPath();
    const data = readJson(file, {});
    if (!Object.prototype.hasOwnProperty.call(data, name)) return false;
    delete data[name];
    writeJson(file, data);
    return true;
  },
};

// ---------------------------------------------------------------------------
// Backend: Windows Credential Manager
// ---------------------------------------------------------------------------

/**
 * A PowerShell script that talks to `CredWrite`/`CredRead` through
 * `CredentialManagement` (the module that ships with Windows 8+).
 *
 * We avoid `cmdkey` for READING because `cmdkey` cannot print a password —
 * only `cmdkey /list` (names, no values) and `cmdkey /generic /user /pass`
 * (write). So the PowerShell path is the only way to get a secret back out
 * of Credential Manager without a native dependency.
 *
 * `CredentialManagement` is present on Windows 8, 8.1, 10 and 11. If it is
 * missing, `available()` returns false and the caller falls back.
 */
const PS_MODULE = `
$ErrorActionPreference = 'Stop'
`;

const PS_WRITE = `${PS_MODULE}
$cred = New-Object System.Management.Automation.PSCredential(
  $env:PUKU_PP_USER,
  (ConvertTo-SecureString -String $env:PUKU_PP_PASS -AsPlainText -Force))
$plain = New-Object System.Management.Automation.PSCredential(
  $env:PUKU_PP_USER,
  (ConvertTo-SecureString -String '' -AsPlainText -Force))
try {
  Import-Module CredentialManagement -ErrorAction Stop
  $target = $env:PUKU_PP_TARGET
  $existing = Get-StoredCredential -Target $target -ErrorAction SilentlyContinue
  if ($existing) { Remove-StoredCredential -Target $target }
  $cred | Export-StoredCredential -Target $target -Persist LocalMachine -Type Generic
  Write-Output 'ok'
} catch {
  Write-Output ("error: " + $_.Exception.Message)
  exit 1
}
`;

const PS_READ = `${PS_MODULE}
try {
  Import-Module CredentialManagement -ErrorAction Stop
  $target = $env:PUKU_PP_TARGET
  $cred = Get-StoredCredential -Target $target -ErrorAction SilentlyContinue
  if ($null -eq $cred) { Write-Output 'missing'; exit 0 }
  $bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($cred.Password)
  try {
    $plain = [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
    Write-Output $plain
  } finally {
    [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  }
} catch {
  Write-Output 'error'
  exit 1
}
`;

const PS_LIST = `${PS_MODULE}
try {
  Import-Module CredentialManagement -ErrorAction Stop
  Get-StoredCredential -ErrorAction SilentlyContinue |
    Where-Object { $_.Target -like 'puku-cli:*' } |
    ForEach-Object { Write-Output $_.Target }
} catch {
  Write-Output 'error'
  exit 1
}
`;

const PS_DELETE = `${PS_MODULE}
try {
  Import-Module CredentialManagement -ErrorAction Stop
  Remove-StoredCredential -Target $env:PUKU_PP_TARGET -ErrorAction SilentlyContinue
  Write-Output 'ok'
} catch {
  Write-Output 'error'
  exit 1
}
`;

/**
 * Run a PowerShell script with the given environment.
 *
 * `spawnSync` (not `execFileSync`) so the secret never appears in a command
 * line — it goes in via the environment block, which is not visible to
 * other processes the way an argument list is.
 */
function runPowerShell(script, env) {
  if (!IS_WIN) return { ok: false, stdout: '', stderr: 'not windows' };
  const res = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { encoding: 'utf8', env: { ...process.env, ...env }, windowsHide: true, timeout: 30000 }
  );
  return {
    ok: res.status === 0,
    stdout: (res.stdout || '').trim(),
    stderr: (res.stderr || '').trim(),
    status: res.status,
  };
}

/** Whether `CredentialManagement` is usable on this machine. */
let _credModuleChecked = false;
let _credModuleAvailable = false;
function credModuleAvailable() {
  if (_credModuleChecked) return _credModuleAvailable;
  _credModuleChecked = true;
  if (!IS_WIN) {
    _credModuleAvailable = false;
    return false;
  }
  const res = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "if (Get-Module -ListAvailable -Name CredentialManagement) { 'yes' } else { 'no' }",
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 20000 }
  );
  _credModuleAvailable = (res.stdout || '').trim() === 'yes';
  return _credModuleAvailable;
}

const windowsCredentialBackend = {
  name: 'windows-credential',
  description: 'Windows Credential Manager (DPAPI-encrypted, per-user)',
  secure: true,

  available() {
    return IS_WIN && credModuleAvailable();
  },

  list() {
    const res = runPowerShell(PS_LIST, {});
    if (!res.ok || res.stdout === 'error') return [];
    return res.stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s.startsWith(TARGET_PREFIX))
      .map(stripPrefix);
  },

  get(name) {
    const res = runPowerShell(PS_READ, { PUKU_PP_TARGET: targetName(name) });
    if (!res.ok || res.stdout === 'error') return null;
    if (res.stdout === 'missing' || res.stdout === '') return null;
    return res.stdout;
  },

  set(name, value) {
    const res = runPowerShell(PS_WRITE, {
      PUKU_PP_TARGET: targetName(name),
      PUKU_PP_USER: 'puku-cli',
      PUKU_PP_PASS: value,
    });
    if (!res.ok || res.stdout !== 'ok') {
      // The error text is deliberately generic — it must not echo the secret.
      return false;
    }
    return true;
  },

  delete(name) {
    const res = runPowerShell(PS_DELETE, { PUKU_PP_TARGET: targetName(name) });
    return res.ok && res.stdout === 'ok';
  },
};

// ---------------------------------------------------------------------------
// Backend: DPAPI-encrypted file
// ---------------------------------------------------------------------------

const PS_PROTECT = `${PS_MODULE}
try {
  Add-Type -AssemblyName System.Security
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($env:PUKU_PP_PLAIN)
  $enc = [System.Security.Cryptography.ProtectedData]::Protect(
    $bytes, $null,
    [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
  [Convert]::ToBase64String($enc)
} catch {
  Write-Output 'error'
  exit 1
}
`;

const PS_UNPROTECT = `${PS_MODULE}
try {
  Add-Type -AssemblyName System.Security
  $enc = [Convert]::FromBase64String($env:PUKU_PP_CIPHER)
  $bytes = [System.Security.Cryptography.ProtectedData]::Unprotect(
    $enc, $null,
    [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
  [System.Text.Encoding]::UTF8.GetString($bytes)
} catch {
  Write-Output 'error'
  exit 1
}
`;

const dpapiBackend = {
  name: 'dpapi',
  description: 'DPAPI-encrypted file (CurrentUser scope, per Windows account)',
  secure: true,

  available() {
    if (!IS_WIN) return false;
    const res = runPowerShell('Write-Output ok', {});
    return res.ok;
  },

  list() {
    const data = readJson(dpapiPath(), {});
    return Object.keys(data);
  },

  get(name) {
    const data = readJson(dpapiPath(), {});
    const cipher = data[name];
    if (typeof cipher !== 'string' || cipher === '') return null;
    const res = runPowerShell(PS_UNPROTECT, { PUKU_PP_CIPHER: cipher });
    if (!res.ok || res.stdout === 'error') return null;
    return res.stdout;
  },

  set(name, value) {
    const res = runPowerShell(PS_PROTECT, { PUKU_PP_PLAIN: value });
    if (!res.ok || res.stdout === 'error' || res.stdout === '') return false;
    const file = dpapiPath();
    const data = readJson(file, {});
    data[name] = res.stdout;
    writeJson(file, data);
    return true;
  },

  delete(name) {
    const file = dpapiPath();
    const data = readJson(file, {});
    if (!Object.prototype.hasOwnProperty.call(data, name)) return false;
    delete data[name];
    writeJson(file, data);
    return true;
  },
};

// ---------------------------------------------------------------------------
// Backend registry
// ---------------------------------------------------------------------------

export const BACKENDS = {
  plaintext: plaintextBackend,
  'windows-credential': windowsCredentialBackend,
  dpapi: dpapiBackend,
};

/**
 * The backend names, in the order they should be offered.
 *
 * The secure ones come first so a fresh install prefers them.
 */
export const BACKEND_NAMES = ['windows-credential', 'dpapi', 'plaintext'];

/**
 * Read the configured backend name from settings.
 *
 * @returns {string}
 */
export function configuredBackend(settings = readJson(settingsPath(), {})) {
  const name = settings && settings.credentials && settings.credentials.backend;
  if (typeof name === 'string' && BACKENDS[name]) return name;
  return 'windows-credential';
}

/**
 * Persist the backend choice.
 *
 * @param {string} name
 */
export function setBackend(name, settingsFile = settingsPath()) {
  if (!BACKENDS[name]) {
    throw new Error(`unknown credential backend: ${name}`);
  }
  const settings = readJson(settingsFile, {});
  settings.credentials = { ...(settings.credentials || {}), backend: name };
  writeJson(settingsFile, settings);
  return name;
}

/**
 * Resolve the backend to use.
 *
 * Falls back through the list until one reports itself available, so a
 * machine without Credential Management still works.
 *
 * @param {string} [preferred]
 * @returns {object} the backend
 */
export function resolveBackend(preferred) {
  const name = preferred || configuredBackend();
  const backend = BACKENDS[name];
  if (backend && backend.available()) return backend;

  for (const candidate of BACKEND_NAMES) {
    const b = BACKENDS[candidate];
    if (b && b.available()) return b;
  }
  // The plaintext backend always reports itself available, so this is
  // unreachable in practice — but a hard fallback beats a crash.
  return plaintextBackend;
}

/**
 * Describe every backend's availability. Used by `puku-powerpack secrets
 * backend` and by doctor.
 */
export function describeBackends() {
  return BACKEND_NAMES.map((name) => {
    const b = BACKENDS[name];
    return {
      name,
      description: b.description,
      secure: b.secure,
      available: b.available(),
    };
  });
}

// ---------------------------------------------------------------------------
// The public API
// ---------------------------------------------------------------------------

/**
 * List the stored secret NAMES.
 *
 * Values are never returned.
 *
 * @param {object} [opts]
 * @param {string} [opts.backend]
 * @returns {string[]}
 */
export function listSecrets(opts = {}) {
  return resolveBackend(opts.backend).list();
}

/**
 * Read a secret value.
 *
 * @param {string} name
 * @param {object} [opts]
 * @returns {string|null}
 */
export function getSecret(name, opts = {}) {
  return resolveBackend(opts.backend).get(name);
}

/**
 * Store a secret value.
 *
 * @param {string} name
 * @param {string} value
 * @param {object} [opts]
 * @returns {boolean}
 */
export function setSecret(name, value, opts = {}) {
  if (typeof name !== 'string' || name.trim() === '') {
    throw new Error('a secret name is required');
  }
  if (typeof value !== 'string' || value === '') {
    throw new Error('a secret value is required');
  }
  return resolveBackend(opts.backend).set(name, value);
}

/**
 * Delete a secret.
 *
 * @param {string} name
 * @param {object} [opts]
 * @returns {boolean} true if it existed
 */
export function deleteSecret(name, opts = {}) {
  return resolveBackend(opts.backend).delete(name);
}

/**
 * Migrate every secret from one backend to another.
 *
 * Useful when upgrading from the plaintext file to a secure backend: the
 * plaintext file is read once, the values are written to the new backend,
 * and the plaintext file is removed.
 *
 * @param {string} toBackend
 * @param {object} [opts]
 * @returns {{migrated: string[], failed: string[], removedPlaintext: boolean}}
 */
export function migrateTo(toBackend, opts = {}) {
  const target = BACKENDS[toBackend];
  if (!target) throw new Error(`unknown credential backend: ${toBackend}`);
  if (!target.available()) {
    throw new Error(`the ${toBackend} backend is not available on this machine`);
  }

  const source = plaintextBackend;
  const names = source.list();
  const migrated = [];
  const failed = [];

  for (const name of names) {
    const value = source.get(name);
    if (value === null) continue;
    if (target.set(name, value)) migrated.push(name);
    else failed.push(name);
  }

  // Only remove the plaintext file when EVERY secret made it across.
  let removedPlaintext = false;
  if (migrated.length === names.length && names.length > 0) {
    try {
      fs.unlinkSync(credentialsPath());
      removedPlaintext = true;
    } catch {
      /* ignore */
    }
  }

  return { migrated, failed, removedPlaintext };
}

/**
 * A redacted description of a secret, safe to print.
 *
 * Shows the name and the length of the value — never the value itself.
 *
 * @param {string} name
 * @param {object} [opts]
 * @returns {{name: string, present: boolean, length: number}}
 */
export function describeSecret(name, opts = {}) {
  const value = getSecret(name, opts);
  return {
    name,
    present: value !== null,
    length: value === null ? 0 : value.length,
  };
}

/**
 * Check that the credential store's own directory is not readable by other
 * local users.
 *
 * On Windows the check is a DACL inspection: if `Everyone` or `Users` has a
 * read ACE, the secrets in that directory are exposed to other accounts on
 * the machine.
 *
 * @param {string} [dir]
 * @returns {{secure: boolean, detail: string, dir: string}}
 */
export function checkDirectoryPermissions(dir = pukuHome()) {
  if (!IS_WIN) {
    return {
      secure: true,
      detail: 'not windows — the POSIX permission bits are not checked',
      dir,
    };
  }

  const res = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `$ErrorActionPreference='SilentlyContinue';` +
        `(Get-Acl -LiteralPath $env:PUKU_PP_DIR).Access |` +
        `Where-Object { $_.IdentityReference -match 'Everyone|Users|BUILTIN\\\\Users' -and ` +
        `$_.AccessControlType -eq 'Allow' -and ` +
        `($_.FileSystemRights.ToString() -match 'Read|FullControl|Modify') } |` +
        `ForEach-Object { Write-Output ($_.IdentityReference.Value + ':' + $_.FileSystemRights) }`,
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, PUKU_PP_DIR: dir },
      windowsHide: true,
      timeout: 20000,
    }
  );

  const out = (res.stdout || '').trim();
  if (res.status !== 0) {
    return {
      secure: false,
      detail: 'could not read the directory ACL — check it manually',
      dir,
    };
  }
  if (out === '') {
    return { secure: true, detail: 'only your account can read this directory', dir };
  }
  return {
    secure: false,
    detail: `other local accounts can read this directory: ${out.split(/\r?\n/).join(', ')}`,
    dir,
  };
}
