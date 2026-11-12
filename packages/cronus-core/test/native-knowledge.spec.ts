import { afterEach, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { NativeSession, isRecord, parseNativePolicy, previewNativeStart } from '../src/native.js'
import type { KnowledgeResult } from '../src/native.js'
import { activateSession } from './native-fixture.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

function fixture(mode: 'off' | 'suggest' | 'legacy' = 'suggest', evidenceDir = '.cronus-evidence') {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-knowledge-session-')))
  roots.push(root)
  fs.mkdirSync(path.join(root, '.git'))
  fs.mkdirSync(path.join(root, 'src'))
  fs.writeFileSync(path.join(root, 'src/index.ts'), 'export const value = 2')
  fs.writeFileSync(path.join(root, 'SPEC.md'), 'AC: returns the expected value')
  fs.writeFileSync(path.join(root, 'package.json'), '{}')
  const policy = {
    requirements: 'SPEC.md', scope: ['src', 'package.json'], checkInputs: ['package.json'], evidenceDir,
    checks: [{ id: 'value', description: 'AC expected value', command: 'node --test' }],
    criteria: [{ id: 'AC', description: 'Expected value', checkIds: ['value'] }],
    ...(mode !== 'legacy' ? { knowledge: { mode } } : {})
  }
  fs.writeFileSync(path.join(root, 'cronus.native.json'), JSON.stringify(policy))
  const session = new NativeSession(root, 'fixture', 'knowledge-session')
  const ready = () => {
    session.humanCommand('start L1')
    let state = activateSession(session)
    state = session.tool('cronus_plan', { content: 'Verify the declared value check', expectedRevision: state.revision })
    session.humanCommand(`approve ${state.revision}`)
    state = session.tool('cronus_status', {})
    state = session.tool('cronus_implemented', { expectedRevision: state.revision })
    session.tool('cronus_verify', { expectedRevision: state.revision })
    expect(session.before('value-call', { kind: 'shell', command: 'node --test', cwd: root })).toBeUndefined()
    session.after('value-call', { passed: true, output: 'Value check observed at the canonical worktree', observedCommand: 'node --test' })
    return session.tool('cronus_status', {})
  }
  const candidate = () => ({
    claim: 'Changing executable inputs invalidates the observed value result even when the check command is unchanged.',
    reuseWhen: 'When adjusting the value check configuration during another native delivery.',
    reasonToKeep: 'Avoids trusting evidence bound to an older executable definition rather than repeating that debugging work.',
    evidenceRefs: [session.tool('cronus_status', {}).checks[0]!.artifact!],
    appliesTo: ['src/index.ts', 'package.json']
  })
  const propose = (operationId = 'knowledge-proposal') => session.knowledgeTool({
    action: 'propose', content: JSON.stringify(candidate()),
    expectedRevision: session.tool('cronus_status', {}).revision, operationId
  })
  const finalize = () => session.tool('cronus_finalize', { expectedRevision: session.tool('cronus_status', {}).revision })
  const lookup = (paths = ['src/index.ts']) => session.knowledgeTool({
    action: 'lookup', content: JSON.stringify({ query: 'executable inputs', paths })
  })
  return { root, policy, session, ready, candidate, propose, finalize, lookup }
}

function id(result: KnowledgeResult): string {
  if (!result.record) throw new Error('Expected a knowledge record')
  return result.record.id
}

function decision(session: NativeSession, recordId: string, action = 'accept') {
  const preview = session.previewHumanCommand(`knowledge inspect ${recordId}`)
  if (!isRecord(preview) || typeof preview.revision !== 'number' || typeof preview.digest !== 'string') {
    throw new Error('Invalid knowledge preview')
  }
  return `knowledge ${action} ${recordId} ${preview.revision} ${preview.digest}`
}

it.each(['legacy', 'off', 'suggest'] as const)('completes without any knowledge file or forced recap in mode %s', mode => {
  const f = fixture(mode)
  f.ready()
  expect(f.finalize().success).toBe(true)
  expect(fs.existsSync(path.join(f.root, '.cronus-evidence/knowledge'))).toBe(false)
  expect(f.session.active).toBe(false)
})

it('keeps old policies disabled and exposes the effective start authorization policy', () => {
  const f = fixture('legacy')
  expect(parseNativePolicy(f.policy).knowledge).toBeUndefined()
  expect(previewNativeStart(f.root).knowledge).toEqual({ mode: 'off' })
  f.ready()
  expect(() => f.propose()).toThrow('Enable knowledge')
  expect(fs.existsSync(path.join(f.root, '.cronus-evidence/knowledge'))).toBe(false)
  expect(f.finalize().success).toBe(true)
})

it.each([{}, { mode: 'auto' }, { mode: 'suggest', root: '../elsewhere' }])('rejects unsupported knowledge policy %j', knowledge => {
  const f = fixture()
  expect(() => parseNativePolicy({ ...f.policy, knowledge })).toThrow('Knowledge policy')
})

it('proposes after observed checks, finalizes independently, then accepts through human authority', () => {
  const f = fixture()
  const checked = f.ready()
  const proposed = f.propose()
  expect(proposed.outcome).toBe('proposed')
  expect(f.session.tool('cronus_status', {}).activation?.generatedPaths).toContain('.cronus-evidence/knowledge/records.json')
  expect(f.lookup().records).toEqual([])
  expect(() => f.session.humanCommand(decision(f.session, id(proposed)))).toThrow()
  const final = f.finalize()
  expect(final.success).toBe(true)
  const artifact = path.join(f.root, final.finalArtifact!)
  const before = fs.readFileSync(artifact, 'utf8')
  const command = decision(f.session, id(proposed))
  expect(f.session.humanCommand(command).outcome).toBe('accepted')
  expect(f.session.humanCommand(command).outcome).toBe('accepted')
  expect(() => f.lookup()).toThrow('explicit human knowledge open')
  expect(f.session.humanCommand(`knowledge open ${checked.runId}`).outcome).toBe('maintenance-opened')
  expect(f.lookup().records?.map(record => record.id)).toEqual([id(proposed)])
  expect(fs.readFileSync(artifact, 'utf8')).toBe(before)
  expect(f.session.tool('cronus_status', {}).success).toBe(true)
})

it('rejects knowledge tool use before activation, before verification, or through a forged decision action', () => {
  const f = fixture()
  expect(() => f.session.knowledgeTool({ action: 'accept', content: '{}' })).toThrow('only propose or lookup')
  expect(() => f.lookup()).toThrow('explicit human')
  f.session.humanCommand('start L1')
  expect(() => f.lookup()).toThrow('activation')
  activateSession(f.session)
  expect(() => f.session.knowledgeTool({
    action: 'propose', content: '{}', expectedRevision: f.session.tool('cronus_status', {}).revision
  })).toThrow('verification')
})

it('rejects stale proposal revisions and malformed content without invalidating verified delivery', () => {
  const f = fixture()
  const checked = f.ready()
  expect(() => f.session.knowledgeTool({
    action: 'propose', content: JSON.stringify(f.candidate()), expectedRevision: checked.revision - 1
  })).toThrow('Refresh status')
  expect(() => f.session.knowledgeTool({
    action: 'propose', content: '{invalid', expectedRevision: checked.revision
  })).toThrow('must be JSON')
  expect(f.finalize().success).toBe(true)
  expect(fs.existsSync(path.join(f.root, '.cronus-evidence/knowledge'))).toBe(false)
})

it('surfaces a knowledge storage failure without changing the delivery outcome or revision', () => {
  const f = fixture()
  const checked = f.ready()
  const blocked = path.join(f.root, '.cronus-evidence/knowledge')
  fs.writeFileSync(blocked, 'Not a directory')
  expect(() => f.propose()).toThrow()
  expect(f.session.tool('cronus_status', {}).revision).toBe(checked.revision)
  fs.unlinkSync(blocked)
  expect(f.finalize().success).toBe(true)
})

it('replays the identical original proposal without advancing delivery or writing the store twice', () => {
  const f = fixture()
  const checked = f.ready()
  const request = {
    action: 'propose', content: JSON.stringify(f.candidate()),
    expectedRevision: checked.revision, operationId: 'original-proposal'
  }
  const proposed = f.session.knowledgeTool(request)
  const current = f.session.tool('cronus_status', {})
  const storeFile = path.join(f.root, '.cronus-evidence/knowledge/records.json')
  const bytes = fs.readFileSync(storeFile, 'utf8')
  expect(f.session.knowledgeTool(request)).toEqual(proposed)
  expect(f.session.tool('cronus_status', {}).revision).toBe(current.revision)
  expect(fs.readFileSync(storeFile, 'utf8')).toBe(bytes)
  expect(() => f.session.knowledgeTool({ ...request, content: JSON.stringify({ ...f.candidate(), claim: 'Different claim' }) })).toThrow('different request')
  expect(f.finalize().success).toBe(true)
})

it('skips a routine recap without a store or a delivery receipt', () => {
  const f = fixture()
  const checked = f.ready()
  const result = f.session.knowledgeTool({
    action: 'propose', expectedRevision: checked.revision, operationId: 'routine-recap',
    content: JSON.stringify({
      ...f.candidate(), claim: 'All tests passed.',
      reuseWhen: 'After completing this task.', reasonToKeep: 'Summary of this task only.'
    })
  })
  expect(result.outcome).toBe('skipped')
  expect(f.session.tool('cronus_status', {}).revision).toBe(checked.revision)
  expect(fs.existsSync(path.join(f.root, '.cronus-evidence/knowledge'))).toBe(false)
  expect(f.finalize().success).toBe(true)
})

it('does not authorize scope expansion or ordinary native access to the knowledge store', () => {
  const f = fixture()
  f.ready()
  expect(() => f.lookup(['SPEC.md'])).toThrow('outside the authorized')
  expect(() => f.lookup(['../elsewhere'])).toThrow()
  expect(f.session.before('store-read', {
    kind: 'read', paths: [path.join(f.root, '.cronus-evidence/knowledge/records.json')]
  })).toContain('protected')
  expect(f.session.before('store-write', {
    kind: 'write', paths: [path.join(f.root, '.cronus-evidence/knowledge/records.json')]
  })).toContain('protected')
  expect(() => f.session.knowledgeTool({ action: 'lookup', content: '{"query":"inputs","paths":[],"unexpected":true}' })).toThrow('requires query and paths')
})

it('revokes terminal and maintenance authority on close, shutdown and a new managed start', () => {
  const f = fixture()
  const checked = f.ready()
  f.finalize()
  expect(() => f.propose()).toThrow('explicit human')
  f.session.humanCommand(`knowledge open ${checked.runId}`)
  expect(f.lookup().records).toEqual([])
  f.session.humanCommand('knowledge close')
  expect(() => f.lookup()).toThrow('explicit human')
  f.session.humanCommand(`knowledge open ${checked.runId}`)
  f.session.shutdown()
  expect(() => f.lookup()).toThrow('explicit human')
  f.session.humanCommand(`knowledge open ${checked.runId}`)
  f.session.humanCommand('start L1')
  expect(() => f.session.humanCommand(`knowledge open ${checked.runId}`)).toThrow('Release managed work')
  f.session.humanCommand('cancel')
  expect(() => f.lookup()).toThrow('explicit human')
})

it('supports explicit late proposals and original-run decisions after the owner points at another run', () => {
  const f = fixture('suggest', '.custom-evidence')
  const original = f.ready()
  f.finalize()
  f.session.humanCommand(`knowledge open ${original.runId} .custom-evidence`)
  const proposed = f.propose()
  expect(proposed.outcome).toBe('proposed')
  f.session.humanCommand('knowledge close')
  const other = new NativeSession(f.root, 'other-host', 'other-session')
  other.humanCommand('start L1')
  const current = other.tool('cronus_status', {})
  const currentFile = path.join(f.root, '.custom-evidence/runs', current.runId, 'state.json')
  const before = fs.readFileSync(currentFile, 'utf8')
  expect(f.session.humanCommand(decision(f.session, id(proposed))).outcome).toBe('accepted')
  expect(fs.readFileSync(currentFile, 'utf8')).toBe(before)
  f.session.humanCommand(`knowledge open ${original.runId} .custom-evidence`)
  expect(f.lookup().records?.map(record => record.id)).toEqual([id(proposed)])
  other.shutdown()
})

it('rejects an approval whose candidate snapshot changed and excludes rejected or deprecated records', () => {
  const f = fixture()
  const checked = f.ready()
  const proposed = f.propose()
  f.finalize()
  const oldAccept = decision(f.session, id(proposed))
  expect(f.session.humanCommand(decision(f.session, id(proposed), 'reject')).outcome).toBe('rejected')
  expect(() => f.session.humanCommand(oldAccept)).toThrow()
  f.session.humanCommand(`knowledge open ${checked.runId}`)
  expect(f.lookup().records).toEqual([])
})
