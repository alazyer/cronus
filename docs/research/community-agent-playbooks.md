# Community agent playbooks and workflows: research findings

Research was done on 2026-12-07 from primary sources only (official docs, GitHub raw files, first-party READMEs). No private repository content was sent anywhere.

## 1. Summary

- **Vocabulary has converged on "Skill".** Devin is retiring "Playbooks" in favor of Skills, and Claude Code merged custom commands into skills. Cline, OpenHands, Kiro, Superpowers, Compound Engineering and BMAD all ship `SKILL.md` as the portable unit. All of them cite the open Agent Skills standard (https://agentskills.io/specification).
- **A second layer sits above skills: a chain or graph of steps with gates.** Examples are Superpowers' brainstorm→plan→execute→review chain, Spec-Kit's constitution→specify→…→converge, Compound Engineering's brainstorm→plan→work→compound loop, Kiro's Specs and Workflows, and Claude Code's dynamic workflows.
- **Invocation falls into four modes.** Explicit macro or slash command, description-based auto-routing, mandatory auto-trigger, and runtime-owned graph.
- **Most guardrails are prompt-level.** Superpowers' "Iron Law" skills are the clearest case. The runtime-enforced ones are Kiro workflow approval, Spec-Kit review gates, Claude Code's workflow plan approval, and Roo's tool-group restrictions.

## 2. Per-product findings

### 2.1 Cognition Devin: Playbooks, now moving to Skills

**Term:** "Playbook". It is described as "like a custom system prompt for a repeated task" (https://docs.devin.ai/product-guides/creating-playbooks).

**Deprecation:** Playbooks are becoming Skills. New accounts start with Skills and no Playbooks from October 24, 2026. Each playbook becomes a skill with the same instructions and the same scope, and `!macro` keeps working (https://docs.devin.ai/product-guides/using-playbooks, "Playbooks are moving to Skills").

**Anatomy (creating-playbooks, "Getting Started" and "Writing a Great Playbook"):**
- The sample's overview section is a `Playbook: <name>` title plus `## Overview`.
- `## What's Needed From User`: tokens, links and decisions Devin cannot get itself.
- `## Procedure`: one imperative step per line, each with an action verb.
  - It must include setup, the task, and delivery.
  - Steps should be mutually exclusive and collectively exhaustive.
  - Docs say procedures work "like if/else/loops/goto in code". They also warn that over-specifying "can reduce Devin's ability to problem-solve".
- `## Specifications`: postconditions, i.e. what must be true when done.
- `## Advice and Pointers`: corrections to the model's priors. Step-specific advice goes as nested bullets under that step.
- `## Forbidden Actions`.

**Catalog:**
- Three scopes: Organization, Enterprise, and System, the last "provided by Devin".
- The System playbook list is only shown as a screenshot, so its contents were not verified.
- The Skills page lists built-in System Skills examples: `implement`, `plan`, `triage`, `review` (https://docs.devin.ai/product-guides/skills).

**Invocation:**
- Pick a playbook in the UI, which shows a blue pill.
- Type a macro, `!name` (letters, digits, `_` and `-`, unique per org).
- After migration: `@skills:name` or `!macro`.
- Also usable from schedules, automations, Jira/Linear labels, Slack and the API (`playbook_id`).

**Skills frontmatter (skills page):**
- Fields: `name`, `description`, `argument-hint`, `triggers: ["user"]` (user-only, no auto-activation), `allowed-tools`, and `permissions: {deny: [...]}`.
- Arguments are substituted as `$ARGUMENTS` and `$1`.
- Skill locations: `.agents/skills/<name>/SKILL.md` is recommended, plus `.devin/`, `.github/`, `.claude/`, `.cursor/` and `.windsurf/` variants.

**Verification and guardrails:**
- The Specifications section is the self-check.
- Forbidden Actions are prompt-level only.
- Versioned history with revert.
- Iterate by running 2+ parallel sessions with the same playbook.
- Devin proposes skill creation or updates after sessions, with a "Create PR" button.

**Limitations stated in the docs:**
- "today require skill to write… trial and error."
- Project-wide conventions belong in Skills, not Playbooks.

### 2.2 obra/superpowers: skills as a mandatory methodology

**Term:** "Skills", described as "a complete software development methodology… built on composable skills" (https://github.com/obra/superpowers README, "How it works").

**Catalog (README "What's Inside"):**
- Testing: `test-driven-development`.
- Debugging: `systematic-debugging`, `verification-before-completion`, `diagnosing-superpowers`.
- Collaboration:
  - `brainstorming`
  - `writing-plans`
  - `executing-plans`
  - `dispatching-parallel-agents`
  - `requesting-code-review`
  - `receiving-code-review`
  - `using-git-worktrees`
  - `finishing-a-development-branch`
  - `subagent-driven-development`
- Meta: `writing-skills`, `using-superpowers`.

**Basic workflow (README "The Basic Workflow"):**
1. brainstorming
2. using-git-worktrees
3. writing-plans (2–5 minute tasks, with exact paths, complete code and verification steps)
4. subagent-driven-development or executing-plans
5. test-driven-development
6. requesting-code-review (critical issues block progress)
7. finishing-a-development-branch (merge, PR, keep or discard)

**Invocation:** auto-routing made mandatory.
- `skills/using-superpowers/SKILL.md` says "If you think there is even a 1% chance a skill might apply… YOU MUST invoke the skill", before any response, including clarifying questions.
- It has a "Red Flags" rationalization table.
- Process skills take priority over implementation skills.
- User instructions (CLAUDE.md, AGENTS.md) override skills.
- The README says: "Mandatory workflows, not suggestions."

**Anatomy:**
- `skills/<name>/SKILL.md`, with `name` and a `description` that begins "Use when…".
- `writing-skills` says the description must never summarize the workflow, because "an agent that reads a workflow summary follows it instead of reading the skill".
- Typical body sections are Overview, Iron Law, Gate Function or phases, Red Flags, and a Rationalization table. Flowcharts are in graphviz.
- Supporting files: `references/`, `scripts/`, and prompt files such as `implementer-prompt.md`.

**Guardrails:**
- Iron Laws:
  - `NO COMPLETION CLAIMS WITHOUT FRESH VERIFICATION EVIDENCE`
  - `NO FIXES WITHOUT ROOT CAUSE INVESTIGATION FIRST`
  - `NO SKILL WITHOUT A FAILING TEST FIRST`
- `verification-before-completion` has a 5-step gate: identify, run, read, verify, claim. A claim/requires/not-sufficient table includes "Agent said success → check VCS diff".
- `systematic-debugging` has 4 phases and a stop rule: after 3 failed fixes, stop and question the architecture with the human.
- `subagent-driven-development`:
  - Fresh subagent per task, a task review for spec then quality, and a whole-branch review at the end.
  - A ledger at `<workspace>/progress.md` for crash and compaction recovery.
  - The agent makes recorded "Rulings" instead of pausing.
  - Only four things stop it: an irreversible or destructive operation, a security-sensitive action, an external side effect (merge, push, publish), and a plan so broken every path is a guess.
- Skills are themselves tested: `writing-skills` applies TDD with pressure scenarios on subagents, run through an eval harness (`superpowers-evals`).

**Limitations in the sources:**
- The README's "When Something Goes Wrong" section admits skills can misfire or stay silent, and ships a `diagnosing-superpowers` skill.
- Hermes has no post-compaction hook, so a long session can lose the bootstrap.
- The maintainers "don't generally accept contributions of new skills".

### 2.3 github/spec-kit: spec-driven development with a process toolkit

**Terms:** "Process", "agentic process", slash commands exposed as agent skills, plus separate extensions, presets, workflows and bundles (https://github.com/github/spec-kit README "Choose your process" and "Capabilities").

**Catalog:**
- **Core SDD** (https://github.github.io/spec-kit/reference/agentic-sdd.html): `constitution → specify → clarify → plan → checklist → tasks → analyze → implement → converge`.
  - Only `specify` is strictly required before `plan`.
  - clarify, analyze and checklist are optional quality gates.
- **Bug fixing extension:** `bug-assess`, `bug-fix`, `bug-test`. The verdict is `verified`, `partial` or `failed`; only `verified` counts. Artifacts go in `.specify/bugs/<slug>/`.
- **Idea assessment extension:** `assess-intake`, `-research`, `-define`, `-shape`, `-decide`. The decision is `go`, `needs-clarification` or `kill`, recorded in `.specify/assessments/<slug>/`.
- **Bundled YAML workflows** (https://github.github.io/spec-kit/workflows/overview.html): `speckit`, `bugfix`, `assess`.

**Anatomy:**
- Artifacts: `spec.md`, `plan.md`, and `tasks.md`.
- `tasks.md` phases: Setup, Foundational, then one phase per user story, then Polish, with parallel markers.
- `specify` covers what and why; `plan` covers the tech stack.
- Workflow YAML supports command, prompt and shell steps, control flow and review gates. Overlays customize an installed workflow without forking it.

**Invocation:**
- Manual and sequential: `/speckit.*`, `/speckit-*` or `$speckit-*` depending on the agent.
- Run "one at a time, reviewing each result before continuing."
- Or use `specify workflow run <id>`, which is resumable, with run IDs and persisted state.

**Guardrails:**
- Constitution as a standing gate.
- `analyze` is read-only.
- `checklist` is "unit tests for your requirements", and `[x]` means reviewer approval, not completed work. `implement` may not self-approve and asks before proceeding if items are unchecked.
- `converge` is append-only (it can only add tasks to `tasks.md`) and loops with `implement` until it reports `Converged`.
- Workflow review gates are `review-spec` and `review-plan` (and `review-assessment` for bugfix). They are satisfied by verdict inputs such as `speckit_review_spec_verdict=approve`, or pause until you resume.

**Limitations in the docs:**
- Large features should be implemented in scoped stages "to avoid overwhelming the agent's context".
- Catalog listings are not audits. Maintainers check "form and completeness, not workflow code."
- A side effect interrupted before its checkpoint "may still repeat" on resume.

### 2.4 EveryInc/compound-engineering-plugin: Plan → Work → Review → Compound

**Terms:** "Skills" arranged as "the loop" (https://github.com/EveryInc/compound-engineering-plugin README; https://github.com/EveryInc/compound-engineering-plugin/blob/main/docs/guides/README.md).

**Catalog:** 39 skills in groups.
- **Core loop:** `ce-brainstorm → ce-plan → ce-work → ce-compound`, with an optional `ce-ideate` first.
- **Around the loop:** `ce-strategy`, `ce-product-pulse`, `ce-sweep`, `ce-retro`, `ce-compound-refresh`.
- **On demand:** `ce-bakeoff`, `ce-pov`, `ce-explain`, `ce-prototype`, `ce-debug`, `ce-code-review`, `ce-doc-review`, `ce-simplify-code`, `ce-optimize`, `ce-retune`.
- **Git workflow:** `ce-commit`, `ce-commit-push-pr`, `ce-babysit-pr`, `ce-worktree`, and others.
- **Autonomous:** `lfg` (hands-off through an open PR) and `afg` (scheduled).
- **Testing and design:** `ce-test-browser`, `ce-test-xcode`, `ce-polish`, `ce-dogfood`.
- **Collaboration:** `ce-proof`, `ce-handoff`, `ce-promote`.
- **Utilities:** `ce-help`, `ce-setup`, `ce-noslop`, `wtf`, `ce-retune`, `ce-riffrec-feedback-analysis`.

**Philosophy:** "80% is in planning and review, 20% is in execution." Each iteration should make the next easier. The docs say the `SKILL.md` in each skill's folder is authoritative; those files were not read.

**Anatomy and mechanisms:**
- One plan artifact grows from requirements-only to implementation-ready in `docs/plans/`.
- Plan units have U-IDs and test scenarios, and `ce-plan` has an automatic confidence check.
- Learnings go in `docs/solutions/`, which `ce-plan` reads as grounding.
- `ce-compound` writes only if the lesson is non-obvious, durable and material (the "counterfactual" test).
- Cheapest form first: one-owner-one-way (reported, not written) → test or lint rule → rule in `CODING_STANDARDS.md` → learning doc. A lint rule is kept only if it passes on the current tree and fails on the defect in a throwaway copy.
- If a lesson recurs, the learning is promoted to a stronger form and the learning is cut down or deleted.
- Optional "Compound Packs": cross-repo rule folders.
- Config lives in `.compound-engineering/config.yaml`, with a `docs_root` setting.

**Invocation:** explicit slash or `$skill-name`, or model routing. A few skills are manual-only (`ce-help`, `ce-polish`, `wtf`). `/ce-help` recommends the next step but "starts nothing".

**Guardrails:**
- `ce-work` simplifies and reviews its own diff before the PR.
- `ce-code-review` uses confidence-gated findings and personas.
- `lfg` does not merge unless you grant it. It uses a bounded CI repair loop, which can finish "with leftovers".
- `afg` runs within saved tolerances and a shared token budget.

**Limitations in the docs:** Devin CLI maps some Claude `allowed-tools` names incorrectly (for example `Bash`), so some actions prompt for permission instead (`docs/specs/devin.md`, per README).

### 2.5 Cline and Roo Code

**Cline.** The product has changed; verify before relying on older descriptions.
- Current docs have Rules, Skills, Plan & Act, slash commands and Agent Teams.
- The `.clinerules/workflows` feature does not appear in current docs. `docs.cline.bot/customization/workflows` redirects to Rules, and the `llms.txt` index has no workflows page (treated as not verified in current docs; inference: skills replaced it).
- **Rules** (always on): `.clinerules/` or `.cline/rules/`, plus `AGENTS.md`. They can be conditional by file scope, via YAML frontmatter. Docs warn that rules consume context tokens.
- **Skills**: `.cline/skills/<name>/SKILL.md`, with `name` and a `description` of at most 1024 characters. Loading is progressive: about 100 tokens of metadata, under 5k tokens of body when triggered, and resources on demand. You can force one with a slash command such as `/aws-deploy`. (https://docs.cline.bot/customization/skills.md)
- **Built-in slash commands:** `/newtask`, `/smol`, `/newrule`, `/deep-planning`, `/reportbug`. `/deep-planning` is a 4-step procedure: silent investigation, discussion, plan creation (`implementation_plan.md`), then task creation (https://docs.cline.bot/core-workflows/using-commands.md).
- **Deprecations page:** "Focus Chain" (todo list) was removed because it gave no extra benefit over the current harness. `.clineignore` is being removed because it "was never designed to prevent access" and gave "a false sense of security" (https://docs.cline.bot/resources/deprecations.md).

**Roo Code.**
- The README says: "The Roo Code Extension was shut down on May 15th." It points to the ZooCode fork or Cline (https://github.com/RooCodeInc/Roo-Code README, Disclaimer). It does not state the year. The docs below still describe the product.
- **Modes** are specialized personas (https://roocodeinc.github.io/Roo-Code/features/custom-modes/). Fields: `slug`, `name`, `description`, `roleDefinition`, `groups` (tool and file permissions), `whenToUse`, `customInstructions`.
- `whenToUse` is what the Orchestrator reads to pick modes automatically.
- **Built-in modes:** Code, Ask (read-only), Architect (edit limited to markdown), Debug, and Orchestrator (aka Boomerang). Switching is by dropdown, slash (`/architect`, `/ask`, `/debug`, `/code`, `/orchestrator`), shortcut, or an accepted suggestion (https://roocodeinc.github.io/Roo-Code/basic-usage/using-modes/).
- **Boomerang/Orchestrator** (https://roocodeinc.github.io/Roo-Code/features/boomerang-tasks/):
  - Delegates via `new_task` to subtasks with isolated context. Information goes down only through the instructions and comes back only as the completion summary.
  - By default the user approves each subtask's creation and completion.
  - Orchestrator is deliberately unable to read files, edit or run commands, to avoid "context poisoning".

### 2.6 Other first-party systems verified

**Kiro (AWS).**
- **Specs** (https://kiro.dev/docs/specs/): three files per spec, `requirements.md` (or `bugfix.md`), `design.md`, `tasks.md`, in a three-phase flow.
- Variants: Feature Specs (requirements-first or design-first), Bugfix Specs, and Quick Spec, which "runs all three phases automatically without approval gates".
- Requirements use EARS: `WHEN [event] THE SYSTEM SHALL [behavior]` (https://kiro.dev/docs/specs/feature-specs/). A "Correctness" feature does property-based testing (IDE only).
- **Workflows** (https://kiro.dev/docs/workflows/): declarative graphs of agent steps, loops, parallel branches and waits.
  - Each step runs in a fresh session. Steps receive earlier results only through explicit handoffs, so a reviewer does not inherit the coder's reasoning.
  - Recipes are JSON or YAML. Built-in recipes are `investigate`, `feature-pipeline` and `publish-pr`.
  - The plan is shown for approval before any step runs; "Nothing runs until you answer."
  - Loops have a safety cap, and runs are checkpointed at node boundaries.
  - A "Use workflows" setting offers three levels: Only when asked / Only for large tasks / As much as possible.
  - Documented cost: more tokens than a single session.

**Claude Code (Anthropic).**
- **Skills** (https://code.claude.com/docs/en/skills): custom commands merged into skills.
  - `disable-model-invocation: true` stops auto-invocation.
  - Other extensions include subagent execution and dynamic context injection.
  - Bundled skills include `/code-review`, `/debug`, `/batch`, `/loop`, `/run`, `/verify`, `/run-skill-generator`.
  - If a skill named `verify` or `simplify` exists, Claude is instructed to run it before each commit.
  - `/verify` records its own recipe at `.claude/skills/verify/SKILL.md`.
- **Dynamic workflows** (https://code.claude.com/docs/en/workflows.md): a JS script orchestrating subagents. The docs' distinction: "who holds the plan" (Claude vs the script). The built-in `/deep-research` workflow votes on and cross-checks claims. Unverifiable claims are listed as unverified, not refuted. A run is saveable as a command.

**OpenHands** (https://docs.openhands.dev/overview/skills).
- Skills are `.agents/skills/<name>/SKILL.md`, with progressive disclosure. `AGENTS.md` is always loaded, and skills load on demand.
- Two deterministic activation paths beyond model choice: `triggers` (keyword or command match) and `paths` (injected when a matching file is touched).
- A community registry exists at github.com/OpenHands/extensions.
- Legacy `.openhands/microagents/` is still supported.
- Docs state that skills "do not grant permissions or install dependencies".

**BMAD-METHOD v7** (https://github.com/bmad-code-org/BMAD-METHOD README).
- Agents plus workflows on the Agent Skills format. A front-door `bmad` agent coordinates.
- Two lanes: a Fast Lane (small changes go straight to build and verify) and Full Depth (clarify, plan and design, slice, then build and verify).
- Overrides live in `_bmad/custom/`.
- Optional modules include Test Architect (TEA) and BMad Loop (a deterministic orchestrator with a TUI for unattended epic builds).

## 3. Cross-tool taxonomy patterns

| Pattern | Examples |
|---|---|
| **Unit = Markdown + frontmatter (`SKILL.md`)** | Devin Skills, Superpowers, CE, Cline, OpenHands, Claude Code, BMAD |
| **Description is the routing key** (starts "Use when…") | Superpowers `writing-skills`; Cline's 1024-char description; OpenHands |
| **Section anatomy for procedures** | Devin: Procedure / Specifications / Advice / Forbidden / Required-from-user. Superpowers: Iron Law, Gate, Red Flags, Rationalizations. Spec-Kit: spec/plan/tasks. Kiro: requirements/design/tasks |
| **Stage chain** | Superpowers (7 steps), Spec-Kit (9 commands), CE loop, Kiro 3-phase, BMAD lanes |
| **Four invocation modes** | (a) Explicit: Devin `!macro`, Spec-Kit `/speckit.*`, Cline `/skill`. (b) Description auto-routing: Cline, OpenHands, Claude Code. (c) Mandatory auto-trigger: Superpowers. (d) Runtime-owned graph: Kiro Workflows, Claude dynamic workflows, Spec-Kit workflow YAML |
| **Deterministic triggers** | Devin `triggers: ["user"]`; OpenHands `triggers`/`paths`; Cline conditional rules; Claude `disable-model-invocation` |
| **Human gates** | Spec-Kit `review-spec`/`review-plan` verdicts; Kiro plan approval; Roo subtask approval; Superpowers design approval and only 4 stop conditions |
| **Fresh-context review** | Superpowers task and final reviewers; Kiro steps; Roo subtasks; Claude workflow verifiers |
| **Evidence-based completion** | Superpowers verification gate; Spec-Kit `bug-test` verdict and `converge`; Kiro loop evidence; Claude `/verify` |
| **Read-only/append-only guard commands** | Spec-Kit `analyze` and `converge`; Roo Ask/Architect tool groups |
| **Learning capture** | CE `ce-compound` → `docs/solutions/`; Devin suggests skills from sessions; Claude `/verify` records a recipe; Superpowers `writing-skills` |
| **Scope tiers** | Devin Org/Enterprise/System; Cline workspace/global; OpenHands project/user/public |

**Relevance to Cronus.** Seen across these tools: gates owned by the runtime (Kiro, Spec-Kit, Claude workflows) are explicit and resumable, while prompt-only gates (Superpowers) rely on rationalization tables to hold up. Devin's five-part procedure anatomy and Superpowers' "description says when, not what" rule are the most concrete, reusable authoring conventions.

## 4. Gaps and unverifiable items

- **Devin System playbook catalog:** only a screenshot in the docs, so no built-in list was verified. `implement`, `plan`, `triage` and `review` are named only as System Skills.
- **Cline `.clinerules/workflows`:** not in current docs (redirects to Rules). The older workflow slash-command design could not be verified; the "skills replaced it" explanation is an inference.
- **Roo Code:** the shutdown year is not stated in the README. Docs still describe the product, so its status may be stale.
- **EveryInc:** per-skill `SKILL.md` bodies (including `ce-plan` and `ce-work`) were not read. Only the README, the guides index and the `ce-compound` guide were.
- **Superpowers:** read `using-superpowers`, `verification-before-completion`, `writing-skills`, `systematic-debugging`, and parts of `brainstorming` and `subagent-driven-development` (both long, both truncated). `test-driven-development`, `writing-plans`, `executing-plans` and the code-review skills were taken from the README only.
- **Spec-Kit:** command templates and `spec-driven.md` were not read.
- **Kiro:** the workflows overview page was truncated after about 18.5k characters. Authoring and patterns pages (nav only) were not read, and `feature-pipeline` internals are unverified. Steering and Hooks were not covered.
- **Claude Code:** the frontmatter reference and "Control who invokes a skill" sections were not read in full.
- **Tooling limits:** `curl` and `gh api` calls were blocked or pointed at Enterprise Server, so directory listings of skill and template folders were not available. Catalogs rely on the READMEs and docs index pages.
- **Factory droids:** not verified from a primary source.
- **Failure modes** are mostly vendor self-reported. Independent failure analyses were not searched for.

## 5. Primary source index

- https://docs.devin.ai/product-guides/creating-playbooks
- https://docs.devin.ai/product-guides/using-playbooks
- https://docs.devin.ai/product-guides/skills
- https://github.com/obra/superpowers (README; `skills/using-superpowers`, `verification-before-completion`, `writing-skills`, `systematic-debugging`, `brainstorming`, `subagent-driven-development`, each `/SKILL.md`)
- https://github.com/github/spec-kit
- https://github.github.io/spec-kit/reference/agentic-sdd.html
- https://github.github.io/spec-kit/workflows/overview.html
- https://github.com/EveryInc/compound-engineering-plugin (README; `docs/guides/README.md`; `docs/guides/ce-compound.md`)
- https://docs.cline.bot/customization/cline-rules.md
- https://docs.cline.bot/customization/skills.md
- https://docs.cline.bot/core-workflows/using-commands.md
- https://docs.cline.bot/resources/deprecations.md
- https://docs.cline.bot/llms.txt
- https://roocodeinc.github.io/Roo-Code/features/custom-modes/
- https://roocodeinc.github.io/Roo-Code/basic-usage/using-modes/
- https://roocodeinc.github.io/Roo-Code/features/boomerang-tasks/
- https://github.com/RooCodeInc/Roo-Code (README)
- https://kiro.dev/docs/specs/
- https://kiro.dev/docs/specs/feature-specs/
- https://kiro.dev/docs/workflows/
- https://code.claude.com/docs/en/skills
- https://code.claude.com/docs/en/workflows.md
- https://docs.openhands.dev/overview/skills
- https://github.com/bmad-code-org/BMAD-METHOD (README)
