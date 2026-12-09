import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createCronusKernel } from '../src/kernel.js'
import { DeliveryPipeline } from '../src/delivery-pipeline.js'
import { AdversarialReviewEngine } from '../src/adversarial-review.js'
import { WorkspaceStatusInspector } from '../src/status.js'
import { CronusDoctor } from '../src/doctor.js'
import { saveCronusConfig } from '../src/config.js'

describe('Delivery prerequisite reconciliation', () => {
  let dir: string

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-gates-'))
    execFileSync('git', ['init', '-q'], { cwd: dir })
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'gate-fixture' }))
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), 'Requirement: addition returns the sum')
    fs.writeFileSync(path.join(dir, 'add.cjs'), 'module.exports = (a, b) => a + b')
    fs.writeFileSync(path.join(dir, 'add.test.cjs'), `
const test = require('node:test')
const assert = require('node:assert/strict')
test('adds operands', () => assert.equal(require('./add.cjs')(2, 3), 5))
`)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const kernelForFixture = () => createCronusKernel({
    verifier: { typecheckCmd: 'node --check add.cjs', testCmd: 'node --test add.test.cjs' }
  })
  const expectNoFinalArtifacts = () => {
    expect(fs.existsSync(path.join(dir, '.cronus-evidence', 'DELIVERY_SIGNOFF.md'))).toBe(false)
    expect(fs.existsSync(path.join(dir, '.cronus-evidence', 'PR_READY.md'))).toBe(false)
  }

  it('halts rejected plans before synthesis or verification', async () => {
    const kernel = await kernelForFixture()
    const verify = vi.spyOn(kernel.verifier, 'verify')
    const synthesis = vi.fn()
    const result = await new DeliveryPipeline(kernel).runFullDeliveryLoop({
      goal: 'Add sum', targetDir: dir, level: 'L3',
      acceptanceCriteria: ['Unmapped externally required behavior'], synthesisSteps: [synthesis]
    })
    expect(result.planReview?.approved).toBe(false)
    expect(result.success).toBe(false)
    expect(result.finalState).toBe('halted')
    expect(result.gate4.verification.ok).toBe(false)
    expect(result.gate4.reportPath).toBe('')
    expect(synthesis).not.toHaveBeenCalled()
    expect(verify).not.toHaveBeenCalled()
    expectNoFinalArtifacts()
  })

  it('halts pre-implementation requirement drift before synthesis', async () => {
    const kernel = await kernelForFixture()
    const pipeline = new DeliveryPipeline(kernel)
    const plan = pipeline.executeGate2.bind(pipeline)
    vi.spyOn(pipeline, 'executeGate2').mockImplementation(async (...args) => {
      const result = await plan(...args)
      fs.writeFileSync(path.join(dir, 'AGENTS.md'), 'Revised requirement')
      return result
    })
    const synthesis = vi.fn()
    const result = await pipeline.runFullDeliveryLoop({
      goal: 'Add sum', targetDir: dir, level: 'L1', synthesisSteps: [synthesis]
    })
    expect(result.success).toBe(false)
    expect(result.freshnessResult?.fresh).toBe(false)
    expect(synthesis).not.toHaveBeenCalled()
    expectNoFinalArtifacts()
  })

  it('blocks code-review findings before signoff or readiness is written', async () => {
    const kernel = await kernelForFixture()
    vi.spyOn(kernel.evidence, 'captureSnapshot').mockResolvedValue({
      branch: 'fixture', commitSha: 'fixture', totalInsertions: 1, totalDeletions: 0,
      files: [{ path: '.env.production', status: 'untracked' }], rawDiff: ''
    })
    const result = await new DeliveryPipeline(kernel).runFullDeliveryLoop({
      goal: 'Add sum', targetDir: dir, level: 'L3',
      synthesisSteps: [() => fs.writeFileSync(path.join(dir, '.env.production'), 'APP_MODE=test')]
    })
    expect(result.gate4.passed).toBe(true)
    expect(result.codeReview?.hasBlockers).toBe(true)
    expect(result.decisionCard?.reason).toBe('review_impasse')
    expect(result.success).toBe(false)
    expect(result.finalState).not.toBe('completed')
    expect(result.stateHistory?.some(event => event.to === 'completed')).toBe(false)
    const history = JSON.parse(fs.readFileSync(path.join(dir, '.cronus-evidence', 'history.json'), 'utf-8'))
    expect(history).toHaveLength(1)
    expect(history[0].passed).toBe(false)
    expectNoFinalArtifacts()
  })

  it('fails actual later CI checks without publishing earlier success artifacts', async () => {
    const kernel = await createCronusKernel({
      verifier: {
        typecheckCmd: 'node --check add.cjs',
        testCmd: 'node -e "require(\'node:assert/strict\').equal(require(\'./add.cjs\')(2, 3), 5); if(require(\'node:fs\').existsSync(\'ci-fail.flag\')) process.exit(1)"'
      }
    })
    const result = await new DeliveryPipeline(kernel).runFullDeliveryLoop({
      goal: 'Add sum', targetDir: dir, level: 'L4',
      onStateTransition: event => {
        if (event.to === 'ci_verifying') fs.writeFileSync(path.join(dir, 'ci-fail.flag'), 'fail CI')
      }
    })
    expect(result.gate4.passed).toBe(true)
    expect(result.codeReview?.passed).toBe(true)
    expect(result.success).toBe(false)
    expect(result.finalState).toBe('failed')
    expect(result.ciReportPath).toBeDefined()
    expect(JSON.parse(fs.readFileSync(result.ciReportPath!, 'utf-8')).passed).toBe(false)
    expectNoFinalArtifacts()
  })

  it('rechecks requirements after review and immediately before final artifacts', async () => {
    const kernel = await kernelForFixture()
    const review = AdversarialReviewEngine.prototype.reviewCode
    const seenReview = vi.spyOn(AdversarialReviewEngine.prototype, 'reviewCode').mockImplementation(async function (...args) {
      expectNoFinalArtifacts()
      return review.apply(this, args)
    })
    const result = await new DeliveryPipeline(kernel).runFullDeliveryLoop({
      goal: 'Add sum', targetDir: dir, level: 'L3',
      onStateTransition: event => {
        if (event.to === 'packaging') fs.writeFileSync(path.join(dir, 'AGENTS.md'), 'Changed after checks')
      }
    })
    expect(seenReview).toHaveBeenCalledOnce()
    expect(result.gate4.passed).toBe(true)
    expect(result.codeReview?.passed).toBe(true)
    expect(result.freshnessResult?.fresh).toBe(false)
    expect(result.success).toBe(false)
    expect(result.finalState).toBe('halted')
    expectNoFinalArtifacts()
  })

  it('does not complete or sign off an empty required verification selection', async () => {
    const kernel = await kernelForFixture()
    fs.writeFileSync(path.join(dir, 'cronus.config.json'), '{"stages":[]}')
    const result = await new DeliveryPipeline(kernel).runFullDeliveryLoop({
      goal: 'Add sum', targetDir: dir, level: 'L1'
    })
    expect(result.success).toBe(false)
    expect(result.gate4.verification.ok).toBe(false)
    expect(result.finalState).toBe('failed')
    expectNoFinalArtifacts()
  })

  it('does not sign off explicit failed criteria even when generic checks pass', async () => {
    const result = await new DeliveryPipeline(await kernelForFixture()).runFullDeliveryLoop({
      goal: 'Add sum', targetDir: dir, level: 'L1', autoRepair: true,
      acceptanceEvidence: [{
        criterion: 'Domain logic functional and pure where possible',
        outcome: 'FAIL', evidence: ['domain-review#side-effects']
      }]
    })
    expect(result.gate4.verification.ok).toBe(true)
    expect(result.gate4.passed).toBe(false)
    expect(result.success).toBe(false)
    expect(result.finalState).toBe('halted')
    expectNoFinalArtifacts()
  })

  it('retains explicit local verification success without inventing criterion evidence', async () => {
    const result = await new DeliveryPipeline(await kernelForFixture()).runFullDeliveryLoop({
      goal: 'Add sum', targetDir: dir, level: 'L1'
    })
    expect(result.success).toBe(true)
    expect(result.finalState).toBe('completed')
    expect(result.terminalAction).toBe('local_verified')
    expect(result.gate4.reportMarkdown).toContain('UNVERIFIED')
    expect(result.gate4.reportMarkdown).not.toContain('- [x]')
    expect(fs.existsSync(result.gate4.reportPath)).toBe(true)
    expect(result.prReadyPath).toBeUndefined()
  })

  it.each(['L9', null])('rejects invalid runtime autonomy level %s before starting delivery', async level => {
    const pipeline = new DeliveryPipeline(await kernelForFixture())
    await expect(pipeline.runFullDeliveryLoop({
      goal: 'Add sum', targetDir: dir, level: level as 'L1'
    })).rejects.toThrow('Unknown autonomy level')
    expect(pipeline.stateMachine.state).toBe('idle')
    expectNoFinalArtifacts()
  })

  it('publishes PR_READY.md and spec-contract.json atomically with 0600 permissions, secret redaction, and hardlink/symlink safety', async () => {
    const kernel = await kernelForFixture()
    const pipeline = new DeliveryPipeline(kernel)
    const evidenceDir = path.join(dir, '.cronus-evidence')
    fs.mkdirSync(evidenceDir, { recursive: true })
    fs.writeFileSync(path.join(dir, '.gitignore'), '.cronus-evidence/\n*.hardlink.*\noutside-pr.md\n')

    // Pre-create hardlinked PR_READY.md and spec-contract.json
    const prReadyPath = path.join(evidenceDir, 'PR_READY.md')
    const prHardlink = path.join(dir, 'pr-ready.hardlink.md')
    fs.writeFileSync(prReadyPath, 'OLD_PR_READY')
    fs.linkSync(prReadyPath, prHardlink)

    const contractPath = path.join(evidenceDir, 'spec-contract.json')
    const contractHardlink = path.join(dir, 'contract.hardlink.json')
    fs.writeFileSync(contractPath, '{"old":true}')
    fs.linkSync(contractPath, contractHardlink)

    const secretToken = 'sk-proj-1234567890abcdefghijklmnop'
    const res = await pipeline.runFullDeliveryLoop({
      goal: `Add sum with token ${secretToken}`,
      targetDir: dir,
      level: 'L3',
      prdContent: `# Add Sum\nRotate ${secretToken}\n## Acceptance Criteria\n- Add sum with token and test operands`
    })
    expect(res.success).toBe(true)

    // External hardlinks must remain unmodified
    expect(fs.readFileSync(prHardlink, 'utf-8')).toBe('OLD_PR_READY')
    expect(fs.readFileSync(contractHardlink, 'utf-8')).toBe('{"old":true}')

    // Published artifacts must have 0600 mode and redacted secrets
    const prStat = fs.lstatSync(prReadyPath)
    const contractStat = fs.lstatSync(contractPath)
    if (process.platform !== 'win32') {
      expect(prStat.mode & 0o777).toBe(0o600)
      expect(contractStat.mode & 0o777).toBe(0o600)
    }
    const prText = fs.readFileSync(prReadyPath, 'utf-8')
    const contractText = fs.readFileSync(contractPath, 'utf-8')
    expect(prText).not.toContain(secretToken)
    expect(prText).toContain('[REDACTED')
    expect(contractText).not.toContain(secretToken)
    expect(contractText).toContain('[REDACTED')

    // Symlinked PR_READY.md must be rejected before overwriting external target
    fs.unlinkSync(prReadyPath)
    const outsideTarget = path.join(dir, 'outside-pr.md')
    fs.writeFileSync(outsideTarget, 'DO_NOT_TOUCH')
    fs.symlinkSync(outsideTarget, prReadyPath)
    await expect(pipeline.runFullDeliveryLoop({
      goal: 'Add sum',
      targetDir: dir,
      level: 'L3'
    })).rejects.toThrow(/non-regular|symlink/i)
    expect(fs.readFileSync(outsideTarget, 'utf-8')).toBe('DO_NOT_TOUCH')
  })

  it('revokes stale signoff/readiness artifacts on failed or lower-level runs and syncs decision-cards.json with WorkspaceStatusInspector', async () => {
    const kernel = await kernelForFixture()
    const pipeline = new DeliveryPipeline(kernel)
    const inspector = new WorkspaceStatusInspector(kernel)

    // 1. Initial L3 run succeeds and creates DELIVERY_SIGNOFF.md + PR_READY.md
    const first = await pipeline.runFullDeliveryLoop({
      goal: 'Add sum',
      targetDir: dir,
      level: 'L3'
    })
    expect(first.success).toBe(true)
    const signoffPath = path.join(dir, '.cronus-evidence', 'DELIVERY_SIGNOFF.md')
    const prReadyPath = path.join(dir, '.cronus-evidence', 'PR_READY.md')
    const decisionCardsPath = path.join(dir, '.cronus-evidence', 'decision-cards.json')
    expect(fs.existsSync(signoffPath)).toBe(true)
    expect(fs.existsSync(prReadyPath)).toBe(true)
    expect(fs.existsSync(decisionCardsPath)).toBe(false)

    // 2. Subsequent L3 run halts on code review blocker -> revokes stale signoff & PR_READY and writes decision-cards.json
    const captureSpy = vi.spyOn(kernel.evidence, 'captureSnapshot').mockResolvedValue({
      branch: 'fixture', commitSha: 'fixture', totalInsertions: 1, totalDeletions: 0,
      files: [{ path: '.env.production', status: 'untracked' }], rawDiff: ''
    })
    const second = await pipeline.runFullDeliveryLoop({
      goal: 'Add sum with blocker',
      targetDir: dir,
      level: 'L3'
    })
    expect(second.success).toBe(false)
    expect(second.decisionCard?.reason).toBe('review_impasse')
    expect(fs.existsSync(signoffPath)).toBe(false)
    expect(fs.existsSync(prReadyPath)).toBe(false)
    expect(fs.existsSync(decisionCardsPath)).toBe(true)

    const blockedStatus = await inspector.inspect(dir)
    expect(blockedStatus.pendingDecisionsCount).toBe(1)
    expect(blockedStatus.lastSignoffTime).toBeUndefined()

    // 3. Clean L1 run succeeds -> clears decision-cards.json, writes DELIVERY_SIGNOFF.md, keeps PR_READY.md absent
    captureSpy.mockResolvedValue({
      branch: 'fixture', commitSha: 'fixture', totalInsertions: 0, totalDeletions: 0,
      files: [], rawDiff: ''
    })
    // Re-plant a stale PR_READY.md to ensure L1 completion revokes it
    fs.writeFileSync(prReadyPath, 'STALE_PR_READY')
    const third = await pipeline.runFullDeliveryLoop({
      goal: 'Add sum L1',
      targetDir: dir,
      level: 'L1',
      acceptanceEvidence: [
        { criterion: 'Types declared without any escape hatches', outcome: 'PASS', evidence: ['add.cjs'] },
        { criterion: 'Domain logic functional and pure where possible', outcome: 'PASS', evidence: ['add.cjs'] },
        { criterion: 'Endpoints return typed responses', outcome: 'PASS', evidence: ['add.cjs'] },
        { criterion: 'Error boundaries handle edge cases gracefully', outcome: 'PASS', evidence: ['add.cjs'] },
        { criterion: '100% test passing rate', outcome: 'PASS', evidence: ['add.test.cjs'] },
        { criterion: 'tsc --noEmit returns 0 errors', outcome: 'PASS', evidence: ['add.cjs'] }
      ]
    })
    expect(third.success).toBe(true)
    expect(fs.existsSync(signoffPath)).toBe(true)
    expect(fs.existsSync(prReadyPath)).toBe(false)
    expect(fs.existsSync(decisionCardsPath)).toBe(false)

    const cleanStatus = await inspector.inspect(dir)
    expect(cleanStatus.pendingDecisionsCount).toBe(0)
    expect(cleanStatus.lastSignoffPassed).toBe(true)
  })

  it('aligns WorkspaceStatusInspector with configured protectedPaths and symlink-safe reads, and warns in CronusDoctor on failed signoffs', async () => {
    const kernel = await kernelForFixture()
    const inspector = new WorkspaceStatusInspector(kernel)
    const doctor = new CronusDoctor(kernel)

    saveCronusConfig(dir, {
      name: 'gate-fixture',
      protectedPaths: ['config/production.*']
    })
    vi.spyOn(kernel.evidence, 'captureSnapshot').mockResolvedValue({
      branch: 'fixture', commitSha: 'fixture', totalInsertions: 1, totalDeletions: 0,
      files: [{ path: 'config/production.json', status: 'modified' }], rawDiff: ''
    })

    // Plant symlinked decision-cards.json and owner.json
    const evidenceDir = path.join(dir, '.cronus-evidence')
    const writerDir = path.join(evidenceDir, 'control', 'writer')
    fs.mkdirSync(writerDir, { recursive: true })
    const fakeCards = path.join(dir, 'fake-cards.json')
    fs.writeFileSync(fakeCards, '[{"id":"card-1"}]')
    fs.symlinkSync(fakeCards, path.join(evidenceDir, 'decision-cards.json'))
    const fakeOwner = path.join(dir, 'fake-owner.json')
    fs.writeFileSync(fakeOwner, '{"runId":"run-spoof","released":false}')
    fs.symlinkSync(fakeOwner, path.join(writerDir, 'owner.json'))

    await expect(inspector.inspect(dir)).rejects.toThrow('[Cronus Status] Cannot inspect decision-cards.json')
    expect(fs.readFileSync(fakeCards, 'utf8')).toBe('[{"id":"card-1"}]')
    fs.unlinkSync(path.join(evidenceDir, 'decision-cards.json'))
    await expect(inspector.inspect(dir)).rejects.toThrow('[Cronus Status] Cannot inspect owner.json')
    expect(fs.readFileSync(fakeOwner, 'utf8')).toBe('{"runId":"run-spoof","released":false}')
    fs.unlinkSync(path.join(writerDir, 'owner.json'))
    const status = await inspector.inspect(dir)
    expect(status.auditSafe).toBe(false)
    expect(status.auditIssues).toContain('Protected path changed: config/production.json')
    expect(status.pendingDecisionsCount).toBe(0)
    expect(status.activeRunId).toBeUndefined()

    // Failed DELIVERY_SIGNOFF.md must produce 'warn' in CronusDoctor
    const signoffPath = path.join(evidenceDir, 'DELIVERY_SIGNOFF.md')
    fs.writeFileSync(
      signoffPath,
      '# Cronus Delivery Signoff Package\n\n**Delivery Status:** 🔴 VERIFICATION FAILED\n'
    )
    const warnDoc = await doctor.diagnose(dir)
    const signoffItem = warnDoc.items.find(i => i.name === 'Client Signoff Pack')
    expect(signoffItem?.status).toBe('warn')
    expect(signoffItem?.detail).toMatch(/failed or incomplete/i)
  })
})

