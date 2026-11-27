---
name: cronus-rsi
description: "Engineering-grade Recursive Self-Improvement (RSI) closed-loop engine for Cronus. Triage historical failure traces, formulate defense mutations, run holdout replay, and apply/rollback self-evolution revisions."
---

# Cronus RSI (Recursive Self-Improvement) Engine

Cronus RSI turns historical repair churn and review blockers into fortified Guard rules and prompt specifications without breaking baseline tests.

## Three-Phase Closed Loop

```text
Triage (Signals) -> Improver (Mutation) -> Holdout Replay (Verification) -> Decision Card (Apply / Rollback)
```

1. **Triage (`cronus rsi triage`)**:
   - Scans `.cronus-evidence/history.json` for failure signals:
     - `repair_churn`: frequent auto-repair loops
     - `verification_failure`: compiler diagnostics and test failures
     - `review_blocker`: adversarial review boundary or security violations
     - `decision_card_escalation`: human intervention events
   - Evaluates problem rate and classifies defects.

2. **Improver (`cronus rsi evolve`)**:
   - Formulates targeted candidate patch:
     - `guard_rule`: adds protected paths or blocked regex patterns
     - `prompt_spec`: injects learned defensive guidelines into `AGENTS.md`
     - `config_check`: enforces mandatory check stages

3. **Holdout Replay Verification**:
   - Tests candidate mutation against existing codebase to ensure 0 false positives and clean baseline before promotion.

4. **Human-in-the-Loop Decision Card & Rollback**:
   - Presents a structured Decision Card for human confirmation.
   - Apply: `cronus rsi apply <proposalId>` (increments version vN).
   - Rollback: `cronus rsi rollback [version]` (restores snapshots cleanly).
