import fs from 'node:fs'
import path from 'node:path'
import { CronusKernelContext } from './kernel.js'
import { Gate2Result } from './delivery-pipeline.js'
import {
  filterConfiguredProtectedPaths,
  findConfiguredBlockedPatterns,
  extractAddedDiffContent,
  loadCronusConfig
} from './config.js'
import { GitDiffSnapshot } from '@cronus/evidence'
import type { NativeReview, ReviewDimension } from './native/contracts.js'
import { isRecord } from './native/contracts.js'
import { formatTasteContext, type TasteSnapshot } from './taste.js'

export type ReviewAngle = 'requirement' | 'correctness' | 'security'
export type ReviewFindingSeverity = 'blocker' | 'warning' | 'info'
export type ReviewMethodology = 'heuristic' | 'subagents' | 'hybrid'

export interface PlanCritique {
  category: 'scope_creep' | 'missing_edge_case' | 'unmapped_ac' | 'architectural_risk'
  description: string
  suggestion: string
}

export interface PlanReviewResult {
  approved: boolean
  critiques: PlanCritique[]
  acCoverageRatio: number
  summaryMarkdown: string
}

export interface CodeReviewFinding {
  angle: ReviewAngle
  file?: string
  severity: ReviewFindingSeverity
  message: string
  evidence?: string
  source?: 'heuristic' | 'subagent'
  model?: string
}

export interface AgentAngleVerdict {
  passed: boolean
  model: string
  summary: string
}

export interface CodeReviewVerdict {
  passed: boolean
  hasBlockers: boolean
  findings: CodeReviewFinding[]
  anglesEvaluated: ReviewAngle[]
  summaryMarkdown: string
  methodology?: ReviewMethodology
  agentVerdicts?: Partial<Record<ReviewAngle, AgentAngleVerdict>>
}

export interface SubagentModelConfig {
  requirement?: string
  correctness?: string
  security?: string
  defaultModel?: string
}

export interface CodeReviewOptions {
  mode?: ReviewMethodology
  models?: SubagentModelConfig
  goal?: string
  maxDiffLength?: number
  taste?: TasteSnapshot
}

export const ADVERSARIAL_SUBAGENT_PROMPTS: Record<ReviewAngle, string> = {
  requirement: `You are an independent, adversarial Requirement Conformance Reviewer in the Cronus Delivery Harness.
Your duty is to aggressively scrutinize code changes against the declared task goal and acceptance criteria.
You must actively search for:
1. Unmapped or unsatisfied Acceptance Criteria.
2. Requirement drift, shortcuts, or omissions.
3. Unsolicited scope creep (features, abstractions, or edits unrelated to the goal).
Be adversarial and strict: if code fails to fulfill an acceptance criterion or deviates from requirements, mark severity as "blocker".
You MUST output valid JSON only, using this schema:
{
  "passed": boolean,
  "summary": string,
  "findings": [
    {
      "severity": "blocker" | "warning" | "info",
      "file": "path/to/file",
      "message": "specific defect description",
      "evidence": "relevant diff snippet or context"
    }
  ]
}`,
  correctness: `You are an independent, adversarial Correctness & Boundaries Reviewer in the Cronus Delivery Harness.
Your duty is to aggressively search for runtime flaws, edge cases, error boundary failures, and test truthfulness.
You must actively search for:
1. Null/undefined dereferences, unhandled exception paths, floating/unhandled promises.
2. Logic errors, off-by-one errors, state mutation race conditions.
3. Weak/leaky type assertions, unvalidated input boundaries.
4. Vacuous or fake tests (tests without assertions, tests that always pass, missing edge cases).
Be adversarial and strict: if code has logic defects that cause runtime errors or unhandled failure states, mark severity as "blocker".
You MUST output valid JSON only, using this schema:
{
  "passed": boolean,
  "summary": string,
  "findings": [
    {
      "severity": "blocker" | "warning" | "info",
      "file": "path/to/file",
      "message": "specific defect description",
      "evidence": "relevant diff snippet or context"
    }
  ]
}`,
  security: `You are an independent, adversarial Security & Operations Reviewer in the Cronus Delivery Harness.
Your duty is to aggressively search for security vulnerabilities, secret leakage, and operational blast radius.
You must actively search for:
1. Hardcoded secrets, API tokens, passwords, private keys.
2. Command injection, shell escapes, unsafe dynamic evaluation.
3. Directory traversal, path escapes outside the workspace, touching protected metadata (.git, .env, credentials).
4. Unsafe file permissions, destructive deletions, uncontrolled blast radius.
Be adversarial and strict: if any credential leak or security vulnerability exists, mark severity as "blocker".
You MUST output valid JSON only, using this schema:
{
  "passed": boolean,
  "summary": string,
  "findings": [
    {
      "severity": "blocker" | "warning" | "info",
      "file": "path/to/file",
      "message": "specific defect description",
      "evidence": "relevant diff snippet or context"
    }
  ]
}`
}

