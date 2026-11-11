import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { NativeDelivery, parseNativePolicy } from '../src/native.js'
import { nativeToolAction } from '../src/native/tools.js'
import { activateDelivery } from './native-fixture.js'
import type { NativeLevel, NativePolicy, NativeStatus, ReviewDimension } from '../src/native.js'

const directories: string[] = []

function fixture(level: NativeLevel = 'L1', commands = ['node --test'], includeCheckInScope = true) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-native-'))
  directories.push(root)
  fs.mkdirSync(path.join(root, '.git'))
  fs.mkdirSync(path.join(root, 'src'))
  fs.writeFileSync(path.join(root, 'src/index.ts'), 'export const value = 1\n')
  fs.writeFileSync(path.join(root, 'SPEC.md'), 'AC1: returns the expected value\n')
  fs.writeFileSync(path.join(root, 'package.json'), '{}\n')
  const policy: NativePolicy = {
    requirements: 'SPEC.md', scope: includeCheckInScope ? ['src', 'package.json'] : ['src'],
    checkInputs: ['package.json'],
    checks: commands.map((command, i) => ({ id: `test${i}`, description: 'Verifies AC1 expected value', command })),
    criteria: [{ id: 'AC1', description: 'Expected value is returned', checkIds: ['test0'] }]
  }
  const delivery = new NativeDelivery(root)
  let state = delivery.start({ level, policy, host: 'fixture', sessionId: 'session' })
  state = activateDelivery(delivery)
  const advance = (kind: 'implementation-complete' | 'finalize'): NativeStatus => {
    state = delivery.advance({ kind, operationId: `${kind}-${delivery.status().revision}`, expectedRevision: delivery.status().revision })
    return state
  }
  const ready = (): NativeStatus => {
    state = delivery.advance({ kind: 'plan', content: 'Implement AC1 and test it', operationId: 'plan', expectedRevision: state.revision })
    state = delivery.approvePlan(state.revision)
    return advance('implementation-complete')
  }
  const verify = (): NativeStatus => {
    const status = delivery.status()
    state = delivery.verify(`verify-${status.revision}`, status.revision)
    return state
  }
  const result = (index = 0, passed = true): NativeStatus => {
    const command = commands[index]!
    expect(delivery.claimCheck(`call-${index}`, command, root)).toBe(true)
    state = delivery.observeCheck({ invocationId: `call-${index}`, command, cwd: root, passed, output: 'real native result' })
    return state
  }
  return { root, policy, delivery, ready, verify, result, advance }
}

