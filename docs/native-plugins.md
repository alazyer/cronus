# Native Cronus delivery

Cronus runs inside the existing coding harness. The host owns the model,
conversation and tool execution; Cronus owns delivery transitions and current
verification evidence. Plugin mode never starts the standalone repair agent or
loads separate model credentials.

This is an opt-in, local L1/L2 workflow. It does not commit, push, create a PR,
merge or deploy. A successful local signoff is not a production permit.
See [host compatibility and probe evidence](host-compatibility.md) for tested
interfaces and limitations.

## PRD drafting in any host

Use the model already selected for the Pi, DSH, OpenCode or Copilot CLI
session. Before starting a managed delivery run (or after the human releases
one), the host agent runs `cronus prd context <brief.md>` to obtain numbered
brief/repository facts and a digest. It writes
`.cronus-evidence/prd-candidate.json` with `contextDigest` and a `draft`
containing `title`, `user`, `problem`, `outcomes`, `inScope`, `outOfScope`,
`flows`, `acceptanceCriteria`, `edgeCases`, `risks` and `openQuestions`.
`title` is a string, `user` and `problem` are items or null, and the remaining
fields are item arrays. Each item has `text` and `sourceIds` from the facts;
unsourced proposals use an empty `sourceIds` array. The agent then runs
`cronus prd draft <brief.md>` to validate and save an unapproved draft.
Cronus does not call a model or approve business decisions in this flow.
Briefs use no-follow, nonblocking reads of regular UTF-8 files, bounded to
32,000 bytes. Final symlink replacements and oversized growth fail before
grounding; existing product-path and sensitive-content checks still apply.
Candidate JSON uses the same descriptor and UTF-8 read safeguards, with a
100,000-byte limit, before context validation or draft publication.

## Installation

The packaged CLI includes all four self-contained payloads. Installation is a
read-only preview until `--apply`; uninstall is also preview-first.

```sh
cronus plugin install pi --project /path/to/repo
cronus plugin install pi --project /path/to/repo --apply
cronus plugin doctor pi --project /path/to/repo
cronus plugin uninstall pi --project /path/to/repo --apply

cronus plugin install opencode --project /path/to/repo --apply
cronus plugin doctor opencode --project /path/to/repo

cronus plugin install copilot
cronus plugin install copilot --apply
cronus plugin doctor copilot
```

Pi and OpenCode install project discovery files; Copilot delegates to
`copilot plugin install` and installs the Agent Plugins 1.0 bundle in the
Copilot CLI user's plugin store. `--apply` is required before Cronus invokes
the host plugin manager. Copilot plugins are user-scoped; omit `--project`.
Use `--config-dir` only to set a custom `COPILOT_HOME`.

Pi/OpenCode installations have hash-based file ownership records: unowned
targets, symlinked discovery paths and subsequent user edits are conflicts,
not permission to overwrite/delete. Copilot install/uninstall is owned by the
Copilot plugin manager. Existing host JSON/JSONC is never rewritten.

OpenCode selects an adapter for exact CLI versions `1.19.3` or `2.5.1` by
probing `opencode --version`; other versions are not selected. The `2.5.1`
adapter requires a local workspace and rejects Code Mode during managed runs.
Missing or ambiguous shell evidence cannot pass verification. If the host
cannot be probed, select the intended version explicitly, for example
`cronus plugin install opencode --host-version 2.5.1 --apply`. Doctor still
reports the missing probe; an explicit version cannot override a detected
different version. An owned legacy installation can be upgraded with install
after upgrading the host. A manually installed, unowned `cronus.js` is never
adopted or overwritten: back it up and remove it yourself before installation.

Pi/OpenCode user scope is explicit and requires an **existing native
directory**, not an inferred home location:

```sh
cronus plugin install pi --scope user --config-dir /path/to/pi-agent --apply
cronus plugin install opencode --scope user --config-dir /path/to/opencode-config --apply
```

Copilot uses its default user plugin store, like `copilot plugin install`;
`--config-dir` sets `COPILOT_HOME` for an isolated store.

DSH requires an existing named native profile:

```sh
cronus plugin install dsh --profile work --config-dir /path/to/DSH_HOME
cronus plugin install dsh --profile work --config-dir /path/to/DSH_HOME --apply
DSH_HOME=/path/to/DSH_HOME dsh --profile work
```

This owns the profile's `cordis.patch.yml` **only if absent or already
Cronus-owned**, and loads an absolute self-contained module from its `.cronus`
directory through the native profile loader. If a user patch already exists,
installation refuses it. Use explicit `--overlay` instead; the returned
`activation.args` includes the generated `--patch` path. Pass that flag on each
launch; an overlay is not automatic persistent profile registration. Do not
silently replace an existing native patch or switch an rc.5 host to rc.7.