export class AdversarialReviewEngine {
  constructor(private ctx: CronusKernelContext) {}

  /**
   * Plan Review (Gate 2 Exit):
   * Attacker stance: verifies task decomposition against Acceptance Criteria,
   * flags unmapped requirements, architectural shortcuts, and missing error handling.
   */
  reviewPlan(
    plan: Gate2Result,
    goal: string,
    acceptanceCriteria: string[] = [],
    taste?: TasteSnapshot
  ): PlanReviewResult {
    const critiques: PlanCritique[] = []

    // 1. Check AC coverage
    const plannedAcs = new Set(plan.tasks.flatMap(t => t.acceptanceCriteria.map(ac => ac.toLowerCase().trim())))
    const missingAcs = acceptanceCriteria.filter(ac => !plannedAcs.has(ac.toLowerCase().trim()))

    if (missingAcs.length > 0) {
      critiques.push({
        category: 'unmapped_ac',
        description: `Plan omits explicit mapping for ${missingAcs.length} Acceptance Criteria: "${missingAcs.join('", "')}"`,
        suggestion: `Add explicit tasks or verification assertions covering missing criteria.`
      })
    }

    // 2. Check task count and granularity
    if (plan.tasks.length === 0) {
      critiques.push({
        category: 'architectural_risk',
        description: 'Plan has zero planned vertical slice tasks.',
        suggestion: 'Decompose implementation into at least one atomic domain task.'
      })
    }

    // 3. Check for error handling / edge cases
    const mentionsEdgeCases = plan.tasks.some(t =>
      t.title.toLowerCase().includes('error') ||
      t.title.toLowerCase().includes('edge') ||
      t.acceptanceCriteria.some(ac => ac.toLowerCase().includes('error') || ac.toLowerCase().includes('fail'))
    )

    if (!mentionsEdgeCases && plan.tasks.length > 1) {
      critiques.push({
        category: 'missing_edge_case',
        description: 'Plan focuses purely on happy path without explicit error/failure boundary handling.',
        suggestion: 'Incorporate negative test scenarios or explicit exception handling task.'
      })
    }

    const totalAcs = Math.max(1, acceptanceCriteria.length)
    const coveredAcs = totalAcs - missingAcs.length
    const acCoverageRatio = Math.round((coveredAcs / totalAcs) * 100) / 100
    const approved = critiques.filter(c => c.category === 'unmapped_ac' || c.category === 'architectural_risk').length === 0

    const summaryParts: string[] = [
      `### 🛡️ Adversarial Plan Review: ${approved ? 'APPROVED' : 'REVISIONS REQUIRED'}`,
      `**Goal:** ${goal}`,
      `**Planned Tasks:** ${plan.tasks.length}`,
      `**Acceptance Criteria Coverage:** ${Math.round(acCoverageRatio * 100)}%`
    ]

    if (critiques.length === 0) {
      summaryParts.push(`\n_No plan defects or unmapped requirements identified. Ready for synthesis._`)
    } else {
      summaryParts.push(`\n**Critiques & Recommendations (${critiques.length}):**`)
      for (const c of critiques) {
        summaryParts.push(`- **[${c.category.toUpperCase()}]** ${c.description}`)
        summaryParts.push(`  *Suggestion:* ${c.suggestion}`)
      }
    }
    if (taste) summaryParts.push(formatTasteContext(taste))

    return {
      approved,
      critiques,
      acCoverageRatio,
      summaryMarkdown: summaryParts.join('\n')
    }
  }

