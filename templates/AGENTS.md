# Autonomous FDE Engineering Contract (`AGENTS.md`)

This repository is governed by the **FDE Full-Chain SDLC Delivery Contract**. All autonomous agents operating in this workspace must adhere strictly to the operational guardrails, architecture patterns, and verification gates below.

---

## 1. Operating Rules & Guardrails

- **Zero Tolerance for Secrets Leakage:** Never read, echo, commit, or transfer credentials, `.env*` files, `.npmrc`, SSL keys, or API tokens.
- **No Destructive Operations:** Hard resets (`git reset --hard`), force pushes (`git push --force`), recursive destructive file removal (`rm -rf /` or outside worktree), or raw SQL table drops are forbidden.
- **Surgical Changes Only:** Modify only code directly tied to the target issue or feature slice. Never perform sweeping re-formats or touch un-related modules.
- **Disk Is Truth:** Intermediate architectural decisions and state must be written to disk (e.g. `ADR-*.md`, `.task-journal/`) to prevent context drift.

---

## 2. Technology Stack & Coding Standards

- **Language & Runtime:** TypeScript strictly typed (`strict: true`, no `any`, no unsafe casts without explanatory assertion comments).
- **Module Resolution:** ESM (`NodeNext` / Bundler), clean named exports.
- **Error Handling:** Explicit error boundaries and domain error classes. Avoid empty `catch` blocks or swallowing promise rejections.
- **Code Style:** Functional decomposition, single responsibility principle, deep module boundaries (narrow public API, robust implementation).

---

## 3. Four Delivery Gates (Strictly Enforced)

Every delivery must pass through four sequential quality gates:

1. **Gate 1: Ingest & Ground**
   - AST inspection of current domain types, routes, and components.
   - Verify environment dependencies and baseline test suite pass rate.

2. **Gate 2: Architecture & Task Decomposition**
   - Record Architectural Decision Record (ADR) if introducing new patterns.
   - Define DAG of atomic tasks with verifiable Acceptance Criteria.

3. **Gate 3: Surgical Synthesis**
   - Test-driven or type-first implementation.
   - Conventional Commits (`feat(...)`, `fix(...)`, `test(...)`).

4. **Gate 4: Verification & Client Signoff**
   - `tsc --noEmit` returns zero errors.
   - Linter returns zero warnings/errors.
   - Test suite achieves 100% pass rate.
   - Evidence package compiled with git diff and signoff summary.

---

## 4. Verification Commands

```bash
# Type verification
pnpm tsc --noEmit

# Lint verification
pnpm lint

# Unit & Integration test suite
pnpm test
```