afterEach(() => {
  for (const root of directories.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

describe('host-neutral native delivery', () => {
  it('completes local delivery only after approved plan and bound native results', () => {
    const f = fixture()
    f.ready()
    expect(f.verify().success).toBe(false)
    expect(() => f.advance('finalize')).toThrow('verification')
    f.result()
    const status = f.advance('finalize')
    expect(status.success).toBe(true)
    expect(status.achieved).toBe('local_verified')
    expect(status.criteria[0]?.outcome).toBe('passed')
    expect(fs.existsSync(path.join(f.root, status.finalArtifact!))).toBe(true)
    const signoff = JSON.parse(fs.readFileSync(path.join(f.root, status.finalArtifact!), 'utf8'))
    expect(signoff.activation?.initialInventory).toMatchObject({
      host: 'fixture', sessionId: 'session',
      artifact: status.activation!.initialInventory!.artifact,
      inputDigest: status.activation!.initialInventory!.inputDigest
    })
  })

  it('cannot advance an unapproved or rejected plan', () => {
    const f = fixture()
    expect(() => f.advance('implementation-complete')).toThrow('not been approved')
    f.delivery.advance({ kind: 'plan', content: 'Unreviewed plan', operationId: 'p', expectedRevision: f.delivery.status().revision })
    expect(() => f.advance('implementation-complete')).toThrow('not been approved')
  })

  it('does not accept fabricated output without a native invocation', () => {
    const f = fixture()
    f.ready()
    f.verify()
    expect(() => f.delivery.observeCheck({
      invocationId: 'made-up', command: 'node --test', cwd: f.root, passed: true, output: 'PASS'
    })).toThrow('No matching')
    expect(f.delivery.status().success).toBe(false)
  })

  it('leaves a host-denied check pending instead of spawning beneath permissions', () => {
    const f = fixture()
    f.ready()
    const status = f.verify()
    expect(status.checks[0]?.status).toBe('pending')
    expect(status.next[0]).toContain('native shell')
    expect(f.delivery.status().success).toBe(false)
  })

  it('binds check command, invocation and worktree', () => {
    const f = fixture()
    f.ready()
    f.verify()
    expect(f.delivery.claimCheck('other', 'echo PASS', f.root)).toBe(false)
    expect(f.delivery.claimCheck('other', 'node --test', path.join(f.root, 'src'))).toBe(false)
    expect(f.delivery.claimCheck('real', 'node --test', f.root)).toBe(true)
    expect(() => f.delivery.claimCheck('real', 'node --test', f.root)).toThrow('only once')
    expect(() => f.delivery.observeCheck({
      invocationId: 'real', command: 'echo PASS', cwd: f.root, passed: true, output: 'PASS'
    })).toThrow('No matching')
  })

  it('requires all checks, not only the ones attached to an AC', () => {
    const f = fixture('L1', ['node --test', 'pnpm typecheck'])
    f.ready()
    f.verify()
    f.result()
    expect(() => f.advance('finalize')).toThrow()
    f.result(1, false)
    expect(f.delivery.status().outcome).toBe('failed')
    expect(() => f.advance('finalize')).toThrow()
  })

  it('invalidates results after dirty or new untracked product changes', () => {
    const f = fixture()
    f.ready()
    f.verify()
    f.result()
    fs.writeFileSync(path.join(f.root, 'src/new.ts'), 'export const newValue = 2')
    expect(f.delivery.status().criteria[0]?.outcome).toBe('unverified')
    expect(() => f.advance('finalize')).toThrow()
  })

  it('binds evidence to executable inputs even outside editable product scope', () => {
    const f = fixture('L1', ['node --test'], false)
    f.ready()
    f.verify()
    f.result()
    fs.writeFileSync(path.join(f.root, 'package.json'), '{"scripts":{"test":"different"}}')
    expect(() => f.advance('finalize')).toThrow()
    expect(f.delivery.status().criteria[0]?.outcome).toBe('unverified')
  })

  it('does not keep reporting a historical signoff as current after edits', () => {
    const f = fixture()
    f.ready()
    f.verify()
    f.result()
    f.advance('finalize')
    fs.writeFileSync(path.join(f.root, 'src/index.ts'), 'changed')
    expect(f.delivery.status()).toMatchObject({ success: false, outcome: 'blocked' })
  })

  it('rejects a changed requirement without rewriting its baseline', () => {
    const f = fixture()
    const before = fs.readFileSync(path.join(f.root, '.cronus-evidence/runs', f.delivery.status().runId, 'state.json'), 'utf8')
    fs.writeFileSync(path.join(f.root, 'SPEC.md'), 'Different requirement')
    expect(() => f.ready()).toThrow('Requirements changed')
    const after = fs.readFileSync(path.join(f.root, '.cronus-evidence/runs', f.delivery.status().runId, 'state.json'), 'utf8')
    expect(after).toBe(before)
  })

  it('invalidates a check if input changes while the host executes it', () => {
    const f = fixture()
    f.ready()
    f.verify()
    f.delivery.claimCheck('running', 'node --test', f.root)
    fs.writeFileSync(path.join(f.root, 'src/index.ts'), 'changed')
    expect(f.delivery.observeCheck({
      invocationId: 'running', command: 'node --test', cwd: f.root, passed: true, output: 'green'
    })).toMatchObject({ outcome: 'blocked', success: false })
  })

  it('requires renewed human approval when check scripts change', () => {
    const f = fixture()
    f.ready()
    fs.writeFileSync(path.join(f.root, 'package.json'), '{"scripts":{"test":"changed"}}')
    expect(() => f.verify()).toThrow('approve-checks')
    f.delivery.approveChecks(f.delivery.status().revision)
    expect(f.verify().checks[0]?.status).toBe('pending')
  })

  it('requires three current human/independent reviews for L2', () => {
    const f = fixture('L2')
    f.ready()
    f.verify()
    f.result()
    expect(() => f.advance('finalize')).toThrow('reviews')
    for (const dimension of ['requirement', 'correctness', 'security'] satisfies ReviewDimension[]) {
      const current = f.delivery.status()
      f.delivery.recordReview({
        dimension, passed: true, notes: 'Reviewed actual current change',
        reviewer: 'human-reviewer', provenance: 'human', inputDigest: current.inputDigest!
      }, current.revision)
    }
    expect(f.advance('finalize').achieved).toBe('review_completed')
  })

  it('does not let a failed review or old review pass finalization', () => {
    const f = fixture('L2')
    f.ready()
    f.verify()
    f.result()
    const current = f.delivery.status()
    f.delivery.recordReview({
      dimension: 'security', passed: false, notes: 'Unsafe behavior', reviewer: 'human',
      provenance: 'human', inputDigest: current.inputDigest!
    }, current.revision)
    expect(() => f.advance('finalize')).toThrow()
    expect(() => f.delivery.recordReview({
      dimension: 'security', passed: true, notes: 'Old review', reviewer: 'human',
      provenance: 'human', inputDigest: 'old'
    }, f.delivery.status().revision)).toThrow('current')
  })

  it('uses one worktree lock despite different evidence destinations or cwd aliases', () => {
    const f = fixture()
    const other = new NativeDelivery(path.join(f.root, 'src'))
    expect(() => other.start({
      level: 'L1', policy: { ...f.policy, evidenceDir: '.different-evidence' }, host: 'second', sessionId: 'other'
    })).toThrow('already owns')
    expect(() => other.approvePlan(0)).toThrow('Another host')
  })

  it('recovers explicitly after release and refuses live-owner takeover', () => {
    const f = fixture()
    f.ready()
    const other = new NativeDelivery(f.root)
    expect(() => other.resume(f.delivery.status().revision)).toThrow('still live')
    f.delivery.detach()
    expect(other.resume(other.status().revision).activation?.capabilities.find(c => c.name === 'blocking-guard')?.status).toBe('pending')
    expect(() => f.delivery.verify('stale-owner', other.status().revision)).toThrow('Another host')
  })

  it('does not replay interrupted verification until human reconciles prior side effects', () => {
    const f = fixture()
    f.ready()
    f.verify()
    f.delivery.claimCheck('interrupted', 'node --test', f.root)
    const ownerPath = path.join(f.root, '.cronus-evidence/control/writer/owner.json')
    const owner = JSON.parse(fs.readFileSync(ownerPath, 'utf8')) as { released: boolean }
    owner.released = true
    fs.writeFileSync(ownerPath, JSON.stringify(owner))
    const restarted = new NativeDelivery(f.root)
    let status = restarted.resume(restarted.status().revision)
    expect(status.checks[0]?.status).toBe('unverified')
    expect(() => restarted.verify('unsafe-retry', status.revision)).toThrow('reconcile')
    expect(restarted.guard({ kind: 'shell', command: 'node --test' })).toContain('reconciliation')
    status = restarted.reconcile(status.revision)
    status = activateDelivery(restarted)
    expect(restarted.verify('approved-retry', status.revision).checks[0]?.status).toBe('pending')
  })

  it('preserves uncertain running work until native cancellation settles', () => {
    const f = fixture()
    f.ready()
    f.verify()
    f.delivery.claimCheck('running', 'node --test', f.root)
    expect(f.delivery.cancel().outcome).toBe('cancelling')
    expect(() => f.delivery.detach()).toThrow('settle')
    const status = f.delivery.observeCheck({
      invocationId: 'running', command: 'node --test', cwd: f.root, passed: true, output: 'late success'
    })
    expect(status).toMatchObject({ outcome: 'cancelled', success: false })
  })

  it('starts a new run after a terminal run without losing old evidence', () => {
    const f = fixture()
    const old = f.delivery.status().runId
    f.delivery.cancel()
    const next = new NativeDelivery(f.root).start({ level: 'L1', policy: f.policy, host: 'new', sessionId: 'new' })
    expect(next.runId).not.toBe(old)
    expect(fs.existsSync(path.join(f.root, '.cronus-evidence/runs', old, 'state.json'))).toBe(true)
  })

  it('handles repeated requests idempotently and rejects payload/revision conflicts', () => {
    const f = fixture()
    const request = { kind: 'plan' as const, content: 'Plan', operationId: 'once', expectedRevision: f.delivery.status().revision }
    const result = f.delivery.advance(request)
    expect(f.delivery.advance(request).revision).toBe(result.revision)
    expect(() => f.delivery.advance({ ...request, content: 'Different' })).toThrow('different request')
    expect(() => f.delivery.approvePlan(0)).toThrow('Refresh')
  })

  it('blocks unsupported/mutating tools and path escapes but not ordinary inactive sessions', () => {
    const f = fixture()
    expect(f.delivery.guard({ kind: 'unknown' })).toContain('Unclassified')
    expect(f.delivery.guard({ kind: 'write', paths: ['src/index.ts'] })).toContain('Approve')
    f.ready()
    expect(f.delivery.guard({ kind: 'write', paths: ['src/index.ts'] })).toBeUndefined()
    expect(f.delivery.guard({ kind: 'write', paths: ['package.json'] })).toBeUndefined()
    expect(f.delivery.guard({ kind: 'write', paths: ['README.md'] })).toContain('outside')
    expect(f.delivery.guard({ kind: 'read', paths: ['.env'] })).toContain('protected')
    expect(() => f.delivery.guard({ kind: 'write', paths: ['../escape'] })).toThrow('escapes')
    expect(f.delivery.guard({ kind: 'shell', command: 'rm -rf src' })).toContain('exact pending')
    f.delivery.cancel()
    expect(f.delivery.guard({ kind: 'unknown' })).toBeUndefined()
  })

  it('blocks recursive content searches over protected descendants without blocking listings or scoped files', () => {
    const f = fixture()
    f.delivery.cancel()
    const delivery = new NativeDelivery(f.root)
    delivery.start({
      level: 'L1', policy: { ...f.policy, protectedPaths: ['src/private'] },
      host: 'fixture', sessionId: 'search'
    })
    expect(delivery.guard(nativeToolAction('grep', {}, f.root))).toContain('protected')
    expect(delivery.guard(nativeToolAction('grep', { path: 'src' }, f.root))).toContain('protected')
    expect(delivery.guard(nativeToolAction('grep', { path: 'src/index.ts' }, f.root))).toBeUndefined()
    expect(delivery.guard(nativeToolAction('ls', {}, f.root))).toBeUndefined()
    delivery.cancel()
  })

  it('rejects symlink scope, output overlap, malformed state, and missing requirements', () => {
    const f = fixture()
    fs.symlinkSync(os.tmpdir(), path.join(f.root, 'src/link'))
    expect(() => f.delivery.status()).toThrow('Symlinked')
    fs.unlinkSync(path.join(f.root, 'src/link'))
    expect(() => new NativeDelivery(f.root).start({
      level: 'L1', policy: { ...f.policy, evidenceDir: 'src/evidence' }, host: 'fixture', sessionId: 's'
    })).toThrow('overlap')
    const status = f.delivery.status()
    fs.writeFileSync(path.join(f.root, '.cronus-evidence/runs', status.runId, 'state.json'), '{"schemaVersion":999}')
    expect(() => f.delivery.status()).toThrow('Unsupported')
  })

  it('rejects empty checks, missing criterion mappings, and unsupported levels', () => {
    const f = fixture()
    expect(() => parseNativePolicy({ ...f.policy, checks: [] })).toThrow('non-empty')
    expect(() => parseNativePolicy({ ...f.policy, criteria: [{ id: 'AC', description: 'x', checkIds: ['unknown'] }] })).toThrow('unknown check')
    expect(() => parseNativePolicy({ ...f.policy, checkInputs: [] })).toThrow('non-empty')
  })
})
