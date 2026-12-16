---
name: cronus-setup
description: Advisory Cronus bootstrap wizard. Asks topic-by-topic questions (delivery level, verify stages, optional native policy and taste profile), drafts candidate cronus.config.json / cronus.native.json / cronus.taste.json, validates them deterministically with `cronus setup validate`, and writes files only after explicit user approval. Use when the user asks to set up, initialize or configure Cronus for a repository.
---

# Cronus Setup Wizard (advisory)

Guide a user through bootstrapping Cronus configuration for a repository.
This skill is advisory: the human owns every decision and every file.

## Guardrails

- Never write `cronus.config.json`, `cronus.native.json` or `cronus.taste.json`
  without the user's explicit approval of the exact content to be written.
- Never issue human-only commands on the user's behalf (for example
  `/cronus start`, `/cronus approve`); never approve plans, checks or runs for
  them.
- The CLI is the only validity authority. After every draft run
  `cronus setup validate` and treat its verdict as final; do not judge file
  validity by model inspection alone.
- Product inputs (for example `SPEC.md`) are owned by the human; you may draft,
  not decide.

## Workflow

1. **Inventory.** Check which of `cronus.config.json`, `cronus.native.json` and
   `cronus.taste.json` already exist, then run `cronus setup validate` and
   report the verdict verbatim.
2. **Ask topic by topic.** One topic per message; confirm each answer before
   moving on:
   - Delivery autonomy level (L1–L5) and verification stages
     (typecheck/lint/test)
   - Evidence directory and protected paths
   - Native managed delivery (optional): requirements file, write scope,
     checks, and acceptance criteria
   - Optional developer taste profile and per-stage rules
3. **Draft.** Prepare candidate files and show their full content (or a diff)
   before anything is written.
4. **Validate.** Run `cronus setup validate`; iterate on its deterministic
   failures until it passes.
5. **Write on approval only.** Ask for explicit approval of the exact content,
   write the approved files, then re-run `cronus setup validate` and report the
   final result.
