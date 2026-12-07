import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {
  heuristicDecompose,
  decomposePrd,
  toNativeCriteria,
  toDecisionCards,
  formatPrdContractMarkdown
} from '../src/prd-decomposer.js'
import { createCronusKernel } from '../src/kernel.js'
import { DeliveryPipeline } from '../src/delivery-pipeline.js'
import type { LlmProvider } from '@cronus/llm'

describe('PrdDecomposer (Specification Decomposition Engine)', () => {
  const samplePrd = `# User Profile Export Feature

## Goals & Objectives
- Allow enterprise users to export their profile data.
- Ensure GDPR compliance and secure credential sanitization.

## Scope Boundary
- In Scope: CSV and JSON formats, profile metadata.
- Out of Scope: Real-time Kafka streaming, billing history.

## Acceptance Criteria
- [ ] Export endpoint returns valid JSON with status 200: must include user id, name, and email.
- [ ] Secret credentials and auth tokens must be redacted in the output.
- [ ] The CLI command \`cronus export --format=csv\` generates a valid CSV file.
- [ ] Profile export process must complete within 5 seconds for normal accounts.

## Open Questions & Ambiguities
- What is the max file size limit for enterprise bulk accounts?

## Security & Edge Risks
- Potential credential leakage if token field names vary.
`

  it('heuristically decomposes markdown PRD into structured contract', () => {
    const res = heuristicDecompose(samplePrd)

    expect(res.title).toBe('User Profile Export Feature')
    expect(res.goals.length).toBe(2)
    expect(res.goals[0]).toContain('export their profile data')

    expect(res.scope.inScope.length).toBe(1)
    expect(res.scope.outOfScope.length).toBe(1)
    expect(res.scope.outOfScope[0]).toContain('Kafka')

    expect(res.acceptanceCriteria.length).toBe(4)
    expect(res.acceptanceCriteria[0].id).toBe('AC-01')
    expect(res.acceptanceCriteria[0].sourceQuote).toContain('Export endpoint returns valid JSON')
    expect(res.acceptanceCriteria[0].verifiableType).toBe('machine-testable')

    expect(res.ambiguities.length).toBe(1)
    expect(res.ambiguities[0].question).toContain('max file size limit')

    expect(res.risks.length).toBe(1)
    expect(res.risks[0].dimension).toBe('security')
  })

  it('keeps outcome and separate scope headings from an approved draft', async () => {
    const approved = `# User statistics
## Outcomes & Success Measures
- 90% of requests finish within 2 seconds.
## In Scope
- User statistics endpoint.
## Out of Scope
- CSV export.
## Acceptance Criteria
- Endpoint returns role counts.`
    const contract = await decomposePrd(approved, { strict: true })
    expect(contract.goals).toEqual(['90% of requests finish within 2 seconds.'])
    expect(contract.scope.inScope).toEqual(['User statistics endpoint.'])
    expect(contract.scope.outOfScope).toEqual(['CSV export.'])
    expect(contract.acceptanceCriteria[0].sourceQuote).toBe('Endpoint returns role counts.')
  })

  it('converts decomposed ACs to NativeCriterion records', () => {
    const res = heuristicDecompose(samplePrd)
    const nativeCriteria = toNativeCriteria(res)

    expect(nativeCriteria.length).toBe(4)
    expect(nativeCriteria[0].id).toBe('AC-01')
    expect(nativeCriteria[0].description).toContain('[machine-testable]')
    expect(nativeCriteria[0].checkIds).toEqual([])
  })

  it('converts open ambiguities into actionable Decision Cards', () => {
    const res = heuristicDecompose(samplePrd)
    const cards = toDecisionCards(res)

    expect(cards.length).toBe(1)
    expect(cards[0].reason).toBe('prd_ambiguity')
    expect(cards[0].options.length).toBe(3)
    expect(cards[0].recommendedOptionId).toBe('adopt_default')
    expect(cards[0].formattedMarkdown).toContain('PRD Ambiguity')
  })

  it('formats clean Markdown specification report', () => {
    const res = heuristicDecompose(samplePrd)
    const md = formatPrdContractMarkdown(res)

    expect(md).toContain('# Specification Contract: User Profile Export Feature')
    expect(md).toContain('## Acceptance Criteria (4 items)')
    expect(md).toContain('AC-01')
    expect(md).toContain('## Open Ambiguities')
  })

  it('supports LLM-driven structured extraction and fallback', async () => {
    const mockLlm: LlmProvider = {
      name: 'mock-llm',
      chat: vi.fn().mockResolvedValue({
        content: JSON.stringify({
          title: 'Structured LLM PRD',
          summary: 'Extracted summary',
          goals: ['Goal 1'],
          scope: { inScope: ['Scope A'], outOfScope: ['Scope B'] },
          acceptanceCriteria: [
            {
              id: 'AC-01',
              title: 'API Status',
              description: 'Endpoint returns 200 OK',
              sourceQuote: 'Endpoint returns 200 OK',
              verifiableType: 'machine-testable'
            }
          ],
          ambiguities: [],
          risks: []
        }),
        model: 'mock-model',
        provider: 'mock-llm',
        durationMs: 10
      })
    }

    const res = await decomposePrd('Endpoint returns 200 OK', { llm: mockLlm })
    expect(res.title).toBe('Structured LLM PRD')
    expect(res.acceptanceCriteria[0].id).toBe('AC-01')
    expect(mockLlm.chat).toHaveBeenCalledTimes(1)
  })

  it('rejects invented acceptance-criterion quotes and model failures for approved PRDs', async () => {
    const kernel = await createCronusKernel()
    vi.spyOn(kernel.llm, 'chat').mockResolvedValue({
      content: JSON.stringify({
        title: 'Untrusted', summary: 'Untrusted', goals: ['Goal'],
        scope: { inScope: [], outOfScope: [] },
        acceptanceCriteria: [{
          id: 'AC-01', title: 'Claim', description: 'Claim', sourceQuote: 'Not in source',
          verifiableType: 'machine-testable'
        }],
        ambiguities: [], risks: []
      }),
      model: 'mock-model', provider: 'mock-llm', durationMs: 1
    })
    await expect(decomposePrd('Actual requirement', { llm: kernel.llm, strict: true }))
      .rejects.toThrow('Could not validate the approved specification')
    vi.mocked(kernel.llm.chat).mockRejectedValueOnce(new Error('Model unavailable'))
    await expect(decomposePrd('Actual requirement', { llm: kernel.llm, strict: true }))
      .rejects.toThrow('Could not validate the approved specification')
    await expect(decomposePrd('# Goal\n- A generic bullet', { strict: true }))
      .rejects.toThrow('Explicit acceptance criteria')
  })

  it('integrates seamlessly with DeliveryPipeline Gate 2 and PRD evidence', async () => {
    const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-prd-pipeline-test-'))
    execFileSync('git', ['init', '-q'], { cwd: testDir })
    fs.mkdirSync(path.join(testDir, 'src'), { recursive: true })
    fs.writeFileSync(path.join(testDir, 'src/index.ts'), 'export const active = true\n')
    fs.writeFileSync(path.join(testDir, 'package.json'), JSON.stringify({ name: 'test-app' }))

    const kernel = await createCronusKernel()
    const pipeline = new DeliveryPipeline(kernel)

    const result = await pipeline.runFullDeliveryLoop({
      goal: 'PRD Decomposer Integration Feature',
      targetDir: testDir,
      level: 'L1',
      prdContent: samplePrd
    })

    expect(result.decomposedPrd).toBeDefined()
    expect(result.decomposedPrd?.acceptanceCriteria.length).toBe(4)
    expect(result.specContractPath).toBeDefined()
    expect(fs.existsSync(result.specContractPath!)).toBe(true)

    // Gate 2 tasks must be populated directly from ACs
    expect(result.gate2.tasks.length).toBe(4)
    expect(result.gate2.tasks[0].title).toContain('Export endpoint returns valid JSON')
    expect(result.planReview?.approved).toBe(true)

    fs.rmSync(testDir, { recursive: true, force: true })
  })

  it('uses a supplied PRD path as a strict, source-backed delivery input', async () => {
    const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-prd-path-test-'))
    try {
      execFileSync('git', ['init', '-q'], { cwd: testDir })
      fs.writeFileSync(path.join(testDir, 'package.json'), '{"name":"prd-path-test"}')
      const kernel = await createCronusKernel()
      const chat = vi.spyOn(kernel.llm, 'chat').mockRejectedValue(new Error('No external model expected'))
      const pipeline = new DeliveryPipeline(kernel)
      await expect(pipeline.runFullDeliveryLoop({
        goal: 'User export', targetDir: testDir, level: 'L1', prdPath: 'missing.md'
      })).rejects.toThrow('ENOENT')
      await expect(pipeline.runFullDeliveryLoop({
        goal: 'User export', targetDir: testDir, level: 'L1', prdPath: '.cronus-evidence/prd-draft.md'
      })).rejects.toThrow('Product inputs cannot be Git or Cronus evidence files')
      expect(chat).not.toHaveBeenCalled()
      fs.writeFileSync(path.join(testDir, 'approved.md'), samplePrd)
      const result = await pipeline.runFullDeliveryLoop({
        goal: 'User export', targetDir: testDir, level: 'L1', prdPath: 'approved.md'
      })
      expect(result.planReview?.approved).toBe(true)
      expect(result.gate2.tasks).toHaveLength(4)
      expect(chat).not.toHaveBeenCalled()
    } finally {
      fs.rmSync(testDir, { recursive: true, force: true })
    }
  })
})
import { execFileSync } from 'node:child_process'
