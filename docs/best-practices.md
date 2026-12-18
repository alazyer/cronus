# Cronus Best Practices: Copilot CLI, OpenCode, and Pi

Practical guide for running Cronus alongside **GitHub Copilot CLI**, **OpenCode**, and **Pi**.

For installation flags and policy schemas see [`docs/native-plugins.md`](native-plugins.md); for exact tested host versions see [`docs/host-compatibility.md`](host-compatibility.md); for the full skill catalog see [`docs/skills.md`](skills.md).

---

## 1. Mental Model: Let Each Layer Own Its Job

| Layer | Owns | Does NOT own |
| --- | --- | --- |
| **Host harness** (Copilot CLI / OpenCode / Pi) | Model selection, credentials, conversation loop, native `edit` / `bash` tools | Delivery signoff, stale-evidence invalidation, cross-host policy enforcement |
| **Skills** (`@cronus/skills`) | How to clarify requirements, diagnose bugs, run TDD, review diffs, harden repos | Hard permissions or completion authority |
| **Cronus kernel** (`cronus.native.json` + native plugin) | Frozen `SPEC.md` baseline, write `scope`, `checkInputs`, real shell verification evidence, durable run state | Model reasoning, OS sandboxing, remote push / PR / CI / deployment |

**Rule of thumb:** Skip managed `/cronus` runs for trivial one-line typos or throwaway exploration. Use Cronus when a change touches public behavior, contracts, tests, security boundaries, or needs auditable local L1/L2 proof.

---

## 2. Recommended End-to-End Rhythm

Invest human attention at the **two highest-leverage points** — before editing starts (understanding) and before finishing (evidence & review) — instead of micromanaging the middle.

1. **Clarify before freezing requirements (pick at most one skill):**
   - Open design forks or fuzzy goals → `grilling` (multi-round Q&A ending with an in-your-own-words confirmation).
   - Requirements already stated, want a fast comprehension check → `/in-your-own-words` (one-shot code-grounded restatement of scope, non-goals, assumptions, and acceptance checks).
   - Hard bug or performance regression → `diagnosing-bugs` (tight pass/fail repro loop before editing).
   - Starting from a rough product brief → `cronus prd context <brief.md>` → write `.cronus-evidence/prd-candidate.json` → `cronus prd draft <brief.md>`, then human edits and promotes to `SPEC.md`.
2. **Freeze `SPEC.md` and `cronus.native.json`:**
   - Start from [`templates/SPEC.md`](../templates/SPEC.md). Lock observable behavior, invariants, testing seams, non-goals, and falsifiable ACs.
   - Run `cronus setup validate` (or use `cronus-setup`). Always trust the CLI exit status over model self-checks.
3. **Start managed run & plan:**
   - Human starts L1 (local verification) or L2 (verification + requirement/correctness/security reviews).
   - Agent completes the live activation probes reported by `cronus_status`, then submits a concrete file-level `cronus_plan`.
4. **Implement & verify cleanly:**
   - Use `tdd` for behavioral vertical slices where a clean public seam exists.
   - Finish all edits, call `cronus_implemented`, then `cronus_verify`.
   - Execute each queued check command verbatim in foreground native `bash` at the worktree root.
   - Do not sneak in "one tiny cleanup edit" after checks pass — any input digest change invalidates verification.
5. **Finalize & optional hardening:**
   - L1: call `cronus_finalize` → `local_verified`.
   - L2: complete `requirement`, `correctness`, and `security` reviews → `cronus_finalize` → `review_completed`.
   - For high-risk diffs, run `/blast-radius` or `code-review`. If agents repeat the same repo mistake across tasks, run `/correct` in a separate hardening pass.

---

## 3. Host-Specific Best Practices

### GitHub Copilot CLI (`1.0.106`)

- **Install once at user scope:**
  ```bash
  cronus plugin install copilot --apply
  cronus plugin doctor copilot
  ```
- **Core skills are bundled automatically:** `cronus` and `cronus-setup` ship inside the Agent Plugin bundle (`plugin/skills`). Avoid installing duplicate copies of core skills into personal skill directories.
- **Human-only `/cronus` channel:** `/cronus start|approve|approve-checks|review|resume|release|cancel` is enforced via `userPromptSubmitted` hooks. Type `/cronus ...` directly in chat — never ask the model to run `/cronus` commands on your behalf.
- **Foreground checks only:** Run queued verification commands synchronously at the worktree root. Detached or background shell runs do not produce verifiable completion evidence.
- **Leverage bundled subagents for isolation:** Use the bundled `cronus-verifier` and `cronus-reviewer` agents when you want isolated verification output or independent-context L2 reviews.

### OpenCode (`1.19.3` & `2.5.1`)

- **Install plugin per project + install skills explicitly:**
  ```bash
  cronus plugin install opencode --project /path/to/repo --apply
  cronus plugin doctor opencode --project /path/to/repo
  cronus skills install cronus cronus-setup grilling in-your-own-words tdd --host opencode
  ```
  *(OpenCode plugins do not bundle core skills. If the CLI version cannot be probed, pass `--host-version 2.5.1` or `1.19.3` explicitly.)*
- **Always use "allow once" on `cronus_control`:** OpenCode authorizes human control transitions through native permission prompts rather than slash-command provenance. Always choose **manual allow-once** — never select permanent/automatic allow, which weakens the human boundary and is rejected by Cronus.
- **OpenCode `2.5.1` constraints:** Keep the session on a local workspace and do not enable Code Mode during managed runs (Code Mode is rejected inside managed delivery).
- **Use the native `bash` tool for verification:** Let the model execute queued checks through the native `bash` tool so `shell.env` cwd and numeric exit metadata correlate cleanly; user-shell shortcuts do not satisfy check evidence.

