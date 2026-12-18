import { afterEach, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  NativeDeliveryError,
  NativeSession,
  formatNativeStatus,
  getHumanCommandHelp,
  isDeliveryRunActive,
  nativeTextAvailable
} from '../src/native.js'
import { activateSession } from './native-fixture.js'

const roots: string[] = []
function setup() {
  const root = fs.mkdtempSync(path.resolve('.cronus-session-'))
  roots.push(root)
  fs.mkdirSync(path.join(root, '.git'))
  fs.mkdirSync(path.join(root, 'src'))
  fs.writeFileSync(path.join(root, 'src/index.ts'), 'export const x = 1')
  fs.writeFileSync(path.join(root, 'SPEC.md'), 'AC: expected output')
  fs.writeFileSync(path.join(root, 'package.json'), '{}')
  fs.writeFileSync(path.join(root, 'cronus.native.json'), JSON.stringify({
    requirements: 'SPEC.md', scope: ['src', 'package.json'], checkInputs: ['package.json'],
    checks: [{ id: 'test', description: 'Check expected output', command: 'node --test' }],
    criteria: [{ id: 'AC', description: 'Expected output', checkIds: ['test'] }]
  }))
  return new NativeSession(root, 'test', 'session')
}
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

it('distinguishes captured native text, including empty text, from placeholder results', () => {
  expect(nativeTextAvailable({ content: [{ type: 'text', text: '' }] })).toBe(true)
  expect(nativeTextAvailable({ output: '' })).toBe(true)
  expect(nativeTextAvailable({ content: [{ type: 'image' }] })).toBe(false)
  expect(nativeTextAvailable({})).toBe(false)
  expect(nativeTextAvailable(undefined)).toBe(false)
})

it('preserves ordinary host tools before explicit activation', () => {
  const session = setup()
  expect(session.before('normal', { kind: 'unknown' })).toBeUndefined()
  expect(() => session.tool('cronus_verify', { expectedRevision: 0 })).toThrow('Human')
  expect(() => session.humanCommand('start L5')).toThrow('L1|L2')
})

it('separates human authorization from model tools across a full observed check', () => {
  const session = setup()
  let state = session.humanCommand('start L1')
  state = activateSession(session)
  state = session.tool('cronus_plan', { expectedRevision: state.revision, content: 'Implement and verify AC' })
  expect(() => session.tool('approve', { expectedRevision: state.revision })).toThrow()
  state = session.humanCommand(`approve ${state.revision}`)
  state = session.tool('cronus_implemented', { expectedRevision: state.revision })
  state = session.tool('cronus_verify', { expectedRevision: state.revision })
  expect(session.before('bash', { kind: 'shell', command: 'node --test', cwd: session.directory })).toBeUndefined()
  state = session.after('bash', { passed: true, output: 'Native test output' })!
  expect(session.after('forged', { passed: true, output: 'PASS' })).toBeUndefined()
  state = session.tool('cronus_finalize', { expectedRevision: state.revision })
  expect(state.success).toBe(true)
})

it('denies overlapping identical native shell invocations without an acquired claim', () => {
  const session = setup()
  session.humanCommand('start L1')
  let state = activateSession(session)
  state = session.tool('cronus_plan', { expectedRevision: state.revision, content: 'Plan' })
  state = session.humanCommand(`approve ${state.revision}`)
  state = session.tool('cronus_implemented', { expectedRevision: state.revision })
  session.tool('cronus_verify', { expectedRevision: state.revision })
  const action = { kind: 'shell' as const, command: 'node --test', cwd: session.directory }
  expect(session.before('first', action)).toBeUndefined()
  expect(session.before('second', action)).toContain('pending')
  state = session.tool('cronus_status', {})
  expect(() => session.tool('cronus_finalize', { expectedRevision: state.revision })).toThrow('settle')
  expect(session.after('second', { passed: true, output: 'unclaimed result' })).toBeUndefined()
  state = session.after('first', { passed: true, output: 'claimed result' })!
  expect(session.tool('cronus_finalize', { expectedRevision: state.revision }).success).toBe(true)
})

it('blocks unsupported tools and preserves cancellation while native work runs', () => {
  const session = setup()
  let state = session.humanCommand('start L1')
  expect(session.before('unknown', { kind: 'unknown' })).toContain('Unclassified')
  state = activateSession(session)
  state = session.tool('cronus_plan', { expectedRevision: state.revision, content: 'Plan' })
  state = session.humanCommand(`approve ${state.revision}`)
  state = session.tool('cronus_implemented', { expectedRevision: state.revision })
  session.tool('cronus_verify', { expectedRevision: state.revision })
  session.before('running', { kind: 'shell', command: 'node --test', cwd: session.directory })
  expect(session.humanCommand('cancel').outcome).toBe('cancelling')
  expect(() => session.shutdown()).toThrow('not settled')
  expect(session.after('running', { passed: true, output: 'Late result' })?.outcome).toBe('cancelled')
  session.shutdown()
  expect(session.active).toBe(false)
})

