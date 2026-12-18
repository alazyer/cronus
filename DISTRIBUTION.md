# Cronus distribution

Run `pnpm run pack` from the repository root with Node
`^22.19.0 || >=24.0.0`. It builds all packages, bundles the legacy CLI, copies
self-contained native adapters and produces eleven tarballs in `dist/packages/`.

The packaging smoke installs the actual standalone tarball into an isolated
prefix, checks native preview/apply/uninstall and Pi autodiscovery, and installs
all four adapter tarballs **offline** without workspace/private runtime
dependencies. It never changes installed hosts or your global host settings.

## Standalone CLI plus native assets

```bash
npm install -g ./dist/packages/cronus-0.2.4.tgz
cronus plugin help
cronus plugin install pi --project /path/to/repo
cronus plugin install pi --project /path/to/repo --apply
cronus plugin install copilot --apply
```

The tarball includes `bin/cronus.mjs` and
`plugins/{pi,dsh,opencode,copilot}/index.mjs` and the Copilot Agent Plugin at
`plugins/copilot/plugin/`.
OpenCode `2.5.1` uses `plugins/opencode/index-v2.mjs`.
All internal Cronus modules are embedded. The legacy CLI still depends on the
public `typescript` package, pinned to the build's version: this is **no-private-
registry**, not a zero-dependency or fully offline standalone installation.
The standalone bundle targets Node 20; native host runtime requirements can be
stricter. Verification here used Node 24.14.0, not every declared engine version.

When distributing loose files, preserve sibling `bin/` and `plugins/` layout
and make TypeScript available to the CLI. Copying only `cronus.mjs` omits plugin
payloads. Native payloads are bundled with the CLI; Copilot installation is delegated
to its plugin manager and never points back into this source workspace.

## Native packages

| Tarball | Native registration | Exact host target |
| --- | --- | --- |
| `cronus-pi-0.2.4.tgz` | Pi `pi.extensions` manifest; bundled `dist/index.js` | Pi coding agent `1.5.1`, Node `>=22.19.0` |
| `cronus-dsh-0.2.4.tgz` | DSH `dsh.bundle.patch` manifest and `cordis.patch.yml` | Local DSH rc.5 snapshot; Node `^22.19.0 || >=24.0.0` |
| `cronus-opencode-0.2.4.tgz` | Default factory in `dist/index.js`; default `{ id, setup }` plugin in `dist/v2.js` | OpenCode `1.19.3` or `2.5.1`; host-provided runtime |
| `cronus-copilot-0.2.4.tgz` | Agent Plugins 1.0 bundle (`mcp.json`, `skills/`, `com.github.copilot/agents/`, `com.github.copilot/hooks/hooks.json`, `server/index.mjs`) | Copilot CLI `1.0.106`, Node `>=20` |

These packages contain no second harness runtime or model client. Host SDK
types are development dependencies; schema helpers and the governance kernel
are bundled. Other `@cronus/*` tarballs are internal modular distributions,
not the offline standalone entry point.

For safe project/user/profile file installation, rollback, diagnostics and
owned uninstall use the packaged CLI and [native plugin guide](docs/native-plugins.md).
Pi/OpenCode user scope requires both `--scope user` and an explicit native
`--config-dir`; Copilot uses the plugin manager's user scope by default.
DSH requires an existing explicit `--profile NAME --config-dir DSH_HOME`.
Existing user patches/configuration are not overwritten or silently merged.
OpenCode selection probes the exact CLI version, or uses `--host-version` when
the host is unavailable. Existing unowned plugin files require manual backup
and removal before install; they are never adopted.

**DSH limitation:** rc.5 host packages return E404 on npm. A clean adapter
tarball installation is not a clean DSH-host installation claim. The actual
local rc.5 profile/Loader is exercised; rc.7 runtime is not certified.

## Native delivery versus legacy standalone

Native mode uses the host's credentials and normal tools. Do not configure a
separate Cronus model provider. Native commands install without creating the
legacy Cordis kernel, reading its project configuration, or starting repair.
Current endpoints are local L1 verification and L2 human-reviewed completion.
No push, PR, hosted-CI success, release or deployment is automated.

The standalone `ground`, `verify`, `fix`, `run`, dashboard and CI commands remain
a separate compatibility path. Only that legacy model/repair path uses
`DEEPSEEK_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` or `OLLAMA_BASE_URL`.
Legacy review is heuristic, not independent-agent review. See
[host compatibility](docs/host-compatibility.md) for precise evidence and limits.