### Pi (`1.5.1`)

- **Install plugin per project (or explicit user dir) + install skills explicitly:**
  ```bash
  cronus plugin install pi --project /path/to/repo --apply
  cronus plugin doctor pi --project /path/to/repo
  cronus skills install cronus cronus-setup grilling in-your-own-words tdd --host pi
  ```
  *(User-level install requires both `--scope user` and an explicit existing `--config-dir`.)*
- **Launch Pi from the Git worktree root:** Pi's stock `bash` tool resolves from tool context `ctx.cwd` with no separate `cwd` argument. Starting Pi inside a nested subdirectory causes worktree-root mismatches on verification commands.
- **Keep check commands fast and concise:** Pi `bash` timeouts are measured in seconds and numeric exit codes come from `structuredContent.exit_code`. Prefer targeted test selectors over noisy full-repo runs so commands do not time out or truncate evidence.
- **Use native `/cronus` slash commands directly:** Just like Copilot CLI, humans control run lifecycle directly via `/cronus start L1|L2`, `/cronus approve <rev>`, `/cronus review ...`, `/cronus resume`, and `/cronus cancel`.

---

## 4. Designing Strong `cronus.native.json` Policies

A Cronus gate is only as strong as the policy you feed it.

### Choose `autonomous` vs `gated` Intentionally

| Mode | Configuration | Best for | Trade-off |
| --- | --- | --- | --- |
| **`autonomous`** | `"delivery": { "mode": "autonomous" }` | Day-to-day feature/bugfix work **after** you froze a clear `SPEC.md` (via `grilling` or `/in-your-own-words`). | Plan self-approves and check-input updates re-approve automatically (still recorded in the decision ledger). Human focuses on upfront spec + final verify/review. |
| **`gated`** *(default)* | omit `delivery` or `"mode": "gated"` | High-risk refactors, unfamiliar repos, security-sensitive paths, or when reviewing check-script edits strictly. | Requires explicit human `/cronus approve <rev>` and `/cronus approve-checks <rev>` before advancing. |

### Policy Hygiene Checklist

- **Narrow `scope`:** List only the files and directories this task actually needs to touch. Never scope the whole worktree.
- **Honest `checkInputs`:** Include `package.json`, lockfiles, test configs (`vitest.config.ts`, `tsconfig.json`), and test directories. If tests or scripts change, Cronus knows the executable check surface changed.
- **Explicit `protectedPaths`:** Add repo-specific sensitive directories (e.g. `secrets`, `.github/workflows`, production deployment manifests) on top of built-in secret/credential protection.
- **Falsifiable checks & 1:N `criteria[].checkIds`:** Every acceptance criterion should map to at least one check that **would fail** if that behavior regressed. Combine fast unit/integration checks with `typecheck` rather than relying on a bare `echo ok` or build-only check.
- **Use minimal enforcement options when they match the task:**
  - `"readOnly": true` — investigations, forensics, or read-only audits (blocks native file writes).
  - `"requiredPlanSections": ["Problem", "Changes", "Verification"]` — enforces non-empty `##` headings in `cronus_plan`.
  - `"maxVerifyFailures": 2` — stops blind retry churn and forces stepping back to re-plan after consecutive failed verify waves.

---

## 5. Pairing Skills Without Bloating Context

Install only the optional skills your workflow uses. Four optional skills (`in-your-own-words`, `blast-radius`, `correct`, `create-verification-skill`) set `disable-model-invocation: true`, adding **zero ambient prompt tokens** until you invoke them explicitly.

| Situation | Recommended Skill | Suggested Cronus Setup |
| --- | --- | --- |
| Ambiguous feature with design forks | `grilling` → freeze `SPEC.md` | `L1` or `L2`, `autonomous` |
| Clear task, want quick alignment check | `/in-your-own-words` | `L1`, `autonomous` |
| Tricky bug / flaky test / perf issue | `diagnosing-bugs` → `tdd` | `L1`, `maxVerifyFailures: 2` |
| Read-only audit or root-cause analysis | `diagnosing-bugs` | `L1`, `readOnly: true` |
| High-risk refactor or security boundary | `grilling` → `tdd` → `/blast-radius` | `L2`, `gated` |
| Repo lacks real E2E / CLI check scripts | `/create-verification-skill` | Wire generated check into `checks[]` |
| Agents keep repeating the same mistake | `/correct` (separate pass) | Dedicated cleanup run |

---

## 6. Common Pitfalls & Quick Recovery

- **Model claims tests passed without running queued checks:** Cronus ignores model text. Let the model call `cronus_verify` and execute every exact command returned in native foreground `bash`.
- **Verification invalidated right before finalize:** Editing any file in `scope` or `checkInputs` changes the input digest. Re-run `cronus_implemented` → `cronus_verify` so fresh evidence binds to the final bytes.
- **Blocked on `checkInputs` change in `gated` mode:** Inspect the diff on test/config files first, then issue `/cronus approve-checks <rev>` (or matching OpenCode allow-once) before re-running `cronus_verify`.
- **Session crashed or disconnected mid-run:** Restart the host at the same worktree root, inspect `/cronus status`, then run `/cronus resume` (or `/cronus release` / `/cronus cancel` to cleanly close an abandoned run).
- **Over-interpreting `local_verified` / `review_completed`:** Cronus proves that your selected local checks (and L2 reviews) passed against the exact current files. It is not an OS sandbox, not a hosted CI result, and does not commit, push, open a PR, or deploy.
