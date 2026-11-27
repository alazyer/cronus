import { describe, it, expect, vi, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createCronusKernel } from '../src/kernel.js'
import { DeliveryPipeline } from '../src/delivery-pipeline.js'
import {
  RsiTriageEngine,
  RsiImproverEngine,
  RsiReplayEngine,
  RsiEvolutionEngine
} from '../src/rsi/index.js'
import { DeliveryRunRecord } from '../src/history.js'

function createTempWorkspace(label: string): string {
  const dir = fs.mkdtempSync(path.join(process.cwd(), `.cronus-rsi-${label}-`))
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
    name: `${label}-app`,
    scripts: { typecheck: 'node -e "process.exit(0)"', test: 'node -e "process.exit(0)"' }
  }))
  fs.writeFileSync(path.join(dir, 'cronus.config.json'), JSON.stringify({
    name: `${label}-app`,
    version: '1.0',
    stages: ['typecheck', 'test'],
    protectedPaths: ['.env']
  }))
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# Project Instructions\nBase instructions.\n')
  return dir
}

describe('Cronus RSI (Recursive Self-Improvement) Engine', () => {
  afterEach(() => vi.restoreAllMocks())

  describe('RsiTriageEngine', () => {
    it('reports stable status when history is empty or entirely passing', () => {
      const triage = new RsiTriageEngine()
      const emptyReport = triage.triage(process.cwd(), [])
      expect(emptyReport.recommendation).toBe('stable')
      expect(emptyReport.signals).toHaveLength(0)
      expect(emptyReport.defects).toHaveLength(0)

      const passingRecords: DeliveryRunRecord[] = [
        {
          id: 'run-1',
          timestamp: new Date().toISOString(),
          goal: 'Clean Feature',
          passed: true,
          totalDurationMs: 100,
          tsErrorsCount: 0,
          testFailuresCount: 0
        }
      ]
      const cleanReport = triage.triage(process.cwd(), passingRecords)
      expect(cleanReport.recommendation).toBe('stable')
      expect(cleanReport.problemRunsCount).toBe(0)
    })

    it('identifies repair churn, review blockers, and verification failures as defects', () => {
      const triage = new RsiTriageEngine()
      const problematicRecords: (DeliveryRunRecord & { decisionCardReason?: string; blockers?: string[] })[] = [
        {
          id: 'run-repair',
          timestamp: new Date().toISOString(),
          goal: 'Flaky Auth Feature',
          passed: true,
          autoRepaired: true,
          totalDurationMs: 400,
          tsErrorsCount: 0,
          testFailuresCount: 0
        },
        {
          id: 'run-fail',
          timestamp: new Date().toISOString(),
          goal: 'Broken Service',
          passed: false,
          totalDurationMs: 200,
          tsErrorsCount: 3,
          testFailuresCount: 1
        },
        {
          id: 'run-blocked',
          timestamp: new Date().toISOString(),
          goal: 'Leaked Secrets',
          passed: false,
          totalDurationMs: 50,
          tsErrorsCount: 0,
          testFailuresCount: 0,
          blockers: ['Direct edit to .env.production intercepted'],
          decisionCardReason: 'review_impasse'
        }
      ]

      const report = triage.triage(process.cwd(), problematicRecords as any)
      expect(report.totalRunsAnalyzed).toBe(3)
      expect(report.problemRunsCount).toBe(3)
      expect(report.problemRatePercent).toBe(100)
      expect(report.recommendation).toBe('critical_action_required')

      expect(report.signals.some(s => s.kind === 'repair_churn')).toBe(true)
      expect(report.signals.some(s => s.kind === 'verification_failure')).toBe(true)
      expect(report.signals.some(s => s.kind === 'review_blocker')).toBe(true)
      expect(report.signals.some(s => s.kind === 'decision_card_escalation')).toBe(true)
      expect(report.defects.length).toBeGreaterThanOrEqual(3)
    })
  })

  describe('RsiImproverEngine', () => {
    it('prioritizes review blockers and generates guard_rule proposals', () => {
      const triage = new RsiTriageEngine()
      const improver = new RsiImproverEngine()

      const records = [
        {
          id: 'run-sec',
          timestamp: new Date().toISOString(),
          goal: 'Leaked Creds',
          passed: false,
          totalDurationMs: 50,
          tsErrorsCount: 0,
          testFailuresCount: 0,
          blockers: ['Security violation: production credentials accessed']
        }
      ]
      const report = triage.triage(process.cwd(), records as any)
      const proposal = improver.generateProposal(report, { protectedPaths: ['.env'] }, 1)

      expect(proposal).not.toBeNull()
      expect(proposal?.target).toBe('guard_rule')
      expect(proposal?.mutation.guardRules?.protectedPaths).toContain('deploy/secrets/**')
      expect(proposal?.evidenceRunIds).toContain('run-sec')
      expect(proposal?.status).toBe('draft')
    })

    it('generates prompt_spec guidance proposals when repair churn dominates', () => {
      const triage = new RsiTriageEngine()
      const improver = new RsiImproverEngine()

      const records = [
        {
          id: 'run-churn-1',
          timestamp: new Date().toISOString(),
          goal: 'Churn Loop 1',
          passed: true,
          autoRepaired: true,
          totalDurationMs: 300,
          tsErrorsCount: 0,
          testFailuresCount: 0
        },
        {
          id: 'run-churn-2',
          timestamp: new Date().toISOString(),
          goal: 'Churn Loop 2',
          passed: true,
          autoRepaired: true,
          totalDurationMs: 350,
          tsErrorsCount: 0,
          testFailuresCount: 0
        }
      ]
      const report = triage.triage(process.cwd(), records as any)
      const proposal = improver.generateProposal(report, {}, 2)

      expect(proposal).not.toBeNull()
      expect(proposal?.target).toBe('prompt_spec')
      expect(proposal?.mutation.promptGuidance).toContain('TDD Enforcement')
      expect(proposal?.mutation.promptGuidance).toContain('Learned Guideline (RSI v2')
    })
  })

  describe('RsiReplayEngine & RsiEvolutionEngine End-to-End Lifecycle', () => {
    it('executes full cycle: triage -> improver -> holdout replay -> decision card -> apply -> rollback', async () => {
      const kernel = await createCronusKernel()
      const tempDir = createTempWorkspace('full-lifecycle')

      try {
        const historyFile = path.join(tempDir, '.cronus-evidence', 'history.json')
        fs.mkdirSync(path.dirname(historyFile), { recursive: true })
        fs.writeFileSync(historyFile, JSON.stringify([
          {
            id: 'run-hist-1',
            timestamp: new Date().toISOString(),
            goal: 'Unsafe DB update',
            passed: false,
            totalDurationMs: 120,
            tsErrorsCount: 0,
            testFailuresCount: 0,
            blockers: ['Direct write to protected production credentials']
          }
        ], null, 2))

        const rsi = new RsiEvolutionEngine(kernel)

        // 1. Triage
        const triageReport = rsi.triage(tempDir)
        expect(triageReport.problemRunsCount).toBe(1)
        expect(triageReport.defects.length).toBeGreaterThan(0)

        // 2. Evolve (Generates proposal + Replay + Decision Card)
        const evolveResult = await rsi.evolve(tempDir)
        expect(evolveResult.proposal).not.toBeNull()
        expect(evolveResult.proposal?.status).toBe('replay_passed')
        expect(evolveResult.decisionCard).toBeDefined()
        expect(evolveResult.decisionCard?.reason).toBe('rsi_evolution')
        expect(evolveResult.decisionCard?.formattedMarkdown).toContain('[RECOMMENDED ⭐]')

        // 3. Status check
        const statusText = rsi.formatStatus(tempDir)
        expect(statusText).toContain('Total Proposals: 1')
        expect(statusText).toContain('Current Version: v0')

        // 4. Apply Proposal
        const applyRes = rsi.applyProposal(tempDir, evolveResult.proposal!.id)
        expect(applyRes.success).toBe(true)
        expect(applyRes.version).toBe(1)

        // Verify config was mutated
        const updatedConfig = JSON.parse(fs.readFileSync(path.join(tempDir, 'cronus.config.json'), 'utf-8'))
        expect(updatedConfig.protectedPaths).toContain('deploy/secrets/**')

        const stateAfterApply = rsi.loadState(tempDir)
        expect(stateAfterApply.currentVersion).toBe(1)
        expect(stateAfterApply.revisions).toHaveLength(1)

        // 5. Rollback
        const rollbackRes = rsi.rollback(tempDir)
        expect(rollbackRes.success).toBe(true)
        expect(rollbackRes.version).toBe(0)

        const rolledBackConfig = JSON.parse(fs.readFileSync(path.join(tempDir, 'cronus.config.json'), 'utf-8'))
        expect(rolledBackConfig.protectedPaths).not.toContain('deploy/secrets/**')
        expect(rolledBackConfig.protectedPaths).toEqual(['.env'])
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true })
      }
    })

    it('integrates with DeliveryPipeline.executeRsi() directly', async () => {
      const kernel = await createCronusKernel()
      const pipeline = new DeliveryPipeline(kernel)
      const tempDir = createTempWorkspace('pipeline-rsi')

      try {
        const historyFile = path.join(tempDir, '.cronus-evidence', 'history.json')
        fs.mkdirSync(path.dirname(historyFile), { recursive: true })
        fs.writeFileSync(historyFile, JSON.stringify([
          {
            id: 'run-pipe-1',
            timestamp: new Date().toISOString(),
            goal: 'Heavy Auto-Repair Run',
            passed: true,
            autoRepaired: true,
            totalDurationMs: 500,
            tsErrorsCount: 0,
            testFailuresCount: 0
          }
        ], null, 2))

        const result = await pipeline.executeRsi(tempDir)
        expect(result.report.problemRunsCount).toBe(1)
        expect(result.proposal).not.toBeNull()
        expect(result.proposal?.target).toBe('prompt_spec')
        expect(result.proposal?.status).toBe('replay_passed')
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true })
      }
    })
  })
})
