---
name: cronus
description: "Autonomous SDLC delivery governance, L1-L5 delivery gates, PR readiness verification, and acceptance signoff. Use when the user asks to run SDLC delivery, verify quality gates, inspect architecture diff, or prepare PR delivery packages."
---

# Cronus SDLC Delivery Governance

Cronus enforces evidence-backed delivery gates on top of the host model loop.

## Core Capabilities

1. **L1–L5 Delivery Autonomy**:
   - `L1`: Local verified code (`cronus run "<goal>" --level L1`)
   - `L2`: Code review across requirement, correctness and security dimensions (`--level L2`)
   - `L3`: Local PR readiness evidence (`.cronus-evidence/PR_READY.md`)
   - `L4`: Local CI-equivalent checks (`.cronus-evidence/ci-report.json`)
   - `L5`: Client signoff package (`.cronus-evidence/DELIVERY_SIGNOFF.md`)

2. **Gated SDLC Operations**:
   - Ground & AST Topology: `cronus ground`
   - Semantic AST Diff: `cronus diff`
   - Architecture & ADR Planning: `cronus plan "<goal>"`
   - Guarded Pre-flight Audit: `cronus audit` (rejects secrets & protected path violations)
   - Gate 4 Verification: `cronus verify`
   - Autonomous Auto-Repair Loop: `cronus fix [maxRetries]`
   - Client Signoff: `cronus signoff "<goal>"`

## Natural Language Workflow

When user asks to implement or verify a feature under Cronus governance:
1. Ground against project AST: check routes, domain types, and topology.
2. Plan tasks and identify acceptance criteria.
3. Conduct pre-flight audit with Cronus Guard to ensure no sensitive files are touched.
4. Synthesize changes and run tests.
5. If verification fails, engage `cronus fix` or address diagnostics surgically.
6. Verify Gate 4 and compile signoff evidence package.
