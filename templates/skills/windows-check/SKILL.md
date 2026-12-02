---
name: windows-check
description: Audit scripts and project files for Windows portability problems — POSIX-only assumptions, path separators, chmod, CRLF, case sensitivity. Use when the user asks to "check Windows compatibility", "will this work on Windows", or is preparing a cross-platform project.
---

# Windows Portability Check

Audit the project for assumptions that break on Windows.

## 1. Scope

Scan the working tree, skipping `node_modules`, `.git`, `dist`, `build`, `vendor`, `target`, `coverage`, and minified bundles.

Prioritise: shell scripts (`.sh`, `.bash`), Makefiles, CI workflows, npm scripts, Dockerfiles, and any code that shells out.

## 2. Checks

### Path handling
- Hardcoded `/` path separators in string concatenation or `path.join` arguments
- Hardcoded POSIX absolute paths (`/usr/bin`, `/etc/...`, `/tmp/...`, `/home/...`)
- Windows-invalid characters in generated filenames (`:`, `*`, `?`, `"`, `<`, `>`, `|`)
- Reserved Windows device names as filenames: `CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`
- Trailing dots or spaces in path segments (Windows silently strips them)
- Case-sensitivity assumptions — `Readme.md` vs `README.md` will collide on Windows/macOS but not Linux
- Path length over 260 characters (no `\\?\` prefix) — common with long node_modules paths

### Shell assumptions
- `chmod`/`chmod +x` used as the only way to mark a script executable — NTFS ignores POSIX permission bits; use `sh script.sh` or a Node shebang invocation instead
- `#!/bin/sh` or `#!/usr/bin/env bash` shebangs with no Windows equivalent — the file must be invoked via an interpreter
- `bash`-only syntax (`[[ ]]`, arrays, `${var,,}`, process substitution `<(...)`, `local -a`) in a file claimed to be `sh`-compatible
- `sed -i` without a backup suffix — BSD/GNU flag differences; `sed -i ''` on macOS vs `sed -i` on Linux
- `grep -P` — not supported in macOS/BSD grep
- `readlink -f` — GNU-only; macOS needs `greadlink`
- `cp --parents`, `rsync`, `realpath`, `mktemp --suffix` — GNU-only flags
- `export VAR=value` POSIX-style in a `.cmd`/`.bat` file
- `$(...)` command substitution inside a `.bat` file (needs `for /f` or `%%`)

### Line endings & encoding
- A `.gitattributes` that does not set `* text=auto eol=lf` — Windows checkouts will convert LF to CRLF and break shell scripts
- `.sh`/`.bash`/`.bashrc` files committed with CRLF endings — shebang will fail with `\r`
- Files opened in text mode where binary content is expected (`fs.readFileSync(p)` instead of `'utf8'` on a binary read is fine, but writing with `os.EOL` into a script is not)

### Tooling
- Scripts that assume `apt`, `brew`, or `yum` without a Windows branch
- `choco`/`winget`/`scoop` invoked without checking availability
- Docker commands that assume a Linux shell in the container entrypoint
- `make` invoked without a Windows equivalent check

### PowerShell interop
- Bash quoting (`"..."` with embedded `\"`, single-quoted globs) pasted into PowerShell — PowerShell uses backtick escaping and treats `'` differently
- `&&` chaining in `.ps1` — only valid in PowerShell 7+; PowerShell 5.1 needs `;` or `if ($?)`
- `$env:VAR` written as `$VAR` in a PowerShell context, or `%VAR%` in bash context

## 3. Report format

```
HIGH    scripts/deploy.sh:14      uses sed -i without suffix — breaks on macOS/BSD
HIGH    Makefile:22               chmod +x is the only executable marker — no-op on NTFS
MEDIUM  .github/workflows/ci.yml:8  no eol=lf in .gitattributes — shell scripts break on Windows checkout
LOW     src/path.js:22           hardcoded '/tmp/' fallback
```

For each finding: file, line, what breaks, and the fix — ideally a concrete cross-platform snippet.

## 4. Fixes

Only apply changes when asked. When suggesting a fix, prefer, in order:
1. A language-level cross-platform API (`path.join`, `os.tmpdir()`, `path.sep`)
2. A Node-based equivalent of the shell one-liner
3. A guarded shell branch (`if command -v X >/dev/null 2>&1`)

Also verify the project has a `.gitattributes`. If not, propose:

```
* text=auto eol=lf
*.bat text eol=crlf
*.cmd text eol=crlf
*.ps1 text eol=crlf
*.sh text eol=lf
```

Summarise the count by severity at the top, and state clearly if the project is already Windows-clean.
