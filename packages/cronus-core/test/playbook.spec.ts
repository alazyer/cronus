import { afterEach, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  BUILTIN_PLAYBOOK_IDS, PlaybookError, checkPlanSections, formatPlaybookContext,
  listBuiltinPlaybooks, parsePlaybookSelection, projectPlaybookView,
  resolvePlaybook, validatePlaybookSnapshot
} from '../src/playbook.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

function worktree(): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-playbook-')))
  roots.push(root)
  return root
}

const sampleCustomCatalog = {
  schemaVersion: 1,
  playbooks: {
    'db-migration': {
      title: 'Database Migration',
      summary: 'Reversible schema migration with backup and rollback checks.',
      minLevel: 'L2',
      requiredPlanSections: ['Migration Steps', 'Rollback Plan', 'Verification Plan'],
      maxConsecutiveVerifyFailures: 2,
      stages: {
        understand: ['Inspect current schema and active readers.'],
        plan: ['Document forward and reverse DDL steps.'],
        implement: ['Keep migration idempotent and additive first.'],
        verify: ['Run migration check against disposable test fixture.'],
        review: ['Audit lock duration and rollback safety.'],
        finalize: ['Summarize migration safety proof.']
      },
      stopRules: ['Halt after 2 consecutive failed verify waves.'],
      reviewFocus: ['Zero-downtime expand/contract compatibility.']
    }
  }
}

it('ships 4 deeply frozen built-in playbooks resolvable with zero catalog file', () => {
  const builtins = listBuiltinPlaybooks()
  expect(builtins.map(p => p.id)).toEqual([...BUILTIN_PLAYBOOK_IDS])
  const root = worktree()
  expect(resolvePlaybook(root, undefined)).toBeUndefined()
  for (const id of BUILTIN_PLAYBOOK_IDS) {
    const resolved = resolvePlaybook(root, { id })!
    expect(resolved.source).toBe('builtin')
    expect(resolved.catalogPath).toBeUndefined()
    expect(resolved.catalogSha256).toBeUndefined()
    expect(resolved.digest).toMatch(/^[a-f0-9]{64}$/)
    expect(Object.isFrozen(resolved)).toBe(true)
    expect(Object.isFrozen(resolved.stages)).toBe(true)
    expect(Object.isFrozen(resolved.requiredPlanSections)).toBe(true)
    expect(validatePlaybookSnapshot(resolved)).toEqual(resolved)
  }
  expect(resolvePlaybook(root, { id: 'risky-change' })!.minLevel).toBe('L2')
  expect(resolvePlaybook(root, { id: 'bug-fix' })!.maxConsecutiveVerifyFailures).toBe(3)
})

it('resolves valid project playbooks from cronus.playbooks.json and rejects shadowing built-ins', () => {
  const root = worktree()
  fs.writeFileSync(path.join(root, 'cronus.playbooks.json'), JSON.stringify(sampleCustomCatalog))
  const resolved = resolvePlaybook(root, { id: 'db-migration' })!
  expect(resolved).toMatchObject({
    id: 'db-migration',
    source: 'project',
    minLevel: 'L2',
    catalogPath: 'cronus.playbooks.json',
    maxConsecutiveVerifyFailures: 2
  })
  expect(resolved.catalogSha256).toMatch(/^[a-f0-9]{64}$/)
  expect(validatePlaybookSnapshot(resolved)).toEqual(resolved)

  // Shadowing a built-in ID must fail closed for both custom and built-in selection.
  fs.writeFileSync(path.join(root, 'cronus.playbooks.json'), JSON.stringify({
    schemaVersion: 1,
    playbooks: { 'bug-fix': sampleCustomCatalog.playbooks['db-migration'] }
  }))
  expect(() => resolvePlaybook(root, { id: 'bug-fix' })).toThrow(PlaybookError)
  expect(() => resolvePlaybook(root, { id: 'db-migration' })).toThrow(PlaybookError)
})