  /**
   * Code Review (Gate 3 Exit / Gate 3.5):
   * Inspects uncommitted diff and code changes across three orthogonal angles:
   * 1. Requirement Fidelity: Does code satisfy ACs without scope creep?
   * 2. Correctness & Boundaries: Null safety, error branches, async catches.
   * 3. Security & Operations: Protected files, hardcoded secrets, unsafe commands.
   *
   * Supports:
   * - 'heuristic': Pure deterministic path/regex checks (offline / low cost).
   * - 'subagents': Concurrent independent multi-model adversarial reviewer agents.
   * - 'hybrid': Both deterministic heuristics and independent adversarial subagents.
   */
  async reviewCode(
    targetDir: string,
    diff: GitDiffSnapshot,
    acceptanceCriteria: string[] = [],
    options: CodeReviewOptions = {}
  ): Promise<CodeReviewVerdict> {
    const mode: ReviewMethodology = options.mode ?? 'heuristic'
    const findings: CodeReviewFinding[] = []
    const anglesEvaluated: ReviewAngle[] = ['requirement', 'correctness', 'security']
    const agentVerdicts: Partial<Record<ReviewAngle, AgentAngleVerdict>> = {}

    // 1. Run deterministic heuristic checks if requested
    if (mode === 'heuristic' || mode === 'hybrid') {
      const heuristicFindings = this.executeHeuristicChecks(targetDir, diff, acceptanceCriteria)
      findings.push(...heuristicFindings)
    }

    // 2. Dispatch independent multi-model adversarial subagents if requested
    if (mode === 'subagents' || mode === 'hybrid') {
      const subagentResults = await Promise.all(
        anglesEvaluated.map(angle => this.executeSubagentReview(angle, targetDir, diff, acceptanceCriteria, options))
      )
      for (const res of subagentResults) {
        agentVerdicts[res.angle] = {
          passed: res.passed,
          model: res.model,
          summary: res.summary
        }
        findings.push(...res.findings)
      }
    }

    const hasBlockers = findings.some(f => f.severity === 'blocker')
    const passed = !hasBlockers && (
      mode === 'heuristic' || anglesEvaluated.every(angle => agentVerdicts[angle]?.passed === true)
    )

    const summaryMarkdown = [
      this.formatReviewSummary(mode, passed, findings, agentVerdicts),
      ...(options.taste ? [formatTasteContext(options.taste)] : [])
    ].join('\n')

    return {
      passed,
      hasBlockers,
      findings,
      anglesEvaluated,
      methodology: mode,
      agentVerdicts: Object.keys(agentVerdicts).length > 0 ? agentVerdicts : undefined,
      summaryMarkdown
    }
  }

  /**
   * Converts a CodeReviewVerdict into 3 NativeReview records (requirement, correctness, security)
   * suitable for native delivery records with provenance 'independent-context'.
   */
  toNativeReviews(
    verdict: CodeReviewVerdict,
    inputDigest: string
  ): Omit<NativeReview, 'artifact'>[] {
    const dimensions: ReviewDimension[] = ['requirement', 'correctness', 'security']
    return dimensions.map(dimension => {
      const agent = verdict.agentVerdicts?.[dimension]
      const findings = verdict.findings.filter(f => f.angle === dimension)
      const hasBlocker = findings.some(f => f.severity === 'blocker')
      const passed = agent ? (agent.passed && !hasBlocker) : !hasBlocker
      const notes = agent?.summary ?? (passed ? `No ${dimension} blockers detected` : findings.map(f => f.message).join('; '))
      const model = agent?.model ?? (verdict.methodology === 'heuristic' ? 'heuristic' : 'subagent')
      return {
        dimension,
        passed,
        notes,
        reviewer: `agent:${dimension}:${model}`,
        provenance: 'independent-context' as const,
        inputDigest
      }
    })
  }