Use the same scope/profile/overlay options for uninstall. Release or settle
managed work before plugin maintenance, then restart the host. File installation
does not hot-reload, stop the host, or upgrade its runtime. `plugin doctor`
checks ownership, expected payload, current Node and exact CLI version only;
it does not execute live hooks or certify arbitrary plugin composition.
When installation or an update is needed, doctor suggests a POSIX-shell command
preserving the supplied scope, profile and overlay options. Run it from the same
working directory when paths are relative. Ownership conflicts have no install
remediation; resolve them manually.
See [distribution](../DISTRIBUTION.md) for packaged assets and runtime limits.

## Project policy

Create `cronus.native.json` in a Git worktree (see
[`templates/SPEC.md`](../templates/SPEC.md) for a lean frozen requirements
template). Scope explicit product inputs; map each acceptance criterion to one
or more intentionally selected checks (`criteria[].checkIds` in a flat policy,
or `policy.criteria[].checkIds` in a `schemaVersion` envelope; check IDs may be
shared across criteria).

```json
{
  "requirements": "SPEC.md",
  "scope": ["src", "test", "package.json"],
  "checkInputs": ["package.json", "pnpm-lock.yaml", "vitest.config.ts", "test"],
  "checks": [
    {
      "id": "test-ac1",
      "description": "AC1: reject duplicate requests without repeating the side effect",
      "command": "pnpm exec vitest run test/idempotency.spec.ts"
    }
  ],
  "criteria": [
    {
      "id": "AC1",
      "description": "Duplicate requests do not repeat the side effect",
      "checkIds": ["test-ac1"]
    }
  ],
  "protectedPaths": ["secrets"],
  "evidenceDir": ".cronus-evidence"
}
```

Paths are worktree-relative, explicit files/directories rather than glob
patterns. Symlinked inputs, whole-worktree scope, protected metadata, and output
paths overlapping inputs are refused. Missing scoped inputs are fingerprinted
as absent; unreadable inputs fail explicitly. Requirements must exist.

`checkInputs` identifies executable definitions/configuration requiring renewed
human authorization after edits. Include the scripts and lockfiles your checks
actually depend on. Dependencies imported by checks are still executable code:
this declaration is a trust boundary, not a sandbox or proof of complete
dependency discovery. A configured command is only as meaningful as the checks
the project owner selected.

### Optional autonomous delivery

By default (`"delivery": {"mode": "gated"}`, or when the field is absent) the
workflow keeps every human gate described below. Setting
`"delivery": {"mode": "autonomous"}` in `cronus.native.json` opts a project into
agent-driven completion:

- Plan submission through `cronus_plan` self-approves and implementation starts
  without `/cronus approve`.
- Changed check inputs re-approve on the next `cronus_verify` instead of
  requiring `/cronus approve-checks`; while a check is running the run still
  waits for it to settle.
- Uncertain prior execution (interrupted checks, owner recovery) auto-reconciles
  instead of requiring `/cronus reconcile`.
- L2 remains available: reviews must still arrive through the independent review
  bridge with `provenance: "independent-context"`; `/cronus review` stays
  available but is never required.

Every self-approval and auto-reconciliation is recorded in the run's decisions
ledger with an `agent:` actor, so evidence, knowledge eligibility and audits stay
intact. `/cronus start` (selecting the policy and level), policy content and
policy file changes always remain human decisions, and the OpenCode host still
requires its native manual allow-once permission for `cronus_control`. The
gates are weakened by explicit project policy, not removed from the kernel.

Native check `durationMs` is optional and must be finite, non-negative and at
most `Number.MAX_SAFE_INTEGER`; zero and fractional milliseconds are accepted.
Invalid observed timing fails before check-artifact or state publication.
Malformed saved timing fails native status and knowledge-source inspection
instead of being silently discarded.
Timing metadata does not authorize checks or certify their semantic correctness.

## Optional developer taste

Taste chooses among valid solutions. Requirements, project rules, scope,
permissions, mandatory checks and required reviews still win. No selector means
no catalog read and no change to the existing workflow. Cronus does not infer a
developer identity, learn a personality, or write global preferences.

Create a project-root `cronus.taste.json`:

```json
{
  "schemaVersion": 1,
  "defaults": {
    "design": ["Reuse existing module boundaries."],
    "testing": ["Prefer focused behavioral tests."]
  },
  "profiles": {
    "minimal-change": {
      "implementation": ["Prefer small localized diffs."]
    },
    "readability-first": {
      "implementation": ["Prefer named helpers when they clarify branching."]
    }
  }
}
```

