import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { KnowledgeStore } from '../src/native/knowledge.js'
import type { KnowledgeCandidate } from '../src/native/knowledge.js'
import { NativeDelivery } from '../src/native/delivery.js'
import { activateDelivery } from './native-fixture.js'
import { isRecord } from '../src/native/contracts.js'

const directories: string[] = []

function worktree(suffix = ''): string {
  const root = path.resolve(`.knowledge-test-${randomUUID()}${suffix}`)
  fs.mkdirSync(path.join(root, '.git'), { recursive: true })
  fs.mkdirSync(path.join(root, 'src'))
  fs.writeFileSync(path.join(root, 'src/index.ts'), 'export const value = 1\n')
  directories.push(root)
  return fs.realpathSync(root)
}

function verified(level: 'L1' | 'L2' = 'L1', evidenceDir = '.cronus-evidence', existingRoot?: string) {
  const root = existingRoot ?? worktree()
  fs.writeFileSync(path.join(root, 'SPEC.md'), 'AC1: value is returned')
  fs.writeFileSync(path.join(root, 'package.json'), '{}')
  const delivery = new NativeDelivery(root)
  delivery.start({
    level, host: 'test-host', sessionId: 'test-session',
    policy: {
      requirements: 'SPEC.md', scope: ['src'], checkInputs: ['package.json'],
      evidenceDir,
      checks: [{ id: 'test', description: 'Returns value', command: 'node --test' }],
      criteria: [{ id: 'AC1', description: 'Value returned', checkIds: ['test'] }]
    }
  })
  activateDelivery(delivery)
  delivery.advance({ kind: 'plan', content: 'Bound input digests guard verification evidence', operationId: 'plan', expectedRevision: delivery.status().revision })
  delivery.approvePlan(delivery.status().revision)
  delivery.advance({ kind: 'implementation-complete', operationId: 'impl', expectedRevision: delivery.status().revision })
  delivery.verify('verify', delivery.status().revision)
  delivery.claimCheck('native-check', 'node --test', root)
  delivery.observeCheck({ invocationId: 'native-check', command: 'node --test', cwd: root, passed: true, output: 'Value returned' })
  const source = { runId: delivery.status().runId, evidenceDir }
  const candidate: KnowledgeCandidate = {
    claim: 'Bind verification evidence to input digests to detect changes before signoff.',
    reuseWhen: 'When native verification results outlive edits to scoped product inputs.',
    reasonToKeep: 'This avoids reusing stale evidence across separate delivery stages.',
    evidenceRefs: [delivery.status().checks[0]!.artifact!],
    appliesTo: ['src']
  }
  return {
    root, delivery, source, candidate, store: new KnowledgeStore(root),
    complete: () => delivery.advance({ kind: 'finalize', operationId: 'finalize', expectedRevision: delivery.status().revision })
  }
}

function jsonObject(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error('Expected fixture object')
  return value
}

function mutateJSON(filename: string, change: (data: Record<string, unknown>) => void): void {
  const data = jsonObject(JSON.parse(fs.readFileSync(filename, 'utf8')) as unknown)
  change(data)
  fs.writeFileSync(filename, JSON.stringify(data))
}

function statePath(f: ReturnType<typeof verified>): string {
  return path.join(f.root, f.source.evidenceDir, 'runs', f.source.runId, 'state.json')
}

function accepted(f = verified()) {
  const proposed = f.store.propose(f.source, f.candidate, 'propose')
  if (!proposed.record) throw new Error('Expected proposal')
  f.complete()
  const preview = f.store.preview(proposed.record.id)
  const result = f.store.decide(preview.id, 'accept', preview.revision, preview.digest, 'accept', 'human:test')
  if (!result.record) throw new Error('Expected accepted reference')
  return { ...f, record: result.record, preview, proposed }
}

