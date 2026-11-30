import fs from 'node:fs'
import path from 'node:path'
import { CronusKernelContext } from '../kernel.js'
import { loadCronusConfig, saveCronusConfig } from '../config.js'
import { DecisionCardGenerator, DecisionCard } from '../decision-cards.js'
import { RsiTriageEngine } from './triage.js'
import { RsiImproverEngine } from './improver.js'
import { RsiReplayEngine } from './replay.js'
import {
  RsiState,
  RsiTriageReport,
  RsiProposal,
  RsiRevision
} from './types.js'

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

  loadState(targetDir: string = process.cwd()): RsiState {
    const stateFile = RsiEvolutionEngine.getStateFilePath(targetDir)
    if (!fs.existsSync(stateFile)) {
      return {
        currentVersion: 0,
        revisions: [],
        proposals: []
      }
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf-8'))
      return {
        currentVersion: parsed.currentVersion ?? 0,
        revisions: Array.isArray(parsed.revisions) ? parsed.revisions : [],
        proposals: Array.isArray(parsed.proposals) ? parsed.proposals : [],
        lastTriageAt: parsed.lastTriageAt
      }
    } catch {
      return {
        currentVersion: 0,
        revisions: [],
        proposals: []
      }
    }
  }

  saveState(targetDir: string = process.cwd(), state: RsiState): void {
    const stateFile = RsiEvolutionEngine.getStateFilePath(targetDir)
    fs.mkdirSync(path.dirname(stateFile), { recursive: true })
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 2) + '\n', 'utf-8')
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
    const state = this.loadState(targetDir)
    const proposal = state.proposals.find(p => p.id === proposalId)

    if (!proposal) {
      throw new Error(`[Cronus RSI] Proposal not found: ${proposalId}`)
    }
    if (proposal.status === 'applied') {
      return { success: true, version: state.currentVersion, message: `Proposal ${proposalId} is already applied.` }
    }

    const configPath = path.resolve(targetDir, 'cronus.config.json')
    const agentsMdPath = path.resolve(targetDir, 'AGENTS.md')

    const previousConfigSnapshot = fs.existsSync(configPath) ? fs.readFileSync(configPath, 'utf-8') : undefined
    const previousAgentsMdSnapshot = fs.existsSync(agentsMdPath) ? fs.readFileSync(agentsMdPath, 'utf-8') : undefined

    // Apply mutations
    const { config } = loadCronusConfig(targetDir)
    let configModified = false

    if (proposal.mutation.guardRules?.protectedPaths) {
      const merged = Array.from(new Set([...(config.protectedPaths || []), ...proposal.mutation.guardRules.protectedPaths]))
      config.protectedPaths = merged
      configModified = true
    }

    if (proposal.mutation.additionalStages) {
      const mergedStages = Array.from(new Set([...(config.stages || ['typecheck', 'test']), ...proposal.mutation.additionalStages])) as ('typecheck' | 'lint' | 'test')[]
      config.stages = mergedStages
      configModified = true
    }

    if (configModified) {
      saveCronusConfig(targetDir, config)
    }

    if (proposal.mutation.promptGuidance) {
      const existingGuidance = previousAgentsMdSnapshot || '# Agent Guidelines\n'
      const updatedGuidance = existingGuidance + '\n' + proposal.mutation.promptGuidance + '\n'
      fs.writeFileSync(agentsMdPath, updatedGuidance, 'utf-8')
    }

    const nextVersion = state.currentVersion + 1
    const revision: RsiRevision = {
      version: nextVersion,
      proposalId: proposal.id,
      appliedAt: new Date().toISOString(),
      previousConfigSnapshot,
      previousAgentsMdSnapshot,
      mutation: proposal.mutation
    }

    state.currentVersion = nextVersion
    state.revisions.push(revision)
    proposal.status = 'applied'
    this.saveState(targetDir, state)

    return {
      success: true,
      version: nextVersion,
      message: `Successfully applied RSI Proposal ${proposal.id} (Version updated to v${nextVersion}).`
    }
  }

  /**
   * Rolls back to previous RSI state.
   */
  rollback(targetDir: string = process.cwd(), toVersion?: number): { success: boolean; version: number; message: string } {
    const state = this.loadState(targetDir)
    if (state.revisions.length === 0 || state.currentVersion === 0) {
      return { success: false, version: 0, message: 'No active RSI revisions to roll back.' }
    }

    const targetVer = toVersion ?? (state.currentVersion - 1)
    const latestRevision = state.revisions.pop()!

    const configPath = path.resolve(targetDir, 'cronus.config.json')
    const agentsMdPath = path.resolve(targetDir, 'AGENTS.md')

    // Restore snapshots
    if (latestRevision.previousConfigSnapshot !== undefined) {
      fs.writeFileSync(configPath, latestRevision.previousConfigSnapshot, 'utf-8')
    }
    if (latestRevision.previousAgentsMdSnapshot !== undefined) {
      fs.writeFileSync(agentsMdPath, latestRevision.previousAgentsMdSnapshot, 'utf-8')
    }

    const proposal = state.proposals.find(p => p.id === latestRevision.proposalId)
    if (proposal) {
      proposal.status = 'rolled_back'
    }

    state.currentVersion = targetVer
    this.saveState(targetDir, state)

    return {
      success: true,
      version: targetVer,
      message: `Successfully rolled back RSI from v${latestRevision.version} to v${targetVer}.`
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
    lines.push(`Active Revisions: ${state.revisions.length}`)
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
