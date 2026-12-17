import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { NativeDelivery, parseNativePolicy } from '../src/native.js'
import { activateDelivery } from './native-fixture.js'
import type { NativePolicy, NativeRunState } from '../src/native.js'

const directories: string[] = []

function worktree() {
  const root = fs.mkdtempSync(path.resolve('.cronus-autonomous-'))
  directories.push(root)
  fs.mkdirSync(path.join(root, '.git'))
  fs.mkdirSync(path.join(root, 'src'))
  fs.writeFileSync(path.join(root, 'src/index.ts'), 'export const value = 1\n')
  fs.writeFileSync(path.join(root, 'SPEC.md'), 'AC1: returns the expected value\n')
  fs.writeFileSync(path.join(root, 'package.json'), '{}\n')
  return root
}

function fixture(level: 'L1' | 'L2' = 'L1') {
  const root = worktree()
  const policy: NativePolicy = {
    requirements: 'SPEC.md', scope: ['src', 'package.json'], checkInputs: ['package.json'],
    checks: [{ id: 'test', description: 'Verifies AC1 expected value', command: 'node --test' }],
    criteria: [{ id: 'AC1', description: 'Expected value is returned', checkIds: ['test'] }],
    delivery: { mode: 'autonomous' }
  }
  const delivery = new NativeDelivery(root)
  let state = delivery.start({ level, policy, host: 'fixture', sessionId: 'session' })
  state = activateDelivery(delivery)
  return { root, policy, delivery, state }
}

function persistedState(root: string, runId: string): NativeRunState {
  return JSON.parse(fs.readFileSync(path.join(root, '.cronus-evidence/runs', runId, 'state.json'), 'utf8')) as NativeRunState
}

