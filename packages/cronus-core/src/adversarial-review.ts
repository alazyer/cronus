import fs from 'node:fs'
import path from 'node:path'
import { CronusKernelContext } from './kernel.js'
import { Gate2Result } from './delivery-pipeline.js'
import { GitDiffSnapshot } from '@cronus/evidence'

export type ReviewAngle = 'requirement' | 'correctness' | 'security'
export type ReviewFindingSeverity = 'blocker' | 'warning' | 'info'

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
}

export interface CodeReviewVerdict {
  passed: boolean
  hasBlockers: boolean
  findings: CodeReviewFinding[]
  anglesEvaluated: ReviewAngle[]
  summaryMarkdown: string
  methodology?: 'heuristic'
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
    acceptanceCriteria: string[] = []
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
   */
  async reviewCode(
    targetDir: string,
    diff: GitDiffSnapshot,
    acceptanceCriteria: string[] = []
  ): Promise<CodeReviewVerdict> {
    const findings: CodeReviewFinding[] = []
    const anglesEvaluated: ReviewAngle[] = ['requirement', 'correctness', 'security']

    // -------------------------------------------------------------
    // Angle 1: Requirement Fidelity
    // -------------------------------------------------------------
    if (diff.files.length === 0) {
      findings.push({
        angle: 'requirement',
        severity: 'warning',
        message: 'No changed files detected in working tree; verified existing code without modifications.'
      })
    } else if (acceptanceCriteria.length > 0) {
      findings.push({
        angle: 'requirement',
        severity: 'info',
        message: `${acceptanceCriteria.length} Acceptance Criteria supplied. Heuristic checks do not prove criterion satisfaction.`
      })
    }

    // -------------------------------------------------------------
    // Angle 2: Correctness & Boundaries
    // -------------------------------------------------------------
    for (const file of diff.files) {
      const fullPath = path.resolve(targetDir, file.path)
      const relativePath = path.relative(path.resolve(targetDir), fullPath)
      if (relativePath.startsWith(`..${path.sep}`) || relativePath === '..' || path.isAbsolute(relativePath)) {
        findings.push({ angle: 'security', file: file.path, severity: 'blocker', message: 'Changed path escapes target workspace.' })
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
                evidence: `Found ${anyMatches.length} ': any' annotations`
              })
            }
          }

          // Check for unhandled Promise rejections / floating promises
          if (content.includes('new Promise') && !content.includes('reject')) {
            findings.push({
              angle: 'correctness',
              file: file.path,
              severity: 'info',
              message: 'Promise constructor instantiated without explicit reject handler.'
            })
          }
        } catch (err) {
          findings.push({
            angle: 'correctness', file: file.path, severity: 'blocker',
            message: `Cannot inspect changed source: ${String(err)}`
          })
        }
      }
    }

    // -------------------------------------------------------------
    // Angle 3: Security & Operations
    // -------------------------------------------------------------
    const changedPaths = diff.files.map(f => f.path)
    const pathCheck = this.ctx.guard.filterFiles(changedPaths)

    for (const b of pathCheck.blocked) {
      findings.push({
        angle: 'security',
        file: b,
        severity: 'blocker',
        message: `Attempted modification of protected configuration / credential path: ${b}`
      })
    }

    if (diff.rawDiff) {
      const red = this.ctx.guard.redact(diff.rawDiff)
      if (red.redactedCount > 0) {
        findings.push({
          angle: 'security',
          severity: 'blocker',
          message: `Secret or sensitive credential pattern detected in git diff (${red.redactedCount} matches).`
        })
      }
    }

    const hasBlockers = findings.some(f => f.severity === 'blocker')
    const passed = !hasBlockers

    const summaryParts: string[] = [
      `### 🛡️ Heuristic Code Review (3 Angles): ${passed ? 'PASSED ✅' : 'BLOCKERS DETECTED ❌'}`,
      `**Method:** Deterministic path/regex checks; not independent reviewer agents or acceptance verification.`,
      `**Angles Checked:** Requirement Fidelity, Correctness & Boundaries, Security & Operations`,
      `**Total Findings:** ${findings.length} (${findings.filter(f => f.severity === 'blocker').length} blockers, ${findings.filter(f => f.severity === 'warning').length} warnings)`
    ]

    if (findings.length === 0) {
      summaryParts.push(`\n_No findings from available heuristic checks. This is not proof of correctness or requirement satisfaction._`)
    } else {
      summaryParts.push(`\n**Findings Breakdown:**`)
      for (const f of findings) {
        const icon = f.severity === 'blocker' ? '🚨' : f.severity === 'warning' ? '⚠️' : 'ℹ️'
        summaryParts.push(`- ${icon} **[${f.angle.toUpperCase()}/${f.severity.toUpperCase()}]** ${f.file ? `\`${f.file}\`: ` : ''}${f.message}`)
        if (f.evidence) {
          summaryParts.push(`  *Evidence:* \`${f.evidence}\``)
        }
      }
    }

    return {
      passed,
      hasBlockers,
      findings,
      anglesEvaluated,
      methodology: 'heuristic',
      summaryMarkdown: summaryParts.join('\n')
    }
  }
}
