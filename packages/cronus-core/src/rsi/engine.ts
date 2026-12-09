import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { CronusKernelContext } from '../kernel.js'
import { DEFAULT_CRONUS_CONFIG, loadCronusConfig, saveCronusConfig } from '../config.js'
import type { CronusProjectConfig } from '../config.js'
import { DecisionCardGenerator, DecisionCard } from '../decision-cards.js'
import { RsiTriageEngine } from './triage.js'
import { RsiImproverEngine } from './improver.js'
import { RsiReplayEngine } from './replay.js'
import { atomicJSON } from '../native/storage.js'
import {
  RsiState,
  RsiTriageReport,
  RsiProposal,
  RsiRevision,
  RsiMutation
} from './types.js'

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isStrings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

function isStages(value: unknown): value is NonNullable<CronusProjectConfig['stages']> {
  return isStrings(value) && value.every(stage => ['typecheck', 'lint', 'test'].includes(stage))
}

function readSnapshot(filename: string): string | undefined {
  try {
    if (!fs.lstatSync(filename).isFile()) throw new Error('Expected a regular, non-symlink file')
    const bytes = fs.readFileSync(filename)
    const text = bytes.toString('utf8')
    if (!bytes.equals(Buffer.from(text, 'utf8'))) throw new Error('Cannot snapshot non-UTF-8 bytes exactly')
    return text
  } catch (error) {
    if (isObject(error) && error.code === 'ENOENT') return undefined
    throw new Error(`[Cronus RSI] Cannot snapshot ${filename}: ${String(error)}`, { cause: error })
  }
}

function writeSnapshotAtomically(filename: string, content: string | undefined): void {
  const existing = fs.lstatSync(filename, { throwIfNoEntry: false })
  if (existing && !existing.isFile()) {
    throw new Error(`[Cronus RSI] Refusing to modify non-regular file: ${filename}`)
  }
  if (content === undefined) {
    if (existing) fs.unlinkSync(filename)
    return
  }
  const mode = existing ? (existing.mode & 0o777) : 0o644
  const tmpPath = path.join(path.dirname(filename), `.rsi-${randomUUID()}.tmp`)
  let fd: number | undefined
  let created = false
  try {
    fd = fs.openSync(
      tmpPath,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW,
      mode
    )
    created = true
    fs.writeFileSync(fd, content, 'utf-8')
    fs.fsyncSync(fd)
    fs.closeSync(fd)
    fd = undefined
    fs.renameSync(tmpPath, filename)
    created = false
  } finally {
    try {
      if (fd !== undefined) fs.closeSync(fd)
    } finally {
      if (created) fs.rmSync(tmpPath, { force: true })
    }
  }
}

function validMutation(value: unknown): boolean {
  if (!isObject(value)) return false
  if (value.promptGuidance !== undefined && typeof value.promptGuidance !== 'string') return false
  if (value.additionalStages !== undefined && !isStages(value.additionalStages)) return false
  if (value.guardRules !== undefined && (!isObject(value.guardRules) ||
    (value.guardRules.protectedPaths !== undefined && !isStrings(value.guardRules.protectedPaths)) ||
    (value.guardRules.blockedPatterns !== undefined && !isStrings(value.guardRules.blockedPatterns)))) return false
  return true
}

function configMutation(
  config: Pick<CronusProjectConfig, 'protectedPaths' | 'blockedPatterns' | 'stages'>,
  mutation: RsiMutation
): Partial<CronusProjectConfig> {
  const updates: Partial<CronusProjectConfig> = {}
  if (mutation.guardRules?.protectedPaths && mutation.guardRules.protectedPaths.length > 0) {
    updates.protectedPaths = [...new Set([...(config.protectedPaths || []), ...mutation.guardRules.protectedPaths])]
  }
  if (mutation.guardRules?.blockedPatterns && mutation.guardRules.blockedPatterns.length > 0) {
    updates.blockedPatterns = [...new Set([...(config.blockedPatterns || []), ...mutation.guardRules.blockedPatterns])]
  }
  if (mutation.additionalStages && mutation.additionalStages.length > 0) {
    updates.stages = [...new Set([...(config.stages || ['typecheck', 'test']), ...mutation.additionalStages])]
  }
  return updates
}

