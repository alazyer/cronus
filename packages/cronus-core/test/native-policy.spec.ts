import { afterEach, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { NativeDelivery, NativeDeliveryError, parseNativePolicy, parseNativeStartPolicy } from '../src/native.js'
import type { NativePolicy } from '../src/native.js'
import { setupValidate } from '../src/setup-command.js'
import { activateDelivery } from './native-fixture.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

function makePolicy(overrides: Partial<NativePolicy> = {}): NativePolicy {
  return {
    requirements: './SPEC.md',
    scope: ['./src'],
    checkInputs: ['./package.json'],
    checks: [{ id: 'value', description: 'Expected value', command: 'node --test' }],
    criteria: [{ id: 'AC1', description: 'Expected value', checkIds: ['value'] }],
    ...overrides
  }
}

function fixture(overrides: Partial<NativePolicy> = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.resolve('.cronus-native-policy-')))
  roots.push(root)
  fs.mkdirSync(path.join(root, '.git'))
  fs.mkdirSync(path.join(root, 'src'))
  fs.writeFileSync(path.join(root, 'src/value.ts'), 'export const value = 1')
  fs.writeFileSync(path.join(root, 'SPEC.md'), 'Return expected value')
  fs.writeFileSync(path.join(root, 'package.json'), '{}')
  const policy = makePolicy(overrides)
  fs.writeFileSync(path.join(root, 'cronus.native.json'), JSON.stringify(policy))
  const delivery = new NativeDelivery(root)
  const start = (level: 'L1' | 'L2' = 'L1') => delivery.start({
    level, policy, policyPath: './cronus.native.json', host: 'fixture', sessionId: 'policy'
  })
  return { root, policy, delivery, start }
}

it('parses minimal enforcement fields and validates them via setupValidate', () => {
  const parsed = parseNativePolicy({
    ...makePolicy(),
    readOnly: true,
    requiredPlanSections: ['Root Cause', 'Verification Plan'],
    maxVerifyFailures: 3
  })
  expect(parsed).toMatchObject({
    readOnly: true,
    requiredPlanSections: ['Root Cause', 'Verification Plan'],
    maxVerifyFailures: 3
  })

  const f = fixture({
    readOnly: true,
    requiredPlanSections: ['Root Cause', 'Verification Plan'],
    maxVerifyFailures: 3
  })
  expect(setupValidate({ root: f.root })).toMatchObject({
    ok: true,
    files: [{ file: 'cronus.native.json', status: 'valid' }]
  })
})

it('rejects invalid enforcement values and removed playbook fields/envelopes', () => {
  expect(() => parseNativePolicy({ ...makePolicy(), readOnly: 'yes' })).toThrow('readOnly')
  expect(() => parseNativePolicy({ ...makePolicy(), requiredPlanSections: [] })).toThrow('requiredPlanSections')
  expect(() => parseNativePolicy({ ...makePolicy(), requiredPlanSections: ['Plan', 'plan'] })).toThrow('duplicate')
  expect(() => parseNativePolicy({ ...makePolicy(), maxVerifyFailures: 0 })).toThrow('maxVerifyFailures')
  expect(() => parseNativePolicy({ ...makePolicy(), maxVerifyFailures: 51 })).toThrow('maxVerifyFailures')
  expect(() => parseNativePolicy({ ...makePolicy(), maxVerifyFailures: 1.5 })).toThrow('maxVerifyFailures')
  expect(() => parseNativePolicy({ ...makePolicy(), playbook: { id: 'bug-fix' } })).toThrow('playbook')
  expect(() => parseNativeStartPolicy({ schemaVersion: 2, policy: makePolicy(), playbook: { id: 'bug-fix' } })).toThrow('Invalid')
})

it('blocks native file writes on readOnly runs while permitting reads and approved checks', () => {
  const f = fixture({ readOnly: true })
  f.start()
  activateDelivery(f.delivery)
  let status = f.delivery.advance({ kind: 'plan', content: 'Inspect src/value.ts without edits.', operationId: 'plan', expectedRevision: f.delivery.status().revision })
  status = f.delivery.approvePlan(status.revision)
  expect(f.delivery.guard({ kind: 'read', paths: [path.join(f.root, 'src/value.ts')] })).toBeUndefined()
  expect(f.delivery.guard({ kind: 'write', paths: [path.join(f.root, 'src/value.ts')] })).toContain('read-only')
  status = f.delivery.advance({ kind: 'implementation-complete', operationId: 'impl', expectedRevision: status.revision })
  status = f.delivery.verify('verify', status.revision)
  expect(f.delivery.guard({ kind: 'shell', command: 'node --test', cwd: f.root })).toBeUndefined()
  expect(f.delivery.claimCheck('c1', 'node --test', f.root)).toBe(true)
  status = f.delivery.observeCheck({ invocationId: 'c1', command: 'node --test', cwd: f.root, passed: true, output: 'ok' })
  status = f.delivery.advance({ kind: 'finalize', operationId: 'fin', expectedRevision: status.revision })
  expect(status.success).toBe(true)
})

