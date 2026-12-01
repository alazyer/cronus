import { describe, it, expect } from 'vitest'
import { DecisionCardGenerator } from '../src/decision-cards.js'

describe('Cronus Structured Decision Card Engine', () => {
  it('generates 3-option decision card for exhausted auto-repair with recommended action', () => {
    const card = DecisionCardGenerator.createExhaustedRepairCard({
      targetDir: '/test/workspace',
      retriesExhausted: 3,
      tsErrorsCount: 2,
      testFailuresCount: 1,
      lastErrorMessage: 'Cannot find name UserSession'
    })

    expect(card.id).toContain('decision-repair-')
    expect(card.reason).toBe('exhausted_repair')
    expect(card.options).toHaveLength(3)
    expect(card.recommendedOptionId).toBe('revert_and_halt')
    expect(card.allowFreeform).toBe(true)
    expect(card.formattedMarkdown).toContain('Auto-Repair Retries Exhausted')
    expect(card.formattedMarkdown).toContain('[RECOMMENDED ⭐]')
  })

  it('generates 3-option decision card for review impasse', () => {
    const card = DecisionCardGenerator.createReviewImpasseCard({
      blockersCount: 2,
      warningsCount: 1,
      firstBlockerMessage: 'Secret token found in .env.production'
    })

    expect(card.id).toContain('decision-review-')
    expect(card.reason).toBe('review_impasse')
    expect(card.options).toHaveLength(3)
    expect(card.recommendedOptionId).toBe('remedy_blockers')
    expect(card.formattedMarkdown).toContain('Blockers Detected')
  })

  it('generates 3-option decision card for spec drift', () => {
    const card = DecisionCardGenerator.createSpecDriftCard({
      driftedFiles: ['AGENTS.md'],
      topologyDrifted: false
    })

    expect(card.reason).toBe('spec_drift')
    expect(card.options).toHaveLength(3)
    expect(card.recommendedOptionId).toBe('re_ground_and_replan')
    expect(card.formattedMarkdown).toContain('Specification / Architecture Drift Detected')
  })

  it('generates 3-option decision card for destructive action interception', () => {
    const card = DecisionCardGenerator.createDestructiveActionCard({
      actionDescription: 'git reset --hard HEAD~1',
      blockedPaths: ['.env.local']
    })

    expect(card.reason).toBe('destructive_action')
    expect(card.options).toHaveLength(3)
    expect(card.recommendedOptionId).toBe('deny_and_sanitize')
    expect(card.formattedMarkdown).toContain('Irreversible / Destructive Operation Intercepted')
  })

  it('renders summary line and markdown table for decision cards', () => {
    const card = DecisionCardGenerator.createSpecDriftCard({
      driftedFiles: ['AGENTS.md'],
      topologyDrifted: false
    })

    const summary = DecisionCardGenerator.renderSummary(card)
    expect(summary).toContain(card.id)
    expect(summary).toContain('re_ground_and_replan')

    const emptyTable = DecisionCardGenerator.renderMarkdownTable([])
    expect(emptyTable).toBe('No pending decision cards.')

    const table = DecisionCardGenerator.renderMarkdownTable([card])
    expect(table).toContain('| ID | Topic | Reason | Recommended Option |')
    expect(table).toContain(card.id)
    expect(table).toContain('re_ground_and_replan')
  })
})
