# Cronus SDLC Harness: Distribution & Deployment Guide

This guide describes how to package, distribute, and execute the **Cronus Full-Chain SDLC Harness** across client engineering engagements.

---

## 1. Quick Packaging Command

From the root of this repository, run:

```bash
pnpm run pack
```

This automates:
1. Workspace compilation (`tsc -b`).
2. Bundling standalone executable CLI to `dist/bin/cronus.mjs`.
3. Generating distribution tarballs in `dist/packages/` for `@cronus/*`.
4. Automated smoke testing against the mock client workspace.

---

## 2. Distribution Formats

### Option A: Standalone Zero-Dependency Executable (`dist/bin/cronus.mjs`)
Distribute `cronus.mjs` directly to any developer machine with Node.js >= 20.

```bash
# Direct execution
node path/to/dist/bin/cronus.mjs help

# Or make executable globally:
sudo cp dist/bin/cronus.mjs /usr/local/bin/cronus
chmod +x /usr/local/bin/cronus

# Then run anywhere:
cronus ground ./my-client-repo
```

### Option B: Zero-Registry Standalone Tarball (`npm install -g`)
Distribute `dist/packages/cronus-0.1.0.tgz`. This tarball embeds all `@cronus/*` modules and Cordis services directly into the CLI binary, so it installs globally without requiring private npm registries or external module resolution:

```bash
# Global installation from tarball
npm install -g dist/packages/cronus-0.1.0.tgz

# Or with pnpm:
pnpm add -g dist/packages/cronus-0.1.0.tgz

# Verify installed CLI
cronus help
cronus ground ./my-client-repo
```

---

## 3. Environment & LLM Provider Setup

The harness auto-detects API credentials from your environment or profile:

| Provider | Environment Variable | Default Model |
| :--- | :--- | :--- |
| **DeepSeek** | `DEEPSEEK_API_KEY` | `deepseek-chat` / `deepseek-reasoner` |
| **OpenAI** | `OPENAI_API_KEY` | `gpt-4o` |
| **Anthropic** | `ANTHROPIC_API_KEY` | `claude-3-5-sonnet-20241022` |
| **Ollama (Local)** | `OLLAMA_BASE_URL` | `http://localhost:11434/v1` (`qwen2.5-coder`) |

---

## 4. Standard Cronus Delivery Workflow

```bash
# Day 1: Run diagnostic health check on environment & toolchain
cronus doctor /path/to/client-app

# Inspect workspace topology, routes, types, and VCS status
cronus status /path/to/client-app

# Inspect active project configuration (cronus.config.json)
cronus config /path/to/client-app

# Gate 1: Ingest & Ground client codebase AST topology
cronus ground /path/to/client-app

# Semantic AST Diff: map uncommitted changes to affected routes & types
cronus diff /path/to/client-app

# Gate 4: Run typecheck and automated test suite verification
cronus verify /path/to/client-app

# Autonomous Auto-Repair: iterate compile and test fixes via LLM
cronus fix /path/to/client-app 3

# Visual Delivery Dashboard: inspect AST, routes, types, signoff in browser
cronus dashboard /path/to/client-app 3030

# Git Quality Gate Hook: install pre-push or pre-commit verification hook
cronus hook install pre-push /path/to/client-app

# Gate 4: Generate client-facing evidence signoff report
cronus signoff "Implement Payment Webhook Idempotency" /path/to/client-app

# Continuous developer watch mode (with autonomous repair on save)
cronus watch /path/to/client-app --fix

# CI/CD Quality Gate (emits GitHub Actions / GitLab annotations and summary)
cronus ci /path/to/client-app

# Inspect delivery velocity and reliability history metrics
cronus history /path/to/client-app

# Full 4-Gate Delivery Loop (with automatic repair if Gate 4 fails)
cronus run "Migrate Auth to JWT Session Cookies" /path/to/client-app --fix
```
