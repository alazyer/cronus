# Cronus Delivery Governance

Native delivery plugins for **Pi, DSH, OpenCode and Copilot CLI**, backed by
one host-neutral governance kernel. Your harness owns the model, credentials,
conversation and tools; Cronus owns approvals, durable run state and
evidence-backed completion.

The legacy standalone CLI remains available. It uses Cronus's own unscoped
Cordis kernel, not an embedded DSH runtime. Native mode never launches a second
agent/model loop.

---

## Quick Navigation
* [Master Architecture & Phased Roadmap](./PLAN.md)
* [Distribution & Deployment Guide](./DISTRIBUTION.md)
* [Native Plugin Installation & Workflow](./docs/native-plugins.md)
* [Best Practices: Copilot CLI, OpenCode & Pi](./docs/best-practices.md)
* [Skills Guide & Routing](./docs/skills.md)
* [Exact Host Contracts & Limitations](./docs/host-compatibility.md)
* [Native Plugin Design & Self-Grilling](./docs/plans/native-harness-plugins.md)
* [DSH Profiles](./profiles/)
* [Client Injection Templates](./templates/)
* [Mock Client Example](./examples/mock-client/)
* [Playbook Demo Example](./examples/playbook-demo/)
* [Cordis Plugins Monorepo](./packages/)

---

## Native plugins (local L1/L2 preview)

Install the packaged CLI, then preview and explicitly apply a native plugin:

```bash
cronus plugin install pi --project /path/to/repo
cronus plugin install pi --project /path/to/repo --apply
cronus plugin doctor pi --project /path/to/repo

cronus plugin install opencode --project /path/to/repo --apply

cronus plugin install copilot --apply
```