it('preserves an idle run on reload for explicit resume rather than cancelling it', () => {
  const session = setup()
  session.humanCommand('start L1')
  session.shutdown()
  const reloaded = new NativeSession(session.directory, 'other-host', 'other-session')
  expect(reloaded.humanCommand('resume').activation?.capabilities.find(c => c.name === 'blocking-guard')?.status).toBe('pending')
  expect(reloaded.active).toBe(true)
})

it('supports /cronus help and formatNativeStatus helper', () => {
  const session = setup()
  const helpState = session.humanCommand('help')
  expect(helpState.runId).toBe('cronus-help')
  expect(helpState.next.length).toBeGreaterThan(0)

  const formatted = formatNativeStatus(helpState)
  expect(formatted).toContain('Run ID: cronus-help')
  expect(formatted).toContain('Stage: understand')
  expect(formatted).toContain('Next Actions:')

  // Test aliases
  const aliasHelp = session.humanCommand('h')
  expect(aliasHelp.runId).toBe('cronus-help')

  const started = session.humanCommand('start L1')
  expect(started.summary).toBeDefined()
  expect(started.summary).toContain('understand')

  const aliasStatus = session.humanCommand('s')
  expect(aliasStatus.runId).toBe(started.runId)
})

it('validates human command syntax, revisions, release lifecycle, and helper utilities', () => {
  const session = setup()
  expect(isDeliveryRunActive(session.directory)).toBe(false)
  expect(session.previewHumanCommand('help')).toEqual({ command: 'help' })
  expect(() => session.humanCommand('bogus')).toThrow(NativeDeliveryError)

  const started = session.humanCommand('start L2')
  expect(isDeliveryRunActive(session.directory)).toBe(true)
  expect(session.worktreeRoot).toBe(fs.realpathSync(session.directory))
  expect(() => session.humanCommand('approve abc')).toThrow('exact revision')
  expect(() => session.humanCommand('approve -1')).toThrow('exact revision')
  expect(() => session.humanCommand('review bogus pass 1 notes')).toThrow('Use /cronus review')
  expect(() => session.tool('cronus_plan', { expectedRevision: started.revision, content: 'x', baseline: true }))
    .toThrow('baseline requires cronus_implemented')
  expect(() => session.tool('cronus_status', {})).not.toThrow()

  // Release clears active ownership and marks owner released
  const released = session.humanCommand('release')
  expect(released.runId).toBe(started.runId)
  expect(session.active).toBe(false)
  expect(isDeliveryRunActive(session.directory)).toBe(false)

  expect(getHumanCommandHelp('APPROVE')).toContain('Approve current plan')
  expect(getHumanCommandHelp('unknown-cmd')).toBeUndefined()
})

it('rejects non-independent-context subagent reviews and mutated shell commands in after()', () => {
  const session = setup()
  session.humanCommand('start L2')
  let state = activateSession(session)
  state = session.tool('cronus_plan', { expectedRevision: state.revision, content: 'Implement and verify AC' })
  state = session.humanCommand(`approve ${state.revision}`)
  state = session.tool('cronus_implemented', { expectedRevision: state.revision })
  state = session.tool('cronus_verify', { expectedRevision: state.revision })

  expect(session.before('mutated', { kind: 'shell', command: 'node --test', cwd: session.directory })).toBeUndefined()
  const afterMutated = session.after('mutated', {
    passed: true,
    output: 'ok',
    observedCommand: 'echo forged'
  })!
  expect(afterMutated.checks[0]?.status).toBe('failed')

  // Retry check cleanly and verify review bridge provenance enforcement + human review flags
  state = session.tool('cronus_verify', { expectedRevision: afterMutated.revision })
  expect(session.before('clean', { kind: 'shell', command: 'node --test', cwd: session.directory })).toBeUndefined()
  state = session.after('clean', { passed: true, output: 'ok' })!
  const formatted = formatNativeStatus(state)
  expect(formatted).toContain('Checks: 1/1 passed [██████████] 100%')
  expect(formatted).toContain('Criteria: 1/1 passed')

  expect(() => session.recordSubagentReviews([{
    dimension: 'requirement',
    passed: true,
    notes: 'Spoofed human provenance',
    reviewer: 'agent',
    provenance: 'human',
    inputDigest: state.inputDigest!
  }], state.revision)).toThrow('independent-context')

  const reviewed = session.humanCommand(
    `review requirement pass ${state.revision} --reviewer lead-reviewer Checked AC1`
  )
  expect(reviewed.next.some(line => line.includes('review requirement'))).toBe(false)
  const allReviewed = session.recordSubagentReviews([
    {
      dimension: 'correctness',
      passed: true,
      notes: 'Verified edge cases',
      reviewer: 'subagent-correctness',
      provenance: 'independent-context',
      inputDigest: reviewed.inputDigest!
    },
    {
      dimension: 'security',
      passed: true,
      notes: 'Verified boundaries',
      reviewer: 'subagent-security',
      provenance: 'independent-context',
      inputDigest: reviewed.inputDigest!
    }
  ], reviewed.revision)
  const finalized = session.tool('cronus_finalize', { expectedRevision: allReviewed.revision })
  expect(finalized.success).toBe(true)
  expect(finalized.achieved).toBe('review_completed')
})

