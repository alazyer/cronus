import { afterEach, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  KnowledgeStore, NativeDelivery, NativeDeliveryError, NativeSession, formatNativeStatus, parseNativePolicy, previewNativeStart, readNativePolicy
} from '../src/native.js'
import type { NativeLevel, NativePolicy, NativeReview, NativeRunState, ReviewDimension } from '../src/native.js'
import { activateDelivery, activateSession, enableTaste } from './native-fixture.js'
import { digest } from '../src/native/storage.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

function fixture(tasted = true, level: NativeLevel = 'L1') {
  const root = fs.realpathSync(fs.mkdtempSync(path.resolve('.cronus-native-taste-')))
  roots.push(root)
  fs.mkdirSync(path.join(root, '.git'))
  fs.mkdirSync(path.join(root, 'src'))
  fs.writeFileSync(path.join(root, 'src/value.ts'), 'export const value = 1')
  fs.writeFileSync(path.join(root, 'SPEC.md'), 'Return expected value')
  fs.writeFileSync(path.join(root, 'package.json'), '{}')
  const policy: NativePolicy = {
    requirements: './SPEC.md', scope: ['./src'], checkInputs: ['./package.json'], knowledge: { mode: 'suggest' },
    checks: [{ id: 'value', description: 'Expected value', command: 'node --test' }],
    criteria: [{ id: 'AC1', description: 'Expected value', checkIds: ['value'] }]
  }
  fs.writeFileSync(path.join(root, 'cronus.native.json'), JSON.stringify(policy))
  if (tasted) enableTaste(root)
  const delivery = new NativeDelivery(root)
  const start = () => delivery.start({
    level, policy: readNativePolicy(root), policyPath: './cronus.native.json', host: 'fixture', sessionId: 'taste'
  })
  const savedPath = () => path.join(root, '.cronus-evidence/runs', delivery.status().runId, 'state.json')
  const read = (): NativeRunState => JSON.parse(fs.readFileSync(savedPath(), 'utf8')) as NativeRunState
  const edit = (change: (state: NativeRunState) => void) => {
    const filename = savedPath()
    const state = read()
    change(state)
    fs.writeFileSync(filename, JSON.stringify(state))
  }
  const plan = () => {
    let status = activateDelivery(delivery)
    status = delivery.advance({
      kind: 'plan', content: 'Implement declared value and verify AC1',
      advisoryNotes: 'Prefer existing seams; scope remains unchanged.',
      operationId: 'plan', expectedRevision: status.revision
    })
    return status
  }
  const verify = () => {
    let status = plan()
    status = delivery.approvePlan(status.revision)
    status = delivery.advance({ kind: 'implementation-complete', operationId: 'impl', expectedRevision: status.revision })
    status = delivery.verify('verify', status.revision)
    expect(delivery.claimCheck('value-call', 'node --test', root)).toBe(true)
    return delivery.observeCheck({ invocationId: 'value-call', command: 'node --test', cwd: root, passed: true, output: 'Observed expected value' })
  }
  const review = (dimension: ReviewDimension = 'requirement', passed = true): Omit<NativeReview, 'artifact'> => {
    const status = delivery.status()
    return {
      dimension, passed, notes: 'Current declared behavior checked', reviewer: 'independent-reviewer',
      provenance: 'independent-context', inputDigest: status.inputDigest!,
      ...status.reviewRequest
    }
  }
  const finalize = () => delivery.advance({
    kind: 'finalize', operationId: 'final', expectedRevision: delivery.status().revision
  })
  return { root, policy, delivery, start, read, edit, plan, verify, review, finalize }
}