Create `cronus.native.json` with frozen requirements, explicit product/check
inputs and acceptance-criterion-to-check mappings. In Pi/DSH, start with human
`/cronus start L1`; the agent completes native guard/Git-inventory activation
probes from `cronus_status`, proposes a plan and waits for `/cronus approve
<revision>`. Setting `"delivery": {"mode": "autonomous"}` in the policy opts the
project into autonomous delivery: plan submission self-approves, changed check
inputs re-approve on the next `cronus_verify`, uncertain execution
auto-reconciles, and every agent decision is still recorded in the run ledger
(see [autonomous delivery](./docs/native-plugins.md#optional-autonomous-delivery)).
OpenCode uses `cronus_control` plus a matching native **manual
allow-once** permission decision, not slash-command provenance or automatic
allow. Copilot CLI uses the same human-only `/cronus` slash channel as
Pi/DSH, blocked from the model via `onUserPromptSubmitted`. See the
[complete workflow](./docs/native-plugins.md).

| Host | Exact integration target | Installation |
| --- | --- | --- |
| Pi | Coding agent `1.5.1`, TypeBox `1.3.27` | Project `.pi/extensions/cronus.js`, or explicit user agent directory |
| DSH | Local `0.1.0-rc.5`, source snapshot recorded in compatibility docs | Explicit existing named native profile; owned profile patch or explicit overlay |
| OpenCode | CLI `1.19.3` or `2.5.1` | Project `.opencode/plugins/cronus.js`, or explicit user config directory |
| Copilot CLI | `1.0.106`, Agent Plugins 1.0 (`mcp.json` + `com.github.copilot/hooks/hooks.json`) | Copilot plugin manager (user scope); pure plugin with bundled stdio MCP server + command hooks (no `--experimental`) |

Real keyless native flows exercise scoped edits, shell denial, actual checks
and L1 completion. This is not a remote-model/autonomous-delivery certification.
DSH rc.5 is unpublished on npm; rc.7 runtime compatibility is not claimed.
Source development requires Node `^22.19.0 || >=24.0.0`; host runtime
requirements still apply.

Native success means `local_verified` (L1) or `review_completed` (L2).
L2 currently uses explicit human reviews; independent-agent review dispatch is
not implemented. No commit, push, PR, hosted-CI result, merge or deployment is
implied. Missing/stale evidence blocks completion. Unknown tools are denied
inside managed runs; unrelated sessions remain unmanaged. Host plugins,
approved scripts and control APIs are trusted, not OS-isolated.

Project knowledge is optional: explicitly enable `knowledge.mode: "suggest"`
in native policy to propose evidence-backed reusable insights and retrieve
human-accepted records. No candidate means no knowledge file or forced recap.
Knowledge never blocks delivery, grants permissions, or edits global rules.
See [knowledge workflow and controls](docs/native-plugins.md#optional-project-knowledge).

## Developer taste

Explicitly select a named profile from project-root `cronus.taste.json`.
Preferences guide design, implementation, test design and presentation; they
never override requirements, project rules, permissions or mandatory checks.
Defaults, profile and task overrides resolve per stage; arrays replace, omitted
stages inherit, and `[]` clears soft preferences. No selection means no catalog
read or behavior change.

Native plugins use a versioned `cronus.native.json` envelope containing
`schemaVersion: 1`, the existing `policy`, and `taste: { profile, overrides? }`,
or `schemaVersion: 2` to combine `policy` with an optional `playbook` and/or
`taste`. One saved context follows planning, approval, review and signoff;
resume does not adopt catalog edits or another developer's preferences. See
[developer taste](docs/native-plugins.md#optional-developer-taste) and
[playbooks](docs/native-plugins.md#optional-playbooks).

## Playbooks

Opt-in playbooks add task-shaped rigor inside Cronus's native delivery gates
(`bug-fix`, `feature`, `refactor`, `risky-change`, performance, forensics,
investigation, prototype, evaluation and metric improvement, plus optional project-root
`cronus.playbooks.json` definitions). Selected via `schemaVersion: 2` in
`cronus.native.json`, a playbook is frozen into `schemaVersion: 4` run state and
enforces `minLevel`, required `##` plan sections (`PLAN_INCOMPLETE`), and
consecutive failed verify-wave stop rules across Pi, DSH, OpenCode and Copilot
CLI. Try the runnable demo: `node examples/playbook-demo/run-demo.mjs`
(see [examples/playbook-demo](./examples/playbook-demo/README.md)).

Legacy delivery has an explicit entrypoint:

```sh
cronus taste run "Implement request validation" . --profile minimal-change \
  --overrides '{"testing":["Cover invalid requests and duplicate submissions."]}' --level L1
```

For caller-owned synthesis, use `pipeline.runWithTaste(options, selection)`;
synchronous `synthesisSteps` receive frozen `context.taste`. The receipt includes
`tasteDigest` and the actual delivery result. CLI exit zero alone is not proof
that an older installation consumed taste. Ordinary `cronus run` stays untasted.
Taste is advisory context, not certified subjective adherence or automatically
promoted project knowledge.

## PRD drafting

Ask the active host harness (Pi, DSH, OpenCode or Copilot CLI) to draft a PRD
from `docs/brief.md` using that session's selected model. Cronus supplies
numbered facts with `cronus prd context docs/brief.md`; the host agent writes
`.cronus-evidence/prd-candidate.json`, then runs
`cronus prd draft docs/brief.md`. Cronus validates citations and input freshness
before saving `.cronus-evidence/prd-draft.md`. Cronus makes no model API call;
the host agent composes the candidate. The draft is **not approved**; resolve
questions with the product owner and put the approved PRD under `docs/`. Then use
`cronus prd docs/PRD.md` or `cronus run "<goal>" --prd=docs/PRD.md`;
approved-PRD compilation checks structure and verbatim acceptance-criterion
quotes without a model call.

## Legacy standalone SDLC gates

```mermaid
flowchart LR
    G1[Gate 1: Ingest & Ground] --> G2[Gate 2: Plan & ADR]
    G2 --> G3[Gate 3: Guarded Synthesis]
    G3 --> G4[Gate 4: Verify & Signoff]
    G4 -- Failure --> Fix[Auto-Repair Loop]
    Fix --> G4
```

1. **Gate 1 (Ingest & Ground):** AST inspection extracting routes, types, and architecture topology (`cronus ground`). Missing directories and source-scan errors stop grounding rather than return partial topology. AST extraction is heuristic, not compiler validation.
2. **Gate 2 (Decomposition & ADR):** Automated architecture decision records and vertical slice task DAGs (`cronus plan`).
3. **Gate 3 (Guarded Execution):** Secret redactor and destructive command interceptor protecting client repositories (`cronus audit`).
4. **Gate 4 (Verification & Signoff):** Strict compiler diagnostics, test suites, and client signoff report packaging (`cronus verify`, `cronus signoff`).

---

## CLI Reference

| Command | Description |
| :--- | :--- |
| `cronus plugin install\|uninstall\|doctor <pi\|dsh\|opencode\|copilot>` | Native install preview; Copilot lifecycle delegates to its plugin manager; `--apply` executes |
| `cronus setup validate [--json]` | Deterministically validate `cronus.config.json` (required), `cronus.native.json` and `cronus.taste.json` (optional; absent is reported, invalid fails) |
| `cronus doctor [targetDir]` | Inspect Node, Git, TS toolchain, LLM providers, and configuration health |
| `cronus status [targetDir]` | Display workspace summary: framework stack, routes, types, audit, signoff |
| `cronus config [targetDir]` | Display active Cronus configuration merged from `cronus.config.json` |
| `cronus history [targetDir]` | View delivery velocity, pass rate metrics, and historical run logs |
| `cronus rsi [status\|triage\|evolve\|apply\|rollback]` | Engineering-grade Recursive Self-Improvement (RSI) closed-loop engine |
| `cronus watch [targetDir] [--fix]` | Continuous background verification watch mode with optional auto-repair |
| `cronus ci [targetDir]` | Strict headless CI quality gate (GitHub Actions & GitLab CI annotations) |
| `cronus init [targetDir]` | Initialize `cronus.config.json` and git pre-push quality gate hook |
| `cronus ground [targetDir]` | Scan codebase AST topology, endpoints, and domain models |
| `cronus diff [targetDir]` | Semantic AST diff mapping uncommitted changes to affected routes & types |
| `cronus plan <goal> [targetDir]` | Formulate ADR and vertical slice delivery roadmap |
| `cronus audit [targetDir]` | Pre-flight audit checking for leaked credentials or protected paths |
| `cronus verify [targetDir]` | Run configured mandatory checks; missing or empty checks cannot pass |
| `cronus fix [targetDir] [retries]` | Autonomous compile & test auto-repair loop driven by LLM |
| `cronus dashboard [targetDir] [port]` | Launch local interactive Web UI dashboard (default port 3030) |
| `cronus hook [install\|uninstall] [type]` | Install/uninstall Git quality gate hook (`pre-push` or `pre-commit`) |
| `cronus review [targetDir]` | Changed-scope heuristic requirement/correctness/security scan; not independent review |
| `cronus signoff <goal> [targetDir]` | Execute Gate 4 and compile client `DELIVERY_SIGNOFF.md` |
| `cronus run <goal> [targetDir] [--level L1..L5] [--fix]` | Execute complete SDLC delivery loop with autonomy level boundaries |
| `cronus taste run <goal> [targetDir] --profile <name> [--overrides <json>] [--level L1..L5] [--fix]` | Explicit taste-aware legacy delivery; structured context digest and actual result |

Watch mode blocks verification and auto-repair when Gate 3 detects secrets,
protected-path changes, or configured `blockedPatterns` (also enforced in
`cronus status`), including with `--fix`. Resolve audit issues; the next
watched change is audited again before checks run.

CI reports publish atomically with owner-only permissions (`0600`) in configured
`evidenceDir` with secret-redacted stage outputs, summaries, and escaped GitHub
Actions annotations (covering TypeScript, linter, test, and unparsed stage
failures). Symlinked or nonregular `ci-report.json` or `$GITHUB_STEP_SUMMARY`
targets are refused; persistence failures fail the run without replacing
previous report bytes or publishing a new GitHub summary. Delivery history is
recorded separately, not transactionally.

Dashboard binds only to `127.0.0.1`; port `0` selects a free port. Open its printed
URL to inspect topology and run one action at a time. Action requests require
`POST` with a matching `Origin` header and no body (for example,
`curl -X POST -H 'Origin: http://127.0.0.1:3030' http://127.0.0.1:3030/api/action/verify`).
Responses are secret-redacted and not cached; signoff uses configured
`evidenceDir` and distinguishes report presence from a passed delivery.

Status and doctor recognize only unmodified, executable Cronus-owned hooks at
Git's effective hooks path, including `core.hooksPath` and linked worktrees.
Inspection is read-only and bounded; unsafe or unreadable hooks report inactive.
Installation and removal use that same effective path, including relative or
absolute `core.hooksPath` settings and hooks shared by linked worktrees.
Existing non-owned, modified, symlinked, or oversized hooks are never replaced
or removed. Hook types other than `pre-push` and `pre-commit` are rejected.
Uninstalling an absent hook does not create directories.

Delivery history uses bounded no-follow, nonblocking reads of regular UTF-8
files. Both reads and writes enforce a 4 MiB limit; oversized publication fails
without replacing prior history. Only a missing history file means no records;
malformed or unreadable history fails explicitly.

Git snapshots read untracked sources through no-follow, nonblocking descriptors,
rechecking file type and the 10 MiB source limit after opening. Nonregular
replacements fail before body reads; symlink changes still capture link text,
not target content.

---

## L1–L5 Delivery Autonomy Levels

The legacy CLI exposes five gating/reporting endpoints. These are not native
plugin capabilities or evidence of remote delivery actions:

| Level | Name | Scope & Boundary | Terminal Artifact |
| :--- | :--- | :--- | :--- |
| **L1** | Local Development | Implement code and run local verification. Remains local. | Local verified code |
| **L2** | Code Review | L1 + local heuristic review, not independent-agent review. | Review verdict |
| **L3** | PR Readiness Report | L2 + requirement freshness and local readiness artifact. No commit, push or PR creation. (Legacy default) | `.cronus-evidence/PR_READY.md` |
| **L4** | Local CI Checks | L3 + local CI runner; not a hosted CI provider's result. | `.cronus-evidence/ci-report.json` |
| **L5** | Local Signoff | L4 + evidence report; not release approval or deployment. | `.cronus-evidence/DELIVERY_SIGNOFF.md` |

---

## Architectural Enhancements

* **RSI Evolution Engine (`RsiEvolutionEngine`):** Engineering-grade closed loop (Triage -> Improver -> Holdout Replay -> Decision Card -> Rollback) that turns historical repair churn and review blockers into fortified Guard rules and prompt specifications without breaking baseline tests.
  Verifier exceptions fail holdout replay: proposals record `replay_failed` and
  recommend rejection, never certify an unavailable baseline. Replay notes omit
  raw exception text; a later replay can retry verification normally.
  `applyProposal` only accepts proposals with `replay_passed` status (or returns
  idempotently when already `applied`), writes `AGENTS.md` and rollback
  restorations atomically without clobbering hardlinks, and rolls back workspace
  files if state persistence fails during apply or rollback.   Configured and RSI-evolved `protectedPaths` (including wildcard globs) and
  `blockedPatterns` are persisted in `cronus.config.json`, enforced across
  Gate 3 (`executeAudit`), Gate 3.5 (`AdversarialReviewEngine`), and
  `AutoRepairEngine`, and verified by holdout replay against existing repository
  files. Configured `stages` and `autoRepairMaxRetries` govern `cronus verify`,
  `cronus fix`, `AutoRepairEngine`, `DeliveryPipeline`, and `RsiReplayEngine`
  holdout verification (including proposed `additionalStages`).
  `DeliveryHistoryTracker` persists redacted `decisionCardReason` and
  `blockers` signals into `history.json` so `RsiTriageEngine` can detect review
  blockers and decision card escalations from historical runs.
  Average history latency remains finite for accepted finite durations without
  changing ordinary rounding.
  Formatted history strips ANSI and other terminal controls except tabs and
  line feeds; stored records remain unchanged.
* **Spec Freshness Engine (`SpecFreshnessEngine`):** Freezes requirement inputs separately from generated topology; intentional code changes are not automatically requirement drift.
  Requirement discovery rejects linked/nonregular files and linked docs directories.
  Raw-byte hashing is bounded to 2 MiB per file, 16 MiB per capture/verification,
  and 4096 entries under `docs` (including non-spec assets). Unsafe or oversized
  inputs fail explicitly rather than reporting freshness.
  Baselines use configured `evidenceDir`: private (0600) immutable archives in
  `spec-baselines/` and an atomically replaced `spec-fingerprint.json` pointer.
  Existing archives must match the requirement binding; corrupt or unsafe
  records fail capture without replacing the previous pointer.
* **Legacy Review Engine (`AdversarialReviewEngine`):** Heuristic plan/changed-scope checks across requirement, correctness and security dimensions. Its class name is not an independent-review guarantee. Protected paths, secrets, configured `blockedPatterns`, and unsafe changed paths block every review mode, even when independent reviewers approve. Heuristic source reads reject symlinks/non-regular files and invalid UTF-8, capped at 1 MiB per file and 16 MiB per review. Reviewer prompts redact secrets before diff truncation; returned findings, errors and summaries are redacted too. Configured `customRules` provide reviewer guidance in `subagents`/`hybrid` modes, not deterministic enforcement or acceptance proof.
* **Structured Decision Cards (`DecisionCardGenerator`):** Presents bounded choices when repair, review or safety gates block progress. A recommendation is not approval. Halted or failed delivery runs atomically persist redacted `decision-cards.json` (`0600`) and revoke stale `DELIVERY_SIGNOFF.md` / `PR_READY.md` artifacts; completed runs clear pending decision cards and publish redacted `PR_READY.md` / `spec-contract.json` (`0600`) only when authorized by the active autonomy level.
  Legacy `cronus status` counts a regular, no-follow UTF-8 JSON array capped at
  256 KiB; missing metadata means zero, but unreadable or invalid metadata fails explicitly.
  Active-run reporting similarly reads regular, no-follow UTF-8 `owner.json` capped at
  64 KiB: an object with string `runId` and optional boolean `released`. Missing means no active run; invalid or unreadable metadata fails explicitly.

---

## Configuration (`cronus.config.json`)

Projects can be customized via `cronus.config.json` in project root:

```json
{
  "name": "my-client-app",
  "version": "1.0.0",
  "clientName": "Enterprise Client",
  "stages": ["typecheck", "test"],
  "evidenceDir": ".cronus-evidence",
  "autoRepairMaxRetries": 3,
  "llmProvider": "auto",
  "llmModel": "deepseek-chat"
}
```

---

## Development & Self-Evolution

```bash
# Run unit and integration test suite
pnpm test

# Build standalone executable bundle
pnpm run bundle

# Package native adapters and standalone CLI; no private registry needed
pnpm run pack

# Execute autonomous self-evolution loop
pnpm run evolve
```
