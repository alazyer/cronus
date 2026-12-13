import { afterEach, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  KnowledgeStore, NativeDelivery, NativeDeliveryError, NativeSession,
  formatNativeStatus, parseNativePolicy, parseNativeStartPolicy,
  previewNativeStart, readNativePolicy
} from '../src/native.js'
import type { NativeLevel, NativePolicy, NativeReview, NativeRunState, ReviewDimension } from '../src/native.js'
import { activateDelivery, activateSession, enablePlaybook } from './native-fixture.js'
import { digest } from '../src/native/storage.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

const VALID_BUG_FIX_PLAN = [
  '## Reproduction',
  'src/value.ts returns 1 instead of 2.',
  '## Root Cause',
  'Constant value was initialized to 1.',
  '## Fix Plan',
  'Update src/value.ts to export 2.',
  '## Verification Plan',
  'Run declared value check.'
].join('\n')

const VALID_RISKY_PLAN = [
  '## Blast Radius',
  'Only src/value.ts export is affected.',
  '## Rollback Plan',
  'Revert src/value.ts to previous constant.',
  '## Security & Data Impact',
  'No schema or privilege changes.',
  '## Verification Plan',
  'Run declared value check and L2 reviews.'
].join('\n')

function fixture(options: {
  playbookId?: string
  withTaste?: boolean
  level?: NativeLevel
  twoChecks?: boolean
} = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.resolve('.cronus-native-playbook-')))
  roots.push(root)
  fs.mkdirSync(path.join(root, '.git'))
  fs.mkdirSync(path.join(root, 'src'))
  fs.writeFileSync(path.join(root, 'src/value.ts'), 'export const value = 1')
  fs.writeFileSync(path.join(root, 'SPEC.md'), 'Return expected value')
  fs.writeFileSync(path.join(root, 'package.json'), '{}')
  const checks = options.twoChecks
    ? [
        { id: 'c1', description: 'Check 1', command: 'node --test c1' },
        { id: 'c2', description: 'Check 2', command: 'node --test c2' }
      ]
    : [{ id: 'value', description: 'Expected value', command: 'node --test' }]
  const policy: NativePolicy = {
    requirements: './SPEC.md',
    scope: ['./src'],
    checkInputs: ['./package.json'],
    knowledge: { mode: 'suggest' },
    checks,
    criteria: [{ id: 'AC1', description: 'Expected value', checkIds: checks.map(c => c.id) }]
  }
  fs.writeFileSync(path.join(root, 'cronus.native.json'), JSON.stringify(policy))
  if (options.playbookId) {
    enablePlaybook(root, options.playbookId, { withTaste: options.withTaste })
  }
  const delivery = new NativeDelivery(root)
  const level = options.level ?? 'L1'
  const start = (overrideLevel: NativeLevel = level) => delivery.start({
    level: overrideLevel,
    policy: readNativePolicy(root),
    policyPath: './cronus.native.json',
    host: 'fixture',
    sessionId: 'playbook'
  })
  const savedPath = () => path.join(root, '.cronus-evidence/runs', delivery.status().runId, 'state.json')
  const read = (): NativeRunState => JSON.parse(fs.readFileSync(savedPath(), 'utf8')) as NativeRunState
  const edit = (change: (state: NativeRunState) => void) => {
    const filename = savedPath()
    const state = read()
    change(state)
    fs.writeFileSync(filename, JSON.stringify(state))
  }
  const submitPlan = (content: string, operationId = 'plan') => {
    const status = delivery.status()
    return delivery.advance({
      kind: 'plan', content, advisoryNotes: 'Minimal change within scope.',
      operationId, expectedRevision: status.revision
    })
  }
  return { root, policy, delivery, start, read, edit, submitPlan }
}

it('validates schemaVersion 2 policy envelopes and freezes schemaVersion 4 state without changing inputDigest', () => {
  const plain = fixture()
  const withPlaybook = fixture({ playbookId: 'bug-fix', withTaste: true })

  expect(() => parseNativePolicy({ ...plain.policy, playbook: { id: 'bug-fix' } })).toThrow('envelope')
  expect(() => parseNativeStartPolicy({ schemaVersion: 1, policy: plain.policy, playbook: { id: 'bug-fix' } })).toThrow('Invalid')
  expect(() => parseNativeStartPolicy({ schemaVersion: 2, policy: plain.policy })).toThrow('Invalid')
  expect(() => parseNativeStartPolicy({ schemaVersion: 2, policy: plain.policy, playbook: { id: 'bug-fix' }, extra: 1 })).toThrow('Invalid')

  const plainStatus = plain.start()
  const preview = previewNativeStart(withPlaybook.root)
  expect(preview.playbook?.id).toBe('bug-fix')
  expect(preview.taste?.profileId).toBe('minimal-change')
  expect(preview.inputDigest).toBe(plainStatus.inputDigest)

  const status = withPlaybook.start()
  expect(status.inputDigest).toBe(plainStatus.inputDigest)
  expect(status.playbook).toMatchObject({
    id: 'bug-fix', source: 'builtin', activeStage: 'understand', consecutiveVerifyFailures: 0
  })
  expect(status.taste?.profileId).toBe('minimal-change')
  expect(formatNativeStatus(status)).toContain('Playbook: bug-fix')

  const saved = withPlaybook.read()
  expect(saved.schemaVersion).toBe(4)
  expect(saved.playbook?.digest).toBe(preview.playbook?.digest)
  expect(saved.decisions[0]).toMatchObject({
    playbookDigest: preview.playbook!.digest,
    tasteDigest: preview.taste!.digest,
    subjectDigest: digest(JSON.stringify({
      policy: saved.policy,
      tasteDigest: preview.taste!.digest,
      playbookDigest: preview.playbook!.digest
    }))
  })
})