function historicalConfigSnapshot(revision: RsiRevision, targetDir: string): string | undefined {
  // Without the original primary config, an alternate .cronusrc may have supplied defaults.
  if (revision.previousConfigSnapshot == null) return undefined
  try {
    const previous: unknown = JSON.parse(revision.previousConfigSnapshot)
    if (!isObject(previous) ||
      (previous.protectedPaths !== undefined && !isStrings(previous.protectedPaths)) ||
      (previous.blockedPatterns !== undefined && !isStrings(previous.blockedPatterns)) ||
      (previous.stages !== undefined && !isStages(previous.stages))) return undefined
    const updates = configMutation({
      protectedPaths: isStrings(previous.protectedPaths) ? previous.protectedPaths : DEFAULT_CRONUS_CONFIG.protectedPaths,
      blockedPatterns: isStrings(previous.blockedPatterns) ? previous.blockedPatterns : undefined,
      stages: isStages(previous.stages) ? previous.stages : DEFAULT_CRONUS_CONFIG.stages
    }, revision.mutation)
    return JSON.stringify({
      ...DEFAULT_CRONUS_CONFIG, ...previous,
      name: previous.name || path.basename(path.resolve(targetDir)), ...updates
    }, null, 2) + '\n'
  } catch (error) {
    throw new Error(`[Cronus RSI] Cannot derive historical config for v${revision.version}: ${String(error)}`, { cause: error })
  }
}

function assertState(value: unknown): asserts value is RsiState {
  function invalid(): never { throw new Error('Invalid RSI state or revision history') }
  if (!isObject(value) || !Number.isSafeInteger(value.currentVersion) || typeof value.currentVersion !== 'number' ||
    value.currentVersion < 0 || !Array.isArray(value.revisions) || !Array.isArray(value.proposals)) invalid()
  if (value.lastTriageAt !== undefined && typeof value.lastTriageAt !== 'string') invalid()
  const ids = new Set<string>()
  for (const proposal of value.proposals) {
    if (!isObject(proposal) || typeof proposal.id !== 'string' || !proposal.id || ids.has(proposal.id) ||
      !Number.isSafeInteger(proposal.version) || typeof proposal.version !== 'number' || proposal.version < 1 ||
      !validMutation(proposal.mutation) ||
      !['draft', 'replay_passed', 'replay_failed', 'applied', 'rejected', 'rolled_back'].includes(String(proposal.status))) invalid()
    ids.add(proposal.id)
  }
  let activeVersion = 0
  for (const revision of value.revisions) {
    if (!isObject(revision) || !Number.isSafeInteger(revision.version) || typeof revision.version !== 'number' || revision.version < 1 ||
      typeof revision.proposalId !== 'string' || typeof revision.appliedAt !== 'string' || !validMutation(revision.mutation)) invalid()
    for (const key of ['previousConfigSnapshot', 'previousAgentsMdSnapshot']) {
      if (revision[key] != null && typeof revision[key] !== 'string') invalid()
    }
    for (const [after, before] of [
      ['appliedConfigSnapshot', 'previousConfigSnapshot'],
      ['appliedAgentsMdSnapshot', 'previousAgentsMdSnapshot']
    ] as const) {
      if (revision[after] !== undefined && revision[before] === undefined) invalid()
    }
    for (const key of ['appliedConfigSnapshot', 'appliedAgentsMdSnapshot', 'rolledBackAt']) {
      if (revision[key] !== undefined && typeof revision[key] !== 'string') invalid()
    }
    if (revision.rolledBackAt === '') invalid()
    if (revision.rolledBackAt === undefined) {
      if (revision.version !== ++activeVersion ||
        !value.proposals.some(p => p.id === revision.proposalId && p.status === 'applied')) invalid()
    }
  }
  if (activeVersion !== value.currentVersion) invalid()
}

export interface EvolutionCycleResult {
  report: RsiTriageReport
  proposal: RsiProposal | null
  decisionCard?: DecisionCard
}

export class RsiEvolutionEngine {
  private triageEngine: RsiTriageEngine
  private improverEngine: RsiImproverEngine
  private replayEngine: RsiReplayEngine

  constructor(ctx: CronusKernelContext) {
    this.triageEngine = new RsiTriageEngine()
    this.improverEngine = new RsiImproverEngine()
    this.replayEngine = new RsiReplayEngine(ctx)
  }

