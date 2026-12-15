---
name: cronus
description: "Cronus PRD drafting with the active host session model, plus L1-L5 delivery governance. Use for draft PRDs from briefs, SDLC delivery, quality gates, architecture diffs, or PR readiness."
---

# Cronus SDLC Delivery Governance

Cronus enforces evidence-backed delivery gates on top of the host model loop.

## PRD Drafting (before delivery)

Use the model already selected for this host session; Cronus does not select
or call a second model. If a managed `/cronus start` run is active, wait for
the human to release it before drafting.

1. Run `cronus prd context <brief.md>` in the worktree root. Read its `digest`
   and numbered `facts`; `B` IDs cite brief lines, `R` IDs cite sampled repo
   routes/types/UI. Sampled facts are not a complete codebase inventory.
2. Compose a JSON object at `.cronus-evidence/prd-candidate.json`:
   `{"contextDigest":"<digest>","draft":{"title":"...","user":null,
   "problem":null,"outcomes":[],"inScope":[],"outOfScope":[],"flows":[],
   "acceptanceCriteria":[],"edgeCases":[],"risks":[],"openQuestions":[]}}`.
   Replace null user/problem with `{"text":"...","sourceIds":["B2"]}` when
   supported. Every array item has that same shape; use `sourceIds: []` for
   proposals. Keep business unknowns as questions; do not invent targets or
   turn repository facts into user research.
3. Run `cronus prd draft <brief.md>`. If context changed, refresh it and revise
   candidate before retrying. Remove only the candidate JSON after success.
   Review `.cronus-evidence/prd-draft.md` with the human; its findings and
   citations require verification. Never treat a draft as approved requirements
   or start delivery from it. Human places the approved PRD in product docs.

## Native Managed Delivery (`/cronus`), Playbooks & Developer Taste

In Copilot CLI (and Pi, DSH, OpenCode), humans can run a governed native session directly in chat:
- `/cronus start L1|L2 [policy-path]` — Start a managed run (`cronus.native.json`). Only the human can issue `/cronus` commands; the model cannot authorize them.
- `/cronus status`, `/cronus approve <rev>`, `/cronus approve-checks <rev>`, `/cronus review <requirement|correctness|security> <pass|fail> <rev> <notes>`, `/cronus resume`, `/cronus release`, `/cronus cancel`.
- **Opt-in Playbooks**: Set `"schemaVersion": 2` and `"playbook": { "id": "<id>" }` in `cronus.native.json`. Use `cronus playbook list` and `cronus playbook show <id>` to select a built-in or project playbook. Plan sections and configured verify-failure limits are enforced; stage guidance is advisory. Built-in `read-only-investigation` and `runtime-trace-forensics` block native file edits; project overrides and approved shell checks remain trusted.
- **Advisory Developer Taste**: Optional `"taste": { "profile": "<id>" }` from `cronus.taste.json` freezes preference context alongside plans (`advisoryNotes`) without granting check or permission authority.

## Core Capabilities

1. **L1–L5 Delivery Autonomy**:
   - `L1`: Local verified code (`cronus run "<goal>" --level L1`)
   - `L2`: Code review across requirement, correctness and security dimensions (`--level L2`)
   - `L3`: Local PR readiness evidence (`.cronus-evidence/PR_READY.md`)
   - `L4`: Local CI-equivalent checks (`.cronus-evidence/ci-report.json`)
   - `L5`: Client signoff package (`.cronus-evidence/DELIVERY_SIGNOFF.md`)

2. **Gated SDLC Operations**:
   - Ground & AST Topology: `cronus ground`
   - Semantic AST Diff: `cronus diff`
   - Architecture & ADR Planning: `cronus plan "<goal>"`
   - Guarded Pre-flight Audit: `cronus audit` (rejects secrets & protected path violations)
   - Gate 4 Verification: `cronus verify`
   - Autonomous Auto-Repair Loop: `cronus fix [maxRetries]`
   - Client Signoff: `cronus signoff "<goal>"`

## Natural Language Workflow

When user asks to implement or verify a feature under Cronus governance:
1. Ground against project AST: check routes, domain types, and topology.
2. Plan tasks and identify acceptance criteria.
3. Conduct pre-flight audit with Cronus Guard to ensure no sensitive files are touched.
4. Synthesize changes and run tests.
5. If verification fails, engage `cronus fix` or address diagnostics surgically.
6. Verify Gate 4 and compile signoff evidence package.
