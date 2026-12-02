import fs from 'node:fs'
import path from 'node:path'
import { GitDiffSnapshot } from './git-diff-collector.js'

export interface VerificationSummaryData {
  passed: boolean
  totalDurationMs: number
  stages: {
    typecheck?: { passed: boolean; durationMs: number }
    lint?: { passed: boolean; durationMs: number }
    test?: { passed: boolean; durationMs: number; testsRun?: number; testsPassed?: number }
  }
  summaryText: string
}

export interface SignoffOptions {
  taskGoal: string
  clientName?: string
  diffSnapshot: GitDiffSnapshot
  verification: VerificationSummaryData
  acceptanceCriteria?: string[]
  acceptanceEvidence?: AcceptanceCriterionEvidence[]
  outputDir?: string
  reportFilename?: string
}

export interface AcceptanceCriterionEvidence {
  criterion: string
  outcome: 'PASS' | 'FAIL' | 'UNVERIFIED'
  evidence?: string[]
}

export class SignoffGenerator {
  static formatSignoffBadge(passed: boolean): string {
    return passed ? '🟢 PASSED & VERIFIED' : '🔴 VERIFICATION FAILED'
  }

  generateReportMarkdown(options: SignoffOptions): string {
    const lines: string[] = []
    const now = new Date().toISOString()
    const client = options.clientName ?? 'Enterprise Client'
    const criteria = (options.acceptanceCriteria ?? []).map(criterion => {
      const records = (options.acceptanceEvidence ?? []).filter(record => record.criterion === criterion)
      const record = records.length === 1 ? records[0] : undefined
      const references = record?.evidence
      const evidence = Array.isArray(references) ? references.filter(ref => typeof ref === 'string' && ref.trim().length > 0) : []
      const outcome = records.some(entry => entry.outcome === 'FAIL') ? 'FAIL'
        : record?.outcome === 'PASS' && evidence.length > 0 ? 'PASS' : 'UNVERIFIED'
      return { criterion, outcome, evidence }
    })
    const stagesRun = Object.values(options.verification.stages).filter(stage => stage !== undefined)
    const verificationPassed = options.verification.passed && stagesRun.length > 0 && stagesRun.every(stage => stage.passed)
    const statusBadge = !options.verification.passed || stagesRun.some(stage => !stage.passed) || criteria.some(ac => ac.outcome === 'FAIL')
      ? '🔴 VERIFICATION FAILED'
      : verificationPassed && criteria.length > 0 && criteria.every(ac => ac.outcome === 'PASS')
        ? '🟢 PASSED & VERIFIED'
        : '🟡 UNVERIFIED — acceptance or verification evidence incomplete'

    lines.push(`# Cronus Delivery Signoff Package`)
    lines.push(`\n**Client:** ${client}`)
    lines.push(`**Mission / Goal:** ${options.taskGoal}`)
    lines.push(`**Date:** \`${now}\``)
    lines.push(`**Git Branch:** \`${options.diffSnapshot.branch}\` | **Commit:** \`${options.diffSnapshot.commitSha.slice(0, 8)}\``)
    lines.push(`**Delivery Status:** ${statusBadge}\n`)

    lines.push(`---`)
    lines.push(`## 1. Executive Summary & Verification Proof\n`)
    lines.push(`| Stage | Status | Duration |`)
    lines.push(`| :--- | :--- | :--- |`)

    const stages = options.verification.stages
    if (stages.typecheck) {
      lines.push(`| **Typecheck** | ${stages.typecheck.passed ? '✅ Passed' : '❌ Failed'} | ${stages.typecheck.durationMs}ms |`)
    }
    if (stages.lint) {
      lines.push(`| **Linter** | ${stages.lint.passed ? '✅ Passed' : '❌ Failed'} | ${stages.lint.durationMs}ms |`)
    }
    if (stages.test) {
      lines.push(`| **Automated Test Suite** | ${stages.test.passed ? '✅ Passed' : '❌ Failed'} | ${stages.test.durationMs}ms |`)
    }
    lines.push(`\n**Overall Verification Note:** ${options.verification.summaryText}\n`)

    lines.push(`---`)
    lines.push(`## 2. Acceptance Criteria Verification Checklist\n`)
    if (criteria.length > 0) {
      for (const ac of criteria) {
        lines.push(`- [${ac.outcome === 'PASS' ? 'x' : ' '}] **${ac.outcome}** ${ac.criterion}`)
        lines.push(`  Evidence: ${ac.evidence.length > 0 ? ac.evidence.map(ref => `\`${ref}\``).join(', ') : 'None supplied'}`)
      }
    } else {
      lines.push(`- [ ] **UNVERIFIED** No acceptance criteria or criterion-specific evidence supplied.`)
    }

    lines.push(`\n---`)
    lines.push(`## 3. Surgical Scope of Changes\n`)
    lines.push(`**Total Files Changed:** ${options.diffSnapshot.files.length}`)
    lines.push(`**Line Stats:** +${options.diffSnapshot.totalInsertions} / -${options.diffSnapshot.totalDeletions}\n`)

    if (options.diffSnapshot.files.length > 0) {
      lines.push(`| File Path | Status | + Lines | - Lines |`)
      lines.push(`| :--- | :--- | :--- | :--- |`)
      for (const f of options.diffSnapshot.files) {
        lines.push(`| \`${f.path}\` | \`${f.status}\` | +${f.insertions ?? 0} | -${f.deletions ?? 0} |`)
      }
    } else {
      lines.push(`_No uncommitted changes in current working directory._`)
    }

    if (options.diffSnapshot.rawDiff) {
      lines.push(`\n<details><summary><b>Git Diff Snapshot (${options.diffSnapshot.files.length} changed files)</b></summary>\n`)
      lines.push(`### Git Diff Snapshot:`)
      lines.push('```diff')
      const diffLines = options.diffSnapshot.rawDiff.split('\n')
      // Cap at 200 lines to avoid overly massive reports
      if (diffLines.length > 200) {
        lines.push(diffLines.slice(0, 200).join('\n'))
        lines.push(`\n... [truncated ${diffLines.length - 200} lines of diff] ...`)
      } else {
        lines.push(options.diffSnapshot.rawDiff)
      }
      lines.push('```')
      lines.push('\n</details>')
    }

    lines.push(`\n---`)
    lines.push(`\n*Generated autonomously by Cronus SDLC Harness on Cordis Micro-Kernel.*`)

    return lines.join('\n')
  }

  saveReport(options: SignoffOptions, targetDir?: string): { reportPath: string; content: string } {
    const outputDir = targetDir ?? options.outputDir ?? '.cronus-evidence'
    const filename = options.reportFilename ?? 'DELIVERY_SIGNOFF.md'

    if (!fs.existsSync(outputDir)) {
      fs.mkdirSync(outputDir, { recursive: true })
    }

    const content = this.generateReportMarkdown(options)
    const reportPath = path.join(outputDir, filename)
    fs.writeFileSync(reportPath, content, 'utf-8')

    return { reportPath, content }
  }
}

export function isSignoffReportClean(reportMarkdown: string): boolean {
  return reportMarkdown.includes('🟢 PASSED & VERIFIED') && !reportMarkdown.includes('🔴 VERIFICATION FAILED') && !reportMarkdown.includes('| FAIL |')
}

export function countCriteriaOutcomes(criteria: AcceptanceCriterionEvidence[]): { passed: number; failed: number; unverified: number } {
  let passed = 0
  let failed = 0
  let unverified = 0
  for (const c of criteria) {
    if (c.outcome === 'PASS') passed++
    else if (c.outcome === 'FAIL') failed++
    else unverified++
  }
  return { passed, failed, unverified }
}

export function isSignoffFullyPassed(badgeText: string): boolean {
  return badgeText.includes('🟢 PASSED & VERIFIED')
}


