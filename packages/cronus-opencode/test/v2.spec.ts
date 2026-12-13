import { afterEach, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import cronus from '../src/v2.js'
import { enablePlaybook, inventoryOutput } from '../../cronus-core/test/native-fixture.js'
import { NativeSession } from '@cronus/core/native'

type Host = Parameters<typeof cronus.setup>[0]
type Editor = Parameters<Parameters<Host['tool']['transform']>[0]>[0]
type TestTool = Parameters<Editor['add']>[0]
type PermissionRequest = {
  sessionID: string
  source: { type: string; id: string; messageID: string }
  metadata: { cronusNonce: string }
  [key: string]: unknown
}
const cleanup: Array<() => Promise<void>> = []
afterEach(async () => {
  vi.useRealTimers()
  for (const dispose of cleanup.splice(0)) await dispose()
})

async function fixture() {
  const root = path.join(process.cwd(), `.cronus-v2-test-${randomUUID()}`)
  fs.mkdirSync(root)
  for (const name of ['.git', 'src', 'test']) fs.mkdirSync(path.join(root, name))
  fs.writeFileSync(path.join(root, 'SPEC.md'), 'AC1: value equals 2')
  fs.writeFileSync(path.join(root, 'src/value.js'), 'export const value = 2')
  fs.writeFileSync(path.join(root, 'test/value.test.js'), 'test')
  fs.writeFileSync(path.join(root, 'cronus.native.json'), JSON.stringify({
    requirements: 'SPEC.md', scope: ['src', 'test'], checkInputs: ['test'],
    checks: [{ id: 'value', description: 'AC1 value equals 2', command: 'node --test test/value.test.js' }],
    criteria: [{ id: 'AC1', description: 'Value equals 2', checkIds: ['value'] }]
  }))
  const tools = new Map<string, TestTool>()
  const hooks = new Map<string, (value: unknown) => void>()
  const queue: unknown[] = []
  let wake: (() => void) | undefined
  let streamEnded = false
  let decision = 'once'
  let mutateRequest = (value: PermissionRequest): PermissionRequest => value
  let permissionEvaluated = ''
  let disposedRegistrations = 0
  const registration = () => ({ dispose: async () => { disposedRegistrations++ } })
  const send = async (type: string, data: Record<string, unknown>) => {
    queue.push({ type, data })
    wake?.()
    await new Promise(resolve => setImmediate(resolve))
  }
  const host = {
    location: { directory: root },
    tool: {
      transform: async (cb: (editor: Editor) => void) => {
        cb({ add: tool => tools.set(tool.name, tool) })
        return registration()
      },
      hook: async (name: string, cb: unknown) => {
        if (typeof cb !== 'function') throw new Error('Invalid hook')
        hooks.set(name, value => { Reflect.apply(cb, undefined, [value]) })
        return registration()
      }
    },
    permission: {
      hook: async (_name: string, cb: unknown) => {
        if (typeof cb !== 'function') throw new Error('Invalid hook')
        hooks.set('evaluate', value => { Reflect.apply(cb, undefined, [value]) })
        return registration()
      },
      assert: async (input: object) => {
        const request = input as PermissionRequest
        const evaluation = { ...request, effect: 'allow' }
        hooks.get('evaluate')?.(evaluation)
        permissionEvaluated = evaluation.effect
        if (decision === 'auto') return
        if (decision === 'hang') return new Promise<void>(() => {})
        const asked = mutateRequest({ ...request, id: 'per_request' })
        await send('permission.asked', asked)
        await send('permission.replied', { sessionID: request.sessionID, requestID: 'per_request', reply: decision })
      }
    },
    event: {
      subscribe: ({ signal }: { signal: AbortSignal }) => ({
        async *[Symbol.asyncIterator]() {
          while (!signal.aborted && !streamEnded) {
            if (!queue.length) await new Promise<void>(resolve => {
              wake = resolve
              signal.addEventListener('abort', resolve, { once: true })
            })
            if (streamEnded) return
            while (queue.length) yield queue.shift()
          }
        }
      })
    }
  }
  const dispose = await cronus.setup(host)
  cleanup.push(async () => {
    try { await dispose() } finally { fs.rmSync(root, { recursive: true, force: true }) }
  })
  let sequence = 0
  const run = async (name: string, input: Record<string, unknown>, context: Record<string, unknown> = {}) => {
    const id = `call-${++sequence}`
    const call = { tool: name, input, id, sessionID: 'session', messageID: `message-${id}`, agent: 'build', codemode: false }
    hooks.get('execute.before')?.(call)
    try {
      const result = await tools.get(name)!.execute(input, { ...call, signal: new AbortController().signal, ...context })
      hooks.get('execute.after')?.({ ...call, status: 'completed', result })
      return JSON.parse(result.content)
    } catch (error) {
      hooks.get('execute.after')?.({ ...call, status: 'error', error })
      throw error
    }
  }
  const before = (input: Record<string, unknown>, overrides: Record<string, unknown> = {}) => {
    const call = {
      tool: 'shell', input, id: `shell-${++sequence}`, sessionID: 'session', messageID: 'message-shell',
      agent: 'build', codemode: false, ...overrides
    }
    hooks.get('execute.before')?.(call)
    return call
  }
  return {
    root, tools, hooks, run, before, send, dispose,
    endStream: async () => {
      streamEnded = true
      wake?.()
      await new Promise(resolve => setImmediate(resolve))
    },
    setDecision: (value: string) => { decision = value },
    mutate: (fn: typeof mutateRequest) => { mutateRequest = fn },
    permissionEvaluated: () => permissionEvaluated,
    disposedRegistrations: () => disposedRegistrations
  }
}

it('registers v2 tools and requires a matching manual once permission', async () => {
  const f = await fixture()
  expect([...f.tools.keys()]).toContain('cronus_control')
  expect(f.tools.get('cronus_implemented')?.input).toMatchObject({ properties: { baseline: { type: 'boolean' } } })
  expect(f.tools.get('cronus_control')!.options.codemode).toBe(false)
  expect(await f.run('cronus_control', { command: 'start L1' })).toMatchObject({ stage: 'understand' })
  expect(f.permissionEvaluated()).toBe('ask')
  f.setDecision('always')
  await expect(f.run('cronus_control', { command: 'status' })).rejects.toThrow('manual allow-once')
  await expect(f.run('cronus_control', { command: 'status' }, { codemode: true }))
    .rejects.toThrow('Canonical direct')
})

it('rejects auto-allow and permission events with a different source or nonce', async () => {
  const f = await fixture()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  for (const mutate of [
    () => { f.setDecision('auto') },
    () => { f.setDecision('once'); f.mutate(r => ({ ...r, source: { ...r.source, id: 'other' } })) },
    () => { f.mutate(r => ({ ...r, metadata: { ...r.metadata, cronusNonce: 'other' } })) }
  ]) {
    mutate()
    const result = f.run('cronus_control', { command: 'start L1' })
    const assertion = expect(result).rejects.toThrow('No matching manual permission receipt')
    await new Promise(resolve => setImmediate(resolve))
    await new Promise(resolve => setImmediate(resolve))
    await new Promise(resolve => setImmediate(resolve))
    await vi.advanceTimersByTimeAsync(5100)
    await assertion
  }
})

it('binds denial to session, message and call; never credits unbound shell cwd', async () => {
  const f = await fixture()
  await f.run('cronus_control', { command: 'start L1' })
  const status = await f.run('cronus_status', {})
  const guard = status.activation.probes[0]
  let denial = ''
  try { f.before({ command: guard.command, workdir: f.root }, { id: 'shell-1' }) } catch (error) { denial = (error as Error).message }
  expect(denial).toContain('CRONUS_GUARD_BLOCK:')
  await f.send('session.tool.failed', {
    sessionID: 'session', assistantMessageID: 'other', id: 'shell-1', executed: false, error: { type: 'unknown', message: denial }
  })
  expect((await f.run('cronus_status', {})).activation.probes[0].status).toBe('running')
  await f.send('session.tool.failed', {
    sessionID: 'session', assistantMessageID: 'message-shell', id: 'shell-1', executed: false, error: { type: 'unknown', message: denial }
  })
  const after = await f.run('cronus_status', {})
  expect(after.activation.probes[0].status).toBe('passed')
  const call = f.before({ command: after.activation.probes[1].command, workdir: f.root }, { id: 'inventory' })
  f.hooks.get('execute.after')?.({
    ...call, status: 'completed',
    result: { output: { exitCode: 0 }, metadata: { status: 'completed' },
      content: [{ type: 'text', text: inventoryOutput(after.activation.nonce, f.root) }] }
  })
  await f.send('shell.exited', { id: 'sh_inventory', status: 'exited', exit: 0 })
  await f.send('shell.created', { info: {
    id: 'sh_inventory', status: 'running', command: call.input.command, cwd: f.root, file: path.join(f.root, 'out'),
    metadata: { sessionID: 'session', callID: 'inventory' }
  } })
  expect((await f.run('cronus_status', {})).activation.probes[1].status).toBe('passed')
})

it('blocks unknown, Code Mode and background calls; disposal releases registrations', async () => {
  const f = await fixture()
  await f.run('cronus_control', { command: 'start L1' })
  expect(() => f.before({ command: 'anything', background: true })).toThrow()
  expect(() => f.before({ command: 'anything' }, { codemode: true })).toThrow('Code Mode')
  expect(() => f.before({}, { tool: 'execute' })).toThrow()
  expect(() => f.before({ command: 'anything' }, { tool: 'bash' })).toThrow('Unclassified')
  await f.dispose()
  expect(f.disposedRegistrations()).toBe(4)
})

it('rechecks approved scope and cancels pending controls on disposal', async () => {
  const f = await fixture()
  f.mutate(request => {
    fs.appendFileSync(path.join(f.root, 'SPEC.md'), '\nChanged during approval')
    return request
  })
  await expect(f.run('cronus_control', { command: 'start L1' })).rejects.toThrow('scope/revision changed')
  f.setDecision('hang')
  const result = f.run('cronus_control', { command: 'start L1' })
  const assertion = expect(result).rejects.toThrow('cancelled')
  await new Promise(resolve => setImmediate(resolve))
  await f.dispose()
  await assertion
})

it.each(['command', 'cwd', 'remote', 'exit', 'background', 'input'])(
  'does not credit inventory with %s mutation or incomplete execution', async mutation => {
    const f = await fixture()
    await f.run('cronus_control', { command: 'start L1' })
    let status = await f.run('cronus_status', {})
    let denial = ''
    try { f.before({ command: status.activation.probes[0].command, workdir: f.root }, { id: 'guard' }) }
    catch (error) { denial = (error as Error).message }
    await f.send('session.tool.failed', {
      sessionID: 'session', assistantMessageID: 'message-shell', id: 'guard', executed: false, error: { type: 'unknown', message: denial }
    })
    status = await f.run('cronus_status', {})
    const call = f.before({ command: status.activation.probes[1].command, workdir: f.root }, { id: 'inventory' })
    const info = {
      id: 'sh_inventory', status: 'running',
      command: mutation === 'command' ? 'different command' : call.input.command,
      cwd: mutation === 'cwd' ? path.join(f.root, 'src') : f.root,
      file: mutation === 'remote' ? 'remote:/tmp/output' : path.join(f.root, 'out'),
      metadata: { sessionID: 'session', callID: 'inventory' }
    }
    await f.send('shell.created', { info: { ...info, id: 'sh_other', metadata: { ...info.metadata, callID: 'other' } } })
    await f.send('shell.created', { info })
    await f.send('shell.exited', { id: 'sh_inventory', status: 'exited', exit: mutation === 'exit' ? 1 : 0 })
    f.hooks.get('execute.after')?.({
      ...call, input: mutation === 'input' ? { command: 'different' } : call.input, status: 'completed',
      result: {
        output: mutation === 'background' ? { exitCode: null, shellID: 'sh_inventory' } : { exitCode: mutation === 'exit' ? 1 : 0 },
        metadata: mutation === 'background' ? { status: 'running', shellID: 'sh_inventory' } : { status: 'completed' },
        content: [{ type: 'text', text: inventoryOutput(status.activation.nonce, f.root) }]
      }
    })
    expect((await f.run('cronus_status', {})).activation.probes[1].status).toBe('unverified')
  }
)

it('retains ownership for an ambiguous duplicate shell rather than trusting its first exit', async () => {
  const f = await fixture()
  await f.run('cronus_control', { command: 'start L1' })
  let status = await f.run('cronus_status', {})
  let denial = ''
  try { f.before({ command: status.activation.probes[0].command, workdir: f.root }, { id: 'guard' }) }
  catch (error) { denial = (error as Error).message }
  await f.send('session.tool.failed', {
    sessionID: 'session', assistantMessageID: 'message-shell', id: 'guard', executed: false, error: { type: 'unknown', message: denial }
  })
  status = await f.run('cronus_status', {})
  const call = f.before({ command: status.activation.probes[1].command, workdir: f.root }, { id: 'inventory' })
  const info = {
    id: 'sh_first', status: 'running', command: call.input.command, cwd: f.root, file: path.join(f.root, 'out'),
    metadata: { sessionID: 'session', callID: 'inventory' }
  }
  await f.send('shell.created', { info })
  await f.send('shell.created', { info: { ...info, id: 'sh_second' } })
  await f.send('shell.exited', { id: 'sh_first', status: 'exited', exit: 0 })
  f.hooks.get('execute.after')?.({
    ...call, status: 'completed',
    result: { output: { exitCode: 0 }, metadata: { status: 'completed' },
      content: [{ type: 'text', text: inventoryOutput(status.activation.nonce, f.root) }] }
  })
  expect((await f.run('cronus_status', {})).activation.probes[1].status).toBe('running')
  await expect(f.dispose()).rejects.toThrow('Native checks have not settled')
})

it('rejects reused pre-activation call IDs and never credits missing shell events', async () => {
  const f = await fixture()
  f.before({ command: 'unmanaged' }, { id: 'reused' })
  expect(() => f.before({ command: 'unmanaged again' }, { id: 'reused' })).not.toThrow()
  await f.run('cronus_control', { command: 'start L1' })
  expect(() => f.before({ command: 'anything' }, { id: 'reused' })).toThrow('Duplicate native invocation')
  let status = await f.run('cronus_status', {})
  let denial = ''
  try { f.before({ command: status.activation.probes[0].command, workdir: f.root }, { id: 'guard' }) }
  catch (error) { denial = (error as Error).message }
  await f.send('session.tool.failed', {
    sessionID: 'session', assistantMessageID: 'message-shell', id: 'guard', executed: false,
    error: { type: 'unknown', message: denial }
  })
  status = await f.run('cronus_status', {})
  const call = f.before({ command: status.activation.probes[1].command, workdir: f.root }, { id: 'inventory' })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  f.hooks.get('execute.after')?.({
    ...call, status: 'completed',
    result: { output: { exitCode: 0 }, metadata: { status: 'completed' },
      content: [{ type: 'text', text: inventoryOutput(status.activation.nonce, f.root) }] }
  })
  await vi.advanceTimersByTimeAsync(5100)
  expect((await f.run('cronus_status', {})).activation.probes[1].status).toBe('unverified')
})

it('correlates concurrent calls independently when exit and after arrive out of order', async () => {
  const f = await fixture()
  await f.run('cronus_control', { command: 'start L1' })
  const before = vi.spyOn(NativeSession.prototype, 'before').mockReturnValue(undefined)
  const after = vi.spyOn(NativeSession.prototype, 'after').mockReturnValue(undefined)
  try {
    const first = f.before({ command: 'check-one', workdir: f.root }, { id: 'one' })
    const second = f.before({ command: 'check-two', workdir: f.root }, { id: 'two' })
    const complete = (call: typeof first) => f.hooks.get('execute.after')?.({
      ...call, status: 'completed', result: { output: { exitCode: 0 }, metadata: { status: 'completed' }, content: 'ok' }
    })
    const created = (call: typeof first, id: string) => f.send('shell.created', { info: {
      id, status: 'running', command: call.input.command, cwd: f.root, file: path.join(f.root, id),
      metadata: { sessionID: 'session', callID: call.id }
    } })
    complete(first)
    await f.send('shell.exited', { id: 'sh_two', status: 'exited', exit: 0 })
    await created(first, 'sh_one')
    await created(second, 'sh_two')
    complete(second)
    await f.send('shell.exited', { id: 'sh_one', status: 'exited', exit: 0 })
    expect(after.mock.calls).toEqual([
      ['two', expect.objectContaining({ passed: true, observedCommand: 'check-two' })],
      ['one', expect.objectContaining({ passed: true, observedCommand: 'check-one' })]
    ])
  } finally { before.mockRestore(); after.mockRestore() }
})

it.each([false, true])('completes L1 with correlated evidence (missing baseline output: %s)', async missingBaselineOutput => {
  const f = await fixture()
  if (missingBaselineOutput) enablePlaybook(f.root, 'performance-investigation')
  await f.run('cronus_control', { command: 'start L1' })
  let status = await f.run('cronus_status', {})
  let denial = ''
  try { f.before({ command: status.activation.probes[0].command, workdir: f.root }, { id: 'guard' }) }
  catch (error) { denial = (error as Error).message }
  await f.send('session.tool.failed', {
    sessionID: 'session', assistantMessageID: 'message-shell', id: 'guard', executed: false,
    error: { type: 'unknown', message: denial }
  })

  status = await f.run('cronus_status', {})
  const finishShell = async (command: string, id: string, output?: string) => {
    const call = f.before({ command, workdir: f.root }, { id })
    await f.send('shell.created', { info: {
      id: `sh_${id}`, status: 'running', command, cwd: f.root, file: path.join(f.root, id),
      metadata: { sessionID: 'session', callID: id }
    } })
    await f.send('shell.exited', { id: `sh_${id}`, status: 'exited', exit: 0 })
    f.hooks.get('execute.after')?.({
      ...call, status: 'completed', result: {
        output: { exitCode: 0 }, metadata: { status: 'completed' },
        ...(output !== undefined ? { content: [{ type: 'text', text: output }] } : {})
      }
    })
  }
  await finishShell(status.activation.probes[1].command, 'inventory', inventoryOutput(status.activation.nonce, f.root))
  status = await f.run('cronus_status', {})
  status = await f.run('cronus_plan', {
    expectedRevision: status.revision,
    content: missingBaselineOutput
      ? status.playbook.requiredPlanSections.map((section: string) => `## ${section}\nPlanned.`).join('\n')
      : 'Keep value 2 and verify AC1'
  })
  status = await f.run('cronus_control', { command: `approve ${status.revision}` })
  if (missingBaselineOutput) {
    status = await f.run('cronus_implemented', { expectedRevision: status.revision, baseline: true })
    await f.run('cronus_verify', { expectedRevision: status.revision })
    await finishShell('node --test test/value.test.js', 'baseline')
    status = await f.run('cronus_status', {})
    expect(status.baseline.checks[0]).toMatchObject({ outputUnavailable: true })
    expect(status.next.join(' ')).toContain('output unavailable')
    status = await f.run('cronus_implemented', { expectedRevision: status.revision, baseline: true })
    await f.run('cronus_verify', { expectedRevision: status.revision })
    await finishShell('node --test test/value.test.js', 'baseline-retry', 'baseline')
    status = await f.run('cronus_status', {})
    fs.writeFileSync(path.join(f.root, 'src/value.js'), 'export const value = 3')
  }
  status = await f.run('cronus_implemented', { expectedRevision: status.revision })
  await f.run('cronus_verify', { expectedRevision: status.revision })
  await finishShell('node --test test/value.test.js', 'check', 'Check passed')
  status = await f.run('cronus_status', {})
  expect(await f.run('cronus_finalize', { expectedRevision: status.revision }))
    .toMatchObject({ success: true, achieved: 'local_verified' })
})

it('logs settlement errors and retains the native claim for recovery', async () => {
  const f = await fixture()
  await f.run('cronus_control', { command: 'start L1' })
  let status = await f.run('cronus_status', {})
  let denial = ''
  try { f.before({ command: status.activation.probes[0].command, workdir: f.root }, { id: 'guard' }) }
  catch (error) { denial = (error as Error).message }
  await f.send('session.tool.failed', {
    sessionID: 'session', assistantMessageID: 'message-shell', id: 'guard', executed: false,
    error: { type: 'unknown', message: denial }
  })
  status = await f.run('cronus_status', {})
  const call = f.before({ command: status.activation.probes[1].command, workdir: f.root }, { id: 'inventory' })
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const after = vi.spyOn(NativeSession.prototype, 'after').mockImplementation(() => { throw new Error('store failed') })
  try {
    await f.send('shell.created', { info: {
      id: 'sh_inventory', status: 'running', command: call.input.command, cwd: f.root, file: path.join(f.root, 'out'),
      metadata: { sessionID: 'session', callID: 'inventory' }
    } })
    await f.send('shell.exited', { id: 'sh_inventory', status: 'exited', exit: 0 })
    f.hooks.get('execute.after')?.({
      ...call, status: 'completed', result: { output: { exitCode: 0 }, metadata: { status: 'completed' } }
    })
    expect(log).toHaveBeenCalledWith(expect.stringContaining('ownership retained'), expect.any(Error))
  } finally { log.mockRestore(); after.mockRestore() }
  await expect(f.dispose()).rejects.toThrow('Native checks have not settled')
})

it('retains a failed invocation until late shell events prove it stopped', async () => {
  const f = await fixture()
  await f.run('cronus_control', { command: 'start L1' })
  let status = await f.run('cronus_status', {})
  let denial = ''
  try { f.before({ command: status.activation.probes[0].command, workdir: f.root }, { id: 'guard' }) }
  catch (error) { denial = (error as Error).message }
  await f.send('session.tool.failed', {
    sessionID: 'session', assistantMessageID: 'message-shell', id: 'guard', executed: false,
    error: { type: 'unknown', message: denial }
  })
  status = await f.run('cronus_status', {})
  const call = f.before({ command: status.activation.probes[1].command, workdir: f.root }, { id: 'inventory' })
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    await f.send('session.tool.failed', {
      sessionID: 'session', assistantMessageID: 'message-shell', id: 'inventory', executed: false,
      error: { type: 'unknown', message: 'another pre-hook rejected' }
    })
    expect(log).toHaveBeenCalledWith(expect.stringContaining('ownership retained'))
    expect((await f.run('cronus_status', {})).activation.probes[1].status).toBe('running')
    await f.send('shell.created', { info: {
      id: 'sh_inventory', status: 'running', command: call.input.command, cwd: f.root, file: path.join(f.root, 'out'),
      metadata: { sessionID: 'session', callID: 'inventory' }
    } })
    await f.send('shell.exited', { id: 'sh_inventory', status: 'exited', exit: 1 })
    expect((await f.run('cronus_status', {})).activation.probes[1].status).toBe('unverified')
  } finally { log.mockRestore() }
})

