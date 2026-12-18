# SPEC: Cronus Native-First Hardening, Skill Curation & Legacy Deletion

> Synthesized via `to-spec` from the 4-worktree empirical bake-off (`wt-baseline`, `wt-cronus`, `wt-pstack`, `wt-mattpocock` at `b7c3376`). Published locally in `SPEC.md` (no external issue tracker configured).

## Problem Statement

Cronus currently suffers from four concrete, empirically proven failures that erode user trust, waste context tokens, and slow down every change:

1. **Silent security and privacy leaks across the guard boundary.** Cronus's command gate, path protector, and secret redactor fail open on common real-world inputs (shell line continuations, combined git force-push flags, quoted `dd` targets, setuid `chmod`, stateful `/g` custom regex alternation, unprotected `credentials.json` and `.git-credentials`, unredacted JSON and `.env` secrets, and `maskSecret(v, 0)` leaking 100% of the secret in plaintext). Worse, the active native delivery storage layer never calls the guard package at all — it runs a 2-line local regex that leaks GitHub tokens, OpenAI keys, PEM blocks, and JSON passwords into persisted check artifacts, and permits `.env.local` into hashed check inputs.
2. **State corruption and safety bugs in cross-host skill management.** Multi-skill or multi-channel `cronus skills install` and `uninstall` operations mutate disk before validating all targets and defer lockfile writes, leaving orphaned directories or stale lock entries on partial failures. Relocated channel roots silently overwrite foreign directories, empty environment overrides resolve to `process.cwd()`, path-traversal IDs and tampered lockfile paths reach `rmSync`, symlinks crash hashing or vanish from `list`, package-upgrade drift goes undetected, and `--json` mode throws uncaught exceptions on usage and lockfile errors.
3. **Bloated, misleading, and partially broken skill catalog and docs.** The `core` tier ships `cronus-rsi` — burning ambient prompt tokens in every Copilot CLI session for a dead legacy subsystem with 0 proposals in 67 runs. Optional skills include upstream-archived, host-redundant, or broken skills (`code-review` instructs users to run nonexistent `/setup-matt-pocock-skills`), while omitting the two highest-value empirical skills (`blast-radius` and `diagnosing-bugs`). Meanwhile, `opencode` and `pi` channels falsely warn that their plugins already ship core skills, and documentation omits mandatory native workflow steps.
4. **Two competing engines inside one monorepo (~60–65% dead legacy code).** Native Cronus (the active host-plugin governance engine) uses zero of `cordis`, the standalone LLM client, the regex/AST repo grounder (which misidentifies Cronus itself as `React, fastify` and dirties `.cronus-evidence/` on read-only commands), the standalone self-verifier, the legacy evidence signoff package, the dead DSH adapter, or 21 legacy CLI/RSI/watcher/dashboard modules. Inside the native layer itself, speculative subsystems (cross-run knowledge ledger, cryptographic taste proofs for non-authoritative prose, and 886 lines of hardcoded playbook prose) inflate maintenance cost without strengthening governance.

## Solution

Refocus Cronus around its only irreplaceable moat — **deterministic, model-independent delivery governance at trust boundaries** — delivered in four independently verifiable waves:

- **Wave 1 (Security & Reliability Hardening — non-breaking):** Harden the guard primitives against every proven bypass, route native delivery storage redaction and protected-path checks through the single guard boundary, and make `cronus skills` transactional, symlink-safe, path-contained, drift-accurate, and `--json`-clean.
- **Wave 2 (Skill Catalog & Documentation Curation — non-breaking):** Prune 8 dead/redundant skills (including removing `cronus-rsi` from `core`), add the two empirically validated missing skills (`blast-radius` from `pstack` and `diagnosing-bugs` from `mattpocock`), patch `code-review` to drop external-tracker coupling and read local `SPEC.md`, trim legacy CLI commands out of the `cronus` core skill, fix false `opencode`/`pi` core-skill warnings, and align docs and distribution packaging.
- **Wave 3 (Legacy Cordis & Dead Package Removal — breaking CLI cleanup):** Delete the 5 dead/legacy workspace packages (`cronus-llm`, `cronus-repo-intel`, `cronus-self-verifier`, `cronus-dsh`, `cronus-evidence`), remove the `cordis` runtime dependency repo-wide, delete all 21 legacy Cordis standalone pipeline/RSI/dashboard/watcher/decomposer modules, and trim the CLI to native-first commands (`plugin`, `skills`, `setup`, `prd`).
- **Wave 4 (Native Kernel Slimming & Module Deepening):** Remove or extract speculative native bloat (cross-run knowledge ledger, cryptographic taste-proof plumbing, oversized hardcoded playbooks reduced to minimal enforcement flags) and collapse shallow single-caller wrappers into deeper modules with higher locality.

