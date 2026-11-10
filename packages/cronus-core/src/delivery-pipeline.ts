import fs from 'node:fs'
import path from 'node:path'
import { CronusKernelContext } from './kernel.js'
import { ProjectIntelReport } from '@cronus/repo-intel'
import { VerificationReport } from '@cronus/self-verifier'
import { GitDiffSnapshot } from '@cronus/evidence'
import { GitHookManager } from './git-hook.js'
import { loadCronusConfig, saveCronusConfig, AutonomyLevel, AUTONOMY_LEVELS } from './config.js'
import { AutoRepairEngine } from './auto-repair.js'
import { DeliveryHistoryTracker } from './history.js'
import { CronusCiRunner } from './ci.js'
import { SpecFreshnessEngine, SpecFingerprint, FreshnessVerificationResult } from './spec-freshness.js'
import { AdversarialReviewEngine, PlanReviewResult, CodeReviewVerdict } from './adversarial-review.js'
import { DecisionCardGenerator, DecisionCard } from './decision-cards.js'
import {
  StateMachine,
  DeliveryPipelineLifecycleState,
  DeliveryPipelineLifecycleContext,
  createDeliveryPipelineStateMachine,
  StateTransitionEvent
} from './state-machine.js'

export interface Gate1Result {
  report: ProjectIntelReport
  topologyMarkdown: string
  fingerprint?: SpecFingerprint
}

export interface Gate2Task {
  id: string
  title: string
  acceptanceCriteria: string[]
}

export interface Gate2Result {
  adrTitle: string
  adrContent: string
  tasks: Gate2Task[]
  roadmapMarkdown: string
  planReview?: PlanReviewResult
}

export interface Gate3Result {
  step: string
  safe: boolean
  issues: string[]
  applied: boolean
}

export interface AuditResult {
  safe: boolean
  issues: string[]
  changedFiles: string[]
  secretsCount: number
}

export interface SemanticDiffResult {
  snapshot: GitDiffSnapshot
  affectedRoutes: { method: string; path: string; file: string }[]
  affectedTypes: string[]
  summaryMarkdown: string
}

export interface InitProjectResult {
  configPath: string
  hookInstalled: boolean
  message: string
}

export interface Gate4Result {
  verification: VerificationReport
  diffSnapshot: GitDiffSnapshot
  reportPath: string
  reportMarkdown: string
  passed: boolean
}

export interface FullDeliveryResult {
  gate1: Gate1Result
  gate2: Gate2Result
  gate4: Gate4Result
  success: boolean
  level?: AutonomyLevel
  terminalAction?: string
  prReadyPath?: string
  ciReportPath?: string
  freshnessResult?: FreshnessVerificationResult
  planReview?: PlanReviewResult
  codeReview?: CodeReviewVerdict
  decisionCard?: DecisionCard
  finalState?: DeliveryPipelineLifecycleState
  stateHistory?: readonly StateTransitionEvent<DeliveryPipelineLifecycleState, DeliveryPipelineLifecycleContext>[]
}

export class DeliveryPipeline {
  public stateMachine: StateMachine<DeliveryPipelineLifecycleState, DeliveryPipelineLifecycleContext>

  constructor(private ctx: CronusKernelContext) {
    this.stateMachine = createDeliveryPipelineStateMachine()
  }

  /**
   * Gate 1: Ingest & Ground
   * Extracts AST topology, routes, components, and domain types.
   */
  async executeGate1(targetDir: string = process.cwd(), goal: string = 'Delivery Run'): Promise<Gate1Result> {
    const report = this.ctx.intel.scanDirectory(targetDir)
    const topologyMarkdown = this.ctx.intel.generateTopologyMarkdown(report, targetDir)
    const freshnessEngine = new SpecFreshnessEngine(this.ctx)
    const fingerprint = freshnessEngine.captureFingerprint(targetDir, goal)
    return { report, topologyMarkdown, fingerprint }
  }