it('rejects symlink, oversized, malformed, secret-bearing, and invalid project catalogs', () => {
  const root = worktree()
  expect(() => parsePlaybookSelection({ id: '../evil' })).toThrow(PlaybookError)
  expect(() => parsePlaybookSelection({ id: 'bug-fix', extra: true })).toThrow(PlaybookError)

  // Missing catalog for custom id
  expect(() => resolvePlaybook(root, { id: 'db-migration' })).toThrow(PlaybookError)

  // Symlinked catalog
  fs.writeFileSync(path.join(root, 'other.json'), JSON.stringify(sampleCustomCatalog))
  fs.symlinkSync('other.json', path.join(root, 'cronus.playbooks.json'))
  expect(() => resolvePlaybook(root, { id: 'db-migration' })).toThrow(PlaybookError)
  fs.unlinkSync(path.join(root, 'cronus.playbooks.json'))

  // Oversized catalog (>64 KiB)
  fs.writeFileSync(path.join(root, 'cronus.playbooks.json'), ' '.repeat(65 * 1024))
  expect(() => resolvePlaybook(root, { id: 'db-migration' })).toThrow(PlaybookError)

  // Secret-like text inside catalog
  const secretToken = ['ghp', 'a'.repeat(36)].join('_')
  const withSecret = structuredClone(sampleCustomCatalog)
  withSecret.playbooks['db-migration'].stopRules = [`Use token ${secretToken}`]
  fs.writeFileSync(path.join(root, 'cronus.playbooks.json'), JSON.stringify(withSecret))
  expect(() => resolvePlaybook(root, { id: 'db-migration' })).toThrow(PlaybookError)

  // Invalid maxConsecutiveVerifyFailures
  const badStreak = structuredClone(sampleCustomCatalog)
  badStreak.playbooks['db-migration'].maxConsecutiveVerifyFailures = 99
  fs.writeFileSync(path.join(root, 'cronus.playbooks.json'), JSON.stringify(badStreak))
  expect(() => resolvePlaybook(root, { id: 'db-migration' })).toThrow(PlaybookError)
})

it('rejects tampered saved playbook snapshots', () => {
  const root = worktree()
  const bugFix = resolvePlaybook(root, { id: 'bug-fix' })!
  expect(() => validatePlaybookSnapshot({ ...bugFix, title: 'Tampered' })).toThrow(PlaybookError)
  expect(() => validatePlaybookSnapshot({ ...bugFix, catalogPath: 'cronus.playbooks.json' })).toThrow(PlaybookError)
})

it('checks required Markdown plan sections while ignoring fenced code blocks and empty headings', () => {
  const required = ['Reproduction', 'Root Cause', 'Fix Plan', 'Verification Plan']
  const complete = [
    '## Reproduction',
    'Calling parse() on empty input throws.',
    '',
    '###   root   cause ',
    'Missing guard before split.',
    '',
    '## Fix Plan ##',
    'Return empty list when input is blank.',
    '',
    '## Verification Plan',
    'Run unit test for blank input.'
  ].join('\n')
  expect(checkPlanSections(complete, required)).toEqual([])

  const emptyAndFenced = [
    '## Reproduction',
    '',
    '## Root Cause',
    '```md',
    '## Fix Plan',
    'Fake content inside fence',
    '```',
    'Real root cause text.',
    '## Verification Plan'
  ].join('\n')
  expect(checkPlanSections(emptyAndFenced, required)).toEqual([
    'Reproduction', 'Fix Plan', 'Verification Plan'
  ])
})

it('projects compact stage-scoped playbook view and formats human summary', () => {
  const bugFix = listBuiltinPlaybooks().find(p => p.id === 'bug-fix')!
  const planView = projectPlaybookView(bugFix, 'plan', 1)
  expect(planView.activeStage).toBe('plan')
  expect(planView.reviewFocus).toBeUndefined()
  expect(planView.consecutiveVerifyFailures).toBe(1)
  const reviewView = projectPlaybookView(bugFix, 'review', 0)
  expect(reviewView.reviewFocus).toEqual(bugFix.reviewFocus)
  const formatted = formatPlaybookContext(reviewView)
  expect(formatted).toContain('Playbook: bug-fix')
  expect(formatted).toContain('Review Focus:')
})