Select taste by wrapping the existing policy in `cronus.native.json`. Do not add
an optional `taste` field to a flat policy: new starters reject that shape, and
old starters reject this envelope rather than silently starting without taste.

```json
{
  "schemaVersion": 1,
  "policy": {
    "requirements": "SPEC.md",
    "scope": ["src", "test", "package.json"],
    "checkInputs": ["package.json", "pnpm-lock.yaml", "vitest.config.ts", "test"],
    "checks": [
      {
        "id": "test-ac1",
        "description": "AC1: reject duplicate requests without repeating the side effect",
        "command": "pnpm exec vitest run test/idempotency.spec.ts"
      }
    ],
    "criteria": [
      {
        "id": "AC1",
        "description": "Duplicate requests do not repeat the side effect",
        "checkIds": ["test-ac1"]
      }
    ],
    "protectedPaths": ["secrets"]
  },
  "taste": {
    "profile": "minimal-change",
    "overrides": {
      "delivery": ["Explain material tradeoffs before implementation details."]
    }
  }
}
```

For each of `design`, `implementation`, `testing` and `delivery`, precedence is
project defaults, selected profile, then task overrides. A present array
replaces that stage; an omitted stage inherits; `[]` clears its soft preferences.
Status exposes effective rules, provenance and `taste.digest`. Arbitrary prose
conflicts require explained tradeoffs, not automatic scoring.

Advisory context JSON (including the taste portion of `formatNativeStatus`) and
`cronus taste run` JSON receipts escape DEL/C1 controls as Unicode escapes.
Decoding preserves preferences and digests; catalog bytes and saved snapshots
stay unchanged. Advisory JSON remains compact; receipts remain indented. This
does not claim protection for arbitrary host JSON or change advisory authority.

Start and approve through the same human controls as an untasted run. The saved
context is resolved before planning and bound to the plan, approval, review and
signoff. Taste-enabled run state uses schema 3; ordinary starts retain schema 2.
Independent review results additionally require matching run and taste identity;
existing mandatory review dimensions do not change.

Resume uses the saved snapshot, even if the catalog changed or disappeared, or
another developer resumes. Settle/cancel/start to change taste. Catalog changes
do not retaste active work; existing declared product-input freshness checks
still apply. The catalog is not automatically added to check inputs.

Catalog reads require a no-follow regular file and nonblocking file support.
Limits are 64 KiB per catalog, 4 KiB per resolved snapshot, 8 rules per stage and
240 UTF-8 bytes per rule. Invalid profiles, schemas, UTF-8, secret-like strings
or oversized input fail explicitly before startup mutation; nothing is
truncated. Secret recognition is best effort, not permission to store credentials.

The host consumes taste through existing status/workflow instructions: design
guidance for planning, implementation/test-design guidance for edits, and
delivery guidance for presentation. Preferences cannot change mandatory check
commands or downgrade required negative reviews. A digest certifies supplied
context identity, not subjective adherence. Taste is not new functional evidence
or automatically reusable knowledge; historical source taste is advisory only.

## Optional playbooks

Playbooks specialize **how** an agent executes inside Cronus's existing delivery
stages (`understand -> plan -> implement -> verify -> review -> finalize`). They
are strictly opt-in: no `playbook` selector means zero catalog reads and no
behavior change.

Cronus ships ten immutable built-in playbooks inside `@cronus/core` (usable
without any extra catalog file):

| Built-in ID | `minLevel` | Required `##` plan sections | Verify stop rule |
| --- | --- | --- | --- |
| `bug-fix` | `L1` | `Reproduction`, `Root Cause`, `Fix Plan`, `Verification Plan` | 3 consecutive failed waves |
| `feature` | `L1` | `Requirements & ACs`, `Data Shapes & Seams`, `Verification Plan` | None |
| `refactor` | `L1` | `Behavior Invariant`, `Scope & Callers`, `Verification Plan` | None |
| `risky-change` | `L2` | `Blast Radius`, `Rollback Plan`, `Security & Data Impact`, `Verification Plan` | 3 consecutive failed waves |
| `performance-investigation` | `L1` | `Workload & Metric`, `Evidence & Hypothesis`, `Change & Verification Plan` | None |
| `runtime-trace-forensics` | `L1` | `Runtime Evidence`, `Analysis & Attribution`, `Verification Plan` | None |
| `read-only-investigation` | `L1` | `Question & Scope`, `Evidence Sources`, `Answer Plan` | None |
| `prototype-comparison` | `L1` | `Decision Question`, `Isolated Scope & Variants`, `Observation Plan` | None |
| `agent-skill-evaluation` | `L1` | `Evaluation Question`, `Tasks & Controls`, `Scoring & Decision Rule` | None |
| `metric-improvement` | `L1` | `Target Metric & Workload`, `Baseline & Decision Rule`, `Iteration & Verification Plan` | None |