## User Stories

### Wave 1 — Guard & Native Storage Security
1. As a repository developer, I want native delivery check artifacts to redact GitHub tokens, API keys, PEM keys, Basic Auth headers, database credentials, and JSON or `.env` secrets using the same hardened redactor as the guard package, so that persisted evidence never leaks credentials.
2. As a repository developer, I want native input hashing to exclude `.env.*` variants, `credentials.json`, `.git-credentials`, and secret key/cert files via the shared path protector, so that local secrets never enter digests or evidence.
3. As a security maintainer, I want `maskSecret(value, 0)` and negative visibility counts to never leak plaintext characters, so that callers masking secrets fail closed.
4. As a security maintainer, I want the secret redactor to redact unquoted `.env`/YAML/export secrets, JSON key-value secrets, JSON Bearer headers, HTTP Basic Auth, truncated PEM headers, and secrets containing escaped quotes without leaking trailing characters, so that real config and log payloads are scrubbed completely.
5. As a security maintainer, I want custom redactor patterns with trailing delimiter capture groups to redact the secret value rather than the delimiter, so that custom rules cannot accidentally expose plaintext secrets.
6. As a repository developer, I want the command gate to normalize shell line continuations (`\\\n`) before matching destructive patterns, so that multi-line commands cannot bypass `rm`, `git`, `dd`, or `chmod` blocks.
7. As a repository developer, I want the command gate to block combined short force-push flags (`git push -fu`/`-uf`), remote ref deletions (`git push origin :main`, `--delete`, `--mirror`), command substitutions before destructive flags, `git -c clean.requireForce=false clean -d`, quoted `dd of="/dev/..."`, setuid/special-bit `chmod 4777 /`, subpath system deletions (`/etc/ssh`, `~/.ssh`), and `TRUNCATE <table>` / `DROP SCHEMA`, so that dangerous shell variants are caught reliably.
8. As a security maintainer, I want custom regex rules supplied with `/g` or `/y` flags to behave deterministically on every call in both the command gate and path protector, so that repeated checks never alternate between block and allow.
9. As a security maintainer, I want `auditTurn` to inspect shell commands for secrets and protected paths (not just assistant text), so that credential-exfiltrating shell commands are flagged.
10. As a repository developer, I want benign echo/documentation commands containing SQL keywords (e.g., `echo "avoid DROP TABLE"`) not to false-positive block, and `isSystemOrHiddenPath("../src/index.ts")` not to misclassify parent traversal as a hidden dotfile, so that guard rules remain trustworthy.

