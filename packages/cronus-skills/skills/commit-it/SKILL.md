---
name: commit-it
description: 'Execute git commit with conventional commit message analysis, intelligent staging, and message generation. Use when user asks to commit changes, create a git commit, or mentions "/commit". Supports: (1) Auto-detecting type and scope from changes, (2) Generating conventional commit messages from diff, (3) Interactive commit with optional type/scope/description overrides, (4) Intelligent file staging for logical grouping, (5) Defaulting to a series of small, logical commits grouped by concern when a diff mixes concerns'
license: MIT
allowed-tools: Bash
---

# Git Commit with Conventional Commits

## Overview

Create standardized, semantic git commits using the Conventional Commits specification. Analyze the actual diff to determine whether the work should ship as a single commit or, when it mixes concerns, as a default series of small, review-friendly commits. Then choose appropriate type, scope, and message for each commit.

## Conventional Commit Format

```
<type>[optional scope]: <description>

[optional body]

[optional footer(s)]
```

## Commit Types

| Type       | Purpose                        |
| ---------- | ------------------------------ |
| `feat`     | New feature                    |
| `fix`      | Bug fix                        |
| `docs`     | Documentation only             |
| `style`    | Formatting/style (no logic)    |
| `refactor` | Code refactor (no feature/fix) |
| `perf`     | Performance improvement        |
| `test`     | Add/update tests               |
| `build`    | Build system/dependencies      |
| `ci`       | CI/config changes              |
| `chore`    | Maintenance/misc               |
| `revert`   | Revert commit                  |

## Breaking Changes

```
# Exclamation mark after type/scope
feat!: remove deprecated endpoint

# BREAKING CHANGE footer
feat: allow config to extend other configs

BREAKING CHANGE: `extends` key behavior changed
```

## Workflow

### 1. Analyze Diff and Decide Commit Strategy

Start by determining whether the changes represent one logical concern or several.

- If the diff is a **single concern**, prepare one conventional commit.
- If the diff spans **multiple concerns**, default to proposing a short commit plan that breaks the work into a series of small, logical commits.
- Group commits by reviewer-friendly boundaries such as: refactor vs feature, API vs UI, bug fix vs test coverage, dependency/config vs app code, or shared utilities vs call sites.
- Prefer the smallest sensible commit that still leaves the tree coherent and buildable after each step.
- Do **not** collapse mixed-concern work into a single commit unless the user explicitly asks for that or the changes cannot be split safely.

When multiple commits are warranted, explicitly propose something like:

1. `<type>[scope]: <description>` — first concern
2. `<type>[scope]: <description>` — second concern
3. `<type>[scope]: <description>` — follow-up tests/docs/cleanup

The default goal is easy review one commit at a time, not maximum compression.

```bash
# If files are staged, use staged diff
git diff --staged

# If nothing staged, use working tree diff
git diff

# Also check status
git status --porcelain
```

### 2. Stage Files by Commit Group (if needed)

If nothing is staged or you want to group changes differently, stage only the files or hunks for the current logical commit:

```bash
# Stage specific files
git add path/to/file1 path/to/file2

# Stage by pattern
git add *.test.*
git add src/components/*

# Interactive staging
git add -p
```

**Never commit secrets** (.env, credentials.json, private keys).

When the diff mixes concerns, repeat staging and committing for each concern in order unless the user explicitly directs otherwise.

### 3. Generate Commit Message(s)

Analyze each planned commit to determine:

- **Type**: What kind of change is this?
- **Scope**: What area/module is affected?
- **Description**: One-line summary of what changed (present tense, imperative mood, <72 chars)
- **Body**: For larger or multi-area changes, add a short body (1-3 bullets or sentences) explaining key intent/impact

For mixed-concern work, ensure each message clearly matches its concern and avoid vague sequences like "part 1" or "misc updates".

### 4. Execute Commit(s)

```bash
# Single line (small, single-area changes)
git commit -m "<type>[scope]: <description>"

# Multi-line with body/footer (recommended for larger or multi-area changes)
git commit -m "$(cat <<'EOF'
<type>[scope]: <description>

<optional body>

<optional footer>
EOF
)"
```

For a commit series, execute one commit at a time, re-checking the remaining diff between commits so the next grouping still makes sense.

## Best Practices

- One logical change per commit
- When a diff contains multiple concerns, split it by default into a short series of small commits grouped by concern
- Optimize for reviewability: each commit should be understandable on its own
- Prefer multiple small, coherent commits over one large mixed-purpose commit
- Present tense: "add" not "added"
- Imperative mood: "fix bug" not "fixes bug"
- For larger or multi-area changes, include a short body describing what changed and why
- Reference issues: `Closes #123`, `Refs #456`
- Keep description under 72 characters

## Git Safety Protocol

- NEVER update git config
- NEVER run destructive commands (--force, hard reset) without explicit request
- NEVER skip hooks (--no-verify) unless user asks
- NEVER force push to main/master
- If commit fails due to hooks, fix and create NEW commit (don't amend)