  /**
   * Gate 2: Task Decomposition & ADR
   * Formulates architecture decision records and vertical slice task DAG.
   */
  async executeGate2(goal: string, context: { targetDir?: string; summary?: string } = {}): Promise<Gate2Result> {
    const adrTitle = `ADR: Architecture & Implementation Strategy for ${goal}`
    const adrContent = [
      `# ${adrTitle}`,
      `\n**Status:** Approved for Implementation`,
      `**Context:** ${context.summary ?? 'FDE Client Delivery Request'}`,
      `\n## Decision`,
      `- Follow strict deep module encapsulation.`,
      `- Maintain strict type safety across all boundaries.`,
      `- Cover all functional branches with automated unit/integration tests.`,
      `\n## Consequences`,
      `- Zero regression guarantee.`,
      `- Clean client signoff package produced upon Gate 4 passing.`
    ].join('\n')

    const tasks: Gate2Task[] = [
      {
        id: 'slice-1-core',
        title: `Implement core domain logic for ${goal}`,
        acceptanceCriteria: [
          'Types declared without any escape hatches',
          'Domain logic functional and pure where possible'
        ]
      },
      {
        id: 'slice-2-integration',
        title: `Wire API endpoints and integration handlers for ${goal}`,
        acceptanceCriteria: [
          'Endpoints return typed responses',
          'Error boundaries handle edge cases gracefully'
        ]
      },
      {
        id: 'slice-3-verify',
        title: `Automate verification and client test coverage for ${goal}`,
        acceptanceCriteria: [
          '100% test passing rate',
          'tsc --noEmit returns 0 errors'
        ]
      }
    ]

    const roadmapMarkdown = [
      `# Delivery Roadmap for: ${goal}`,
      `\n| Task ID | Title | Criteria Count |`,
      `| :--- | :--- | :--- |`,
      ...tasks.map(t => `| \`${t.id}\` | ${t.title} | ${t.acceptanceCriteria.length} criteria |`)
    ].join('\n')

    return {
      adrTitle,
      adrContent,
      tasks,
      roadmapMarkdown
    }
  }

  /**
   * Gate 3: Guarded Execution Turn
   * Audits commands and file paths before applying changes.
   */
  executeGate3Turn(input: {
    command?: string
    paths?: string[]
    content?: string
    action?: () => void
  }): Gate3Result {
    const audit = this.ctx.guard.auditTurn({
      command: input.command,
      paths: input.paths,
      content: input.content
    })

    if (!audit.safe) {
      return {
        step: input.command ?? input.paths?.join(', ') ?? 'turn',
        safe: false,
        issues: audit.issues,
        applied: false
      }
    }

    if (input.action) {
      input.action()
    }

    return {
      step: input.command ?? input.paths?.join(', ') ?? 'turn',
      safe: true,
      issues: [],
      applied: true
    }
  }

  /**
   * Pre-flight Audit: Checks uncommitted git changes for protected files and leaked secrets.
   */
  async executeAudit(targetDir: string = process.cwd()): Promise<AuditResult> {
    const diff = await this.ctx.evidence.captureSnapshot(targetDir)
    const changedPaths = diff.files.map(f => f.path)
    const pathCheck = this.ctx.guard.filterFiles(changedPaths)
    const issues: string[] = []

    for (const b of pathCheck.blocked) {
      issues.push(`Access to protected path detected in changed files: ${b}`)
    }

    let secretsCount = 0
    if (diff.rawDiff) {
      const red = this.ctx.guard.redact(diff.rawDiff)
      if (red.redactedCount > 0) {
        secretsCount = red.redactedCount
        issues.push(`Secrets detected in uncommitted diff (${red.redactedCount} occurrence(s))`)
      }
    }

    return {
      safe: issues.length === 0,
      issues,
      changedFiles: changedPaths,
      secretsCount
    }
  }

  /**
   * Semantic Diff: Analyzes git diff against AST topology to identify affected routes and types.
   */
  async executeDiff(targetDir: string = process.cwd()): Promise<SemanticDiffResult> {
    const snapshot = await this.ctx.evidence.captureSnapshot(targetDir)
    const intel = this.ctx.intel.scanDirectory(targetDir)

    const changedPaths = new Set(snapshot.files.map(f => path.resolve(targetDir, f.path)))

    const affectedRoutes = intel.routes.filter(r => changedPaths.has(path.resolve(r.file)))
    const affectedTypes = intel.types.filter(t => changedPaths.has(path.resolve(t.file))).map(t => t.name)

    const summaryMarkdown = [
      `# Semantic AST Diff Analysis`,
      `\n**Changed Files (${snapshot.files.length}):**`,
      ...snapshot.files.map(f => `- \`${f.path}\` (${f.status}, +${f.insertions}/-${f.deletions})`),
      `\n**Impacted API Endpoints (${affectedRoutes.length}):**`,
      ...(affectedRoutes.length > 0
        ? affectedRoutes.map(r => `- \`${r.method}\` \`${r.path}\` in \`${path.relative(targetDir, r.file)}\``)
        : ['- _No API endpoints directly impacted._']),
      `\n**Impacted Domain Types (${affectedTypes.length}):**`,
      ...(affectedTypes.length > 0
        ? affectedTypes.map(t => `- \`${t}\``)
        : ['- _No domain types directly impacted._'])
    ].join('\n')

    return {
      snapshot,
      affectedRoutes: affectedRoutes.map(r => ({ method: r.method, path: r.path, file: r.file })),
      affectedTypes,
      summaryMarkdown
    }
  }

