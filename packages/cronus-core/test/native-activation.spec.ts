import { afterEach, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { NativeDelivery, NativeDeliveryError } from '../src/native.js'
import {
  activationReady,
  createActivation,
  parseActivation,
  readInventoryOutput,
  summarizeActivation
} from '../src/native/activation.js'
import { activateDelivery, inventoryOutput } from './native-fixture.js'

const roots: string[] = []
function fixture(executable = false) {
  const root = fs.realpathSync(fs.mkdtempSync(path.resolve('.cronus-activation-')))
  roots.push(root)
  fs.mkdirSync(path.join(root, '.git'))
  fs.mkdirSync(path.join(root, 'src'))
  fs.writeFileSync(path.join(root, 'src/value.ts'), 'export const value = 1')
  fs.writeFileSync(path.join(root, 'SPEC.md'), 'AC1: value equals 2')
  fs.writeFileSync(path.join(root, 'package.json'), '{}')
  if (executable) fs.writeFileSync(path.join(root, 'check.sh'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  const delivery = new NativeDelivery(root)
  const state = delivery.start({
    host: 'native-fixture', sessionId: 'human-session', level: 'L1',
    policy: {
      requirements: 'SPEC.md', scope: ['src'], checkInputs: [executable ? 'check.sh' : 'package.json'],
      checks: [{ id: 'value', description: 'AC1', command: executable ? './check.sh' : 'node --test' }],
      criteria: [{ id: 'AC1', description: 'Value equals 2', checkIds: ['value'] }]
    }
  })
  return { root, delivery, state }
}
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

it('keeps activation read-only until native capability and initial inventory evidence exist', () => {
  const f = fixture()
  expect(f.state.stage).toBe('understand')
  expect(f.state.success).toBe(false)
  expect(f.delivery.guard({ kind: 'write', paths: ['src/value.ts'] })).toContain('activation')
  expect(() => f.delivery.advance({
    kind: 'plan', content: 'Implement AC1', expectedRevision: f.state.revision, operationId: 'plan'
  })).toThrow('activation')
  expect(f.state.activation?.capabilities.find(c => c.name === 'human-control')?.status).toBe('observed')
  expect(f.state.activation?.capabilities.find(c => c.name === 'blocking-guard')?.status).toBe('pending')
  expect(f.state.activation?.initialInventory).toBeUndefined()
  expect(f.state.next.filter(step => step.startsWith('Run native shell'))).toEqual([
    `Run native shell at ${f.root}: ${f.state.activation!.probes[0]!.command}`
  ])
})

it('unlocks planning only after a native denied guard probe and a bound Git metadata result', () => {
  const f = fixture()
  f.delivery.observeWorkflowTool('cronus_status')
  const activation = f.delivery.status().activation!
  const guard = activation.probes[0]!
  const denied = f.delivery.guard({ kind: 'shell', command: guard.command, cwd: f.root })!
  expect(denied).toContain('CRONUS_GUARD_BLOCK')
  expect(f.delivery.claimCheck('native-guard', guard.command, f.root)).toBe(true)
  f.delivery.observeCheck({
    invocationId: 'native-guard', command: guard.command, cwd: f.root, passed: false, output: denied
  })

  const inventory = f.delivery.status().activation!.probes[1]!
  expect(f.delivery.guard({ kind: 'shell', command: inventory.command, cwd: f.root })).toBeUndefined()
  expect(f.delivery.claimCheck('native-inventory', inventory.command, f.root)).toBe(true)
  const ownState = `.cronus-evidence/runs/${f.state.runId}/state.json`
  const result = f.delivery.observeCheck({
    invocationId: 'native-inventory', command: inventory.command, cwd: f.root, passed: true,
    output: `CRONUS_ACTIVATION_V1:${activation.nonce} ` + JSON.stringify({
      root: f.root, capturedAt: '2026-11-11T04:00:00.000Z',
      status: ` M src/value.ts\0?? scratch/file.ts\0??  \0R  renamed.ts\0prior.ts\0?? .cronus-evidence/keep.txt\0?? ${ownState}\0`
    })
  })
  expect(result.stage).toBe('plan')
  expect(result.activation!.capabilities.every(c => c.status === 'observed')).toBe(true)
  expect(result.activation!.initialInventory).toMatchObject({
    host: 'native-fixture', sessionId: 'human-session', invocationId: 'native-inventory',
    entries: [
      { status: ' M', path: 'src/value.ts' }, { status: '??', path: 'scratch/file.ts' },
      { status: '??', path: ' ' },
      { status: 'R ', path: 'renamed.ts', originalPath: 'prior.ts' },
      { status: '??', path: '.cronus-evidence/keep.txt' }
    ],
    generated: [{ status: '??', path: ownState }]
  })
  expect(f.delivery.status().activation!.initialInventory).toEqual(result.activation!.initialInventory)
  expect(f.delivery.guard({ kind: 'write', paths: ['src/value.ts'] })).toContain('Approve')
})

it.each([
  { passed: true, output: 'Harmless guard probe actually ran' },
  { passed: false, output: 'Different native permission denied' },
  { passed: false, commandUnchanged: false }
])('does not confuse an unproved guard result with a usable blocking capability: %j', patch => {
  const f = fixture()
  f.delivery.observeWorkflowTool('cronus_status')
  const guard = f.delivery.status().activation!.probes[0]!
  const denied = f.delivery.guard({ kind: 'shell', command: guard.command, cwd: f.root })!
  f.delivery.claimCheck('guard', guard.command, f.root)
  const state = f.delivery.observeCheck({
    invocationId: 'guard', command: guard.command, cwd: f.root, passed: false, output: denied, ...patch
  })
  expect(state.outcome).toBe('blocked')
  expect(state.activation!.capabilities.find(c => c.name === 'blocking-guard')?.status).toBe('unsupported')
  expect(state.activation!.initialInventory).toBeUndefined()
  expect(state.next.some(step => step.startsWith('Run native shell'))).toBe(false)
})

it.each(['wrong-nonce', 'wrong-root', 'truncated', 'escaped-path', 'duplicate-path', 'failed-exit'])(
  'keeps %s inventory unverified instead of unlocking writes', mode => {
    const f = fixture()
    f.delivery.observeWorkflowTool('cronus_status')
    const activation = f.delivery.status().activation!
    const guard = activation.probes[0]!
    const denied = f.delivery.guard({ kind: 'shell', command: guard.command, cwd: f.root })!
    f.delivery.claimCheck('guard', guard.command, f.root)
    f.delivery.observeCheck({ invocationId: 'guard', command: guard.command, cwd: f.root, passed: false, output: denied })
    const inventory = f.delivery.status().activation!.probes[1]!
    f.delivery.claimCheck('inventory', inventory.command, f.root)
    const output = `CRONUS_ACTIVATION_V1:${mode === 'wrong-nonce' ? 'different' : activation.nonce} ` +
      JSON.stringify({
        root: mode === 'wrong-root' ? os.tmpdir() : f.root, capturedAt: new Date().toISOString(),
        status: mode === 'escaped-path' ? '?? ../secret\0'
          : mode === 'duplicate-path' ? '?? src/a.ts\0?? src/a.ts\0'
          : mode === 'truncated' ? '?? unfinished' : ''
      })
    const state = f.delivery.observeCheck({
      invocationId: 'inventory', command: inventory.command, cwd: f.root,
      passed: mode !== 'failed-exit', output
    })
    expect(state.outcome).toBe('blocked')
    expect(state.activation!.initialInventory).toBeUndefined()
    expect(f.delivery.guard({ kind: 'write', paths: ['src/value.ts'] })).toContain('activation')
  })

it('keeps pending activation cancellation honest until the actual terminal receipt', () => {
  const f = fixture()
  const guard = f.state.activation!.probes[0]!
  const denied = f.delivery.guard({ kind: 'shell', command: guard.command, cwd: f.root })!
  f.delivery.claimCheck('pending-guard', guard.command, f.root)
  expect(f.delivery.cancel().outcome).toBe('cancelling')
  expect(() => f.delivery.detach()).toThrow('settle')
  const terminal = f.delivery.observeCheck({
    invocationId: 'pending-guard', command: guard.command, cwd: f.root, passed: false, output: denied
  })
  expect(terminal.outcome).toBe('cancelled')
  expect(terminal.activation!.initialInventory).toBeUndefined()
  expect(terminal.next).toEqual([])
  f.delivery.detach()
})

it('reprobes a resumed host without replacing the original pre-existing inventory', () => {
  const f = fixture()
  const initial = activateDelivery(f.delivery, ' M src/value.ts\0?? notes.txt\0').activation!.initialInventory!
  f.delivery.detach()
  fs.writeFileSync(path.join(f.root, 'src/value.ts'), 'export const value = 2')
  const next = new NativeDelivery(f.root)
  const resumed = next.resume(next.status().revision, { host: 'another-host', sessionId: 'another-session' })
  expect(resumed.activation!.capabilities.find(c => c.name === 'blocking-guard')?.status).toBe('pending')
  expect(next.guard({ kind: 'write', paths: ['src/value.ts'] })).toContain('activation')
  expect(resumed.activation!.initialInventory).toEqual(initial)
  const ready = activateDelivery(next, ' M src/value.ts\0?? new.ts\0')
  expect(ready.activation!.initialInventory).toEqual(initial)
  expect(ready.activation!.currentInventory?.entries).toEqual([
    { status: ' M', path: 'src/value.ts' }, { status: '??', path: 'new.ts' }
  ])
})

it('keeps edits during inventory capture unverified and preserves the original baseline', () => {
  const f = fixture()
  f.delivery.observeWorkflowTool('cronus_status')
  const activation = f.delivery.status().activation!
  const guard = activation.probes[0]!
  const denied = f.delivery.guard({ kind: 'shell', command: guard.command, cwd: f.root })!
  f.delivery.claimCheck('guard', guard.command, f.root)
  f.delivery.observeCheck({ invocationId: 'guard', command: guard.command, cwd: f.root, passed: false, output: denied })
  const inventory = activation.probes[1]!
  f.delivery.claimCheck('inventory', inventory.command, f.root)
  fs.writeFileSync(path.join(f.root, 'src/value.ts'), 'Concurrent user edit')
  const state = f.delivery.observeCheck({
    invocationId: 'inventory', command: inventory.command, cwd: f.root, passed: true,
    output: `CRONUS_ACTIVATION_V1:${activation.nonce} ` + JSON.stringify({
      root: f.root, capturedAt: new Date().toISOString(), status: ' M src/value.ts\0'
    })
  })
  expect(state.outcome).toBe('blocked')
  expect(state.activation!.initialInventory).toBeUndefined()
  expect(state.activation!.baselineInputDigest).toBe(activation.baselineInputDigest)
})

it('invalidates activation when an executable check input loses executable bits during inventory', () => {
  const f = fixture(true)
  f.delivery.observeWorkflowTool('cronus_status')
  const activation = f.delivery.status().activation!
  const guard = activation.probes[0]!
  const denied = f.delivery.guard({ kind: 'shell', command: guard.command, cwd: f.root })!
  f.delivery.claimCheck('guard', guard.command, f.root)
  f.delivery.observeCheck({ invocationId: 'guard', command: guard.command, cwd: f.root, passed: false, output: denied })
  const inventory = activation.probes[1]!
  f.delivery.claimCheck('inventory', inventory.command, f.root)
  fs.chmodSync(path.join(f.root, 'check.sh'), 0o644)
  const status = f.delivery.observeCheck({
    invocationId: 'inventory', command: inventory.command, cwd: f.root,
    passed: true, output: inventoryOutput(activation.nonce, f.root)
  })
  expect(status.outcome).toBe('blocked')
  expect(status.activation!.probes[1]!.status).toBe('unverified')
  expect(status.activation!.baselineInputDigest).toBe(activation.baselineInputDigest)
  expect(status.activation!.initialInventory).toBeUndefined()
})

it('requires reconciliation after an interrupted activation even without a plan artifact', () => {
  const f = fixture()
  const guard = f.state.activation!.probes[0]!
  f.delivery.claimCheck('interrupted', guard.command, f.root)
  const ownerPath = path.join(f.root, '.cronus-evidence/control/writer/owner.json')
  const owner = JSON.parse(fs.readFileSync(ownerPath, 'utf8'))
  fs.writeFileSync(ownerPath, JSON.stringify({ ...owner, released: true }))
  const resumed = new NativeDelivery(f.root)
  const status = resumed.resume(resumed.status().revision)
  expect(resumed.guard({ kind: 'shell', command: status.activation!.probes[0]!.command })).toContain('reconciliation')
  expect(() => resumed.verify('no-replay', status.revision)).toThrow('reconcile')
  resumed.reconcile(status.revision)
  expect(activateDelivery(resumed).stage).toBe('plan')
})

it('does not fabricate an initial inventory for legacy snapshots', () => {
  const f = fixture()
  f.delivery.detach()
  const filename = path.join(f.root, '.cronus-evidence/runs', f.state.runId, 'state.json')
  const state = JSON.parse(fs.readFileSync(filename, 'utf8'))
  delete state.activation
  state.schemaVersion = 1
  state.stage = 'plan'
  fs.writeFileSync(filename, JSON.stringify(state))
  const legacy = new NativeDelivery(f.root)
  const resumed = legacy.resume(legacy.status().revision)
  expect(resumed.activation).toBeUndefined()
  expect(resumed.blocker).toContain('Legacy run')
  expect(legacy.guard({ kind: 'write', paths: ['src/value.ts'] })).toContain('activation')
  expect(legacy.cancel().outcome).toBe('cancelled')
})

it('createActivation, parseActivation, activationReady, and summarizeActivation enforce activation contract boundaries', () => {
  const act = createActivation('digest-abc')
  expect(activationReady(act)).toBe(false)
  expect(activationReady(undefined)).toBe(false)
  expect(summarizeActivation(act)).toContain('Activation[PENDING]')
  expect(summarizeActivation(act)).toContain('human-control:observed')
  expect(summarizeActivation(act)).toContain('activation-guard:pending')
  expect(parseActivation(act)).toEqual(act)

  // Tampered probe command, bad nonce, duplicate/missing capabilities fail closed
  expect(() => parseActivation({ ...act, nonce: 'not-a-uuid' })).toThrow(NativeDeliveryError)
  expect(() => parseActivation({
    ...act,
    probes: [{ ...act.probes[0]!, command: 'echo tampered' }, act.probes[1]!]
  })).toThrow('command changed')
  expect(() => parseActivation({
    ...act,
    capabilities: act.capabilities.slice(0, 3)
  })).toThrow('Missing or duplicate')
  expect(() => parseActivation({
    ...act,
    probes: [{ ...act.probes[0]!, status: 'bogus' }, act.probes[1]!]
  })).toThrow('Invalid activation probe status')
})

it('readInventoryOutput parses porcelain-z renames/copies and rejects malformed frames', () => {
  const nonce = '11111111-1111-4111-8111-111111111111'
  const root = '/work/repo'
  const valid = `noise\nCRONUS_ACTIVATION_V1:${nonce} ` + JSON.stringify({
    root,
    capturedAt: '2026-11-11T04:00:00.000Z',
    status: ' M src/a.ts\0R  src/new.ts\0src/old.ts\0C  src/copy.ts\0src/orig.ts\0?? untracked.txt\0'
  })
  const parsed = readInventoryOutput(valid, nonce, root)
  expect(parsed.capturedAt).toBe('2026-11-11T04:00:00.000Z')
  expect(parsed.entries).toEqual([
    { status: ' M', path: 'src/a.ts' },
    { status: 'R ', path: 'src/new.ts', originalPath: 'src/old.ts' },
    { status: 'C ', path: 'src/copy.ts', originalPath: 'src/orig.ts' },
    { status: '??', path: 'untracked.txt' }
  ])

  // Rejects duplicate frames, invalid JSON, bad timestamp, traversal, and missing NUL terminator
  expect(() => readInventoryOutput(`${valid}\n${valid}`, nonce, root)).toThrow('Missing, duplicate')
  expect(() => readInventoryOutput(`CRONUS_ACTIVATION_V1:${nonce} {bad`, nonce, root)).toThrow('complete JSON')
  expect(() => readInventoryOutput(
    `CRONUS_ACTIVATION_V1:${nonce} ` + JSON.stringify({ root, capturedAt: 'not-a-date', status: '' }),
    nonce, root
  )).toThrow('invalid')
  expect(() => readInventoryOutput(
    `CRONUS_ACTIVATION_V1:${nonce} ` + JSON.stringify({ root, capturedAt: '2026-11-11T04:00:00.000Z', status: '?? /abs/path\0' }),
    nonce, root
  )).toThrow('non-relative')
  expect(() => readInventoryOutput(
    `CRONUS_ACTIVATION_V1:${nonce} ` + JSON.stringify({ root, capturedAt: '2026-11-11T04:00:00.000Z', status: '?? no-nul' }),
    nonce, root
  )).toThrow('truncated')
})