it('reports event stream loss and retains an unsettled claim for recovery', async () => {
  const f = await fixture()
  await f.run('cronus_control', { command: 'start L1' })
  let status = await f.run('cronus_status', {})
  let denial = ''
  try { f.before({ command: status.activation.probes[0].command, workdir: f.root }, { id: 'guard' }) }
  catch (error) { denial = (error as Error).message }
  await f.send('session.tool.failed', {
    sessionID: 'session', assistantMessageID: 'message-shell', id: 'guard', executed: false,
    error: { type: 'unknown', message: denial }
  })
  status = await f.run('cronus_status', {})
  f.before({ command: status.activation.probes[1].command, workdir: f.root }, { id: 'inventory' })
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    await f.endStream()
    expect(log).toHaveBeenCalledWith(expect.stringContaining('event stream ended'))
  } finally { log.mockRestore() }
  await expect(f.dispose()).rejects.toThrow('Native checks have not settled')
})

it('settles only a matching native shell permission rejection before spawn', async () => {
  const f = await fixture()
  await f.run('cronus_control', { command: 'start L1' })
  let status = await f.run('cronus_status', {})
  let denial = ''
  try { f.before({ command: status.activation.probes[0].command, workdir: f.root }, { id: 'guard' }) }
  catch (error) { denial = (error as Error).message }
  await f.send('session.tool.failed', {
    sessionID: 'session', assistantMessageID: 'message-shell', id: 'guard', executed: false,
    error: { type: 'unknown', message: denial }
  })
  status = await f.run('cronus_status', {})
  f.before({ command: status.activation.probes[1].command, workdir: f.root }, { id: 'inventory' })
  await f.send('permission.asked', {
    id: 'per_wrong', sessionID: 'session', action: 'shell',
    source: { type: 'tool', id: 'inventory', messageID: 'other-message' }
  })
  await f.send('permission.replied', { requestID: 'per_wrong', sessionID: 'session', reply: 'reject' })
  expect((await f.run('cronus_status', {})).activation.probes[1].status).toBe('running')
  await f.send('permission.asked', {
    id: 'per_right', sessionID: 'session', action: 'shell',
    source: { type: 'tool', id: 'inventory', messageID: 'message-shell' }
  })
  await f.send('permission.replied', { requestID: 'per_right', sessionID: 'session', reply: 'reject' })
  await f.send('session.tool.failed', {
    sessionID: 'session', assistantMessageID: 'message-shell', id: 'inventory',
    error: { type: 'aborted', message: 'The user declined this tool call' }, executed: false
  })
  expect((await f.run('cronus_status', {})).activation.probes[1].status).toBe('unverified')
})

