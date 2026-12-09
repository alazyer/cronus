import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { PathProtector, SecretRedactor } from '@cronus/guard'
import { GitDiffSnapshot } from './git-diff-collector.js'

const redactor = new SecretRedactor()
const pathProtector = new PathProtector()

function redactText(value: string): string {
  return redactor.redact(value).text
}

function sanitizeInline(value: string): string {
  const collapsed = redactText(value).replace(/[\r\n\u2028\u2029]+/g, ' ').trim()
  return redactText(collapsed)
}

function maxBacktickRun(value: string): number {
  let max = 0
  let current = 0
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) === 96) {
      current++
      if (current > max) max = current
    } else {
      current = 0
    }
  }
  return max
}

function codeSpan(value: string, escapePipe = false): string {
  let clean = sanitizeInline(value)
  if (escapePipe) clean = clean.replace(/\|/g, '\\|')
  if (clean.length === 0) return '` `'
  const maxRun = maxBacktickRun(clean)
  const fence = '`'.repeat(maxRun + 1)
  const needsPad = clean.startsWith('`') || clean.endsWith('`') || (clean.startsWith(' ') && clean.endsWith(' '))
  return needsPad ? `${fence} ${clean} ${fence}` : `${fence}${clean}${fence}`
}

function diffFence(content: string): string {
  return '`'.repeat(Math.max(3, maxBacktickRun(content) + 1))
}

const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i

export function isSafeReportFilename(filename: string): boolean {
  if (typeof filename !== 'string') return false
  const trimmed = filename.trim()
  if (!trimmed || trimmed !== filename) return false
  if (trimmed.startsWith('.') || trimmed.endsWith('.')) return false
  if (/[\x00-\x1f\x7f/\\:\u2028\u2029]/.test(trimmed)) return false
  if (WINDOWS_RESERVED_NAME.test(trimmed)) return false
  if (path.basename(trimmed) !== trimmed) return false
  if (pathProtector.isProtected(trimmed)) return false
  return true
}

function isDarwinSystemRootLink(segment: string, index: number): boolean {
  return process.platform === 'darwin' && index === 0 && (segment === 'tmp' || segment === 'var' || segment === 'etc')
}

export function resolveSafeDirectory(dirPath: string, createMissing = false): string {
  if (typeof dirPath !== 'string' || !dirPath.trim() || dirPath.includes('\0')) {
    throw new Error('Signoff output directory must be a non-empty path')
  }
  const resolved = path.resolve(dirPath.trim())
  const parsed = path.parse(resolved)
  const segments = resolved.slice(parsed.root.length).split(path.sep).filter(Boolean)
  let current = parsed.root

  for (let i = 0; i < segments.length; i++) {
    current = path.join(current, segments[i]!)
    let stat: fs.Stats | undefined
    try {
      stat = fs.lstatSync(current)
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
        if (!createMissing) {
          throw error
        }
        fs.mkdirSync(current, { mode: 0o755 })
        continue
      }
      throw error
    }
    if (stat.isSymbolicLink()) {
      if (isDarwinSystemRootLink(segments[i]!, i)) continue
      throw new Error('Signoff output directory must be a non-symlink directory')
    }
    if (!stat.isDirectory()) {
      throw new Error('Signoff output directory must be a non-symlink directory')
    }
  }
  return resolved
}

export function readSafeSignoffFile(
  evidenceDir: string,
  filename = 'DELIVERY_SIGNOFF.md'
): { filePath: string; content: string; mtime: Date } | null {
  if (!isSafeReportFilename(filename)) return null
  let safeDir: string
  try {
    safeDir = resolveSafeDirectory(evidenceDir, false)
  } catch {
    return null
  }
  const filePath = path.join(safeDir, filename)
  let fd: number | undefined
  try {
    fd = fs.openSync(filePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW)
    const stat = fs.fstatSync(fd)
    if (!stat.isFile()) return null
    const content = fs.readFileSync(fd, 'utf-8')
    return { filePath, content, mtime: stat.mtime }
  } catch {
    return null
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd) } catch { /* ignore */ }
    }
  }
}

