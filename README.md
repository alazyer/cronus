# FDE Full-Chain SDLC Harness

Autonomous Forward Deployed Engineer (FDE) delivery engine built on top of **DeepSeek Harness (`dsh`)** and **Cordis micro-kernel architecture**.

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

1. **Gate 1 (Ingest & Ground):** AST inspection extracting routes, types, and architecture topology (`fde ground`).
2. **Gate 2 (Decomposition & ADR):** Automated architecture decision records and vertical slice task DAGs (`fde plan`).
3. **Gate 3 (Guarded Execution):** Secret redactor and destructive command interceptor protecting client repositories (`fde audit`).
4. **Gate 4 (Verification & Signoff):** Strict compiler diagnostics, test suites, and client signoff report packaging (`fde verify`, `fde signoff`).

---

## CLI Reference

| Command | Description |
| :--- | :--- |
| `fde doctor [targetDir]` | Inspect Node, Git, TS toolchain, LLM providers, and configuration health |
| `fde status [targetDir]` | Display workspace summary: framework stack, routes, types, audit, signoff |
| `fde config [targetDir]` | Display active FDE configuration merged from `fde.config.json` |
| `fde history [targetDir]` | View delivery velocity, pass rate metrics, and historical run logs |
| `fde watch [targetDir] [--fix]` | Continuous background verification watch mode with optional auto-repair |
| `fde ci [targetDir]` | Strict headless CI quality gate (GitHub Actions & GitLab CI annotations) |
| `fde init [targetDir]` | Initialize `fde.config.json` and git pre-push quality gate hook |
| `fde ground [targetDir]` | Scan codebase AST topology, endpoints, and domain models |
| `fde diff [targetDir]` | Semantic AST diff mapping uncommitted changes to affected routes & types |
| `fde plan <goal> [targetDir]` | Formulate ADR and vertical slice delivery roadmap |
| `fde audit [targetDir]` | Pre-flight audit checking for leaked credentials or protected paths |
| `fde verify [targetDir]` | Run `tsc --noEmit`, linter, and test suites |
| `fde fix [targetDir] [retries]` | Autonomous compile & test auto-repair loop driven by LLM |
| `fde dashboard [targetDir] [port]` | Launch local interactive Web UI dashboard (default port 3030) |
| `fde hook [install\|uninstall] [type]` | Install/uninstall Git quality gate hook (`pre-push` or `pre-commit`) |
| `fde signoff <goal> [targetDir]` | Execute Gate 4 and compile client `DELIVERY_SIGNOFF.md` |
| `fde run <goal> [targetDir] [--fix]` | Execute complete 4-gate SDLC delivery loop (with auto-repair on failure) |

---

## Configuration (`fde.config.json`)

Projects can be customized via `fde.config.json` in project root:

```json
{
  "name": "my-client-app",
  "version": "1.0.0",
  "clientName": "Enterprise Client",
  "stages": ["typecheck", "test"],
  "evidenceDir": ".fde-evidence",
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
