# FDE SDLC Harness: Distribution & Deployment Guide

This guide describes how to package, distribute, and execute the **FDE Full-Chain SDLC Harness** across client engineering engagements.

---

## 1. Quick Packaging Command

From the root of this repository, run:

```bash
pnpm run pack
```

This automates:
1. Workspace compilation (`tsc -b`).
2. Bundling standalone executable CLI to `dist/bin/fde.mjs`.
3. Generating distribution tarballs in `dist/packages/` for `@fde/*`.
4. Automated smoke testing against the mock client workspace.

---

## 2. Distribution Formats

### Option A: Standalone Zero-Dependency Executable (`dist/bin/fde.mjs`)
Distribute `fde.mjs` directly to any developer machine with Node.js >= 20.

```bash
# Direct execution
node path/to/dist/bin/fde.mjs help

# Or make executable globally:
sudo cp dist/bin/fde.mjs /usr/local/bin/fde
chmod +x /usr/local/bin/fde

# Then run anywhere:
fde ground ./my-client-repo
```

### Option B: Tarball Global Install (`npm install -g`)
Distribute the generated `@fde/harness-core` npm tarball:

```bash
npm install -g dist/packages/fde-harness-core-0.1.0.tgz

# Run CLI
fde help
fde ground ./client-project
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

## 4. Standard FDE Delivery Workflow

```bash
# Gate 1: Ingest & Ground client codebase AST topology
fde ground /path/to/client-app

# Gate 4: Run typecheck and automated test suite verification
fde verify /path/to/client-app

# Gate 4: Generate client-facing evidence signoff report
fde signoff "Implement Payment Webhook Idempotency" /path/to/client-app

# Full 4-Gate Delivery Loop
fde run "Migrate Auth to JWT Session Cookies" /path/to/client-app
```
