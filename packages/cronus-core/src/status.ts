import fs from 'node:fs'
import path from 'node:path'
import { hasSignoffFile, isSignoffReportClean, readSafeSignoffFile, resolveSafeDirectory } from '@cronus/evidence'
import { CronusKernelContext } from './kernel.js'
import {
  loadCronusConfig,
  AUTONOMY_LEVELS,
  AutonomyLevel,
  filterConfiguredProtectedPaths,
  extractAddedDiffContent,
  findConfiguredBlockedPatterns
} from './config.js'
import { GitHookManager } from './git-hook.js'
import { readSafeCatalog } from './safe-catalog.js'

export interface WorkspaceStatus {
  projectName: string
  targetDir: string
  autonomyLevel?: AutonomyLevel
  autonomyLevelTitle?: string
  frameworks: string[]
  routesCount: number
  typesCount: number
  componentsCount: number
  scannedFilesCount: number
  auditSafe: boolean
  auditIssues: string[]
  uncommittedFilesCount: number
  lastSignoffTime?: string
  lastSignoffPassed?: boolean
  gitHookActive: boolean
  pendingDecisionsCount?: number
  activeRunId?: string
}

export class WorkspaceStatusInspector {
  constructor(private ctx: CronusKernelContext) {}

  async inspect(targetDir: string = process.cwd()): Promise<WorkspaceStatus> {
    const resolvedTarget = path.resolve(targetDir)
    const { config } = loadCronusConfig(resolvedTarget)
    const level: AutonomyLevel = config.level ?? 'L3'
    const levelSpec = AUTONOMY_LEVELS[level] ?? AUTONOMY_LEVELS.L3

    // 1. Repo Intel scan
    const intel = this.ctx.intel.scanDirectory(resolvedTarget)

    // 2. Diff and audit check
    const diff = await this.ctx.evidence.captureSnapshot(resolvedTarget)
    const changedPaths = diff.files.map(f => f.path)
    const pathCheck = this.ctx.guard.filterFiles(changedPaths)
    const blockedPaths = new Set([
      ...pathCheck.blocked,
      ...filterConfiguredProtectedPaths(changedPaths, config.protectedPaths)
    ])
    const auditIssues: string[] = []

    for (const b of blockedPaths) {
      auditIssues.push(`Protected path changed: ${b}`)
    }
    if (diff.rawDiff) {
      const red = this.ctx.guard.redact(diff.rawDiff)
      if (red.redactedCount > 0) {
        auditIssues.push(`Secrets detected in uncommitted diff (${red.redactedCount})`)
      }
      const blockedPatterns = findConfiguredBlockedPatterns(
        extractAddedDiffContent(diff.rawDiff),
        config.blockedPatterns
      )
      for (const pattern of blockedPatterns) {
        auditIssues.push(`Configured blocked pattern detected in diff: ${this.ctx.guard.redact(pattern).text}`)
      }
    }

    // 3. Last signoff
    const evidenceDir = path.isAbsolute(config.evidenceDir || '.cronus-evidence')
      ? (config.evidenceDir || '.cronus-evidence')
      : path.join(resolvedTarget, config.evidenceDir || '.cronus-evidence')
    let lastSignoffTime: string | undefined
    let lastSignoffPassed: boolean | undefined

    const signoff = readSafeSignoffFile(evidenceDir)
    if (signoff) {
      lastSignoffTime = signoff.mtime.toISOString()
      lastSignoffPassed = isSignoffReportClean(signoff.content)
    }

    // 4. Hook status
    const gitHookActive = GitHookManager.isHookInstalled(resolvedTarget)

    // 5. Decision cards check
    let pendingDecisionsCount = 0
    try {
      const safeEvidenceDir = resolveSafeDirectory(evidenceDir, false)
      const decisionCardsFile = path.join(safeEvidenceDir, 'decision-cards.json')
      const stat = fs.lstatSync(decisionCardsFile, { throwIfNoEntry: false })
      if (stat) {
        const { text } = readSafeCatalog(safeEvidenceDir, 'decision-cards.json', 256 * 1024, message => {
          throw new Error(message)
        })
        const parsed: unknown = JSON.parse(text)
        if (!Array.isArray(parsed)) throw new Error('Expected an array of decision cards')
        pendingDecisionsCount = parsed.length
      }
    } catch (error) {
      if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) {
        throw new Error('[Cronus Status] Cannot inspect decision-cards.json')
      }
    }

