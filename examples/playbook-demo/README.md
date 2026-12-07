# Cronus Playbook Demo

This runnable example demonstrates Cronus's opt-in, runtime-enforced **Playbooks**
(both built-in and custom project playbooks) alongside optional developer **Taste**.

## Files

| File | Purpose |
| --- | --- |
| `SPEC.md` | Frozen bug-fix requirements (AC1 & AC2) |
| `cronus.native.json` | `schemaVersion: 2` policy envelope selecting built-in `bug-fix` playbook + `minimal-change` taste |
| `cronus.taste.json` | Optional developer taste catalog (`minimal-change`) |
| `cronus.playbooks.json` | Custom project playbook catalog defining `api-hotfix` (`minLevel: "L2"`, 2-wave verify stop rule) |
| `cronus.custom-playbook.json` | `schemaVersion: 2` policy envelope selecting custom `api-hotfix` |
| `src/price.mjs` | Intentionally buggy starting implementation |
| `test/price.test.mjs` | Approved behavioral verification check |
| `run-demo.mjs` | Runnable end-to-end walkthrough in a disposable temp Git worktree |

## Run the Demo

Build `@cronus/core` first, then run the script:

```bash
pnpm run build
node examples/playbook-demo/run-demo.mjs
```

The script leaves this directory untouched and demonstrates:

1. Listing the 4 built-in playbooks (`bug-fix`, `feature`, `refactor`, `risky-change`).
2. `PLAYBOOK_LEVEL_REQUIRED`: custom `api-hotfix` (`minLevel: "L2"`) rejecting an `L1` start before creating `.cronus-evidence`.
3. Freezing built-in `bug-fix` + `minimal-change` taste into `schemaVersion: 4` run state.
4. `PLAN_INCOMPLETE`: rejecting a `cronus_plan` submission missing required `##` sections (`## Root Cause`, `## Fix Plan`, `## Verification Plan`).
5. **Verify Stop Rule**: 3 consecutive failed verification waves halting back to `plan` and clearing the previous plan until revised and re-approved by a human.
6. Fixing `src/price.mjs`, passing `node --test test/price.test.mjs`, and completing L1 signoff with `playbookDigest` + `tasteDigest` proof linkage.

## Using in Pi / DSH / OpenCode / Copilot CLI

Copy `cronus.native.json` (and optional `cronus.playbooks.json` / `cronus.taste.json`) into your repository root, install the host plugin (`cronus plugin install <host> --project . --apply`), and run:

```text
/cronus start L1
```

For `risky-change` or `api-hotfix`, start at L2:

```text
/cronus start L2 cronus.custom-playbook.json
```