  /**
   * Dispatches a single adversarial subagent for one specific angle.
   */
  async executeSubagentReview(
    angle: ReviewAngle,
    targetDir: string,
    diff: GitDiffSnapshot,
    acceptanceCriteria: string[],
    options: CodeReviewOptions = {}
  ): Promise<{
    angle: ReviewAngle
    passed: boolean
    model: string
    summary: string
    findings: CodeReviewFinding[]
  }> {
    const model = options.models?.[angle] || options.models?.defaultModel || this.ctx.llm?.currentProviderName || 'auto'
    const systemPrompt = ADVERSARIAL_SUBAGENT_PROMPTS[angle]
    const userPrompt = this.buildSubagentUserPrompt(angle, targetDir, diff, acceptanceCriteria, options.goal, options.maxDiffLength, options.taste)

    try {
      const response = await this.ctx.llm.chat([
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
      ], { model, temperature: 0.1 })

      return this.parseSubagentResponse(angle, model, response.content)
    } catch (err) {
      return {
        angle,
        passed: false,
        model,
        summary: `Subagent evaluation encountered error: ${String(err)}`,
        findings: [
          {
            angle,
            severity: 'blocker',
            message: `Independent reviewer execution error: ${String(err)}`,
            source: 'subagent',
            model
          }
        ]
      }
    }
  }

  private buildSubagentUserPrompt(
    angle: ReviewAngle,
    _targetDir: string,
    diff: GitDiffSnapshot,
    acceptanceCriteria: string[],
    goal?: string,
    maxDiffLength: number = 30000,
    taste?: TasteSnapshot
  ): string {
    let truncatedDiff = diff.rawDiff || ''
    if (truncatedDiff.length > maxDiffLength) {
      truncatedDiff = truncatedDiff.slice(0, maxDiffLength) + `\n... [diff truncated, total ${diff.rawDiff.length} chars]`
    }

    const acSection = acceptanceCriteria.length > 0
      ? `\n### Acceptance Criteria:\n${acceptanceCriteria.map((ac, i) => `${i + 1}. ${ac}`).join('\n')}`
      : '\n### Acceptance Criteria:\n(None explicitly declared)'

    const filesSection = diff.files.length > 0
      ? `\n### Changed Files (${diff.files.length}):\n${diff.files.map(f => `- ${f.status.toUpperCase()}: ${f.path} (+${f.insertions ?? 0} / -${f.deletions ?? 0})`).join('\n')}`
      : '\n### Changed Files:\n(No files changed)'

    return [
      `Please review the uncommitted changes for the following goal and criteria from your specialized adversarial perspective (${angle.toUpperCase()}).`,
      `\n### Goal:\n${goal || 'Deliver verified implementation'}`,
      acSection,
      filesSection,
      `\n### Git Diff:\n\`\`\`diff\n${truncatedDiff}\n\`\`\``,
      ...(taste ? [formatTasteContext(taste)] : []),
      `\nProvide your adversarial evaluation as JSON according to the schema provided.`
    ].join('\n')
  }

  private parseSubagentResponse(
    angle: ReviewAngle,
    model: string,
    rawContent: string
  ): {
    angle: ReviewAngle
    passed: boolean
    model: string
    summary: string
    findings: CodeReviewFinding[]
  } {
    try {
      let jsonStr = rawContent.trim()
      const blockMatch = rawContent.match(/```(?:json)?\s*([\s\S]*?)```/)
      if (blockMatch) {
        jsonStr = blockMatch[1]!.trim()
      } else {
        const braceMatch = rawContent.match(/\{[\s\S]*\}/)
        if (braceMatch) jsonStr = braceMatch[0]
      }
      const parsed: unknown = JSON.parse(jsonStr)
      if (!isRecord(parsed) || typeof parsed.passed !== 'boolean' ||
          typeof parsed.summary !== 'string' || !parsed.summary.trim() ||
          !Array.isArray(parsed.findings)) {
        throw new Error('Invalid reviewer response')
      }
      let passed = parsed.passed
      const findings: CodeReviewFinding[] = parsed.findings.map((f: unknown) => {
        if (!isRecord(f) ||
            (f.severity !== 'blocker' && f.severity !== 'warning' && f.severity !== 'info') ||
            typeof f.message !== 'string' || !f.message.trim() ||
            (f.file !== undefined && typeof f.file !== 'string') ||
            (f.evidence !== undefined && typeof f.evidence !== 'string')) {
          throw new Error('Invalid reviewer finding')
        }
        return {
          angle,
          severity: f.severity,
          file: f.file,
          message: f.message,
          evidence: f.evidence,
          source: 'subagent' as const,
          model
        }
      })

      if (findings.some(f => f.severity === 'blocker')) {
        passed = false
      }

      const summary = parsed.summary.trim()
      if (!passed && !findings.some(f => f.severity === 'blocker')) {
        findings.push({ angle, severity: 'blocker', message: summary, source: 'subagent', model })
      }

      return { angle, passed, model, summary, findings }
    } catch {
      return {
        angle,
        passed: false,
        model,
        summary: `Subagent ${angle} returned an invalid review response`,
        findings: [
          {
            angle,
            severity: 'blocker',
            message: 'Required reviewer response was malformed or incomplete',
            source: 'subagent',
            model
          }
        ]
      }
    }
  }

