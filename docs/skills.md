# Cronus Skills Guide

Cronus ships 10 curated skills from `packages/cronus-skills/skills.json` across two tiers:

- **`core` (2 skills):** `cronus` and `cronus-setup`. Bundled automatically into the Copilot CLI plugin (`plugin/skills`); OpenCode, Pi, and Claude Code install them via `cronus skills install`.
- **`optional` (8 skills):** Focused engineering workflows (`blast-radius`, `diagnosing-bugs`, `grilling`, `in-your-own-words`, `tdd`, `code-review`, `correct`, `create-verification-skill`). Opt-in via `cronus skills install` to avoid prompt bloat and name collisions.

Skills guide **how** you clarify, diagnose, build, review, or harden a repo. Cronus's delivery kernel (`understand → plan → implement → verify → review → finalize`) remains the source of truth for approvals and completion evidence (see [`docs/native-plugins.md`](native-plugins.md)).

---

## When to Use Which Skill

Do not run every skill on every task. Pick only the skills that match real friction in the current step.

### 1. Setup & Governance (`core`)

| Skill | Invocation | Use when | Skip when |
| --- | --- | --- | --- |
| `cronus-setup` | model / user | Bootstrapping or validating `cronus.config.json`, `cronus.native.json`, or `cronus.taste.json`. | Policy files are already valid and unchanged. |
| `cronus` | model / user | Drafting grounded PRDs (`cronus prd context/draft`) or running native L1/L2 `/cronus` delivery governance. | Casual exploratory chat outside managed delivery. |

### 2. Clarify & Investigate (`optional`)

Use these before freezing [`SPEC.md`](../templates/SPEC.md) or when isolating tricky failures and change risk:

| Skill | Invocation | Use when | Skip when |
| --- | --- | --- | --- |
| `grilling` | model / user | Requirements or design decisions have open branches that need structured Q&A before writing `SPEC.md` or `cronus_plan`. | Small, unambiguous task with zero design forks. |
| `in-your-own-words` | user (`/in-your-own-words`) | Requirements are already stated, and you want one concise, code-grounded restatement of scope, non-goals, assumptions, and acceptance checks before planning or editing. | Open-ended design exploration that needs multi-round `grilling`. |
| `diagnosing-bugs` | model / user | Tracking down hard bugs or performance regressions by building a tight pass/fail reproduction loop first. | Root cause is already obvious or covered by an existing failing test. |
| `blast-radius` | user (`/blast-radius`) | Checking what a change could break outside the diff and proving safety by running real code before shipping. | Trivial isolated edit with no cross-module callers or shared state. |

### 3. Build & Verify (`optional`)

| Skill | Invocation | Use when | Skip when |
| --- | --- | --- | --- |
| `tdd` | model / user | Implementing behavior or fixing bugs test-first at agreed public seams (red → green, vertical slices). | Pure docs/config edits or spikes without a practical test seam yet. |
| `create-verification-skill` | user (`/create-verification-skill`) | Repo lacks a scripted, repeatable way to launch and verify real UI/CLI/service behavior; detects the current host and generates `<skills-dir>/verify-<app>/`. | Repo already has reliable end-to-end verification commands. |

### 4. Review & Harden (`optional`)

| Skill | Invocation | Use when | Skip when |
| --- | --- | --- | --- |
| `code-review` | model / user | Reviewing a branch, PR, or diff against both repo standards and local `SPEC.md`. | Trivial one-line edits or work already covered by required L2 review. |
| `correct` | user (`/correct`) | Agents keep repeating the same repo mistake (2+ times); encode the fix at the highest level (architecture → types → lint → test → docs last). | One-off mistake; run as a separate hardening pass, not inside feature delivery. |

> **Invocation note:** `user`-only skills (`blast-radius`, `correct`, `create-verification-skill`, `in-your-own-words`) set `disable-model-invocation: true`, so they add zero ambient prompt cost until you explicitly invoke them.

---

## Typical Local Workflow

1. **Clarify or diagnose (only if needed):** `grilling` (open design branches), `/in-your-own-words` (one-shot comprehension check on an already-stated task), or `diagnosing-bugs` (hard failures/regressions) → freeze requirements in `SPEC.md` (see [`templates/SPEC.md`](../templates/SPEC.md)).
2. **Deliver with Cronus:** `/cronus start L1|L2` → `cronus_plan` → implement (with `tdd` when practical) → `cronus_implemented` → `cronus_verify` (optionally backed by checks generated via `/create-verification-skill`) → `cronus_finalize`.
3. **Review & harden (as needed):** `/blast-radius` or `code-review` before shipping; `/correct` in a separate pass after repeated mistakes.

---

## Installing & Managing Skills

```bash
# Inspect installed, drifted, foreign, and available skills across channels
cronus skills list

# Install selected optional skills to all configured channels
cronus skills install blast-radius diagnosing-bugs tdd code-review

# Install core skills on hosts whose native plugin does not bundle them
cronus skills install cronus cronus-setup --host claude-code

# Restrict to one host channel: claude-code, opencode, or pi
cronus skills install grilling correct create-verification-skill --host opencode

# Remove Cronus-owned skills (never touches foreign directories)
cronus skills uninstall blast-radius --host claude-code
```

Per-channel delivery (`packages/cronus-core/src/skills-channels.ts`):

- **Copilot CLI:** Bundles `core` skills (`cronus`, `cronus-setup`) directly through `cronus plugin install copilot --apply`.
- **Claude Code, OpenCode, and Pi:** Native plugins do not bundle core skills; install `core` and `optional` skills via `cronus skills install`:
  - `claude-code` → `~/.claude/skills`
  - `opencode` → `~/.config/opencode/skill`
  - `pi` → `~/.pi/agent/skills`