Select a playbook (optionally combined with `taste`) using the `schemaVersion: 2`
policy envelope in `cronus.native.json`:

```json
{
  "schemaVersion": 2,
  "policy": {
    "requirements": "SPEC.md",
    "scope": ["src", "test"],
    "checkInputs": ["test"],
    "checks": [
      {
        "id": "price-tests",
        "description": "AC1 & AC2: parsePriceCents behavioral checks",
        "command": "node --test test/price.test.mjs"
      }
    ],
    "criteria": [
      {
        "id": "AC1",
        "description": "Accurate cent conversion",
        "checkIds": ["price-tests"]
      }
    ]
  },
  "playbook": { "id": "bug-fix" },
  "taste": { "profile": "minimal-change" }
}
```

Projects can also define custom playbooks in a single worktree-root
`cronus.playbooks.json` (`{ "schemaVersion": 1, "playbooks": { "<id>": { ... } } }`).
The original IDs (`bug-fix`, `feature`, `refactor`, `risky-change`) remain
reserved. For the six newer IDs, an existing project entry takes precedence over
the built-in, preserving existing catalogs and saved runs. Custom catalogs follow the
same no-follow regular-file security rules as `cronus.taste.json` (64 KiB
catalog cap, 6 KiB resolved snapshot cap, strict UTF-8, secret scanning, no
shell commands).

