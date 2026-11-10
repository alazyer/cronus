import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { Context } from 'cordis'
import fs from 'node:fs'
import path from 'node:path'
import {
  CronusEvidenceService,
  GitDiffCollector,
  SignoffGenerator,
  SignoffOptions
} from '../src/index.js'

describe('GitDiffCollector', () => {
  const collector = new GitDiffCollector()

  it('captures git snapshot from local repository', async () => {
    const snapshot = await collector.captureSnapshot(process.cwd())

    expect(snapshot).toBeDefined()
    expect(snapshot.branch).toBeTruthy()
    expect(snapshot.commitSha).toBeTruthy()
    expect(Array.isArray(snapshot.files)).toBe(true)
    expect(typeof snapshot.totalInsertions).toBe('number')
    expect(typeof snapshot.totalDeletions).toBe('number')
  })
})

describe('SignoffGenerator', () => {
  const generator = new SignoffGenerator()
  const testOutputDir = path.join(process.cwd(), '.test-evidence-tmp')

  beforeEach(() => {
    if (fs.existsSync(testOutputDir)) {
      fs.rmSync(testOutputDir, { recursive: true, force: true })
    }
  })

  afterEach(() => {
    if (fs.existsSync(testOutputDir)) {
      fs.rmSync(testOutputDir, { recursive: true, force: true })
    }
  })

  const mockOptions: SignoffOptions = {
    taskGoal: 'Implement Order Cancellation Endpoint with Idempotency',
    clientName: 'Acme Financial Inc',
    diffSnapshot: {
      branch: 'feature/order-cancellation',
      commitSha: 'a1b2c3d4e5f67890',
      totalInsertions: 142,
      totalDeletions: 12,
      files: [
        { path: 'src/orders/cancel.ts', status: 'added', insertions: 120, deletions: 0 },
        { path: 'src/orders/service.ts', status: 'modified', insertions: 22, deletions: 12 }
      ],
      rawDiff: '+ export async function cancelOrder() { ... }'
    },
    verification: {
      passed: true,
      totalDurationMs: 4200,
      stages: {
        typecheck: { passed: true, durationMs: 1200 },
        lint: { passed: true, durationMs: 800 },
        test: { passed: true, durationMs: 2200 }
      },
      summaryText: 'All test suites 100% green with zero type discrepancies'
    },
    acceptanceCriteria: [
      'Order cancellation endpoint accepts valid orderId and returns 200',
      'Idempotent calls do not refund twice',
      'Integration tests pass with 100% green coverage'
    ]
  }

  it('generates formatted markdown report with all delivery sections', () => {
    const md = generator.generateReportMarkdown(mockOptions)

    expect(md).toContain('# Cronus Delivery Signoff Package')
    expect(md).toContain('Acme Financial Inc')
    expect(md).toContain('UNVERIFIED')
    expect(md).not.toContain('- [x]')
    expect(md).toContain('Implement Order Cancellation Endpoint with Idempotency')
    expect(md).toContain('Typecheck')
    expect(md).toContain('Order cancellation endpoint accepts valid orderId')
    expect(md).toContain('src/orders/cancel.ts')
    expect(md).toContain('+ export async function cancelOrder()')
  })

  it('renders only individually evidenced criteria as PASS', () => {
    const md = generator.generateReportMarkdown({
      ...mockOptions,
      acceptanceCriteria: ['Proved', 'Failed', 'Missing', 'Empty reference', 'Absent references'],
      acceptanceEvidence: [
        { criterion: 'Proved', outcome: 'PASS', evidence: ['tests/orders.json#cancel-valid-id'] },
        { criterion: 'Failed', outcome: 'FAIL', evidence: ['tests/orders.json#duplicate-refund'] },
        { criterion: 'Empty reference', outcome: 'PASS', evidence: ['  '] },
        { criterion: 'Absent references', outcome: 'PASS' }
      ]
    })
    expect(md).toContain('- [x] **PASS** Proved')
    expect(md).toContain('tests/orders.json#cancel-valid-id')
    expect(md).toContain('- [ ] **FAIL** Failed')
    expect(md).toContain('- [ ] **UNVERIFIED** Missing')
    expect(md).toContain('- [ ] **UNVERIFIED** Empty reference')
    expect(md).toContain('- [ ] **UNVERIFIED** Absent references')
    expect(md).toContain('VERIFICATION FAILED')
  })

  it('does not replace absent criteria with generic checked claims', () => {
    const md = generator.generateReportMarkdown({ ...mockOptions, acceptanceCriteria: undefined })
    expect(md).toContain('No acceptance criteria')
    expect(md).not.toContain('- [x]')
    expect(md).not.toContain('Zero credential leaks')
    expect(md).not.toContain('PASSED & VERIFIED')
  })

  it('requires actual check results even when all criteria reference evidence', () => {
    const options: SignoffOptions = {
      ...mockOptions,
      acceptanceCriteria: ['Valid cancellation'],
      acceptanceEvidence: [{ criterion: 'Valid cancellation', outcome: 'PASS', evidence: ['orders.test#valid'] }]
    }
    expect(generator.generateReportMarkdown(options)).toContain('PASSED & VERIFIED')
    expect(generator.generateReportMarkdown({
      ...options, verification: { ...options.verification, stages: {} }
    })).not.toContain('PASSED & VERIFIED')
  })

  it('saves report to disk in specified output directory', () => {
    const { reportPath, content } = generator.saveReport(mockOptions, testOutputDir)

    expect(fs.existsSync(reportPath)).toBe(true)
    const readBack = fs.readFileSync(reportPath, 'utf-8')
    expect(readBack).toBe(content)
  })
})

describe('CronusEvidenceService in Cordis Context', () => {
  it('registers and provides evidence tooling through Cordis', async () => {
    const ctx = new Context()
    await ctx.plugin(CronusEvidenceService, {
      outputDir: '.test-evidence-cordis'
    })

    expect(ctx.evidence).toBeDefined()
    const snapshot = await ctx.evidence.captureSnapshot()
    expect(snapshot.branch).toBeTruthy()
  })
})
