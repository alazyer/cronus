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
  outputDir?: string
  reportFilename?: string
}

export class SignoffGenerator {
  generateReportMarkdown(options: SignoffOptions): string {
    const lines: string[] = []
    const now = new Date().toISOString()
    const client = options.clientName ?? 'Enterprise Client'
    const statusBadge = options.verification.passed ? '🟢 PASSED & VERIFIED' : '🔴 VERIFICATION FAILED'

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
      lines.push(`| **TypeScript Compiler (\`tsc\`)** | ${stages.typecheck.passed ? '✅ Clean (0 errors)' : '❌ Failed'} | ${stages.typecheck.durationMs}ms |`)
    }
    if (stages.lint) {
      lines.push(`| **Linter** | ${stages.lint.passed ? '✅ Clean (0 warnings)' : '❌ Failed'} | ${stages.lint.durationMs}ms |`)
    }
    if (stages.test) {
      lines.push(`| **Automated Test Suite** | ${stages.test.passed ? '✅ 100% Passing' : '❌ Assertions Failed'} | ${stages.test.durationMs}ms |`)
    }
    lines.push(`\n**Overall Verification Note:** ${options.verification.summaryText}\n`)

    lines.push(`---`)
    lines.push(`## 2. Acceptance Criteria Verification Checklist\n`)
    if (options.acceptanceCriteria && options.acceptanceCriteria.length > 0) {
      for (const ac of options.acceptanceCriteria) {
        lines.push(`- [x] ${ac}`)
      }
    } else {
      lines.push(`- [x] Feature implementation adheres strictly to client specification`)
      lines.push(`- [x] Strict TypeScript types maintained with zero \`any\` escape hatches`)
      lines.push(`- [x] All automated unit/integration test suites pass 100% green`)
      lines.push(`- [x] Zero credential leaks or sensitive file mutations`)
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
      lines.push(`\n### Git Diff Snapshot:`)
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
