import { afterEach, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../src/index.js'
import type { DshHost } from '../src/index.js'
import type { NativeStatus } from '@cronus/core/native'
import { KnowledgeStore, isRecord } from '@cronus/core/native'
import { enablePlaybook, enableTaste, inventoryOutput } from '../../cronus-core/test/native-fixture.js'

type Tool = Parameters<DshHost['tools']['register']>[0]
type Guard = Parameters<DshHost['tools']['guard']>[0]
type Execution = Parameters<Guard>[0]
type Command = Parameters<DshHost['commands']['register']>[0]
type Listener = Parameters<DshHost['on']>[1]
const roots: string[] = []

it('refuses missing native guard capabilities before registering human controls', () => {
  const registrations: string[] = []
  expect(() => Reflect.apply(apply, undefined, [{
    tools: { register: () => registrations.push('tool') },
    commands: { register: () => registrations.push('command') },
    on() {}, effect() {}
  }])).toThrow('required native')
  expect(registrations).toEqual([])
})

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

function fixture(knowledge = false) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-dsh-')))
  roots.push(root)
  fs.mkdirSync(path.join(root, '.git'))
  fs.mkdirSync(path.join(root, 'src'))
  fs.writeFileSync(path.join(root, 'SPEC.md'), 'AC1 expected output')
  fs.writeFileSync(path.join(root, 'package.json'), '{}')
  fs.writeFileSync(path.join(root, 'src/value.ts'), 'export const value = 2')
  fs.writeFileSync(path.join(root, 'cronus.native.json'), JSON.stringify({
    requirements: 'SPEC.md', scope: ['src', 'package.json'], checkInputs: ['package.json'],
    checks: [{ id: 'test', description: 'AC1 output', command: 'rtk proxy node --test' }],
    criteria: [{ id: 'AC1', description: 'Expected output', checkIds: ['test'] }],
    ...(knowledge ? { knowledge: { mode: 'suggest' } } : {})
  }))
  const tools = new Map<string, Tool>()
  let command: Command | undefined
  let guard: Guard = () => { throw new Error('Guard not registered') }
  let listener: Listener = () => { throw new Error('Result listener not registered') }
  let dispose = () => {}
  const host: DshHost = {
    tools: { register: tool => tools.set(tool.name, tool), guard: fn => { guard = fn } },
    commands: { register: value => { command = value } },
    on: (_name, fn) => { listener = fn },
    effect: fn => { dispose = fn() }
  }
  apply(host)
  const agent = { session: { header: { cwd: root } } }
  let sequence = 0
  const execution = (name: string, args: unknown): Execution => ({
    name, arguments: args, callId: `native-${++sequence}`, token: {}, agent
  })
  const human = (rawInput: string) => {
    if (!command) throw new Error('Missing native command')
    const result = command.handler({ agent, rawInput })
    if (result.kind === 'error') throw new Error(result.text)
    return JSON.parse(result.text) as NativeStatus
  }
  const tool = async (name: string, args = {}) => {
    const exec = execution(name, args)
    expect(guard(exec)).toBeUndefined()
    const definition = tools.get(name)
    if (!definition) throw new Error('Missing native tool')
    return JSON.parse(await definition.execute(args, exec)) as NativeStatus
  }
  const ready = async (baseline = false) => {
    let status = human('start L1')
    status = await tool('cronus_status')
    const activation = status.activation!
    for (const probe of activation.probes) {
      const exec = execution('bash', { command: probe.command, workdir: root })
      const denied = guard(exec)
      listener(exec, denied ? { isError: true, error: { message: denied } }
        : { isError: false, value: { kind: 'foreground', exitCode: 0, stdout: { text: inventoryOutput(activation.nonce, root) } } })
    }
    status = await tool('cronus_status')
    status = await tool('cronus_plan', {
      expectedRevision: status.revision, content: baseline
        ? status.playbook!.requiredPlanSections.map(section => `## ${section}\nPlanned.`).join('\n')
        : 'Implement and check AC1',
      ...(status.taste ? { advisoryNotes: 'Prefer a localized diff; mandatory AC1 remains unchanged.' } : {})
    })
    if (status.taste) {
      expect(JSON.parse(fs.readFileSync(path.join(root, status.plan!.artifact), 'utf8'))).toHaveProperty('advisoryNotes')
    }
    status = human(`approve ${status.revision}`)
    status = await tool('cronus_implemented', { expectedRevision: status.revision, ...(baseline ? { baseline: true } : {}) })
    return tool('cronus_verify', { expectedRevision: status.revision })
  }
  return { root, tools, human, tool, ready, execution, guard: (e: Execution) => guard(e),
    result: (e: Execution, result: unknown) => listener(e, result), dispose: () => dispose() }
}

