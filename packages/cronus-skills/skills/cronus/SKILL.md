---
name: cronus
description: "Cronus PRD drafting with the active host session model and native L1/L2 managed delivery governance. Use for drafting PRDs from briefs or running governed /cronus delivery workflows."
---

# Cronus Delivery Governance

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

## Native Managed Delivery (`/cronus`)

In Copilot CLI (and Pi, OpenCode), humans can run a governed native session directly in chat:
- `/cronus start L1|L2 [policy-path]` — Start a managed run (`cronus.native.json`). Only the human can issue `/cronus` commands; the model cannot authorize them.
- `/cronus status`, `/cronus approve <rev>`, `/cronus approve-checks <rev>`, `/cronus review <requirement|correctness|security> <pass|fail> <rev> <notes>`, `/cronus resume`, `/cronus release`, `/cronus cancel`.
- **Policy Enforcement Options**: Configure `readOnly: true` (blocks native file edits), `requiredPlanSections: [...]` (requires non-empty `##` plan headings), and `maxVerifyFailures: N` (halts back to plan after consecutive failed verification waves) directly in `cronus.native.json`, validated via `cronus setup validate`.