it('starts only explicit envelope, freezes context before planning, preserves base policy and product digest', () => {
  const plain = fixture(false)
  const tasted = fixture()
  expect(() => parseNativePolicy(readNativePolicy(tasted.root))).toThrow('envelope')
  expect(() => plain.delivery.start({
    level: 'L1', policy: { ...plain.policy, taste: { profile: 'minimal-change' } },
    host: 'fixture', sessionId: 'taste'
  })).toThrow('envelope')
  expect(fs.existsSync(path.join(plain.root, '.cronus-evidence'))).toBe(false)
  const plainStatus = plain.start()
  const preview = previewNativeStart(tasted.root)
  expect(preview.policy).toEqual(tasted.policy)
  const status = tasted.start()
  expect(status.taste).toEqual(preview.taste)
  expect(status.stage).toBe('understand')
  expect(status.inputDigest).toBe(plainStatus.inputDigest)
  expect(Object.isFrozen(status.taste)).toBe(true)
  expect(Object.isFrozen(status.taste!.preferences.design)).toBe(true)
  expect(Object.isFrozen(status.taste!.provenance)).toBe(true)
  expect(tasted.read()).toMatchObject({ schemaVersion: 3, policy: tasted.policy, taste: status.taste })
  expect(plain.read()).toMatchObject({ schemaVersion: 2, policy: plain.policy })
  expect(plain.read().taste).toBeUndefined()
  expect(tasted.read().decisions[0]).toMatchObject({ tasteDigest: status.taste!.digest })
})

it('finalizes v3 using original relative policy spelling, never substitutes normalized inspection policy in start proof', () => {
  const f = fixture()
  const started = f.start()
  const saved = f.read()
  expect(saved.policy).toEqual(f.policy)
  expect(saved.decisions[0]!.subjectDigest).toBe(digest(JSON.stringify({
    policy: saved.policy, tasteDigest: started.taste!.digest
  })))
  f.verify()
  const final = f.finalize()
  expect(final.success).toBe(true)
  const store = new KnowledgeStore(f.root)
  const source = { runId: final.runId, evidenceDir: '.cronus-evidence' }
  expect(store.source(source).policy).toEqual(f.policy)
  expect(f.read().policy.scope).toEqual(['./src'])
  f.edit(state => {
    state.policy = { ...state.policy, scope: ['src'] }
  })
  expect(() => f.delivery.status()).toThrow('Start receipt')
  expect(() => store.source(source)).toThrow('Start receipt')
})

it.each(['missing-profile', 'symlink', 'malformed-envelope'] as const)('rejects invalid tasted startup %s before ownership or mutation', mode => {
  const f = fixture()
  if (mode === 'missing-profile') fs.writeFileSync(path.join(f.root, 'cronus.taste.json'), '{"schemaVersion":1,"profiles":{}}')
  if (mode === 'symlink') {
    fs.unlinkSync(path.join(f.root, 'cronus.taste.json'))
    fs.symlinkSync('SPEC.md', path.join(f.root, 'cronus.taste.json'))
  }
  if (mode === 'malformed-envelope') {
    fs.writeFileSync(path.join(f.root, 'cronus.native.json'), JSON.stringify({ schemaVersion: 1, policy: f.policy }))
  }
  expect(() => f.start()).toThrow()
  expect(fs.existsSync(path.join(f.root, '.cronus-evidence'))).toBe(false)
})