    // 6. Active native delivery owner check
    let activeRunId: string | undefined
    try {
      const safeWriterDir = resolveSafeDirectory(path.join(resolvedTarget, '.cronus-evidence', 'control', 'writer'), false)
      const ownerFile = path.join(safeWriterDir, 'owner.json')
      const stat = fs.lstatSync(ownerFile, { throwIfNoEntry: false })
      if (stat) {
        const { text } = readSafeCatalog(safeWriterDir, 'owner.json', 64 * 1024, message => {
          throw new Error(message)
        })
        const owner: unknown = JSON.parse(text)
        if (!owner || typeof owner !== 'object' || Array.isArray(owner)
          || !('runId' in owner) || typeof owner.runId !== 'string'
          || ('released' in owner && typeof owner.released !== 'boolean')) {
          throw new Error('Invalid owner metadata')
        }
        if (!('released' in owner) || !owner.released) {
          activeRunId = owner.runId
        }
      }
    } catch (error) {
      if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) {
        throw new Error('[Cronus Status] Cannot inspect owner.json')
      }
    }

    return {
      projectName: config.name || path.basename(resolvedTarget),
      targetDir: resolvedTarget,
      autonomyLevel: level,
      autonomyLevelTitle: levelSpec.title,
      frameworks: intel.topologySummary.frameworksDetected,
      routesCount: intel.routes.length,
      typesCount: intel.types.length,
      componentsCount: intel.components.length,
      scannedFilesCount: intel.scannedFilesCount,
      auditSafe: auditIssues.length === 0,
      auditIssues,
      uncommittedFilesCount: diff.files.length,
      lastSignoffTime,
      lastSignoffPassed,
      gitHookActive,
      pendingDecisionsCount,
      activeRunId
    }
  }

  formatStatus(status: WorkspaceStatus): string {
    const lines: string[] = []
    lines.push(`=============================================================`)
    lines.push(`📊 Cronus Workspace Status: ${status.projectName}`)
    lines.push(`📁 Path: ${status.targetDir}`)
    lines.push(`🎚️  Autonomy Level: ${status.autonomyLevelTitle ?? status.autonomyLevel ?? 'L3'}`)

    // Overall health badge
    let healthBadge = '🟢 READY'
    if (!status.auditSafe) {
      healthBadge = '🔴 BLOCKED (Audit issues present)'
    } else if ((status.pendingDecisionsCount ?? 0) > 0) {
      healthBadge = `🟡 BLOCKED (${status.pendingDecisionsCount} pending decision card(s))`
    } else if (status.uncommittedFilesCount > 0) {
      healthBadge = `🟡 IN PROGRESS (${status.uncommittedFilesCount} uncommitted changes)`
    } else if (!status.lastSignoffPassed) {
      healthBadge = '🟡 PENDING SIGNOFF'
    }
    lines.push(`🚦 Workspace Health: ${healthBadge}`)
    lines.push(`=============================================================\n`)

    lines.push(`🏗️  Frameworks Detected : ${status.frameworks.length > 0 ? status.frameworks.join(', ') : 'Node.js / Pure TS'}`)
    lines.push(`📄 Analyzed Files      : ${status.scannedFilesCount}`)
    lines.push(`🌐 API Routes          : ${status.routesCount}`)
    lines.push(`🧩 Domain Types        : ${status.typesCount}`)
    lines.push(`🖼️  UI Components       : ${status.componentsCount}`)

    lines.push(`\n--- VCS & Quality Gate ---`)
    lines.push(`📝 Uncommitted Files   : ${status.uncommittedFilesCount}`)
    lines.push(`🛡️  Pre-flight Audit    : ${status.auditSafe ? 'CLEAN ✅' : `BLOCKED ❌ (${status.auditIssues.length} issues)`}`)
    lines.push(`⚓ Git Pre-Push Hook   : ${status.gitHookActive ? 'INSTALLED ✅' : 'NOT INSTALLED ⚠️'}`)

    lines.push(`\n--- Delivery Evidence ---`)
    if (status.lastSignoffTime) {
      const icon = status.lastSignoffPassed ? 'PASSED ✅' : 'FAILED ❌'
      lines.push(`📦 Last Signoff        : ${icon} (${status.lastSignoffTime})`)
    } else {
      lines.push(`📦 Last Signoff        : No delivery signoff found (Run "cronus signoff <goal>")`)
    }
    if (status.activeRunId) {
      lines.push(`🚀 Active Native Run   : ${status.activeRunId}`)
    }

    // Proactive next step guidance
    lines.push(`\n--- Next Step ---`)
    if (!status.auditSafe) {
      lines.push(`💡 Recommended Action : Run "cronus audit" to review and resolve security/path issues.`)
    } else if (status.uncommittedFilesCount > 0) {
      lines.push(`💡 Recommended Action : Run "cronus v" to verify changes or "cronus diff" to inspect AST impact.`)
    } else if (!status.gitHookActive) {
      lines.push(`💡 Recommended Action : Run "cronus hook install pre-push" to safeguard remote pushes.`)
    } else {
      lines.push(`💡 Recommended Action : Workspace clean. Run "cronus run <goal>" or "cronus signoff <goal>" to deliver.`)
    }

    return lines.join('\n')
  }
}

export function hasActiveSignoff(targetDir: string = process.cwd()): boolean {
  return hasSignoffFile(targetDir)
}

export function formatStatusJson(status: WorkspaceStatus): string {
  return JSON.stringify(status, null, 2)
}


