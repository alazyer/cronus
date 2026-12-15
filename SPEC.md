# SPEC: Shared `@cronus/skills` package (PR 1 of the skills-distribution refactor)

## Problem

Built-in Cronus skills exist only as loose files under
`packages/cronus-copilot/plugin/skills/` and are invisible to the Pi, OpenCode
and DSH adapters. Skills must become a first-class shared asset before any
host-agnostic distribution or community-skill adoption is possible.

## Scope (PR 1 only)

1. Create a new workspace package `packages/cronus-skills` (`@cronus/skills`)
   that is the single source of truth for built-in skill content.
2. Move the existing `cronus` and `cronus-rsi` skills from
   `packages/cronus-copilot/plugin/skills/` into `@cronus/skills` (content
   preserved byte-for-byte except for path locations).
3. Add a skills manifest (`skills.json`) with, per skill: `id`, `description`,
   `tier` (`core` | `optional`), `provenance` (origin, license, vendoredAt),
   and validation that every manifest entry has a matching `SKILL.md` and
   valid frontmatter (`name` matches the directory id).
4. Extend the Copilot build so `packages/cronus-copilot/plugin/skills/` is
   populated from `@cronus/skills` at build time instead of being a loose
   source tree. The published plugin output must remain equivalent to today's.

## Acceptance criteria

- AC1: `@cronus/skills` contains the `cronus` and `cronus-rsi` skills plus a
  manifest; manifest validation rejects entries with missing `SKILL.md`,
  mismatched `name` frontmatter, or missing provenance/license fields.
- AC2: Building `@cronus/copilot` copies the skills from `@cronus/skills` into
  `packages/cronus-copilot/plugin/skills/`, and the resulting plugin directory
  contains `cronus/SKILL.md` and `cronus-rsi/SKILL.md`.
- AC3: The `@cronus/skills` test suite, the existing `@cronus/copilot` test
  suite, and typecheck for both packages all pass.

## Out of scope (later PRs)

- `cronus skills install/list` CLI and OpenCode/Pi distribution channels.
- Vendoring any community skills (`grilling`, `tdd`, `code-review`,
  `review-agent`, `handoff`, `wizard`, `writing-for-agents`).
- Any change to Copilot plugin behavior beyond where skill files are sourced
  from; no new skill content.