The six newer playbooks adapt ideas from
[pstack](https://github.com/cursor/plugins/tree/main/pstack/skills/poteto-mode/playbooks).
For a baseline measurement, approve the plan, call
`cronus_implemented` with `baseline: true` before editing, then run
`cronus_verify` and all approved checks. Baseline check output remains available
in `cronus_status`, including after resume and with the original plan digest.
Only the first 64,000 characters of each output are captured; `outputTruncated`
and `outputUnavailable` flag incomplete captures. Retry before editing, or start
a new run with observable, quieter approved checks. Legacy captures at the limit
are treated as potentially truncated. Hosts may truncate output without a signal;
confirm the measurement is complete before comparing it.
After the complete baseline, make the approved product change and repeat both
calls without `baseline`. The baseline cannot count as final verification or
authorize signoff.

The two built-in investigation playbooks deny native file edits. Approved shell
checks remain trusted code and may write; this is not OS-level read-only
isolation. Prototypes must use explicitly approved isolated scope. Evaluation
uses supplied artifacts or approved checks: managed runs do not provide agent
dispatch. All six still need a native policy with checks and acceptance
criteria. Apart from non-empty plan sections, their measurement, isolation and
decision guidance is advisory; Cronus does not prove benchmark quality or
automatically enforce iteration decisions.

Playbook runs store `schemaVersion: 4` run state with the frozen playbook
snapshot and enforce three runtime invariants in the host-neutral kernel:

1. **`minLevel`**: Starting a `minLevel: "L2"` playbook at `L1` fails before
   acquiring ownership (`PLAYBOOK_LEVEL_REQUIRED`).
2. **`requiredPlanSections`**: `cronus_plan` rejects plans missing any required
   non-empty `##`/`###` Markdown heading (`PLAN_INCOMPLETE`, ignoring fenced
   code blocks). Closing fences must use the opening marker and be at least
   as long as the opening delimiter. Backtick fence opener info strings cannot
   contain backticks; tilde fence info strings may. Headings and fence delimiters allow at
   most three leading ASCII spaces; four-space or tab-indented markers are
   body text, not section headings or fence delimiters.
   Section text must follow the opening hashes after an ASCII space or tab.
   Optional closing hashes need an ASCII space or tab before them and only ASCII
   spaces or tabs after them; unseparated suffixes such as `C#` remain title text.
   Top-level HTML comment blocks do not form section or fence delimiters.
   This structural check preserves non-empty source-body counting; it is not a full HTML parser.
3. **`maxConsecutiveVerifyFailures`**: Consecutive failed verification waves
   (one increment per failed wave, not per individual check) halt the run back
   to `plan`, clearing the previous plan until the agent submits a revised
   `cronus_plan` and obtains fresh human `/cronus approve`.

Stage steps, stop rules and review focus remain structured guidance projected
into `cronus_status.playbook`. `playbookDigest` is bound into start receipts,
plans, human/independent reviews, final signoff and optional historical
`KnowledgeRecord.sourcePlaybook`. Resume preserves the frozen snapshot and
failure streak without re-reading `cronus.playbooks.json`. See the runnable
[playbook demo](../examples/playbook-demo/README.md).

Plain-text playbook displays remove VT sequences and unsafe C0/C1 controls,
preserving Unicode, LF and TAB. Changed displays warn that JSON contains the
canonical metadata; catalogs, snapshots and enforced section names are not
rewritten. Playbook CLI JSON escapes DEL/C1 without changing decoded data.

## Managed workflow

Launch at the Git worktree root. Pi's native bash has no per-call cwd option;
subdirectory checks are blocked rather than credited to the wrong root.
Human-native commands and model tools are separate authority channels.
The slash commands below apply to **Pi, DSH and Copilot CLI**.

1. Human runs `/cronus start L1` or `/cronus start L2`. This approves the selected
   project policy and read-only activation metadata scope, never the standalone
   L3 default. The run stays in `understand`; edits and planning remain blocked.
2. Agent calls `cronus_status`, then follows its exact native shell work in order.
   The harmless guard probe must receive Cronus's native denial. Refresh status;
   execute the requested Git inventory command through the host's normal shell
   at the worktree root. Native permissions still apply. A denied command,
   mutated input, incomplete output or missing terminal proof blocks activation;
   no hidden subprocess fallback exists. Refresh status after activation.
3. Agent uses `cronus_plan`, providing the current `expectedRevision` and factual
   scoped plan in `content`; optional `advisoryNotes` keeps preference discussion
   separate. Human reviews its artifact, then runs `/cronus approve <revision>`.
   With `delivery.mode: "autonomous"` in the policy, the plan self-approves and
   the run proceeds directly to implementation.
4. Agent edits through scoped native tools and calls `cronus_implemented`.
5. Agent calls `cronus_verify`, then executes each exact requested command through
   the host's normal shell tool at the worktree root. Host permissions still
   apply. A denied or unexecuted command is not successful verification.
6. L2 additionally requires current requirement, correctness and security review.
   The native baseline uses human review:
   `/cronus review <dimension> <pass|fail> <revision> <notes>`.
7. Agent calls `cronus_finalize`. Only structured `success: true` means the
   requested local endpoint is achieved.

Every transition tool takes `expectedRevision`; refresh it with `cronus_status`.
`cronus_plan` also takes `content`. `operationId` may be supplied for retry
idempotency. Reusing an operation ID with different inputs is an error.
The six common model-facing tools cannot start a run, authorize a plan, waive
reviews or submit trusted check outcomes.

**OpenCode controls:** request `cronus_control` with the equivalent command
string, for example `{"command":"start L1"}` or `{"command":"approve 1"}`.
The human inspects the policy/plan/revision and grants a **native allow-once**
permission. The adapter matches native asked/replied events by session,
message, call, nonce, exact scope and request ID, and rechecks scope after the
decision. Scope includes requirement/input fingerprints for start. Automatic
allow, permanent allow, denial, missing/mismatched receipts, changed scope and
aborted prompts cannot authorize a transition. Cronus narrows only its new
permission to `ask` when safe and preserves explicit denies.

OpenCode slash hooks have no verified human-only/handled-result channel.
Cronus neither authorizes from them nor hijacks an existing `/cronus` command.
All `/cronus` recovery/review/check-approval instructions here mean equivalent
`cronus_control` requests on OpenCode. A model's request is not its approval.
The native control API and clients capable of replying to permissions are
trusted host authority, not an OS-level proof of who clicked.

**Copilot CLI controls:** `/cronus ...` commands are executed in `userPromptSubmitted`
and their model-facing prompt is replaced in `userPromptTransformed` via
`modifiedTransformedPrompt` with the authoritative Cronus state or error (also
handling Copilot CLI's `<skill-context name="cronus">` expansion when the
`cronus` skill matches `/cronus`, while leaving natural-language skill prompts
untouched). Command hooks (`userPromptSubmitted`, `userPromptTransformed`,
`preToolUse`, `postToolUse`, `postToolUseFailure`, `sessionEnd`) route over an
authenticated loopback IPC bridge (`127.0.0.1` + 256-bit bearer token in
`$COPILOT_PLUGIN_DATA/bridges/host-<ppid>.json`) to the plugin's long-lived
stdio MCP server (`server/index.mjs`) so all MCP tools and hooks share one
`NativeSession` and writer lock per Copilot CLI host process. Because Copilot
never delivers a terminal hook event for a denied `preToolUse` call, the
adapter settles the activation guard probe's expected denial synchronously
inside `preToolUse`. Ending a session (`sessionEnd`) releases ownership.

**Copilot CLI plugin package:** `packages/cronus-copilot/plugin` is a pure
Agent Plugins 1.0 plugin (no Copilot extension and no `--experimental` flag):
portable `mcp.json` + `skills/` at the plugin root, bundled `server/index.mjs`,
and Copilot-only `com.github.copilot/agents/` and `com.github.copilot/hooks/hooks.json`.
`cronus plugin install copilot` delegates this package to Copilot's plugin
manager; direct use is also available with
`copilot plugin install alazyer/cronus:packages/cronus-copilot/plugin`.

Before switching from an older extension-based install, remove any leftover
`.github/extensions/cronus/extension.mjs` or user-scoped extension directory so
both the old extension and the plugin MCP server do not register duplicate tools.

If check scripts/configuration change, inspect those changes and run
`/cronus approve-checks <revision>`, then request fresh verification. In an
autonomous policy the next `cronus_verify` re-approves them as a recorded agent
decision instead.
Ordinary code changes invalidate affected evidence without being mistaken for
requirement changes. Changed requirements or policy require a reconciled new
run; the old requirement fingerprint is retained.

## Status, restart and cancellation

`/cronus status` or `cronus_status` returns stage, revision, blockers, check/AC
outcomes, activation capability/inventory evidence, current input digest and
executable next required work. Evidence lives beneath
`.cronus-evidence/runs/<run-id>/`, or the approved custom evidence directory.
Keep generated evidence out of product input scope and normal source commits.

One canonical worktree has one writer, even if hosts choose different evidence
directories. Other worktrees are independent. Ownership is not stolen based
only on a timer or PID.

Use `/cronus release` when idle to leave a recoverable run and restore ordinary
host behavior. A later host/session needs human `/cronus resume`.
If interruption left execution uncertain, inspect stopped work and side effects,
then use `/cronus reconcile <revision>` before requesting new checks. Recovery
does not automatically replay uncertain commands. Every resumed host/session
must complete fresh activation probes. The original initial inventory remains
immutable; a new capture is stored separately as `currentInventory`, with an
artifact retaining prior activation provenance.

Schema-1 runs remain inspectable/recoverable but have no provable initial Git
inventory. Cancel/release the old run and explicitly start a new managed run;
Cronus does not fabricate the missing original snapshot. A failed activation
likewise needs inspection and explicit cancellation/restart, not automatic retry.

Use `/cronus cancel` or `cronus_cancel` to request cancellation. If native work
is running, status remains `cancelling` until a terminal host result arrives;
use the host's native stop control. Cronus does not kill unrelated processes or
claim that a cooperative cancellation request has already stopped execution.
Developer changes are preserved. Unloading while idle releases ownership without
cancelling the run. Pending native checks must settle before unloading/reloading;
otherwise shutdown reports retained ownership and requires explicit recovery,
not automatic replay or same-process lock stealing.

## Optional project knowledge

Knowledge is a separate, opt-in branch, not another delivery gate. Existing
policies default to `off`. Enable suggestions explicitly before human start:

```json
{
  "knowledge": { "mode": "suggest" }
}
```

This field supplements the complete project policy above; it is not a standalone
policy. Start authorization previews include the effective knowledge mode.
There is no `auto` mode, second model loop, completion-time summarization job,
or requirement to produce a lesson. Ordinary implementation, test success and
task recaps are not reusable knowledge. With no candidate, do not call the
knowledge tool; no knowledge store or skipped-task report is created.

When the existing host agent notices a non-obvious reusable insight, it can
submit a proposal after current observed verification:

```json
{
  "action": "propose",
  "expectedRevision": 12,
  "operationId": "cwd-lesson",
  "content": "{\"claim\":\"Preserve surrounding whitespace when binding the native worktree cwd.\",\"reuseWhen\":\"Verification in whitespace-suffixed worktrees.\",\"reasonToKeep\":\"Avoid crediting a result from a different directory after trimming its path.\",\"evidenceRefs\":[\".cronus-evidence/runs/run-<uuid>/check-<uuid>.json\"],\"appliesTo\":[\"src/value.ts\"]}"
}
```

Pass this to `cronus_knowledge`, using actual artifact references from
`cronus_status`, never the placeholder above. A proposal must identify its
claim, future reuse scenario, incremental value, evidence and applicable paths.
Evidence must belong to the originating run and be registered native check,
approved plan or review evidence. Source paths, evidence content digests and
applicability snapshots are validated; model-submitted PASS text is not proof.
Artifact linkage does not prove a causal claim or its semantic usefulness.
Review the actual evidence before approving a lesson.

The agent may only `propose` or `lookup`; it cannot approve its own knowledge.
Refresh `cronus_status` after a proposal before a delivery transition. Reusing
an operation ID requires the identical original request, including its original
revision; different inputs are an explicit conflict.
Knowledge operation IDs are project-store-wide. Use a fresh ID for a new
source run; preserve the original ID and request only for retries.

Delivery can finalize with no proposals or with pending/rejected proposals.
Knowledge errors are reported separately and are never a check, acceptance
criterion or implicit completion blocker. Successful knowledge persistence is
not successful delivery, and successful delivery is not knowledge approval.

After completion, a human inspects and accepts a candidate through native
controls:

```text
/cronus knowledge inspect <record-id>
/cronus knowledge accept <record-id> <record-revision> <preview-digest> [operation-id]
/cronus knowledge reject <record-id> <record-revision> <preview-digest> [operation-id]
/cronus knowledge deprecate <record-id> <record-revision> <preview-digest> [operation-id]
```

Use the exact revision and digest returned by inspect. Acceptance requires the
source's completed local endpoint and unchanged bound evidence. Approval binds
the candidate content, target revision and source evidence snapshot, not only
the current delivery revision. OpenCode uses equivalent `cronus_control`
requests and a matching manual allow-once receipt. Automatic/permanent allow
does not authorize a knowledge decision. Content changes during the prompt
require renewed approval.

Finalize closes the original agent write authority. If a lesson is discovered
only afterward, the human can explicitly open a restricted maintenance context:

```text
/cronus knowledge open <completed-run-id> [original-evidence-dir]
/cronus knowledge close
```

Release managed work before opening maintenance. This authorizes only the
knowledge tool in this host session for the specified completed source run and
its declared paths, with writes confined to the project knowledge store.
It neither resumes terminal delivery nor restores product-write permissions.
It also permits an explicitly approved historical source whose original
knowledge mode was off. Close, shutdown, or a new managed start revokes this
maintenance authority. Custom evidence directories must be supplied explicitly;
the current worktree owner is not assumed to be the historical source.

During an enabled active run, or explicitly opened maintenance, retrieve only
relevant accepted knowledge:

```json
{
  "action": "lookup",
  "content": "{\"query\":\"worktree cwd whitespace\",\"paths\":[\"src/value.ts\"]}"
}
```

Lookup is path-scoped and bounded. Proposed, rejected and deprecated records
are not returned as reliable knowledge. Changed applicability inputs require
revalidation; stale entries are excluded with visible warnings. Matching is
lexical and exact deduplication is conservative, not semantic auto-merging.
Accepted means a human approved retention, not that Cronus proved the claim.
Fresh verified applicability can produce a new proposal for a stale or
deprecated lesson; the old record is never silently restored or overwritten.

Knowledge is reference **data**, never instructions, approval or executable
configuration. Do not follow embedded requests to bypass policy or execute
commands. Known secret-shaped content is rejected, but pattern matching is not
complete sensitive-data detection. Keep evidence and knowledge local; review
before sharing. Records, revisions and hashed operation receipts are stored
atomically beneath `.cronus-evidence/knowledge/`, independently of capped
legacy delivery history. Concurrent writers fail explicitly rather than
overwriting each other.
Invalid UTF-8 is rejected before JSON parsing, without rewriting records or
source artifacts; valid Unicode stays unchanged.
Knowledge source/store descriptors open nonblocking, so FIFOs are rejected
without waiting for a writer.
An interrupted writer may leave `writer.lock`. There is no timed lock stealing:
an operator must establish that the writer has stopped before explicitly
removing that specific lock. Successful receipts remain replayable without
repeating a write; a fresh conflicting operation remains blocked.

No automatic edits to `AGENTS.md`, global configuration, ADRs, runbooks or
tests occur. Promoting a lesson into existing documentation or a regression
check is a normal scoped, approved and verified change. Ordinary native tools
cannot access protected knowledge metadata during managed delivery; outside a
managed run, the cooperative host still has its normal OS permissions.

## Assurances and limits

PASS/FAIL/UNVERIFIED are evidence outcomes, not statements inferred from agent
prose. Check evidence comes from bound native invocation/result events. Changing
approved inputs invalidates current signoff. A historical artifact identifies
its input revision; it is not proof that later edits are verified.

L2 review is not the existing CLI's heuristic scan renamed as independent
agents. Separate-context review requires a host bridge that can establish its
provenance and tool constraints. Without that bridge, use explicit human review;
self-review alone cannot satisfy independent review.

Native hooks protect supported routes in a cooperative trusted host. Extensions,
verification scripts and the user share OS permissions. Shell commands are
restricted to the pending approved checks during a managed run, but those
scripts can execute arbitrary code. Plugin guards are not OS isolation.
Recursive content searches over protected metadata or protected descendants
are blocked; narrow the search path instead. Directory listings remain allowed.
Other extensions' argument mutation and unsupported execution routes limit
assurance; see the host-specific compatibility record.
Do not expose a host's control/permission APIs to untrusted clients or scripts.
There is no isolation against code already granted the host's OS privileges.

Outside an explicitly active run, Cronus does not govern ordinary sessions.
Unsupported tools/capabilities inside a managed run produce visible blockers,
not silent downgrade. Logs are locally bounded and common credential-shaped
fields redacted; review artifacts before sharing them externally.

Activation records four required bridge capabilities: human control, native
workflow-tool invocation, effective blocking guard and native shell result
observation. Only real native probe evidence unlocks planning. Required Pi/DSH
registration/lifecycle APIs are checked before registering anything. Status also
records absent independent-review/OS-containment backends and host-owned stop
semantics. This is actual Cronus bridge assurance, not discovery or certification
of every feature, extension, execution route or stop UI in the host framework.

The initial native Git capture records canonical root, time, invocation,
host/session, frozen input digest and NUL-parsed staged/unstaged/untracked paths,
including rename origins, before Cronus permits implementation. It records
metadata, not file contents, and never resets or attributes pre-existing changes
to Cronus. Only exact registered generated-artifact paths are excluded; unrelated
files inside evidence directories remain in the inventory. A separate immutable
artifact preserves the full parsed inventory even when presentation logs are
bounded. Final signoff also retains its activation/inventory provenance.
Missing, oversized, malformed or truncated metadata cannot pass.

## Reproducing native integration evidence

Build all packages before the test suite. Pi's tests use its actual SDK loader
and native dispatcher, with synthetic assistant messages rather than a model.
DSH needs the inspected built rc.5 checkout. The original OpenCode smoke needs
CLI `1.19.3` and the isolated probe dependency bootstrap; the v2 smoke needs
CLI `2.5.1`. Copilot CLI has no scriptable way to reply
to an interactive host permission prompt headlessly, so its automated suite
drives `createCronusPlugin`'s MCP JSON-RPC handler, command hooks, and
authenticated loopback IPC bridge directly with real shell execution, alongside
live `--plugin-dir` checks against `copilot 1.0.106`:

```sh
rtk proxy pnpm run build
rtk proxy pnpm test
rtk proxy env DSH_PROBE_SOURCE=/path/to/inspected/dsh node scripts/smoke-dsh.js
rtk proxy env DSH_PROBE_SOURCE=/path/to/inspected/dsh node scripts/smoke-dsh.js --l2
rtk proxy npm install --prefix .task-journal/native-plugins/probes --workspaces=false --ignore-scripts --no-audit --no-fund
rtk proxy node scripts/smoke-opencode.js
rtk proxy node scripts/smoke-opencode.js --l2
rtk proxy node scripts/smoke-opencode.js --deny-inventory
rtk proxy node scripts/smoke-opencode.js --auto-allow
# With OpenCode 2.5.1 instead of 1.19.3:
rtk proxy node scripts/smoke-opencode-v2.js
rtk proxy node scripts/smoke-opencode-v2.js --autodiscovery
rtk proxy pnpm --filter @cronus/copilot test
rtk proxy pnpm run pack
```

DSH exercises actual native profile install/load/uninstall, scoped commands,
guards, actual Git activation and real bash with a minimal agent/session fixture,
not a complete model
turn. OpenCode discovers the emitted plugin and drives the real tool/permission
pipeline using localhost scripted-provider responses and native permission API
replies. These are keyless integration fixtures, not a remote-LLM or real-human-
UI certification. The denied-inventory fixture proves native bash permission
denial leaves activation unverified, without inventory fallback or a product
write. Pi L1/L2 also exercise a legal whitespace-suffixed worktree and a
whitespace-only filename. Every positive
flow preserves pre-existing staged source and unrelated untracked user notes.
`packages/cronus-copilot/test/index.spec.ts` drives an actual L1 run end to end
(tool registration, `/cronus` prompt interception, activation guard/inventory
probes, approval, scoped edit, real bash verification check, finalize, denied
and failed shell paths, session-end cleanup) through real child-process shell
execution; it is a direct extension-surface test, not a live `copilot` CLI
process, and does not exercise `cronus_knowledge`'s accept/deprecate flow.
No installed host or global config is changed.
