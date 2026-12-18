---
name: in-your-own-words
description: "Restate the task, non-goals, assumptions, boundaries, and acceptance checks in plain words from the actual codebase before planning or editing. Use for /in-your-own-words."
disable-model-invocation: true
---

# In your own words

Prove you understand the task before writing a plan or changing code. Do not edit files, run mutating commands, or start implementing during this step.

## Inspect before paraphrasing

Read the user's request and inspect the actual files, symbols, and call sites involved. Never repeat the prompt back with synonyms — ground every statement in what the repo actually does today.

## What to hand back

Keep it concise and concrete:

- **What we are changing & why.** Restate the real problem and intended behavior in plain words, citing concrete `file:line` or module boundaries.
- **Non-goals.** Name what this change will explicitly leave untouched.
- **Assumptions & open risks.** Call out anything you inferred from the code or that stays ambiguous in the request, and note what would change if an assumption is wrong.
- **Acceptance checks.** State the observable behavior, test, or command that will prove the change works (ready to map to `SPEC.md` and `cronus.native.json` criteria).

If a genuine ambiguity blocks safe execution, ask only the 1–3 sharpest blocking questions, each with a recommended default. Do not turn this into multi-round design exploration — if major design forks are still open, suggest `grilling` instead.

Stop and wait for the user to confirm or correct your restatement before planning or editing.