it('bounds unmanaged invocation history without affecting unmanaged calls', async () => {
  const f = await fixture()
  for (let i = 0; i < 8193; i++) f.before({ command: 'unmanaged' }, { id: `old-${i}` })
  expect(() => f.before({ command: 'still unmanaged' }, { id: 'later' })).not.toThrow()
  await expect(f.run('cronus_control', { command: 'start L1' })).rejects.toThrow('history capacity exceeded')
})

it('keeps event subscriptions alive when deletion retains an uncertain native claim', async () => {
  const f = await fixture()
  await f.run('cronus_control', { command: 'start L1' })
  let status = await f.run('cronus_status', {})
  let denial = ''
  try { f.before({ command: status.activation.probes[0].command, workdir: f.root }, { id: 'guard' }) }
  catch (error) { denial = (error as Error).message }
  await f.send('session.tool.failed', {
    sessionID: 'session', assistantMessageID: 'message-shell', id: 'guard', executed: false,
    error: { type: 'unknown', message: denial }
  })
  status = await f.run('cronus_status', {})
  f.before({ command: status.activation.probes[1].command, workdir: f.root }, { id: 'inventory' })
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    await f.send('session.deleted', { sessionID: 'session' })
    expect(log).toHaveBeenCalledWith(expect.stringContaining('session shutdown failed'), expect.any(Error))
    await expect(f.run('cronus_control', { command: 'resume' })).rejects.toThrow('Previous owner is still live')
    expect(f.permissionEvaluated()).toBe('ask')
  } finally { log.mockRestore() }
})
