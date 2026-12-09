import fs from 'node:fs'
import path from 'node:path'
import { CronusKernelContext } from './kernel.js'
import { ProjectIntelReport } from '@cronus/repo-intel'
import { VerificationReport } from '@cronus/self-verifier'
import { GitDiffSnapshot, AcceptanceCriterionEvidence, resolveSafeDirectory, isSafeReportFilename } from '@cronus/evidence'
import { GitHookManager } from './git-hook.js'
import {
  loadCronusConfig,
  saveCronusConfig,
  assertAutonomyLevel,
  AutonomyLevel,
  AUTONOMY_LEVELS,
  filterConfiguredProtectedPaths,
  findConfiguredBlockedPatterns,
  extractAddedDiffContent
} from './config.js'
import { AutoRepairEngine } from './auto-repair.js'
import { DeliveryHistoryTracker } from './history.js'
import { CronusCiRunner } from './ci.js'
import { SpecFreshnessEngine, SpecFingerprint, FreshnessVerificationResult } from './spec-freshness.js'
import { AdversarialReviewEngine, PlanReviewResult, CodeReviewVerdict, ReviewMethodology } from './adversarial-review.js'
import { DecisionCardGenerator, DecisionCard } from './decision-cards.js'
import { decomposePrd, DecomposedPrd, heuristicDecompose } from './prd-decomposer.js'
import { productInputPath } from './native/storage.js'
import { RsiEvolutionEngine, EvolutionCycleResult } from './rsi/index.js'
import { resolveTaste, TasteError, formatTasteContext, type TasteSnapshot } from './taste.js'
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

export function writeSafeEvidenceArtifact(
  targetDir: string,
  evidenceDirOption: string | undefined,
  filename: string,
  content: string,
  redactFn?: (text: string) => { text: string }
): string {
  if (!isSafeReportFilename(filename)) {
    throw new Error(`[Cronus Evidence] Invalid or unsafe evidence artifact filename: ${filename}`)
  }
  const configuredDir = evidenceDirOption || '.cronus-evidence'
  const rawDir = path.isAbsolute(configuredDir) ? configuredDir : path.resolve(targetDir, configuredDir)
  const safeDir = resolveSafeDirectory(rawDir, true)
  const targetPath = path.join(safeDir, filename)
  const existing = fs.lstatSync(targetPath, { throwIfNoEntry: false })
  if (existing && !existing.isFile()) {
    throw new Error(`[Cronus Evidence] Refusing to overwrite non-regular file or symlink at ${targetPath}`)
  }
  const sanitized = redactFn ? redactFn(content).text : content
  const tmpPath = path.join(safeDir, `.${filename}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`)
  let fd: number | undefined
  try {
    fd = fs.openSync(tmpPath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o600)
    fs.fchmodSync(fd, 0o600)
    fs.writeFileSync(fd, sanitized, 'utf-8')
    fs.fsyncSync(fd)
    fs.closeSync(fd)
    fd = undefined
    fs.renameSync(tmpPath, targetPath)
  } catch (err) {
    if (fd !== undefined) {
      try { fs.closeSync(fd) } catch { /* ignore */ }
    }
    try { fs.rmSync(tmpPath, { force: true }) } catch { /* ignore */ }
    throw err
  }
  return targetPath
}

export function removeSafeEvidenceArtifact(
  targetDir: string,
  evidenceDirOption: string | undefined,
  filename: string
): void {
  if (!isSafeReportFilename(filename)) return
  const configuredDir = evidenceDirOption || '.cronus-evidence'
  const rawDir = path.isAbsolute(configuredDir) ? configuredDir : path.resolve(targetDir, configuredDir)
  try {
    if (!fs.lstatSync(rawDir, { throwIfNoEntry: false })) return
    const safeDir = resolveSafeDirectory(rawDir, false)
    const targetPath = path.join(safeDir, filename)
    const stat = fs.lstatSync(targetPath, { throwIfNoEntry: false })
    if (stat && stat.isFile()) {
      fs.unlinkSync(targetPath)
    }
  } catch {
    // Ignore missing or unsafe directory during stale artifact cleanup
  }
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
  /** Empty when final signoff is withheld or deferred. */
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
  decomposedPrd?: DecomposedPrd
  specContractPath?: string
}

