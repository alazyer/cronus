import { afterEach, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ToolContext } from '@opencode-ai/plugin'
import cronus from '../src/index.js'
import { isRecord, KnowledgeStore } from '@cronus/core/native'
import type { NativeStatus } from '@cronus/core/native'
import { enablePlaybook, enableTaste, inventoryOutput } from '../../cronus-core/test/native-fixture.js'

const roots: string[] = []
const disposers: (() => Promise<void>)[] = []
afterEach(async () => {
  vi.useRealTimers()
  for (const dispose of disposers.splice(0)) await dispose()
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

async function fixture(knowledge = false) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-opencode-')))
  roots.push(root)
  for (const dir of ['.git', 'src', 'test']) fs.mkdirSync(path.join(root, dir))
  fs.writeFileSync(path.join(root, 'SPEC.md'), 'AC1: value equals 2')
  fs.writeFileSync(path.join(root, 'src/value.js'), 'export const value = 2')
  fs.writeFileSync(path.join(root, 'test/value.test.mjs'),
    "import assert from 'node:assert/strict'; import {value} from '../src/value.js'; assert.equal(value,2)")
  fs.writeFileSync(path.join(root, 'package.json'), '{"type":"module"}')
  const command = 'rtk proxy node --test test/value.test.mjs'
  fs.writeFileSync(path.join(root, 'cronus.native.json'), JSON.stringify({
    requirements: 'SPEC.md', scope: ['src', 'test', 'package.json'], checkInputs: ['test', 'package.json'],
    checks: [{ id: 'value', description: 'AC1 value equals 2', command }],
    criteria: [{ id: 'AC1', description: 'Value equals 2', checkIds: ['value'] }],
    ...(knowledge ? { knowledge: { mode: 'suggest' } } : {})
  }))
  const hooks = await cronus({ directory: root })
  const event = async (type: string, properties: Record<string, unknown>) => {
    if (!hooks.event) throw new Error('Event hook missing')
    await Reflect.apply(hooks.event, undefined, [{ event: { type, properties } }])
  }
  const dispose = () => event('server.instance.disposed', { directory: root })
  disposers.push(dispose)
  const permission = async (request: Parameters<ToolContext['ask']>[0], callID: string, messageID: string, reply = 'once') => {
    await event('permission.asked', {
      id: 'request-' + callID, sessionID: 'session', permission: request.permission,
      patterns: request.patterns, metadata: request.metadata, tool: { callID, messageID }
    })
    await event('permission.replied', { sessionID: 'session', requestID: 'request-' + callID, reply })
  }
  let sequence = 0
  const run = async (
    name: string, args: Record<string, unknown>,
    ask?: (request: Parameters<ToolContext['ask']>[0], callID: string, ctx: ToolContext) => Promise<void>
  ) => {
    const callID = `call-${++sequence}`
    const ctx: ToolContext = {
      sessionID: 'session', messageID: 'message-' + callID, agent: 'build', directory: root, worktree: root,
      abort: new AbortController().signal, metadata() {},
      ask: request => ask ? ask(request, callID, ctx) : permission(request, callID, ctx.messageID)
    }
    try {
      await hooks['tool.execute.before']?.({ tool: name, sessionID: 'session', callID }, { args })
      const definition = hooks.tool?.[name]
      if (!definition) throw new Error('Missing fixture tool ' + name)
      const result = await definition.execute(args, ctx)
      const output = typeof result === 'string' ? result : result.output
      await hooks['tool.execute.after']?.({ tool: name, sessionID: 'session', callID, args }, { title: name, output, metadata: {} })
      const parsed = JSON.parse(output) as NativeStatus
      if (!isRecord(parsed) || (typeof parsed.revision !== 'number' && name !== 'cronus_knowledge'
        && !(typeof args.command === 'string' && args.command.startsWith('knowledge ')))) {
        throw new Error('Invalid Cronus response')
      }
      return parsed
    } catch (error) {
      await event('message.part.updated', {
        part: { type: 'tool', tool: name, sessionID: 'session', callID, state: { status: 'error', error: String(error) } }
      })
      throw error
    }
  }
  const control = (command: string, ask?: Parameters<typeof run>[2]) => run('cronus_control', { command }, ask)
  const ready = async () => {
    let status = await control('start L1')
    status = await run('cronus_status', {})
    const activation = status.activation!
    for (const probe of activation.probes) {
      const callID = `activation-${probe.id}`
      const args = { command: probe.command, workdir: root }
      if (probe.id === 'activation-guard') {
        let denied: unknown
        try {
          await hooks['tool.execute.before']?.({ tool: 'bash', sessionID: 'session', callID }, { args })
        } catch (error) {
          denied = error
        }
        expect(String(denied)).toContain('CRONUS_GUARD_BLOCK')
        await event('message.part.updated', {
          part: { type: 'tool', tool: 'bash', sessionID: 'session', callID, state: { status: 'error', error: String(denied) } }
        })
      } else {
        await hooks['tool.execute.before']?.({ tool: 'bash', sessionID: 'session', callID }, { args })
        await hooks['shell.env']?.({ sessionID: 'session', callID, cwd: root }, { env: {} })
        await hooks['tool.execute.after']?.(
          { tool: 'bash', sessionID: 'session', callID, args },
          { title: 'Git inventory', output: inventoryOutput(activation.nonce, root), metadata: { exit: 0 } })
      }
    }
    status = await run('cronus_status', {})
    status = await run('cronus_plan', {
      expectedRevision: status.revision, content: 'Keep value 2 and verify AC1',
      ...(status.taste ? { advisoryNotes: 'Prefer a localized diff; mandatory AC1 remains unchanged.' } : {})
    })
    if (status.taste) {
      expect(JSON.parse(fs.readFileSync(path.join(root, status.plan!.artifact), 'utf8'))).toHaveProperty('advisoryNotes')
    }
    status = await control(`approve ${status.revision}`)
    status = await run('cronus_implemented', { expectedRevision: status.revision })
    return run('cronus_verify', { expectedRevision: status.revision })
  }
  const beforeBash = () => hooks['tool.execute.before']?.(
    { tool: 'bash', sessionID: 'session', callID: 'native-bash' }, { args: { command, workdir: root } })
  const cwd = (directory: string = root) => hooks['shell.env']?.(
    { sessionID: 'session', callID: 'native-bash', cwd: directory }, { env: {} })
  const afterBash = (exit: number | null, args: Record<string, unknown> = { command }) => hooks['tool.execute.after']?.(
    { tool: 'bash', sessionID: 'session', callID: 'native-bash', args }, { title: 'check', output: 'Native fixture output', metadata: { exit } })
  return { root, hooks, event, run, control, permission, ready, beforeBash, cwd, afterBash, command, dispose }
}

it.each([false, true])('allows controls only after a matching native manual-once receipt (taste: %s)', async taste => {
  const f = await fixture()
  expect(f.hooks.tool?.cronus_implemented?.args).toHaveProperty('baseline')
  if (taste) enableTaste(f.root)
  const before = await f.ready()
  if (taste) expect(before).toMatchObject({ taste: { profileId: 'minimal-change' } })
  else expect(before).not.toHaveProperty('taste')
  await f.beforeBash()
  await f.cwd()
  await f.afterBash(0)
  const status = await f.run('cronus_status', {})
  const result = await f.run('cronus_finalize', { expectedRevision: status.revision })
  expect(result).toMatchObject({ success: true, achieved: 'local_verified' })
  expect(result.taste).toEqual(before.taste)
})

async function knowledgeFixture() {
  const f = await fixture(true)
  await f.ready()
  await f.beforeBash()
  await f.cwd()
  await f.afterBash(0)
  let status = await f.run('cronus_status', {})
  const content = JSON.stringify({
    claim: 'Bind an OpenCode check to the resolved native cwd, not only the supplied workdir argument.',
    reuseWhen: 'When diagnosing OpenCode verification after a workdir change.',
    reasonToKeep: 'Avoids crediting a successful result from a different worktree.',
    evidenceRefs: [status.checks[0]!.artifact], appliesTo: ['src/value.js']
  })
  await expect(f.run('cronus_knowledge', { action: 'accept', content })).rejects.toThrow('only propose or lookup')
  const proposed = await f.run('cronus_knowledge', {
    action: 'propose', content, expectedRevision: status.revision, operationId: 'opencode-knowledge'
  })
  if (!isRecord(proposed) || !isRecord(proposed.record) || typeof proposed.record.id !== 'string') {
    throw new Error('Missing knowledge record')
  }
  status = await f.run('cronus_status', {})
  await f.run('cronus_finalize', { expectedRevision: status.revision })
  return { ...f, store: new KnowledgeStore(f.root), recordId: proposed.record.id, status, content }
}

it('approves knowledge only with a matching human-once receipt and supports explicit post-run lookup', async () => {
  const f = await knowledgeFixture()
  const preview = f.store.preview(f.recordId)
  const command = `knowledge accept ${f.recordId} ${preview.revision} ${preview.digest}`
  await expect(f.control(command, (request, callID, ctx) => f.permission(request, callID, ctx.messageID, 'always'))).rejects.toThrow('manual allow-once')
  await expect(f.run('cronus_knowledge', { action: 'propose', content: f.content })).rejects.toThrow('explicit human')
  expect((await f.control(command)).outcome).toBe('accepted')
  await f.control(`knowledge open ${f.status.runId}`)
  expect(await f.run('cronus_knowledge', {
    action: 'lookup', content: '{"query":"resolved native cwd","paths":["src/value.js"]}'
  })).toMatchObject({ outcome: 'found', records: [{ id: f.recordId }] })
  const accepted = f.store.preview(f.recordId)
  await f.control(`knowledge deprecate ${f.recordId} ${accepted.revision} ${accepted.digest}`)
  expect(await f.run('cronus_knowledge', {
    action: 'lookup', content: '{"query":"resolved native cwd","paths":["src/value.js"]}'
  })).toMatchObject({ records: [] })
  await f.control('knowledge close')
})

it('rejects knowledge approval when another human decision changes the target during the prompt', async () => {
  const f = await knowledgeFixture()
  const preview = f.store.preview(f.recordId)
  await expect(f.control(`knowledge accept ${f.recordId} ${preview.revision} ${preview.digest}`, async (request, callID, ctx) => {
    f.store.decide(f.recordId, 'reject', preview.revision, preview.digest, 'other-human-decision', 'human:other')
    await f.permission(request, callID, ctx.messageID)
  })).rejects.toThrow('scope/revision changed')
  expect(f.store.preview(f.recordId).record.status).toBe('rejected')
})

it.each(['auto-allow', 'missing-asked', 'wrong-call', 'wrong-nonce', 'wrong-pattern', 'always', 'reject'])(
  'does not let %s authorize model-requested controls', async mode => {
    const f = await fixture()
    vi.useFakeTimers()
    const pending = f.control('start L1', async (request, callID, ctx) => {
      if (mode === 'always' || mode === 'reject') {
        await f.permission(request, callID, ctx.messageID, mode)
        return
      }
      if (mode !== 'auto-allow' && mode !== 'missing-asked') {
        await f.event('permission.asked', {
          id: 'wrong', sessionID: 'session', permission: request.permission,
          patterns: mode === 'wrong-pattern' ? ['different scope'] : request.patterns,
          metadata: mode === 'wrong-nonce' ? { cronusNonce: 'forged' } : request.metadata,
          tool: { callID: mode === 'wrong-call' ? 'other' : callID, messageID: ctx.messageID }
        })
      }
      await f.event('permission.replied', { sessionID: 'session', requestID: 'wrong', reply: 'once' })
    })
    const rejected = expect(pending).rejects.toThrow(/No matching manual|manual allow-once/)
    await vi.advanceTimersByTimeAsync(5000)
    await rejected
    expect(fs.existsSync(path.join(f.root, '.cronus-evidence'))).toBe(false)
    expect(await f.control('start L1')).toMatchObject({ revision: 0 })
  })

it.each(['SPEC.md', 'test/value.test.mjs'])('rejects approval if %s changes during the native prompt', async filename => {
  const f = await fixture()
  await expect(f.control('start L1', async (request, callID, ctx) => {
    fs.appendFileSync(path.join(f.root, filename), '\nDifferent approved input')
    await f.permission(request, callID, ctx.messageID)
  })).rejects.toThrow('scope/revision changed')
  expect(fs.existsSync(path.join(f.root, '.cronus-evidence'))).toBe(false)
})

it('rejects changed taste context while a native start permission is pending', async () => {
  const f = await fixture()
  enableTaste(f.root)
  await expect(f.control('start L1', async (request, callID, ctx) => {
    fs.appendFileSync(path.join(f.root, 'cronus.taste.json'), '\n')
    await f.permission(request, callID, ctx.messageID)
  })).rejects.toThrow('scope/revision changed')
  expect(fs.existsSync(path.join(f.root, '.cronus-evidence'))).toBe(false)
})

it('does not consume even a matching manual receipt after native cancellation', async () => {
  const f = await fixture()
  await expect(f.control('start L1', async (request, callID, ctx) => {
    await f.permission(request, callID, ctx.messageID)
    const abort = new AbortController()
    abort.abort()
    ctx.abort = abort.signal
  })).rejects.toThrow('cancelled')
  expect(fs.existsSync(path.join(f.root, '.cronus-evidence'))).toBe(false)
})

it('cleans denied controls and rejects concurrent control requests without deleting the first receipt', async () => {
  const f = await fixture()
  await expect(f.control('start L1', async () => { throw new Error('Native permission denied') })).rejects.toThrow('permission denied')
  let ready!: () => void
  let release!: () => void
  const asked = new Promise<void>(resolve => { ready = resolve })
  const wait = new Promise<void>(resolve => { release = resolve })
  const first = f.control('start L1', async (request, callID, ctx) => {
    ready()
    await wait
    await f.permission(request, callID, ctx.messageID)
  })
  await asked
  await expect(f.control('start L1')).rejects.toThrow('Concurrent')
  release()
  expect(await first).toMatchObject({ revision: 0 })
})

it.each([7, null])('does not count canonical exit %s as a successful check', async exit => {
  const f = await fixture()
  await f.ready()
  await f.beforeBash()
  await f.cwd()
  await f.afterBash(exit)
  const result = await f.run('cronus_status', {})
  expect(result.checks).toEqual([expect.objectContaining({ status: 'failed' })])
  expect(result.success).toBe(false)
})

it.each(['missing-cwd', 'missing-command', 'mutated-command'])('fails closed on %s proof', async missing => {
  const f = await fixture()
  await f.ready()
  await f.beforeBash()
  if (missing !== 'missing-cwd') await f.cwd()
  await f.afterBash(0, missing === 'missing-command' ? {} : { command: missing === 'mutated-command' ? 'different command' : f.command })
  const status = await f.run('cronus_status', {})
  expect(status.checks).toEqual([expect.objectContaining({ status: 'failed' })])
  expect(status.success).toBe(false)
})

it('rejects a resolved cwd mismatch and records native error/denial as failure', async () => {
  const f = await fixture()
  await f.ready()
  await f.beforeBash()
  await expect(f.cwd(path.join(f.root, 'src'))).rejects.toThrow('cwd')
  await f.event('message.part.updated', {
    part: { type: 'tool', tool: 'bash', sessionID: 'session', callID: 'native-bash', state: { status: 'error', error: 'Native denial' } }
  })
  const status = await f.run('cronus_status', {})
  expect(status.checks).toEqual([expect.objectContaining({ status: 'failed' })])
})

it('releases idle ownership on native disposal and does not hijack existing slash commands or permission denies', async () => {
  const f = await fixture()
  const config = { command: { cronus: { template: 'user command' } }, permission: { cronus_control: 'deny' } }
  if (!f.hooks.config) throw new Error('Config hook missing')
  await Reflect.apply(f.hooks.config, undefined, [config])
  expect(config).toEqual({ command: { cronus: { template: 'user command' } }, permission: { cronus_control: 'deny' } })
  expect(f.hooks['command.execute.before']).toBeUndefined()
  await f.control('start L1')
  await f.dispose()
  const replacement = await cronus({ directory: f.root })
  if (!replacement.tool?.cronus_status) throw new Error('Missing status')
  const owner = JSON.parse(fs.readFileSync(path.join(f.root, '.cronus-evidence/control/writer/owner.json'), 'utf8'))
  expect(owner.released).toBe(true)
})

it('binds playbook preview into OpenCode permission scope and rejects mid-approval playbook changes', async () => {
  const f = await fixture()
  enablePlaybook(f.root, 'bug-fix')
  let seenPlaybook: unknown
  const started = await f.control('start L1', async (request, callID, ctx) => {
    seenPlaybook = request.metadata?.scope && isRecord(request.metadata.scope)
      ? request.metadata.scope.playbook : undefined
    await f.permission(request, callID, ctx.messageID)
  })
  expect(seenPlaybook).toMatchObject({ id: 'bug-fix', source: 'builtin' })
  expect(started.playbook).toMatchObject({ id: 'bug-fix', activeStage: 'understand' })
})

it('handles whitespace-tokenized start/help previews, missing shell.env cwd, and session.deleted cleanup', async () => {
  const f = await fixture()
  // help preview works even before any run exists
  const helpResult = await f.control('h')
  expect(helpResult).toMatchObject({ runId: 'cronus-help' })
  // tab-separated start command previews cleanly
  const started = await f.control('start\tL1')
  expect(started).toMatchObject({ revision: 0, stage: 'understand' })

  // Finish activation and verify missing/nonexistent cwd in shell.env fails closed with canonical message
  const activation = (await f.run('cronus_status', {})).activation!
  for (const probe of activation.probes) {
    const callID = `act-${probe.id}`
    const args = { command: probe.command, workdir: f.root }
    if (probe.id === 'activation-guard') {
      await expect(f.hooks['tool.execute.before']?.({ tool: 'bash', sessionID: 'session', callID }, { args })).rejects.toThrow('CRONUS_GUARD_BLOCK')
      await f.event('message.part.updated', {
        part: { type: 'tool', tool: 'bash', sessionID: 'session', callID, state: { status: 'error', error: `CRONUS_GUARD_BLOCK:${activation.nonce}` } }
      })
    } else {
      await f.hooks['tool.execute.before']?.({ tool: 'bash', sessionID: 'session', callID }, { args })
      await expect(f.cwd(path.join(f.root, 'does-not-exist-dir'))).resolves.toBeUndefined()
      await expect(f.hooks['shell.env']?.({ sessionID: 'session', callID, cwd: path.join(f.root, 'does-not-exist-dir') }, { env: {} }))
        .rejects.toThrow('Resolved native shell cwd does not match')
      await f.hooks['shell.env']?.({ sessionID: 'session', callID, cwd: f.root }, { env: {} })
      await f.hooks['tool.execute.after']?.(
        { tool: 'bash', sessionID: 'session', callID, args },
        { title: 'Git inventory', output: inventoryOutput(activation.nonce, f.root), metadata: { exit: 0 } })
    }
  }

  // Non-guard denied shell must not register in bashCalls
  await expect(f.hooks['tool.execute.before']?.(
    { tool: 'bash', sessionID: 'session', callID: 'denied-shell' },
    { args: { command: 'echo blocked', workdir: f.root } }
  )).rejects.toThrow('exact pending verification commands')
  await expect(f.hooks['shell.env']?.({ sessionID: 'session', callID: 'denied-shell', cwd: '/nonexistent' }, { env: {} }))
    .resolves.toBeUndefined()

  // Pending control receipt wakes immediately and rejects when session.deleted fires
  let askStarted!: () => void
  const asked = new Promise<void>(resolve => { askStarted = resolve })
  const pending = f.control('status', async () => { askStarted() })
  await asked
  await f.event('session.deleted', { info: { id: 'session' } })
  await expect(pending).rejects.toThrow('manual allow-once')
  const owner = JSON.parse(fs.readFileSync(path.join(f.root, '.cronus-evidence/control/writer/owner.json'), 'utf8'))
  expect(owner.released).toBe(true)

  // Verify server.instance.disposed cleans internal maps even when a session throws HOST_WORK_PENDING
  const resumed = await f.control('resume')
  const guardProbe = resumed.activation!.probes[0]!
  await expect(f.hooks['tool.execute.before']?.(
    { tool: 'bash', sessionID: 'session', callID: 'resumed-guard' },
    { args: { command: guardProbe.command, workdir: f.root } }
  )).rejects.toThrow('CRONUS_GUARD_BLOCK')
  await expect(f.dispose()).rejects.toThrow('not settled')
  await expect(f.dispose()).resolves.toBeUndefined()
})
