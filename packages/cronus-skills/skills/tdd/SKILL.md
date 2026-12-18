---
name: tdd
description: Test-driven development. Use when the user wants to build features or fix bugs test-first, mentions "red-green-refactor", or wants integration tests.
---

# Test-Driven Development

TDD is the vertical-slice **red → green** loop at public seams. Every section applies on every cycle.

## Seams: where tests go

A **seam** is the public boundary where you observe behavior without reaching inside internals (public API, CLI command, HTTP route, module contract).

- **Agree seams first.** Name the public seam(s) under test and confirm what each catches before writing tests.
- **Test behavior, not internals.** Good tests read like a specification ("user can checkout with valid cart") and survive internal refactors unchanged.
- **Mock system boundaries only.** Use dependency injection for external APIs, clocks, RNG, or third-party I/O. Never mock your own internal collaborators or private methods.

## Anti-patterns

- **Horizontal slicing:** writing all tests first and all implementation later. Work in **vertical slices** instead — one failing test → minimal code to pass → next slice — so each cycle reacts to what the previous one taught you.
- **Implementation-coupled tests:** asserting on private methods, call counts/order of internal helpers, or bypassing the public interface to inspect internal state.
- **Tautological assertions:** recomputing expected values with the same formula as the implementation. Derive expected values from an independent source of truth (known literal, worked example, or spec).
- **Mock drift:** a boundary mock returning shapes or errors the real dependency never produces. Ground mocks in real types, recorded fixtures, or contract tests.

## Rules of the loop

1. **Red before green.** Write one failing test at the agreed seam and watch it fail for the right reason.
2. **Minimum green.** Write only enough production code to pass that test — no speculative abstractions or anticipating future slices.
3. **One vertical slice at a time.** Repeat red → green until the requirement is complete.
4. **Keep refactoring separate.** Structural cleanup belongs in review (`code-review`), not mid-loop.
