# SPEC: <Feature or Change Title>

> Copy to project-root `SPEC.md` (or the path set in `cronus.native.json` `policy.requirements`, or top-level `requirements` in a flat policy).
> Cronus hashes this file as the frozen requirement baseline for a managed run. Keep it focused on observable behavior, locked contracts, testing seams, and verifiable acceptance criteria; put file-by-file implementation steps in `cronus_plan`.

## Problem

State the user or caller problem and why it matters now.

## Behavior

Describe observable user/caller flows and edge cases without coupling to internal file paths:

- **Happy path:** <input or trigger> → <observable output or state change>.
- **Edge cases / errors:** <missing, invalid, duplicate, or boundary input> → <exact observable failure or recovery>.

## Decisions

List locked choices that implementation must preserve (contracts, schemas, CLI flags, exit codes, invariants). Omit brittle internal paths or throwaway snippets.

- **Contract / Schema:** <module interface, payload shape, or error code>.
- **Invariant:** <rule that must always hold>.
- *(Optional)* If a prototype settled a state machine, reducer, or type shape, inline only the decision-bearing snippet here and note it came from a prototype.

## Testing Seams

Name the highest public boundary where behavior will be proven, rather than testing private helpers or internal mocks.

- **Primary seam:** `<CLI command / exported API / HTTP route / UI flow>` — catches <what it proves>; misses <known limit, if any>.
- **Prior art:** `<existing test file or harness to follow>`.
- **Rule:** Assert external behavior from independent expected values (known literals, worked examples, this spec), not implementation internals.

## Out of Scope

List adjacent work explicitly excluded from this run:

- <excluded item 1>
- <excluded item 2>

## Acceptance Criteria

Map criteria to `policy.criteria[].checkIds` in `cronus.native.json` (1:N mapping — each criterion maps to one or more check IDs, and check IDs may be shared across criteria):

- **AC1:** <Observable, falsifiable outcome verified by check(s) `["<check-id>"]`>.
- **AC2:** <Observable, falsifiable outcome verified by check(s) `["<check-id-a>", "<check-id-b>"]`>.