export interface DeliveryInvocationContext {
  readonly taste?: TasteSnapshot
}

export interface DeliveryRunOptions {
  goal: string
  clientName?: string
  targetDir?: string
  level?: AutonomyLevel
  stages?: ('typecheck' | 'lint' | 'test')[]
  acceptanceCriteria?: string[]
  acceptanceEvidence?: AcceptanceCriterionEvidence[]
  synthesisSteps?: ((context: DeliveryInvocationContext) => void)[]
  autoRepair?: boolean
  maxRetries?: number
  reviewMode?: ReviewMethodology
  prdPath?: string
  prdContent?: string
  onRepairIteration?: (iteration: number, message: string) => void
  onStateTransition?: (event: StateTransitionEvent<DeliveryPipelineLifecycleState, DeliveryPipelineLifecycleContext>) => void
}

export interface TasteDeliveryReceipt {
  readonly schemaVersion: 1
  readonly tasteDigest: string
  readonly taste: TasteSnapshot
  readonly deliveryContext: string
  readonly success: boolean
  readonly result: FullDeliveryResult & { autoRepaired?: boolean }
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
  async executeGate2(
    goal: string,
    context: { targetDir?: string; summary?: string; prdContent?: string; decomposedPrd?: DecomposedPrd; taste?: TasteSnapshot } = {}
  ): Promise<Gate2Result> {
    const adrTitle = `ADR: Architecture & Implementation Strategy for ${goal}`
    const adrContent = [
      `# ${adrTitle}`,
      `\n**Status:** Draft — pending plan review`,
      `**Context:** ${context.summary ?? 'FDE Client Delivery Request'}`,
      `\n## Decision`,
      `- Follow strict deep module encapsulation.`,
      `- Maintain strict type safety across all boundaries.`,
      `- Cover all functional branches with automated unit/integration tests.`,
      `\n## Consequences`,
      `- Regression checks required before delivery.`,
      `- Clean client signoff package produced upon Gate 4 passing.`,
      ...(context.taste ? [
        '\n## Design preferences (advisory; fixed legacy template, not generated architecture)',
        formatTasteContext(context.taste, 'design')
      ] : [])
    ].join('\n')

    const decomposed = context.decomposedPrd || (context.prdContent ? heuristicDecompose(context.prdContent) : undefined)
    let tasks: Gate2Task[]

    if (decomposed && decomposed.acceptanceCriteria.length > 0) {
      tasks = decomposed.acceptanceCriteria.map((ac, idx) => ({
        id: `slice-${idx + 1}-${ac.id.toLowerCase()}`,
        title: `${ac.title}: ${ac.description.slice(0, 60)}`,
        acceptanceCriteria: [
          `[${ac.verifiableType}] ${ac.description}`,
          ac.sourceQuote ? `Quote: "${ac.sourceQuote.slice(0, 50)}"` : 'Verified against specification'
        ]
      }))
    } else {
      tasks = [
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
    }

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
    const { config } = loadCronusConfig(targetDir)
    const diff = await this.ctx.evidence.captureSnapshot(targetDir)
    const changedPaths = diff.files.map(f => f.path)
    const pathCheck = this.ctx.guard.filterFiles(changedPaths)
    const blockedPaths = new Set([
      ...pathCheck.blocked,
      ...filterConfiguredProtectedPaths(changedPaths, config.protectedPaths)
    ])
    const issues: string[] = []

    for (const b of blockedPaths) {
      issues.push(`Access to protected path detected in changed files: ${b}`)
    }

    let secretsCount = 0
    if (diff.rawDiff) {
      const red = this.ctx.guard.redact(diff.rawDiff)
      if (red.redactedCount > 0) {
        secretsCount = red.redactedCount
        issues.push(`Secrets detected in uncommitted diff (${red.redactedCount} occurrence(s))`)
      }
      const addedDiff = extractAddedDiffContent(diff.rawDiff)
      for (const matchedPattern of findConfiguredBlockedPatterns(addedDiff, config.blockedPatterns)) {
        issues.push(`Blocked pattern detected in uncommitted diff: ${this.ctx.guard.redact(matchedPattern).text}`)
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

    let riskLevel = 'LOW 🟢'
    if (affectedRoutes.length > 2 || affectedTypes.length > 5 || snapshot.files.length > 10) {
      riskLevel = 'HIGH 🔴'
    } else if (affectedRoutes.length > 0 || affectedTypes.length > 0 || snapshot.files.length > 3) {
      riskLevel = 'MEDIUM 🟡'
    }

    const summaryMarkdown = [
      `# Semantic AST Diff Analysis`,
      `\n**Change Risk Level:** ${riskLevel}`,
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
    const gitDir = path.join(targetDir, '.git')
    if (fs.existsSync(gitDir)) {
      const hookRes = GitHookManager.installHook(targetDir, 'pre-push')
      hookInstalled = hookRes.success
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
    acceptanceEvidence?: AcceptanceCriterionEvidence[]
    outputDir?: string
    deferSignoff?: boolean
  }): Promise<Gate4Result> {
    const cwd = options.targetDir ?? process.cwd()
    const { config } = loadCronusConfig(cwd)

    const requiredStages = options.stages ?? config.stages ?? ['typecheck', 'test']
    const verification = await this.ctx.verifier.verify({
      cwd,
      stages: requiredStages
    })
    if (requiredStages.length === 0 || requiredStages.some(stage => !verification.stages[stage])) {
      verification.ok = false
      verification.summary = 'UNVERIFIED: Required verification stages are missing'
    } else if (requiredStages.some(stage => !verification.stages[stage]?.passed)) {
      if (verification.ok) verification.summary = 'FAIL: Required verification stages failed'
      verification.ok = false
    }

    const diffSnapshot = await this.ctx.evidence.captureSnapshot(cwd)
    const failedCriteria = options.acceptanceEvidence?.some(record => record.outcome === 'FAIL' && (
      !options.acceptanceCriteria || options.acceptanceCriteria.includes(record.criterion)
    )) ?? false
    const result: Gate4Result = {
      verification, diffSnapshot, reportPath: '',
      reportMarkdown: failedCriteria ? 'FAIL: Acceptance criterion verification failed' : verification.summary,
      passed: verification.ok && !failedCriteria
    }

    if (!options.deferSignoff) {
      if (result.passed) {
        this.saveGate4Signoff(result, options)
      } else {
        removeSafeEvidenceArtifact(cwd, options.outputDir ?? config.evidenceDir, 'DELIVERY_SIGNOFF.md')
      }
      this.recordDeliveryHistory(cwd, options.goal, result, result.passed)
    }
    return result
  }

  private recordDeliveryHistory(
    targetDir: string,
    goal: string,
    result: Gate4Result,
    passed: boolean,
    extra?: { autoRepaired?: boolean; decisionCardReason?: string; blockers?: string[] }
  ): void {
    try {
      const { verification, diffSnapshot } = result
      DeliveryHistoryTracker.recordRun(targetDir, {
        goal,
        passed,
        totalDurationMs: verification.totalDurationMs,
        tsErrorsCount: verification.tsDiagnostics.length,
        testFailuresCount: verification.testFailures.length,
        changedFilesCount: diffSnapshot.files.length,
        ...extra
      })
    } catch {
      // History is diagnostic, not delivery evidence.
    }
  }

  private saveGate4Signoff(result: Gate4Result, options: {
    goal: string
    clientName?: string
    targetDir?: string
    acceptanceCriteria?: string[]
    acceptanceEvidence?: AcceptanceCriterionEvidence[]
    outputDir?: string
  }): void {
    const cwd = options.targetDir ?? process.cwd()
    const { config } = loadCronusConfig(cwd)
    const { verification, diffSnapshot } = result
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
      acceptanceEvidence: options.acceptanceEvidence,
      outputDir: finalOutputDir
    }, finalOutputDir)
    result.reportPath = reportPath
    result.reportMarkdown = content
  }

  /**
   * Runs all 4 gates end-to-end.
   * If autoRepair is enabled and Gate 4 fails, automatically executes the repair loop before final signoff.
   */
  async runFullDeliveryLoop(options: DeliveryRunOptions): Promise<FullDeliveryResult & { autoRepaired?: boolean }> {
    return this.runDeliveryLoop(options, Object.freeze({}))
  }

  /** Resolves explicit taste before any lifecycle or workspace mutation. */
  async runWithTaste(options: DeliveryRunOptions, selection: unknown): Promise<TasteDeliveryReceipt> {
    const taste = resolveTaste(options.targetDir ?? process.cwd(), selection)
    if (!taste) throw new TasteError('Explicit selection is required')
    const result = await this.runDeliveryLoop(options, Object.freeze({ taste }))
    return Object.freeze({
      schemaVersion: 1, tasteDigest: taste.digest, taste,
      deliveryContext: formatTasteContext(taste, 'delivery'),
      success: result.success, result
    })
  }

  private async runDeliveryLoop(
    options: DeliveryRunOptions,
    invocation: DeliveryInvocationContext
  ): Promise<FullDeliveryResult & { autoRepaired?: boolean }> {
    const targetDir = options.targetDir ?? process.cwd()
    const { config } = loadCronusConfig(targetDir)
    const level: AutonomyLevel = options.level === undefined ? config.level ?? 'L3' : options.level
    assertAutonomyLevel(level)
    const levelSpec = AUTONOMY_LEVELS[level]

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

      // PRD Specification Decomposition (if provided)
      let prdContent = options.prdContent
      if (!prdContent && options.prdPath) {
        const fullPrdPath = productInputPath(fs.realpathSync(targetDir), options.prdPath)
        this.ctx.guard.assertSafePath(fullPrdPath)
        prdContent = fs.readFileSync(fullPrdPath, 'utf-8')
      }

      let decomposedPrd: DecomposedPrd | undefined
      let specContractPath: string | undefined
      if (prdContent) {
        decomposedPrd = await decomposePrd(prdContent, { strict: Boolean(options.prdPath) })
        specContractPath = writeSafeEvidenceArtifact(
          targetDir,
          config.evidenceDir,
          'spec-contract.json',
          JSON.stringify(decomposedPrd, null, 2),
          text => this.ctx.guard.redact(text)
        )
      }

      // Gate 2: Task Decomposition & ADR
      this.stateMachine.transition('planning', 'Executing Gate 2 Task Decomposition & ADR')
      const gate2 = await this.executeGate2(options.goal, {
        targetDir,
        decomposedPrd,
        taste: invocation.taste,
        summary: `Grounding completed: ${gate1.report.scannedFilesCount} files scanned, ${gate1.report.routes.length} routes, ${gate1.report.types.length} types.`
      })

      const reviewEngine = new AdversarialReviewEngine(this.ctx)
      const effectiveAcs = options.acceptanceCriteria ?? (
        decomposedPrd && decomposedPrd.acceptanceCriteria.length > 0
          ? decomposedPrd.acceptanceCriteria.map(ac => `[${ac.verifiableType}] ${ac.description}`)
          : gate2.tasks.flatMap(t => t.acceptanceCriteria)
      )
      this.stateMachine.transition('reviewing', 'Checking plan coverage with heuristic review')
      const planReview = reviewEngine.reviewPlan(gate2, options.goal, effectiveAcs, invocation.taste)
      gate2.planReview = planReview
      let gate4: Gate4Result = {
        verification: {
          ok: false, totalDurationMs: 0, stages: {}, tsDiagnostics: [], testFailures: [],
          feedbackPrompt: 'UNVERIFIED: Verification has not run', summary: 'UNVERIFIED: Verification has not run'
        },
        diffSnapshot: { branch: 'unknown', commitSha: 'unknown', files: [], rawDiff: '', totalInsertions: 0, totalDeletions: 0 },
        passed: false, reportPath: '', reportMarkdown: ''
      }
      let autoRepaired = false
      let codeReview: CodeReviewVerdict | undefined
      let freshnessResult: FreshnessVerificationResult | undefined
      let ciReportPath: string | undefined
      const stop = (reason: string, state: 'halted' | 'failed', decisionCard?: DecisionCard): FullDeliveryResult & { autoRepaired?: boolean } => {
        this.stateMachine.transition(state, reason)
        this.stateMachine.updateContext(ctx => { ctx.haltReason = reason })
        removeSafeEvidenceArtifact(targetDir, config.evidenceDir, 'DELIVERY_SIGNOFF.md')
        removeSafeEvidenceArtifact(targetDir, config.evidenceDir, 'PR_READY.md')
        if (decisionCard) {
          try {
            writeSafeEvidenceArtifact(
              targetDir,
              config.evidenceDir,
              'decision-cards.json',
              JSON.stringify([decisionCard], null, 2),
              text => this.ctx.guard.redact(text)
            )
          } catch {
            // Diagnostic persistence only
          }
        } else {
          removeSafeEvidenceArtifact(targetDir, config.evidenceDir, 'decision-cards.json')
        }
        this.recordDeliveryHistory(targetDir, options.goal, gate4, false, {
          autoRepaired,
          decisionCardReason: decisionCard?.reason,
          blockers: codeReview?.findings.filter(f => f.severity === 'blocker').map(f => f.message)
        })
        return {
          gate1, gate2, gate4, level, autoRepaired, planReview, codeReview, freshnessResult, ciReportPath,
          decomposedPrd, specContractPath,
          success: false, terminalAction: state, decisionCard,
          finalState: this.stateMachine.state, stateHistory: this.stateMachine.getHistory()
        }
      }
      const checkFreshness = (): boolean => {
        if (!gate1.fingerprint) throw new Error('[Cronus Spec Freshness] Required requirement baseline is missing')
        freshnessResult = freshnessEngine.verifyFreshness(targetDir, gate1.fingerprint)
        return freshnessResult.fresh
      }
      if (!planReview.approved) return stop('Plan review rejected; implementation is not authorized', 'halted')
      if (!checkFreshness()) return stop('Requirement drift before implementation; reconciliation required', 'halted')

      // Gate 3: Synthesis steps (if provided)
      if (options.synthesisSteps && options.synthesisSteps.length > 0) {
        this.stateMachine.transition('synthesizing', 'Executing Gate 3 Surgical Synthesis')
        for (const step of options.synthesisSteps) {
          step(invocation)
        }
      }

      // Final artifacts are deferred until every level-specific prerequisite passes.
      const effectiveStages = options.stages ?? config.stages ?? ['typecheck', 'test']
      const effectiveMaxRetries = options.maxRetries ?? config.autoRepairMaxRetries ?? 3
      this.stateMachine.transition('verifying', 'Executing Gate 4 Self-Verification')
      gate4 = await this.executeGate4({
        goal: options.goal,
        clientName: options.clientName,
        targetDir,
        stages: effectiveStages,
        acceptanceCriteria: effectiveAcs,
        acceptanceEvidence: options.acceptanceEvidence,
        deferSignoff: true
      })

      if (!gate4.verification.ok && options.autoRepair) {
        this.stateMachine.transition('repairing', 'Verification failed; engaging autonomous auto-repair loop')
        const repairEngine = new AutoRepairEngine(this.ctx)
        const repairResult = await repairEngine.repair({
          targetDir,
          maxRetries: effectiveMaxRetries,
          stages: effectiveStages,
          taste: invocation.taste,
          onIteration: options.onRepairIteration
        })
        if (repairResult.fixed) {
          autoRepaired = true
          this.stateMachine.transition('verifying', 'Re-verifying Gate 4 after automated repair')
          gate4 = await this.executeGate4({
            goal: options.goal,
            clientName: options.clientName,
            targetDir,
            stages: effectiveStages,
            acceptanceCriteria: effectiveAcs,
            acceptanceEvidence: options.acceptanceEvidence,
            deferSignoff: true
          })
        }
      }

      if (gate4.verification.ok && !gate4.passed) {
        return stop('Acceptance criterion verification failed; reconciliation required', 'halted')
      }
      if (!gate4.passed) {
        return stop('SDLC delivery cycle failed verification gate', 'failed', DecisionCardGenerator.createExhaustedRepairCard({
          targetDir,
          retriesExhausted: effectiveMaxRetries,
          tsErrorsCount: gate4.verification.tsDiagnostics.length,
          testFailuresCount: gate4.verification.testFailures.length,
          lastErrorMessage: gate4.verification.summary
        }))
      }
      if (!checkFreshness()) return stop('Requirement drift after verification; reconciliation required', 'halted')

      if (level !== 'L1') {
        const reviewMode = options.reviewMode ?? config.review?.mode ?? 'heuristic'
        const transitionMsg = reviewMode === 'heuristic'
          ? 'Executing heuristic code review (not independent agents)'
          : `Executing independent adversarial multi-angle subagent code review (${reviewMode})`
        this.stateMachine.transition('reviewing', transitionMsg)
        codeReview = await reviewEngine.reviewCode(targetDir, gate4.diffSnapshot, effectiveAcs, {
          mode: reviewMode,
          models: config.review?.models,
          goal: options.goal,
          taste: invocation.taste
        })
        if (!codeReview.passed || codeReview.hasBlockers || codeReview.findings.some(f => f.severity === 'blocker')) {
          return stop('Code review has unresolved blockers', 'halted', DecisionCardGenerator.createReviewImpasseCard({
            blockersCount: codeReview.findings.filter(f => f.severity === 'blocker').length,
            warningsCount: codeReview.findings.filter(f => f.severity === 'warning').length,
            firstBlockerMessage: codeReview.findings.find(f => f.severity === 'blocker')?.message ?? 'Review did not pass'
          }))
        }
      }

      if (level === 'L4' || level === 'L5') {
        this.stateMachine.transition('ci_verifying', 'Executing local CI quality gates (no remote delivery)')
        const ciRes = await new CronusCiRunner(this.ctx).run(targetDir)
        ciReportPath = ciRes.reportPath
        if (!ciRes.passed) return stop('CI quality gates failed', 'failed')
      }

      const preparePr = level === 'L3' || level === 'L4' || level === 'L5'
      if (preparePr && this.stateMachine.canTransitionTo('pr_ready')) {
        this.stateMachine.transition('pr_ready', 'Preparing local PR readiness summary; no commit or push performed')
      }
      this.stateMachine.transition('packaging', 'Final prerequisite reconciliation before writing delivery artifacts')
      if (!checkFreshness()) return stop('Requirement drift before finalization; reconciliation required', 'halted')

      removeSafeEvidenceArtifact(targetDir, config.evidenceDir, 'decision-cards.json')
      this.saveGate4Signoff(gate4, { ...options, acceptanceCriteria: effectiveAcs })
      let prReadyPath: string | undefined
      if (preparePr) {
        const reviewMethodLine = codeReview?.methodology && codeReview.methodology !== 'heuristic'
          ? `- Review method: independent adversarial subagents (${codeReview.methodology}); angles: Requirement, Correctness, Security.`
          : '- Review method: deterministic heuristics; not independent reviewer agents.'
        prReadyPath = writeSafeEvidenceArtifact(
          targetDir,
          config.evidenceDir,
          'PR_READY.md',
          [
            '# Pull Request Ready Summary',
            `\n**Goal:** ${options.goal}`,
            `**Autonomy Level:** ${level} (${levelSpec.title})`,
            '**Status:** Local preparation only; no commit, push, PR, merge, or deployment performed.',
            '\n## Verification Proof',
            '- Gate 4 Verification: PASSED',
            `- Changed Files: ${gate4.diffSnapshot.files.length}`,
            reviewMethodLine,
            '- Acceptance outcomes: see criterion-specific PASS / FAIL / UNVERIFIED in signoff report.',
            ...(invocation.taste ? [formatTasteContext(invocation.taste, 'delivery')] : [])
          ].join('\n'),
          text => this.ctx.guard.redact(text)
        )
      } else {
        removeSafeEvidenceArtifact(targetDir, config.evidenceDir, 'PR_READY.md')
      }
      const terminalAction = levelSpec.terminalState
      this.stateMachine.transition('completed', `Local delivery endpoint achieved: ${terminalAction}; remote milestones not performed`)
      this.recordDeliveryHistory(targetDir, options.goal, gate4, true, { autoRepaired })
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
        decomposedPrd,
        specContractPath,
        success: true,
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

  /**
   * Executes an RSI self-evolution cycle on the target workspace.
   */
  async executeRsi(targetDir: string = process.cwd()): Promise<EvolutionCycleResult> {
    const rsiEngine = new RsiEvolutionEngine(this.ctx)
    return rsiEngine.evolve(targetDir)
  }
}

export function formatGateSummary(gate: number, name: string, ok: boolean, detail?: string): string {
  const icon = ok ? '✅' : '❌'
  const detailStr = detail ? ` - ${detail}` : ''
  return `${icon} [Gate ${gate}: ${name}] ${ok ? 'PASSED' : 'FAILED'}${detailStr}`
}