it('enforces playbook minLevel before creating evidence or acquiring ownership', () => {
  const f = fixture({ playbookId: 'risky-change', level: 'L1' })
  let thrown: unknown
  try {
    f.start('L1')
  } catch (error) {
    thrown = error
  }
  expect(thrown).toBeInstanceOf(NativeDeliveryError)
  expect(thrown).toMatchObject({ code: 'PLAYBOOK_LEVEL_REQUIRED' })
  expect(fs.existsSync(path.join(f.root, '.cronus-evidence'))).toBe(false)

  const l2Status = f.start('L2')
  expect(l2Status.level).toBe('L2')
  expect(l2Status.playbook?.id).toBe('risky-change')
})

it('enforces requiredPlanSections with PLAN_INCOMPLETE and names missing sections', () => {
  const f = fixture({ playbookId: 'bug-fix' })
  f.start()
  const ready = activateDelivery(f.delivery)
  expect(ready.next.join(' ')).toContain('## Reproduction')

  let thrown: unknown
  try {
    f.delivery.advance({
      kind: 'plan',
      content: '## Reproduction\nReproduced bug.\n## Fix Plan\n',
      operationId: 'bad-plan',
      expectedRevision: ready.revision
    })
  } catch (error) {
    thrown = error
  }
  expect(thrown).toBeInstanceOf(NativeDeliveryError)
  expect(thrown).toMatchObject({ code: 'PLAN_INCOMPLETE' })
  expect(String(thrown)).toContain('## Root Cause')
  expect(String(thrown)).toContain('## Fix Plan')
  expect(String(thrown)).toContain('## Verification Plan')

  const planned = f.submitPlan(VALID_BUG_FIX_PLAN)
  expect(planned.stage).toBe('plan')
  expect(planned.plan?.playbookDigest).toBe(planned.playbook!.digest)
})

it('uses the built-in performance playbook with the demo catalog', () => {
  const f = fixture({ playbookId: 'performance-investigation' })
  fs.copyFileSync(
    fileURLToPath(new URL('../../../examples/playbook-demo/cronus.playbooks.json', import.meta.url)),
    path.join(f.root, 'cronus.playbooks.json')
  )
  expect(previewNativeStart(f.root).playbook).toMatchObject({
    id: 'performance-investigation', source: 'builtin', minLevel: 'L1'
  })
  f.start()
  activateDelivery(f.delivery)
  expect(() => f.submitPlan('## Workload & Metric\nBaseline supplied.')).toThrow('## Evidence & Hypothesis')
})

it.each([
  'performance-investigation', 'runtime-trace-forensics', 'read-only-investigation',
  'prototype-comparison', 'agent-skill-evaluation', 'metric-improvement'
])('starts and enforces the %s built-in playbook', id => {
  const f = fixture({ playbookId: id })
  const initial = f.start()
  expect(initial.playbook).toMatchObject({ id, source: 'builtin' })
  activateDelivery(f.delivery)
  const sections = initial.playbook!.requiredPlanSections
  const plan = sections.map(section => `## ${section}\nEvidence or plan for ${section}.`)
  expect(() => f.submitPlan(plan.slice(0, -1).join('\n'), 'incomplete')).toThrow('missing required')
  const planned = f.submitPlan(plan.join('\n'), 'complete')
  expect(planned.plan?.playbookDigest).toBe(initial.playbook!.digest)
  expect(planned.outcome).toBe('blocked')
})

it.each(['runtime-trace-forensics', 'read-only-investigation'])(
  'blocks native edits and permits approved checks for %s',
  id => {
    const f = fixture({ playbookId: id })
    const initial = f.start()
    activateDelivery(f.delivery)
    const plan = initial.playbook!.requiredPlanSections.map(section => `## ${section}\nPlanned investigation.`).join('\n')
    let status = f.submitPlan(plan)
    status = f.delivery.approvePlan(status.revision)
    expect(status.next.join(' ')).toContain('without native file edits')
    expect(f.delivery.guard({ kind: 'write', paths: [path.join(f.root, 'src/value.ts')] })).toContain('does not allow native file edits')
    expect(f.delivery.guard({ kind: 'read', paths: [path.join(f.root, 'src/value.ts')] })).toBeUndefined()
    expect(f.delivery.guard({ kind: 'shell', command: 'node --test', cwd: f.root })).toContain('only the exact pending')
    expect(() => f.delivery.advance({ kind: 'implementation-complete', baseline: true, operationId: 'invalid-baseline', expectedRevision: status.revision }))
      .toThrow('performance or metric')
    status = f.delivery.advance({ kind: 'implementation-complete', operationId: 'done', expectedRevision: status.revision })
    status = f.delivery.verify('verify', status.revision)
    expect(f.delivery.guard({ kind: 'shell', command: 'node --test', cwd: f.root })).toBeUndefined()
    expect(f.delivery.claimCheck('check', 'node --test', f.root)).toBe(true)
    status = f.delivery.observeCheck({ invocationId: 'check', command: 'node --test', cwd: f.root, passed: true, output: 'observed' })
    status = f.delivery.advance({ kind: 'finalize', operationId: 'finalize', expectedRevision: status.revision })
    expect(status.success).toBe(true)
  }
)

it('preserves editing behavior for a pre-existing project playbook with a new built-in name', () => {
  const f = fixture()
  fs.writeFileSync(path.join(f.root, 'cronus.playbooks.json'), JSON.stringify({
    schemaVersion: 1,
    playbooks: {
      'read-only-investigation': {
        title: 'Existing Custom Workflow',
        summary: 'An existing editable workflow.',
        minLevel: 'L1',
        requiredPlanSections: ['Plan'],
        stages: {},
        stopRules: [],
        reviewFocus: []
      }
    }
  }))
  enablePlaybook(f.root, 'read-only-investigation')
  expect(f.start().playbook?.source).toBe('project')
  activateDelivery(f.delivery)
  let status = f.submitPlan('## Plan\nMake the approved edit.')
  status = f.delivery.approvePlan(status.revision)
  expect(status.stage).toBe('implement')
  fs.unlinkSync(path.join(f.root, 'cronus.playbooks.json'))
  expect(f.delivery.status().playbook?.source).toBe('project')
  expect(f.delivery.guard({ kind: 'write', paths: [path.join(f.root, 'src/value.ts')] })).toBeUndefined()
})

