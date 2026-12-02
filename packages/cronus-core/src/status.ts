import fs from 'node:fs'
import path from 'node:path'
import { CronusKernelContext } from './kernel.js'
import { loadCronusConfig, AUTONOMY_LEVELS, AutonomyLevel } from './config.js'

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
    const auditIssues: string[] = []

    for (const b of pathCheck.blocked) {
      auditIssues.push(`Protected path changed: ${b}`)
    }
    if (diff.rawDiff) {
      const red = this.ctx.guard.redact(diff.rawDiff)
      if (red.redactedCount > 0) {
        auditIssues.push(`Secrets detected in uncommitted diff (${red.redactedCount})`)
      }
    }

    // 3. Last signoff
    const evidenceDir = path.join(resolvedTarget, config.evidenceDir || '.cronus-evidence')
    const signoffFile = path.join(evidenceDir, 'DELIVERY_SIGNOFF.md')
    let lastSignoffTime: string | undefined
    let lastSignoffPassed: boolean | undefined

    if (fs.existsSync(signoffFile)) {
      const stats = fs.statSync(signoffFile)
      lastSignoffTime = stats.mtime.toISOString()
      const content = fs.readFileSync(signoffFile, 'utf-8')
      lastSignoffPassed = content.includes('PASSED') || content.includes('100% Passed')
    }

    // 4. Hook status
    const prePushHook = path.join(resolvedTarget, '.git', 'hooks', 'pre-push')
    const gitHookActive = fs.existsSync(prePushHook) && fs.readFileSync(prePushHook, 'utf-8').includes('cronus verify')

    // 5. Decision cards check
    let pendingDecisionsCount = 0
    const decisionCardsFile = path.join(evidenceDir, 'decision-cards.json')
    if (fs.existsSync(decisionCardsFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(decisionCardsFile, 'utf-8'))
        if (Array.isArray(parsed)) pendingDecisionsCount = parsed.length
      } catch {
        // ignore
      }
    }

    // 6. Active native delivery owner check
    let activeRunId: string | undefined
    const ownerFile = path.join(resolvedTarget, '.cronus-evidence', 'control', 'writer', 'owner.json')
    if (fs.existsSync(ownerFile)) {
      try {
        const owner = JSON.parse(fs.readFileSync(ownerFile, 'utf-8'))
        if (owner && !owner.released && typeof owner.runId === 'string') {
          activeRunId = owner.runId
        }
      } catch {
        // ignore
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
  const signoffPath = path.join(path.resolve(targetDir), '.cronus-evidence', 'DELIVERY_SIGNOFF.md')
  return fs.existsSync(signoffPath)
}

export function formatStatusJson(status: WorkspaceStatus): string {
  return JSON.stringify(status, null, 2)
}