export function writeFileAtomically(
  canonicalDir: string,
  filename: string,
  content: string,
  options: { replace?: boolean; mode?: number } = {}
): string {
  if (typeof canonicalDir !== 'string' || !canonicalDir.trim() || canonicalDir.includes('\0')) {
    throw new Error('Evidence output directory must be a non-empty path')
  }
  if (!isSafeReportFilename(filename)) throw new Error('Evidence filename must be a safe basename')
  canonicalDir = resolveSafeDirectory(canonicalDir + path.sep, true)
  const reportPath = path.join(canonicalDir, filename)
  try {
    const existing = fs.lstatSync(reportPath)
    if (!existing.isFile()) {
      throw new Error(`Signoff report target is not a regular file: ${filename}`)
    }
  } catch (error) {
    if (!(typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT')) {
      throw error
    }
  }
  const tmpPath = path.join(canonicalDir, `.${filename}.${crypto.randomBytes(6).toString('hex')}.tmp`)
  let fd: number | undefined
  let created = false
  try {
    fd = fs.openSync(
      tmpPath,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW,
      options.mode ?? 0o644
    )
    created = true
    fs.writeFileSync(fd, content, 'utf-8')
    fs.fsyncSync(fd)
    fs.closeSync(fd)
    fd = undefined
    if (options.replace === false) fs.linkSync(tmpPath, reportPath)
    else {
      fs.renameSync(tmpPath, reportPath)
      created = false
    }
    return reportPath
  } finally {
    try {
      if (fd !== undefined) fs.closeSync(fd)
    } finally {
      if (created) fs.rmSync(tmpPath, { force: true })
    }
  }
}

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
    const client = sanitizeInline(options.clientName ?? 'Enterprise Client')
    const taskGoal = sanitizeInline(options.taskGoal)
    const branch = codeSpan(options.diffSnapshot.branch?.trim() || 'unknown')
    const rawCommit = (options.diffSnapshot.commitSha || '').trim()
    const safeCommit = rawCommit ? sanitizeInline(rawCommit) : 'unknown'
    const commitShort = codeSpan(safeCommit.includes('[REDACTED_') ? safeCommit : safeCommit.slice(0, 8))
    const criteria = (options.acceptanceCriteria ?? []).map(criterion => {
      const records = (options.acceptanceEvidence ?? []).filter(record => record.criterion === criterion)
      const record = records.length === 1 ? records[0] : undefined
      const references = record?.evidence
      const evidence = Array.isArray(references)
        ? references.filter(ref => typeof ref === 'string' && ref.trim().length > 0).map(ref => codeSpan(ref))
        : []
      const outcome = records.some(entry => entry.outcome === 'FAIL') ? 'FAIL'
        : record?.outcome === 'PASS' && evidence.length > 0 ? 'PASS' : 'UNVERIFIED'
      return { criterion: sanitizeInline(criterion), outcome, evidence }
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
    lines.push(`**Mission / Goal:** ${taskGoal}`)
    lines.push(`**Date:** \`${now}\``)
    lines.push(`**Git Branch:** ${branch} | **Commit:** ${commitShort}`)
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
    lines.push(`\n**Overall Verification Note:** ${sanitizeInline(options.verification.summaryText)}\n`)

    lines.push(`---`)
    lines.push(`## 2. Acceptance Criteria Verification Checklist\n`)
    if (criteria.length > 0) {
      for (const ac of criteria) {
        lines.push(`- [${ac.outcome === 'PASS' ? 'x' : ' '}] **${ac.outcome}** ${ac.criterion}`)
        lines.push(`  Evidence: ${ac.evidence.length > 0 ? ac.evidence.join(', ') : 'None supplied'}`)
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
        lines.push(`| ${codeSpan(f.path, true)} | ${codeSpan(String(f.status), true)} | +${f.insertions ?? 0} | -${f.deletions ?? 0} |`)
      }
    } else {
      lines.push(`_No uncommitted changes in current working directory._`)
    }

    if (options.diffSnapshot.rawDiff) {
      // Redact secrets before truncating so multiline private keys spanning line 200 are fully redacted.
      const redactedDiff = redactText(options.diffSnapshot.rawDiff)
      const diffLines = redactedDiff.split('\n')
      const renderedDiff = diffLines.length > 200
        ? `${diffLines.slice(0, 200).join('\n')}\n\n... [truncated ${diffLines.length - 200} lines of diff] ...`
        : redactedDiff
      const fence = diffFence(renderedDiff)
      lines.push(`\n<details><summary><b>Git Diff Snapshot (${options.diffSnapshot.files.length} changed files)</b></summary>\n`)
      lines.push(`### Git Diff Snapshot:`)
      lines.push(`${fence}diff`)
      lines.push(renderedDiff)
      lines.push(fence)
      lines.push('\n</details>')
    }

    lines.push(`\n---`)
    lines.push(`\n*Generated autonomously by Cronus SDLC Harness on Cordis Micro-Kernel.*`)

    return lines.join('\n')
  }

  saveReport(options: SignoffOptions, targetDir?: string): { reportPath: string; content: string } {
    const outputDir = targetDir ?? options.outputDir ?? '.cronus-evidence'
    const filename = options.reportFilename ?? 'DELIVERY_SIGNOFF.md'

    if (typeof outputDir !== 'string' || !outputDir.trim() || outputDir.includes('\0')) {
      throw new Error('Signoff output directory must be a non-empty path')
    }
    if (!isSafeReportFilename(filename)) {
      throw new Error('Invalid or protected signoff report filename')
    }
    if (pathProtector.isProtected(path.join(path.resolve(outputDir.trim()), filename))) {
      throw new Error('Signoff report target path is protected')
    }

    const content = this.generateReportMarkdown(options)
    const safeDir = resolveSafeDirectory(outputDir, true)
    const reportPath = writeFileAtomically(safeDir, filename, content)

    return { reportPath, content }
  }
}

export function isSignoffReportClean(reportMarkdown: string): boolean {
  const scopeMarker = '\n---\n## 3. Surgical Scope of Changes\n'
  const scopeIdx = reportMarkdown.indexOf(scopeMarker)
  const governedBody = scopeIdx >= 0 ? reportMarkdown.slice(0, scopeIdx) : reportMarkdown
  const statusMatches = governedBody.match(/^\*\*Delivery Status:\*\* .*$/gm) ?? []
  if (statusMatches.length !== 1 || statusMatches[0] !== '**Delivery Status:** 🟢 PASSED & VERIFIED') {
    return false
  }
  const hasPassedStage = /^\| \*\*(?:Typecheck|Linter|Automated Test Suite)\*\* \| ✅ Passed \| \d+(?:\.\d+)?ms \|$/m.test(governedBody)
  const hasPassedCriterion = /^- \[x\] \*\*PASS\*\* \S/m.test(governedBody)
  const hasFailureOrUnverified =
    /^\| \*\*(?:Typecheck|Linter|Automated Test Suite)\*\* \| ❌ Failed \|/m.test(governedBody) ||
    /^- \[ \] \*\*(?:FAIL|UNVERIFIED)\*\*/m.test(governedBody)
  return hasPassedStage && hasPassedCriterion && !hasFailureOrUnverified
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


