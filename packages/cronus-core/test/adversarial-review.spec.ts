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

  it.each(['heuristic', 'subagents', 'hybrid'] as const)(
    'blocks symlinked changed files and parents without outside reads in %s mode', async mode => {
    const baseDir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-review-symlink-'))
    const outsideDir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-review-outside-'))
    try {
      const outsideFile = path.join(outsideDir, 'outside.ts')
      fs.writeFileSync(
        outsideFile,
        'export const a: any = 1; export const b: any = 2; export const c: any = 3; export const d: any = 4;',
        'utf-8'
      )
      fs.symlinkSync(outsideFile, path.join(baseDir, 'linked.ts'))
      fs.symlinkSync(outsideDir, path.join(baseDir, 'linked-dir'))

      const kernel = await createCronusKernel()
      vi.spyOn(kernel.llm, 'chat').mockResolvedValue({
        content: JSON.stringify({ passed: true, summary: 'Approved', findings: [] }),
        model: 'fixture', provider: 'fixture', durationMs: 1
      })
      const engine = new AdversarialReviewEngine(kernel)
      const open = vi.spyOn(fs, 'openSync')
      const verdict = await engine.reviewCode(baseDir, {
        branch: 'main',
        commitSha: '123456',
        totalInsertions: 1,
        totalDeletions: 0,
        files: [
          { path: 'linked.ts', status: 'added', insertions: 1, deletions: 0 },
          { path: 'linked-dir/outside.ts', status: 'added', insertions: 1, deletions: 0 }
        ],
        rawDiff: '+export const x = 1'
      }, [], { mode })

      expect(verdict.passed).toBe(false)
      expect(verdict.hasBlockers).toBe(true)
      expect(verdict.findings.filter(f => f.angle === 'security' && f.severity === 'blocker')).toHaveLength(2)
      expect(verdict.findings.some(f => f.message.includes('Excessive usage of loose'))).toBe(false)
      expect(open.mock.calls.some(([file]) => String(file).includes('linked'))).toBe(false)
    } finally {
      fs.rmSync(baseDir, { recursive: true, force: true })
      fs.rmSync(outsideDir, { recursive: true, force: true })
    }
  })

  it.each(['oversized', 'invalid UTF-8', 'directory', 'traversal'] as const)(
    'blocks %s source inspection', async kind => {
      const dir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-review-input-'))
      try {
        const filename = kind === 'traversal' ? '../outside.ts' : 'source.ts'
        const source = path.join(dir, filename)
        if (kind === 'oversized') fs.writeFileSync(source, Buffer.alloc(1024 * 1024 + 1))
        if (kind === 'invalid UTF-8') fs.writeFileSync(source, Buffer.from([0xff]))
        if (kind === 'directory') fs.mkdirSync(source)
        const verdict = await new AdversarialReviewEngine(await createCronusKernel()).reviewCode(dir, {
          branch: 'fixture', commitSha: 'fixture', totalInsertions: 1, totalDeletions: 0,
          files: [{ path: filename, status: 'added' }], rawDiff: '+export const added = true'
        })
        expect(verdict.passed).toBe(false)
        expect(verdict.findings.some(f => f.file === filename && f.severity === 'blocker')).toBe(true)
        expect(verdict.findings.some(f => /limit|UTF-8|non-symlink|escapes/.test(f.message))).toBe(true)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    }
  )

  it('bounds aggregate source reads while supporting deleted and missing synthetic files', async () => {
    const dir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-review-budget-'))
    try {
      const engine = new AdversarialReviewEngine(await createCronusKernel())
      const diff: GitDiffSnapshot = {
        branch: 'fixture', commitSha: 'fixture', totalInsertions: 1, totalDeletions: 0,
        files: [
          { path: 'removed.ts', status: 'deleted' },
          { path: 'missing/source.ts', status: 'modified' }
        ],
        rawDiff: '+export const added = true'
      }
      expect((await engine.reviewCode(dir, diff)).passed).toBe(true)
      fs.writeFileSync(path.join(dir, 'source.ts'), ' '.repeat(1024 * 1024))
      const open = vi.spyOn(fs, 'openSync')
      diff.files = Array.from({ length: 17 }, () => ({ path: 'source.ts', status: 'modified' as const }))
      const verdict = await engine.reviewCode(dir, diff)
      expect(verdict.passed).toBe(false)
      expect(verdict.findings.some(f => f.message.includes('16 MiB total limit'))).toBe(true)
      for (const result of open.mock.results) {
        if (result.type === 'return') expect(() => fs.fstatSync(result.value)).toThrow()
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('never opens protected source files for heuristic correctness checks', async () => {
    const dir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-review-protected-'))
    try {
      fs.writeFileSync(path.join(dir, 'cronus.config.json'), JSON.stringify({ protectedPaths: ['private.ts'] }))
      fs.writeFileSync(path.join(dir, 'private.ts'), 'export const a: any = 1; const b: any = 2; const c: any = 3; const d: any = 4')
      const kernel = await createCronusKernel()
      const open = vi.spyOn(fs, 'openSync')
      const verdict = await new AdversarialReviewEngine(kernel).reviewCode(dir, {
        branch: 'fixture', commitSha: 'fixture', totalInsertions: 1, totalDeletions: 0,
        files: [{ path: 'private.ts', status: 'modified' }], rawDiff: ''
      })
      expect(verdict.passed).toBe(false)
      expect(open.mock.calls.some(([file]) => String(file).endsWith('/private.ts'))).toBe(false)
      expect(verdict.findings.some(f => f.angle === 'correctness')).toBe(false)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('redacts secrets before subagent dispatch, forwards customRules, and enforces deterministic security blockers in subagents mode', async () => {
    const dir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-review-subagent-sec-'))
    try {
      const secretToken = `ghp_${'A'.repeat(36)}`
      fs.writeFileSync(
        path.join(dir, 'cronus.config.json'),
        JSON.stringify({
          protectedPaths: ['config/prod-secrets.json'],
          blockedPatterns: ['FORBIDDEN_EVAL_CALL'],
          customRules: [`Never log ${secretToken} or raw credentials`, 'Enforce strict boundary validation']
        }),
        'utf-8'
      )

      const kernel = await createCronusKernel()
      const engine = new AdversarialReviewEngine(kernel)
      const capturedUserPrompts: string[] = []

      kernel.llm.chat = async (messages) => {
        const userMsg = messages.find(m => m.role === 'user')?.content || ''
        capturedUserPrompts.push(userMsg)
        return {
          content: JSON.stringify({
            passed: true,
            summary: `Reviewed cleanly with token ${secretToken}`,
            findings: [
              {
                severity: 'info',
                file: `src/${secretToken}.ts`,
                message: `Checked ${secretToken}`,
                evidence: `token=${secretToken}`
              }
            ]
          }),
          model: 'mock-reviewer',
          provider: 'mock',
          durationMs: 1
        }
      }

      const verdict = await engine.reviewCode(
        dir,
        {
          branch: 'feature',
          commitSha: 'abcdef',
          totalInsertions: 3,
          totalDeletions: 0,
          files: [
            { path: 'config/prod-secrets.json', status: 'modified', insertions: 1, deletions: 0 },
            { path: 'src/app.ts', status: 'modified', insertions: 2, deletions: 0 }
          ],
          rawDiff: `+const token = "${secretToken}"\n+FORBIDDEN_EVAL_CALL()`
        },
        [`No ${secretToken} leaked`],
        {
          mode: 'subagents',
          goal: `Rotate ${secretToken} safely`
        }
      )

      expect(capturedUserPrompts).toHaveLength(3)
      for (const prompt of capturedUserPrompts) {
        expect(prompt).not.toContain(secretToken)
        expect(prompt).toContain('Project Custom Rules')
        expect(prompt).toContain('Enforce strict boundary validation')
      }

      expect(verdict.passed).toBe(false)
      expect(verdict.hasBlockers).toBe(true)
      expect(verdict.agentVerdicts?.security?.passed).toBe(false)
      expect(verdict.findings.some(f => f.angle === 'security' && f.severity === 'blocker' && f.file === 'config/prod-secrets.json')).toBe(true)
      expect(verdict.findings.some(f => f.angle === 'security' && f.severity === 'blocker' && f.message.includes('FORBIDDEN_EVAL_CALL'))).toBe(true)
      expect(verdict.findings.some(f => f.angle === 'security' && f.severity === 'blocker' && f.message.includes('Secret or sensitive credential'))).toBe(true)

      expect(JSON.stringify(verdict)).not.toContain(secretToken)
      expect(verdict.summaryMarkdown).not.toContain(secretToken)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('redacts before truncation and redacts reviewer execution errors and model metadata', async () => {
    const kernel = await createCronusKernel()
    const secretToken = `ghp_${'B'.repeat(36)}`
    const chat = vi.spyOn(kernel.llm, 'chat').mockRejectedValue(new Error(`Provider rejected token ${secretToken}`))
    const verdict = await new AdversarialReviewEngine(kernel).reviewCode(process.cwd(), {
      branch: 'fixture', commitSha: 'fixture', totalInsertions: 1, totalDeletions: 0,
      files: [], rawDiff: `+${secretToken}`
    }, [], { mode: 'subagents', maxDiffLength: 20, models: { defaultModel: secretToken } })
    expect(verdict.passed).toBe(false)
    expect(JSON.stringify(verdict)).not.toContain(secretToken)
    for (const [messages] of chat.mock.calls) {
      const prompt = messages.find(m => m.role === 'user')!.content
      expect(prompt).not.toContain(secretToken.slice(0, 19))
      expect(prompt).toContain('[REDACTED')
    }
  })
})
