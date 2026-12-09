import { describe, it, expect, vi, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createCronusKernel } from '../src/kernel.js'
import { DeliveryPipeline } from '../src/delivery-pipeline.js'
import { AdversarialReviewEngine } from '../src/adversarial-review.js'
import { AutoRepairEngine } from '../src/auto-repair.js'
import {
  RsiTriageEngine,
  RsiImproverEngine,
  RsiReplayEngine,
  RsiEvolutionEngine
} from '../src/rsi/index.js'
import { DeliveryHistoryTracker, DeliveryRunRecord } from '../src/history.js'
import type { RsiMutation, RsiProposal } from '../src/rsi/types.js'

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

function stageProposal(rsi: RsiEvolutionEngine, dir: string, id: string, mutation: RsiMutation): void {
  const state = rsi.loadState(dir)
  state.proposals.push({
    id, version: state.currentVersion + 1, title: 'Rule', rationale: 'Defect',
    target: 'prompt_spec', mutation, evidenceRunIds: [],
    status: 'replay_passed', createdAt: new Date().toISOString()
  })
  rsi.saveState(dir, state)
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
    it.each(['spawn', 'timeout'])('does not certify a %s verifier error and allows a clean retry', async kind => {
      const kernel = await createCronusKernel()
      const replay = new RsiReplayEngine(kernel)
      const secret = 'ghp_' + 'Q'.repeat(36)
      const failure = Object.assign(new Error(`Verifier failed with ${secret}`), {
        code: kind === 'spawn' ? 'ENOENT' : 'ETIMEDOUT'
      })
      const verify = vi.spyOn(kernel.verifier, 'verify')
        .mockRejectedValueOnce(failure)
        .mockResolvedValueOnce({
          ok: true, totalDurationMs: 1, stages: {}, tsDiagnostics: [],
          testFailures: [], feedbackPrompt: '', summary: 'Clean baseline'
        })
      const proposal: RsiProposal = {
        id: 'replay-error', version: 1, title: 'Guidance', rationale: 'Repair churn',
        target: 'prompt_spec', mutation: { promptGuidance: 'Verify before delivery' },
        evidenceRunIds: [], status: 'draft', createdAt: new Date().toISOString()
      }

      const result = await replay.verifyProposal(process.cwd(), proposal)
      expect(result.passed).toBe(false)
      expect(result.notes).toContain('Baseline verification could not complete')
      expect(result.notes).not.toContain(secret)
      expect((await replay.verifyProposal(process.cwd(), proposal)).passed).toBe(true)
      expect(verify).toHaveBeenCalledTimes(2)
    })

    it('persists failed replay evidence and recommends rejection when the verifier throws', async () => {
      const kernel = await createCronusKernel()
      const rsi = new RsiEvolutionEngine(kernel)
      const dir = createTempWorkspace('replay-error')
      try {
        DeliveryHistoryTracker.recordRun(dir, {
          goal: 'Repair churn', passed: true, autoRepaired: true,
          totalDurationMs: 1, tsErrorsCount: 0, testFailuresCount: 0
        })
        const configPath = path.join(dir, 'cronus.config.json')
        const agentsPath = path.join(dir, 'AGENTS.md')
        const before = [fs.readFileSync(configPath), fs.readFileSync(agentsPath)]
        vi.spyOn(kernel.verifier, 'verify').mockRejectedValue(new Error('Baseline unavailable'))

        const result = await rsi.evolve(dir)
        expect(result.proposal?.status).toBe('replay_failed')
        expect(result.proposal?.replayNotes).toContain('Baseline verification could not complete')
        expect(result.decisionCard?.recommendedOptionId).toBe('reject_proposal')
        const state = rsi.loadState(dir)
        expect(state.proposals).toEqual([result.proposal])
        expect(state.currentVersion).toBe(0)
        expect(state.revisions).toEqual([])
        expect([fs.readFileSync(configPath), fs.readFileSync(agentsPath)]).toEqual(before)
        expect(() => rsi.applyProposal(dir, result.proposal!.id)).toThrow('must pass holdout replay first')
        expect([fs.readFileSync(configPath), fs.readFileSync(agentsPath)]).toEqual(before)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it.each(['draft', 'replay_failed', 'rejected', 'rolled_back'] as const)(
      'rejects applying proposal in %s status without touching workspace files or state',
      async status => {
        const rsi = new RsiEvolutionEngine(await createCronusKernel())
        const dir = createTempWorkspace(`unapproved-${status}`)
        const configPath = path.join(dir, 'cronus.config.json')
        const agentsPath = path.join(dir, 'AGENTS.md')
        const stateFile = RsiEvolutionEngine.getStateFilePath(dir)
        try {
          const state = rsi.loadState(dir)
          state.proposals.push({
            id: `prop-${status}`,
            version: 1,
            title: 'Unapproved rule',
            rationale: 'Unverified',
            target: 'prompt_spec',
            mutation: { additionalStages: ['lint'], promptGuidance: 'Should not apply' },
            evidenceRunIds: [],
            status,
            createdAt: new Date().toISOString()
          })
          rsi.saveState(dir, state)
          const before = [configPath, agentsPath, stateFile].map(f => fs.readFileSync(f))

          expect(() => rsi.applyProposal(dir, `prop-${status}`)).toThrow('must pass holdout replay first')
          expect([configPath, agentsPath, stateFile].map(f => fs.readFileSync(f))).toEqual(before)
        } finally {
          fs.rmSync(dir, { recursive: true, force: true })
        }
      }
    )

    it('detaches hardlinked AGENTS.md and cronus.config.json during applyProposal and rollback', async () => {
      const rsi = new RsiEvolutionEngine(await createCronusKernel())
      const dir = createTempWorkspace('hardlink-safety')
      const configPath = path.join(dir, 'cronus.config.json')
      const agentsPath = path.join(dir, 'AGENTS.md')
      const externalConfig = path.join(dir, 'external-config.json')
      const externalAgents = path.join(dir, 'external-agents.md')
      try {
        const origConfig = fs.readFileSync(configPath, 'utf8')
        const origAgents = fs.readFileSync(agentsPath, 'utf8')
        fs.linkSync(configPath, externalConfig)
        fs.linkSync(agentsPath, externalAgents)

        stageProposal(rsi, dir, 'hl-1', { additionalStages: ['lint'], promptGuidance: 'Hardlink safe guidance' })
        rsi.applyProposal(dir, 'hl-1')

        expect(fs.readFileSync(externalConfig, 'utf8')).toBe(origConfig)
        expect(fs.readFileSync(externalAgents, 'utf8')).toBe(origAgents)
        expect(fs.statSync(configPath).nlink).toBe(1)
        expect(fs.statSync(agentsPath).nlink).toBe(1)

        const appliedConfig = fs.readFileSync(configPath, 'utf8')
        const appliedAgents = fs.readFileSync(agentsPath, 'utf8')
        const postApplyExternalConfig = path.join(dir, 'post-apply-config.json')
        const postApplyExternalAgents = path.join(dir, 'post-apply-agents.md')
        fs.linkSync(configPath, postApplyExternalConfig)
        fs.linkSync(agentsPath, postApplyExternalAgents)

        expect(rsi.rollback(dir).version).toBe(0)
        expect(fs.readFileSync(postApplyExternalConfig, 'utf8')).toBe(appliedConfig)
        expect(fs.readFileSync(postApplyExternalAgents, 'utf8')).toBe(appliedAgents)
        expect(fs.readFileSync(configPath, 'utf8')).toBe(origConfig)
        expect(fs.readFileSync(agentsPath, 'utf8')).toBe(origAgents)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it('restores workspace files when state persistence fails during applyProposal or rollback', async () => {
      const rsi = new RsiEvolutionEngine(await createCronusKernel())
      const dir = createTempWorkspace('transactional-apply-rollback')
      const configPath = path.join(dir, 'cronus.config.json')
      const agentsPath = path.join(dir, 'AGENTS.md')
      const stateFile = RsiEvolutionEngine.getStateFilePath(dir)
      try {
        const origConfig = fs.readFileSync(configPath, 'utf8')
        const origAgents = fs.readFileSync(agentsPath, 'utf8')
        stageProposal(rsi, dir, 'tx-1', { additionalStages: ['lint'], promptGuidance: 'Transactional rule' })
        const origState = fs.readFileSync(stateFile, 'utf8')

        const realRename = fs.renameSync.bind(fs)
        vi.spyOn(fs, 'renameSync').mockImplementation((oldPath, newPath) => {
          if (String(newPath) === stateFile) throw new Error('Simulated state persistence failure')
          return realRename(oldPath, newPath)
        })

        expect(() => rsi.applyProposal(dir, 'tx-1')).toThrow('Simulated state persistence failure')
        expect(fs.readFileSync(configPath, 'utf8')).toBe(origConfig)
        expect(fs.readFileSync(agentsPath, 'utf8')).toBe(origAgents)
        expect(fs.readFileSync(stateFile, 'utf8')).toBe(origState)

        vi.restoreAllMocks()
        expect(rsi.applyProposal(dir, 'tx-1').version).toBe(1)
        const appliedConfig = fs.readFileSync(configPath, 'utf8')
        const appliedAgents = fs.readFileSync(agentsPath, 'utf8')
        const appliedState = fs.readFileSync(stateFile, 'utf8')

        vi.spyOn(fs, 'renameSync').mockImplementation((oldPath, newPath) => {
          if (String(newPath) === stateFile) throw new Error('Simulated rollback persistence failure')
          return realRename(oldPath, newPath)
        })

        expect(() => rsi.rollback(dir)).toThrow('Simulated rollback persistence failure')
        expect(fs.readFileSync(configPath, 'utf8')).toBe(appliedConfig)
        expect(fs.readFileSync(agentsPath, 'utf8')).toBe(appliedAgents)
        expect(fs.readFileSync(stateFile, 'utf8')).toBe(appliedState)

        vi.restoreAllMocks()
        expect(rsi.rollback(dir).version).toBe(0)
        expect(fs.readFileSync(configPath, 'utf8')).toBe(origConfig)
        expect(fs.readFileSync(agentsPath, 'utf8')).toBe(origAgents)

        fs.unlinkSync(configPath)
        fs.unlinkSync(agentsPath)
        stageProposal(rsi, dir, 'tx-created', { additionalStages: ['lint'], promptGuidance: 'Created rule' })
        const createdStateFile = RsiEvolutionEngine.getStateFilePath(dir)
        const stateBeforeCreated = fs.readFileSync(createdStateFile, 'utf8')
        vi.spyOn(fs, 'renameSync').mockImplementation((oldPath, newPath) => {
          if (String(newPath) === createdStateFile) throw new Error('Simulated created-file persistence failure')
          return realRename(oldPath, newPath)
        })

        expect(() => rsi.applyProposal(dir, 'tx-created')).toThrow('Simulated created-file persistence failure')
        expect(fs.existsSync(configPath)).toBe(false)
        expect(fs.existsSync(agentsPath)).toBe(false)
        expect(fs.readFileSync(createdStateFile, 'utf8')).toBe(stateBeforeCreated)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it('restores every revision from v2 to v0 and retains rollback material', async () => {
      const rsi = new RsiEvolutionEngine(await createCronusKernel())
      const dir = createTempWorkspace('multi-rollback')
      const configPath = path.join(dir, 'cronus.config.json')
      const agentsPath = path.join(dir, 'AGENTS.md')
      const originalConfig = fs.readFileSync(configPath, 'utf8')
      const originalAgents = fs.readFileSync(agentsPath, 'utf8')
      try {
        const mutations: RsiMutation[] = [
          { guardRules: { protectedPaths: ['private/**'] }, promptGuidance: 'First rule' },
          { additionalStages: ['lint'], promptGuidance: 'Second rule' }
        ]
        for (const [index, mutation] of mutations.entries()) {
          stageProposal(rsi, dir, `multi-${index}`, mutation)
          rsi.applyProposal(dir, `multi-${index}`)
        }
        expect(rsi.rollback(dir, 0).version).toBe(0)
        expect(fs.readFileSync(configPath, 'utf8')).toBe(originalConfig)
        expect(fs.readFileSync(agentsPath, 'utf8')).toBe(originalAgents)
        expect(rsi.loadState(dir).revisions).toHaveLength(2)
        expect(rsi.loadState(dir).proposals.map(p => p.status)).toEqual(['rolled_back', 'rolled_back'])
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it.each(['{broken', 'null', '{}', '{"currentVersion":1,"revisions":[],"proposals":[]}'])(
      'rejects malformed authoritative state without triage overwriting it: %s', async content => {
        const rsi = new RsiEvolutionEngine(await createCronusKernel())
        const dir = createTempWorkspace('invalid-state')
        const filename = RsiEvolutionEngine.getStateFilePath(dir)
        try {
          fs.mkdirSync(path.dirname(filename), { recursive: true })
          fs.writeFileSync(filename, content)
          expect(() => rsi.loadState(dir)).toThrow('[Cronus RSI]')
          expect(() => rsi.triage(dir)).toThrow('[Cronus RSI]')
          expect(fs.readFileSync(filename, 'utf8')).toBe(content)
        } finally {
          fs.rmSync(dir, { recursive: true, force: true })
        }
      }
    )

    it('removes only RSI-created files and defaults to one rollback step', async () => {
      const rsi = new RsiEvolutionEngine(await createCronusKernel())
      const dir = createTempWorkspace('created-files')
      const configPath = path.join(dir, 'cronus.config.json')
      const agentsPath = path.join(dir, 'AGENTS.md')
      try {
        fs.unlinkSync(configPath)
        fs.unlinkSync(agentsPath)
        stageProposal(rsi, dir, 'created', { additionalStages: ['lint'], promptGuidance: 'First' })
        rsi.applyProposal(dir, 'created')
        const firstAgents = fs.readFileSync(agentsPath, 'utf8')
        stageProposal(rsi, dir, 'second', { promptGuidance: 'Second' })
        rsi.applyProposal(dir, 'second')
        expect(rsi.rollback(dir).version).toBe(1)
        expect(fs.readFileSync(agentsPath, 'utf8')).toBe(firstAgents)
        expect(fs.existsSync(configPath)).toBe(true)
        expect(rsi.rollback(dir).version).toBe(0)
        expect(fs.existsSync(configPath)).toBe(false)
        expect(fs.existsSync(agentsPath)).toBe(false)
        stageProposal(rsi, dir, 'reapply', { promptGuidance: 'New branch' })
        expect(rsi.applyProposal(dir, 'reapply').version).toBe(1)
        expect(rsi.rollback(dir).version).toBe(0)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it.each(['cronus.config.json', 'AGENTS.md'])('preserves later edits to %s and all other files/state on conflict', async filename => {
      const rsi = new RsiEvolutionEngine(await createCronusKernel())
      const dir = createTempWorkspace('rollback-conflict')
      try {
        stageProposal(rsi, dir, 'first', { additionalStages: ['lint'], promptGuidance: 'First' })
        rsi.applyProposal(dir, 'first')
        stageProposal(rsi, dir, 'second', { promptGuidance: 'Second' })
        rsi.applyProposal(dir, 'second')
        const changed = path.join(dir, filename)
        fs.appendFileSync(changed, filename === 'AGENTS.md' ? '\nUser edit\n' : '\n ')
        const files = ['cronus.config.json', 'AGENTS.md', path.relative(dir, RsiEvolutionEngine.getStateFilePath(dir))]
        const before = files.map(file => fs.readFileSync(path.join(dir, file)))
        expect(() => rsi.rollback(dir, 0)).toThrow('Rollback conflict')
        expect(files.map(file => fs.readFileSync(path.join(dir, file)))).toEqual(before)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it('preflights conflicts between revisions without undoing later revisions', async () => {
      const rsi = new RsiEvolutionEngine(await createCronusKernel())
      const dir = createTempWorkspace('between-revisions')
      try {
        stageProposal(rsi, dir, 'first', { promptGuidance: 'First' })
        rsi.applyProposal(dir, 'first')
        fs.appendFileSync(path.join(dir, 'AGENTS.md'), 'User edit between revisions\n')
        stageProposal(rsi, dir, 'second', { promptGuidance: 'Second' })
        rsi.applyProposal(dir, 'second')
        const agents = fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8')
        const stateFile = RsiEvolutionEngine.getStateFilePath(dir)
        const state = fs.readFileSync(stateFile, 'utf8')
        expect(() => rsi.rollback(dir, 0)).toThrow('Rollback conflict')
        expect(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8')).toBe(agents)
        expect(fs.readFileSync(stateFile, 'utf8')).toBe(state)
        expect(rsi.rollback(dir).version).toBe(1)
        expect(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8')).toContain('User edit between revisions')
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it.each([-1, 0.5, 1, 2, Number.NaN, Number.POSITIVE_INFINITY])('rejects invalid rollback target %s without writes', async target => {
      const rsi = new RsiEvolutionEngine(await createCronusKernel())
      const dir = createTempWorkspace('rollback-target')
      try {
        stageProposal(rsi, dir, 'first', { promptGuidance: 'First' })
        rsi.applyProposal(dir, 'first')
        const stateFile = RsiEvolutionEngine.getStateFilePath(dir)
        const before = fs.readFileSync(stateFile, 'utf8')
        const agents = fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8')
        expect(() => rsi.rollback(dir, target)).toThrow('Invalid rollback target')
        expect(fs.readFileSync(stateFile, 'utf8')).toBe(before)
        expect(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8')).toBe(agents)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it('derives historical post-apply bytes from reliable snapshots and mutations', async () => {
      const rsi = new RsiEvolutionEngine(await createCronusKernel())
      const dir = createTempWorkspace('historical-revision')
      const configPath = path.join(dir, 'cronus.config.json')
      const agentsPath = path.join(dir, 'AGENTS.md')
      const originalConfig = fs.readFileSync(configPath, 'utf8')
      try {
        fs.unlinkSync(agentsPath)
        stageProposal(rsi, dir, 'historical', { additionalStages: ['lint'], promptGuidance: 'Historical' })
        rsi.applyProposal(dir, 'historical')
        const state = rsi.loadState(dir)
        delete state.revisions[0]!.appliedConfigSnapshot
        delete state.revisions[0]!.appliedAgentsMdSnapshot
        rsi.saveState(dir, state)
        expect(rsi.rollback(dir).version).toBe(0)
        expect(fs.readFileSync(configPath, 'utf8')).toBe(originalConfig)
        expect(fs.existsSync(agentsPath)).toBe(false)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it('rejects symlink replacement even when target bytes match RSI output', async () => {
      const rsi = new RsiEvolutionEngine(await createCronusKernel())
      const dir = createTempWorkspace('symlink-conflict')
      const agentsPath = path.join(dir, 'AGENTS.md')
      const userPath = path.join(dir, 'user-instructions.md')
      try {
        stageProposal(rsi, dir, 'first', { promptGuidance: 'First' })
        rsi.applyProposal(dir, 'first')
        fs.renameSync(agentsPath, userPath)
        fs.symlinkSync('user-instructions.md', agentsPath)
        const before = fs.readFileSync(userPath)
        const stateFile = RsiEvolutionEngine.getStateFilePath(dir)
        const state = fs.readFileSync(stateFile)
        expect(() => rsi.rollback(dir)).toThrow('[Cronus RSI]')
        expect(fs.readFileSync(userPath)).toEqual(before)
        expect(fs.lstatSync(agentsPath).isSymbolicLink()).toBe(true)
        expect(fs.readFileSync(stateFile)).toEqual(state)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it('fails explicitly for ambiguous historical config creation and keeps files/state', async () => {
      const rsi = new RsiEvolutionEngine(await createCronusKernel())
      const dir = createTempWorkspace('historical-ambiguous')
      const configPath = path.join(dir, 'cronus.config.json')
      try {
        fs.unlinkSync(configPath)
        stageProposal(rsi, dir, 'historical', { additionalStages: ['lint'], promptGuidance: 'Historical' })
        rsi.applyProposal(dir, 'historical')
        const state = rsi.loadState(dir)
        delete state.revisions[0]!.appliedConfigSnapshot
        rsi.saveState(dir, state)
        const stateFile = RsiEvolutionEngine.getStateFilePath(dir)
        const before = [configPath, path.join(dir, 'AGENTS.md'), stateFile].map(file => fs.readFileSync(file))
        expect(() => rsi.rollback(dir)).toThrow('Cannot safely roll back')
        expect([configPath, path.join(dir, 'AGENTS.md'), stateFile].map(file => fs.readFileSync(file))).toEqual(before)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it('does not treat an unreadable state store as missing', async () => {
      const rsi = new RsiEvolutionEngine(await createCronusKernel())
      const dir = createTempWorkspace('unreadable-state')
      const stateFile = RsiEvolutionEngine.getStateFilePath(dir)
      try {
        fs.mkdirSync(stateFile, { recursive: true })
        expect(() => rsi.loadState(dir)).toThrow('Cannot read state')
        expect(() => rsi.triage(dir)).toThrow('Cannot read state')
        expect(() => rsi.saveState(dir, { currentVersion: 0, revisions: [], proposals: [] })).toThrow('Cannot read state')
        expect(fs.statSync(stateFile).isDirectory()).toBe(true)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it('keeps authoritative state bytes when atomic persistence fails', async () => {
      const rsi = new RsiEvolutionEngine(await createCronusKernel())
      const dir = createTempWorkspace('atomic-state')
      try {
        rsi.triage(dir)
        const stateFile = RsiEvolutionEngine.getStateFilePath(dir)
        const before = fs.readFileSync(stateFile)
        const state = rsi.loadState(dir)
        state.lastTriageAt = 'new-triage'
        vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('Write denied') })
        expect(() => rsi.saveState(dir, state)).toThrow('Cannot save state')
        expect(fs.readFileSync(stateFile)).toEqual(before)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it.each(['previousConfigSnapshot', 'previousAgentsMdSnapshot'] as const)(
      'rejects missing restoration material in snapshot-backed revisions: %s', async key => {
        const rsi = new RsiEvolutionEngine(await createCronusKernel())
        const dir = createTempWorkspace('missing-snapshot')
        try {
          stageProposal(rsi, dir, 'first', { additionalStages: ['lint'], promptGuidance: 'First' })
          rsi.applyProposal(dir, 'first')
          const state = rsi.loadState(dir)
          delete state.revisions[0]![key]
          const stateFile = RsiEvolutionEngine.getStateFilePath(dir)
          fs.writeFileSync(stateFile, JSON.stringify(state))
          const files = [path.join(dir, 'cronus.config.json'), path.join(dir, 'AGENTS.md'), stateFile]
          const before = files.map(file => fs.readFileSync(file))
          expect(() => rsi.rollback(dir)).toThrow('Invalid state')
          expect(files.map(file => fs.readFileSync(file))).toEqual(before)
        } finally {
          fs.rmSync(dir, { recursive: true, force: true })
        }
      }
    )

    it('archives rollback in the original store when removing config exposes a user-edited fallback', async () => {
      const rsi = new RsiEvolutionEngine(await createCronusKernel())
      const dir = createTempWorkspace('fallback-store')
      const configPath = path.join(dir, 'cronus.config.json')
      const fallbackPath = path.join(dir, '.cronusrc.json')
      try {
        fs.unlinkSync(configPath)
        fs.writeFileSync(fallbackPath, JSON.stringify({ evidenceDir: 'original-store' }))
        stageProposal(rsi, dir, 'first', { additionalStages: ['lint'] })
        rsi.applyProposal(dir, 'first')
        const originalStateFile = RsiEvolutionEngine.getStateFilePath(dir)
        fs.writeFileSync(fallbackPath, JSON.stringify({ evidenceDir: 'user-store' }))
        const userStateFile = path.join(dir, 'user-store', 'rsi', 'state.json')
        const userState = '{"currentVersion":0,"revisions":[],"proposals":[],"lastTriageAt":"User history"}'
        fs.mkdirSync(path.dirname(userStateFile), { recursive: true })
        fs.writeFileSync(userStateFile, userState)
        expect(rsi.rollback(dir).version).toBe(0)
        expect(fs.existsSync(configPath)).toBe(false)
        expect(JSON.parse(fs.readFileSync(originalStateFile, 'utf8')).currentVersion).toBe(0)
        expect(fs.readFileSync(userStateFile, 'utf8')).toBe(userState)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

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

    it.each([
      {
        label: 'wildcard protectedPaths glob',
        mutation: { guardRules: { protectedPaths: ['src/**/config.*'], blockedPatterns: [] } }
      },
      {
        label: 'blockedPatterns content match',
        mutation: { guardRules: { protectedPaths: ['deploy/secrets/**'], blockedPatterns: ['PUBLIC_APP_CONSTANT='] } }
      }
    ])('rejects guard_rule replay when $label falsely flags existing source files', async ({ mutation }) => {
      const kernel = await createCronusKernel()
      const replay = new RsiReplayEngine(kernel)
      const tempDir = createTempWorkspace('replay-guard-fp')
      try {
        fs.mkdirSync(path.join(tempDir, 'src', 'nested'), { recursive: true })
        fs.writeFileSync(
          path.join(tempDir, 'src', 'nested', 'config.ts'),
          'export const PUBLIC_APP_CONSTANT="safe"\n'
        )
        const proposal: RsiProposal = {
          id: 'fp-guard',
          version: 1,
          title: 'Overbroad guard rule',
          rationale: 'Test false positive',
          target: 'guard_rule',
          mutation,
          evidenceRunIds: [],
          status: 'draft',
          createdAt: new Date().toISOString()
        }

        const res = await replay.verifyProposal(tempDir, proposal)
        expect(res.passed).toBe(false)
        expect(res.blockedExistingFiles).toContain('src/nested/config.ts')
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true })
      }
    })

    it('enforces configured and RSI-evolved protectedPaths across audit, code review, and auto-repair', async () => {
      const kernel = await createCronusKernel()
      const pipeline = new DeliveryPipeline(kernel)
      const reviewer = new AdversarialReviewEngine(kernel)
      const repairEngine = new AutoRepairEngine(kernel)
      const rsi = new RsiEvolutionEngine(kernel)
      const tempDir = createTempWorkspace('enforced-protected-paths')

      try {
        const snapshot = {
          branch: 'main',
          commitSha: 'abc1234',
          files: [
            { path: 'config/production.json', status: 'modified' as const, insertions: 1, deletions: 0 },
            { path: 'private/ledger.ts', status: 'modified' as const, insertions: 2, deletions: 1 }
          ],
          rawDiff: 'diff --git a/config/production.json b/config/production.json\n+{"port":8080}\n',
          totalInsertions: 3,
          totalDeletions: 1
        }
        vi.spyOn(kernel.evidence, 'captureSnapshot').mockResolvedValue(snapshot)

        // Before applying RSI guard_rule mutation, config.protectedPaths only has ['.env']
        expect((await pipeline.executeAudit(tempDir)).safe).toBe(true)
        expect((await reviewer.reviewCode(tempDir, snapshot)).passed).toBe(true)

        // Apply RSI guard_rule proposal adding config/production.* and private/**
        stageProposal(rsi, tempDir, 'protect-prod', {
          guardRules: { protectedPaths: ['config/production.*', 'private/**'] }
        })
        rsi.applyProposal(tempDir, 'protect-prod')

        const auditAfter = await pipeline.executeAudit(tempDir)
        expect(auditAfter.safe).toBe(false)
        expect(auditAfter.issues).toEqual([
          'Access to protected path detected in changed files: config/production.json',
          'Access to protected path detected in changed files: private/ledger.ts'
        ])

        const reviewAfter = await reviewer.reviewCode(tempDir, snapshot)
        expect(reviewAfter.passed).toBe(false)
        expect(reviewAfter.hasBlockers).toBe(true)
        expect(reviewAfter.findings.filter(f => f.severity === 'blocker').map(f => f.file)).toEqual([
          'config/production.json',
          'private/ledger.ts'
        ])

        // AutoRepair must also refuse to patch files matching configured protectedPaths
        fs.mkdirSync(path.join(tempDir, 'private'), { recursive: true })
        fs.writeFileSync(path.join(tempDir, 'private', 'ledger.ts'), 'export const x = 1\n')
        vi.spyOn(kernel.verifier, 'verify').mockResolvedValue({
          ok: false,
          totalDurationMs: 5,
          stages: { typecheck: { stage: 'typecheck', ok: false, exitCode: 1, stdout: '', stderr: 'err', durationMs: 5 } },
          tsDiagnostics: [{ file: 'src/app.ts', line: 1, column: 1, code: 'TS1005', message: 'err', severity: 'error' }],
          testFailures: [],
          feedbackPrompt: 'Fix error',
          summary: '1 TS error'
        })
        vi.spyOn(kernel.llm, 'generateText').mockResolvedValue(
          'FILE: private/ledger.ts\n```typescript\nexport const x = 2\n```'
        )
        await expect(repairEngine.repair({ targetDir: tempDir, maxRetries: 1 })).rejects.toThrow(
          /Access denied to protected file or path: "private\/ledger\.ts"/
        )

        // AutoRepair must also refuse to read a configured protectedPath as a diagnostic file
        fs.mkdirSync(path.join(tempDir, 'config'), { recursive: true })
        fs.writeFileSync(path.join(tempDir, 'config', 'production.json'), '{"secret":1}\n')
        vi.spyOn(kernel.verifier, 'verify').mockResolvedValue({
          ok: false,
          totalDurationMs: 5,
          stages: { typecheck: { stage: 'typecheck', ok: false, exitCode: 1, stdout: '', stderr: 'err', durationMs: 5 } },
          tsDiagnostics: [{ file: 'config/production.json', line: 1, column: 1, code: 'TS1005', message: 'err', severity: 'error' }],
          testFailures: [],
          feedbackPrompt: 'Fix error',
          summary: '1 TS error'
        })
        await expect(repairEngine.repair({ targetDir: tempDir, maxRetries: 1 })).rejects.toThrow(
          /Access denied to protected file or path: "config\/production\.json"/
        )

        // Rolling back RSI revision restores previous protectedPaths behavior
        rsi.rollback(tempDir)
        expect((await pipeline.executeAudit(tempDir)).safe).toBe(true)
        expect((await reviewer.reviewCode(tempDir, snapshot)).passed).toBe(true)
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true })
      }
    })

    it('persists redacted review_blocker and decision_card_escalation signals via DeliveryHistoryTracker.recordRun and drives RSI guard_rule evolution', async () => {
      const kernel = await createCronusKernel()
      const rsi = new RsiEvolutionEngine(kernel)
      const tempDir = createTempWorkspace('history-signal-persistence')
      const leakedToken = 'ghp_' + 'Z'.repeat(36)

      try {
        const recorded = DeliveryHistoryTracker.recordRun(tempDir, {
          goal: `Rotate auth key ${leakedToken}`,
          passed: false,
          totalDurationMs: 75,
          tsErrorsCount: 0,
          testFailuresCount: 0,
          decisionCardReason: 'review_impasse',
          blockers: [`Security blocker: leaked ${leakedToken} in config`]
        })

        expect(recorded.decisionCardReason).toBe('review_impasse')
        expect(recorded.blockers).toHaveLength(1)
        expect(recorded.goal).not.toContain(leakedToken)
        expect(recorded.blockers?.[0]).not.toContain(leakedToken)
        expect(recorded.blockers?.[0]).toContain('[REDACTED_GITHUB_TOKEN]')

        const fromDisk = DeliveryHistoryTracker.getRecords(tempDir)
        expect(fromDisk).toHaveLength(1)
        expect(fromDisk[0]?.decisionCardReason).toBe('review_impasse')
        expect(fromDisk[0]?.blockers).toEqual(recorded.blockers)

        const formatted = DeliveryHistoryTracker.formatRun(fromDisk[0]!)
        expect(formatted).toContain('review_impasse')
        expect(formatted).toContain('[REDACTED_GITHUB_TOKEN]')

        // Triage and evolve directly from persisted history.json (no customRecords override)
        const triageReport = rsi.triage(tempDir)
        expect(triageReport.signals.some(s => s.kind === 'review_blocker')).toBe(true)
        expect(triageReport.signals.some(s => s.kind === 'decision_card_escalation')).toBe(true)

        const evolved = await rsi.evolve(tempDir)
        expect(evolved.proposal?.target).toBe('guard_rule')
        expect(evolved.proposal?.status).toBe('replay_passed')
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true })
      }
    })

    it('persists and enforces RSI-evolved and configured blockedPatterns across audit, code review, auto-repair, and rollback', async () => {
      const kernel = await createCronusKernel()
      const pipeline = new DeliveryPipeline(kernel)
      const reviewer = new AdversarialReviewEngine(kernel)
      const repairEngine = new AutoRepairEngine(kernel)
      const rsi = new RsiEvolutionEngine(kernel)
      const tempDir = createTempWorkspace('enforced-blocked-patterns')

      try {
        const additionSnapshot = {
          branch: 'main',
          commitSha: 'abc1234',
          files: [{ path: 'src/client.ts', status: 'modified' as const, insertions: 1, deletions: 0 }],
          rawDiff: 'diff --git a/src/client.ts b/src/client.ts\n--- a/src/client.ts\n+++ b/src/client.ts\n+export const k = "LEGACY_DANGER_EXEC(cmd)"\n',
          totalInsertions: 1,
          totalDeletions: 0
        }
        const removalSnapshot = {
          branch: 'main',
          commitSha: 'abc1234',
          files: [{ path: 'src/client.ts', status: 'modified' as const, insertions: 1, deletions: 1 }],
          rawDiff: 'diff --git a/src/client.ts b/src/client.ts\n--- a/src/client.ts\n+++ b/src/client.ts\n-export const k = "LEGACY_DANGER_EXEC(cmd)"\n+export const k = "SAFE_CALL()"\n',
          totalInsertions: 1,
          totalDeletions: 1
        }

        // Apply RSI proposal with blockedPatterns only
        stageProposal(rsi, tempDir, 'block-danger-pattern', {
          guardRules: { blockedPatterns: ['LEGACY_DANGER_EXEC('] }
        })
        rsi.applyProposal(tempDir, 'block-danger-pattern')

        const savedConfig = JSON.parse(fs.readFileSync(path.join(tempDir, 'cronus.config.json'), 'utf-8'))
        expect(savedConfig.blockedPatterns).toEqual(['LEGACY_DANGER_EXEC('])

        // Removing a blocked pattern must NOT be flagged
        vi.spyOn(kernel.evidence, 'captureSnapshot').mockResolvedValue(removalSnapshot)
        expect((await pipeline.executeAudit(tempDir)).safe).toBe(true)
        expect((await reviewer.reviewCode(tempDir, removalSnapshot)).passed).toBe(true)

        // Adding a blocked pattern MUST fail audit and code review
        vi.spyOn(kernel.evidence, 'captureSnapshot').mockResolvedValue(additionSnapshot)
        const auditAfter = await pipeline.executeAudit(tempDir)
        expect(auditAfter.safe).toBe(false)
        expect(auditAfter.issues.some(i => i.includes('LEGACY_DANGER_EXEC('))).toBe(true)

        const reviewAfter = await reviewer.reviewCode(tempDir, additionSnapshot)
        expect(reviewAfter.passed).toBe(false)
        expect(reviewAfter.hasBlockers).toBe(true)
        expect(reviewAfter.findings.some(f => f.severity === 'blocker' && f.message.includes('LEGACY_DANGER_EXEC('))).toBe(true)

        // AutoRepair must refuse LLM output containing configured blockedPatterns
        fs.mkdirSync(path.join(tempDir, 'src'), { recursive: true })
        fs.writeFileSync(path.join(tempDir, 'src', 'client.ts'), 'export const k = 1\n')
        vi.spyOn(kernel.verifier, 'verify').mockResolvedValue({
          ok: false,
          totalDurationMs: 5,
          stages: { typecheck: { stage: 'typecheck', ok: false, exitCode: 1, stdout: '', stderr: 'err', durationMs: 5 } },
          tsDiagnostics: [{ file: 'src/client.ts', line: 1, column: 1, code: 'TS1005', message: 'err', severity: 'error' }],
          testFailures: [],
          feedbackPrompt: 'Fix error',
          summary: '1 TS error'
        })
        vi.spyOn(kernel.llm, 'generateText').mockResolvedValue(
          'FILE: src/client.ts\n```typescript\nexport const k = "LEGACY_DANGER_EXEC(cmd)"\n```'
        )
        await expect(repairEngine.repair({ targetDir: tempDir, maxRetries: 1 })).rejects.toThrow(
          /blocked pattern/i
        )

        // Rollback restores config and allows additionSnapshot again
        rsi.rollback(tempDir)
        expect((await pipeline.executeAudit(tempDir)).safe).toBe(true)
        expect((await reviewer.reviewCode(tempDir, additionSnapshot)).passed).toBe(true)
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true })
      }
    })

    it('verifies configured stages and proposed additionalStages during RsiReplayEngine holdout verification', async () => {
      const kernel = await createCronusKernel()
      const replay = new RsiReplayEngine(kernel)
      const tempDir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-rsi-replay-stages-'))

      try {
        // Workspace only has typecheck script and configures stages: ['typecheck']
        fs.writeFileSync(path.join(tempDir, 'package.json'), JSON.stringify({
          name: 'replay-stages-app',
          scripts: { typecheck: 'node -e "process.exit(0)"' }
        }))
        fs.writeFileSync(path.join(tempDir, 'cronus.config.json'), JSON.stringify({
          name: 'replay-stages-app',
          version: '1.0',
          stages: ['typecheck']
        }))

        const promptProposal: RsiProposal = {
          id: 'prop-prompt',
          version: 1,
          title: 'Prompt guidance',
          rationale: 'Repair churn',
          target: 'prompt_spec',
          mutation: { promptGuidance: 'Verify types' },
          evidenceRunIds: [],
          status: 'draft',
          createdAt: new Date().toISOString()
        }

        // Must pass because config.stages is ['typecheck'] (should not demand missing 'test' script)
        const promptReplay = await replay.verifyProposal(tempDir, promptProposal)
        expect(promptReplay.passed).toBe(true)

        const lintProposal: RsiProposal = {
          id: 'prop-lint',
          version: 1,
          title: 'Add lint stage',
          rationale: 'Mandate lint verification',
          target: 'config_check',
          mutation: { additionalStages: ['lint'] },
          evidenceRunIds: [],
          status: 'draft',
          createdAt: new Date().toISOString()
        }

        // Must fail because 'lint' stage is proposed in additionalStages but missing in package.json
        const failedLintReplay = await replay.verifyProposal(tempDir, lintProposal)
        expect(failedLintReplay.passed).toBe(false)

        // Once a passing lint script is added to package.json, holdout replay passes
        fs.writeFileSync(path.join(tempDir, 'package.json'), JSON.stringify({
          name: 'replay-stages-app',
          scripts: {
            typecheck: 'node -e "process.exit(0)"',
            lint: 'node -e "process.exit(0)"'
          }
        }))
        const passedLintReplay = await replay.verifyProposal(tempDir, lintProposal)
        expect(passedLintReplay.passed).toBe(true)
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true })
      }
    })
  })
})
