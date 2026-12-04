# 🔐 Secrets

Store API keys and tokens where Windows protects them, instead of in a
plaintext file next to your config.

---

## Table of contents

- [The three backends](#the-three-backends)
- [Choosing a backend](#choosing-a-backend)
- [The commands](#the-commands)
- [Windows Credential Manager](#windows-credential-manager)
- [DPAPI](#dpapi)
- [The plaintext fallback](#the-plaintext-fallback)
- [Migrating](#migrating)
- [What is never logged](#what-is-never-logged)
- [Checking your exposure](#checking-your-exposure)

---

## The three backends

| Backend | Where the secret lives | Who can read it |
|---|---|---|
| `windows-credential` | **Windows Credential Manager** | your Windows account |
| `dpapi` | a file in `~/.puku-cli` | your Windows account |
| `plaintext` | `~/.puku-cli/credentials.json` | anyone with disk access |

The first two are the point of the feature. The third exists so the
toolkit still works on a machine where neither is available — and so
there is always a way to get a secret *out* of the store.

---

## Choosing a backend

```powershell
puku-secrets backend                      # show the current backend
puku-secrets backend dpapi                # switch
puku-secrets backend windows-credential   # switch
puku-secrets backend plaintext            # switch
```

The choice is stored in `~/.puku-cli/settings.json`:

```json
{
  "credentials": {
    "backend": "dpapi"
  }
}
```

The switch is explicit — a backend is never changed silently. `backend`
with no argument reports which one is active and which are available.

---

## The commands

```powershell
puku-secrets list                          # the secret NAMES, never the values
puku-secrets set NAME value                # store
puku-secrets get NAME                      # print the value
puku-secrets delete NAME                   # remove
puku-secrets describe NAME                 # where it lives, when it was written
puku-secrets doctor                        # check the store and the file permissions
puku-secrets migrate dpapi                 # copy everything into another backend
```

`list` prints names and timestamps. It **never** prints a value — that is
deliberate, so a screenshot of your terminal or a pasted log is safe.

To read a value back you have to ask for it by name:

```powershell
puku-secrets get GITHUB_TOKEN
```

---

## Windows Credential Manager

The `windows-credential` backend talks to the Windows Credential Manager
through a small PowerShell wrapper built on the **`CredentialManagement`**
module — the one that ships with Windows 8 and later. There is no native
dependency and nothing to compile.

Each secret becomes a **Generic Credential** named `puku-cli:<NAME>`:

```
Credential Manager → Windows Credentials → Generic Credentials
  puku-cli:GITHUB_TOKEN
```

The value lives inside the credential vault, encrypted with the
credentials of your Windows account. It is never written to a file the
toolkit controls.

`cmdkey` is deliberately **not** used for reading: it can list names and
write a credential, but it cannot print a password back. The PowerShell
path is the only way to get a secret out of Credential Manager without a
native dependency.

If the `CredentialManagement` module is missing, the backend reports
itself unavailable and the toolkit falls back — it never fails silently
into the plaintext store.

> Credential Manager is per-user and per-device. A secret stored this way
> does not roam to another machine — that is the trade-off for the
> encryption.

---

## DPAPI

The `dpapi` backend encrypts a JSON file with **DPAPI**
(`ProtectedData`, `CurrentUser` scope), the same primitive Windows uses
for its own credentials. Only your Windows account, on this machine, can
decrypt it.

```
~/.puku-cli/.credentials.dpapi.json
```

The file is base64-wrapped ciphertext. Reading it with `notepad` yields
nothing useful; reading it with another account fails.

DPAPI is the right default when you want everything in one place that
still cannot be read by another user or copied to another machine.

---

## The plaintext fallback

```json
{
  "GITHUB_TOKEN": "ghp_…"
}
```

`~/.puku-cli/.credentials.json`. This is the format the bundle's own
macOS keychain backend reads, and it is kept so a migration *out* of a
secure backend is always possible.

It is the weakest option. Use it only when neither Windows backend is
available, and treat the file as a secret itself.

---

## Migrating

```powershell
puku-secrets migrate dpapi
puku-secrets migrate windows-credential
puku-secrets migrate plaintext
```

The migration **copies** every secret from the plaintext store into the
target backend, one at a time, and reports which ones made it across.

The plaintext file is removed **only when every secret migrated
successfully**. If any one failed, the file is left alone, so a partial
migration never loses a secret — and re-running the command finishes the
job.

The migration refuses to run at all if the target backend is not
available on this machine, rather than silently doing nothing.

---

## What is never logged

The secret store never writes a secret value to:

- the console (except the explicit `get`),
- a log file,
- the audit trail,
- an error message,
- a crash report.

If a backend call fails, the error names the **backend** and the
**secret name**, never the value:

```
error: could not write "GITHUB_TOKEN" to the dpapi backend:
       the encryption failed
```

The test suite asserts this: it captures every byte the library writes to
stdout and stderr while a secret is set, read and deleted, and fails if
the value appears in any of it.

---

## Checking your exposure

```powershell
puku-secrets doctor
```

This checks:

1. which backend is active, and whether it is an encrypted one,
2. where the store lives,
3. whether the config directory is readable by other accounts on the
   machine (the Windows DACL is inspected for `Everyone` and `Users`).

```
puku-secrets doctor

Secret store
  backend        dpapi (encrypted)
  home           C:\Users\you\.puku-cli
  dir readable   only your account
```

If the directory is exposed, the offending ACEs are listed:

```
  dir readable   other local accounts can read it
    Users: ReadAndExecute
```

Use `--json` for machine-readable output.

---

## Using a secret from a script

```powershell
$token = puku-secrets get GITHUB_TOKEN
```

Or, without spawning the CLI on every call, from Node:

```js
import { getSecret } from 'puku-cli-windows-powerpack/lib/credentials.mjs';

const token = getSecret('GITHUB_TOKEN');
```

The function returns the value as a string. It never logs it.

Full detail: [`FEATURES.md`](FEATURES.md#credentials).
