# Cursor pstack: what a "playbook" is and how to use it

Researched 2026-12-07 from public first-party sources only. No convention for research notes exists in this repo (`docs/` holds `adr/`, `designs/`, `plans/`, and two top-level notes), so this lives in a new `docs/research/`.

## Answer

- **pstack** is a plugin in Cursor's public `cursor/plugins` repo, authored by Lauren Tan (GitHub `poteto`). It is a bundle of skills (`SKILL.md` files), principles, and subagents for rigorous, lower-slop AI engineering. MIT licensed.
- A **playbook** is a markdown file of ordered steps for one task type. It lives under `skills/poteto-mode/playbooks/<title>.md`. It is not a separate command. The `/poteto-mode` skill reads your request, matches it to one playbook, and copies that playbook's steps verbatim into the agent's todo list. 22 playbooks ship.
- **Use it** by running `/poteto-mode <task>`. You do not invoke playbooks directly.

## Sources

Citations are to the `main` branch of `github.com/cursor/plugins`. Line numbers were not available from the raw fetch, so citations name the file and section. The latest commit touching `pstack/README.md` when fetched was `aa9d1dfec8a1e0a24e6cd71fb4f85d8ce66e75cb` (2026-12-04, pstack 0.15.51). The README may have changed since.

- [S1] `cursor/plugins:pstack/README.md`, sections "install", "get started", "usage", "examples", "not shipped here", "make it yours". https://github.com/cursor/plugins/blob/main/pstack/README.md
- [S2] `cursor/plugins:pstack/skills/poteto-mode/SKILL.md`, sections "Non-negotiables", "Autonomy", "Subagents", "Playbooks". https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/SKILL.md
- [S3] `cursor/plugins:pstack/skills/poteto-mode/playbooks/investigation.md`. https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/playbooks/investigation.md
- [S4] `cursor/plugins:pstack/skills/poteto-mode/playbooks/bug-fix.md`. https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/playbooks/bug-fix.md

## Disambiguation

"pstack" is an ambiguous name. Many GitHub forks and ports exist, for example `backnotprop/pstack`, `michael-denyer/pstack-claude`, `ericlitman/open-pstack` ("tracking Cursor pstack upstream"), `painhardcore/pstack`, `adjohn/pstack`, and `l246804/dsh-pstack`. These describe themselves as ports of `cursor/plugins` (seen only in GitHub search-result descriptions). They are third-party and were not used as evidence. The first-party source is `cursor/plugins/pstack` [S1]. There is also an unrelated Unix `pstack` debugging utility; it is not this.

## What a playbook is

- The README says `/poteto-mode` "reads your request, picks from a set of playbooks, and runs the other skills as the steps need them" [S1 "usage"].
- Its behavior when invoked [S1 "usage"]:
  1. Match the task to a playbook and open a todo list whose first items are the playbook's steps, copied in verbatim.
  2. Route to other skills as the steps fire.
  3. Write unslopped replies framed for the consumer and maintainer.
- `SKILL.md` instructs: "Match the task to a playbook and open its steps at `playbooks/<title>.md`, with the title in kebab case. Copy its steps into the todolist tool first." A large, cross-cutting, or unattended task, or one no playbook fits, goes to the `figure-it-out` skill [S2 "Playbooks"]. The README describes `/figure-it-out` as designing "a rigorous, auditable playbook for the task" [S1 "all skills"].
- Anatomy, from two examples:
  - Investigation [S3] is read-only. Its steps are trace the code (route through `why` for motivation questions), then produce Overview / Key Concepts / How It Works / Where Things Live / Gotchas (or a recommendation with a tradeoffs table), then apply `unslop`. It produces no PR.
  - Bug fix [S4] has six steps. Reproduce yourself on the real surface. Binary-search the cause with runtime evidence. Plan the fix (`architect` if it crosses a function boundary), delegating to a subagent. Verify on the same surface. Stage commits so the failing repro lands before the fix. Run "Opening a PR". The reply must paste failing-then-passing repro output.
  - Each playbook ends with a "Reply:" spec saying what the final answer contains.

### The 22 playbooks [S1 "the twenty-two playbooks"]

Investigation, bug fix, perf, hillclimb, runtime forensics, trace forensics, feature, refactoring, prototype, visual parity, authoring a skill, eval, babysit, shipping, autonomous run, autopilot-full, autopilot-stack, session pickup, pause safely, multi-phase plan, worktree cleanup, opening a PR. The README says Opening a PR is invoked at the end of every other playbook, but the Investigation playbook explicitly says no PR [S3]. Each file path is `skills/poteto-mode/playbooks/<kebab-title>.md`. The one exception is perf, whose file is `perf-issue.md`.