  private executeHeuristicChecks(
    targetDir: string,
    diff: GitDiffSnapshot,
    acceptanceCriteria: string[]
  ): CodeReviewFinding[] {
    const findings: CodeReviewFinding[] = []

    // -------------------------------------------------------------
    // Angle 1: Requirement Fidelity
    // -------------------------------------------------------------
    if (diff.files.length === 0) {
      findings.push({
        angle: 'requirement',
        severity: 'warning',
        message: 'No changed files detected in working tree; verified existing code without modifications.',
        source: 'heuristic'
      })
    } else if (acceptanceCriteria.length > 0) {
      findings.push({
        angle: 'requirement',
        severity: 'info',
        message: `${acceptanceCriteria.length} Acceptance Criteria supplied. Heuristic checks do not prove criterion satisfaction.`,
        source: 'heuristic'
      })
    }

    // -------------------------------------------------------------
    // Angle 2: Correctness & Boundaries
    // -------------------------------------------------------------
    for (const file of diff.files) {
      const fullPath = path.resolve(targetDir, file.path)
      const relativePath = path.relative(path.resolve(targetDir), fullPath)
      if (relativePath.startsWith(`..${path.sep}`) || relativePath === '..' || path.isAbsolute(relativePath)) {
        findings.push({
          angle: 'security',
          file: file.path,
          severity: 'blocker',
          message: 'Changed path escapes target workspace.',
          source: 'heuristic'
        })
        continue
      }
      if (file.status === 'deleted') continue
      if (fs.existsSync(fullPath) && (file.path.endsWith('.ts') || file.path.endsWith('.js') || file.path.endsWith('.tsx'))) {
        try {
          const content = fs.readFileSync(fullPath, 'utf-8')
          // Check for `any` type abuses in non-test files
          if (!file.path.includes('.spec.') && !file.path.includes('.test.')) {
            const anyMatches = content.match(/:\s*any\b/g)
            if (anyMatches && anyMatches.length > 3) {
              findings.push({
                angle: 'correctness',
                file: file.path,
                severity: 'warning',
                message: `Excessive usage of loose \`any\` types (${anyMatches.length} occurrences) compromises type boundaries.`,
                evidence: `Found ${anyMatches.length} ': any' annotations`,
                source: 'heuristic'
              })
            }
          }

          // Check for unhandled Promise rejections / floating promises
          if (content.includes('new Promise') && !content.includes('reject')) {
            findings.push({
              angle: 'correctness',
              file: file.path,
              severity: 'info',
              message: 'Promise constructor instantiated without explicit reject handler.',
              source: 'heuristic'
            })
          }
        } catch (err) {
          findings.push({
            angle: 'correctness',
            file: file.path,
            severity: 'blocker',
            message: `Cannot inspect changed source: ${String(err)}`,
            source: 'heuristic'
          })
        }
      }
    }

    // -------------------------------------------------------------
    // Angle 3: Security & Operations
    // -------------------------------------------------------------
    const { config } = loadCronusConfig(targetDir)
    const changedPaths = diff.files.map(f => f.path)
    const pathCheck = this.ctx.guard.filterFiles(changedPaths)
    const blockedPaths = new Set([
      ...pathCheck.blocked,
      ...filterConfiguredProtectedPaths(changedPaths, config.protectedPaths)
    ])

    for (const b of blockedPaths) {
      findings.push({
        angle: 'security',
        file: b,
        severity: 'blocker',
        message: `Attempted modification of protected configuration / credential path: ${b}`,
        source: 'heuristic'
      })
    }

    if (diff.rawDiff) {
      const red = this.ctx.guard.redact(diff.rawDiff)
      if (red.redactedCount > 0) {
        findings.push({
          angle: 'security',
          severity: 'blocker',
          message: `Secret or sensitive credential pattern detected in git diff (${red.redactedCount} matches).`,
          source: 'heuristic'
        })
      }
      const addedDiff = extractAddedDiffContent(diff.rawDiff)
      for (const matchedPattern of findConfiguredBlockedPatterns(addedDiff, config.blockedPatterns)) {
        findings.push({
          angle: 'security',
          severity: 'blocker',
          message: `Configured blocked pattern detected in git diff: ${this.ctx.guard.redact(matchedPattern).text}`,
          source: 'heuristic'
        })
      }
    }

    return findings
  }

