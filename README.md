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
| `cronus review [targetDir]` | Run 3-angle adversarial code review (Requirement, Correctness, Security) |
| `cronus signoff <goal> [targetDir]` | Execute Gate 4 and compile client `DELIVERY_SIGNOFF.md` |
| `cronus run <goal> [targetDir] [--level L1..L5] [--fix]` | Execute complete SDLC delivery loop with autonomy level boundaries |

---

## L1–L5 Delivery Autonomy Levels

Inspired by Joycode 2.0 delivery boundaries, Cronus defines five explicit termination points:

| Level | Name | Scope & Boundary | Terminal Artifact |
| :--- | :--- | :--- | :--- |
| **L1** | Local Development | Implement code and run local verification. Remains local. | Local verified code |
| **L2** | Code Review | L1 + Multi-angle adversarial review (Requirement, Correctness, Security). | Review verdict |
| **L3** | PR / Push Ready | L2 + Spec Freshness re-check + atomic git commit and PR artifact. (Default) | `.cronus-evidence/PR_READY.md` |
| **L4** | CI Verification | L3 + Headless CI gate, secret auditing, and static analysis verification. | `.cronus-evidence/ci-report.json` |
| **L5** | Release Signoff | L4 + Final client signoff bundle and release candidate packaging. | `.cronus-evidence/DELIVERY_SIGNOFF.md` |

---

## Architectural Enhancements

* **Spec Freshness Engine (`SpecFreshnessEngine`):** Computes SHA-256 fingerprint of specification files (`AGENTS.md`, `README.md`, `cronus.config.json`) and AST topology; verifies zero spec drift pre-synthesis and pre-signoff.
* **Adversarial Review Engine (`AdversarialReviewEngine`):** Attacks the implementation plan at Gate 2 and conducts a 3-angle code review at Gate 3.5 (Requirement Fidelity, Correctness & Boundaries, Security & Operations).
* **Structured Decision Cards (`DecisionCardGenerator`):** Provides structured 3-choice decision cards with recommendations and rationale when auto-repair retries exhaust, review blockers occur, or destructive operations are intercepted.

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