## How to use it

1. **Install.** In Cursor, run `/add-plugin pstack`. In Claude Code, run `/plugin marketplace add cursor/plugins` then `/plugin install pstack@cursor-plugins`. The command is then `/pstack:poteto-mode` [S1 "install"].
2. **Set up once.** Run `/setup-pstack`, pick a reasoning budget, and choose models. In Cursor it writes `~/.cursor/rules/pstack-models.mdc`; in Claude Code it writes `~/.claude/rules/pstack-models.md` [S1 "get started", "install"; S2 "Subagents"].
3. **Start the task with `/poteto-mode`.** Pick it from the `/` menu before typing the task so Cursor attaches the skill to the message [S1 "usage"].
4. **Optional persistence.** Press option+enter (mac) or alt+enter (windows) instead of enter to make it a Cursor custom mode that stays in context every turn. Plain enter attaches it to one message only [S1 "usage"]. It also works with Cursor's `/loop` command for long runs [S1].
5. **Unsure which skill or playbook fits?** Ask `/poteto-help`, for example `/poteto-help which skill should i use to review this branch?` [S1 "examples"].

### Working examples (verbatim from [S1])

```
/poteto-mode this pr has a subtle bug where the scroll drifts every 750ms even
when idle. repro first, then fix and verify.            -> Bug fix playbook
/poteto-mode a big list takes a second or two to load even though we virtualize.
run a cpu trace and tell me why.                        -> Perf playbook
/poteto-mode build two prototypes of the markdown renderer so we can compare.
spawn an agent for each.                                -> Prototype playbook
/poteto-mode check on pr 123. anything outstanding?     -> Babysit playbook
/poteto-mode i'm going to bed. land the stack even if ci flakes. i want
everything merged by morning.                           -> Shipping / autonomous
```

The playbook labels (`->`) are the README's own example category names ("bug fix:", "perf:", "prototype:", "babysit:", "overnight run:"). The arrows are mine. Which playbook the agent actually picks is decided at runtime.

### Customizing

- `/automate-me` drafts your own `<name>-mode` skill from your transcripts, routing through pstack underneath [S1 "make it yours"].
- `/setup-pstack` remaps per-role models. Defaults per [S2 "Subagents"]: code, prose, and judgment run on `claude-opus-5-5-xhigh-fast`, review panels on Fable 5.2 / Opus 5.5 / Gemini 4 Neon.
- The README invites forks and PRs [S1].

## Limitations and caveats

- `poteto-mode` has `disable-model-invocation: true` in its front matter [S2]. It only runs when you type the slash command, so the agent will not auto-select it.
- The README says plain enter attaches the skill to one message only. Use option/alt+enter for multi-turn persistence [S1].
- Claude Code is a second-class host. Steps needing Cursor-only features (Bugbot, automations) are skipped with a one-line note. Names are prefixed (`/pstack:poteto-mode`). The `harness/pstack/` copy is generated, so edit pstack and regenerate [S1 "install"].
- Dependencies outside pstack: `/deslop`, `control-ui`, and `control-cli` come from the separate `cursor-team-kit` plugin; `/create-skill` and `/autopilot` are Cursor built-ins [S1 "not shipped here"; S2 "Non-negotiables"]. The Babysit playbook replaces Cursor's built-in babysit skill.
- The workflow is opinionated and heavy: it expects subagents with explicit models, runs in the background, and reads principle skills. It has an autonomy policy that proceeds without asking on reversible work and pauses only for irreversible writes, so it may do more unattended than expected [S2 "Autonomy"]. Cost and latency from multi-model panels are my inference, not stated in the sources.
- The author says pstack ships no planning skills, relying on Cursor's plan mode [S1 "why are there no planning skills?"].
- Default model slugs (Opus 5.5, Fable 5.2, Gemini 4 Neon) are tied to Cursor's catalog at this commit, and the repo changes often (version 0.15.51 at fetch). Verify against the current README.

## Ambiguities and gaps

- I did not read the remaining 20 playbooks, `docs/guide/README.md`, `docs/harness/claude-code.md`, or `setup-pstack`/`poteto-help`. Per-playbook behavior beyond Investigation and Bug fix is from the README table only.
- Cursor's own docs page on skills as custom modes (https://cursor.com/docs/skills#using-a-skill-as-a-custom-mode) is referenced by the README but was not fetched.
- I did not test installation or execution. The examples are quoted, not run.
- Web search engines blocked automated queries. Discovery used GitHub repository search and then direct fetches of `cursor/plugins`. The local `gh` CLI points at a GitHub Enterprise host and could not reach github.com.
