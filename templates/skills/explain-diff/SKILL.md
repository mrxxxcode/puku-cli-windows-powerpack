---
name: explain-diff
description: Explain a git diff line by line in plain language, grouped by file and hunk. Use when the user asks to "explain this diff", "what does this change do", "walk me through the changes", or reviews a diff they did not write.
---

# Explain Diff

Explain what a diff actually does, in plain language.

## 1. Pick the diff

- No argument → `git diff` for unstaged changes; if the tree is clean, `git diff HEAD~1 HEAD` (the last commit)
- "staged" → `git diff --cached`
- "HEAD" or "last commit" → `git show HEAD`
- "main" / "main..HEAD" → `git diff main...HEAD`
- "all" → `git diff main...HEAD` (or the detected default branch)

If the diff is empty, say so and stop.

## 2. Read the context, not just the diff

For each changed file, read enough surrounding code to understand the change — the diff alone hides intent. Use `git diff -U10` for wider context when the intent is unclear.

## 3. Explain in this shape

Organize by file. For each file:

```
### path/to/file.ts
<One sentence: what this file does now, in terms of the change.>

- `+` line 42-48 — new function `parseInvoice` that validates ...
- `~` line 51 — the discount calculation now uses the rounded subtotal instead of the raw one
- `-` line 60 — removed the old hardcoded 15% rate, now reads `settings.taxRate`
```

Then a short **Impact** paragraph per file: what behaviour changes for a user, what breaks, what depends on it.

Finally a **Summary** section with the two or three things that actually matter. Lead with those.

## 4. Call out what matters

Explicitly flag:
- **Behaviour changes** — anything a user would notice
- **Breaking changes** — removed APIs, changed signatures, changed defaults, changed file formats
- **Migration needs** — data that must be rewritten, config that must be updated
- **Risk** — where the change touches auth, money, permissions, or concurrency
- **Dead code** — functions, imports, flags, or config keys that are now unused
- **Test gaps** — changed behaviour with no corresponding test change

If the change looks unintentional (leftover debug logging, an unrelated hunk, a commented-out block), say so plainly.

## 5. Style

- Explain *why* the change exists, not just what changed
- Use the domain vocabulary of the codebase, not generic programming terms
- Do not repeat the diff back verbatim — that is not an explanation
- Keep per-file sections to a few lines each; a 500-line diff does not need 500 lines of prose
- If a hunk is genuinely obvious (`import` reordering, whitespace), say "cosmetic" and move on

If the user asks for a different level of detail — "explain like I'm new to this codebase" or "one line per file" — adapt.