it('does not disclose rejected profile text from malformed native taste envelope JSON', () => {
  const f = fixture()
  const rejectedValue = ['ghp', 'a'.repeat(36)].join('_')
  const filename = path.join(f.root, 'cronus.native.json')
  fs.writeFileSync(filename, `{"taste":{"profile":${rejectedValue}},"schemaVersion":1,"policy":${JSON.stringify(f.policy)}}`)
  for (const read of [() => readNativePolicy(f.root), () => previewNativeStart(f.root), f.start]) {
    let thrown: unknown
    try {
      read()
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(NativeDeliveryError)
    expect(thrown).toMatchObject({
      code: 'INVALID_RECORD', message: `Cannot read ${filename}: invalid or unreadable JSON record`
    })
    expect(String(thrown)).not.toContain(rejectedValue)
    expect(String(thrown)).not.toContain(rejectedValue.slice(0, 12))
    expect(String(thrown)).not.toContain('SyntaxError')
  }
  expect(fs.existsSync(path.join(f.root, '.cronus-evidence'))).toBe(false)
})

it.each([1, 2] as const)('rejects taste-bearing old schema %s without granting new knowledge eligibility', schemaVersion => {
  const f = fixture(false)
  f.start()
  const valid = f.read()
  f.edit(state => { state.schemaVersion = schemaVersion })
  expect(f.delivery.status().taste).toBeUndefined()
  f.edit(state => { Object.assign(state, { taste: { profile: 'minimal-change' } }) })
  expect(() => f.delivery.status()).toThrow('schemaVersion 3')
  fs.writeFileSync(path.join(f.root, '.cronus-evidence/runs', valid.id, 'state.json'), JSON.stringify({ ...valid, schemaVersion }))
  if (schemaVersion === 1) {
    expect(() => new KnowledgeStore(f.root).source({ runId: valid.id, evidenceDir: '.cronus-evidence' })).toThrow('schemaVersion 2, 3 or 4')
  } else expect(new KnowledgeStore(f.root).source({ runId: valid.id, evidenceDir: '.cronus-evidence' }).taste).toBeUndefined()
})

it.each(['changed', 'deleted'] as const)('resumes saved context on different host after catalog %s, without resolving again', mode => {
  const f = fixture()
  const initial = f.start()
  if (mode === 'changed') fs.writeFileSync(path.join(f.root, 'cronus.taste.json'), 'invalid new catalog')
  else fs.unlinkSync(path.join(f.root, 'cronus.taste.json'))
  f.delivery.detach()
  const resumed = new NativeDelivery(f.root)
  const status = resumed.resume(initial.revision, { host: 'different-host', sessionId: 'different-user' })
  expect(status.taste).toEqual(initial.taste)
  expect(Object.isFrozen(status.taste!.preferences)).toBe(true)
  expect(activateDelivery(resumed).taste).toEqual(initial.taste)
})

it.each(['start', 'snapshot', 'plan-state', 'plan-artifact', 'approval', 'approval-revision'] as const)('rejects tampered schema3 %s linkage before advancing', kind => {
  const f = fixture()
  f.start()
  const plan = f.plan()
  if (kind === 'start') f.edit(state => { state.decisions[0]!.subjectDigest = digest('unbound') })
  if (kind === 'snapshot') f.edit(state => {
    Object.assign(state.taste!.preferences, { design: ['Unapproved context'] })
  })
  if (kind === 'plan-state') f.edit(state => { state.plan!.tasteDigest = digest('wrong-context') })
  if (kind === 'plan-artifact') {
    const filename = path.join(f.root, plan.plan!.artifact)
    const data = JSON.parse(fs.readFileSync(filename, 'utf8')) as Record<string, unknown>
    fs.writeFileSync(filename, JSON.stringify({ ...data, advisoryNotes: 'Changed advisory context' }))
  }
  if (kind === 'approval' || kind === 'approval-revision') {
    f.delivery.approvePlan(plan.revision)
    f.edit(state => {
      const decision = state.decisions.find(decision => decision.kind === 'approve-plan')!
      if (kind === 'approval') decision.tasteDigest = digest('wrong')
      else decision.revision = state.revision
    })
  }
  expect(() => f.delivery.status()).toThrow()
})

it('accepts one independent handoff revision atomically, rejects mixed contexts before writing review artifacts', () => {
  const f = fixture(true, 'L2')
  f.start()
  const status = f.verify()
  const reviews = (['requirement', 'correctness', 'security'] as const).map(dimension => f.review(dimension))
  const before = f.read()
  expect(() => f.delivery.recordReviews([
    reviews[0]!, { ...reviews[1]!, tasteDigest: digest('unapproved') }, reviews[2]!
  ], status.revision)).toThrow('submitted current')
  expect(f.read()).toEqual(before)
  expect(() => f.delivery.recordReviews([
    { ...reviews[0]!, unexpectedContext: 'ignored?' }
  ], status.revision)).toThrow('Unsupported review')
  const recorded = f.delivery.recordReviews(reviews, status.revision)
  expect(recorded.revision).toBe(status.revision + 1)
  expect(f.read().reviews.map(review => review.revision)).toEqual([status.revision, status.revision, status.revision])
  expect(f.finalize().success).toBe(true)
})

it('resumes after verified work on another host with immutable context and fresh native proof requirements', () => {
  const f = fixture()
  const initial = f.start()
  const verified = f.verify()
  fs.unlinkSync(path.join(f.root, 'cronus.taste.json'))
  f.delivery.detach()
  const resumed = new NativeDelivery(f.root)
  let status = resumed.resume(verified.revision, { host: 'new-host', sessionId: 'new-user' })
  expect(status.taste).toEqual(initial.taste)
  expect(status.checks).toEqual([])
  status = activateDelivery(resumed)
  status = resumed.verify('reverify', status.revision)
  expect(resumed.claimCheck('new-result', 'node --test', f.root)).toBe(true)
  status = resumed.observeCheck({ invocationId: 'new-result', command: 'node --test', cwd: f.root, passed: true, output: 'Fresh observed result' })
  expect(resumed.advance({ kind: 'finalize', operationId: 'new-final', expectedRevision: status.revision }).success).toBe(true)
})

it('requires explicit run/context/revision in independent result, rejects cross-run identical product hashes and mandatory negative verdicts', () => {
  const first = fixture(true, 'L2')
  const second = fixture(true, 'L2')
  first.start()
  second.start()
  first.verify()
  const current = second.verify()
  const result = first.review()
  expect(result.inputDigest).toBe(current.inputDigest)
  expect(result.tasteDigest).toBe(current.taste!.digest)
  expect(() => second.delivery.recordReview(result, current.revision)).toThrow('submitted current runId')
  const valid = second.review()
  for (const changed of [
    { runId: undefined }, { tasteDigest: undefined }, { tasteDigest: digest('wrong') }, { revision: current.revision - 1 }
  ]) {
    expect(() => second.delivery.recordReview({ ...valid, ...changed }, current.revision)).toThrow('submitted current')
  }
  second.delivery.recordReview(second.review('requirement', false), current.revision)
  for (const dimension of ['correctness', 'security'] as const) {
    const review = second.review(dimension)
    second.delivery.recordReview(review, review.revision!)
  }
  expect(() => second.finalize()).toThrow('reviews')
  const corrected = second.review('requirement')
  second.delivery.recordReview(corrected, corrected.revision!)
  expect(second.finalize().success).toBe(true)
})

it.each(['review-state', 'review-artifact', 'check-artifact', 'signoff'] as const)('rejects %s tampering in completed tasted L2 proof', kind => {
  const f = fixture(true, 'L2')
  f.start()
  f.verify()
  for (const dimension of ['requirement', 'correctness', 'security'] as const) {
    const review = f.review(dimension)
    f.delivery.recordReview(review, review.revision!)
  }
  const final = f.finalize()
  expect(final.success).toBe(true)
  const saved = f.read()
  if (kind === 'review-state') {
    f.edit(state => { state.reviews[0]!.runId = 'run-another' })
  } else {
    const filename = path.join(f.root, kind === 'review-artifact' ? saved.reviews[0]!.artifact
      : kind === 'check-artifact' ? saved.checks[0]!.artifact! : final.finalArtifact!)
    const data = JSON.parse(fs.readFileSync(filename, 'utf8')) as Record<string, unknown>
    fs.writeFileSync(filename, JSON.stringify({ ...data,
      ...(kind === 'check-artifact' ? { output: 'Tampered native result' } : { tasteDigest: digest('wrong') })
    }))
  }
  expect(() => f.delivery.status()).toThrow()
  expect(() => new KnowledgeStore(f.root).source({ runId: final.runId, evidenceDir: '.cronus-evidence' })).toThrow()
})

it('human controls bind displayed context, never stamp independent results, expose preference notes separately', () => {
  const f = fixture()
  const rule = 'Delivery preference \u007f\u0085\u009b31m\u754c\nline\tcolumn\\u009b'
  fs.writeFileSync(path.join(f.root, 'cronus.taste.json'), JSON.stringify({
    schemaVersion: 1, profiles: { 'minimal-change': { delivery: [rule] } }
  }))
  const session = new NativeSession(f.root, 'fixture', 'human')
  session.humanCommand('start L2')
  let state = activateSession(session)
  state = session.tool('cronus_plan', {
    content: 'Declared value is implemented and checked', advisoryNotes: 'Prefer smallest complete change',
    expectedRevision: state.revision
  })
  session.humanCommand(`approve ${state.revision}`)
  state = session.tool('cronus_status', {})
  state = session.tool('cronus_implemented', { expectedRevision: state.revision })
  session.tool('cronus_verify', { expectedRevision: state.revision })
  session.before('human-value', { kind: 'shell', command: 'node --test', cwd: f.root })
  session.after('human-value', { passed: true, output: 'Observed', observedCommand: 'node --test' })
  state = session.tool('cronus_status', {})
  expect(() => session.humanCommand(`review requirement pass ${state.revision} Looks good --provenance independent-context`)).toThrow('result bridge')
  for (const dimension of ['requirement', 'correctness', 'security']) {
    session.humanCommand(`review ${dimension} pass ${session.tool('cronus_status', {}).revision} Current displayed context reviewed`)
  }
  state = session.tool('cronus_finalize', { expectedRevision: session.tool('cronus_status', {}).revision })
  expect(state.success).toBe(true)
  const original = JSON.stringify(state)
  const display = formatNativeStatus(state)
  expect(display).toContain(state.taste!.digest)
  expect(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(display)).toBe(false)
  expect(JSON.parse(display.split('\n').at(-1)!).preferences.delivery).toEqual([rule])
  expect(JSON.stringify(state)).toBe(original)
  const saved = JSON.parse(fs.readFileSync(path.join(f.root, '.cronus-evidence/runs', state.runId, 'state.json'), 'utf8')) as NativeRunState
  expect(saved.taste!.preferences.delivery).toEqual([rule])
  expect(saved.reviews.every(review => review.tasteDigest === state.taste!.digest && review.runId === state.runId)).toBe(true)
  const artifact = JSON.parse(fs.readFileSync(path.join(f.root, saved.plan!.artifact), 'utf8')) as Record<string, unknown>
  expect(artifact.content).toBe('Declared value is implemented and checked')
  expect(artifact.advisoryNotes).toBe('Prefer smallest complete change')
})

it('keeps historical source taste advisory in accepted optional knowledge, validates lineage, never creates preference artifacts', () => {
  const f = fixture()
  const start = f.start()
  const status = f.verify()
  const store = new KnowledgeStore(f.root)
  const source = { runId: status.runId, evidenceDir: '.cronus-evidence' }
  expect(store.source(source).taste).toEqual(start.taste)
  const proposed = store.propose(source, {
    claim: 'Changing executable inputs invalidates observed results because evidence binds source bytes.',
    reuseWhen: 'When editing executable checks.', reasonToKeep: 'Avoids stale evidence during later check edits.',
    evidenceRefs: [status.checks[0]!.artifact!], appliesTo: ['src/value.ts']
  }, 'proposal')
  expect(proposed.record?.sourceTaste).toEqual(start.taste)
  expect(f.finalize().success).toBe(true)
  const preview = store.preview(proposed.record!.id)
  expect(store.decide(preview.id, 'accept', preview.revision, preview.digest, 'accept', 'human:fixture').outcome).toBe('accepted')
  fs.unlinkSync(path.join(f.root, 'cronus.taste.json'))
  const found = store.lookup({ query: 'executable inputs', paths: ['src/value.ts'] })
  expect(found.records?.[0]?.sourceTaste).toEqual(start.taste)
  expect(Object.isFrozen(found.records![0]!.sourceTaste!.preferences.design)).toBe(true)
  expect(f.read().activation!.generatedPaths.some(filename => /taste|preference/.test(path.basename(filename)))).toBe(false)
  const filename = path.join(f.root, '.cronus-evidence/knowledge/records.json')
  const data = JSON.parse(fs.readFileSync(filename, 'utf8')) as { records: { sourceTaste?: unknown }[] }
  delete data.records[0]!.sourceTaste
  fs.writeFileSync(filename, JSON.stringify(data))
  expect(() => store.lookup({ query: 'executable inputs', paths: ['src/value.ts'] })).toThrow('Historical developer-taste context')
})
