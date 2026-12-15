# SPEC: Vendor community skills into `@cronus/skills` (PR 3 of the skills-distribution refactor)

## Problem

`@cronus/skills` (PR 1) is the single source of truth for built-in Cronus
skills but currently carries only the two Cronus-authored skills. The
machine's local agent-skills collection contains high-quality, host-agnostic
process skills that complete the Cronus delivery loop (plan → implement →
verify → review → commit → handoff). Vendoring them makes the package the
distribution point for optional skills ahead of the PR 2 install CLI.

## Scope (PR 3 only)

1. Vendor 8 skill directories byte-exact from the local collection
   (`~/.claude/skills`) into `packages/cronus-skills/skills/`:
   `grilling`, `tdd`, `code-review`, `handoff`, `wizard`,
   `writing-for-agents`, `commit-it`, `resolving-merge-conflicts`.
   Whole directories are vendored (SKILL.md plus reference docs and
   `agents/openai.yaml` metadata). `review-agent` was dropped from the
   previously agreed Tier 1 list because it no longer exists on the machine.
2. Extend `skills.json`: one entry per vendored skill, `tier: "optional"`,
   provenance with origin (local collection path), license
   (`MIT` for commit-it, `unknown` for the others), `vendoredAt: 2026-12-15`.
3. Update manifest tests: all 10 skills covered; license validation relaxed
   from pinned `Apache-2.0` to any non-empty string; frontmatter description
   comparison must handle YAML single/double quoting.
4. `scripts/bundle-plugin.js`: bundle only manifest `tier: "core"` skills
   into the Copilot `plugin/skills` so published plugin output remains
   `cronus` + `cronus-rsi` only.
5. `packages/cronus-copilot/test/plugin.spec.ts`: assert optional-tier skills
   are NOT present in `plugin/skills`; core-skill equivalence assertions hold.

## Out of scope

- PR 2: `cronus skills install/list` CLI and OpenCode/Pi distribution channels.
- Resolving licenses for the 7 unlicensed vendored skills (recorded honestly
  as `unknown`; flagged for human follow-up with upstream attribution).
- Changes to the one-time 0.2.x migration block in `bundle-plugin.js`
  beyond the tier filter.

## Acceptance criteria

- AC1: Vendored skill directories are byte-identical to the local collection
  (mechanical diff check), each with a manifest entry carrying tier,
  description, and provenance (origin, license, vendoredAt).
- AC2: Manifest validation passes for all 10 skills, enforcing
  `tier ∈ {core, optional}`, non-empty license, provenance fields, and
  SKILL.md frontmatter agreement (name === id, description match).
- AC3: Copilot build bundles only core-tier skills; published plugin output
  for core skills is unchanged; copilot tests and typecheck pass.