  static getStateFilePath(targetDir: string = process.cwd()): string {
    const { config } = loadCronusConfig(targetDir)
    const evidenceDir = path.isAbsolute(config.evidenceDir || '.cronus-evidence')
      ? config.evidenceDir!
      : path.resolve(targetDir, config.evidenceDir || '.cronus-evidence')
    return path.join(evidenceDir, 'rsi', 'state.json')
  }

  /** Only a missing store represents an empty history; unreadable or invalid state is fatal. */
  loadState(targetDir: string = process.cwd()): RsiState {
    return this.readStateFile(RsiEvolutionEngine.getStateFilePath(targetDir))
  }

  private readStateFile(stateFile: string): RsiState {
    let content: string
    try {
      if (!fs.lstatSync(stateFile).isFile()) throw new Error('Expected a regular, non-symlink state file')
      const bytes = fs.readFileSync(stateFile)
      content = bytes.toString('utf8')
      if (!bytes.equals(Buffer.from(content, 'utf8'))) throw new Error('Invalid UTF-8 state')
    } catch (error) {
      if (isObject(error) && error.code === 'ENOENT') return { currentVersion: 0, revisions: [], proposals: [] }
      throw new Error(`[Cronus RSI] Cannot read state ${stateFile}: ${String(error)}`, { cause: error })
    }
    try {
      const parsed: unknown = JSON.parse(content)
      assertState(parsed)
      return parsed
    } catch (error) {
      throw new Error(`[Cronus RSI] Invalid state in ${stateFile}: ${String(error)}`, { cause: error })
    }
  }

  saveState(targetDir: string = process.cwd(), state: RsiState): void {
    this.writeStateFile(RsiEvolutionEngine.getStateFilePath(targetDir), state)
  }

  private writeStateFile(stateFile: string, state: RsiState): void {
    this.readStateFile(stateFile)
    try {
      assertState(state)
      atomicJSON(stateFile, state)
    } catch (error) {
      throw new Error(`[Cronus RSI] Cannot save state ${stateFile}: ${String(error)}`, { cause: error })
    }
  }

  /**
   * Runs defect triage on past delivery records.
   */
  triage(targetDir: string = process.cwd()): RsiTriageReport {
    const report = this.triageEngine.triage(targetDir)
    const state = this.loadState(targetDir)
    state.lastTriageAt = report.timestamp
    this.saveState(targetDir, state)
    return report
  }

  /**
   * Executes a complete RSI self-evolution cycle:
   * 1. Triage history
   * 2. Generate improvement proposal
   * 3. Holdout replay verification
   * 4. Generate Decision Card for human approval
   */
  async evolve(targetDir: string = process.cwd()): Promise<EvolutionCycleResult> {
    const state = this.loadState(targetDir)
    const report = this.triageEngine.triage(targetDir)
    state.lastTriageAt = report.timestamp

    if (report.defects.length === 0) {
      this.saveState(targetDir, state)
      return { report, proposal: null }
    }

    const { config } = loadCronusConfig(targetDir)
    const nextVersion = state.currentVersion + 1
    const proposal = this.improverEngine.generateProposal(report, config, nextVersion)

    if (!proposal) {
      this.saveState(targetDir, state)
      return { report, proposal: null }
    }

    // Holdout replay verification
    const replayResult = await this.replayEngine.verifyProposal(targetDir, proposal)
    proposal.status = replayResult.passed ? 'replay_passed' : 'replay_failed'
    proposal.verifiedAt = new Date().toISOString()
    proposal.replayNotes = replayResult.notes

    // Save proposal into state
    const existingIdx = state.proposals.findIndex(p => p.id === proposal.id)
    if (existingIdx >= 0) {
      state.proposals[existingIdx] = proposal
    } else {
      state.proposals.push(proposal)
    }
    this.saveState(targetDir, state)

    // Generate Decision Card
    const decisionCard = DecisionCardGenerator.createRsiEvolutionCard({
      proposalId: proposal.id,
      title: proposal.title,
      target: proposal.target,
      rationale: proposal.rationale,
      replayPassed: replayResult.passed
    })

    return {
      report,
      proposal,
      decisionCard
    }
  }

