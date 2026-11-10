import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createCronusKernel } from '../src/kernel.js'
import { DeliveryPipeline } from '../src/delivery-pipeline.js'

describe('Cronus & Joycode 2.0 Architectural Alignment Integration', () => {
  it('respects L1 autonomy level boundary: verifies locally without creating PR artifact', async () => {
    const kernel = await createCronusKernel()
    const pipeline = new DeliveryPipeline(kernel)

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-l1-test-'))
    try {
      fs.writeFileSync(path.join(tempDir, 'package.json'), JSON.stringify({ name: 'l1-app' }), 'utf-8')
      fs.writeFileSync(path.join(tempDir, 'cronus.config.json'), JSON.stringify({ stages: [] }), 'utf-8')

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

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-l3-test-'))
    try {
      fs.writeFileSync(path.join(tempDir, 'package.json'), JSON.stringify({ name: 'l3-app' }), 'utf-8')
      fs.writeFileSync(path.join(tempDir, 'cronus.config.json'), JSON.stringify({ stages: [] }), 'utf-8')
      fs.writeFileSync(path.join(tempDir, 'AGENTS.md'), '# Spec\nMust return valid payload.', 'utf-8')

      const result = await pipeline.runFullDeliveryLoop({
        goal: 'Implement Payment Webhook',
        targetDir: tempDir,
        level: 'L3',
        acceptanceCriteria: ['Valid signature returns 200']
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

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-blocker-test-'))
    try {
      fs.writeFileSync(path.join(tempDir, 'package.json'), JSON.stringify({ name: 'blocker-app' }), 'utf-8')
      fs.writeFileSync(path.join(tempDir, 'cronus.config.json'), JSON.stringify({ stages: [] }), 'utf-8')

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
      expect(result.decisionCard).toBeDefined()
      expect(result.decisionCard?.reason).toBe('review_impasse')
      expect(result.decisionCard?.options).toHaveLength(3)
      expect(result.decisionCard?.formattedMarkdown).toContain('[RECOMMENDED ⭐]')
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })
})
