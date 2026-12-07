import { afterEach, describe, it, expect, vi } from 'vitest'
import { createCronusKernel } from '../src/kernel.js'
import { AdversarialReviewEngine } from '../src/adversarial-review.js'
import { Gate2Result } from '../src/delivery-pipeline.js'
import { GitDiffSnapshot } from '@cronus/evidence'
import fs from 'node:fs'
import path from 'node:path'

describe('Cronus Adversarial Review Engine', () => {
  afterEach(() => vi.restoreAllMocks())

  it.each(['subagents', 'hybrid'] as const)(
    'blocks %s review when a required reviewer is unavailable',
    async mode => {
      const kernel = await createCronusKernel()
      vi.spyOn(kernel.llm, 'chat').mockRejectedValue(new Error('Reviewer unavailable'))
      const verdict = await new AdversarialReviewEngine(kernel).reviewCode(process.cwd(), {
        branch: 'fixture', commitSha: 'fixture', files: [], rawDiff: '',
        totalInsertions: 0, totalDeletions: 0
      }, [], { mode })
      expect(verdict.passed).toBe(false)
      expect(verdict.hasBlockers).toBe(true)
      expect(Object.values(verdict.agentVerdicts ?? {}).every(angle => !angle.passed)).toBe(true)
    }
  )

  it.each([
    'not JSON', '{}', '{"passed":true,"findings":[]}',
    '{"passed":true,"summary":"Approved","findings":[null]}',
    '{"passed":true,"summary":"Approved","findings":[{"severity":"invalid","message":"Unknown"}]}'
  ])('blocks malformed required review response %s', async content => {
    const kernel = await createCronusKernel()
    vi.spyOn(kernel.llm, 'chat').mockResolvedValue({
      content, model: 'fixture', provider: 'fixture', durationMs: 1
    })
    const verdict = await new AdversarialReviewEngine(kernel).reviewCode(process.cwd(), {
      branch: 'fixture', commitSha: 'fixture', files: [], rawDiff: '',
      totalInsertions: 0, totalDeletions: 0
    }, [], { mode: 'subagents' })
    expect(verdict.passed).toBe(false)
    expect(verdict.hasBlockers).toBe(true)
  })

  it('honors a negative required reviewer verdict without blocker findings', async () => {
    const kernel = await createCronusKernel()
    vi.spyOn(kernel.llm, 'chat').mockResolvedValue({
      content: JSON.stringify({ passed: false, summary: 'Not approved', findings: [] }),
      model: 'fixture', provider: 'fixture', durationMs: 1
    })
    const verdict = await new AdversarialReviewEngine(kernel).reviewCode(process.cwd(), {
      branch: 'fixture', commitSha: 'fixture', files: [], rawDiff: '',
      totalInsertions: 0, totalDeletions: 0
    }, [], { mode: 'subagents' })
    expect(verdict.passed).toBe(false)
    expect(Object.values(verdict.agentVerdicts ?? {}).every(angle => !angle.passed)).toBe(true)
  })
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
      commitSha: 'abcdef',
      totalInsertions: 2,
      totalDeletions: 0,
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

  it('does not treat unrelated pre-existing protected root entries as changed scope', async () => {
    const dir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-review-scope-'))
    try {
      fs.writeFileSync(path.join(dir, '.env.production'), 'APP_MODE=existing')
      fs.writeFileSync(path.join(dir, 'changed.ts'), 'export const added = true')
      const engine = new AdversarialReviewEngine(await createCronusKernel())
      const verdict = await engine.reviewCode(dir, {
        branch: 'fixture', commitSha: 'fixture', totalInsertions: 1, totalDeletions: 0,
        files: [{ path: 'changed.ts', status: 'modified' }], rawDiff: '+export const added = true'
      }, ['Business criterion'])
      expect(verdict.passed).toBe(true)
      expect(verdict.hasBlockers).toBe(false)
      expect(verdict.findings.some(finding => finding.file === '.env.production')).toBe(false)
      expect(verdict.methodology).toBe('heuristic')
      expect(verdict.summaryMarkdown).toContain('not independent reviewer agents')
      expect(verdict.findings.some(finding => finding.message.includes('do not prove criterion satisfaction'))).toBe(true)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('dispatches 3 independent multi-model adversarial subagents and compiles verdicts', async () => {
    const kernel = await createCronusKernel()
    const engine = new AdversarialReviewEngine(kernel)

    const capturedCalls: { model?: string; angle?: string }[] = []
    kernel.llm.chat = async (messages, options) => {
      const systemContent = messages.find(m => m.role === 'system')?.content || ''
      let angle = 'requirement'
      if (systemContent.includes('Correctness & Boundaries')) angle = 'correctness'
      else if (systemContent.includes('Security & Operations')) angle = 'security'

      capturedCalls.push({ model: options?.model, angle })

      return {
        content: JSON.stringify({
          passed: true,
          summary: `${angle} evaluated clean with independent reviewer`,
          findings: [
            {
              severity: 'info',
              file: 'src/service.ts',
              message: `Clean ${angle} boundary`,
              evidence: 'Verified pure logic'
            }
          ]
        }),
        model: options?.model || 'auto',
        provider: 'mock',
        durationMs: 10
      }
    }

    const mockDiff: GitDiffSnapshot = {
      branch: 'feature',
      commitSha: '123456',
      totalInsertions: 10,
      totalDeletions: 2,
      files: [{ path: 'src/service.ts', status: 'modified', insertions: 10, deletions: 2 }],
      rawDiff: '+export function calculate() { return 42; }'
    }

    const verdict = await engine.reviewCode(process.cwd(), mockDiff, ['Calculate returns 42'], {
      mode: 'subagents',
      models: {
        requirement: 'deepseek-reasoner',
        correctness: 'deepseek-coder',
        security: 'claude-3-5-sonnet'
      },
      goal: 'Add calculator service'
    })

    expect(verdict.passed).toBe(true)
    expect(verdict.hasBlockers).toBe(false)
    expect(verdict.methodology).toBe('subagents')
    expect(verdict.anglesEvaluated).toEqual(['requirement', 'correctness', 'security'])

    // Verify multi-model dispatch configured for each angle
    expect(capturedCalls).toHaveLength(3)
    expect(capturedCalls.find(c => c.angle === 'requirement')?.model).toBe('deepseek-reasoner')
    expect(capturedCalls.find(c => c.angle === 'correctness')?.model).toBe('deepseek-coder')
    expect(capturedCalls.find(c => c.angle === 'security')?.model).toBe('claude-3-5-sonnet')

    // Verify subagent verdicts recorded
    expect(verdict.agentVerdicts?.requirement?.passed).toBe(true)
    expect(verdict.agentVerdicts?.requirement?.model).toBe('deepseek-reasoner')
    expect(verdict.agentVerdicts?.correctness?.passed).toBe(true)
    expect(verdict.agentVerdicts?.security?.passed).toBe(true)
    expect(verdict.summaryMarkdown).toContain('Independent multi-model adversarial reviewer agents')

    // Verify conversion to NativeReview with independent-context provenance
    const nativeReviews = engine.toNativeReviews(verdict, 'digest-abc-123')
    expect(nativeReviews).toHaveLength(3)
    expect(nativeReviews[0]?.dimension).toBe('requirement')
    expect(nativeReviews[0]?.provenance).toBe('independent-context')
    expect(nativeReviews[0]?.reviewer).toBe('agent:requirement:deepseek-reasoner')
    expect(nativeReviews[0]?.passed).toBe(true)
  })

  it('blocks review when an adversarial subagent identifies a blocker finding', async () => {
    const kernel = await createCronusKernel()
    const engine = new AdversarialReviewEngine(kernel)

    kernel.llm.chat = async (messages) => {
      const systemContent = messages.find(m => m.role === 'system')?.content || ''
      if (systemContent.includes('Correctness & Boundaries')) {
        return {
          content: JSON.stringify({
            passed: false,
            summary: 'Detected unhandled floating promise and race condition',
            findings: [
              {
                severity: 'blocker',
                file: 'src/async-handler.ts',
                message: 'Floating promise execution without await or catch handler',
                evidence: 'doAsyncTask()'
              }
            ]
          }),
          model: 'deepseek-coder',
          provider: 'mock',
          durationMs: 5
        }
      }

      return {
        content: JSON.stringify({
          passed: true,
          summary: 'Angle approved',
          findings: []
        }),
        model: 'auto',
        provider: 'mock',
        durationMs: 5
      }
    }

    const mockDiff: GitDiffSnapshot = {
      branch: 'feature',
      commitSha: '654321',
      totalInsertions: 5,
      totalDeletions: 0,
      files: [{ path: 'src/async-handler.ts', status: 'modified' }],
      rawDiff: '+function run() { doAsyncTask(); }'
    }

    const verdict = await engine.reviewCode(process.cwd(), mockDiff, ['Async job processed safely'], {
      mode: 'subagents'
    })

    expect(verdict.passed).toBe(false)
    expect(verdict.hasBlockers).toBe(true)
    expect(verdict.findings.some(f => f.angle === 'correctness' && f.severity === 'blocker')).toBe(true)
    expect(verdict.agentVerdicts?.correctness?.passed).toBe(false)
    expect(verdict.summaryMarkdown).toContain('BLOCKERS DETECTED')

    const nativeReviews = engine.toNativeReviews(verdict, 'digest-test')
    const correctnessReview = nativeReviews.find(r => r.dimension === 'correctness')
    expect(correctnessReview?.passed).toBe(false)
    expect(correctnessReview?.provenance).toBe('independent-context')
  })
})
