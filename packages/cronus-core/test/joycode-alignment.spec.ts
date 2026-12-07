import { describe, it, expect, vi, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createCronusKernel } from '../src/kernel.js'
import { DeliveryPipeline } from '../src/delivery-pipeline.js'

function createWorkspace(label: string): string {
  const dir = fs.mkdtempSync(path.join(process.cwd(), `.cronus-${label}-`))
  execFileSync('git', ['init', '-q'], { cwd: dir })
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
    name: `${label}-app`,
    scripts: { typecheck: 'node --check app.cjs', test: 'node --test app.test.cjs' }
  }))
  fs.writeFileSync(path.join(dir, 'app.cjs'), 'module.exports = signature => signature === "valid" ? 200 : 401')
  fs.writeFileSync(path.join(dir, 'app.test.cjs'), `
const test = require('node:test')
const assert = require('node:assert/strict')
test('valid signature returns 200', () => assert.equal(require('./app.cjs')('valid'), 200))
test('invalid signature returns 401', () => assert.equal(require('./app.cjs')('invalid'), 401))
`)
  return dir
}

describe('Cronus & Joycode 2.0 Architectural Alignment Integration', () => {
  afterEach(() => vi.restoreAllMocks())

  it('respects L1 autonomy level boundary: verifies locally without creating PR artifact', async () => {
    const kernel = await createCronusKernel()
    const pipeline = new DeliveryPipeline(kernel)

    const tempDir = createWorkspace('l1-test')
    try {

      const result = await pipeline.runFullDeliveryLoop({
        goal: 'Add Local Domain Helper',
        targetDir: tempDir,
        level: 'L1'
      })

      expect(result.success).toBe(true)
      expect(result.level).toBe('L1')
      expect(result.terminalAction).toBe('local_verified')
      expect(result.prReadyPath).toBeUndefined()
      expect(result.ciReportPath).toBeUndefined()
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })

  it('respects L3 autonomy level: executes review and generates PR_READY.md evidence', async () => {
    const kernel = await createCronusKernel()
    const pipeline = new DeliveryPipeline(kernel)

    const tempDir = createWorkspace('l3-test')
    try {
      fs.writeFileSync(path.join(tempDir, 'AGENTS.md'), '# Spec\nMust return valid payload.', 'utf-8')
      const createPlan = pipeline.executeGate2.bind(pipeline)
      vi.spyOn(pipeline, 'executeGate2').mockImplementation(async (...args) => {
        const plan = await createPlan(...args)
        plan.tasks.push({
          id: 'signature-verification', title: 'Validate signature and error responses',
          acceptanceCriteria: ['Valid signature returns 200']
        })
        return plan
      })

      const result = await pipeline.runFullDeliveryLoop({
        goal: 'Implement Payment Webhook',
        targetDir: tempDir,
        level: 'L3',
        acceptanceCriteria: ['Valid signature returns 200'],
        acceptanceEvidence: [{
          criterion: 'Valid signature returns 200', outcome: 'PASS',
          evidence: ['app.test.cjs#valid signature returns 200']
        }]
      })

      expect(result.success).toBe(true)
      expect(result.level).toBe('L3')
      expect(result.terminalAction).toBe('pr_or_push_ready')
      expect(result.prReadyPath).toBeDefined()
      expect(fs.existsSync(result.prReadyPath!)).toBe(true)

      const prContent = fs.readFileSync(result.prReadyPath!, 'utf-8')
      expect(prContent).toContain('Pull Request Ready Summary')
      expect(prContent).toContain('Implement Payment Webhook')

      expect(result.planReview).toBeDefined()
      expect(result.codeReview).toBeDefined()
      expect(result.codeReview?.passed).toBe(true)
      expect(result.freshnessResult?.fresh).toBe(true)
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })

  it('emits Decision Card when adversarial code review detects security blocker', async () => {
    const kernel = await createCronusKernel()
    const pipeline = new DeliveryPipeline(kernel)

    const tempDir = createWorkspace('blocker-test')
    try {
      vi.spyOn(kernel.evidence, 'captureSnapshot').mockImplementation(async () => ({
        branch: 'fixture', commitSha: 'fixture', totalInsertions: 1, totalDeletions: 0,
        files: fs.existsSync(path.join(tempDir, '.env.production'))
          ? [{ path: '.env.production', status: 'untracked' as const }] : [],
        rawDiff: ''
      }))

      // Synthesize a blocked file in working tree (.env)
      const result = await pipeline.runFullDeliveryLoop({
        goal: 'Update Secrets',
        targetDir: tempDir,
        level: 'L3',
        synthesisSteps: [
          () => {
            fs.writeFileSync(path.join(tempDir, '.env.production'), 'API_SECRET=leak_123', 'utf-8')
          }
        ]
      })

      expect(result.codeReview?.hasBlockers).toBe(true)
      expect(result.success).toBe(false)
      expect(result.finalState).toBe('halted')
      expect(result.prReadyPath).toBeUndefined()
      expect(fs.existsSync(path.join(tempDir, '.cronus-evidence', 'DELIVERY_SIGNOFF.md'))).toBe(false)
      expect(result.decisionCard).toBeDefined()
      expect(result.decisionCard?.reason).toBe('review_impasse')
      expect(result.decisionCard?.options).toHaveLength(3)
      expect(result.decisionCard?.formattedMarkdown).toContain('[RECOMMENDED ⭐]')
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })

  it('fulfills L2 review requirement via independent adversarial subagent review matrix', async () => {
    const kernel = await createCronusKernel()
    const pipeline = new DeliveryPipeline(kernel)

    const tempDir = createWorkspace('l2-subagents-test')
    try {
      fs.writeFileSync(path.join(tempDir, 'AGENTS.md'), '# Spec\nValid signature returns 200.', 'utf-8')
      const createPlan = pipeline.executeGate2.bind(pipeline)
      vi.spyOn(pipeline, 'executeGate2').mockImplementation(async (...args) => {
        const plan = await createPlan(...args)
        plan.tasks.push({
          id: 'auth-task',
          title: 'Implement signature auth and handle errors',
          acceptanceCriteria: ['Valid signature returns 200']
        })
        return plan
      })

      // Mock independent subagents responding through kernel.llm
      const capturedModels: string[] = []
      kernel.llm.chat = async (messages, options) => {
        capturedModels.push(options?.model || 'default')
        return {
          content: JSON.stringify({
            passed: true,
            summary: 'Adversarial angle approved with zero defects',
            findings: []
          }),
          model: options?.model || 'auto',
          provider: 'mock',
          durationMs: 5
        }
      }

      const result = await pipeline.runFullDeliveryLoop({
        goal: 'Implement Authenticated Endpoint',
        targetDir: tempDir,
        level: 'L2',
        reviewMode: 'subagents',
        acceptanceCriteria: ['Valid signature returns 200'],
        acceptanceEvidence: [{
          criterion: 'Valid signature returns 200',
          outcome: 'PASS',
          evidence: ['app.test.cjs#valid signature returns 200']
        }]
      })

      expect(result.success).toBe(true)
      expect(result.level).toBe('L2')
      expect(result.terminalAction).toBe('review_completed')
      expect(result.codeReview).toBeDefined()
      expect(result.codeReview?.methodology).toBe('subagents')
      expect(result.codeReview?.passed).toBe(true)
      expect(result.codeReview?.anglesEvaluated).toEqual(['requirement', 'correctness', 'security'])
      expect(capturedModels).toHaveLength(3)
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })
})
