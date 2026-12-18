import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { NativeDelivery, parseNativePolicy } from '../src/native.js'
import { nativeToolAction } from '../src/native/tools.js'
import { scopedPath } from '../src/native/storage.js'
import { activateDelivery } from './native-fixture.js'
import type { NativeLevel, NativePolicy, NativeRunState, NativeStatus, ReviewDimension } from '../src/native.js'

const directories: string[] = []

function worktree() {
  const root = fs.mkdtempSync(path.resolve('.cronus-native-'))
  directories.push(root)
  fs.mkdirSync(path.join(root, '.git'))
  fs.mkdirSync(path.join(root, 'src'))
  fs.writeFileSync(path.join(root, 'src/index.ts'), 'export const value = 1\n')
  fs.writeFileSync(path.join(root, 'SPEC.md'), 'AC1: returns the expected value\n')
  fs.writeFileSync(path.join(root, 'package.json'), '{}\n')
  return root
}

function fixture(level: NativeLevel = 'L1', commands = ['node --test'], includeCheckInScope = true) {
  const root = worktree()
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
  vi.restoreAllMocks()
  for (const root of directories.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

describe('host-neutral native delivery', () => {
  it.each([
    { scope: ['./src'], checkInputs: ['src'] },
    { scope: ['src'], checkInputs: ['./src'] },
    { scope: ['./src/./'], checkInputs: ['src//'] },
    { scope: ['src'], checkInputs: ['src'], protectedPaths: ['./private'] }
  ])('finalizes delivery with accepted relative policy spelling: %j', paths => {
    const root = worktree()
    fs.writeFileSync(path.join(root, 'src/check.cjs'), "require('node:assert/strict').equal(1 + 1, 2)\n")
    const policy: NativePolicy = {
      requirements: './SPEC.md', ...paths,
      checks: [{ id: 'test', command: 'node src/check.cjs', description: 'AC1' }],
      criteria: [{ id: 'AC1', description: 'Expected value', checkIds: ['test'] }]
    }
    fs.writeFileSync(path.join(root, 'cronus.native.json'), JSON.stringify(policy))
    const delivery = new NativeDelivery(root)
    let state = delivery.start({ level: 'L1', policy, policyPath: './cronus.native.json', host: 'fixture', sessionId: 'relative-paths' })
    state = activateDelivery(delivery)
    state = delivery.advance({ kind: 'plan', content: 'Verify AC1', operationId: 'plan', expectedRevision: state.revision })
    state = delivery.approvePlan(state.revision)
    state = delivery.advance({ kind: 'implementation-complete', operationId: 'implemented', expectedRevision: state.revision })
    state = delivery.verify('verify', state.revision)
    const inputDigest = state.inputDigest
    expect(delivery.claimCheck('check', 'node src/check.cjs', root)).toBe(true)
    const output = execFileSync(process.execPath, ['src/check.cjs'], { cwd: root, encoding: 'utf8' })
    state = delivery.observeCheck({ invocationId: 'check', command: 'node src/check.cjs', cwd: root, passed: true, output })
    expect(state.checks[0]?.status).toBe('passed')
    expect(delivery.status().inputDigest).toBe(inputDigest)
    expect(delivery.advance({ kind: 'finalize', operationId: 'final', expectedRevision: state.revision }).success).toBe(true)
    expect(delivery.status().success).toBe(true)
    const saved = JSON.parse(fs.readFileSync(path.join(root, '.cronus-evidence/runs', state.runId, 'state.json'), 'utf8'))
    expect(saved.policy).toEqual(policy)
    expect(saved.policyPath).toBe('./cronus.native.json')
  })

  it.each(['scope', 'checkInputs'] as const)('keeps whole-worktree %s spelling unsupported', field => {
    const root = worktree()
    const policy: NativePolicy = {
      requirements: 'SPEC.md', scope: ['src'], checkInputs: ['package.json'], [field]: ['.'],
      checks: [{ id: 'test', command: 'node --test', description: 'AC1' }],
      criteria: [{ id: 'AC1', description: 'Expected value', checkIds: ['test'] }]
    }
    expect(() => new NativeDelivery(root).start({ level: 'L1', policy, host: 'fixture', sessionId: 'root-path' }))
      .toThrow('entire worktree')
  })

  it.each(['delete', 'tamper'])('blocks %s check evidence before and after signoff', mode => {
    for (const completed of [false, true]) {
      const f = fixture()
      f.ready()
      f.verify()
      const verified = f.result()
      if (completed) expect(f.advance('finalize').success).toBe(true)
      const filename = path.join(f.root, verified.checks[0]!.artifact!)
      if (mode === 'delete') fs.unlinkSync(filename)
      else {
        const artifact = JSON.parse(fs.readFileSync(filename, 'utf8'))
        fs.writeFileSync(filename, JSON.stringify({ ...artifact, output: 'changed observation' }))
      }
      expect(f.delivery.status()).toMatchObject({ success: false, checks: [{ status: 'unverified' }] })
      if (completed) expect(f.delivery.status().outcome).toBe('blocked')
      else expect(() => f.advance('finalize')).toThrow('verification')
    }
  })

  it('binds executable check-input bits without binding content-only permission bits', () => {
    const f = fixture('L1', ['./check.sh'])
    f.delivery.cancel()
    fs.writeFileSync(path.join(f.root, 'check.sh'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    const delivery = new NativeDelivery(f.root)
    let state = delivery.start({
      level: 'L1', policy: { ...f.policy, checkInputs: ['check.sh', 'package.json'] },
      host: 'fixture', sessionId: 'executable'
    })
    state = activateDelivery(delivery)
    state = delivery.advance({ kind: 'plan', content: 'Plan', operationId: 'plan', expectedRevision: state.revision })
    state = delivery.approvePlan(state.revision)
    state = delivery.advance({ kind: 'implementation-complete', operationId: 'implemented', expectedRevision: state.revision })
    state = delivery.verify('verify', state.revision)
    delivery.claimCheck('check', './check.sh', f.root)
    state = delivery.observeCheck({ invocationId: 'check', command: './check.sh', cwd: f.root, passed: true, output: 'ok' })
    fs.chmodSync(path.join(f.root, 'package.json'), 0o600)
    expect(delivery.status().checks[0]?.status).toBe('passed')
    fs.chmodSync(path.join(f.root, 'check.sh'), 0o644)
    expect(delivery.status().checks[0]?.status).toBe('unverified')
    expect(() => delivery.advance({ kind: 'finalize', operationId: 'final', expectedRevision: state.revision })).toThrow('verification')
    expect(() => delivery.verify('retry', state.revision)).toThrow('approve-checks')
    state = delivery.approveChecks(state.revision)
    expect(delivery.verify('approved', state.revision).checks[0]?.status).toBe('pending')
  })

  it('removes only an unpublished start lock after evidence publication fails', () => {
    const f = fixture()
    f.delivery.cancel()
    const previousOwner = fs.readFileSync(path.join(f.root, '.cronus-evidence/control/writer/owner.json'), 'utf8')
    fs.writeFileSync(path.join(f.root, 'evidence-file'), 'not a directory')
    const replacement = new NativeDelivery(f.root)
    expect(() => replacement.start({
      level: 'L1', policy: { ...f.policy, evidenceDir: 'evidence-file' }, host: 'fixture', sessionId: 'replacement'
    })).toThrow()
    expect(fs.readFileSync(path.join(f.root, '.cronus-evidence/control/writer/owner.json'), 'utf8')).toBe(previousOwner)
    const freshRoot = worktree()
    fs.writeFileSync(path.join(freshRoot, 'evidence-file'), 'not a directory')
    const delivery = new NativeDelivery(freshRoot)
    const input = { level: 'L1' as const, policy: { ...f.policy, evidenceDir: 'evidence-file' }, host: 'fixture', sessionId: 'fresh' }
    expect(() => delivery.start(input)).toThrow()
    expect(fs.existsSync(path.join(freshRoot, '.cronus-evidence/control/writer'))).toBe(false)
    fs.unlinkSync(path.join(freshRoot, 'evidence-file'))
    expect(delivery.start(input).outcome).toBe('active')
  })

  it('retains published ownership when its directory fsync fails after rename', () => {
    const root = worktree()
    const policy: NativePolicy = {
      requirements: 'SPEC.md', scope: ['src'], checkInputs: ['package.json'],
      checks: [{ id: 'test', command: 'node --test', description: 'AC1' }],
      criteria: [{ id: 'AC1', description: 'Expected value', checkIds: ['test'] }]
    }
    const delivery = new NativeDelivery(root)
    const rename = fs.renameSync.bind(fs)
    const fsync = fs.fsyncSync.bind(fs)
    let ownerRenamed = false
    vi.spyOn(fs, 'renameSync').mockImplementation((source, target) => {
      rename(source, target)
      if (String(target).endsWith('/writer/owner.json')) ownerRenamed = true
    })
    vi.spyOn(fs, 'fsyncSync').mockImplementation(fd => {
      if (ownerRenamed) throw new Error('injected owner directory fsync failure')
      fsync(fd)
    })
    expect(() => delivery.start({ level: 'L1', policy, host: 'fixture', sessionId: 'late-failure' })).toThrow('fsync')
    vi.restoreAllMocks()
    expect(delivery.status().outcome).toBe('active')
    delivery.detach()
    const next = new NativeDelivery(root)
    expect(next.resume(next.status().revision).outcome).toBe('active')
  })

  it('rejects dangling symlinks and preserves genuine absent paths', () => {
    const f = fixture()
    fs.symlinkSync('../../outside.txt', path.join(f.root, 'src/link'))
    expect(() => scopedPath(f.root, 'src/link')).toThrow('Symlinked')
    expect(() => f.delivery.status()).toThrow('Symlinked')
    expect(scopedPath(f.root, 'src/absent/file.ts')).toBe(path.join(f.root, 'src/absent/file.ts'))
  })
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

  it('rejects invalid native check durations before publication and permits a valid retry', () => {
    const f = fixture()
    f.ready()
    const status = f.verify()
    expect(f.delivery.claimCheck('timed', 'node --test', f.root)).toBe(true)
    const runRoot = path.join(f.root, '.cronus-evidence/runs', status.runId)
    const stateFile = path.join(runRoot, 'state.json')
    const before = fs.readFileSync(stateFile)
    const artifacts = fs.readdirSync(runRoot, { recursive: true }).sort()
    for (const durationMs of [NaN, Infinity, -1, Number.MAX_VALUE, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => f.delivery.observeCheck({
        invocationId: 'timed', command: 'node --test', cwd: f.root,
        passed: true, output: 'Observed result', durationMs
      })).toThrow('durationMs')
      expect(fs.readFileSync(stateFile).equals(before)).toBe(true)
      expect(fs.readdirSync(runRoot, { recursive: true }).sort()).toEqual(artifacts)
      expect(f.delivery.status().checks[0]?.status).toBe('running')
    }
    const result = f.delivery.observeCheck({
      invocationId: 'timed', command: 'node --test', cwd: f.root,
      passed: true, output: 'Observed result', durationMs: 0.5
    })
    expect(result.checks[0]).toMatchObject({ status: 'passed', durationMs: 0.5 })
    expect(result.totalDurationMs).toBe(0.5)
    expect(f.advance('finalize').success).toBe(true)
  })

  it('rejects malformed saved native durations instead of dropping or accepting them', () => {
    const f = fixture()
    f.ready()
    f.verify()
    f.result()
    const status = f.advance('finalize')
    expect(status.outcome).toBe('completed')
    const stateFile = path.join(f.root, '.cronus-evidence/runs', status.runId, 'state.json')
    const original = fs.readFileSync(stateFile)
    const saved: NativeRunState = JSON.parse(original.toString('utf8'))
    const template = JSON.stringify({
      ...saved, checks: saved.checks.map(check => ({ ...check, durationMs: '__DURATION__' }))
    })
    for (const value of ['null', '"1"', '-1', '1e309', String(Number.MAX_SAFE_INTEGER + 1)]) {
      const changed = template.replace('"__DURATION__"', value)
      fs.writeFileSync(stateFile, changed)
      expect(() => f.delivery.status()).toThrow('durationMs')
      expect(fs.readFileSync(stateFile, 'utf8')).toBe(changed)
    }
    fs.writeFileSync(stateFile, original)
    expect(f.delivery.status().checks[0]?.durationMs).toBeUndefined()
  })

  it('preserves absent, zero, fractional and bounded native timing metadata', () => {
    for (const durationMs of [undefined, 0, 0.5, Number.MAX_SAFE_INTEGER]) {
      const f = fixture()
      f.ready()
      const status = f.verify()
      expect(f.delivery.claimCheck('timed', 'node --test', f.root)).toBe(true)
      const result = f.delivery.observeCheck({
        invocationId: 'timed', command: 'node --test', cwd: f.root,
        passed: true, output: 'Observed result', durationMs
      })
      expect(result.checks[0]?.durationMs).toBe(durationMs)
      expect(result.totalDurationMs).toBe(durationMs ? durationMs : undefined)
      expect(f.delivery.status().checks[0]?.durationMs).toBe(durationMs)
      expect(f.advance('finalize').success).toBe(true)
      expect(JSON.parse(fs.readFileSync(path.join(f.root, '.cronus-evidence/runs', status.runId, 'state.json'), 'utf8'))
        .checks[0].durationMs).toBe(durationMs)
    }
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
    expect(delivery.guard(nativeToolAction('glob', { paths: ['.env'] }, f.root))).toContain('protected')
    expect(delivery.guard(nativeToolAction('glob', { pattern: '**/*' }, f.root))).toContain('protected')
    expect(delivery.guard(nativeToolAction('glob', { paths: ['src'], pattern: '../.env' }, f.root))).toContain('Unclassified')
    expect(delivery.guard(nativeToolAction('glob', { paths: ['src'], pattern: '{../.env,*.ts}' }, f.root))).toContain('Unclassified')
    expect(delivery.guard(nativeToolAction('glob', { paths: ['src'], pattern: '[.][.]/.env' }, f.root))).toContain('Unclassified')
    expect(delivery.guard(nativeToolAction('glob', { paths: ['src'], pattern: 'C:/secret' }, f.root))).toContain('Unclassified')
    expect(delivery.guard(nativeToolAction('grep', { paths: ['src/index.ts'], glob: '../.env' }, f.root))).toContain('Unclassified')
    expect(delivery.guard(nativeToolAction('grep', { paths: ['src/index.ts'], include: '../.env' }, f.root))).toContain('Unclassified')
    expect(delivery.guard(nativeToolAction('glob', { paths: ['src/..\\..\\.env'], pattern: '*' }, f.root))).toContain('Unclassified')
    expect(delivery.guard(nativeToolAction('find', { directory: 'src' }, f.root))).toContain('protected')
    expect(delivery.guard(nativeToolAction('ls', { path: 'src', recursive: true }, f.root))).toContain('protected')
    expect(delivery.guard(nativeToolAction('view', { path: 'src' }, f.root))).toContain('protected')
    expect(delivery.guard(nativeToolAction('view', { path: 'src/index.ts' }, f.root))).toBeUndefined()
    expect(delivery.guard(nativeToolAction('glob', { paths: ['src/index.ts'], pattern: '*.{ts,tsx}' }, f.root))).toBeUndefined()
    expect(delivery.guard(nativeToolAction('ls', {}, f.root))).toBeUndefined()
    expect(delivery.guard(nativeToolAction('read', { paths: [] }, f.root))).toContain('Unclassified')
    delivery.cancel()
  })

  it('closes multi-path write smuggling, CRLF patch headers, background shells, and invalid cwd', () => {
    const f = fixture()
    f.delivery.cancel()
    const policy = {
      ...f.policy,
      requiredPlanSections: ['Plan']
    }
    fs.writeFileSync(path.join(f.root, 'cronus.native.json'), JSON.stringify(policy))
    const delivery = new NativeDelivery(f.root)
    delivery.start({ level: 'L1', policy, policyPath: 'cronus.native.json', host: 'fixture', sessionId: 'harden' })
    activateDelivery(delivery)
    let status = delivery.advance({
      kind: 'plan',
      content: '## Plan\nUpdate src/index.ts only.',
      operationId: 'plan-1',
      expectedRevision: delivery.status().revision
    })
    status = delivery.approvePlan(status.revision)

    // Multi-alias, multiedit, and apply_patch smuggling fail closed even when primary path is in scope
    expect(delivery.guard(nativeToolAction('edit', { path: 'src/index.ts', file_path: '.env' }, f.root))).toContain('protected')
    expect(delivery.guard(nativeToolAction('edit', { path: 'src/index.ts', paths: ['.env'] }, f.root))).toContain('protected')
    expect(delivery.guard(nativeToolAction('multiedit', {
      path: 'src/index.ts',
      edits: [{ file_path: '.git/HEAD', old_str: 'a', new_str: 'b' }]
    }, f.root))).toContain('protected')
    expect(delivery.guard(nativeToolAction('multiedit', {
      path: 'src/index.ts',
      files: ['.env']
    }, f.root))).toContain('Unclassified')
    expect(delivery.guard(nativeToolAction('apply_patch', {
      patch: '*** Begin Patch\r\n*** Update File: src/index.ts\r\n*** Move to: .env\r\n*** End Patch\r\n'
    }, f.root))).toContain('protected')
    expect(delivery.guard(nativeToolAction('apply_patch', {
      patch: '*** Begin Patch\n*** Update File: src/index.ts\n*** End Patch\n',
      patchText: '*** Begin Patch\n*** Update File: .env\n*** End Patch\n'
    }, f.root))).toContain('protected')
    expect(delivery.guard(nativeToolAction('apply_patch', {
      patch: '*** Begin Patch\n*** Update File: src/index.ts\n  *** Update File: .env\n*** End Patch\n'
    }, f.root))).toContain('protected')
    expect(delivery.guard(nativeToolAction('apply_patch', {
      patch: '*** Begin Patch\n*** Update File: src/index.ts\n--- a/.env\n+++ b/.env\n*** End Patch\n'
    }, f.root))).toContain('Unclassified')
    expect(delivery.guard(nativeToolAction('apply_patch', {
      patch: '*** Begin Patch\r\n*** Update File:   \r\n*** End Patch\r\n'
    }, f.root))).toContain('Unclassified')
    expect(delivery.guard(nativeToolAction('edit', { path: 'src/index.ts' }, f.root))).toBeUndefined()

    // Background shell execution, conflicting cwd aliases, and nonexistent cwd are denied cleanly
    status = delivery.advance({ kind: 'implementation-complete', operationId: 'impl-1', expectedRevision: status.revision })
    delivery.verify('verify-1', status.revision)
    expect(delivery.guard(nativeToolAction('bash', { command: 'node --test', mode: 'async' }, f.root))).toContain('Background shell')
    expect(delivery.guard(nativeToolAction('bash', { command: 'node --test', detach: true }, f.root))).toContain('Background shell')
    expect(delivery.guard(nativeToolAction('bash', { command: 'node --test', run_in_background: true }, f.root))).toContain('Background shell')
    expect(delivery.guard(nativeToolAction('bash', { command: 'node --test', workdir: '.', cwd: '/tmp' }, f.root))).toContain('Unclassified')
    expect(delivery.guard(nativeToolAction('bash', { command: 'node --test', workdir: 'does-not-exist' }, f.root))).toContain('canonical worktree root')
    expect(delivery.guard(nativeToolAction('bash', { command: 'node --test', mode: 'sync', detach: false }, f.root))).toBeUndefined()
    delivery.cancel()
  })

  it('rejects symlink scope, output overlap, malformed state, and missing requirements', () => {
    const f = fixture()
    fs.symlinkSync(path.dirname(f.root), path.join(f.root, 'src/link'))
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

  it('redacts GitHub tokens, API keys, PEM blocks, Basic/Bearer headers, and JSON/.env passwords in persisted check artifacts', () => {
    const f = fixture('L1', ['node --test'])
    f.ready()
    f.verify()
    expect(f.delivery.claimCheck('call-secret', 'node --test', f.root)).toBe(true)

    const ghp = `ghp_${'a1B2c3D4'.repeat(5)}`
    const skProj = `sk-proj-${'xY9zW8vU7t'.repeat(3)}`
    const bearer = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload123456'
    const basic = 'YWRtaW46c3VwZXJzZWNyZXQ='
    const jsonPwd = 'JsonSuperSecret99'
    const envPwd = 'EnvSuperSecret88'
    const pemKey = 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC'

    const rawOutput = [
      `token leak: ${ghp}`,
      `openai leak: ${skProj}`,
      `Authorization: Bearer ${bearer}`,
      `Authorization: Basic ${basic}`,
      `{"password": "${jsonPwd}"}`,
      `DB_PASSWORD=${envPwd}`,
      `-----BEGIN PRIVATE KEY-----\n${pemKey}\n-----END PRIVATE KEY-----`
    ].join('\n')

    const status = f.delivery.observeCheck({
      invocationId: 'call-secret',
      command: 'node --test',
      cwd: f.root,
      passed: true,
      output: rawOutput
    })
    const artifactRel = status.checks[0]?.artifact
    expect(artifactRel).toBeTruthy()
    const artifactPath = path.join(f.root, artifactRel!)
    const persisted = fs.readFileSync(artifactPath, 'utf8')

    for (const secret of [ghp, skProj, bearer, basic, jsonPwd, envPwd, pemKey]) {
      expect(persisted).not.toContain(secret)
    }
    expect(persisted).toContain('[REDACTED_')
  })

  it.each([
    '.env.local',
    '.env.production',
    'credentials.json',
    '.git-credentials',
    'server.key',
    'cert.pem'
  ])('excludes protected path %s from native input digests and guards tool access', secretFile => {
    const root = worktree()
    fs.writeFileSync(path.join(root, 'src', secretFile), 'SECRET=supersecretvalue\n')
    const policy: NativePolicy = {
      requirements: 'SPEC.md',
      scope: ['src'],
      checkInputs: ['package.json'],
      checks: [{ id: 'test0', description: 'AC1', command: 'node --test' }],
      criteria: [{ id: 'AC1', description: 'AC1', checkIds: ['test0'] }]
    }
    expect(() => new NativeDelivery(root).start({ level: 'L1', policy, host: 'fixture', sessionId: 's' }))
      .toThrow(/protected/i)

    // Guard also denies scoped read/write targeting the protected file
    fs.unlinkSync(path.join(root, 'src', secretFile))
    const delivery = new NativeDelivery(root)
    delivery.start({ level: 'L1', policy, host: 'fixture', sessionId: 's' })
    activateDelivery(delivery)
    expect(delivery.guard({ kind: 'read', paths: [path.join('src', secretFile)] })).toContain('protected')
    expect(delivery.guard({ kind: 'write', paths: [path.join('src', secretFile)] })).toContain('protected')
  })

  it('allows non-secret .env.example inside native input scope', () => {
    const root = worktree()
    fs.writeFileSync(path.join(root, 'src/.env.example'), 'PORT=3000\n')
    const policy: NativePolicy = {
      requirements: 'SPEC.md',
      scope: ['src'],
      checkInputs: ['package.json'],
      checks: [{ id: 'test0', description: 'AC1', command: 'node --test' }],
      criteria: [{ id: 'AC1', description: 'AC1', checkIds: ['test0'] }]
    }
    expect(() => new NativeDelivery(root).start({ level: 'L1', policy, host: 'fixture', sessionId: 's' }))
      .not.toThrow()
  })
})
