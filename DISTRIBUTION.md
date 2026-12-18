# Cronus distribution

Run `pnpm run pack` from the repository root with Node
`^22.19.0 || >=24.0.0`. It builds all 6 active packages, bundles the native-first
CLI, copies self-contained native adapters and produces tarballs in
`dist/packages/`.

The packaging smoke installs the actual standalone tarball into an isolated
prefix, checks native preview/apply/uninstall and Pi autodiscovery, and installs
all three adapter tarballs **offline** without workspace/private runtime
dependencies. It never changes installed hosts or your global host settings.

## Standalone CLI plus native assets

```bash
npm install -g ./dist/packages/cronus-0.4.0.tgz
cronus plugin help
cronus plugin install pi --project /path/to/repo
cronus plugin install pi --project /path/to/repo --apply
cronus plugin install copilot --apply
```

The tarball includes `bin/cronus.mjs`, `plugins/{pi,opencode,copilot}/index.mjs`,
the Copilot Agent Plugin at `plugins/copilot/plugin/`, `templates/SPEC.md`, and
the curated `skills/` catalog. OpenCode `2.5.1` uses `plugins/opencode/index-v2.mjs`.
All internal Cronus modules are embedded with zero runtime dependencies.

When distributing loose files, preserve sibling `bin/` and `plugins/` layout.
Copying only `cronus.mjs` omits plugin payloads. Native payloads are bundled
with the CLI; Copilot installation is delegated to its plugin manager and never
points back into this source workspace.

## Native packages

| Tarball | Native registration | Exact host target |
| --- | --- | --- |
| `cronus-pi-0.4.0.tgz` | Pi `pi.extensions` manifest; bundled `dist/index.js` | Pi coding agent `1.5.1`, Node `>=22.19.0` |
| `cronus-opencode-0.4.0.tgz` | Default factory in `dist/index.js`; default `{ id, setup }` plugin in `dist/v2.js` | OpenCode `1.19.3` or `2.5.1`; host-provided runtime |
| `cronus-copilot-0.4.0.tgz` | Agent Plugins 1.0 bundle (`mcp.json`, `skills/`, `com.github.copilot/agents/`, `com.github.copilot/hooks/hooks.json`, `server/index.mjs`) | Copilot CLI `1.0.106`, Node `>=20` |

These packages contain no second harness runtime or model client. Host SDK
types are development dependencies; schema helpers and the governance kernel
are bundled. Other `@cronus/*` tarballs are internal modular distributions,
not the offline standalone entry point.

For safe project/user file installation, rollback, diagnostics and owned
uninstall use the packaged CLI and [native plugin guide](docs/native-plugins.md).
Pi/OpenCode user scope requires both `--scope user` and an explicit native
`--config-dir`; Copilot uses the plugin manager's user scope by default.
Existing user patches/configuration are not overwritten or silently merged.
OpenCode selection probes the exact CLI version, or uses `--host-version` when
the host is unavailable. Existing unowned plugin files require manual backup
and removal before install; they are never adopted.

## Native delivery

Native mode uses the host's credentials and normal tools. Do not configure a
separate Cronus model provider. Current endpoints are local L1 verification and
L2 human/independent-reviewed completion. No push, PR, hosted-CI success,
release or deployment is automated. See
[host compatibility](docs/host-compatibility.md) for precise evidence and limits.