it.each([
  ['performance-investigation', 'L1'],
  ['metric-improvement', 'L2']
] as const)('preserves %s baseline evidence and requires a changed product at %s', (id, level) => {
  const f = fixture({ playbookId: id, level })
  const initial = f.start()
  activateDelivery(f.delivery)
  let status = f.submitPlan(initial.playbook!.requiredPlanSections.map(s => `## ${s}\nPlanned.`).join('\n'))
  status = f.delivery.approvePlan(status.revision)
  status = f.delivery.advance({ kind: 'implementation-complete', baseline: true, operationId: 'baseline-ready', expectedRevision: status.revision })
  const target = path.join(f.root, 'src/value.ts')
  fs.writeFileSync(target, 'export const value = 9')
  expect(() => f.delivery.verify('changed-baseline', status.revision)).toThrow('Baseline inputs changed')
  fs.writeFileSync(target, 'export const value = 1')
  status = f.delivery.verify('baseline', status.revision)
  expect(f.delivery.claimCheck('baseline-check', 'node --test', f.root)).toBe(true)
  status = f.delivery.observeCheck({ invocationId: 'baseline-check', command: 'node --test', cwd: f.root, passed: true, output: 'baseline' })
  const baselineArtifact = status.checks[0]!.artifact
  expect(status.stage).toBe('implement')
  expect(status.criteria[0]).toMatchObject({ outcome: 'unverified', evidence: [] })
  expect(status.baseline?.checks).toMatchObject([{ artifact: baselineArtifact, output: 'baseline', status: 'passed' }])
  expect(status.next.join(' ')).not.toContain('cronus_finalize')
  expect(() => f.delivery.advance({ kind: 'finalize', operationId: 'premature', expectedRevision: status.revision })).toThrow('baseline alone')
  expect(() => f.delivery.advance({ kind: 'implementation-complete', operationId: 'unchanged', expectedRevision: status.revision })).toThrow('product change')

  expect(f.delivery.guard({ kind: 'write', paths: [target] })).toBeUndefined()
  f.delivery.detach()
  const resumed = new NativeDelivery(f.root)
  status = resumed.resume(status.revision, { host: 'other-host', sessionId: 'other-session' })
  expect(status.baseline?.checks[0]?.output).toBe('baseline')
  status = activateDelivery(resumed)
  fs.writeFileSync(target, 'export const value = 2')
  status = resumed.advance({ kind: 'implementation-complete', operationId: 'edit-ready', expectedRevision: status.revision })
  status = resumed.verify('after', status.revision)
  expect(resumed.claimCheck('after-check', 'node --test', f.root)).toBe(true)
  status = resumed.observeCheck({ invocationId: 'after-check', command: 'node --test', cwd: f.root, passed: true, output: 'after' })
  expect(status.checks[0]!.artifact).not.toBe(baselineArtifact)
  expect(status.baseline?.checks[0]).toMatchObject({ artifact: baselineArtifact, output: 'baseline' })
  expect(status.inputDigest).not.toBe(initial.inputDigest)
  expect(status.stage).toBe(level === 'L2' ? 'review' : 'finalize')
  if (level === 'L1') {
    fs.writeFileSync(target, 'export const value = 1')
    expect(() => resumed.advance({ kind: 'finalize', operationId: 'reverted', expectedRevision: status.revision })).toThrow('baseline alone')
    fs.writeFileSync(target, 'export const value = 2')
    status = resumed.advance({ kind: 'finalize', operationId: 'finish', expectedRevision: status.revision })
    expect(status.success).toBe(true)
  }
})

it('retains failed baseline output and runs remaining baseline checks', () => {
  const f = fixture({ playbookId: 'metric-improvement', twoChecks: true })
  const initial = f.start()
  activateDelivery(f.delivery)
  let status = f.submitPlan(initial.playbook!.requiredPlanSections.map(s => `## ${s}\nPlanned.`).join('\n'))
  status = f.delivery.approvePlan(status.revision)
  status = f.delivery.advance({ kind: 'implementation-complete', baseline: true, operationId: 'baseline-ready', expectedRevision: status.revision })
  status = f.delivery.verify('baseline', status.revision)
  expect(f.delivery.claimCheck('failed-baseline', 'node --test c1', f.root)).toBe(true)
  status = f.delivery.observeCheck({ invocationId: 'failed-baseline', command: 'node --test c1', cwd: f.root, passed: false, output: 'threshold not met' })
  expect(status.baseline?.checks).toMatchObject([{ status: 'failed', output: 'threshold not met' }])
  expect(status.criteria[0]).toMatchObject({ outcome: 'unverified', evidence: [] })
  expect(status.next.join(' ')).toContain('node --test c2')
  expect(f.delivery.claimCheck('remaining-baseline', 'node --test c2', f.root)).toBe(true)
  status = f.delivery.observeCheck({ invocationId: 'remaining-baseline', command: 'node --test c2', cwd: f.root, passed: true, output: 'latency=100ms password=secret' })
  expect(status.stage).toBe('implement')
  expect(status.baseline?.checks).toHaveLength(2)
  expect(status.baseline?.checks[1]?.output).toBe('latency=100ms password=[REDACTED]')
  fs.writeFileSync(path.join(f.root, 'src/value.ts'), 'export const value = 2')
  status = f.delivery.advance({ kind: 'implementation-complete', operationId: 'changed', expectedRevision: status.revision })
  expect(status.baseline?.checks[0]?.output).toBe('threshold not met')
  const stateFile = path.join(f.root, '.cronus-evidence/runs', status.runId, 'state.json')
  const stateBytes = fs.readFileSync(stateFile)
  f.edit(state => { state.baseline!.productDigest = 'a'.repeat(64) })
  expect(() => f.delivery.status()).toThrow('Baseline check artifact')
  fs.writeFileSync(stateFile, stateBytes)
  const artifact = path.join(f.root, status.baseline!.checks[0]!.artifact)
  fs.writeFileSync(artifact, '{}')
  expect(() => f.delivery.status()).toThrow('Baseline check artifact')
})