### Wave 1 — Cross-Host Skills Manager Reliability
11. As a CLI user, I want `cronus skills install` and `uninstall` across multiple skills or channels to pre-validate every target before touching disk, so that a mid-run failure never leaves orphaned directories or a desynced lockfile.
12. As a CLI user, I want skill installs to stage into a temporary sibling directory, verify content hashes, and swap atomically, and lockfile writes to use temp-file plus atomic rename, so that interrupted runs never corrupt installed skills or `skills-lock.json`.
13. As a CLI user, I want relocating a channel skills directory via environment variable to refuse overwriting an unowned foreign directory at the new path, so that user-owned skills are never silently destroyed.
14. As a CLI user, I want `cronus skills install` and `uninstall` to deduplicate repeated skill IDs cleanly, and multi-channel `uninstall` without `--host` to remove the skill from every channel where Cronus owns it without failing on unowned channels or touching foreign copies, so that day-to-day CLI usage is predictable.
15. As a security maintainer, I want skill IDs in manifests, CLI args, and lockfiles to be validated against a strict safe-identifier pattern and resolved strictly within the target channel root before any copy or deletion, so that path traversal or tampered lockfiles cannot delete arbitrary directories.
16. As a CLI user, I want empty or whitespace-only `CRONUS_HOME` or `CRONUS_SKILLS_DIR_*` environment variables to fall back to `$HOME` rather than `process.cwd()`, so that blank env vars never install skills into my repository.
17. As a CLI user, I want `cronus skills list` to detect upstream `@cronus/skills` payload updates as `drift`, report symlinked foreign skills, survive broken/directory symlinks and non-directory owned paths without crashing (`EISDIR`/`ENOENT`/`ENOTDIR`), and preserve `installedHash` on `missing` entries, so that inventory status is always accurate.
18. As a CLI user or script author, I want `cronus skills ... --json` to format usage errors, extra `list` arguments, corrupt/null/duplicate lockfile errors, and payload errors as valid JSON error envelopes instead of throwing uncaught exceptions, so that automation never breaks.
19. As an OpenCode or Pi user, I want `cronus skills install cronus --host opencode|pi` to stop falsely warning that the plugin already ships core skills when it does not, so that I actually install the skills I need.

### Wave 2 — Skill Catalog & Docs Curation
20. As a Copilot CLI user, I want `cronus-rsi` removed from the `core` skill tier, so that dead legacy instructions stop consuming ambient context in every session.
21. As a developer evaluating risky diffs or security boundaries, I want `blast-radius` (from `pstack`, user-invoked only) available in Cronus's optional skill catalog, so that I can demand Step-4 runnable proofs and 3-hop caller checks before merging.
22. As a developer debugging hard or flaky failures, I want `diagnosing-bugs` (from `mattpocock/skills`) available in Cronus's optional skill catalog, so that I can enforce tight red-capable repro loops and falsifiable hypotheses before editing code.
23. As a developer running local two-axis reviews, I want the vendored `code-review` skill to work with local `SPEC.md` and git history without telling me to run a nonexistent `/setup-matt-pocock-skills` command or requiring an external issue tracker, so that it runs cleanly out of the box.
24. As a Cronus user browsing available skills, I want dead, upstream-archived, host-redundant, and overlapping skills (`cronus-rsi`, `resolving-merge-conflicts`, `handoff`, `wizard`, `reframe`, `sharpen`, `commit-it`, `writing-for-agents`) deleted from the catalog, so that every remaining skill earns its slot.
25. As a developer reading Cronus documentation, I want the `cronus` core skill, `docs/skills.md`, `templates/SPEC.md`, and `scripts/pack.js` to accurately reflect native-only transitions (including `cronus_implemented`), schema v2 `policy.` envelopes, 1:N `criteria[].checkIds`, and packaged template availability, so that docs never contradict runtime behavior.

### Wave 3 — Legacy Cordis & Dead Package Deletion
26. As a Cronus maintainer, I want the five dead/legacy packages (`cronus-llm`, `cronus-repo-intel`, `cronus-self-verifier`, `cronus-dsh`, `cronus-evidence`) deleted and the `cordis` runtime dependency removed from the workspace, so that builds, installs, and maintenance cover only the active native product.
27. As a Cronus maintainer, I want the 21 legacy standalone Cordis modules in `cronus-core` (standalone pipeline, auto-repair, heuristic adversarial review, RSI engine, dashboard, watcher, CI wrapper, legacy state-machine, spec-freshness, PRD decomposer, decision cards, legacy doctor/status/history/git-hook) deleted and the CLI entrypoint trimmed to native-first commands, so that users cannot hit broken legacy commands that misidentify stacks or dirty `.cronus-evidence/`.
28. As a developer drafting PRDs with `cronus prd context` and `cronus prd draft`, I want brief grounding to work without `@cronus/repo-intel` or `@cronus/llm` using a small built-in file/symbol reader and the active host model, so that PRD drafting survives legacy deletion cleanly.