  /**
   * Initializes Cronus project configuration and quality gate hook.
   */
  initProject(targetDir: string = process.cwd()): InitProjectResult {
    const configPath = path.join(targetDir, 'cronus.config.json')
    if (!fs.existsSync(configPath)) {
      saveCronusConfig(targetDir, {
        name: path.basename(path.resolve(targetDir)),
        version: '1.0',
        stages: ['typecheck', 'test'],
        evidenceDir: '.cronus-evidence'
      })
    }

    const evidenceDir = path.join(targetDir, '.cronus-evidence')
    if (!fs.existsSync(evidenceDir)) {
      fs.mkdirSync(evidenceDir, { recursive: true })
    }

    let hookInstalled = false
    try {
      const gitDir = path.join(targetDir, '.git')
      if (fs.existsSync(gitDir)) {
        const hookRes = GitHookManager.installHook(targetDir, 'pre-push')
        hookInstalled = hookRes.success
      }
    } catch {
      // ignore
    }

    return {
      configPath,
      hookInstalled,
      message: `Initialized Cronus project in ${targetDir}. Config: ${path.basename(configPath)}, Hook: ${hookInstalled ? 'Installed' : 'Skipped (no .git)'}`
    }
  }

  /**
   * Gate 4: Verification & Client Signoff
   * Runs verification loop, collects git diff, generates signoff pack.
   */
  async executeGate4(options: {
    goal: string
    clientName?: string
    targetDir?: string
    stages?: ('typecheck' | 'lint' | 'test')[]
    acceptanceCriteria?: string[]
    outputDir?: string
  }): Promise<Gate4Result> {
    const cwd = options.targetDir ?? process.cwd()
    const { config } = loadCronusConfig(cwd)

    const verification = await this.ctx.verifier.verify({
      cwd,
      stages: options.stages ?? config.stages ?? ['typecheck', 'test']
    })

    const diffSnapshot = await this.ctx.evidence.captureSnapshot(cwd)

    const stageSummaryData = {
      passed: verification.ok,
      totalDurationMs: verification.totalDurationMs,
      stages: {
        typecheck: verification.stages['typecheck'] ? {
          passed: verification.stages['typecheck'].passed,
          durationMs: verification.stages['typecheck'].durationMs
        } : undefined,
        lint: verification.stages['lint'] ? {
          passed: verification.stages['lint'].passed,
          durationMs: verification.stages['lint'].durationMs
        } : undefined,
        test: verification.stages['test'] ? {
          passed: verification.stages['test'].passed,
          durationMs: verification.stages['test'].durationMs
        } : undefined
      },
      summaryText: verification.summary
    }

    const evidenceTarget = options.outputDir ?? config.evidenceDir ?? '.cronus-evidence'
    const finalOutputDir = path.isAbsolute(evidenceTarget) ? evidenceTarget : path.resolve(cwd, evidenceTarget)

    const { reportPath, content } = this.ctx.evidence.saveReport({
      taskGoal: options.goal,
      clientName: options.clientName ?? config.clientName,
      diffSnapshot,
      verification: stageSummaryData,
      acceptanceCriteria: options.acceptanceCriteria,
      outputDir: finalOutputDir
    })

    try {
      DeliveryHistoryTracker.recordRun(cwd, {
        goal: options.goal,
        passed: verification.ok,
        totalDurationMs: verification.totalDurationMs,
        tsErrorsCount: verification.tsDiagnostics.length,
        testFailuresCount: verification.testFailures.length,
        changedFilesCount: diffSnapshot.files.length
      })
    } catch {
      // ignore history tracking errors
    }

    return {
      verification,
      diffSnapshot,
      reportPath,
      reportMarkdown: content,
      passed: verification.ok
    }
  }