it.each([
  { stdout: undefined, unavailable: true },
  { stdout: { text: '' }, unavailable: false }
])('distinguishes missing DSH output from an empty captured stream (%j)', async ({ stdout, unavailable }) => {
  const f = fixture()
  enablePlaybook(f.root, 'performance-investigation')
  await f.ready(true)
  const exec = f.execution('bash', { command: 'rtk proxy node --test', workdir: f.root })
  expect(f.guard(exec)).toBeUndefined()
  f.result(exec, { isError: false, value: { kind: 'foreground', exitCode: 0, ...(stdout ? { stdout } : {}) } })
  const status = await f.tool('cronus_status')
  expect(status.baseline?.checks[0]?.outputUnavailable).toBe(unavailable)
  if (unavailable) expect(status.next.join(' ')).toContain('output unavailable')
  else expect(status.baseline?.checks[0]?.output).toBe('')
  f.dispose()
})

it.each([false, true])('registers canonical tools and monotonic guard (taste: %s)', async taste => {
  const f = fixture()
  expect(f.tools.get('cronus_implemented')?.parameters.properties.baseline).toEqual({ type: 'boolean' })
  if (taste) enableTaste(f.root)
  const before = await f.ready()
  if (taste) expect(before).toMatchObject({ taste: { profileId: 'minimal-change' } })
  else expect(before).not.toHaveProperty('taste')
  const exec = f.execution('bash', { command: 'rtk proxy node --test', workdir: f.root, run_in_background: false })
  expect(f.guard(exec)).toBeUndefined()
  f.result(exec, {
    isError: false, value: { kind: 'foreground', exitCode: 0, signal: null, timedOut: false, aborted: false,
      stdout: { text: 'Native test output' }, stderr: { text: '' } }
  })
  const status = await f.tool('cronus_status')
  const final = await f.tool('cronus_finalize', { expectedRevision: status.revision })
  expect(final.success).toBe(true)
  expect(final.taste).toEqual(before.taste)
  f.dispose()
})

it('keeps knowledge optional and requires human acceptance before native scoped lookup', async () => {
  const f = fixture(true)
  await f.ready()
  const exec = f.execution('bash', { command: 'rtk proxy node --test', workdir: f.root })
  expect(f.guard(exec)).toBeUndefined()
  f.result(exec, { isError: false, value: { kind: 'foreground', exitCode: 0, stdout: { text: 'Bound native result' } } })
  let status = await f.tool('cronus_status')
  const content = JSON.stringify({
    claim: 'A foreground DSH result needs numeric zero exit; a successful transport alone is insufficient.',
    reuseWhen: 'When diagnosing a DSH native check result.',
    reasonToKeep: 'Avoids misreporting failed or background checks as completed delivery.',
    evidenceRefs: [status.checks[0]!.artifact], appliesTo: ['src/value.ts']
  })
  await expect(f.tool('cronus_knowledge', { action: 'accept', content })).rejects.toThrow('only propose or lookup')
  const proposed = await f.tool('cronus_knowledge', {
    action: 'propose', content, expectedRevision: status.revision, operationId: 'dsh-knowledge'
  })
  if (!isRecord(proposed) || !isRecord(proposed.record) || typeof proposed.record.id !== 'string') {
    throw new Error('Missing knowledge record')
  }
  const recordId = proposed.record.id
  const store = new KnowledgeStore(f.root)
  const premature = store.preview(recordId)
  expect(() => f.human(`knowledge accept ${recordId} ${premature.revision} ${premature.digest}`)).toThrow()
  status = await f.tool('cronus_status')
  status = await f.tool('cronus_finalize', { expectedRevision: status.revision })
  await expect(f.tool('cronus_knowledge', { action: 'propose', content })).rejects.toThrow('explicit human')
  const preview = store.preview(recordId)
  expect(f.human(`knowledge accept ${recordId} ${preview.revision} ${preview.digest}`).outcome).toBe('accepted')
  f.human(`knowledge open ${status.runId}`)
  const found = await f.tool('cronus_knowledge', {
    action: 'lookup', content: '{"query":"foreground","paths":["src/value.ts"]}'
  })
  expect(found).toMatchObject({ outcome: 'found', records: [{ id: recordId }] })
  const accepted = store.preview(recordId)
  f.human(`knowledge deprecate ${recordId} ${accepted.revision} ${accepted.digest}`)
  expect(await f.tool('cronus_knowledge', {
    action: 'lookup', content: '{"query":"foreground","paths":["src/value.ts"]}'
  })).toMatchObject({ records: [] })
  f.human('knowledge close')
  f.dispose()
})

