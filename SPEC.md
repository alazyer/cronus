# SPEC: `cronus setup validate` CLI + `cronus-setup` skill (post-init configuration guidance)

## Problem

After `cronus init`, users must hand-author three policy files with strict
schemas: `cronus.config.json` (stages, evidenceDir), `cronus.native.json`
(L1/L2, playbook, taste selection), and `cronus.taste.json` (profiles/defaults,
≤8 rules per stage, 240-char limit, 64 KiB limit, secret redaction). Schema
errors surface only at run time as `TasteError`/native failures. `cronus
doctor` only checks that `cronus.native.json` exists — it never validates any
of the three files. A guided, agent-hosted setup flow plus a deterministic
validator closes this gap.

## Scope

1. New `cronus setup validate [targetDir]` subcommand in
   `packages/cronus-core/src/setup-command.ts` (pure, testable functions +
   exported help text, following the `plugin-command.ts` pattern), wired into
   `packages/cronus-core/bin/cronus.js` dispatch:
   - Validates `cronus.config.json` via the existing config loader/validator.
   - Validates `cronus.native.json` against the native delivery spec schema
     (reuse the parsing/validation used by the native session).
   - Validates `cronus.taste.json` by reusing the exact `taste.ts` catalog
     validation (`resolveTaste`-equivalent rules and `TasteError` messages).
   - Missing optional files (native/taste) are reported as `absent`, not
     failures. Missing `cronus.config.json` is a failure.
   - Exit code 0 when all present files are valid, 1 otherwise. `--json`
     emits a structured report. `cronus setup` / `--help` prints usage.
2. New skill `packages/cronus-skills/skills/cronus-setup/SKILL.md` +
   `skills.json` registration (tier `core`, provenance origin this repo):
   a host-agnostic advisory wizard that (a) probes existing files and runs
   `cronus doctor`, (b) asks the user staged questions (delivery level,
   playbook, verify stages, optional taste profile/rules) one topic at a time,
   (c) drafts candidate files, (d) runs `cronus setup validate` for CLI
   evidence, and (e) writes nothing without explicit user approval. The skill
   is advisory only and must never write policy files autonomously.
3. `cronus doctor` Native Host check: when `cronus.native.json` exists,
   recommend `cronus setup validate`; the check stays existence-based (no
   behavior change beyond the recommendation text).
4. Update README CLI table with `cronus setup validate`.

## Out of scope

- `cronus init` changes, interactive CLI prompting, new config schema
  versions, taste profile authoring tools, plugin hosts' install flows.

## Acceptance criteria

- AC1: `cronus setup validate` validates config/native/taste with reusable
  pure functions; invalid fixtures fail with the underlying validator's
  messages and exit 1; valid/absent fixtures pass with exit 0; `--json` report
  and usage text behave as specified.
- AC2: The `cronus-setup` skill is registered in `skills.json` (core tier),
  its SKILL.md documents the advisory-only flow (probe → staged questions →
  draft → validate → human-approved write), and it installs through the
  existing skills channels byte-exact.
- AC3: Doctor recommendation text updated, README table updated, existing
  core/skills suites and typecheck pass.
