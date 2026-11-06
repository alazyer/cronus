# FDE SDLC Harness: Master Plan & Architecture Specification

## 1. Executive Summary & Vision

As a Forward Deployed Engineer (FDE), client delivery velocity, deterministic execution, and zero-defect deployments define success. 

This repository (`fde`) houses the **FDE Full-Chain SDLC Harness MVP**, a specialized runtime layer built on top of **DeepSeek Harness (`dsh`)** and **Cordis micro-kernel architecture**.

The harness acts as a personal force-multiplier workbench:
1. **Engine Stack:** Pure TypeScript (`Node.js`, `pnpm`, `Cordis`, `TypeScript Compiler API`).
2. **Primary Target Market:** Client software products built in full-stack TypeScript (React/Next.js frontend, Node.js/NestJS/Fastify backend).
3. **Core Function:** Automates the complete SDLC delivery loop (Discovery $\to$ Architecture $\to$ Surgical Implementation $\to$ Type/Test Verification $\to$ Client Evidence Packaging).

---

## 2. Architecture: Two-Layer Operating Model

```mermaid
flowchart TB
    subgraph FDE_Workbench ["Layer 1: FDE Tooling Engine (TypeScript / Cordis)"]
        direction TB
        CLI["dsh CLI / Web UI"] --> Core["FDE Profile (fde-ts.yaml)"]
        Core --> CordisGraph["Cordis Plugin Graph"]
        
        CordisGraph --> PluginGuard["Plugin: fde-guard\n(Secret Redaction & Destructive Command Gating)"]
        CordisGraph --> PluginIntel["Plugin: fde-repo-intel\n(AST / Dependency & Route Extraction)"]
        CordisGraph --> PluginVerifier["Plugin: fde-self-verifier\n(tsc / lint / vitest / jest feedback loop)"]
        CordisGraph --> PluginEvidence["Plugin: fde-evidence-packager\n(Git Diff / Test Logs / Client Signoff Summary)"]
        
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

    FDE_Workbench -- "Executes, Modifies & Verifies" --> Client_Workspace
```

---

## 3. Four Delivery Gates of the SDLC MVP

| Gate | Phase | Mechanism | Observable Deliverable |
| :--- | :--- | :--- | :--- |
| **Gate 1** | **Ingest & Ground** | `fde-repo-intel` + DeepSeek-R1 | Architecture topology, data schema models, API endpoints map. |
| **Gate 2** | **Task Decomposition** | DeepSeek-R1 Architect Subagent | Vertical slice roadmap (`TODO.md`) & formal ADRs. |
| **Gate 3** | **Surgical Synthesis** | DeepSeek-V3 Coder Subagent | Atomic, type-safe commits isolated to feature scope. |
| **Gate 4** | **Verification & Signoff**| `fde-self-verifier` + `fde-evidence` | Passing test suites (`100% green`), zero lint errors, Markdown audit pack. |

---

## 4. Repository Structure (`/Users/u0047928/Codes/alazyer/fde`)

```text
fde/
├── README.md                          # Repository overview & setup instructions
├── PLAN.md                            # This architectural & execution roadmap
├── package.json                       # pnpm monorepo workspace configuration
├── pnpm-workspace.yaml                # Workspace packages definition
├── tsconfig.json                      # Strict base TypeScript configuration
├── profiles/
│   └── fde-ts.yaml                    # DSH profile configuration for FDE tasks
├── templates/
│   └── AGENTS.md                      # Standardized client-repo injection contract
└── packages/
    ├── fde-guard/                     # Policy plugin: secret isolation & command guards
    │   ├── package.json
    │   └── src/index.ts
    ├── fde-repo-intel/                # AST inspection & project map extractor
    │   ├── package.json
    │   └── src/index.ts
    ├── fde-self-verifier/             # Auto-feedback loop for tsc, lint, and test suites
    │   ├── package.json
    │   └── src/index.ts
    └── fde-evidence/                  # Generates client-facing diffs & verification proof
        ├── package.json
        └── src/index.ts
```

---

## 5. Phased Implementation Roadmap

### Phase 1: Foundation & Monorepo Scaffolding (Day 1)
- [ ] Initialize `pnpm` monorepo with strict TypeScript defaults.
- [ ] Scaffold `profiles/fde-ts.yaml` with model routing (`deepseek-reasoner` for planning, `deepseek-chat` for coding).
- [ ] Craft standardized `templates/AGENTS.md` targeting TypeScript client codebases.

### Phase 2: Core Guard & Verifier Plugins (Day 2 - 3)
- [ ] **Build `packages/fde-guard`:**
  - Prevent reading or emitting credentials (`.env*`, `.npmrc`, private keys).
  - Intercept and require explicit confirmation for destructive actions (`rm -rf`, `git reset`).
- [ ] **Build `packages/fde-self-verifier`:**
  - Register `run_verification` tool executing `pnpm tsc --noEmit` and test suites.
  - Parse error tracebacks and inject structured diagnostics back to the agent turn loop.

### Phase 3: Client Evidence & Intelligence Plugins (Day 4)
- [ ] **Build `packages/fde-evidence`:**
  - Automatically captures git diffs, changed files, and execution logs into a clean client signoff report.
- [ ] **Build `packages/fde-repo-intel`:**
  - Lightweight TS AST scanner to list routes, components, and exported types.

### Phase 4: Integration Validation on Real TS Client Project (Day 5)
- [ ] Create a realistic mock client application (e.g. Next.js + Fastify full-stack app).
- [ ] Run an autonomous feature delivery and bug fix using `dsh --profile fde-ts`.
- [ ] Validate 100% test-passing rate and client delivery packaging.