afterEach(() => {
  vi.restoreAllMocks()
  for (const root of directories.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

describe('project reference knowledge', () => {
  it('does not create storage while constructing or searching an empty project', () => {
    const root = worktree()
    const store = new KnowledgeStore(root)
    expect(store.lookup({ query: 'input digest', paths: ['src'] })).toEqual({ outcome: 'found', records: [] })
    expect(fs.existsSync(path.join(root, '.cronus-evidence'))).toBe(false)
  })

  it('proposes reusable reference data bound to observed checks without accepting it', () => {
    const f = verified()
    const result = f.store.propose(f.source, f.candidate, 'propose')
    expect(result.outcome).toBe('proposed')
    expect(result.record).toMatchObject({ status: 'proposed', revision: 1, source: f.source, claim: f.candidate.claim })
    expect(result.record?.sourceInputDigest).toMatch(/^[a-f0-9]{64}$/)
    expect(result.record?.evidenceBindings).toContainEqual({ path: f.candidate.evidenceRefs[0], digest: expect.stringMatching(/^[a-f0-9]{64}$/) })
    expect(f.store.lookup({ query: 'verification evidence', paths: ['src'] }).records).toEqual([])
    expect(fs.existsSync(path.join(f.root, '.cronus-evidence/knowledge/records.json'))).toBe(true)
  })

  it('accepts only human-approved exact completed content and finds applicable reference data', () => {
    const f = verified()
    const proposed = f.store.propose(f.source, f.candidate, 'propose')
    if (!proposed.record) throw new Error('Expected proposal')
    const id = proposed.record.id
    const active = f.store.preview(id)
    expect(() => f.store.decide(id, 'accept', active.revision, active.digest, 'accept-active', 'human:test')).toThrow('completed')
    f.complete()
    const finalBefore = fs.readFileSync(path.join(f.root, f.delivery.status().finalArtifact!), 'utf8')
    const preview = f.store.preview(id)
    expect(f.store.preview(id)).toEqual(preview)
    expect(preview.source).toMatchObject({ source: f.source, outcome: 'completed', signoff: { path: f.delivery.status().finalArtifact! } })
    const accepted = f.store.decide(id, 'accept', preview.revision, preview.digest, 'accept', 'human:test')
    expect(accepted.record).toMatchObject({ status: 'accepted', revision: 2, decisions: [{ action: 'accept', actor: 'human:test', revision: 2, operationId: 'accept' }] })
    expect(accepted.record?.sourceInputDigest).toBe(proposed.record.sourceInputDigest)
    expect(f.store.lookup({ query: 'verification evidence', paths: ['src/index.ts'] }).records?.map(record => record.id)).toEqual([id])
    expect(fs.readFileSync(path.join(f.root, f.delivery.status().finalArtifact!), 'utf8')).toBe(finalBefore)
  })

  it('keeps no file or skipped history when no candidate or routine recap is offered', () => {
    const f = verified()
    expect(f.store.propose(f.source, null, 'no-candidate').outcome).toBe('skipped')
    expect(f.store.propose(f.source, { ...f.candidate, claim: 'All tests passed.' }, 'routine').outcome).toBe('skipped')
    expect(f.store.propose(f.source, { ...f.candidate, reasonToKeep: 'For reference.' }, 'no-reuse').outcome).toBe('skipped')
    expect(fs.existsSync(path.join(f.root, '.cronus-evidence/knowledge'))).toBe(false)
  })

  it('keeps general reusable insight even when its wording mentions passed tests', () => {
    const f = verified()
    expect(f.store.propose(f.source, {
      ...f.candidate, claim: 'Tests passed because native evidence requires input-digest binding when verification spans product edits.'
    }, 'insight').outcome).toBe('proposed')
  })

  it('accepts concise Chinese reuse conditions instead of demanding filler to pass a length gate', () => {
    const f = verified()
    const candidate = {
      ...f.candidate,
      claim: '输入变化后必须重新验证，旧摘要不能作为当前证据。',
      reuseWhen: '修改输入时',
      reasonToKeep: '避免误用旧证据'
    }
    const proposed = f.store.propose(f.source, candidate, 'concise-insight')
    expect(proposed.outcome).toBe('proposed')
    if (!proposed.record) throw new Error('Expected concise insight')
    f.complete()
    const preview = f.store.preview(proposed.record.id)
    f.store.decide(preview.id, 'accept', preview.revision, preview.digest, 'concise-accept', 'human:test')
    expect(f.store.lookup({ query: '旧摘要', paths: ['src'] }).records?.map(record => record.id)).toEqual([proposed.record.id])
  })

  it('skips an ordinary Chinese completion recap without creating knowledge storage', () => {
    const f = verified()
    expect(f.store.propose(f.source, {
      ...f.candidate, claim: '测试通过。', reuseWhen: '本次任务结束时', reasonToKeep: '任务总结'
    }, 'routine-chinese').outcome).toBe('skipped')
    expect(fs.existsSync(path.join(f.root, '.cronus-evidence/knowledge'))).toBe(false)
  })

  it('replays exact proposal and human decision operations after revisions advance', () => {
    const f = accepted()
    const originalProposal = new KnowledgeStore(f.root).propose(f.source, f.candidate, 'propose')
    expect(originalProposal).toEqual(f.proposed)
    expect(new KnowledgeStore(f.root).decide(f.record.id, 'accept', f.preview.revision, f.preview.digest, 'accept', 'human:test').record).toEqual(f.record)
    expect(() => f.store.propose(f.source, { ...f.candidate, claim: 'Different reusable knowledge.' }, 'propose')).toThrowError(expect.objectContaining({ code: 'OPERATION_CONFLICT' }))
    expect(() => f.store.decide(f.record.id, 'reject', f.preview.revision, f.preview.digest, 'accept', 'human:test')).toThrowError(expect.objectContaining({ code: 'OPERATION_CONFLICT' }))
    expect(() => f.store.propose(f.source, null, 'propose')).toThrowError(expect.objectContaining({ code: 'OPERATION_CONFLICT' }))
  })

  it('does not reuse a receipt to hide corrupted source evidence', () => {
    const f = accepted()
    fs.unlinkSync(path.join(f.root, f.candidate.evidenceRefs[0]!))
    expect(() => f.store.propose(f.source, f.candidate, 'propose')).toThrowError(expect.objectContaining({ code: 'INVALID_RECORD' }))
    expect(() => f.store.decide(f.record.id, 'accept', f.preview.revision, f.preview.digest, 'accept', 'human:test')).toThrowError(expect.objectContaining({ code: 'INVALID_RECORD' }))
  })

  it('revalidates immutable artifact bytes before replaying successful proposal receipts', () => {
    const f = accepted()
    mutateJSON(path.join(f.root, f.candidate.evidenceRefs[0]!), data => { data.output = 'Different artifact bytes with matching check metadata' })
    expect(() => f.store.propose(f.source, f.candidate, 'propose')).toThrowError(expect.objectContaining({ code: 'STALE_EVIDENCE' }))
  })

  it('deduplicates normalized content without overwriting accepted reference or writing history', () => {
    const f = accepted()
    const filename = path.join(f.root, '.cronus-evidence/knowledge/records.json')
    const before = fs.readFileSync(filename, 'utf8')
    const result = f.store.propose(f.source, { ...f.candidate, claim: `  ${f.candidate.claim.toUpperCase()}  ` }, 'duplicate')
    expect(result).toMatchObject({ outcome: 'duplicate', record: { id: f.record.id, status: 'accepted' } })
    expect(fs.readFileSync(filename, 'utf8')).toBe(before)
  })

  it('preserves the exact canonical identity of a whitespace-suffixed worktree', () => {
    const f = accepted(verified('L1', '.cronus-evidence', worktree(' ')))
    expect(f.store.source(f.source).outcome).toBe('completed')
    expect(f.store.lookup({ query: 'input digests', paths: ['src'] }).records?.map(record => record.id)).toEqual([f.record.id])
  })

  it('permits fresh evidence to re-propose a lesson whose previous applicability became stale', () => {
    const old = accepted()
    fs.writeFileSync(path.join(old.root, 'src/index.ts'), 'export const value = 2\n')
    const fresh = verified('L1', '.cronus-evidence', old.root)
    const proposed = fresh.store.propose(fresh.source, fresh.candidate, 'refreshed-proposal')
    expect(proposed.outcome).toBe('proposed')
    if (!proposed.record) throw new Error('Expected a refreshed proposal')
    expect(proposed.record.id).not.toBe(old.record.id)
    fresh.complete()
    const preview = fresh.store.preview(proposed.record.id)
    fresh.store.decide(preview.id, 'accept', preview.revision, preview.digest, 'refreshed-accept', 'human:test')
    const found = fresh.store.lookup({ query: 'input digests', paths: ['src'] })
    expect(found.records?.map(record => record.id)).toEqual([proposed.record.id])
    expect(found.warnings?.join(' ')).toContain(old.record.id)
  })

  it('permits a new proposal after explicit deprecation without silently restoring the old record', () => {
    const f = accepted()
    const preview = f.store.preview(f.record.id)
    f.store.decide(preview.id, 'deprecate', preview.revision, preview.digest, 'deprecate', 'human:test')
    const proposed = f.store.propose(f.source, f.candidate, 'new-proposal')
    expect(proposed.outcome).toBe('proposed')
    expect(proposed.record?.id).not.toBe(f.record.id)
    expect(f.store.lookup({ query: 'input digests', paths: ['src'] }).records).toEqual([])
  })

  it('retains original inventory provenance when a resumed host supplies fresh verification', () => {
    const f = verified()
    f.delivery.detach()
    const resumed = new NativeDelivery(f.root)
    resumed.resume(f.delivery.status().revision, { host: 'resumed-host', sessionId: 'resumed-session' })
    activateDelivery(resumed)
    resumed.verify('resumed-verify', resumed.status().revision)
    resumed.claimCheck('resumed-check', 'node --test', f.root)
    resumed.observeCheck({ invocationId: 'resumed-check', command: 'node --test', cwd: f.root, passed: true, output: 'Fresh resumed result' })
    const candidate = { ...f.candidate, evidenceRefs: [resumed.status().checks[0]!.artifact!] }
    const proposed = f.store.propose(f.source, candidate, 'resumed-proposal')
    expect(proposed.outcome).toBe('proposed')
    if (!proposed.record) throw new Error('Expected resumed proposal')
    resumed.advance({ kind: 'finalize', expectedRevision: resumed.status().revision, operationId: 'resumed-finalize' })
    const preview = f.store.preview(proposed.record.id)
    expect(preview.source.outcome).toBe('completed')
    expect(f.store.decide(preview.id, 'accept', preview.revision, preview.digest, 'resumed-accept', 'human:resumed').outcome).toBe('accepted')
  })

  it('keeps legitimate source revision transitions separate from immutable evidence', () => {
    const f = verified()
    const result = f.store.propose(f.source, f.candidate, 'propose')
    if (!result.record) throw new Error('Expected proposal')
    mutateJSON(statePath(f), state => {
      state.revision = Number(state.revision) + 1
      const activation = jsonObject(state.activation)
      if (!Array.isArray(activation.generatedPaths)) throw new Error('Expected registered artifacts')
      activation.generatedPaths.push('.cronus-evidence/knowledge/records.json')
    })
    f.complete()
    const preview = f.store.preview(result.record.id)
    expect(f.store.decide(preview.id, 'accept', preview.revision, preview.digest, 'accept', 'human:test').outcome).toBe('accepted')
  })

  it.each([
    ['extra fields', { permissions: ['execute'] }],
    ['empty claim', { claim: '' }],
    ['oversized claim', { claim: 'x'.repeat(2_001) }],
    ['oversized reuse condition', { reuseWhen: 'x'.repeat(1_001) }],
    ['oversized reason', { reasonToKeep: 'x'.repeat(1_001) }],
    ['empty evidence', { evidenceRefs: [] }],
    ['oversized evidence array', { evidenceRefs: Array.from({ length: 25 }, (_, i) => `evidence/${i}`) }],
    ['empty applicability', { appliesTo: [] }],
    ['sparse applicability', { appliesTo: Array<unknown>(1) }],
    ['sparse evidence', { evidenceRefs: Array<unknown>(1) }],
    ['duplicate applicability', { appliesTo: ['src', 'src'] }],
    ['oversized applicability array', { appliesTo: Array.from({ length: 25 }, (_, i) => `src/${i}`) }],
    ['non-string content', { claim: 123 }],
    ['null reuse condition', { reuseWhen: null }]
  ])('rejects runtime metadata: %s', (_name, changes) => {
    const f = verified()
    expect(() => f.store.propose(f.source, { ...f.candidate, ...changes }, 'bad')).toThrow()
    expect(fs.existsSync(path.join(f.root, '.cronus-evidence/knowledge'))).toBe(false)
  })

  it.each(['src/../src', '/src', 'src\\index.ts', '.git', '.env', 'src/.env.local', '.cronus-evidence', 'SPEC.md', 'unrelated'])(
    'rejects traversing/protected/out-of-policy applicability %s', appliesTo => {
      const f = verified()
      expect(() => f.store.propose(f.source, { ...f.candidate, appliesTo: [appliesTo] }, 'bad-path')).toThrow()
    }
  )

  it.each(['token=synthetic-sensitive-value', `ghp_${'a'.repeat(36)}`, `sk-${'b'.repeat(25)}`, '-----BEGIN PRIVATE KEY-----\nfixture-only\n-----END PRIVATE KEY-----'])(
    'refuses sensitive content without persisting original input', secret => {
      const f = verified()
      expect(() => f.store.propose(f.source, { ...f.candidate, claim: secret }, 'secret')).toThrowError(expect.objectContaining({ code: 'SENSITIVE_CONTENT' }))
      expect(() => f.store.propose(f.source, f.candidate, secret)).toThrow()
      expect(fs.existsSync(path.join(f.root, '.cronus-evidence/knowledge'))).toBe(false)
    }
  )

  it.each(['state.json', 'made-up.json', '../../.git/config', 'https://example.invalid/PASS', '.env'])(
    'does not treat arbitrary %s as observed evidence', relative => {
      const f = verified()
      const evidence = relative.includes('://') || relative === '.env' ? relative : `${f.source.evidenceDir}/runs/${f.source.runId}/${relative}`
      expect(() => f.store.propose(f.source, { ...f.candidate, evidenceRefs: [evidence] }, 'fabricated')).toThrow()
    }
  )

  it('rejects fabricated scalar PASS, missing evidence, and a stale bound native check', () => {
    const f = verified()
    const evidence = path.join(f.root, f.candidate.evidenceRefs[0]!)
    const original = fs.readFileSync(evidence, 'utf8')
    mutateJSON(evidence, data => { data.invocationId = 'made-up-pass' })
    expect(() => f.store.propose(f.source, f.candidate, 'fabricated')).toThrowError(expect.objectContaining({ code: 'INVALID_EVIDENCE' }))
    fs.writeFileSync(evidence, original)
    fs.unlinkSync(evidence)
    expect(() => f.store.propose(f.source, f.candidate, 'missing')).toThrowError(expect.objectContaining({ code: 'INVALID_RECORD' }))
    fs.writeFileSync(evidence, original)
    fs.writeFileSync(path.join(f.root, 'src/index.ts'), 'changed after verification')
    expect(() => f.store.propose(f.source, f.candidate, 'stale')).toThrowError(expect.objectContaining({ code: 'STALE_EVIDENCE' }))
  })

  it.each(['missing-probe', 'fake-denial', 'changed-inventory'])(
    'validates registered activation provenance instead of %s scalar readiness', kind => {
      const f = verified()
      const activation = f.delivery.status().activation!
      if (kind === 'missing-probe') fs.unlinkSync(path.join(f.root, activation.probes[0]!.artifact!))
      if (kind === 'fake-denial') mutateJSON(path.join(f.root, activation.probes[0]!.artifact!), data => { data.output = 'PASSED' })
      if (kind === 'changed-inventory') mutateJSON(path.join(f.root, activation.initialInventory!.artifact), data => { data.host = 'unrelated-host' })
      expect(() => f.store.propose(f.source, f.candidate, 'activation-provenance')).toThrow()
    }
  )

  it.each(['failed', 'cancelled', 'cancelling', 'blocked', 'unfinished', 'recovery'])(
    'requires verified source rather than %s source', kind => {
      const f = verified()
      mutateJSON(statePath(f), state => {
        if (kind === 'unfinished') delete state.verifiedInputDigest
        else if (kind === 'recovery') state.recoveryPending = true
        else state.outcome = kind
      })
      expect(() => f.store.propose(f.source, f.candidate, 'unverified')).toThrowError(expect.objectContaining({ code: 'UNVERIFIED_SOURCE' }))
      expect(fs.existsSync(path.join(f.root, '.cronus-evidence/knowledge'))).toBe(false)
    }
  )

  it.each(['schema', 'root', 'run', 'evidence', 'policy', 'activation', 'checks', 'timestamp'])(
    'rejects malformed saved source %s', kind => {
      const f = verified()
      mutateJSON(statePath(f), state => {
        if (kind === 'schema') state.schemaVersion = 1
        if (kind === 'root') state.root = path.join(f.root, 'src')
        if (kind === 'run') state.id = `run-${randomUUID()}`
        if (kind === 'evidence') state.evidenceRoot = path.join(f.root, 'elsewhere')
        if (kind === 'policy') jsonObject(state.policy).scope = ['.git']
        if (kind === 'activation') delete state.activation
        if (kind === 'checks') state.checks = { passed: true }
        if (kind === 'timestamp') state.updatedAt = 'not a date'
      })
      expect(() => f.store.source(f.source)).toThrow()
    }
  )

  it('rejects unknown source fields and unsafe source locations rather than accepting arbitrary state paths', () => {
    const f = verified()
    expect(() => f.store.source(Object.assign({}, f.source, { statePath: statePath(f) }))).toThrowError(expect.objectContaining({ code: 'INVALID_INPUT' }))
    expect(() => f.store.source({ ...f.source, evidenceDir: '../outside' })).toThrowError(expect.objectContaining({ code: 'INVALID_PATH' }))
    expect(() => f.store.source({ ...f.source, evidenceDir: '.git' })).toThrowError(expect.objectContaining({ code: 'INVALID_PATH' }))
    expect(() => f.store.source({ ...f.source, runId: '../../outside' })).toThrow()
  })

  it('accepts approved plan as linkage evidence but never an unregistered copy', () => {
    const f = verified()
    const plan = f.delivery.status().plan!.artifact
    expect(f.store.propose(f.source, { ...f.candidate, evidenceRefs: [plan] }, 'plan-reference').outcome).toBe('proposed')
    const fake = `${f.source.evidenceDir}/runs/${f.source.runId}/check-${randomUUID()}.json`
    fs.copyFileSync(path.join(f.root, f.candidate.evidenceRefs[0]!), path.join(f.root, fake))
    expect(() => f.store.propose(f.source, { ...f.candidate, evidenceRefs: [fake] }, 'unregistered')).toThrowError(expect.objectContaining({ code: 'INVALID_EVIDENCE' }))
  })

  it('rejects symlinked evidence and dangling store paths', () => {
    const f = verified()
    const evidence = path.join(f.root, f.candidate.evidenceRefs[0]!)
    fs.unlinkSync(evidence)
    fs.symlinkSync(path.join(f.root, 'SPEC.md'), evidence)
    expect(() => f.store.propose(f.source, f.candidate, 'symlink')).toThrowError(expect.objectContaining({ code: 'INVALID_PATH' }))
    fs.mkdirSync(path.join(f.root, '.cronus-evidence/knowledge'))
    fs.symlinkSync(path.join(f.root, 'missing.json'), path.join(f.root, '.cronus-evidence/knowledge/records.json'))
    expect(() => f.store.lookup({ query: 'verification', paths: ['src'] })).toThrowError(expect.objectContaining({ code: 'INVALID_PATH' }))
  })

  it('rejects symlinked source state, applicability, and store ancestors', () => {
    const f = verified()
    fs.symlinkSync(path.join(f.root, 'src/index.ts'), path.join(f.root, 'src/link.ts'))
    expect(() => f.store.propose(f.source, { ...f.candidate, appliesTo: ['src/link.ts'] }, 'symlink-input')).toThrowError(expect.objectContaining({ code: 'INVALID_PATH' }))
    fs.unlinkSync(path.join(f.root, 'src/link.ts'))
    const state = statePath(f)
    fs.renameSync(state, `${state}.original`)
    fs.symlinkSync(`${state}.original`, state)
    expect(() => f.store.source(f.source)).toThrowError(expect.objectContaining({ code: 'INVALID_PATH' }))
    fs.mkdirSync(path.join(f.root, 'other'))
    fs.symlinkSync(path.join(f.root, 'other'), path.join(f.root, '.cronus-evidence/knowledge'))
    expect(() => new KnowledgeStore(f.root)).toThrowError(expect.objectContaining({ code: 'INVALID_PATH' }))
  })

  it('refuses to steal another writer lock or mutate storage during contention', () => {
    const f = verified()
    const lock = path.join(f.root, '.cronus-evidence/knowledge/writer.lock')
    fs.mkdirSync(path.dirname(lock))
    fs.writeFileSync(lock, 'another writer owns this')
    expect(() => f.store.propose(f.source, f.candidate, 'locked')).toThrowError(expect.objectContaining({ code: 'CONFLICT' }))
    expect(fs.readFileSync(lock, 'utf8')).toBe('another writer owns this')
    expect(fs.existsSync(path.join(path.dirname(lock), 'records.json'))).toBe(false)
    fs.unlinkSync(lock)
    expect(f.store.propose(f.source, f.candidate, 'locked').outcome).toBe('proposed')
  })

  it('reports write faults, preserves atomic record/receipt integrity, and permits retry', () => {
    const f = verified()
    const rename = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('Synthetic write failure') })
    expect(() => f.store.propose(f.source, f.candidate, 'fault')).toThrowError(expect.objectContaining({ code: 'STORAGE_ERROR' }))
    rename.mockRestore()
    expect(fs.existsSync(path.join(f.root, '.cronus-evidence/knowledge/records.json'))).toBe(false)
    expect(fs.readdirSync(path.join(f.root, '.cronus-evidence/knowledge'))).toEqual([])
    expect(new KnowledgeStore(f.root).propose(f.source, f.candidate, 'fault').outcome).toBe('proposed')
    expect(f.store.propose(f.source, f.candidate, 'fault').outcome).toBe('proposed')
  })

  it('leaves someone else replacement lock intact after finishing its own atomic write', () => {
    const f = verified()
    const lock = path.join(f.root, '.cronus-evidence/knowledge/writer.lock')
    const rename = fs.renameSync.bind(fs)
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      rename(from, to)
      if (String(to).endsWith('/knowledge/records.json')) {
        rename(lock, `${lock}.previous`)
        fs.writeFileSync(lock, 'new writer')
      }
    })
    expect(f.store.propose(f.source, f.candidate, 'replace-lock').outcome).toBe('proposed')
    expect(fs.readFileSync(lock, 'utf8')).toBe('new writer')
  })

  it('rejects stale human target revision and changed source snapshot before deciding', () => {
    const f = verified()
    const proposed = f.store.propose(f.source, f.candidate, 'propose')
    if (!proposed.record) throw new Error('Expected proposal')
    const beforeCompletion = f.store.preview(proposed.record.id)
    f.complete()
    expect(() => f.store.decide(beforeCompletion.id, 'accept', beforeCompletion.revision, beforeCompletion.digest, 'old-preview', 'human:test')).toThrowError(expect.objectContaining({ code: 'STALE_PREVIEW' }))
    const preview = f.store.preview(proposed.record.id)
    f.store.decide(preview.id, 'accept', preview.revision, preview.digest, 'accept', 'human:test')
    expect(() => f.store.decide(preview.id, 'reject', preview.revision, preview.digest, 'stale-revision', 'human:test')).toThrowError(expect.objectContaining({ code: 'STALE_REVISION' }))
  })

  it('binds exact candidate content rather than accepting changed text during human confirmation', () => {
    const f = accepted()
    const preview = f.store.preview(f.record.id)
    mutateJSON(path.join(f.root, '.cronus-evidence/knowledge/records.json'), data => {
      if (!Array.isArray(data.records)) throw new Error('Expected records')
      jsonObject(data.records[0]).claim = 'Use different evidence without input digest binding.'
    })
    expect(() => f.store.decide(preview.id, 'deprecate', preview.revision, preview.digest, 'tampered', 'human:test')).toThrowError(expect.objectContaining({ code: 'STALE_PREVIEW' }))
  })

  it('refuses mutated evidence even when JSON remains valid and check fields still match', () => {
    const f = verified()
    const proposed = f.store.propose(f.source, f.candidate, 'propose')
    if (!proposed.record) throw new Error('Expected proposal')
    f.complete()
    const preview = f.store.preview(proposed.record.id)
    mutateJSON(path.join(f.root, f.candidate.evidenceRefs[0]!), data => { data.output = 'Changed but still matching native result metadata' })
    expect(() => f.store.preview(preview.id)).toThrowError(expect.objectContaining({ code: 'STALE_EVIDENCE' }))
    expect(() => f.store.decide(preview.id, 'accept', preview.revision, preview.digest, 'changed', 'human:test')).toThrowError(expect.objectContaining({ code: 'STALE_EVIDENCE' }))
  })

  it.each(['input', 'criteria', 'checks', 'level', 'activation', 'missing'])(
    'requires consistent finalized signoff %s, never a scalar success field', kind => {
      const f = verified()
      f.complete()
      const filename = path.join(f.root, f.delivery.status().finalArtifact!)
      if (kind === 'missing') fs.unlinkSync(filename)
      else mutateJSON(filename, data => {
        if (kind === 'input') data.inputDigest = '0'.repeat(64)
        if (kind === 'criteria') data.criteria = [{ outcome: 'passed' }]
        if (kind === 'checks') data.checks = [{ status: 'passed' }]
        if (kind === 'level') data.level = 'L2'
        if (kind === 'activation') data.activation = { passed: true }
      })
      expect(() => f.store.source(f.source)).toThrow()
      expect(() => f.store.propose(f.source, f.candidate, 'bad-signoff')).toThrow()
    }
  )

  it('retains immutable accepted signoff binding after human confirmation', () => {
    const f = accepted()
    mutateJSON(path.join(f.root, f.delivery.status().finalArtifact!), data => { data.assurance = 'Changed assurance text after acceptance' })
    expect(() => f.store.lookup({ query: 'verification', paths: ['src'] })).toThrowError(expect.objectContaining({ code: 'STALE_EVIDENCE' }))
  })

  it('can reject incomplete or failed proposals but never accept failed local delivery', () => {
    const f = verified()
    const proposed = f.store.propose(f.source, f.candidate, 'propose')
    if (!proposed.record) throw new Error('Expected proposal')
    mutateJSON(statePath(f), state => { state.outcome = 'failed' })
    const preview = f.store.preview(proposed.record.id)
    expect(() => f.store.decide(preview.id, 'accept', preview.revision, preview.digest, 'no-accept', 'human:test')).toThrowError(expect.objectContaining({ code: 'UNVERIFIED_SOURCE' }))
    expect(f.store.decide(preview.id, 'reject', preview.revision, preview.digest, 'reject', 'human:test').outcome).toBe('rejected')
    expect(f.store.lookup({ query: 'verification', paths: ['src'] }).records).toEqual([])
  })

  it('deprecates accepted references, audits actor, and disallows unsupported transitions', () => {
    const f = accepted()
    const preview = f.store.preview(f.record.id)
    expect(() => f.store.decide(preview.id, 'reject', preview.revision, preview.digest, 'bad-transition', 'human:test')).toThrowError(expect.objectContaining({ code: 'INVALID_DECISION' }))
    expect(() => f.store.decide(preview.id, 'deprecate', preview.revision, preview.digest, 'bad-actor', 'token=fixture-value')).toThrowError(expect.objectContaining({ code: 'SENSITIVE_CONTENT' }))
    const result = f.store.decide(preview.id, 'deprecate', preview.revision, preview.digest, 'deprecate', 'human:maintainer')
    expect(result.record?.decisions.map(decision => decision.actor)).toEqual(['human:test', 'human:maintainer'])
    expect(f.store.lookup({ query: 'verification', paths: ['src'] }).records).toEqual([])
    expect(f.store.decide(preview.id, 'deprecate', preview.revision, preview.digest, 'deprecate', 'human:maintainer')).toEqual(result)
    expect(f.store.decide(f.record.id, 'accept', f.preview.revision, f.preview.digest, 'accept', 'human:test').record).toEqual(f.record)
  })

  it('excludes irrelevant paths, unmatched text, and scoped stale references, not unrelated edits', () => {
    const f = accepted()
    expect(f.store.lookup({ query: 'verification', paths: ['package.json'] }).records).toEqual([])
    expect(f.store.lookup({ query: 'astronomy galaxies', paths: ['src'] }).records).toEqual([])
    fs.writeFileSync(path.join(f.root, 'unrelated.txt'), 'Unrelated product change')
    expect(f.store.lookup({ query: 'verification', paths: ['src'] }).records?.map(record => record.id)).toEqual([f.record.id])
    fs.writeFileSync(path.join(f.root, 'src/index.ts'), 'Current scoped product changed')
    expect(f.store.lookup({ query: 'verification', paths: ['src'] })).toMatchObject({ outcome: 'found', records: [], warnings: [expect.stringContaining('Stale')] })
    expect(f.store.source(f.source)).toMatchObject({ outcome: 'completed' })
  })

  it('does not mistake fresh snapshots of edited historical inputs for applicable evidence', () => {
    const f = verified()
    f.complete()
    fs.writeFileSync(path.join(f.root, 'src/index.ts'), 'Post-signoff edits')
    const proposed = f.store.propose(f.source, f.candidate, 'historical')
    expect(proposed).toMatchObject({ outcome: 'proposed', record: { applicabilityVerified: false }, warnings: [expect.stringContaining('Historical')] })
    if (!proposed.record) throw new Error('Expected historical proposal')
    const preview = f.store.preview(proposed.record.id)
    expect(f.store.decide(preview.id, 'accept', preview.revision, preview.digest, 'human-maintenance', 'human:test').outcome).toBe('accepted')
    expect(f.store.lookup({ query: 'verification', paths: ['src'] }).records).toEqual([])
  })

  it('supports explicit old-run maintenance and identity dedup across new worktree owners', () => {
    const f = accepted()
    const newer = verified('L1', '.cronus-evidence', f.root)
    expect(newer.source.runId).not.toBe(f.source.runId)
    expect(newer.store.source(f.source)).toMatchObject({ source: f.source, outcome: 'completed' })
    const result = newer.store.propose(newer.source, newer.candidate, 'cross-task')
    expect(result).toMatchObject({ outcome: 'duplicate', record: { id: f.record.id } })
    expect(newer.store.lookup({ query: 'verification', paths: ['src'] }).records?.map(record => record.id)).toEqual([f.record.id])
  })

  it('uses fixed project store even when the approved source uses a custom evidence directory', () => {
    const f = accepted(verified('L1', '.saved-evidence'))
    expect(f.store.source(f.source)).toMatchObject({ outcome: 'completed', source: { evidenceDir: '.saved-evidence' } })
    expect(fs.existsSync(path.join(f.root, '.cronus-evidence/knowledge/records.json'))).toBe(true)
    expect(fs.existsSync(path.join(f.root, '.saved-evidence/knowledge'))).toBe(false)
    expect(f.store.lookup({ query: 'verification', paths: ['src'] }).records?.length).toBe(1)
  })

  it('uses current human reviews as evidence and requires all L2 signoff dimensions', () => {
    const f = verified('L2')
    const review = (dimension: 'requirement' | 'correctness' | 'security') => f.delivery.recordReview({
      dimension, passed: true, notes: 'Input-bound independent verification requirement met',
      reviewer: 'human:test', provenance: 'human', inputDigest: f.delivery.status().inputDigest!
    }, f.delivery.status().revision)
    review('requirement')
    const state = jsonObject(JSON.parse(fs.readFileSync(statePath(f), 'utf8')) as unknown)
    if (!Array.isArray(state.reviews)) throw new Error('Expected saved reviews')
    const evidence = jsonObject(state.reviews[0]).artifact
    if (typeof evidence !== 'string') throw new Error('Expected human review artifact')
    const proposed = f.store.propose(f.source, { ...f.candidate, evidenceRefs: [evidence] }, 'human-review')
    if (!proposed.record) throw new Error('Expected review proposal')
    expect(() => f.complete()).toThrow()
    review('correctness')
    review('security')
    f.complete()
    const preview = f.store.preview(proposed.record.id)
    expect(f.store.decide(preview.id, 'accept', preview.revision, preview.digest, 'accept', 'human:test').outcome).toBe('accepted')
  })

  it('surfaces related candidates for human comparison rather than replacing accepted claims', () => {
    const f = accepted()
    const result = f.store.propose(f.source, { ...f.candidate, claim: 'Bind verification evidence to different input digests when source scope changes.' }, 'new-version')
    expect(result).toMatchObject({ outcome: 'proposed', warnings: [expect.stringContaining(f.record.id)] })
    expect(f.store.lookup({ query: 'verification', paths: ['src'] }).records?.map(record => record.id)).toEqual([f.record.id])
  })

  it.each(['invalid-json', 'unsupported-schema', 'malformed-records', 'missing-receipts', 'corrupt-binding'])(
    'throws on %s store rather than silently returning no references', kind => {
      const f = accepted()
      const filename = path.join(f.root, '.cronus-evidence/knowledge/records.json')
      if (kind === 'invalid-json') fs.writeFileSync(filename, '{')
      else mutateJSON(filename, data => {
        if (kind === 'unsupported-schema') data.schemaVersion = 99
        if (kind === 'malformed-records') data.records = {}
        if (kind === 'missing-receipts') delete data.receipts
        if (kind === 'corrupt-binding') {
          if (!Array.isArray(data.records)) throw new Error('Expected records')
          jsonObject(data.records[0]).evidenceBindings = []
        }
      })
      expect(() => f.store.lookup({ query: 'verification', paths: ['src'] })).toThrow()
    }
  )

  it.skipIf(process.platform === 'win32').each(['store', 'source', 'artifact'])(
    'rejects writerless %s FIFOs without blocking or modifying peer files', kind => {
      const f = verified()
      if (kind === 'store') f.store.propose(f.source, f.candidate, 'fifo-propose')
      const filename = kind === 'store' ? path.join(f.root, '.cronus-evidence/knowledge/records.json')
        : kind === 'source' ? statePath(f) : path.join(f.root, f.candidate.evidenceRefs[0]!)
      const peer = kind === 'source' ? path.join(f.root, f.candidate.evidenceRefs[0]!) : statePath(f)
      const before = fs.readFileSync(peer)
      fs.unlinkSync(filename)
      execFileSync('mkfifo', [filename])
      const fifo = fs.lstatSync(filename)
      const script = `
        const { KnowledgeStore } = await import(${JSON.stringify(new URL('../dist/native/knowledge.js', import.meta.url).href)})
        const store = new KnowledgeStore(process.argv[1])
        try {
          if (process.argv[3] === 'store') store.lookup({ query: 'verification', paths: ['src'] })
          else store.source(JSON.parse(process.argv[2]))
        } catch (error) {
          process.stdout.write(JSON.stringify({ code: error.code, message: error.message }))
        }
      `
      const result = spawnSync(process.execPath, ['--input-type=module', '-e', script, f.root, JSON.stringify(f.source), kind], {
        timeout: 1200, encoding: 'utf8', maxBuffer: 10_000
      })
      expect(result.error).toBeUndefined()
      expect(result.status).toBe(0)
      expect(result.stderr).toBe('')
      expect(result.stdout).toBe(JSON.stringify({ code: 'INVALID_RECORD', message: 'Source/store artifact must be a safe regular file' }))
      expect(fs.lstatSync(filename).isFIFO()).toBe(true)
      expect(fs.lstatSync(filename).ino).toBe(fifo.ino)
      expect(fs.readFileSync(peer).equals(before)).toBe(true)
    }
  )

  it.each(['store', 'source', 'artifact'])('rejects invalid UTF-8 in %s JSON without changing bytes', kind => {
    const f = verified()
    const filename = kind === 'store' ? path.join(f.root, '.cronus-evidence/knowledge/records.json')
      : kind === 'source' ? statePath(f) : path.join(f.root, f.candidate.evidenceRefs[0]!)
    if (kind === 'store') {
      f.store.propose(f.source, { ...f.candidate, claim: f.candidate.claim + ' \ufffd' }, 'utf8-propose')
    } else {
      mutateJSON(filename, data => { data.encodingProbe = '\ufffd' })
    }
    const read = () => kind === 'store'
      ? f.store.lookup({ query: 'verification', paths: ['src'] }) : f.store.source(f.source)
    expect(read).not.toThrow()
    const valid = fs.readFileSync(filename)
    const marker = Buffer.from('\ufffd', 'utf8')
    const offset = valid.indexOf(marker)
    expect(offset).toBeGreaterThanOrEqual(0)
    const invalid = Buffer.concat([valid.subarray(0, offset), Buffer.from([0xff]), valid.subarray(offset + marker.length)])
    fs.writeFileSync(filename, invalid)
    expect(read).toThrowError(expect.objectContaining({
      code: 'INVALID_RECORD', message: 'Source/store artifact must contain valid UTF-8'
    }))
    expect(fs.readFileSync(filename).equals(invalid)).toBe(true)
  })

  it('preserves Unicode and literal replacement characters in accepted knowledge JSON', () => {
    const f = verified()
    f.candidate.claim += ' \u754c \ud83d\ude80 \ufffd'
    const a = accepted(f)
    const filename = path.join(a.root, '.cronus-evidence/knowledge/records.json')
    const before = fs.readFileSync(filename)
    expect(a.store.preview(a.record.id).record.claim).toBe(f.candidate.claim)
    expect(a.store.lookup({ query: 'verification', paths: ['src'] }).records?.map(record => record.claim)).toEqual([f.candidate.claim])
    expect(fs.readFileSync(filename).equals(before)).toBe(true)
  })

  it('validates bounded lookup and unknown record/decision identifiers', () => {
    const f = verified()
    expect(() => f.store.lookup({ query: '', paths: ['src'] })).toThrow()
    expect(() => f.store.lookup({ query: 'x'.repeat(301), paths: ['src'] })).toThrow()
    expect(() => f.store.lookup({ query: 'verification', paths: [] })).toThrow()
    expect(() => f.store.lookup({ query: 'verification', paths: ['.git'] })).toThrow()
    expect(() => f.store.preview('knowledge-missing')).toThrowError(expect.objectContaining({ code: 'NOT_FOUND' }))
    expect(() => f.store.decide('knowledge-missing', 'accept', 1, '0'.repeat(64), 'missing', 'human:test')).toThrowError(expect.objectContaining({ code: 'NOT_FOUND' }))
  })

  it('surfaces scoped filesystem failures as typed delivery errors rather than swallowing them', () => {
    const f = verified()
    vi.spyOn(fs, 'readdirSync').mockImplementationOnce(() => { throw new Error('Synthetic scoped read fault') })
    expect(() => f.store.propose(f.source, f.candidate, 'read-fault')).toThrowError(expect.objectContaining({ code: 'STORAGE_ERROR' }))
    expect(fs.existsSync(path.join(f.root, '.cronus-evidence/knowledge'))).toBe(false)
  })

  it('does not allow accepted source policy scope to drift outside its immutable binding', () => {
    const f = accepted()
    mutateJSON(statePath(f), state => { jsonObject(state.policy).scope = ['src', 'package.json'] })
    expect(() => f.store.lookup({ query: 'verification', paths: ['src'] })).toThrowError(expect.objectContaining({ code: 'STALE_EVIDENCE' }))
  })

  it('bounds search output without imposing retention quotas on accepted records', () => {
    const f = verified()
    f.complete()
    const ids: string[] = []
    for (let i = 0; i < 10; i++) {
      const result = f.store.propose(f.source, {
        ...f.candidate, claim: `Reference ${i}: verification input digests prevent stale evidence. ${'Scoped reference context. '.repeat(60)}`
      }, `proposal-${i}`)
      if (!result.record) throw new Error('Expected proposal')
      const preview = f.store.preview(result.record.id)
      f.store.decide(preview.id, 'accept', preview.revision, preview.digest, `accept-${i}`, 'human:test')
      ids.push(preview.id)
    }
    for (const id of ids) expect(f.store.preview(id).record.status).toBe('accepted')
    const result = f.store.lookup({ query: 'verification', paths: ['src'] })
    expect(result.records?.length).toBeGreaterThan(0)
    expect(result.records!.length).toBeLessThanOrEqual(8)
    expect(JSON.stringify(result.records).length).toBeLessThan(24_000)
    expect(result.warnings).toContainEqual(expect.stringContaining('budget'))
    expect(f.store.lookup({ query: 'verification', paths: ['src'] })).toEqual(result)
  })
})
