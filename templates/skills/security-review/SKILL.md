---
name: security-review
description: Audit the working tree for hardcoded secrets, insecure defaults, and OWASP-style issues. Use when the user asks to "security review", "check for secrets", "audit for vulnerabilities", or before pushing to a public repo.
---

# Security Review

Perform a focused security audit of the current working tree. Work in this order and stop if a critical finding appears early — report it immediately rather than burying it.

## 1. Secrets scan (highest priority)

Search the working tree for credential-shaped strings. Skip `node_modules`, `.git`, `dist`, `build`, `vendor`, `target`, coverage dirs.

Look for:
- API keys / tokens: `ghp_`, `gho_`, `ghu_`, `ghs_`, `github_pat_`, `sk-`, `sk-ant-`, `AKIA`, `ASIA`, `AIza`, `ya29.`, `xox[baprs]-`, `-----BEGIN [A-Z ]*PRIVATE KEY-----`, `glpat-`, `npm_`, `SG.`, `dop_v1_`
- Connection strings with inline credentials: `://user:pass@`
- AWS access key ids, Slack tokens, Stripe keys, SendGrid keys, Twilio tokens, Telegram bot tokens
- JWTs: `eyJ[A-Za-z0-9_-]{10,}\.eyJ`
- Generic assignments: `password = "..."`, `secret = "..."`, `api_key = "..."`, `token = "..."` where the value is a literal (not `${...}` or `process.env...`)

Also check for:
- `.env` files that are not gitignored — run `git check-ignore -v .env` and report if untracked
- `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.keystore`, `id_rsa*`, `credentials.json`, `service-account*.json` inside the repo

## 2. Dangerous patterns

Grep for:
- `eval(`, `new Function(`, `setTimeout("` with a string body
- `child_process.exec` / `execSync` built from template literals or user input
- `shell: true` in `spawn`/`exec`
- SQL string concatenation instead of parameterized queries
- `dangerouslySetInnerHTML` without sanitization
- `innerHTML =` with non-literal content
- `os.system`, `subprocess.*shell=True`, `pickle.loads`, `yaml.load` without `SafeLoader`
- `fs` writes to paths built from user input (path traversal)
- `http` (not `https`) URLs for API calls
- Disabled TLS verification: `rejectUnauthorized: false`, `verify=False`, `InsecureSkipVerify`

## 3. Dependency & config hygiene

- Check for a lockfile; note if missing
- Read `.gitignore` and flag missing entries for `.env`, `*.pem`, `node_modules`, `dist`
- Look for `debug: true`, `verbose: true`, `NODE_ENV` hardcoded, or `mock`/`test` credentials left in production code paths
- Look for default passwords or `admin/admin` style defaults in config files
- Check `package.json` scripts for `postinstall` scripts that do anything unexpected

## 4. Report format

Group findings by severity and give a file:line for every finding:

```
CRITICAL  path/to/file.js:42   hardcoded API key in source
HIGH      path/to/file.js:10   shell: true with interpolated input
MEDIUM    path/to/other.js:5    TLS verification disabled
LOW       path/to/conf.yml:3    debug logging left enabled
```

For each finding include: the file, the line, a one-line description, the offending snippet (redact the middle of any secret — show first 4 and last 2 characters only), and a concrete suggested fix.

If nothing is found, say so explicitly and list which checks ran, so the user knows the audit was real rather than skipped.

## 5. Remediation

Only apply fixes when the user asks. Default to reporting. If asked to fix:
- Replace hardcoded secrets with environment variable reads and add a `.env.example` entry
- Add the missing `.gitignore` entries
- Do NOT commit, push, or delete anything without explicit instruction
- If a secret was committed in git history, note that removing it from the working tree is insufficient — the credential must be rotated, and the history rewritten with `git filter-repo` or BFG

Never write the full value of a discovered secret into the report or into any file.
