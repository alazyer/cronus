# SPEC: `cronus skills install/list/uninstall` CLI (PR 2 of the skills-distribution refactor)

## Problem

`@cronus/skills` is the single source of truth for 10 skills (PR 1 + PR 3), but
there is no delivery path to harnesses that do not use the plugin pattern.
Every harness holds its own user-level skills directory (Claude Code, OpenCode,
Pi, …) and they do not communicate. Hand-copying content between them causes
drift and version skew — exactly the failure experienced during PR 3, where the
local collection and the vendored copies diverged and needed a manual re-sync
plus a parity check to detect.

Design stance: every harness skills directory is a **disposable cache** of the
package; the CLI is the only writer allowed to touch Cronus-owned entries.

## Scope (PR 2 only)

1. `cronus skills` command family, implemented in a new
   `packages/cronus-core/src/skills-command.ts` (pure, testable functions +
   exported help text, following the `plugin-command.ts` pattern) and wired
   into `packages/cronus-core/bin/cronus.js` dispatch:
   - `cronus skills list [--host <id>] [--json]`
     Cross-harness inventory. For each channel (or the requested one): every
     Cronus-owned installed skill with its installed content hash vs the
     current package hash (`up-to-date` / `drift`), plus foreign skill
     directories reported as `foreign` (never modified). Also lists manifest
     skills not installed anywhere.
   - `cronus skills install <id>... [--host <id>] [--json]`
     Copy the skill directory from the package payload into the channel's
     skills root (copy, never symlink), then record ownership. Unknown skill
     id or host → fail with usage. Installing a `tier: "core"` skill on a
     plugin-capable host prints a warning (core ships via plugin there) but
     proceeds. Re-install over an owned entry is idempotent.
   - `cronus skills uninstall <id>... [--host <id>] [--json]`
     Remove only entries the lockfile claims. Attempting to remove a foreign
     or not-installed skill fails without side effects.
   - `cronus skills --help` / no args → usage text.
2. Channel adapters in `packages/cronus-core/src/skills-channels.ts`:
   `claude-code` (`~/.claude/skills`), `opencode` (`~/.config/opencode/skill`),
   `pi` (Pi's user-level skills root). Each adapter declares `id`,
   `displayName`, and a skills-root resolver overridable via environment
   variable so tests can point at temporary homes. `copilot` stays
   plugin-only in PR 2 (its plugin already ships core skills; user-level
   semantics unverified — out of scope).
3. Ownership lockfile at `<cronusHome>/skills-lock.json` (cronus home resolves
   like existing Cronus state, overridable for tests). One entry per installed
   skill per host: `{ skillId, host, dir, contentHash, installedAt }`.
   `contentHash` = sha256 over the skill's sorted relative file paths and file
   bytes. The lockfile is the sole ownership record: uninstall and list trust
   it; nothing absent from it is ever modified or deleted.
4. Payload resolution in `packages/cronus-core/src/skills-payload.ts`: locate
   `skills.json` and `skills/<id>/` at runtime by walking up from
   `import.meta.url` (packaged layout stages the payload next to `bin/`), with
   a repo-workspace fallback for dev runs. `scripts/pack.js` stages the
   `@cronus/skills` payload (skills.json + skill directories) into the
   distributable next to `bin/cronus.mjs`.
5. Manifest loading and validation reused from `@cronus/skills` where
   practical; skill ids, tiers, and descriptions come from the manifest, never
   re-parsed ad hoc.

## Out of scope

- Retiring the `vendor-parity` check (post-PR-2 cleanup, separate change).
- Copilot user-level channel; foreign-skill management of any kind.
- Registry/MCP distribution, update channels, or versioned skill releases
  (content hash + reinstall is the update mechanism for now).
- Changes to plugin bundling (`scripts/bundle-plugin.js` stays core-only).

## Acceptance criteria

- AC1: `install` copies manifest skills byte-exact into the target channel,
  records a lockfile entry, and is idempotent on re-run; `list` reports
  `drift` after the installed content changes and `up-to-date` after
  reinstall.
- AC2: `uninstall` removes only lockfile-owned entries; foreign skill
  directories are never modified or deleted and are surfaced as `foreign` by
  `list`; core-tier warnings behave as specified.
- AC3: Payload resolution works from both the packaged layout (staged by
  `scripts/pack.js`) and the dev workspace; skills tests and typecheck pass.