it.each([
  { exitCode: 7 }, { exitCode: null, timedOut: true }, { aborted: true }, { signal: 'SIGTERM' },
  { sandbox: { denied: true } }, { sandbox: { runnerFailed: true } }, { kind: 'background', jobId: 'job' }
])('does not equate transport success with a completed successful check: %j', async patch => {
  const f = fixture()
  await f.ready()
  const exec = f.execution('bash', { command: 'rtk proxy node --test', workdir: f.root })
  expect(f.guard(exec)).toBeUndefined()
  f.result(exec, {
    isError: false, value: { kind: 'foreground', exitCode: 0, signal: null, timedOut: false, aborted: false, ...patch }
  })
  const status = await f.tool('cronus_status')
  expect(status.success).toBe(false)
  await expect(f.tool('cronus_finalize', { expectedRevision: status.revision })).rejects.toThrow()
  f.dispose()
})

it('leaves other agent bindings untouched and denies unknown/background paths in a managed binding', async () => {
  const f = fixture()
  await f.ready()
  expect(f.guard({ ...f.execution('unknown', {}), agent: { session: { header: { cwd: f.root } } } })).toBeUndefined()
  expect(f.guard(f.execution('unknown', {}))).toContain('Unclassified')
  expect(f.guard(f.execution('cronus_control', { command: 'approve 1' }))).toContain('Unclassified')
  expect(f.guard(f.execution('bash', { command: 'rtk proxy node --test', run_in_background: true }))).toContain('Background')
  const patch = f.execution('apply_patch', { patch: '*** Begin Patch\n*** Update File: src/a.ts\n*** Move to: .git/config\n*** End Patch' })
  expect(f.guard(patch)).toContain('protected')
  f.dispose()
})

it('enforces playbook minLevel and required plan sections through DSH host flow', async () => {
  const f = fixture()
  enablePlaybook(f.root, 'risky-change')
  expect(() => f.human('start L1')).toThrow('requires delivery level L2')

  enablePlaybook(f.root, 'bug-fix', { withTaste: true })
  let status = f.human('start L1')
  expect(status.playbook).toMatchObject({ id: 'bug-fix', source: 'builtin' })
  status = await f.tool('cronus_status')
  const activation = status.activation!
  for (const probe of activation.probes) {
    const exec = f.execution('bash', { command: probe.command, workdir: f.root })
    const denied = f.guard(exec)
    f.result(exec, denied ? { isError: true, error: { message: denied } }
      : { isError: false, value: { kind: 'foreground', exitCode: 0, stdout: { text: inventoryOutput(activation.nonce, f.root) } } })
  }
  status = await f.tool('cronus_status')
  await expect(f.tool('cronus_plan', { expectedRevision: status.revision, content: 'Missing headings' })).rejects.toThrow('missing required')
  status = await f.tool('cronus_plan', {
    expectedRevision: status.revision,
    content: '## Reproduction\nBug.\n## Root Cause\nCause.\n## Fix Plan\nFix.\n## Verification Plan\nRun test.'
  })
  status = f.human(`approve ${status.revision}`)
  status = await f.tool('cronus_implemented', { expectedRevision: status.revision })
  status = await f.tool('cronus_verify', { expectedRevision: status.revision })
  const exec = f.execution('bash', { command: 'rtk proxy node --test', workdir: f.root, run_in_background: false })
  expect(f.guard(exec)).toBeUndefined()
  f.result(exec, {
    isError: false, value: { kind: 'foreground', exitCode: 0, signal: null, timedOut: false, aborted: false, stdout: { text: 'ok' }, stderr: { text: '' } }
  })
  status = await f.tool('cronus_status')
  const final = await f.tool('cronus_finalize', { expectedRevision: status.revision })
  expect(final.success).toBe(true)
  expect(final.playbook?.id).toBe('bug-fix')
  f.dispose()
})