  /**
   * Applies an approved RSI proposal.
   */
  applyProposal(targetDir: string = process.cwd(), proposalId: string): { success: boolean; version: number; message: string } {
    const stateFile = RsiEvolutionEngine.getStateFilePath(targetDir)
    const state = this.readStateFile(stateFile)
    const proposal = state.proposals.find(p => p.id === proposalId)

    if (!proposal) {
      throw new Error(`[Cronus RSI] Proposal not found: ${proposalId}`)
    }
    if (proposal.status === 'applied') {
      return { success: true, version: state.currentVersion, message: `Proposal ${proposalId} is already applied.` }
    }
    if (proposal.status !== 'replay_passed') {
      throw new Error(
        `[Cronus RSI] Cannot apply proposal ${proposalId} with status "${proposal.status}": proposal must pass holdout replay first`
      )
    }

    const configPath = path.resolve(targetDir, 'cronus.config.json')
    const agentsMdPath = path.resolve(targetDir, 'AGENTS.md')

    const previousConfigSnapshot = readSnapshot(configPath)
    const previousAgentsMdSnapshot = readSnapshot(agentsMdPath)

    // Apply mutations
    const { config } = loadCronusConfig(targetDir)
    const updates = configMutation(config, proposal.mutation)
    const configModified = Object.keys(updates).length > 0
    const agentsModified = Boolean(proposal.mutation.promptGuidance)
    Object.assign(config, updates)

    const nextVersion = state.currentVersion + 1
    try {
      if (configModified) {
        saveCronusConfig(targetDir, config)
      }

      if (proposal.mutation.promptGuidance) {
        const existingGuidance = previousAgentsMdSnapshot || '# Agent Guidelines\n'
        const updatedGuidance = existingGuidance + '\n' + proposal.mutation.promptGuidance + '\n'
        writeSnapshotAtomically(agentsMdPath, updatedGuidance)
      }

      const revision: RsiRevision = {
        version: nextVersion,
        proposalId: proposal.id,
        appliedAt: new Date().toISOString(),
        previousConfigSnapshot: previousConfigSnapshot ?? null,
        previousAgentsMdSnapshot: previousAgentsMdSnapshot ?? null,
        appliedConfigSnapshot: configModified ? readSnapshot(configPath) : undefined,
        appliedAgentsMdSnapshot: agentsModified ? readSnapshot(agentsMdPath) : undefined,
        mutation: proposal.mutation
      }

      state.currentVersion = nextVersion
      state.revisions.push(revision)
      proposal.status = 'applied'
      this.writeStateFile(stateFile, state)
    } catch (error) {
      if (configModified) {
        try { writeSnapshotAtomically(configPath, previousConfigSnapshot) } catch { /* preserve primary error */ }
      }
      if (agentsModified) {
        try { writeSnapshotAtomically(agentsMdPath, previousAgentsMdSnapshot) } catch { /* preserve primary error */ }
      }
      throw error
    }

    return {
      success: true,
      version: nextVersion,
      message: `Successfully applied RSI Proposal ${proposal.id} (Version updated to v${nextVersion}).`
    }
  }