### Wave 4 — Native Kernel Slimming & Module Deepening
29. As a Cronus maintainer, I want the opt-in 1,003-LOC cross-run knowledge ledger and 452-LOC advisory taste-proof digest plumbing removed (or cleanly extracted out of the core delivery state machine), so that the native delivery kernel stays small, auditable, and strictly authoritative.
30. As a Cronus maintainer, I want the 886-LOC hardcoded prose playbook catalog collapsed to concise policy enforcement primitives (such as explicit `readOnly` edit blocking and required plan sections), so that advisory guidance lives in `SKILL.md` while enforceable invariants stay in code.
31. As a Cronus maintainer, I want shallow single-caller wrapper modules (skills channel/payload/lock helpers, plugin installation helper, safe catalog helper, and legacy OpenCode v1 adapter once EOL) collapsed into deeper cohesive modules, so that changing one concept requires editing one place.

## Implementation Decisions

### Wave 1 — Guard, Native Storage & Skills Manager Contracts
- **Single security boundary:** Native delivery storage must delegate secret redaction and protected-path detection directly to the hardened guard module rather than maintaining parallel regexes or hardcoded ignore arrays.
- **Guard normalization & statelessness:**
  - Command gate collapses shell line continuations (`\\\r?\n` → space) prior to rule matching, handles quoted `dd of=`, combined short flags, remote ref-delete syntax, special-bit chmod modes, and SQL `TRUNCATE`/`DROP SCHEMA`, and avoids false-positive matching inside inert quoted echo arguments.
  - Both command gate and path protector clone/strip `g` and `y` flags on all caller-supplied RegExp instances at construction/evaluation so repeated calls are stateless.
  - Secret redactor handles unquoted `KEY=val` / `KEY: val`, JSON `"key": "val"`, JSON Bearer headers, HTTP Basic Auth, truncated PEM headers, and escaped quotes inside quoted strings; multi-group custom patterns redact the secret capture group rather than blindly taking the final delimiter group; `maskSecret` clamps `visibleChars <= 0` to pure mask characters (`********`).
  - `auditTurn` scans `input.command` through both the path protector and secret redactor in addition to the command gate.
- **Transactional, path-safe skills manager:**
  - All `install` and `uninstall` operations deduplicate input IDs, read the lockfile once, validate every `(channel, skillId)` precondition across all target channels before mutating disk, stage copies into a sibling temp directory with hash verification before atomic swap, and persist the lockfile in a `finally` block using temp-file plus atomic `rename`.
  - Shared identifier and containment contract (from 4-worktree prototype consensus):
    ```ts
    // Safe skill ID: single path segment, no traversal or separators
    const SAFE_SKILL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

    // Channel metadata splits plugin existence from bundled-skill delivery
    interface SkillsChannel {
      id: string;
      displayName: string;
      homeSkillsRoot: string;
      envVar: string;
      pluginShipsCoreSkills: boolean; // true ONLY where the plugin bundle actually ships core skills
    }
    ```
  - Ownership checks use `lstat` (never following symlinks) and require `resolved(owned.dir) === resolved(target)` inside `resolved(channelRoot)`.
  - `contentHash` tags file vs symlink entries and hashes symlink targets via `readlink` rather than reading through links; payload discovery verifies both `skills.json` is a file and `skills` is a directory and rejects symlinks inside shipped payloads.
  - `skillsList` compares installed content against both the lockfile hash and the current shipped payload hash so package upgrades report `drift`, preserves `installedHash` when `status === 'missing'`, and lists symlinked foreign entries.
  - Blank or whitespace-only environment overrides fall back to `$HOME`.
  - `runSkillsCommand` wraps argument parsing, lockfile loading, and payload resolution inside its error boundary so `--json` always returns `{ ok: false, error: { code, message } }`, and rejects extra positional arguments on `list`.

### Wave 2 — Curated Skill Catalog & Documentation
- **Target skill catalog (9 skills total; 8 deleted, 2 added, 1 patched):**
  - **Core tier (2):** `cronus` (trimmed to native `/cronus` + `prd context/draft`, legacy CLI section removed), `cronus-setup`.
  - **Optional tier (7):** `blast-radius` *(new, from `pstack`, user-only)*, `diagnosing-bugs` *(new, from `mattpocock`)*, `grilling`, `tdd` *(trimmed to concise vertical-slice red→green)*, `code-review` *(patched: remove `/setup-matt-pocock-skills` and external issue-tracker dependency; read local `SPEC.md` + git diff)*, `correct` *(user-only)*, `create-verification-skill` *(user-only)*.
  - **Deleted (8):** `cronus-rsi` *(removed from core and Copilot plugin bundle)*, `resolving-merge-conflicts`, `handoff`, `wizard`, `reframe`, `sharpen`, `commit-it`, `writing-for-agents`.
