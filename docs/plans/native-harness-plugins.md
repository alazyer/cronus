# Cronus Native Harness Plugins: Implementation Plan

Status: Self-grilled proposal; implementation not authorized by this document.
Scope: Native Cronus plugins for Pi, DSH, and OpenCode, sharing one delivery kernel.

## 1. Decision and intended outcome

Make Cronus a delivery-governance module loaded by an existing coding harness,
not another agent runtime that launches and directs that harness.

The host owns models, conversations, context compaction, agent execution,
tool execution, and its user interface. Cronus owns delivery-state transitions,
required checks, acceptance-evidence bookkeeping, authorization records, and
the authoritative Cronus completion result. Native adapters translate between
these interfaces; they do not implement separate delivery workflows.

Keep the standalone CLI for verification, CI, status, and compatibility. Do not
launch the existing autonomous repair loop from a native plugin: that would
create a second model/tool loop.

The first release is local, single-machine, and explicitly activated per run.
It delivers real L1 local verification and L2 evidence-backed review across
the three hosts. Installation must not take over ordinary host conversations.
This is not a shared execution service or a promise of hostile-code containment.

## 2. Evidence and corrections to earlier assumptions

Cronus baseline: commit `f6a5dd4`.

| Evidence | What it establishes | Consequence |
| --- | --- | --- |
| [kernel.ts](../../packages/cronus-core/src/kernel.ts) | Cronus constructs its own `cordis` context and providers. | No mandatory DSH runtime needs replacing. |
| [delivery-pipeline.ts](../../packages/cronus-core/src/delivery-pipeline.ts) | Plan rejection is not enforced; drift only warns; code-review blockers and later CI failure do not determine overall `success`. | Repair completion semantics before exposing plugin delivery. |
| [adversarial-review.ts](../../packages/cronus-core/src/adversarial-review.ts) | Current reviews are heuristics, not independent reviewer agents. It also checks unrelated root paths. | Do not advertise independent review; bind new reviews to actual change scope. |
| [signoff-generator.ts](../../packages/cronus-evidence/src/signoff-generator.ts) | Acceptance criteria are rendered checked without individual proof. | Replace automatic checkmarks with explicit, evidence-linked outcomes. |
| [spec-freshness.ts](../../packages/cronus-core/src/spec-freshness.ts) | Requirement and code-topology hashes are mixed; checking overwrites the saved fingerprint. | Preserve the baseline; distinguish requirement drift from intended implementation changes. |
| [verification-runner.ts](../../packages/cronus-self-verifier/src/verification-runner.ts) | Empty stage selection can pass; verification executes repository scripts. | Missing checks are not success; approved command names are not execution isolation. |
| [config.ts](../../packages/cronus-core/src/config.ts) | L3 is the legacy default; L3-L5 describe preparation/local checks, not proven remote delivery. | Preserve legacy entry points, not misleading claims of PR/deployment completion. |
| [pack.js](../../scripts/pack.js) | Distribution currently packages CLI/internal modules, not host plugins. | Add real plugin tarballs and clean-install checks, not monorepo-only demos. |

### Verified host integration surfaces

| Host | Verified facts | Not yet established |
| --- | --- | --- |
| Pi | Native extensions register tools/commands, receive lifecycle events, and can block `tool_call`. Packages support native installation. | Tested version range, full indirect-tool coverage, and behavior on reload/parallel batches. |
| OpenCode | npm/local plugins register tools; pre/post tool hooks and permission events exist. | Tested version range, all alternate execution paths, and approval behavior without interactive UI. |
| DSH | Installed CLI identifies as `0.1.0-rc.5`; supports profile-scoped plugin installation. Native plugins expose `apply`/`inject`; tools support monotonic `ctx.tools.guard()` and final-result observation. | Released-tarball integration, the exact supported host version, and containment backend availability. |

DSH local source snapshot: `4c9eaa77503855e92f8ec0fc0da15548ee396ce7`.
Relevant upstream paths are `docs/architecture.md`,
`docs/user/develop/basic/index.md`, and `packages/core/tools/README.md`.
The installed launcher uses a local checkout, so its availability does not
prove that a published package installs successfully.

