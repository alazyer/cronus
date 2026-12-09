import fs from 'node:fs'
import path from 'node:path'
import { CronusKernelContext } from './kernel.js'
import { DeliveryPipeline, AuditResult } from './delivery-pipeline.js'
import { VerificationReport, StageResult } from '@cronus/self-verifier'
import { resolveSafeDirectory, writeFileAtomically } from '@cronus/evidence'
import { loadCronusConfig } from './config.js'
import { DeliveryHistoryTracker } from './history.js'

function escapeActionsData(value: string): string {
  return value
    .replace(/%/g, '%25')
    .replace(/\r/g, '%0D')
    .replace(/\n/g, '%0A')
}

function escapeActionsProperty(value: string): string {
  return escapeActionsData(value)
    .replace(/:/g, '%3A')
    .replace(/,/g, '%2C')
}

function appendSafeStepSummary(summaryFile: string, content: string): void {
  if (typeof summaryFile !== 'string' || !summaryFile.trim() || summaryFile.includes('\0')) {
    throw new Error('GITHUB_STEP_SUMMARY must be a non-empty path')
  }
  const resolved = path.resolve(summaryFile.trim())
  const safeParent = resolveSafeDirectory(path.dirname(resolved), false)
  const targetPath = path.join(safeParent, path.basename(resolved))
  const existing = fs.lstatSync(targetPath, { throwIfNoEntry: false })
  if (existing && !existing.isFile()) {
    throw new Error('GITHUB_STEP_SUMMARY target is not a regular file')
  }
  let fd: number | undefined
  try {
    fd = fs.openSync(
      targetPath,
      fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW,
      0o600
    )
    if (!fs.fstatSync(fd).isFile()) {
      throw new Error('GITHUB_STEP_SUMMARY file descriptor is not a regular file')
    }
    fs.writeFileSync(fd, content, 'utf-8')
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd) } catch { /* ignore */ }
    }
  }
}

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
      const stageEntries = Object.values(verification.stages)
      for (const stage of stageEntries) {
        if (!stage || stage.passed) continue
        if (stage.stage === 'typecheck' && verification.tsDiagnostics.length > 0) continue
        if (stage.stage === 'test' && verification.testFailures.length > 0) continue
        const detail = (stage.stderr || stage.stdout || verification.summary || 'Stage verification failed').trim()
        this.emitCiAnnotation('error', `Stage "${stage.stage}" failed: ${detail}`)
      }
      if (stageEntries.length === 0 && verification.tsDiagnostics.length === 0 && verification.testFailures.length === 0) {
        this.emitCiAnnotation('error', verification.summary || 'Verification failed')
      }
    }

    const passed = audit.safe && verification.ok
    const redactText = (text: string): string => this.ctx.guard.redact(text).text
    const sanitizedIssues = audit.issues.map(redactText)
    const sanitizedStages: Record<string, StageResult> = {}
    for (const [stageKey, stageVal] of Object.entries(verification.stages ?? {})) {
      if (!stageVal) continue
      sanitizedStages[stageKey] = {
        ...stageVal,
        ...(typeof stageVal.command === 'string' ? { command: redactText(stageVal.command) } : {}),
        ...(typeof stageVal.stdout === 'string' ? { stdout: redactText(stageVal.stdout) } : {}),
        ...(typeof stageVal.stderr === 'string' ? { stderr: redactText(stageVal.stderr) } : {})
      }
    }

    // 3. Record in delivery history
    DeliveryHistoryTracker.recordRun(resolvedTarget, {
      goal: 'CI Quality Gate Pipeline',
      passed,
      totalDurationMs: verification.totalDurationMs,
      tsErrorsCount: verification.tsDiagnostics.length,
      testFailuresCount: verification.testFailures.length,
      changedFilesCount: audit.changedFiles.length,
      ...(!audit.safe && sanitizedIssues.length > 0 ? { blockers: sanitizedIssues } : {})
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
        issues: sanitizedIssues,
        changedFiles: audit.changedFiles,
        secretsCount: audit.secretsCount
      },
      verification: {
        ok: verification.ok,
        totalDurationMs: verification.totalDurationMs,
        stages: sanitizedStages,
        tsErrorsCount: verification.tsDiagnostics.length,
        testFailuresCount: verification.testFailures.length,
        summary: redactText(verification.summary ?? '')
      }
    }

    const reportPath = writeFileAtomically(evidenceDir, 'ci-report.json', JSON.stringify(ciReport, null, 2) + '\n', { mode: 0o600 })

    // 5. Write to $GITHUB_STEP_SUMMARY if available
    let githubSummaryWritten = false
    const githubSummaryFile = process.env['GITHUB_STEP_SUMMARY']
    if (githubSummaryFile) {
      try {
        const markdown = this.generateSummaryMarkdown(ciReport)
        appendSafeStepSummary(githubSummaryFile, markdown + '\n')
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
    const safeMessage = this.ctx.guard.redact(message).text
    const safeFile = opts?.file ? this.ctx.guard.redact(opts.file).text : undefined
    if (process.env['GITHUB_ACTIONS']) {
      const parts: string[] = []
      if (safeFile) parts.push(`file=${escapeActionsProperty(safeFile)}`)
      if (opts?.line !== undefined && Number.isFinite(opts.line)) parts.push(`line=${escapeActionsProperty(String(opts.line))}`)
      const params = parts.length > 0 ? ` ${parts.join(',')}` : ''
      console.log(`::${level}${params}::${escapeActionsData(safeMessage)}`)
    } else {
      const prefix = level === 'error' ? '❌' : level === 'warning' ? '⚠️' : 'ℹ️'
      const cleanFile = safeFile ? safeFile.replace(/[\r\n]+/g, ' ') : undefined
      const loc = cleanFile ? ` [${cleanFile}${opts?.line ? `:${opts.line}` : ''}]` : ''
      console.log(`${prefix}${loc} ${safeMessage.replace(/[\r\n]+/g, ' ')}`)
    }
  }

  formatCiSummary(report: any): string {
    return this.generateSummaryMarkdown(report)
  }

  private generateSummaryMarkdown(report: any): string {
    const stages = report?.verification?.stages ?? {}
    const tsStage = stages.typecheck
    const lintStage = stages.lint
    const testStage = stages.test
    const tsErrorsCount = Number(report?.verification?.tsErrorsCount ?? 0)
    const testFailuresCount = Number(report?.verification?.testFailuresCount ?? 0)
    const verificationOk = Boolean(report?.verification?.ok ?? report?.passed)

    const tsPassed = tsStage ? Boolean(tsStage.passed) && tsErrorsCount === 0 : tsErrorsCount === 0 && verificationOk
    const tsDetail = tsErrorsCount > 0 || tsPassed ? `${tsErrorsCount} diagnostic errors` : 'Typecheck stage failed'

    const testPassed = testStage ? Boolean(testStage.passed) && testFailuresCount === 0 : testFailuresCount === 0 && verificationOk
    const testDetail = testFailuresCount > 0 || testPassed ? `${testFailuresCount} failed tests` : 'Test stage failed'

    const rows = [
      `| Gate 3 | Secret & Path Audit | ${report.audit.safe ? '✅ Pass' : '❌ Fail'} | ${report.audit.issues.length} issues |`,
      `| Gate 4 | TypeScript Verification | ${tsPassed ? '✅ Clean' : '❌ Errors'} | ${tsDetail} |`
    ]
    if (lintStage !== undefined) {
      const lintPassed = Boolean(lintStage.passed)
      rows.push(`| Gate 4 | Linter Verification | ${lintPassed ? '✅ Clean' : '❌ Errors'} | ${lintPassed ? '0 lint errors' : 'Lint stage failed'} |`)
    }
    rows.push(`| Gate 4 | Test Suite Verification | ${testPassed ? '✅ Clean' : '❌ Failures'} | ${testDetail} |`)

    return [
      `# Cronus SDLC Quality Gate Report`,
      `\n**Overall Status:** ${report.passed ? '🟢 PASSED' : '🔴 FAILED'}`,
      `**Timestamp:** ${report.timestamp}`,
      `**Duration:** ${report.verification.totalDurationMs}ms`,
      `\n## Gate Results`,
      `| Gate | Check | Status | Details |`,
      `| :--- | :--- | :--- | :--- |`,
      ...rows
    ].join('\n')
  }
}