- **Docs & packaging alignment:** Update the skills routing guide to include `cronus_implemented` in the native lifecycle, reflect the curated 9-skill catalog, align `templates/SPEC.md` with schema v2 `policy.` envelopes and 1:N `criteria[].checkIds`, and include `templates/SPEC.md` in packaged distributions.

### Wave 3 — Workspace & CLI Simplification
- **Target 6-package workspace:** Keep `cronus-core` (slimmed), `cronus-guard` (Cordis-free, pure TypeScript exports), `cronus-copilot`, `cronus-opencode`, `cronus-pi`, and `cronus-skills`. Delete `cronus-llm`, `cronus-repo-intel`, `cronus-self-verifier`, `cronus-dsh`, and `cronus-evidence`; remove `cordis` from all manifests.
- **Native-first CLI surface:** Retain only `cronus plugin`, `cronus skills`, `cronus setup validate`, and `cronus prd context|draft` (with a small internal file/symbol grounder replacing the deleted repo-intel package). Remove legacy subcommands (`run`, `ground`, `plan`, `diff`, `audit`, `verify`, `fix`, `review`, `signoff`, `rsi`, `dashboard`, `watch`, `ci`, `doctor`, `status`, `history`, `hook`, `init`).
- **Setup validator alignment:** `cronus setup validate` validates `cronus.native.json` as the primary policy file (dropping retired `cronus.config.json` and `cronus.taste.json` checks once Wave 3/4 removes them).

### Wave 4 — Native Kernel Slimming & Deepening
- **Remove speculative native ceremony:** Delete the cross-run knowledge ledger and advisory taste-proof digest machinery from the core delivery state machine and tool declarations; collapse the built-in prose playbook catalog to minimal enforceable policy options (`readOnly`, `requiredPlanSections`, `maxVerifyFailures`).
- **Deepen shallow modules:** Collapse single-caller helper files into their owning modules (skills store + command, plugin install + command, safe atomic I/O inside native storage) and add direct unit tests for native session and activation modules.

## Testing Decisions

### What Makes a Good Test
- Assert **external observable behavior at public boundaries** using independent expected values (known-good literals, real temp filesystems, real built artifacts, this spec).
- Prove every bug fix and security hardening **red-before-green** in vertical slices: a new test must fail against the unpatched behavior before production code changes.
- Avoid mocking internal helpers or asserting private implementation details; tests must survive Wave 4 internal module collapsing without rewrites.

### Primary Testing Seams (4 Highest Public Seams)
1. **Guard & Native Storage Seam (`CommandGate`, `PathProtector`, `SecretRedactor`, `auditTurn`, and native artifact persistence / `inputDigest`):**
   - *Catches:* All command bypasses, stateful `/g` alternation, path-protection gaps, secret-redaction leaks, `maskSecret` boundary leaks, and native storage bypassing guard.
   - *Prior art:* Existing guard unit suite and native delivery/storage tests.
2. **`cronus skills` Public API & CLI Seam (`skillsInstall`, `skillsUninstall`, `skillsList`, `runSkillsCommand`, `resolveSkillsPayload`, `channelSkillsRoot`):**
   - *Catches:* Partial-failure disk/lockfile divergence, relocated-root foreign overwrite, path-traversal/tampered-lockfile deletion, symlink crashes, payload-upgrade drift, empty env overrides, false channel warnings, and `--json` error envelopes.
   - *Prior art:* Existing skills command, channels, and payload Vitest suites (plus the 4×4 cross-tested regression cases validated in the bake-off worktrees).
