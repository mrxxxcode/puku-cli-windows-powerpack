---
name: commit
description: Generate a conventional-commit message from the staged diff and commit it. Use when the user asks to "commit", "commit my changes", "write a commit message", or "save this to git".
---

# Commit

Create a git commit from the currently staged changes.

## 1. Inspect before writing

Run these first:
- `git status` — see what is staged and what is not
- `git diff --cached --stat` — scope of the staged change
- `git diff --cached` — the actual staged content
- `git log --oneline -15` — the repo's existing message style

If nothing is staged, stop and ask the user whether to stage everything (`git add -A`), stage specific files, or abort. Do not stage files on your own initiative.

## 2. Write the message

Match the repository's existing convention. If the recent history follows Conventional Commits, use:

```
<type>(<optional scope>): <imperative summary under 72 chars>

<optional body: why the change was made, wrapped at 72 cols>
```

Types: `feat`, `fix`, `refactor`, `perf`, `docs`, `style`, `test`, `build`, `ci`, `chore`, `revert`.

Rules:
- Imperative mood ("add", not "added" / "adds")
- No trailing period on the summary line
- Summary line stays under 72 characters
- Body explains **why**, not **what** — the diff already shows what
- Omit the body entirely for trivial changes; a one-line commit is fine

If the repo history uses a different style (e.g. `fix:`, `feat:`, `JIRA-123:` prefixes, or plain imperative sentences), follow that instead.

## 3. Safety checks before committing

- Never stage or commit files that look like secrets: `.env`, `*.pem`, `*.key`, `id_rsa*`, `credentials.json`, `*.local.json`. If any are staged, unstage them and tell the user.
- If the diff contains a large binary (over ~1 MB) or an obvious build artifact, flag it.
- If the diff touches lockfiles, CI config, or dependency versions, mention it in the body — it affects reviewers.

## 4. Commit

```bash
git commit -m "$(cat <<'EOF'
summary line

body paragraph
EOF
)"
```

Use the HEREDOC form so multi-line messages survive shell quoting.

Attribution trailers are handled by the CLI's `attribution` setting — do not add `Co-Authored-By` manually unless the user asks.

## 5. Report

Tell the user:
- The commit hash (short form)
- The message you used
- The files changed count
- Anything you deliberately left out (unstaged files, skipped secrets)

Then offer to push. Do **not** push unless explicitly asked.

If the pre-commit hook fails, read the failure output, fix the underlying problem, re-stage, and create a **new** commit. Do not use `--amend` and do not use `--no-verify`.