it('denies async/detach shells without leaking invocation tokens and drains all sessions on disposal', async () => {
  const f = fixture()
  await f.ready()
  const asyncExec = f.execution('bash', { command: 'rtk proxy node --test', mode: 'async' })
  expect(f.guard(asyncExec)).toContain('Background')
  // Spurious result for a non-guard denied shell must be ignored even if payload is non-record
  expect(() => f.result(asyncExec, null)).not.toThrow()

  // Claim a real check on primary session, then attach a second idle session on another workspace
  const runningExec = f.execution('bash', { command: 'rtk proxy node --test', workdir: f.root })
  expect(f.guard(runningExec)).toBeUndefined()

  const secondRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-dsh-second-')))
  roots.push(secondRoot)
  fs.mkdirSync(path.join(secondRoot, '.git'))
  fs.mkdirSync(path.join(secondRoot, 'src'))
  fs.writeFileSync(path.join(secondRoot, 'SPEC.md'), 'AC1')
  fs.writeFileSync(path.join(secondRoot, 'package.json'), '{}')
  fs.writeFileSync(path.join(secondRoot, 'cronus.native.json'), JSON.stringify({
    requirements: 'SPEC.md', scope: ['src'], checkInputs: ['package.json'],
    checks: [{ id: 'test', description: 'AC1', command: 'rtk proxy node --test' }],
    criteria: [{ id: 'AC1', description: 'AC1', checkIds: ['test'] }]
  }))
  // Start throwing session (agent3) BEFORE idle session (agent2) on the same host
  // so Set iteration hits the throwing shutdown() first and proves drain-all continuation
  const thirdRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-dsh-third-')))
  roots.push(thirdRoot)
  fs.mkdirSync(path.join(thirdRoot, '.git'))
  fs.mkdirSync(path.join(thirdRoot, 'src'))
  fs.writeFileSync(path.join(thirdRoot, 'SPEC.md'), 'AC1')
  fs.writeFileSync(path.join(thirdRoot, 'package.json'), '{}')
  fs.writeFileSync(path.join(thirdRoot, 'cronus.native.json'), JSON.stringify({
    requirements: 'SPEC.md', scope: ['src'], checkInputs: ['package.json'],
    checks: [{ id: 'test', description: 'AC1', command: 'rtk proxy node --test' }],
    criteria: [{ id: 'AC1', description: 'AC1', checkIds: ['test'] }]
  }))
  const tools = new Map<string, Tool>()
  let cmd: Command | undefined
  let guardFn: Guard = () => undefined
  let disposeBoth = () => {}
  apply({
    tools: { register: t => tools.set(t.name, t), guard: fn => { guardFn = fn } },
    commands: { register: c => { cmd = c } },
    on() {},
    effect: fn => { disposeBoth = fn() }
  })
  const agent3 = { session: { header: { cwd: thirdRoot } } }
  const agent2 = { session: { header: { cwd: secondRoot } } }
  expect(cmd!.handler({ agent: agent3, rawInput: 'start L1' }).kind).toBe('success')
  expect(cmd!.handler({ agent: agent2, rawInput: 'start L1' }).kind).toBe('success')
  const status3 = JSON.parse(await tools.get('cronus_status')!.execute({}, { name: 'cronus_status', arguments: {}, callId: 'c1', token: {}, agent: agent3 })) as NativeStatus
  // Claim activation-guard probe on agent3 so agent3 throws HOST_WORK_PENDING on dispose
  const guardProbe = status3.activation!.probes[0]!
  expect(guardFn({ name: 'bash', arguments: { command: guardProbe.command, workdir: thirdRoot }, callId: 'c2', token: {}, agent: agent3 })).toContain('CRONUS_GUARD_BLOCK')
  // Dispose f (throws HOST_WORK_PENDING because runningExec is still pending)
  expect(() => f.dispose()).toThrow('not settled')
  expect(() => disposeBoth()).toThrow('not settled')
  // Crucially, agent2's idle lock must have been detached even though agent3 threw first
  const owner2 = JSON.parse(fs.readFileSync(path.join(secondRoot, '.cronus-evidence/control/writer/owner.json'), 'utf8'))
  expect(owner2.released).toBe(true)
})
