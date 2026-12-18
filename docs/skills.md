# Cronus Skills Guide

Cronus ships 15 skills from `packages/cronus-skills/skills.json` across two tiers:

- **`core` (3 skills):** Cronus setup, delivery governance, and RSI self-improvement. Bundled automatically into the Copilot CLI plugin (`plugin/skills`); installable via `cronus skills install` on other channels.
- **`optional` (12 skills):** Focused engineering workflows (from `mattpocock/skills`, `cursor/plugins/pstack`, and local authoring). Opt-in via `cronus skills install` so you avoid prompt bloat and name collisions.

Skills guide **how** you shape work, test, review, or harden a repo. Cronus's delivery kernel (`understand → plan → implement → verify → review → finalize`) remains the source of truth for approvals and completion evidence.

---

## When to Use Which Skill

Do not run every skill on every task. Pick only the skills that match real friction in the current step.

### 1. Setup & Governance (`core`)

| Skill | Invocation | Use when | Skip when |
| --- | --- | --- | --- |
| `cronus-setup` | model / user | Bootstrapping or validating `cronus.config.json`, `cronus.native.json`, or `cronus.taste.json`. | Policy files are already valid and unchanged. |
| `cronus` | model / user | Drafting grounded PRDs (`cronus prd context/draft`) or running L1–L5 delivery governance. | Casual exploratory chat outside managed delivery. |
| `cronus-rsi` | model / user | User explicitly asks to triage historical Cronus failures and propose/replay/apply RSI defense mutations. | Routine feature or bug delivery. |

### 2. Before Planning (`optional`)

Use these before freezing [`SPEC.md`](../templates/SPEC.md) and running `/cronus start`:

| Skill | Invocation | Use when | Skip when |
| --- | --- | --- | --- |
| `reframe` | user (`/reframe`) | You cannot name the problem shape clearly and want domain terminology + neighboring-field patterns. | Problem and terminology are already crisp. |
| `sharpen` | user (`/sharpen`) | A prompt is shallow or under-specified and you want a deeper, experiment-backed rewrite before acting. | Requirements and verification checks are already tight. |
| `grilling` | model / user | Requirements or design decisions have open branches that need structured Q&A before writing `SPEC.md` or `cronus_plan`. | Small, unambiguous task with zero design forks. |

### 3. Build & Verify (`optional`)

| Skill | Invocation | Use when | Skip when |
| --- | --- | --- | --- |
| `create-verification-skill` | user (`/create-verification-skill`) | Repo lacks a scripted, repeatable way to launch and verify real UI/CLI/service behavior; detects the current host and generates `<skills-dir>/verify-<app>/`. | Repo already has reliable end-to-end verification commands. |
| `tdd` | model / user | Implementing behavior or fixing bugs test-first at agreed public seams (red → green, vertical slices). | Pure docs/config edits or spikes where no practical test seam exists yet. |
| `wizard` | model / user | Creating a step-by-step interactive bash wizard for manual human-only setup (credentials, external dashboards, one-off cutovers). | The agent can execute the step directly. |
| `handoff` | user (`/handoff`) | Compacting in-flight session state into a temporary handoff file (`$TMPDIR`) for a fresh agent session. | Finishing within the current session. |

### 4. Review, Ship & Harden (`optional`)

| Skill | Invocation | Use when | Skip when |
| --- | --- | --- | --- |
| `code-review` | model / user | Reviewing a branch, PR, or diff against both repo standards and originating spec. | Trivial one-line edits or when already covered by required L2 review. |
| `commit-it` | model / user | Creating clean Conventional Commits (and splitting mixed-concern diffs into logical commits). | Work is not ready to commit. |
| `resolving-merge-conflicts` | model / user | Resolving an active git merge or rebase conflict using commit/PR intent. | Clean working tree / no conflicts. |
| `correct` | user (`/correct`) | Agents keep repeating the same repo mistake (2+ times); encode the fix at the highest level (architecture → types → lint → test → docs last). | One-off mistake; run as a separate hardening pass, not inside feature delivery. |
| `writing-for-agents` | model / user | Authoring or trimming `AGENTS.md`, `CLAUDE.md`, or `SKILL.md` files for reliable agent discovery and minimal context load. | Human-only docs or ordinary code changes. |

> **Invocation note:** `user`-only skills set `disable-model-invocation: true`, so they add zero ambient prompt cost until you explicitly invoke them.

---

## Typical Local Workflow

1. **Clarify (only if fuzzy):** `/reframe` or `/sharpen` → `grilling` → freeze requirements in `SPEC.md` (see [`templates/SPEC.md`](../templates/SPEC.md)).
2. **Deliver with Cronus:** `/cronus start L1|L2` → `cronus_plan` → implement (with `tdd` when practical) → `cronus_verify` (optionally backed by checks generated via `/create-verification-skill`) → `cronus_finalize`.
3. **Finish & harden (as needed):** `code-review` → `commit-it` → `/handoff` (across sessions) or `/correct` (separate pass after repeated mistakes).

---

## Installing & Managing Skills

```bash
# Inspect installed, drifted, foreign, and available skills across channels
cronus skills list

# Install selected optional skills to all configured channels
cronus skills install reframe sharpen correct create-verification-skill

# Restrict to one host channel: claude-code, opencode, or pi
cronus skills install grilling tdd --host claude-code

# Remove Cronus-owned skills (never touches foreign directories)
cronus skills uninstall reframe --host claude-code
```

Configured user-level channels (`packages/cronus-core/src/skills-channels.ts`):

- `claude-code` → `~/.claude/skills`
- `opencode` → `~/.config/opencode/skill`
- `pi` → `~/.pi/agent/skills`

Copilot CLI receives `core` skills directly through `cronus plugin install copilot --apply`.