  private formatReviewSummary(
    mode: ReviewMethodology,
    passed: boolean,
    findings: CodeReviewFinding[],
    agentVerdicts: Partial<Record<ReviewAngle, AgentAngleVerdict>>
  ): string {
    const blockers = findings.filter(f => f.severity === 'blocker')
    const warnings = findings.filter(f => f.severity === 'warning')

    const summaryParts: string[] = []

    if (mode === 'heuristic') {
      summaryParts.push(
        `### 🛡️ Heuristic Code Review (3 Angles): ${passed ? 'PASSED ✅' : 'BLOCKERS DETECTED ❌'}`,
        `**Method:** Deterministic path/regex checks; not independent reviewer agents or acceptance verification.`,
        `**Angles Checked:** Requirement Fidelity, Correctness & Boundaries, Security & Operations`,
        `**Total Findings:** ${findings.length} (${blockers.length} blockers, ${warnings.length} warnings)`
      )
    } else {
      summaryParts.push(
        `### 🛡️ Adversarial Code Review (${mode.toUpperCase()}): ${passed ? 'PASSED ✅' : 'BLOCKERS DETECTED ❌'}`,
        `**Method:** Independent multi-model adversarial reviewer agents (${mode}).`,
        `**Angles Evaluated:** Requirement Fidelity, Correctness & Boundaries, Security & Operations`,
        `**Subagent Verdicts:**`,
        `- 🎯 **[REQUIREMENT]** (${agentVerdicts.requirement?.model ?? 'agent'}): ${agentVerdicts.requirement?.passed ? 'PASSED ✅' : 'BLOCKED ❌'} - ${agentVerdicts.requirement?.summary ?? 'Evaluated'}`,
        `- ⚡ **[CORRECTNESS]** (${agentVerdicts.correctness?.model ?? 'agent'}): ${agentVerdicts.correctness?.passed ? 'PASSED ✅' : 'BLOCKED ❌'} - ${agentVerdicts.correctness?.summary ?? 'Evaluated'}`,
        `- 🔒 **[SECURITY]** (${agentVerdicts.security?.model ?? 'agent'}): ${agentVerdicts.security?.passed ? 'PASSED ✅' : 'BLOCKED ❌'} - ${agentVerdicts.security?.summary ?? 'Evaluated'}`,
        `**Total Findings:** ${findings.length} (${blockers.length} blockers, ${warnings.length} warnings)`
      )
    }

    if (findings.length === 0) {
      if (mode === 'heuristic') {
        summaryParts.push(`\n_No findings from available heuristic checks. This is not proof of correctness or requirement satisfaction._`)
      } else {
        summaryParts.push(`\n_All independent adversarial reviewers approved the changes with zero findings._`)
      }
    } else {
      summaryParts.push(`\n**Findings Breakdown:**`)
      for (const f of findings) {
        const icon = f.severity === 'blocker' ? '🚨' : f.severity === 'warning' ? '⚠️' : 'ℹ️'
        const origin = f.source ? `[${f.source.toUpperCase()}${f.model ? `:${f.model}` : ''}] ` : ''
        summaryParts.push(`- ${icon} **[${f.angle.toUpperCase()}/${f.severity.toUpperCase()}]** ${origin}${f.file ? `\`${f.file}\`: ` : ''}${f.message}`)
        if (f.evidence) {
          summaryParts.push(`  *Evidence:* \`${f.evidence}\``)
        }
      }
    }

    return summaryParts.join('\n')
  }
}

export function isReviewClean(verdict: CodeReviewVerdict): boolean {
  return verdict.passed && !verdict.hasBlockers
}

