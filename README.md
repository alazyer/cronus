# Cronus Full-Chain SDLC Harness

Autonomous Full-Chain SDLC delivery engine built on top of **DeepSeek Harness (`dsh`)** and **Cordis micro-kernel architecture**.

Designed for high-velocity, zero-regression software delivery in client-facing enterprise environments, specializing in full-stack TypeScript projects (Next.js/React frontend, Node.js/NestJS/Fastify backend).

---

## Quick Navigation
* [Master Architecture & Phased Roadmap](./PLAN.md)
* [Distribution & Deployment Guide](./DISTRIBUTION.md)
* [DSH Profiles](./profiles/)
* [Client Injection Templates](./templates/)
* [Mock Client Example](./examples/mock-client/)
* [Cordis Plugins Monorepo](./packages/)

---

## Core SDLC Gates

```mermaid
flowchart LR
    G1[Gate 1: Ingest & Ground] --> G2[Gate 2: Plan & ADR]
    G2 --> G3[Gate 3: Guarded Synthesis]
    G3 --> G4[Gate 4: Verify & Signoff]
    G4 -- Failure --> Fix[Auto-Repair Loop]
    Fix --> G4
```

1. **Gate 1 (Ingest & Ground):** AST inspection extracting routes, types, and architecture topology (`cronus ground`).
2. **Gate 2 (Decomposition & ADR):** Automated architecture decision records and vertical slice task DAGs (`cronus plan`).
3. **Gate 3 (Guarded Execution):** Secret redactor and destructive command interceptor protecting client repositories (`cronus audit`).
4. **Gate 4 (Verification & Signoff):** Strict compiler diagnostics, test suites, and client signoff report packaging (`cronus verify`, `cronus signoff`).

---

## CLI Reference

| Command | Description |
| :--- | :--- |
| `cronus doctor [targetDir]` | Inspect Node, Git, TS toolchain, LLM providers, and configuration health |
| `cronus status [targetDir]` | Display workspace summary: framework stack, routes, types, audit, signoff |
| `cronus config [targetDir]` | Display active Cronus configuration merged from `cronus.config.json` |
| `cronus history [targetDir]` | View delivery velocity, pass rate metrics, and historical run logs |
| `cronus watch [targetDir] [--fix]` | Continuous background verification watch mode with optional auto-repair |
| `cronus ci [targetDir]` | Strict headless CI quality gate (GitHub Actions & GitLab CI annotations) |
| `cronus init [targetDir]` | Initialize `cronus.config.json` and git pre-push quality gate hook |
| `cronus ground [targetDir]` | Scan codebase AST topology, endpoints, and domain models |
| `cronus diff [targetDir]` | Semantic AST diff mapping uncommitted changes to affected routes & types |
| `cronus plan <goal> [targetDir]` | Formulate ADR and vertical slice delivery roadmap |
| `cronus audit [targetDir]` | Pre-flight audit checking for leaked credentials or protected paths |
| `cronus verify [targetDir]` | Run `tsc --noEmit`, linter, and test suites |
| `cronus fix [targetDir] [retries]` | Autonomous compile & test auto-repair loop driven by LLM |
| `cronus dashboard [targetDir] [port]` | Launch local interactive Web UI dashboard (default port 3030) |
| `cronus hook [install\|uninstall] [type]` | Install/uninstall Git quality gate hook (`pre-push` or `pre-commit`) |
| `cronus signoff <goal> [targetDir]` | Execute Gate 4 and compile client `DELIVERY_SIGNOFF.md` |
| `cronus run <goal> [targetDir] [--fix]` | Execute complete 4-gate SDLC delivery loop (with auto-repair on failure) |

---

## Configuration (`cronus.config.json`)

Projects can be customized via `cronus.config.json` in project root:

```json
{
  "name": "my-client-app",
  "version": "1.0.0",
  "clientName": "Enterprise Client",
  "stages": ["typecheck", "test"],
  "evidenceDir": ".cronus-evidence",
  "autoRepairMaxRetries": 3,
  "llmProvider": "auto",
  "llmModel": "deepseek-chat"
}
```

---

## Development & Self-Evolution

```bash
# Run unit and integration test suite
pnpm test

# Build standalone executable bundle
pnpm run bundle

# Package zero-registry distribution tarballs
pnpm run pack

# Execute autonomous self-evolution loop
pnpm run evolve
```