3. **Skills Manifest & Plugin Bundle Seam (`@cronus/skills` manifest validation + Copilot/OpenCode/Pi plugin build & bundle tests):**
   - *Catches:* Core-vs-optional bundle drift, stale/deleted skill references, missing `disable-model-invocation: true` frontmatter, broken upstream commands (e.g., `/setup-matt-pocock-skills`), and packaging omissions (`templates/SPEC.md`).
   - *Prior art:* Existing manifest validation suite and Copilot plugin bundle test suite.
4. **Native Delivery & Workspace Build/Typecheck Seam (`NativeDeliverySession` end-to-end L1/L2 lifecycle, `cronus setup validate`, `cronus prd context|draft`, plus full workspace `pnpm run build`, `pnpm -r run typecheck`, and `pnpm test`):**
   - *Catches:* Broken cross-package imports after Wave 3 deletions, missing `cordis` cleanup, CLI dispatch regressions, and native state-machine regressions after Wave 4 slimming.
   - *Prior art:* Existing native delivery, session, autonomous, setup, and PRD draft Vitest suites.

## Out of Scope

- External issue-tracker integrations (GitHub Issues, Linear, Jira) or ticket-graph orchestrators (`to-tickets`, `implement-spec`).
- Adding new host plugin adapters beyond GitHub Copilot CLI, OpenCode, Pi, and Claude Code skills channel.
- Changing the core L1/L2 native governance authority model (human-owned `/cronus` commands, frozen `requirementDigest`, shell-verified check evidence, and independent-context L2 review provenance).
- Building new UI dashboards, file-watching daemons, or autonomous self-mutating prompt loops.
- Adding a standalone `to-spec` skill or Cursor-specific skills (`arena`, `swarm`, `poteto-mode`, `reflect`) to Cronus.

## Further Notes

### Recommended Execution Order & Risk Isolation
- **Ship Waves 1 and 2 first** (non-breaking bug fixes, security hardening, and skill curation). Wave 1's `skills-*` fixes can synthesize the best coverage from the `wt-baseline` and `wt-pstack` prototypes (which scored highest in the 4×4 cross-test matrix).
- **Ship Waves 3 and 4 as a clean major/minor breaking release** (e.g., `0.5.0`) with a short migration note documenting removed legacy CLI commands and deleted packages, after confirming no downstream consumer relies on legacy `cronus run`/`rsi`/`taste`/`knowledge`.

### Verifiable Acceptance Criteria (by Wave)
- **AC1 (Wave 1 — Guard & Native Storage):** All proven command-gate, path-protector, secret-redactor, `maskSecret`, `/g`-stateful, and `auditTurn` bypasses fail-red before fix and pass-green after; native storage uses `@cronus/guard` directly with zero local duplicate redaction regexes and blocks `.env.local` from `inputDigest`.
- **AC2 (Wave 1 — Skills CLI):** All 10 proven `skills-*` failure modes (preflight atomicity, relocated foreign dir, path traversal/tampered lockfile, symlink hashing/listing/payload rejection, upgrade drift, multi-channel uninstall, blank env fallback, `--json` error envelope, atomic lockfile/staging, accurate `pluginShipsCoreSkills`) pass regression tests; `opencode` and `pi` no longer emit false core-skill plugin warnings.
- **AC3 (Wave 2 — Curated Skills & Docs):** `@cronus/skills` ships exactly the 9 curated skills (2 `core`, 7 `optional`), Copilot plugin bundles only the 2 `core` skills (`cronus-rsi` absent), `code-review` contains zero references to `/setup-matt-pocock-skills`, `docs/skills.md` matches runtime lifecycle and manifest 1:1, and `scripts/pack.js` includes `templates/SPEC.md`.
- **AC4 (Wave 3 — Legacy Deletion):** The 5 dead packages, 21 legacy Cordis modules, and `cordis` dependency are removed; remaining 6 packages build cleanly from a fresh checkout (`pnpm run build && pnpm -r run typecheck && pnpm test`) with `cronus prd context|draft`, `cronus setup validate`, `cronus plugin`, and `cronus skills` all passing.
- **AC5 (Wave 4 — Native Slimming):** Speculative native layers (`knowledge`, `taste-proof`, oversized prose playbooks) are removed or collapsed, shallow single-caller wrappers are merged, native session/activation have direct unit tests, and full native L1/L2 + host plugin suites remain green.