it('requires every baseline check before product edits and final verification', () => {
  const f = fixture({ playbookId: 'performance-investigation', twoChecks: true })
  const initial = f.start()
  activateDelivery(f.delivery)
  let status = f.submitPlan(initial.playbook!.requiredPlanSections.map(s => `## ${s}\nPlanned.`).join('\n'))
  status = f.delivery.approvePlan(status.revision)
  status = f.delivery.advance({ kind: 'implementation-complete', baseline: true, operationId: 'baseline-ready', expectedRevision: status.revision })
  status = f.delivery.verify('baseline', status.revision)
  expect(f.delivery.claimCheck('baseline-c1', 'node --test c1', f.root)).toBe(true)
  status = f.delivery.observeCheck({ invocationId: 'baseline-c1', command: 'node --test c1', cwd: f.root, passed: true, output: 'c1' })
  const target = path.join(f.root, 'src/value.ts')
  expect(f.delivery.guard({ kind: 'write', paths: [target] })).toContain('baseline checks')
  fs.writeFileSync(target, 'export const value = 2')
  expect(() => f.delivery.advance({ kind: 'implementation-complete', operationId: 'partial', expectedRevision: status.revision }))
    .toThrow('all baseline checks')
  fs.writeFileSync(target, 'export const value = 1')
  expect(f.delivery.claimCheck('baseline-c2', 'node --test c2', f.root)).toBe(true)
  status = f.delivery.observeCheck({ invocationId: 'baseline-c2', command: 'node --test c2', cwd: f.root, passed: false, output: 'c2' })
  expect(f.delivery.guard({ kind: 'write', paths: [target] })).toBeUndefined()
  fs.writeFileSync(target, 'export const value = 2')
  status = f.delivery.advance({ kind: 'implementation-complete', operationId: 'complete', expectedRevision: status.revision })
  status = f.delivery.verify('final', status.revision)
  for (const [id, command] of [['final-c1', 'node --test c1'], ['final-c2', 'node --test c2']]) {
    expect(f.delivery.claimCheck(id!, command!, f.root)).toBe(true)
    status = f.delivery.observeCheck({ invocationId: id!, command: command!, cwd: f.root, passed: true, output: 'ok' })
  }
  status = f.delivery.advance({ kind: 'finalize', operationId: 'finish', expectedRevision: status.revision })
  expect(status.success).toBe(true)
  f.edit(state => { state.baseline!.checks.pop() })
  status = f.delivery.status()
  expect(status.success).toBe(false)
  expect(status.outcome).toBe('blocked')
  expect(status.blocker).toContain('baseline')
  const store = new KnowledgeStore(f.root)
  const sourceRef = { runId: status.runId, evidenceDir: '.cronus-evidence' }
  const source = store.source(sourceRef)
  expect(source.outcome).toBe('blocked')
  expect(source.signoff).toBeUndefined()
  expect(() => store.propose(sourceRef, null, 'invalid-baseline')).toThrow('observed passed')
})

it('offers a fresh verification wave instead of blocked pending checks after failure', () => {
  const f = fixture({ playbookId: 'bug-fix', twoChecks: true })
  f.start()
  activateDelivery(f.delivery)
  let status = f.submitPlan(VALID_BUG_FIX_PLAN)
  status = f.delivery.approvePlan(status.revision)
  status = f.delivery.advance({ kind: 'implementation-complete', operationId: 'ready', expectedRevision: status.revision })
  status = f.delivery.verify('verify', status.revision)
  expect(f.delivery.claimCheck('failed', 'node --test c1', f.root)).toBe(true)
  status = f.delivery.observeCheck({ invocationId: 'failed', command: 'node --test c1', cwd: f.root, passed: false, output: 'failed' })
  expect(status.outcome).toBe('failed')
  expect(status.next.join(' ')).toContain('cronus_verify')
  expect(status.next.join(' ')).not.toContain('node --test c2')
  expect(f.delivery.guard({ kind: 'shell', command: 'node --test c2', cwd: f.root })).toContain('only the exact pending')
  status = f.delivery.verify('retry', status.revision)
  expect(status.next.join(' ')).toContain('node --test c2')
})

it('rejects signoff for an incomplete baseline saved by an earlier version', () => {
  const f = fixture({ playbookId: 'performance-investigation', twoChecks: true })
  const initial = f.start()
  activateDelivery(f.delivery)
  let status = f.submitPlan(initial.playbook!.requiredPlanSections.map(s => `## ${s}\nPlanned.`).join('\n'))
  status = f.delivery.approvePlan(status.revision)
  status = f.delivery.advance({ kind: 'implementation-complete', baseline: true, operationId: 'baseline-ready', expectedRevision: status.revision })
  status = f.delivery.verify('baseline', status.revision)
  expect(f.delivery.claimCheck('baseline-c1', 'node --test c1', f.root)).toBe(true)
  status = f.delivery.observeCheck({ invocationId: 'baseline-c1', command: 'node --test c1', cwd: f.root, passed: true, output: 'c1' })
  f.edit(state => { state.baseline!.recording = false })
  fs.writeFileSync(path.join(f.root, 'src/value.ts'), 'export const value = 2')
  status = f.delivery.advance({ kind: 'implementation-complete', operationId: 'legacy-edit', expectedRevision: status.revision })
  status = f.delivery.verify('final', status.revision)
  for (const [id, command] of [['final-c1', 'node --test c1'], ['final-c2', 'node --test c2']]) {
    expect(f.delivery.claimCheck(id!, command!, f.root)).toBe(true)
    status = f.delivery.observeCheck({ invocationId: id!, command: command!, cwd: f.root, passed: true, output: 'ok' })
  }
  expect(status.next.join(' ')).toContain('restore original inputs')
  expect(() => f.delivery.advance({ kind: 'finalize', operationId: 'finish', expectedRevision: status.revision }))
    .toThrow('all baseline checks')
})