Primary references:

- [DSH architecture at inspected snapshot](https://github.com/deepseek-ai/deepseek-harness/blob/4c9eaa77503855e92f8ec0fc0da15548ee396ce7/docs/architecture.md)
- [DSH tool contract at inspected snapshot](https://github.com/deepseek-ai/deepseek-harness/blob/4c9eaa77503855e92f8ec0fc0da15548ee396ce7/packages/core/tools/README.md)
- [Pi extension documentation snapshot](https://github.com/earendil-works/pi/blob/3a7bb6f48cc64986608ffa1b0cb52c3ff938ef2a/packages/coding-agent/docs/extensions.md)
- [OpenCode plugin documentation snapshot](https://github.com/anomalyco/opencode/blob/1a5b7239bebd9a282ac7df9a693ffe41b8650342/packages/web/src/content/docs/plugins.mdx)
- [OpenCode permissions](https://opencode.ai/docs/permissions/)

These are design evidence, not a declaration of certified host versions.
Implementation must select exact versions and exercise their installed artifacts.

## 3. Product scope and non-goals

### First release

- One explicit requirement source, one repository/worktree, one active writing
  run in that worktree; multiple worktrees may run independently.
- Native activation, status, continuation, verification, and finalization.
- Structured L1/L2 evidence, blocked/failed/unverified outcomes, durable restart,
  cancellation, and host-native approval where needed.
- Native loading and packaged installation on Pi, DSH, and OpenCode.
- Existing CLI remains independently usable and does not acquire host SDK
  dependencies just to run `verify` or `ci`.
- No new model credentials: plugin-mode coding uses the host's configured model.
  Existing standalone `fix` remains an explicit legacy path.

### Deliberately excluded

- Automatic commits, push, PR creation/merge, deployment, production operations,
  Jira/Xray writes, and other remote writes.
- Cross-repository atomic delivery, a shared server, arbitrary cross-host
  conversation migration, and a universal agent SDK.
- A new general-purpose sandbox implementation, telemetry rollout, or broad
  framework migration.
- Reproducing each host's subagent scheduler, context engine, or UI.

Existing L3-L5 CLI options remain recognized. Report their actually achieved
milestones and unavailable remote milestones separately. A local `PR_READY.md`
is preparation evidence, never proof that a PR exists or that code was pushed.
Native runs requesting unsupported milestones are blocked explicitly; they are
not silently downgraded or reported complete.

## 4. Module design and ownership

### Shared kernel

Extend `@cronus/core` with a host-neutral entry point, rather than immediately
creating several protocol, orchestration, storage, and policy packages.

The external interface is a small, versioned set of operations:

- `start`: validate scope, select explicit delivery target, freeze inputs.
- `advance`: validate a proposed stage action and its prerequisites; return
  next required work or blockers.
- `verify`: execute the approved checks and register resulting evidence.
- `status`: read current state, including recovery requirements.
- `cancel`: stop owned work and persist a non-success terminal outcome.

`advance` covers plan/review submission, approval responses, recovery, and
finalization through discriminated, runtime-validated inputs. It does not expose
arbitrary state assignment, `markPassed`, or model-supplied command execution.
Keep the interface typed and direct-call; no network protocol or daemon in v1.
Common operation results carry outcome, structured reason, state revision,
next required work, and evidence references. Markdown is presentation only.

Keep existing Cordis wiring private to Cronus initially. Host contexts, model
SDK types, and host lifecycle classes must not cross this interface.
The native entry point must not initialize the legacy LLM service or
`AutoRepairEngine`, even if it would not immediately call them.

Verification receives one narrow execution port supplied by the adapter:
authorize the frozen check, run it, observe its result, and cancel owned work.
This bridge must honor host deny/ask decisions; it cannot bypass a denied host
shell by silently spawning a process directly. If the required permission
contract cannot be honored, block that check. The standalone CLI uses its own
explicitly selected local execution port.

### Native adapters

Proposed package names, subject to registry availability:

| Package | Host integration | Host-specific responsibilities |
| --- | --- | --- |
| `@cronus/pi` | Pi extension factory | Commands/tools, tool-call events, UI decisions, session/reload lifecycle. |
| `@cronus/dsh` | DSH native `apply` plugin | Tool registration, commands, scoped guards, approval bridge, disposable registrations. |
| `@cronus/opencode` | OpenCode plugin factory | Custom tools, pre/post hooks, permission/UI mapping, session lifecycle. |

Each adapter adds a portable workflow skill/instruction resource describing
how the host should execute the next requested work. Instructions guide the
model; kernel validation decides whether its proposed advancement is valid.
No adapter may call `runFullDeliveryLoop` to launch a second model loop.

DSH uses `@deepseek-ai/cordis`; Cronus currently uses `cordis`. Do not pass one
context into the other's services or assume shared global registrations.
DSH's adapter owns only DSH-native registrations and calls the plain kernel
interface. Use compatible host peer dependencies; do not bundle a second host
runtime into its adapter.

Avoid separate per-host state directories or duplicated guard rules.
Host-specific hooks may be thin translations because their shared kernel
performs the substantive validation; they must not become separate policy engines.

## 5. Delivery and evidence contract

### Who drives what

The host reads the next-work descriptor, performs understanding/planning/coding,
and submits artifacts. Cronus validates transitions and executes verification.
There is one persisted delivery state machine and one host-owned agent loop.
Host task completion/session-idle events request reconciliation, never imply
successful delivery.

Native activation starts in an explicit managed run. Outside that run, plugin
hooks must not alter normal editing, approvals, or unrelated sessions.
Missing required choices produce a durable blocked state with a human-readable
recovery path. Headless execution never fabricates necessary approval.
Select L1 or L2 explicitly at native activation; do not inherit the standalone
L3 default. Malformed configuration and unknown levels are activation errors,
not reasons to fall back to another policy.

### Stage transitions

| Stage | Required prerequisite for advancement |
| --- | --- |
| Understand | Explicit requirements, scope, capability result, and approved check policy recorded. |
| Plan | A scoped plan and the required plan-review decision; rejected plans cannot start implementation. |
| Implement | Current approved plan and authorized host actions; edits invalidate dependent evidence. |
| Verify | Actual applicable checks on current inputs; no mandatory gap or failed check. |
| Review, for L2 | Requirement/correctness/security review dimensions recorded against current inputs, with required independence and no unresolved blocker. |
| Finalize | Re-read current inputs and every prerequisite; issue `local_verified` for L1 or `review_completed` for L2 only if all required evidence is current. |

Review-driven changes return to implementation and invalidate dependent
verification/review. Plan or requirement revisions return to their earliest
affected stage. Blocked work retains its stage and reason; failed, cancelled,
and completed runs have explicit terminal outcomes. Legacy `success` is true
only when the explicitly requested supported endpoint is achieved.

### Evidence identity and invalidation

Every check/review record identifies:

- Run ID, canonical repository root, canonical worktree root, host/session ID.
- Frozen requirement revision, approved policy/command revision, and scoped
  product-change digest, including relevant untracked files.
- Check/reviewer identity, actual outcome, timestamp, and artifact references.

At activation, record the existing dirty/untracked inventory and approved
input scope. Do not attribute pre-existing changes to Cronus or reset them.
The digest covers approved tracked/untracked product inputs plus check scripts,
configuration, and lockfiles needed to interpret the checks. Hash only
authorized inputs; report uncovered input scope as a limitation. Exclude only
registered generated artifacts, not every path underneath an arbitrarily
configured evidence directory. Reject output paths overlapping product inputs.

Separate requirement-input fingerprints from code-change fingerprints.
Normal coding invalidates code-bound checks, not the requirement baseline.
Changing an explicitly frozen requirement requires reconciliation before the
next dependent action. An explicit, reviewed specification update can replace
that baseline; it cannot erase its predecessor.

Verification must reject unreadable required inputs, missing commands,
timeouts, cancelled execution, empty required stage sets, stale reports, and
unexecuted mandatory checks. Omission becomes `unverified`, not `passed`.
Record non-applicable checks with an explicit approved applicability decision.

Acceptance criteria have individual outcomes and named verification evidence.
Passing a generic compiler/test command alone does not establish every business
criterion. Preserve uncovered criteria as unverified. Render final reports from
these records, never automatically check every criterion.

L2 review is also bound to the exact change digest. Current regex-based checks
may provide findings, not proof that three independent reviews occurred.
Independent review needs a separate review context or an explicit human review;
reusing the implementation conversation is self-review and must be labeled.
If the selected review requirement cannot be met, L2 stays blocked/unverified.
After a review-driven fix, re-run the affected checks and obtain any invalidated
review evidence before finalizing.
Review-policy changes require a human decision; the implementation agent cannot
remove a review dimension or waive a blocker to make itself pass. A review's
independence and tool constraints are explicit report fields. A separate context
is a workflow separation, not proof of reviewer infallibility.

Only the kernel's finalization decision can issue a successful Cronus result.
Adapters do not manufacture PASS from text. Artifacts remain local and may
contain untrusted content; redact sensitive output and never add telemetry
or remote publication implicitly.

## 6. Capability and authorization contract

### Truthful assurances

V1 supports a cooperative, trusted-user/trusted-host execution model. It can
enforce Cronus transitions and supported native-tool checks; it is not a
security sandbox against the user, a malicious plugin, or a compromised host.
Process separation alone would not change that without OS-level restrictions.

At activation, probe and record actual capabilities:

| Capability | Required behavior when missing |
| --- | --- |
| Required tool registration and lifecycle bridge | Refuse managed activation; standalone inspection remains available. |
| A needed pre-execution decision hook | Refuse the action requiring it; never claim it was protected. |
| Approval UI or trustworthy explicit headless authorization | Pause the action; no recommended-answer auto-approval. |
| Independent review context | Offer explicit human review or keep the review requirement unverified. |
| Stop/cancellation support | Refuse long-running operations whose required stop contract cannot be met. |
| OS execution isolation | State that containment is unavailable; refuse a requested containment guarantee. |

The adapter contract lists tool families and alternate dispatch paths covered
for each certified host version. Do not infer indirect-tool coverage from a
top-level hook name. Test nested/code-mode calls, custom tools, subagents,
parallel batches, and user shell routes separately where the host exposes them.
Unknown potentially mutating tool families are not automatically allowed in a
managed run; explicitly classify them or block that managed action.

Adapt hook timing deliberately. DSH's guard is synchronous: prepare authorization
in a supported asynchronous pre-execution path, then let its monotonic guard
check an exact execution permit. No asynchronous IO or approval inside that
guard. Missing, stale, or mismatched permits deny the protected action.
Pi permits later handlers to mutate tool-call inputs; certify handler ordering
and final-input checks, or route approval-bound operations through a dedicated
Cronus-owned action. If neither protects the final inputs, refuse that action.
Never describe a pre-hook alone as a final-argument guarantee.

Approval authorizes an exact run/action/scope/policy revision, not a broad
conversation. Tool-argument mutation, policy changes, a changed target, expired
approval, or changed executable/script inputs require renewed authorization.
The host's own deny rules always win; Cronus does not auto-enable permissive
or auto-approve modes.
Approval receipts originate from the trusted host/human decision channel, not
from an agent's `approved: true` argument or an editable Markdown statement.
Separate model-facing artifact submission from human-only policy/waiver actions.

### Shell and verification reality

Blocking native file-write tools does not prevent shell writes. Allowing
`pnpm test` also executes arbitrary repository code. Freeze approved command
definitions and relevant script/config revisions; explain the workspace-code
trust involved. Regex command checks are a warning/deny layer, not containment.
Run verification under the user's existing trust/isolation policy.

Resolve canonical paths and symlink targets before scoped operations, reject
path escape and protected metadata edits, and invalidate evidence after an
observed product mutation. Recheck the change digest around verification and
finalization; cooperative hosts serialize competing writers. Strong protection
against unobserved external writers requires an isolated snapshot and is not
claimed by v1.

## 7. Persistence, concurrency, and cancellation

Use the existing evidence root, with per-run records under
`.cronus-evidence/runs/<run-id>/` by default. Respect configured locations while
validating paths. Keep compatibility summaries separate from authoritative
per-run records. The artifact digest excludes Cronus-generated output.

For v1, use one versioned authoritative state snapshot per run, including
decisions and operation receipts, protected by a worktree-scoped writer lock.
Use exclusive lock creation, revision checks, and same-filesystem atomic state
replacement with durable flushes where supported. Write immutable evidence
artifacts first, then reference them in the committed snapshot. Orphan artifacts
after a crash are not proof.
No database, daemon, or dual authoritative event/state stores are required.
Locate the writer lock under a fixed canonical-worktree control path, independent
of configurable artifact destinations. Different `evidenceDir` settings must
not let two hosts acquire different locks for the same worktree. V1 supports
local filesystems with the required atomic operations; network/shared mounts
need separate validation and are not silently supported.

State includes schema version, run ID, roots, host/session association, stage,
revision, requirement and code digests, pending decisions, capabilities, and
operation status. Run metadata is not encrypted or tamper-proof; adapters
exclude it from model-facing edit tools, but malicious same-user access is
outside the assurance model.

Permit one active mutating run per canonical worktree. Two hosts cannot each
own its workflow. Status reads remain available. Do not delete apparently stale
locks based on PID or elapsed time alone; ambiguous ownership requires explicit
recovery and revalidation.

An operation moves through `prepared`, `in_flight`, and a recorded terminal
outcome. Duplicate requests use operation IDs and expected revisions.
After interruption, an uncertain in-flight action is reconciled, not blindly
replayed. Remote effects are excluded from v1; future connectors must supply
read-back/idempotency before remote retries are enabled.

Forward cancellation to owned verifier processes, await termination of the
owned process tree, record cancellation, and never package success afterward.
Plugin unload/reload removes its registrations, stops only its owned work,
and preserves recoverable records. No global process kills or automatic
working-tree rollback. Never revert unrelated developer changes.

## 8. Packaging, installation, and compatibility

Prefer native host installation/loading mechanisms, with a small Cronus CLI
installer that previews and applies only necessary registration changes.
Do not fork host launchers or replace their profiles.

Proposed interface, not currently implemented:

```text
cronus plugin install <pi|opencode> --scope <project|user> --dry-run
cronus plugin install <pi|opencode> --scope <project|user> --apply
cronus plugin install dsh --profile <name> --dry-run
cronus plugin install dsh --profile <name> --apply
cronus plugin doctor <pi|dsh|opencode>
cronus plugin uninstall <pi|opencode> --scope <project|user> --dry-run
cronus plugin uninstall dsh --profile <name> --dry-run
```

Default to preview, with project scope where the host supports it. A DSH
registration must name its target profile explicitly; do not guess a profile
or imply that profile installation is necessarily repository-local.
Uninstall also requires explicit `--apply` to perform its previewed changes.

Preserve unrelated JSON/JSONC/YAML configuration, comments where supported,
plugin ordering, existing credentials, and other extensions. Record exactly
which entries/files were created. Re-install must not duplicate registrations.
Uninstall removes only Cronus-owned changes; if the user changed a touched
entry after installation, report the conflict rather than overwrite it.
Restore exact originals on failed installation where safe; never perform a
broad config replacement.

Declare host compatibility and a shared kernel contract version. Reject
incompatible combinations with remediation, not silent partial activation.
Unsupported or untested host versions do not receive a verified compatibility
claim. Use local tarballs/internal distribution before any public publication.
Host packages are adapter dependencies, not mandatory dependencies of the
standalone CLI.
Probe Node/package-manager requirements per adapter. The inspected DSH source
requires Node `^22.19.0 || >=24.0.0`; older Cronus instructions mention Node 20.
Do not silently upgrade the user's runtime or claim one untested engine range
works for every host. Installation may execute package lifecycle scripts, so
show package/version/source and preserve the user's package-manager trust rules.

## 9. Execution plan and dependency DAG

Each task is independently reviewable. Do not mark later tasks complete merely
because a module exports the right method names.

| ID | Depends on | Implementation scope | Acceptance criteria |
| --- | --- | --- | --- |
| T0 host-contract-spikes | None | Pin installed versions; keyless probes for DSH/Pi/OpenCode loading, tool calls, denial, result, unload, cancellation and approvals. | Capability matrix records actual covered paths and gaps for each host; no unsupported assurance is asserted. |
| T1 truthful-gates | None | Repair pipeline, signoff, requirement fingerprinting, check applicability, config validation, and scoped review behavior. | Rejected plan blocks synthesis; review blocker/CI failure/stale requirement prevents completion; unreadable/empty mandatory checks stay unverified; malformed config is not silently replaced; every checked AC has proof; intended code changes are not mistaken for requirement drift. |
| T2 shared-run-kernel | T0, T1 | Add host-neutral operations, execution port, trusted decision channels, schema validation, scoped state/locking, evidence revisions and cancellation. | Invalid/stale transitions and model-issued approvals rejected; duplicate requests do not double-advance; crash and two-writer tests pass even with different evidence destinations; host permission denial stops verifier execution; no legacy LLM initialization; public interface contains no host or Cordis context types. |
| T3 pi-vertical-slice | T2 | Pi native extension plus common workflow instructions; L1/L2 local flow. | Real extension loads; activation -> plan -> host edit -> actual checks -> final result works; denied action, missing review and cancellation cannot produce successful signoff. No second LLM loop or new credentials. |
| T4 dsh-native-plugin | T3 | DSH tools/commands, agent-scoped guards, approvals, result observation and disposal. | Packaged plugin loads in named profile; native and nested/code-mode paths tested; agent scope does not affect unrelated sessions; scoped Cordis runtimes are not mixed. |
| T5 opencode-native-plugin | T4 | OpenCode tools, lifecycle, pre/post decisions and permission mapping after the second-host seam review. | Actual plugin loader and final outcomes exercised; config/per-agent permission interactions tested; unavailable approval blocks; reload does not duplicate hooks. |
| T6 install-and-package | T4, T5 | Tarballs, installer/doctor/uninstaller, version constraints and clean-install fixtures for all hosts. | Native clean installs succeed; project/user/profile scope honest; dry-run changes nothing; re-install idempotent; uninstall preserves unrelated edits; failed apply leaves recoverable configuration. |
| T7 host-conformance-and-release | T6 | Shared scenario suite, real-host smoke runs, compatibility docs and existing CLI regression. | Same requirement/check contract holds on all three hosts; failures and unavailable capabilities remain visible; packaged artifacts run without monorepo paths; release checklist below is met. |

T0 and T1 are independent. T4 validates the seam on a second real host before
T5 adds the third; do not parallelize away this design checkpoint.

Milestones: foundation (T0-T1), first real plugin (T2-T3), portability
(T4-T5), installable release (T6-T7). T3/T4/T5 include provisional local
tarball/load checks; T6 completes unified packaging and installation, so
earlier adapter acceptance does not depend on an unbuilt final installer.

Keep Pi as the first full vertical slice to force host neutrality. DSH's already
available local runtime makes it an early contract spike and the next native
integration, not an excuse to reuse its context as the universal interface.
Do not implement all three adapters before the first real end-to-end slice.

### Expected change surface

T1 changes the existing core pipeline/config/freshness/review modules, verifier,
signoff generator, and their focused regression tests. T2 adds a host-neutral
core export and run-state internals while keeping legacy kernel construction
separate. T3-T5 add `packages/cronus-pi`, `packages/cronus-dsh`,
`packages/cronus-opencode` and reusable instruction resources.

T6 updates the CLI entry, package exports/dependencies, workspace build
references where necessary, and `scripts/pack.js`; audit `scripts/bundle.js`
without pulling host SDKs into the standalone bundle. T7 updates README,
DISTRIBUTION, compatibility/verification documentation, and existing tests.
Keep the historical root PLAN intact. Confirm precise file placement during T0
rather than promising speculative new infrastructure.

## 10. Verification and release gates

### Layered checks

- Pure unit tests: transition rules, AC outcomes, applicability, digests,
  authorization binding, schema validation, lock/revision rules, and report
  rendering. No host process or model is required.
- Integration tests: real native loaders and hook/permission behavior at pinned
  host versions; invalid inputs, subprocess cancellation, restart, duplicate
  activation, dirty worktrees, and parallel calls.
- Packaged-install tests: install emitted tarballs into disposable host
  configurations, not the user's real global settings.
- End-to-end smoke: one actual small TS change with real local checks per host;
  identify model, host version, artifacts and limitations. A deterministic
  scripted tool fixture alone is not autonomous-delivery evidence.
- Existing project commands: `pnpm test`, `pnpm run typecheck`,
  `pnpm run build`, `pnpm run bundle`; exercise updated packaging separately.
  No lint script currently exists; do not claim a lint run that did not occur.

Add focused cases that would fail without the new behavior. Require at least
80% measured line coverage on new governance logic, without adding meaningless
coverage tests or using coverage as a substitute for the failure cases below.
Coverage tooling is an implementation dependency decision, not a claim about
current coverage.

### Mandatory adversarial scenarios

| Scenario | Required outcome |
| --- | --- |
| Model submits a PASS string or edits a Markdown report | No authoritative success without validated current evidence. |
| Check/review passes, then a scoped product file changes | Evidence invalidated; finalization blocked until revalidated. |
| Requirement changes before implementation/finalization | Reconcile requirement revision before dependent work. |
| Fresh report comes from another worktree/run | Rejected identity; not reusable by filename. |
| All configured checks are skipped or absent | Required verification remains unverified. |
| Existing unrelated secret/config file sits in repository root | Not reported as this run's modification; no unauthorized content read. |
| Rejected plan, review blocker, failed final CI or check | No completed result or ready-for-release artifact. |
| Hook sees a denied nested tool or concurrent mutation | Supported route blocks correctly; uncovered route explicitly limits capabilities. |
| Approved test script is changed before execution | Authorization invalidated; no execution under old approval. |
| Host denies shell, but Cronus verification is invoked | No hidden subprocess bypass; check blocked or routed through authorized host execution. |
| Model submits an approval/waiver as ordinary tool arguments | Rejected as the wrong authority channel. |
| Later hook changes arguments after an earlier decision | Final-argument protection proved for that route or the action refused. |
| Two hosts activate on the same worktree | Second writer refused; status remains readable. |
| Those hosts use different artifact directories | Same canonical worktree lock still prevents two writers. |
| Process dies after dispatch, before receipt | Resume reconciles uncertain work, never assumes success or retries blindly. |
| Cancel/reload during verification | Owned work stops; no delayed success; restart recovers the run. |
| Plugin cannot obtain required human answer | Durable blocked state; no default approval. |
| Install/uninstall encounters changed user configuration | Conflict shown; unrelated settings preserved. |
| Requested host capability/version is unsupported | Explicit refusal or limited inspection; never silent downgrade. |

### Definition of done

All three native packaged plugins load at certified versions and satisfy the
same local L1/L2 contract. A user can activate, inspect, complete or honestly
block, cancel, restart, and uninstall without fabricated evidence or damage to
unrelated configuration. Existing CLI remains usable.

No phase calls preparation artifacts a PR/push/deployment. No documentation
calls host hooks OS isolation. Unverified checks, missing independence, and
unknown host coverage are displayed as such.

## 11. Self-grilling review

Performed as design-tree rounds, not an interview or an independent security
audit. Recommendations below remain proposals, not user-approved decisions.

### Round 1: ownership, value, and release boundary

| Challenge | Answer and design consequence |
| --- | --- |
| Why not ship only skills or MCP tools? | Useful for instructions/transport, insufficient for host-native lifecycle, approval UI, and supported pre-execution decisions. Share instructions, but use native adapters and kernel-owned completion. |
| Did this just rename another orchestrator? | It would if plugins launched `runFullDeliveryLoop`. Ban that path and legacy LLM initialization; host performs coding, kernel supplies transition decisions. |
| Are three hosts and L1-L5 too much for one release? | Yes. Propose truthful local L1/L2 for all three; remote authority/connectors are separate. Do not relabel local artifacts as remote outcomes. |
| Why not DSH-only first, since it is installed? | It risks reproducing DSH/Cordis coupling. Probe DSH early, then prove a Pi slice before adding DSH/OpenCode against the same seam. |

### Round 2: evidence, authority, and lifecycle

| Challenge | Draft weakness found | Revision |
| --- | --- | --- |
| Could model text become authorization? | Approval transport was underspecified. | Require trusted host/human decision receipts; separate human-only policy changes from model submissions. |
| Could verification bypass a host shell denial? | An internal verifier could spawn directly beneath native permissions. | Add a narrow adapter execution port; inability to honor host deny/ask blocks the check. |
| Could two hosts acquire locks under different evidence roots? | Per-run storage did not identify a shared lock location. | Fix the lock identity/location to canonical worktree, independent of artifact configuration. |
| Could a run hide source edits in its output directory? | Excluding generated output was too broad. | Exclude only registered artifacts; reject overlap with product inputs and record the dirty-start inventory. |
| Could a green test suite falsely check every AC? | Existing implementation already does this. | Make truthful-gates a prerequisite; require per-AC evidence and explicit uncovered outcomes. |
| Could review fake independence or waive itself? | A report by itself does not establish a separate review context or authority. | Record provenance/tool constraints; absent independence stays unverified; policy/waiver changes require human authority. |
| Could a crash re-run uncertain work or approve stale code? | Atomic state alone does not establish execution outcome. | Persist operation receipts/revisions; reconcile in-flight operations and invalidate changed inputs before finalizing. |

### Round 3: host reality, installation, and rollback

| Challenge | Draft weakness found | Revision |
| --- | --- | --- |
| Can one generic async hook implement every host? | DSH guards are synchronous; Pi permits later input mutation. | Separate decision preparation from final synchronous guard checks; require final-input coverage or refuse the protected route. |
| Does plugin blocking stop hostile shell/test scripts? | No; scripts and other extensions run with host privileges. | State cooperative trust explicitly; no sandbox claim, no regex-based containment claim. |
| Does a valid declaration prove install compatibility? | No; the current DSH launcher uses a local source checkout. | Require pinned, emitted-tarball installs and real loader tests before certification. |
| Can installer scope be universal? | DSH is profile-scoped, not necessarily project-scoped. | Give DSH explicit profile syntax; preserve host config, plugin order, and Node requirements. |
| Can uninstall blindly restore the original config? | That would erase subsequent user changes. | Track only Cronus-owned edits; conflict instead of overwrite; use reversible fixture-tested changes. |
| Can cancellation/unload count as completed? | Cooperative cancellation may leave owned work pending. | Await owned termination, preserve non-success state, and reconcile on restart. |
| Is rollback a Git reset? | That would destroy unrelated work. | Disable/remove native registration, preserve run evidence and working changes; no automatic tree rollback. |

### Remaining risks and containment

Actual host version compatibility, complete indirect-call coverage, Pi final
argument timing, permission mapping, and cancellation behavior remain empirical
questions for T0. Native hooks cannot prove a hostile extension or same-user
process did not tamper with local state. A separate reviewer can still miss a
business defect. No self-review removes these limitations.

If a host cannot meet a required action contract, constrain that host's managed
actions and report the gap. If this prevents the promised L1/L2 path, that
adapter is not release-ready; do not silently shrink the release definition.
If the small kernel interface needs host-specific conditionals after the second
adapter, revisit that seam before adding the third.

Roll out as opt-in project/profile installations; retain the standalone CLI.
Rollback means unloading/unregistering Cronus using recorded changes, preserving
evidence and developer edits. State-schema upgrades must keep previous records
and reject unsupported schema versions rather than rewrite them destructively.

## 12. Assumptions and implementation stop conditions

Assumptions proposed for approval, not user decisions already obtained:

- Plugin-first delivery; local trusted execution, not a shared agent service.
- First plugin release limited to truthful L1/L2; remote delivery is a later,
  separately authorized milestone.
- Pi first full slice; DSH and OpenCode complete the first multi-host release.
- Existing CLI compatibility is retained except for correcting false-success
  behavior and clearly labeling unsupported delivery claims.

Stop implementation at a task's prerequisite if its real host cannot provide
the required interface or if its package cannot be loaded from a clean install.
Revise the capability matrix and affected scope; do not fake a hook, silently
drop a host, or rebuild the host's agent loop as a workaround.
