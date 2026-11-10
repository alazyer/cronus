# Cronus SDLC Harness: Master Plan & Architecture Specification

## 1. Executive Summary & Vision

As an engineer driving autonomous SDLC delivery, client delivery velocity, deterministic execution, and zero-defect deployments define success. 

This repository houses the **Cronus Full-Chain SDLC Harness**, a specialized runtime layer built on top of **DeepSeek Harness (`dsh`)** and **Cordis micro-kernel architecture**.

The harness acts as a personal force-multiplier workbench:
1. **Engine Stack:** Pure TypeScript (`Node.js`, `pnpm`, `Cordis`, `TypeScript Compiler API`).
2. **Primary Target Market:** Client software products built in full-stack TypeScript (React/Next.js frontend, Node.js/NestJS/Fastify backend).
3. **Core Function:** Automates the complete SDLC delivery loop (Discovery $\to$ Architecture $\to$ Surgical Implementation $\to$ Type/Test Verification $\to$ Client Evidence Packaging).

---

## 2. Architecture: Two-Layer Operating Model

```mermaid
flowchart TB
    subgraph Cronus_Workbench ["Layer 1: Cronus Tooling Engine (TypeScript / Cordis)"]
        direction TB
        CLI["Cronus CLI / Web UI"] --> Core["Cronus Profile (cronus-ts.yaml)"]
        Core --> CordisGraph["Cordis Plugin Graph"]
        
        CordisGraph --> PluginGuard["Plugin: cronus-guard\n(Secret Redaction & Destructive Command Gating)"]
        CordisGraph --> PluginIntel["Plugin: cronus-repo-intel\n(AST / Dependency & Route Extraction)"]
        CordisGraph --> PluginVerifier["Plugin: cronus-self-verifier\n(tsc / lint / vitest / jest feedback loop)"]
        CordisGraph --> PluginEvidence["Plugin: cronus-evidence\n(Git Diff / Test Logs / Client Signoff Summary)"]
        
        CordisGraph --> SubagentEngine["Subagent Coordinator (ctx.subagents)"]
        SubagentEngine --> Planner["Architect Subagent\n(DeepSeek-R1: ADR & Planning)"]
        SubagentEngine --> Worker["Coder Subagent\n(DeepSeek-V3: Code Synthesis)"]
    end

    subgraph Client_Workspace ["Layer 2: Target Client Codebase (Full-Stack TS)"]
        direction TB
        TargetWorkspace["Client Project Root\n(e.g., Next.js + NestJS)"]
        TargetWorkspace --> Contract["Injected AGENTS.md Contract"]
        TargetWorkspace --> ClientFrontend["Frontend: React / Vue / Tailwind / UI"]
        TargetWorkspace --> ClientBackend["Backend: NestJS / Express / Prisma / TypeORM"]
        TargetWorkspace --> ClientTests["Tests: Vitest / Jest / Playwright"]
    end

    Cronus_Workbench -- "Executes, Modifies & Verifies" --> Client_Workspace
```

---

## 3. Four Delivery Gates of the SDLC MVP

| Gate | Phase | Mechanism | Observable Deliverable |
| :--- | :--- | :--- | :--- |
| **Gate 1** | **Ingest & Ground** | `cronus-repo-intel` + DeepSeek-R1 | Architecture topology, data schema models, API endpoints map. |
| **Gate 2** | **Task Decomposition** | DeepSeek-R1 Architect Subagent | Vertical slice roadmap (`TODO.md`) & formal ADRs. |
| **Gate 3** | **Surgical Synthesis** | DeepSeek-V3 Coder Subagent | Atomic, type-safe commits isolated to feature scope. |
| **Gate 4** | **Verification & Signoff**| `cronus-self-verifier` + `cronus-evidence` | Passing test suites (`100% green`), zero lint errors, Markdown audit pack. |

---

## 4. Repository Structure

```text
cronus/
├── README.md                          # Repository overview & setup instructions
├── PLAN.md                            # This architectural & execution roadmap
├── package.json                       # pnpm monorepo workspace configuration
├── pnpm-workspace.yaml                # Workspace packages definition
├── tsconfig.json                      # Strict base TypeScript configuration
├── profiles/
│   └── cronus-ts.yaml                 # DSH profile configuration for Cronus tasks
├── templates/
│   └── AGENTS.md                      # Standardized client-repo injection contract
└── packages/
    ├── cronus-guard/                  # Policy plugin: secret isolation & command guards
    │   ├── package.json
    │   └── src/index.ts
    ├── cronus-repo-intel/             # AST inspection & project map extractor
    │   ├── package.json
    │   └── src/index.ts
    ├── cronus-self-verifier/          # Auto-feedback loop for tsc, lint, and test suites
    │   ├── package.json
    │   └── src/index.ts
    ├── cronus-evidence/               # Generates client-facing diffs & verification proof
    │   ├── package.json
    │   └── src/index.ts
    ├── cronus-llm/                    # Multi-provider LLM service with guard sanitization
    │   ├── package.json
    │   └── src/index.ts
    └── cronus-core/                   # Main kernel CLI, pipeline, and engines
        ├── package.json
        └── src/index.ts
```

---

## 5. Phased Implementation Roadmap

### Phase 1: Foundation & Monorepo Scaffolding (Day 1)
- [x] Initialize `pnpm` monorepo with strict TypeScript defaults.
- [x] Scaffold `profiles/cronus-ts.yaml` with model routing (`deepseek-reasoner` for planning, `deepseek-chat` for coding).
- [x] Craft standardized `templates/AGENTS.md` targeting TypeScript client codebases.

### Phase 2: Core Guard & Verifier Plugins (Day 2 - 3)
- [x] **Build `packages/cronus-guard`:**
  - Prevent reading or emitting credentials (`.env*`, `.npmrc`, private keys).
  - Intercept and require explicit confirmation for destructive actions (`rm -rf`, `git reset`).
- [x] **Build `packages/cronus-self-verifier`:**
  - Register `run_verification` tool executing `pnpm tsc --noEmit` and test suites.
  - Parse error tracebacks and inject structured diagnostics back to the agent turn loop.

### Phase 3: Client Evidence & Intelligence Plugins (Day 4)
- [x] **Build `packages/cronus-evidence`:**
  - Automatically captures git diffs, changed files, and execution logs into a clean client signoff report.
- [x] **Build `packages/cronus-repo-intel`:**
  - Lightweight TS AST scanner to list routes, components, and exported types.

### Phase 4: Integration Validation on Real TS Client Project (Day 5)
- [x] Create a realistic mock client application (e.g. Fastify full-stack app).
- [x] Run autonomous feature delivery and test suite verification.
- [x] Validate 100% test-passing rate and client delivery packaging.

### Phase 5: Autonomous Evolution & Packaging
- [x] Bundled standalone zero-dependency executable (`cronus.mjs`).
- [x] Packaging engine emitting zero-registry distribution tarball (`cronus-0.1.0.tgz`).
- [x] Automated self-evolution upgrade engine (`cronus evolve`).