it('blocks incomplete baseline output and permits a complete retry', () => {
  const f = fixture({ playbookId: 'performance-investigation' })
  const initial = f.start()
  activateDelivery(f.delivery)
  let status = f.submitPlan(initial.playbook!.requiredPlanSections.map(s => `## ${s}\nPlanned.`).join('\n'))
  status = f.delivery.approvePlan(status.revision)
  status = f.delivery.advance({ kind: 'implementation-complete', baseline: true, operationId: 'baseline-ready', expectedRevision: status.revision })
  status = f.delivery.verify('baseline', status.revision)
  expect(f.delivery.claimCheck('long', 'node --test', f.root)).toBe(true)
  status = f.delivery.observeCheck({ invocationId: 'long', command: 'node --test', cwd: f.root, passed: true, output: 'x'.repeat(64_000) + '\nmetric=100ms' })
  expect(status.baseline?.checks[0]).toMatchObject({ outputTruncated: true })
  expect(status.next.join(' ')).toContain('truncated')
  const target = path.join(f.root, 'src/value.ts')
  expect(f.delivery.guard({ kind: 'write', paths: [target] })).toContain('truncated')
  fs.writeFileSync(target, 'export const value = 2')
  expect(() => f.delivery.advance({ kind: 'implementation-complete', operationId: 'incomplete', expectedRevision: status.revision }))
    .toThrow('truncated')
  fs.writeFileSync(target, 'export const value = 1')
  status = f.delivery.advance({ kind: 'implementation-complete', baseline: true, operationId: 'retry-ready', expectedRevision: status.revision })
  status = f.delivery.verify('retry', status.revision)
  expect(f.delivery.claimCheck('host-truncated', 'node --test', f.root)).toBe(true)
  status = f.delivery.observeCheck({ invocationId: 'host-truncated', command: 'node --test', cwd: f.root, passed: true, output: 'partial', outputTruncated: true })
  expect(status.baseline?.checks[0]?.outputTruncated).toBe(true)
  status = f.delivery.advance({ kind: 'implementation-complete', baseline: true, operationId: 'retry-ready-again', expectedRevision: status.revision })
  status = f.delivery.verify('retry-again', status.revision)
  expect(f.delivery.claimCheck('short', 'node --test', f.root)).toBe(true)
  status = f.delivery.observeCheck({ invocationId: 'short', command: 'node --test', cwd: f.root, passed: true, output: 'x'.repeat(63_988) + 'metric=100ms' })
  expect(status.baseline?.checks[0]).toMatchObject({ outputTruncated: false })
  expect(status.baseline?.checks[0]?.output).toHaveLength(64_000)
  expect(f.delivery.guard({ kind: 'write', paths: [target] })).toBeUndefined()
  const legacyState = f.read()
  const stateFile = path.join(f.root, '.cronus-evidence/runs', status.runId, 'state.json')
  const artifact = path.join(f.root, status.baseline!.checks[0]!.artifact)
  const legacyRecord = JSON.parse(fs.readFileSync(artifact, 'utf8')) as Record<string, unknown>
  delete legacyRecord.outputTruncated
  const legacyBytes = JSON.stringify(legacyRecord)
  fs.writeFileSync(artifact, legacyBytes)
  legacyState.baseline!.checks[0]!.artifactDigest = digest(legacyBytes)
  Object.assign(legacyState.checks[0]!, { artifactDigest: digest(legacyBytes) })
  fs.writeFileSync(stateFile, JSON.stringify(legacyState))
  expect(f.delivery.status().baseline?.checks[0]?.outputTruncated).toBe(true)
  expect(f.delivery.guard({ kind: 'write', paths: [target] })).toContain('truncated')
})

it('allows a performance investigation with no change when no baseline wave was requested', () => {
  const f = fixture({ playbookId: 'performance-investigation' })
  const initial = f.start()
  activateDelivery(f.delivery)
  let status = f.submitPlan(initial.playbook!.requiredPlanSections.map(s => `## ${s}\nInvestigate only.`).join('\n'))
  status = f.delivery.approvePlan(status.revision)
  status = f.delivery.advance({ kind: 'implementation-complete', operationId: 'ready', expectedRevision: status.revision })
  status = f.delivery.verify('verify', status.revision)
  expect(f.delivery.claimCheck('check', 'node --test', f.root)).toBe(true)
  status = f.delivery.observeCheck({ invocationId: 'check', command: 'node --test', cwd: f.root, passed: true, output: 'ok' })
  status = f.delivery.advance({ kind: 'finalize', operationId: 'finish', expectedRevision: status.revision })
  expect(status.success).toBe(true)
})

it('allows a newly approved plan to conclude without changing the prior baseline', () => {
  const f = fixture({ playbookId: 'performance-investigation' })
  const initial = f.start()
  activateDelivery(f.delivery)
  const sections = initial.playbook!.requiredPlanSections
  let status = f.submitPlan(sections.map(s => `## ${s}\nPlan a change.`).join('\n'))
  status = f.delivery.approvePlan(status.revision)
  status = f.delivery.advance({ kind: 'implementation-complete', baseline: true, operationId: 'baseline-ready', expectedRevision: status.revision })
  status = f.delivery.verify('baseline', status.revision)
  expect(f.delivery.claimCheck('baseline-check', 'node --test', f.root)).toBe(true)
  status = f.delivery.observeCheck({ invocationId: 'baseline-check', command: 'node --test', cwd: f.root, passed: true, output: 'already sufficient' })
  const priorPlan = status.baseline!.planDigest
  status = f.submitPlan(sections.map(s => `## ${s}\nInvestigate without changes.`).join('\n'), 'replan')
  status = f.delivery.approvePlan(status.revision)
  expect(status.baseline?.planDigest).toBe(priorPlan)
  expect(status.plan?.digest).not.toBe(priorPlan)
  status = f.delivery.advance({ kind: 'implementation-complete', operationId: 'ready', expectedRevision: status.revision })
  status = f.delivery.verify('verify', status.revision)
  expect(f.delivery.claimCheck('check', 'node --test', f.root)).toBe(true)
  status = f.delivery.observeCheck({ invocationId: 'check', command: 'node --test', cwd: f.root, passed: true, output: 'ok' })
  status = f.delivery.advance({ kind: 'finalize', operationId: 'finish', expectedRevision: status.revision })
  expect(status.success).toBe(true)
})