  /**
   * Restores all active revisions above the target, retaining their snapshots.
   */
  rollback(targetDir: string = process.cwd(), toVersion?: number): { success: boolean; version: number; message: string } {
    const stateFile = RsiEvolutionEngine.getStateFilePath(targetDir)
    const state = this.readStateFile(stateFile)
    const targetVer = toVersion ?? (state.currentVersion - 1)
    if (toVersion !== undefined && (!Number.isInteger(toVersion) || toVersion < 0 || toVersion >= state.currentVersion)) {
      throw new Error(`[Cronus RSI] Invalid rollback target: ${toVersion}`)
    }
    if (state.currentVersion === 0) {
      return { success: false, version: 0, message: 'No active RSI revisions to roll back.' }
    }
    const revisions = state.revisions.filter(r => !r.rolledBackAt && r.version > targetVer).reverse()
    const configPath = path.resolve(targetDir, 'cronus.config.json')
    const agentsMdPath = path.resolve(targetDir, 'AGENTS.md')
    const restorations = new Map<string, string | undefined>()
    const beforeRollback = new Map<string, string>()
    // Preflight the whole chain before touching any file or state.
    for (const revision of revisions) {
      const configChanged = Boolean(
        revision.mutation.guardRules?.protectedPaths?.length ||
        revision.mutation.guardRules?.blockedPatterns?.length ||
        revision.mutation.additionalStages?.length
      )
      const files = [
        { filename: configPath, changed: configChanged,
          before: revision.previousConfigSnapshot,
          after: revision.appliedConfigSnapshot ?? (configChanged ? historicalConfigSnapshot(revision, targetDir) : undefined) },
        { filename: agentsMdPath, changed: Boolean(revision.mutation.promptGuidance),
          before: revision.previousAgentsMdSnapshot,
          after: revision.appliedAgentsMdSnapshot ??
            ((revision.previousAgentsMdSnapshot || '# Agent Guidelines\n') + '\n' + revision.mutation.promptGuidance + '\n') }
      ]
      for (const file of files) {
        if (!file.changed) continue
        if (file.after === undefined) {
          throw new Error(`[Cronus RSI] Cannot safely roll back v${revision.version}: missing post-apply snapshot for ${file.filename}`)
        }
        const current = restorations.has(file.filename)
          ? restorations.get(file.filename)
          : readSnapshot(file.filename)
        if (current !== file.after) {
          throw new Error(`[Cronus RSI] Rollback conflict: ${file.filename} differs from RSI v${revision.version}`)
        }
        if (!beforeRollback.has(file.filename)) {
          beforeRollback.set(file.filename, current)
        }
        restorations.set(file.filename, file.before ?? undefined)
      }
    }
    const previousVersion = state.currentVersion
    try {
      for (const [filename, content] of restorations) {
        writeSnapshotAtomically(filename, content)
      }
      for (const revision of revisions) {
        revision.rolledBackAt = new Date().toISOString()
        const proposal = state.proposals.find(p => p.id === revision.proposalId)
        if (proposal) proposal.status = 'rolled_back'
      }
      state.currentVersion = targetVer
      this.writeStateFile(stateFile, state)
    } catch (error) {
      for (const [filename, originalContent] of beforeRollback) {
        try { writeSnapshotAtomically(filename, originalContent) } catch { /* preserve primary error */ }
      }
      throw error
    }

    return {
      success: true,
      version: targetVer,
      message: `Successfully rolled back RSI from v${previousVersion} to v${targetVer}.`
    }
  }

  /**
   * Formats RSI status for CLI display.
   */
  formatStatus(targetDir: string = process.cwd()): string {
    const state = this.loadState(targetDir)
    const report = this.triageEngine.triage(targetDir)

    const lines: string[] = []
    lines.push(`=============================================================`)
    lines.push(`🧬 [Cronus RSI Evolution Engine] Status Overview`)
    lines.push(`=============================================================`)
    lines.push(`Current Version: v${state.currentVersion}`)
    lines.push(`Active Revisions: ${state.revisions.filter(r => !r.rolledBackAt).length}`)
    lines.push(`Total Proposals: ${state.proposals.length}`)
    lines.push(`Triage Health: ${report.recommendation.toUpperCase()}`)
    lines.push(`Problem Runs Rate: ${report.problemRatePercent}% (${report.problemRunsCount}/${report.totalRunsAnalyzed} runs)`)

    if (report.defects.length > 0) {
      lines.push(`\n--- Active Detected Defects ---`)
      for (const d of report.defects) {
        lines.push(`- [${d.signalKind.toUpperCase()}] ${d.title} (Count: ${d.count})`)
        lines.push(`  Action: ${d.suggestedAction}`)
      }
    }

    const pendingProposals = state.proposals.filter(p => p.status === 'replay_passed' || p.status === 'draft')
    if (pendingProposals.length > 0) {
      lines.push(`\n--- Pending Evolution Proposals ---`)
      for (const p of pendingProposals) {
        lines.push(`- Proposal ${p.id} (v${p.version}) [${p.status.toUpperCase()}]`)
        lines.push(`  ${p.title}`)
      }
    }

    lines.push(`\n--- Next Recommended Action ---`)
    if (pendingProposals.length > 0 && pendingProposals[0]) {
      lines.push(`💡 Review or apply proposal: "cronus rsi apply ${pendingProposals[0].id}"`)
    } else if (report.defects.length > 0) {
      lines.push(`💡 Formulate new evolution proposal: "cronus rsi evolve"`)
    } else {
      lines.push(`💡 System is clean. Run "cronus rsi triage" periodically to monitor failure patterns.`)
    }

    return lines.join('\n')
  }
}