afterEach(() => {
  for (const root of directories.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

describe('autonomous native delivery policy', () => {
  it('parses the delivery mode and rejects unknown values', () => {
    const base = {
      requirements: 'SPEC.md', scope: ['src'], checkInputs: ['package.json'],
      checks: [{ id: 'test', description: 'AC1', command: 'node --test' }],
      criteria: [{ id: 'AC1', description: 'Expected value', checkIds: ['test'] }]
    }
    expect(parseNativePolicy({ ...base, delivery: { mode: 'autonomous' } }).delivery).toEqual({ mode: 'autonomous' })
    expect(parseNativePolicy({ ...base, delivery: { mode: 'gated' } }).delivery).toEqual({ mode: 'gated' })
    expect(parseNativePolicy(base).delivery).toBeUndefined()
    expect(() => parseNativePolicy({ ...base, delivery: { mode: 'unchecked' } })).toThrow('mode gated or autonomous')
    expect(() => parseNativePolicy({ ...base, delivery: { mode: 'autonomous', extra: true } })).toThrow('mode gated or autonomous')
  })

  it('self-approves plan submission with a recorded agent decision on L1', () => {
    const f = fixture()
    const status = f.delivery.advance({ kind: 'plan', content: 'Implement AC1 and test it', operationId: 'plan', expectedRevision: f.state.revision })
    expect(status.plan?.approved).toBe(true)
    expect(status.stage).toBe('implement')
    expect(status.outcome).toBe('active')
    expect(status.blocker).toBeUndefined()
    const state = persistedState(f.root, status.runId)
    const decision = state.decisions.find(d => d.kind === 'approve-plan')
    expect(decision?.actor).toBe('agent:fixture:session')
  })

  it('completes an L1 run without any human approval step', () => {
    const f = fixture()
    let status = f.delivery.advance({ kind: 'plan', content: 'Implement AC1 and test it', operationId: 'plan', expectedRevision: f.state.revision })
    status = f.delivery.advance({ kind: 'implementation-complete', operationId: 'implemented', expectedRevision: status.revision })
    status = f.delivery.verify('verify', status.revision)
    expect(f.delivery.claimCheck('call', 'node --test', f.root)).toBe(true)
    status = f.delivery.observeCheck({ invocationId: 'call', command: 'node --test', cwd: f.root, passed: true, output: 'real native result' })
    status = f.delivery.advance({ kind: 'finalize', operationId: 'final', expectedRevision: status.revision })
    expect(status.success).toBe(true)
    expect(status.achieved).toBe('local_verified')
    const state = persistedState(f.root, status.runId)
    expect(state.decisions.filter(d => d.kind === 'approve-plan' || d.kind === 'approve-checks').map(d => d.actor))
      .toEqual(['agent:fixture:session'])
  })

  it('re-approves changed check inputs on the next verify as an agent decision', () => {
    const f = fixture()
    let status = f.delivery.advance({ kind: 'plan', content: 'Implement AC1 and test it', operationId: 'plan', expectedRevision: f.state.revision })
    status = f.delivery.advance({ kind: 'implementation-complete', operationId: 'implemented', expectedRevision: status.revision })
    status = f.delivery.verify('verify-1', status.revision)
    fs.writeFileSync(path.join(f.root, 'package.json'), '{"changed":true}\n')
    status = f.delivery.verify('verify-2', status.revision)
    expect(status.checks.map(c => c.status)).toEqual(['pending'])
    const state = persistedState(f.root, status.runId)
    const decision = state.decisions.find(d => d.kind === 'approve-checks' && d.actor.startsWith('agent:'))
    expect(decision).toBeDefined()
  })

  it('keeps changed check inputs denied while a check is running', () => {
    const f = fixture()
    let status = f.delivery.advance({ kind: 'plan', content: 'Implement AC1 and test it', operationId: 'plan', expectedRevision: f.state.revision })
    status = f.delivery.advance({ kind: 'implementation-complete', operationId: 'implemented', expectedRevision: status.revision })
    status = f.delivery.verify('verify', status.revision)
    expect(f.delivery.claimCheck('running', 'node --test', f.root)).toBe(true)
    fs.writeFileSync(path.join(f.root, 'package.json'), '{"changed":true}\n')
    expect(() => f.delivery.claimCheck('next', 'node --test', f.root)).toThrow('running')
  })

  it('completes L2 with independent-bridge reviews instead of human review commands', () => {
    const f = fixture('L2')
    let status = f.delivery.advance({ kind: 'plan', content: 'Implement AC1 and test it', operationId: 'plan', expectedRevision: f.state.revision })
    status = f.delivery.advance({ kind: 'implementation-complete', operationId: 'implemented', expectedRevision: status.revision })
    status = f.delivery.verify('verify', status.revision)
    expect(f.delivery.claimCheck('call', 'node --test', f.root)).toBe(true)
    status = f.delivery.observeCheck({ invocationId: 'call', command: 'node --test', cwd: f.root, passed: true, output: 'real native result' })
    expect(status.stage).toBe('review')
    expect(status.next.some(hint => hint.includes('independent review bridge'))).toBe(true)
    status = f.delivery.recordReviews((['requirement', 'correctness', 'security'] as const).map(dimension => ({
      dimension, passed: true, notes: `Independent ${dimension} review`,
      reviewer: 'reviewer-agent', provenance: 'independent-context' as const,
      inputDigest: status.inputDigest!
    })), status.revision)
    status = f.delivery.advance({ kind: 'finalize', operationId: 'final', expectedRevision: status.revision })
    expect(status.success).toBe(true)
    expect(status.achieved).toBe('review_completed')
  })

  it('auto-reconciles uncertain prior execution without a human command', () => {
    const f = fixture()
    let status = f.delivery.advance({ kind: 'plan', content: 'Implement AC1 and test it', operationId: 'plan', expectedRevision: f.state.revision })
    status = f.delivery.advance({ kind: 'implementation-complete', operationId: 'implemented', expectedRevision: status.revision })
    status = f.delivery.verify('verify', status.revision)
    f.delivery.claimCheck('interrupted', 'node --test', f.root)
    const ownerPath = path.join(f.root, '.cronus-evidence/control/writer/owner.json')
    const owner = JSON.parse(fs.readFileSync(ownerPath, 'utf8')) as { released: boolean }
    owner.released = true
    fs.writeFileSync(ownerPath, JSON.stringify(owner))
    const restarted = new NativeDelivery(f.root)
    status = restarted.resume(restarted.status().revision)
    expect(status.recoveryPending ?? true).toBe(true)
    expect(() => restarted.advance({ kind: 'finalize', operationId: 'blocked', expectedRevision: status.revision })).toThrow('activation')
    status = activateDelivery(restarted)
    const state = persistedState(f.root, status.runId)
    expect(state.recoveryPending).toBe(false)
    const decision = state.decisions.find(d => d.kind === 'reconcile-stopped-work-and-side-effects')
    expect(decision?.actor).toBe('agent:fixture:session')
    status = restarted.advance({ kind: 'plan', content: 'Implement AC1 and test it', operationId: 'plan-2', expectedRevision: restarted.status().revision })
    expect(status.stage).toBe('implement')
  })

  it('keeps gated behavior unchanged by default', () => {
    const root = worktree()
    const policy: NativePolicy = {
      requirements: 'SPEC.md', scope: ['src', 'package.json'], checkInputs: ['package.json'],
      checks: [{ id: 'test', description: 'Verifies AC1 expected value', command: 'node --test' }],
      criteria: [{ id: 'AC1', description: 'Expected value is returned', checkIds: ['test'] }]
    }
    const delivery = new NativeDelivery(root)
    let state = delivery.start({ level: 'L1', policy, host: 'fixture', sessionId: 'session' })
    state = activateDelivery(delivery)
    state = delivery.advance({ kind: 'plan', content: 'Implement AC1 and test it', operationId: 'plan', expectedRevision: state.revision })
    expect(state.stage).toBe('plan')
    expect(state.outcome).toBe('blocked')
    expect(state.blocker).toContain('Human approval')
    state = delivery.approvePlan(state.revision)
    state = delivery.advance({ kind: 'implementation-complete', operationId: 'implemented', expectedRevision: state.revision })
    state = delivery.verify('verify-1', state.revision)
    fs.writeFileSync(path.join(root, 'package.json'), '{"changed":true}\n')
    expect(() => delivery.verify('verify-2', state.revision)).toThrow('approve-checks')
  })
})