it('shows L1 review steps and focus before finalization', () => {
  const f = fixture({ playbookId: 'agent-skill-evaluation' })
  const initial = f.start()
  activateDelivery(f.delivery)
  let status = f.submitPlan(initial.playbook!.requiredPlanSections.map(s => `## ${s}\nPlanned.`).join('\n'))
  status = f.delivery.approvePlan(status.revision)
  status = f.delivery.advance({ kind: 'implementation-complete', operationId: 'ready', expectedRevision: status.revision })
  status = f.delivery.verify('verify', status.revision)
  expect(f.delivery.claimCheck('check', 'node --test', f.root)).toBe(true)
  status = f.delivery.observeCheck({ invocationId: 'check', command: 'node --test', cwd: f.root, passed: true, output: 'ok' })
  expect(status.stage).toBe('finalize')
  expect(status.playbook?.activeStageSteps.join(' ')).toContain('control comparability')
  expect(status.playbook?.reviewFocus?.join(' ')).toContain('comparable')
})

it('rejects comment-contained sections before publishing a native plan', () => {
  const f = fixture({ playbookId: 'bug-fix' })
  f.start()
  const ready = activateDelivery(f.delivery)
  const runDir = path.join(f.root, '.cronus-evidence/runs', ready.runId)
  const stateFile = path.join(runDir, 'state.json')
  const before = fs.readFileSync(stateFile, 'utf8')
  const entries = fs.readdirSync(runDir, { recursive: true }).sort()
  const commented = ['<!--', VALID_BUG_FIX_PLAN, '-->'].join('\n')
  let thrown: unknown
  try {
    f.submitPlan(commented, 'comment-plan')
  } catch (error) {
    thrown = error
  }
  expect(thrown).toBeInstanceOf(NativeDeliveryError)
  expect(thrown).toMatchObject({ code: 'PLAN_INCOMPLETE' })
  expect(fs.readFileSync(stateFile, 'utf8')).toBe(before)
  expect(fs.readdirSync(runDir, { recursive: true }).sort()).toEqual(entries)

  const planned = f.submitPlan([commented, VALID_BUG_FIX_PLAN].join('\n'), 'real-plan')
  expect(planned.stage).toBe('plan')
  expect(planned.plan?.playbookDigest).toBe(planned.playbook!.digest)
})

it('accepts genuine native plan sections following invalid backtick fence info', () => {
  const f = fixture({ playbookId: 'bug-fix' })
  f.start()
  const ready = activateDelivery(f.delivery)
  const stateFile = path.join(f.root, '.cronus-evidence/runs', ready.runId, 'state.json')
  const before = fs.readFileSync(stateFile, 'utf8')
  expect(() => f.submitPlan('```lang\n' + VALID_BUG_FIX_PLAN, 'fenced-plan')).toThrow(NativeDeliveryError)
  expect(fs.readFileSync(stateFile, 'utf8')).toBe(before)

  const planned = f.submitPlan('```lang`info\n' + VALID_BUG_FIX_PLAN, 'literal-plan')
  expect(planned.stage).toBe('plan')
  expect(planned.plan?.playbookDigest).toBe(planned.playbook!.digest)
})

it('publishes a custom C# section without accepting a different title', () => {
  const f = fixture()
  fs.writeFileSync(path.join(f.root, 'cronus.playbooks.json'), JSON.stringify({
    schemaVersion: 1,
    playbooks: {
      csharp: {
        title: 'C# Implementation',
        summary: 'Bounded C# migration.',
        minLevel: 'L1',
        requiredPlanSections: ['Implementation in C#'],
        stages: { understand: [], plan: [], implement: [], verify: [], review: [], finalize: [] },
        stopRules: ['Keep changes within scope.'],
        reviewFocus: []
      }
    }
  }))
  enablePlaybook(f.root, 'csharp')
  const initial = f.start()
  const ready = activateDelivery(f.delivery)
  const runDir = path.join(f.root, '.cronus-evidence/runs', ready.runId)
  const stateFile = path.join(runDir, 'state.json')
  const before = fs.readFileSync(stateFile, 'utf8')
  const entries = fs.readdirSync(runDir, { recursive: true }).sort()
  expect(() => f.submitPlan('## Implementation in C\nMigration detail.', 'wrong-title')).toThrow('Implementation in C#')
  expect(fs.readFileSync(stateFile, 'utf8')).toBe(before)
  expect(fs.readdirSync(runDir, { recursive: true }).sort()).toEqual(entries)

  const planned = f.submitPlan('## Implementation in C#\nMigration detail.', 'csharp-plan')
  expect(planned.stage).toBe('plan')
  expect(planned.playbook!.digest).toBe(initial.playbook!.digest)
  expect(planned.plan?.playbookDigest).toBe(initial.playbook!.digest)
})

