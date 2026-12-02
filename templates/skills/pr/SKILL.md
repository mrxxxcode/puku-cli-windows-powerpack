---
name: pr
description: Draft a pull request title and body from the branch diff and open it with gh. Use when the user asks to "open a PR", "create a pull request", "make a PR", or "push my branch".
---

# Pull Request

Draft and open a pull request for the current branch.

## 1. Gather context

- `git status` — is the tree clean?
- `git branch --show-current` — current branch name
- `git log --oneline origin/<default-branch>..HEAD` — commits on this branch
- `git diff --stat <default-branch>...HEAD` — files touched
- `git diff <default-branch>...HEAD` — the full diff

Determine the default branch with `git symbolic-ref refs/remotes/origin/HEAD` (fall back to `main` then `master`).

If the branch has no commits ahead of the default branch, stop and tell the user there is nothing to open a PR for.

## 2. Review the diff

Read the full diff and look for problems **before** drafting the description:
- Debug statements, `console.log`, commented-out code
- Secrets or credentials
- Unrelated changes that do not belong in this PR
- Missing test updates for changed behavior
- Breaking API changes without a migration note

Report findings to the user. If anything is serious (a leaked secret, an unrelated 500-line refactor), recommend splitting the PR or fixing before opening.

## 3. Draft title and body

**Title** — under 70 characters, imperative, matches the commit convention already used on the branch. Use the dominant commit type if the commits are consistent; otherwise describe the PR as a whole.

**Body** — this template, trimmed to what actually applies:

```markdown
## Summary
<1-3 bullets describing what this PR does and why>

## Changes
- `<file>`: <what changed and why, one line each>

## Test plan
- [ ] <how to verify — exact commands where possible>

## Notes
<breaking changes, migrations, screenshots, anything reviewers must know>
```

Drop empty sections rather than writing "N/A". Write the bullets in plain language — a reviewer who has not read the diff should be able to follow the summary.

## 4. Push and open

```bash
git push -u origin <branch>
gh pr create --title "<title>" --body "$(cat <<'EOF'
<body>
EOF
)"
```

Use the HEREDOC form for the body so multi-line markdown survives shell quoting.

If `gh` is not authenticated, stop and tell the user to run `gh auth login` themselves (they can type `! gh auth login` in the CLI input box). Do not attempt to log in on their behalf.

## 5. Report

Return the PR URL and mention the CI status if it has started. If checks are failing, show which ones and offer to investigate.
