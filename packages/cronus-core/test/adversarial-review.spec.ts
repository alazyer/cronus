import { describe, it, expect } from 'vitest'
import { createCronusKernel } from '../src/kernel.js'
import { AdversarialReviewEngine } from '../src/adversarial-review.js'
import { Gate2Result } from '../src/delivery-pipeline.js'
import { GitDiffSnapshot } from '@cronus/evidence'

describe('Cronus Adversarial Review Engine', () => {
  it('performs plan review and flags unmapped acceptance criteria', async () => {
    const kernel = await createCronusKernel()
    const engine = new AdversarialReviewEngine(kernel)

    const mockPlan: Gate2Result = {
      adrTitle: 'ADR: User Service',
      adrContent: '# ADR',
      roadmapMarkdown: '# Roadmap',
      tasks: [
        {
          id: 'task-1',
          title: 'Implement database schema',
          acceptanceCriteria: ['Database tables created']
        }
      ]
    }

    const review = engine.reviewPlan(mockPlan, 'Build User Service', [
      'Database tables created',
      'JWT token authentication validated' // missing in plan!
    ])

    expect(review.approved).toBe(false)
    expect(review.critiques.some(c => c.category === 'unmapped_ac')).toBe(true)
    expect(review.acCoverageRatio).toBe(0.5)
    expect(review.summaryMarkdown).toContain('REVISIONS REQUIRED')
  })

  it('approves complete plan covering all acceptance criteria with edge cases', async () => {
    const kernel = await createCronusKernel()
    const engine = new AdversarialReviewEngine(kernel)

    const mockPlan: Gate2Result = {
      adrTitle: 'ADR: Order Service',
      adrContent: '# ADR',
      roadmapMarkdown: '# Roadmap',
      tasks: [
        {
          id: 'task-1',
          title: 'Handle order creation and error paths',
          acceptanceCriteria: ['Order stored in DB', 'Invalid payload returns 400 error']
        }
      ]
    }

    const review = engine.reviewPlan(mockPlan, 'Build Order Service', [
      'Order stored in DB',
      'Invalid payload returns 400 error'
    ])

    expect(review.approved).toBe(true)
    expect(review.critiques).toHaveLength(0)
    expect(review.acCoverageRatio).toBe(1.0)
    expect(review.summaryMarkdown).toContain('APPROVED')
  })

  it('performs 3-angle code review and detects security blockers for protected paths', async () => {
    const kernel = await createCronusKernel()
    const engine = new AdversarialReviewEngine(kernel)

    const mockDiff: GitDiffSnapshot = {
      branch: 'main',
      headCommit: 'abcdef',
      files: [
        { path: '.env.production', status: 'modified', insertions: 2, deletions: 0 }
      ],
      rawDiff: '+DATABASE_SECRET=super_secret_token_12345'
    }

    const verdict = await engine.reviewCode(process.cwd(), mockDiff, ['Clean config'])
    expect(verdict.passed).toBe(false)
    expect(verdict.hasBlockers).toBe(true)
    expect(verdict.findings.some(f => f.angle === 'security' && f.severity === 'blocker')).toBe(true)
    expect(verdict.summaryMarkdown).toContain('BLOCKERS DETECTED')
  })
})