it.each(['\u00a0', '\u000b'])('rejects invalid native heading separator %j without publishing a plan', separator => {
  const f = fixture({ playbookId: 'bug-fix' })
  f.start()
  const ready = activateDelivery(f.delivery)
  const runDir = path.join(f.root, '.cronus-evidence/runs', ready.runId)
  const stateFile = path.join(runDir, 'state.json')
  const before = fs.readFileSync(stateFile, 'utf8')
  const entries = fs.readdirSync(runDir, { recursive: true }).sort()
  const fake = VALID_BUG_FIX_PLAN.replace(/^## /gm, '##' + separator)
  let thrown: unknown
  try {
    f.submitPlan(fake, 'fake-heading-plan')
  } catch (error) {
    thrown = error
  }
  expect(thrown).toBeInstanceOf(NativeDeliveryError)
  expect(thrown).toMatchObject({ code: 'PLAN_INCOMPLETE' })
  expect(fs.readFileSync(stateFile, 'utf8')).toBe(before)
  expect(fs.readdirSync(runDir, { recursive: true }).sort()).toEqual(entries)

  const planned = f.submitPlan(VALID_BUG_FIX_PLAN.replace('## Reproduction', '###\tReproduction'), 'real-plan')
  expect(planned.stage).toBe('plan')
  expect(planned.plan?.playbookDigest).toBe(planned.playbook!.digest)
})

it.each(['`', '~'])('rejects a shorter %s fence before publishing a native plan', marker => {
  const f = fixture({ playbookId: 'bug-fix' })
  f.start()
  activateDelivery(f.delivery)
  const before = f.read()
  const fenced = [marker.repeat(4) + 'md', marker.repeat(3), VALID_BUG_FIX_PLAN].join('\n')
  let thrown: unknown
  try {
    f.submitPlan(fenced, 'fenced-plan')
  } catch (error) {
    thrown = error
  }
  expect(thrown).toBeInstanceOf(NativeDeliveryError)
  expect(thrown).toMatchObject({ code: 'PLAN_INCOMPLETE' })
  expect(f.read()).toEqual(before)

  const planned = f.submitPlan([fenced, marker.repeat(4), VALID_BUG_FIX_PLAN].join('\n'), 'real-plan')
  expect(planned.stage).toBe('plan')
  expect(planned.plan?.playbookDigest).toBe(planned.playbook!.digest)
})

it.each(['    ', '\t'])('rejects native code headings indented with %j without publishing a plan', indent => {
  const f = fixture({ playbookId: 'bug-fix' })
  f.start()
  const ready = activateDelivery(f.delivery)
  const stateFile = path.join(f.root, '.cronus-evidence/runs', ready.runId, 'state.json')
  const before = fs.readFileSync(stateFile, 'utf8')
  const code = VALID_BUG_FIX_PLAN.split('\n').map(line => indent + line).join('\n')
  let thrown: unknown
  try {
    f.submitPlan(code, 'indented-plan')
  } catch (error) {
    thrown = error
  }
  expect(thrown).toBeInstanceOf(NativeDeliveryError)
  expect(thrown).toMatchObject({ code: 'PLAN_INCOMPLETE' })
  expect(fs.readFileSync(stateFile, 'utf8')).toBe(before)

  const planned = f.submitPlan(VALID_BUG_FIX_PLAN, 'real-plan')
  expect(planned.stage).toBe('plan')
  expect(planned.plan?.playbookDigest).toBe(planned.playbook!.digest)
})

it('counts consecutive failed verify waves (not individual checks) and halts back to plan after limit', () => {
  const f = fixture({ playbookId: 'bug-fix', twoChecks: true })
  f.start()
  activateDelivery(f.delivery)
  let status = f.submitPlan(VALID_BUG_FIX_PLAN, 'plan-1')
  status = f.delivery.approvePlan(status.revision)
  status = f.delivery.advance({ kind: 'implementation-complete', operationId: 'impl-1', expectedRevision: status.revision })

  // Wave 1: BOTH checks fail -> streak must increment by 1 (not 2).
  status = f.delivery.verify('verify-1', status.revision)
  expect(f.delivery.claimCheck('w1-c1', 'node --test c1', f.root)).toBe(true)
  status = f.delivery.observeCheck({ invocationId: 'w1-c1', command: 'node --test c1', cwd: f.root, passed: false, output: 'fail 1' })
  expect(status.playbook?.consecutiveVerifyFailures).toBe(1)
  expect(status.stage).toBe('verify')

  // Wave 2: fail again -> streak becomes 2.
  status = f.delivery.verify('verify-2', status.revision)
  expect(f.delivery.claimCheck('w2-c1', 'node --test c1', f.root)).toBe(true)
  expect(f.delivery.claimCheck('w2-c2', 'node --test c2', f.root)).toBe(true)
  status = f.delivery.observeCheck({ invocationId: 'w2-c1', command: 'node --test c1', cwd: f.root, passed: false, output: 'fail 2a' })
  status = f.delivery.observeCheck({ invocationId: 'w2-c2', command: 'node --test c2', cwd: f.root, passed: false, output: 'fail 2b' })
  expect(status.playbook?.consecutiveVerifyFailures).toBe(2)
  expect(status.stage).toBe('verify')

  // Wave 3: hits limit (3) -> returns to plan, clears current plan, blocks edits & re-approval until revised plan submitted.
  status = f.delivery.verify('verify-3', status.revision)
  expect(f.delivery.claimCheck('w3-c1', 'node --test c1', f.root)).toBe(true)
  status = f.delivery.observeCheck({ invocationId: 'w3-c1', command: 'node --test c1', cwd: f.root, passed: false, output: 'fail 3' })
  expect(status.stage).toBe('plan')
  expect(status.outcome).toBe('blocked')
  expect(status.plan).toBeUndefined()
  expect(status.blocker).toContain('stop rule triggered')
  expect(status.playbook?.consecutiveVerifyFailures).toBe(3)
  expect(f.delivery.guard({ kind: 'write', paths: [path.join(f.root, 'src/value.ts')] })).toContain('Approve the plan')
  expect(() => f.delivery.approvePlan(status.revision)).toThrow('Submit a plan')

  // Submitting revised plan + human approve resets failure streak to 0.
  status = f.submitPlan(VALID_BUG_FIX_PLAN + '\nRevised diagnosis.', 'plan-2')
  status = f.delivery.approvePlan(status.revision)
  expect(status.stage).toBe('implement')
  expect(status.playbook?.consecutiveVerifyFailures).toBe(0)
})

it('preserves frozen custom playbook and failure streak across resume even after catalog deletion', () => {
  const f = fixture()
  fs.writeFileSync(path.join(f.root, 'cronus.playbooks.json'), JSON.stringify({
    schemaVersion: 1,
    playbooks: {
      'hotfix': {
        title: 'Hotfix',
        summary: 'Bounded hotfix workflow.',
        minLevel: 'L1',
        requiredPlanSections: ['Root Cause', 'Verification Plan'],
        maxConsecutiveVerifyFailures: 3,
        stages: { understand: [], plan: [], implement: [], verify: [], review: [], finalize: [] },
        stopRules: ['Stop after 3 failures.'],
        reviewFocus: []
      }
    }
  }))
  enablePlaybook(f.root, 'hotfix')
  const initial = f.start()
  activateDelivery(f.delivery)
  let status = f.submitPlan('## Root Cause\nBug.\n## Verification Plan\nRun test.')
  status = f.delivery.approvePlan(status.revision)
  status = f.delivery.advance({ kind: 'implementation-complete', operationId: 'impl', expectedRevision: status.revision })
  status = f.delivery.verify('verify-1', status.revision)
  f.delivery.claimCheck('c1', 'node --test', f.root)
  status = f.delivery.observeCheck({ invocationId: 'c1', command: 'node --test', cwd: f.root, passed: false, output: 'fail' })
  expect(status.playbook?.consecutiveVerifyFailures).toBe(1)

  // Delete catalog and resume on another host: frozen snapshot and failure streak must persist.
  fs.unlinkSync(path.join(f.root, 'cronus.playbooks.json'))
  f.delivery.detach()
  const resumed = new NativeDelivery(f.root)
  const resumedStatus = resumed.resume(status.revision, { host: 'other-host', sessionId: 'other-session' })
  expect(resumedStatus.playbook?.digest).toBe(initial.playbook!.digest)
  expect(resumedStatus.playbook?.consecutiveVerifyFailures).toBe(1)
})

it('binds playbookDigest through L2 reviews, human /cronus review, finalize signoff, and KnowledgeStore', () => {
  const f = fixture({ playbookId: 'risky-change', withTaste: true, level: 'L2' })
  const session = new NativeSession(f.root, 'fixture', 'session')
  session.humanCommand('start L2')
  let status = activateSession(session)
  status = session.tool('cronus_plan', {
    expectedRevision: status.revision, content: VALID_RISKY_PLAN, advisoryNotes: 'Minimal change.'
  }) as typeof status
  status = session.humanCommand(`approve ${status.revision}`) as typeof status
  status = session.tool('cronus_implemented', { expectedRevision: status.revision }) as typeof status
  status = session.tool('cronus_verify', { expectedRevision: status.revision }) as typeof status
  expect(session.before('check-1', { kind: 'shell', command: 'node --test', cwd: f.root })).toBeUndefined()
  status = session.after('check-1', { passed: true, output: 'ok', observedCommand: 'node --test' })!
  expect(status.stage).toBe('review')
  expect(status.reviewRequest).toMatchObject({
    runId: status.runId,
    revision: status.revision,
    inputDigest: status.inputDigest,
    playbookDigest: status.playbook!.digest,
    tasteDigest: status.taste!.digest
  })
  expect(status.playbook?.reviewFocus?.length).toBeGreaterThan(0)

  // Non-human provenance via /cronus review must be rejected on playbook runs.
  expect(() => session.humanCommand(
    `review requirement pass ${status.revision} --provenance independent-context looks good`
  )).toThrow('result bridge')

  // Human review attaches both digests cleanly.
  status = session.humanCommand(`review requirement pass ${status.revision} checked requirement`) as typeof status

  // Independent bridge must require exact playbookDigest + tasteDigest.
  const reviewFor = (dimension: ReviewDimension, overrides: Partial<Omit<NativeReview, 'artifact'>> = {}): Omit<NativeReview, 'artifact'> => ({
    dimension,
    passed: true,
    notes: `Verified ${dimension}`,
    reviewer: 'subagent-reviewer',
    provenance: 'independent-context',
    inputDigest: status.inputDigest!,
    ...status.reviewRequest,
    ...overrides
  })
  expect(() => session.recordSubagentReviews([reviewFor('correctness', { playbookDigest: undefined })], status.revision)).toThrow('context digest')
  status = session.recordSubagentReviews([reviewFor('correctness'), reviewFor('security')], status.revision)

  const final = session.tool('cronus_finalize', { expectedRevision: status.revision }) as typeof status
  expect(final.success).toBe(true)

  // KnowledgeStore validates schemaVersion 4 source and records sourcePlaybook + sourceTaste.
  const store = new KnowledgeStore(f.root)
  const source = { runId: final.runId, evidenceDir: '.cronus-evidence' }
  const sourcePreview = store.source(source)
  expect(sourcePreview.playbook?.id).toBe('risky-change')
  expect(sourcePreview.taste?.profileId).toBe('minimal-change')

  const proposed = store.propose(source, {
    claim: 'Always keep risky-change migrations backward compatible because rollback avoids data loss',
    reuseWhen: 'Changing persisted schemas or auth guards in src/',
    reasonToKeep: 'Prevents irreversible schema corruption during rollback',
    evidenceRefs: [final.checks[0]!.artifact!],
    appliesTo: ['src/value.ts']
  }, 'kp-1')
  expect(proposed.outcome).toBe('proposed')
  expect(proposed.record?.sourcePlaybook?.digest).toBe(final.playbook!.digest)
  const preview = store.preview(proposed.record!.id)
  const accepted = store.decide(proposed.record!.id, 'accept', preview.revision, preview.digest, 'kd-1', 'human:reviewer')
  expect(accepted.outcome).toBe('accepted')
})

it('rejects tampered schemaVersion 4 level downgrade and stray playbook fields in old schemas', () => {
  const risky = fixture({ playbookId: 'risky-change', level: 'L2' })
  risky.start('L2')
  risky.edit(state => { state.level = 'L1' })
  expect(() => risky.delivery.status()).toThrow('minimum level')

  const plain = fixture()
  plain.start('L1')
  plain.edit(state => { Object.assign(state, { playbook: { id: 'bug-fix' } }) })
  expect(() => plain.delivery.status()).toThrow('schemaVersion 3 or 4')
})