it('enforces requiredPlanSections with PLAN_INCOMPLETE naming missing or empty sections', () => {
  const f = fixture({ requiredPlanSections: ['Root Cause', 'Fix Plan', 'Verification Plan'] })
  f.start()
  activateDelivery(f.delivery)
  const rev = f.delivery.status().revision
  let thrown: unknown
  try {
    f.delivery.advance({
      kind: 'plan',
      content: '## Root Cause\nConstant was 1.\n```\n## Verification Plan\nInside fence\n```\n## Fix Plan\n   \n',
      operationId: 'plan-bad',
      expectedRevision: rev
    })
  } catch (error) {
    thrown = error
  }
  expect(thrown).toBeInstanceOf(NativeDeliveryError)
  expect(thrown).toMatchObject({ code: 'PLAN_INCOMPLETE' })
  expect((thrown as Error).message).toContain('## Fix Plan')
  expect((thrown as Error).message).toContain('## Verification Plan')

  const valid = f.delivery.advance({
    kind: 'plan',
    content: '## Root Cause\nConstant was 1.\n## Fix Plan\nSet constant to 2.\n## Verification Plan\nRun node --test.',
    operationId: 'plan-good',
    expectedRevision: rev
  })
  expect(valid.stage).toBe('plan')
  expect(valid.plan?.approved).toBe(false)
})

it('counts consecutive failed verify waves and halts back to plan when maxVerifyFailures is reached', () => {
  const f = fixture({
    maxVerifyFailures: 2,
    checks: [
      { id: 'c1', description: 'Check 1', command: 'node --test c1' },
      { id: 'c2', description: 'Check 2', command: 'node --test c2' }
    ],
    criteria: [{ id: 'AC1', description: 'Both pass', checkIds: ['c1', 'c2'] }]
  })
  f.start()
  activateDelivery(f.delivery)
  let status = f.delivery.advance({ kind: 'plan', content: 'Fix both checks', operationId: 'p1', expectedRevision: f.delivery.status().revision })
  status = f.delivery.approvePlan(status.revision)
  status = f.delivery.advance({ kind: 'implementation-complete', operationId: 'i1', expectedRevision: status.revision })

  // Wave 1: both checks fail, counts as 1 failed wave (not 2)
  status = f.delivery.verify('v1', status.revision)
  expect(f.delivery.claimCheck('w1-c1', 'node --test c1', f.root)).toBe(true)
  status = f.delivery.observeCheck({ invocationId: 'w1-c1', command: 'node --test c1', cwd: f.root, passed: false, output: 'fail 1' })
  expect(status.stage).toBe('verify')
  expect(status.outcome).toBe('failed')

  // Wave 2: hits maxVerifyFailures=2 and returns to plan + blocked
  status = f.delivery.verify('v2', status.revision)
  expect(f.delivery.claimCheck('w2-c1', 'node --test c1', f.root)).toBe(true)
  status = f.delivery.observeCheck({ invocationId: 'w2-c1', command: 'node --test c1', cwd: f.root, passed: false, output: 'fail 2' })
  expect(status.stage).toBe('plan')
  expect(status.outcome).toBe('blocked')
  expect(status.plan).toBeUndefined()
  expect(status.blocker).toContain('2 consecutive failed verification waves')
})

it('supports baseline capture before edits without prose playbooks', () => {
  const f = fixture()
  f.start()
  activateDelivery(f.delivery)
  let status = f.delivery.advance({ kind: 'plan', content: 'Measure before optimizing', operationId: 'p1', expectedRevision: f.delivery.status().revision })
  status = f.delivery.approvePlan(status.revision)
  status = f.delivery.advance({ kind: 'implementation-complete', baseline: true, operationId: 'b1', expectedRevision: status.revision })
  status = f.delivery.verify('vb1', status.revision)
  expect(f.delivery.claimCheck('b-c1', 'node --test', f.root)).toBe(true)
  status = f.delivery.observeCheck({ invocationId: 'b-c1', command: 'node --test', cwd: f.root, passed: false, output: 'metric=100ms' })
  expect(status.stage).toBe('implement')
  expect(status.baseline?.checks[0]).toMatchObject({ status: 'failed', output: 'metric=100ms' })
  fs.writeFileSync(path.join(f.root, 'src/value.ts'), 'export const value = 2')
  status = f.delivery.advance({ kind: 'implementation-complete', operationId: 'i1', expectedRevision: status.revision })
  status = f.delivery.verify('v1', status.revision)
  expect(f.delivery.claimCheck('f-c1', 'node --test', f.root)).toBe(true)
  status = f.delivery.observeCheck({ invocationId: 'f-c1', command: 'node --test', cwd: f.root, passed: true, output: 'metric=10ms' })
  status = f.delivery.advance({ kind: 'finalize', operationId: 'fin', expectedRevision: status.revision })
  expect(status.success).toBe(true)
})