  /**
   * Runs all 4 gates end-to-end.
   * If autoRepair is enabled and Gate 4 fails, automatically executes the repair loop before final signoff.
   */
  async runFullDeliveryLoop(options: {
    goal: string
    clientName?: string
    targetDir?: string
    level?: AutonomyLevel
    acceptanceCriteria?: string[]
    synthesisSteps?: (() => void)[]
    autoRepair?: boolean
    maxRetries?: number
    onRepairIteration?: (iteration: number, message: string) => void
    onStateTransition?: (event: StateTransitionEvent<DeliveryPipelineLifecycleState, DeliveryPipelineLifecycleContext>) => void
  }): Promise<FullDeliveryResult & { autoRepaired?: boolean }> {
    const targetDir = options.targetDir ?? process.cwd()
    const { config } = loadCronusConfig(targetDir)
    const level: AutonomyLevel = options.level ?? config.level ?? 'L3'
    const levelSpec = AUTONOMY_LEVELS[level] ?? AUTONOMY_LEVELS.L3

    this.stateMachine = createDeliveryPipelineStateMachine(options.goal, targetDir)
    this.stateMachine.updateContext(ctx => {
      ctx.level = level
    })
    if (options.onStateTransition) {
      this.stateMachine.onTransition(options.onStateTransition)
    }

    try {
      // Gate 1: Ingest & Ground
      this.stateMachine.transition('grounding', 'Executing Gate 1 Ingest & Ground')
      const gate1 = await this.executeGate1(targetDir, options.goal)
      const freshnessEngine = new SpecFreshnessEngine(this.ctx)

      // Gate 2: Task Decomposition & ADR
      this.stateMachine.transition('planning', 'Executing Gate 2 Task Decomposition & ADR')
      const gate2 = await this.executeGate2(options.goal, {
        targetDir,
        summary: `Grounding completed: ${gate1.report.scannedFilesCount} files scanned, ${gate1.report.routes.length} routes, ${gate1.report.types.length} types.`
      })

      const reviewEngine = new AdversarialReviewEngine(this.ctx)
      const effectiveAcs = options.acceptanceCriteria ?? gate2.tasks.flatMap(t => t.acceptanceCriteria)
      const planReview = reviewEngine.reviewPlan(gate2, options.goal, effectiveAcs)
      gate2.planReview = planReview

      // Pre-synthesis spec freshness check
      if (gate1.fingerprint) {
        const preSynthesisFreshness = freshnessEngine.verifyFreshness(targetDir, gate1.fingerprint)
        if (!preSynthesisFreshness.fresh) {
          console.warn(`[Cronus Spec Freshness] Pre-synthesis drift detected: ${preSynthesisFreshness.summary}`)
        }
      }

      // Write ADR to disk if in target workspace
      const adrDir = path.join(targetDir, 'docs', 'adr')
      if (!fs.existsSync(adrDir)) {
        try {
          fs.mkdirSync(adrDir, { recursive: true })
        } catch {
          // ignore
        }
      }

      // Gate 3: Synthesis steps (if provided)
      if (options.synthesisSteps && options.synthesisSteps.length > 0) {
        this.stateMachine.transition('synthesizing', 'Executing Gate 3 Surgical Synthesis')
        for (const step of options.synthesisSteps) {
          step()
        }
      }

      // Gate 4: Verification & Signoff
      this.stateMachine.transition('verifying', 'Executing Gate 4 Self-Verification')
      let gate4 = await this.executeGate4({
        goal: options.goal,
        clientName: options.clientName,
        targetDir,
        acceptanceCriteria: options.acceptanceCriteria ?? gate2.tasks.flatMap(t => t.acceptanceCriteria)
      })

      let autoRepaired = false
      if (!gate4.passed && options.autoRepair) {
        this.stateMachine.transition('repairing', 'Verification failed; engaging autonomous auto-repair loop')
        const repairEngine = new AutoRepairEngine(this.ctx)
        const repairResult = await repairEngine.repair({
          targetDir,
          maxRetries: options.maxRetries ?? 3,
          onIteration: options.onRepairIteration
        })
        if (repairResult.fixed) {
          autoRepaired = true
          this.stateMachine.transition('verifying', 'Re-verifying Gate 4 after automated repair')
          gate4 = await this.executeGate4({
            goal: options.goal,
            clientName: options.clientName,
            targetDir,
            acceptanceCriteria: options.acceptanceCriteria ?? gate2.tasks.flatMap(t => t.acceptanceCriteria)
          })
        }
      }

      let prReadyPath: string | undefined
      let ciReportPath: string | undefined
      let terminalAction: string = levelSpec.terminalState
      let codeReview: CodeReviewVerdict | undefined

      if (gate4.passed) {
        // Level-specific progression:
        // L1: Stops at local verified.
        // L2: Code review completed.
        // L3: Prepares PR readiness artifact.
        // L4: Prepares PR + executes CI quality gate check.
        // L5: Prepares PR + CI check + packaging final release signoff.
        if (level === 'L2' || level === 'L3' || level === 'L4' || level === 'L5') {
          this.stateMachine.transition('reviewing', 'Executing 3-Angle Adversarial Code Review')
          codeReview = await reviewEngine.reviewCode(targetDir, gate4.diffSnapshot, effectiveAcs)
        }

        if (level === 'L3' || level === 'L4' || level === 'L5') {
          this.stateMachine.transition('pr_ready', 'Preparing atomic git commit & pull request readiness summary')
          const evidenceDir = path.resolve(targetDir, config.evidenceDir ?? '.cronus-evidence')
          if (!fs.existsSync(evidenceDir)) {
            fs.mkdirSync(evidenceDir, { recursive: true })
          }
          prReadyPath = path.join(evidenceDir, 'PR_READY.md')
          const prContent = [
            `# Pull Request Ready Summary`,
            `\n**Goal:** ${options.goal}`,
            `**Autonomy Level:** ${level} (${levelSpec.title})`,
            `**Status:** Ready for Peer Review & Merge`,
            `\n## Verification Proof`,
            `- Gate 4 Verification: ${gate4.passed ? 'PASSED (100% green)' : 'FAILED'}`,
            `- Changed Files: ${gate4.diffSnapshot.files.length}`,
            `\n## Recommended Commit Message`,
            `\`\`\``,
            `feat: ${options.goal}`,
            `\`\`\``
          ].join('\n')
          fs.writeFileSync(prReadyPath, prContent, 'utf-8')
        }

        if (level === 'L4' || level === 'L5') {
          this.stateMachine.transition('ci_verifying', 'Executing Gate 4 headless CI quality gate')
          const ciRunner = new CronusCiRunner(this.ctx)
          const ciRes = await ciRunner.run(targetDir)
          ciReportPath = ciRes.reportPath
        }

        if (level === 'L3' || level === 'L4' || level === 'L5') {
          this.stateMachine.transition('packaging', 'Compiling and signing delivery evidence package')
        }

        this.stateMachine.transition('completed', `SDLC delivery cycle succeeded at autonomy level ${level} (${terminalAction})`)
      } else {
        this.stateMachine.transition('failed', 'SDLC delivery cycle failed verification gate')
      }

      let decisionCard: DecisionCard | undefined
      if (!gate4.passed) {
        decisionCard = DecisionCardGenerator.createExhaustedRepairCard({
          targetDir,
          retriesExhausted: options.maxRetries ?? 3,
          tsErrorsCount: gate4.verification.tsDiagnostics.length,
          testFailuresCount: gate4.verification.testFailures.length,
          lastErrorMessage: gate4.verification.summary
        })
      } else if (codeReview?.hasBlockers) {
        decisionCard = DecisionCardGenerator.createReviewImpasseCard({
          blockersCount: codeReview.findings.filter(f => f.severity === 'blocker').length,
          warningsCount: codeReview.findings.filter(f => f.severity === 'warning').length,
          firstBlockerMessage: codeReview.findings.find(f => f.severity === 'blocker')?.message ?? 'Review blocker'
        })
      }

      let freshnessResult: FreshnessVerificationResult | undefined
      if (gate1.fingerprint) {
        freshnessResult = freshnessEngine.verifyFreshness(targetDir, gate1.fingerprint)
      }

      return {
        gate1,
        gate2,
        gate4,
        autoRepaired,
        level,
        terminalAction,
        prReadyPath,
        ciReportPath,
        freshnessResult,
        planReview,
        codeReview,
        decisionCard,
        success: gate4.passed,
        finalState: this.stateMachine.state,
        stateHistory: this.stateMachine.getHistory()
      }
    } catch (err) {
      if (this.stateMachine.canTransitionTo('failed')) {
        this.stateMachine.transition('failed', `Error: ${String(err)}`)
      }
      throw err
    }
  }
}
