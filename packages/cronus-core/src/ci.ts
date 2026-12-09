import fs from 'node:fs'
import path from 'node:path'
import { CronusKernelContext } from './kernel.js'
import { DeliveryPipeline, AuditResult } from './delivery-pipeline.js'
import { VerificationReport } from '@cronus/self-verifier'
import { writeFileAtomically } from '@cronus/evidence'
import { loadCronusConfig } from './config.js'
import { DeliveryHistoryTracker } from './history.js'

export interface CiRunResult {
  passed: boolean
  audit: AuditResult
  verification: VerificationReport
  reportPath: string
  githubSummaryWritten: boolean
}

export class CronusCiRunner {
  private pipeline: DeliveryPipeline

  constructor(private ctx: CronusKernelContext) {
    this.pipeline = new DeliveryPipeline(ctx)
  }

  /**
   * Executes the strict CI quality gate:
   * 1. Pre-flight security & secret audit (Gate 3)
   * 2. Comprehensive typecheck and test suites verification (Gate 4)
   * 3. Emits GitHub Actions annotations and step summary if running in CI
   * 4. Saves structured CI results to .cronus-evidence/ci-report.json
   */
  async run(targetDir: string = process.cwd()): Promise<CiRunResult> {
    const resolvedTarget = path.resolve(targetDir)
    const { config } = loadCronusConfig(resolvedTarget)

    console.log(`🚀 [Cronus CI Runner] Running quality gates in: ${resolvedTarget}`)

    // 1. Gate 3 Pre-flight Audit
    console.log(`🛡️  [CI Gate 3] Auditing uncommitted changes for secrets and protected paths...`)
    const audit = await this.pipeline.executeAudit(resolvedTarget)

    if (!audit.safe) {
      for (const issue of audit.issues) {
        this.emitCiAnnotation('error', issue)
      }
    }

    // 2. Gate 4 Verification
    console.log(`🧪 [CI Gate 4] Verifying typecheck and test suites...`)
    const verification = await this.ctx.verifier.verify({
      cwd: resolvedTarget,
      stages: config.stages ?? ['typecheck', 'test']
    })

    if (!verification.ok) {
      for (const diag of verification.tsDiagnostics) {
        this.emitCiAnnotation('error', diag.message, {
          file: diag.file,
          line: diag.line
        })
      }
      for (const fail of verification.testFailures) {
        this.emitCiAnnotation('error', `Test failed: ${fail.testName} (${fail.message})`, {
          file: fail.suite
        })
      }
    }

    const passed = audit.safe && verification.ok

    // 3. Record in delivery history
    DeliveryHistoryTracker.recordRun(resolvedTarget, {
      goal: 'CI Quality Gate Pipeline',
      passed,
      totalDurationMs: verification.totalDurationMs,
      tsErrorsCount: verification.tsDiagnostics.length,
      testFailuresCount: verification.testFailures.length,
      changedFilesCount: audit.changedFiles.length,
      ...(!audit.safe && audit.issues.length > 0 ? { blockers: audit.issues } : {})
    })

    // 4. Save CI report
    const evidenceDir = path.isAbsolute(config.evidenceDir || '.cronus-evidence')
      ? config.evidenceDir!
      : path.resolve(resolvedTarget, config.evidenceDir || '.cronus-evidence')
    const ciReport = {
      passed,
      timestamp: new Date().toISOString(),
      targetDir: resolvedTarget,
      audit: {
        safe: audit.safe,
        issues: audit.issues,
        changedFiles: audit.changedFiles,
        secretsCount: audit.secretsCount
      },
      verification: {
        ok: verification.ok,
        totalDurationMs: verification.totalDurationMs,
        stages: verification.stages,
        tsErrorsCount: verification.tsDiagnostics.length,
        testFailuresCount: verification.testFailures.length,
        summary: verification.summary
      }
    }

    const reportPath = writeFileAtomically(evidenceDir, 'ci-report.json', JSON.stringify(ciReport, null, 2) + '\n', { mode: 0o600 })

    // 5. Write to $GITHUB_STEP_SUMMARY if available
    let githubSummaryWritten = false
    const githubSummaryFile = process.env['GITHUB_STEP_SUMMARY']
    if (githubSummaryFile) {
      try {
        const markdown = this.generateSummaryMarkdown(ciReport)
        fs.appendFileSync(githubSummaryFile, markdown + '\n', 'utf-8')
        githubSummaryWritten = true
      } catch (err) {
        console.warn(`[CI Runner] Could not write to GITHUB_STEP_SUMMARY: ${String(err)}`)
      }
    }

    return {
      passed,
      audit,
      verification,
      reportPath,
      githubSummaryWritten
    }
  }

  /**
   * Emits workflow annotation for GitHub Actions / GitLab CI.
   */
  private emitCiAnnotation(level: 'error' | 'warning' | 'notice', message: string, opts?: { file?: string; line?: number }): void {
    if (process.env['GITHUB_ACTIONS']) {
      const parts: string[] = []
      if (opts?.file) parts.push(`file=${opts.file}`)
      if (opts?.line) parts.push(`line=${opts.line}`)
      const params = parts.length > 0 ? ` ${parts.join(',')}` : ''
      console.log(`::${level}${params}::${message}`)
    } else {
      const prefix = level === 'error' ? '❌' : level === 'warning' ? '⚠️' : 'ℹ️'
      const loc = opts?.file ? ` [${opts.file}${opts.line ? `:${opts.line}` : ''}]` : ''
      console.log(`${prefix}${loc} ${message}`)
    }
  }

  formatCiSummary(report: any): string {
    return this.generateSummaryMarkdown(report)
  }

  private generateSummaryMarkdown(report: any): string {
    return [
      `# Cronus SDLC Quality Gate Report`,
      `\n**Overall Status:** ${report.passed ? '🟢 PASSED' : '🔴 FAILED'}`,
      `**Timestamp:** ${report.timestamp}`,
      `**Duration:** ${report.verification.totalDurationMs}ms`,
      `\n## Gate Results`,
      `| Gate | Check | Status | Details |`,
      `| :--- | :--- | :--- | :--- |`,
      `| Gate 3 | Secret & Path Audit | ${report.audit.safe ? '✅ Pass' : '❌ Fail'} | ${report.audit.issues.length} issues |`,
      `| Gate 4 | TypeScript Verification | ${report.verification.tsErrorsCount === 0 ? '✅ Clean' : '❌ Errors'} | ${report.verification.tsErrorsCount} diagnostic errors |`,
      `| Gate 4 | Test Suite Verification | ${report.verification.testFailuresCount === 0 ? '✅ Clean' : '❌ Failures'} | ${report.verification.testFailuresCount} failed tests |`
    ].join('\n')
  }
}
