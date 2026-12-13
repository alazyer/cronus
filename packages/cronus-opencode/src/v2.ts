import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  NativeSession, NATIVE_TOOLS, NATIVE_WORKFLOW, KNOWLEDGE_TOOL, GUARD_BLOCK_PREFIX,
  isRecord, nativeText, nativeTextAvailable, nativeToolAction, previewNativeStart
} from '@cronus/core/native'

// The v2 Promise API is structurally distinct from @opencode-ai/plugin 1.x.
interface Call {
  tool: string
  sessionID: string
  messageID: string
  id: string
  agent: string
  codemode: boolean
  input: unknown
}
interface ToolContext {
  sessionID: string
  messageID: string
  id: string
  agent: string
  codemode?: boolean
  automation?: unknown
  signal: AbortSignal
}
interface ToolDefinition {
  name: string
  description: string
  input: object
  options: { codemode: false }
  execute: (input: unknown, context: ToolContext) => Promise<{ content: string }>
}
interface Registration { dispose(): Promise<void> }
interface Context {
  location: { directory: string; workspaceID?: string }
  tool: {
    transform(callback: (editor: { add(tool: ToolDefinition): void }) => void): Promise<Registration>
    hook(name: 'execute.before', callback: (input: Call) => void): Promise<Registration>
    hook(name: 'execute.after', callback: (input: Call & { status: 'completed' | 'error'; result?: unknown; error?: unknown }) => void): Promise<Registration>
  }
  permission: {
    hook(name: 'evaluate', callback: (input: {
      action: string; metadata?: Record<string, unknown>; effect: string
    }) => void): Promise<Registration>
    assert(input: object): Promise<void>
  }
  event: { subscribe(options: { types: string[]; signal: AbortSignal }): AsyncIterable<unknown> }
}
interface Receipt {
  call: Call
  nonce: string
  resource: string
  requestID?: string
  reply?: string
  wake?: () => void
  cancel: AbortController
}

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const key = (sessionID: string, id: string) => JSON.stringify([sessionID, id])
const missingProof = 'Native shell command/cwd/exit evidence is missing, ambiguous or unverified'
const fields = {
  expectedRevision: { type: 'integer', minimum: 0 },
  content: { type: 'string' },
  operationId: { type: 'string' }
}
const schema = (properties: object, required: string[] = []) => ({
  type: 'object', properties, required, additionalProperties: false
})
const maxSessions = 512
const maxCalls = 8192
const maxPermissions = 1024

async function waitForReply(receipt: Receipt, signal: AbortSignal): Promise<void> {
  if (signal.aborted) throw new Error('Cronus human approval was cancelled')
  if (!receipt.reply) await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      delete receipt.wake
    }
    const abort = () => { cleanup(); reject(new Error('Cronus human approval was cancelled')) }
    const timer = setTimeout(() => {
      cleanup()
      reject(new Error('No matching manual permission receipt; automatic allow cannot authorize Cronus controls'))
    }, 5000)
    receipt.wake = () => { cleanup(); resolve() }
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
  })
  if (receipt.reply !== 'once') throw new Error('Cronus controls require a manual allow-once decision')
}

export default {
  id: 'cronus',
  async setup(host: Context): Promise<() => Promise<void>> {
    const directory = host.location.directory
    const sessions = new Map<string, NativeSession>()
    const controls = new Map<string, { call: Call; digest: string }>()
    const receipts = new Map<string, Receipt>()
    const denials = new Map<string, {
      call: Call; message: string; created?: boolean; timer: ReturnType<typeof setTimeout>
    }>()
    const calls = new Map<string, {
      call: Call; command: string; digest: string; shellID?: string; verified?: boolean; ambiguous?: boolean; permissionRejected?: boolean
      exit?: { status: unknown; exit: unknown }
      after?: { passed: boolean; output: string; outputAvailable: boolean; final: boolean; backgroundID?: string }
      timer?: ReturnType<typeof setTimeout>
    }>()
    const exits = new Map<string, { status: unknown; exit: unknown; duplicate: boolean }>()
    const shellOwners = new Map<string, string>()
    const shellPermissions = new Map<string, string>()
    const usedCalls = new Map<string, { ids: Set<string>; overflow: boolean }>()
    const registrations: Registration[] = []
    const stopped = new AbortController()
    let disposed = false
    let eventsAvailable = true
    let historySaturated = false
    const session = (id: string) => {
      let managed = sessions.get(id)
      if (!managed) {
        if (sessions.size >= maxSessions) throw new Error('Cronus session capacity reached; retry after session cleanup')
        managed = new NativeSession(directory, 'opencode', id)
        sessions.set(id, managed)
      }
      return managed
    }
    const cancelReceipt = (id: string) => {
      const receipt = receipts.get(id)
      if (receipt) { receipt.reply = 'cancelled'; receipt.cancel.abort(); receipt.wake?.(); receipts.delete(id) }
      controls.delete(id)
    }
    const settleDenial = (id: string, output: string) => {
      const pending = denials.get(id)
      if (!pending) return
      sessions.get(pending.call.sessionID)?.after(pending.call.id, { passed: false, output, outputAvailable: false })
      clearTimeout(pending.timer)
      denials.delete(id)
    }
    const settleShell = (id: string) => {
      const call = calls.get(id)
      if (!call?.after || !call.shellID || !call.exit || call.ambiguous) return
      if (call.after.backgroundID && call.after.backgroundID !== call.shellID) {
        call.ambiguous = true
        return
      }
      const managed = sessions.get(call.call.sessionID)
      if (!managed) return
      if (call.timer) clearTimeout(call.timer)
      try {
        managed.after(call.call.id, {
          passed: call.verified === true && call.after.passed && call.after.final
            && call.exit.status === 'exited' && call.exit.exit === 0,
          output: call.verified ? call.after.output : `${missingProof}\n${call.after.output}`,
          outputAvailable: call.after.outputAvailable,
          observedCommand: call.verified ? call.command : ''
        })
      } catch (error) {
        console.error('Cronus shell evidence settlement failed; ownership retained for recovery:', error)
        call.ambiguous = true
        return
      }
      calls.delete(id)
      shellOwners.delete(call.shellID)
      exits.delete(call.shellID)
      if (!calls.size) exits.clear()
      for (const [requestID, owner] of shellPermissions) if (owner === id) shellPermissions.delete(requestID)
    }
    const shutdownSession = (id: string) => {
      cancelReceipt(id)
      let firstError: unknown
      for (const [k, denial] of denials) {
        if (denial.call.sessionID !== id) continue
        try { settleDenial(k, 'Native denial was not confirmed') }
        catch (error) { firstError ??= error; clearTimeout(denial.timer); denials.delete(k) }
      }
      try { sessions.get(id)?.shutdown() } catch (error) { firstError ??= error } finally {
        sessions.delete(id)
        usedCalls.delete(id)
        for (const [k, call] of calls) if (call.call.sessionID === id) {
          if (call.timer) clearTimeout(call.timer)
          if (call.shellID) { shellOwners.delete(call.shellID); exits.delete(call.shellID) }
          calls.delete(k)
          for (const [requestID, owner] of shellPermissions) if (owner === k) shellPermissions.delete(requestID)
        }
        if (!calls.size) exits.clear()
      }
      if (firstError) throw firstError
    }
    const onEvent = (event: unknown) => {
      if (!isRecord(event) || !isRecord(event.data)) return
      const data = event.data
      if (event.type === 'shell.created' && isRecord(data.info)) {
        const info = data.info
        const metadata = isRecord(info.metadata) ? info.metadata : {}
        if (typeof metadata.sessionID !== 'string' || typeof metadata.callID !== 'string' || typeof info.id !== 'string') return
        const k = key(metadata.sessionID, metadata.callID)
        const denial = denials.get(k)
        if (denial) denial.created = true
        const call = calls.get(k)
        if (!call) return
        if (call.shellID || shellOwners.has(info.id)) {
          call.verified = false
          call.ambiguous = true
          const owner = shellOwners.get(info.id)
          if (owner && calls.get(owner)) {
            calls.get(owner)!.verified = false
            calls.get(owner)!.ambiguous = true
          }
          return
        }
        call.shellID = info.id
        shellOwners.set(info.id, k)
        let cwd: string | undefined
        try { if (typeof info.cwd === 'string') cwd = fs.realpathSync(info.cwd) } catch { /* unverified */ }
        call.verified = host.location.workspaceID === undefined && typeof info.file === 'string'
          && path.isAbsolute(info.file) && typeof info.cwd === 'string' && path.isAbsolute(info.cwd)
          && cwd === sessions.get(metadata.sessionID)?.worktreeRoot && info.command === call.command
          && info.status === 'running' && metadata.background !== true
        const exited = exits.get(info.id)
        if (exited) {
          call.exit = exited
          if (exited.duplicate) call.verified = false
        }
        settleShell(k)
        return
      }
      if (event.type === 'shell.exited' && typeof data.id === 'string' && calls.size) {
        const previous = exits.get(data.id)
        if (previous) previous.duplicate = true
        else {
          if (exits.size >= 256) exits.delete(exits.keys().next().value!)
          exits.set(data.id, { status: data.status, exit: data.exit, duplicate: false })
        }
        const owner = shellOwners.get(data.id)
        const call = owner ? calls.get(owner) : undefined
        if (call && owner) {
          call.exit = exits.get(data.id)
          if (previous) call.verified = false
          settleShell(owner)
        }
        return
      }
      if (typeof data.sessionID !== 'string') return
      const receipt = receipts.get(data.sessionID)
      if (event.type === 'permission.asked' && typeof data.id === 'string'
        && (data.action === 'shell' || data.action === 'external_directory') && isRecord(data.source)
        && data.source.type === 'tool' && typeof data.source.id === 'string') {
        const k = key(data.sessionID, data.source.id)
        const call = calls.get(k)
        if (call && !call.after && !call.shellID && data.source.messageID === call.call.messageID) {
          const previous = shellPermissions.get(data.id)
          if (previous && previous !== k) {
            call.ambiguous = true
            const other = calls.get(previous)
            if (other) other.ambiguous = true
          } else if (shellPermissions.size < maxPermissions) shellPermissions.set(data.id, k)
        }
      }
      if (event.type === 'permission.replied' && typeof data.requestID === 'string') {
        const k = shellPermissions.get(data.requestID)
        const call = k ? calls.get(k) : undefined
        if (call && data.sessionID === call.call.sessionID && data.reply === 'reject') call.permissionRejected = true
        if (k) shellPermissions.delete(data.requestID)
      }
      if (event.type === 'permission.asked' && receipt) {
        const source = isRecord(data.source) ? data.source : {}
        const metadata = isRecord(data.metadata) ? data.metadata : {}
        if (source.type === 'tool' && source.id === receipt.call.id && source.messageID === receipt.call.messageID
          && data.action === 'cronus_control' && metadata.cronusNonce === receipt.nonce
          && Array.isArray(data.resources) && data.resources.length === 1 && data.resources[0] === receipt.resource
          && typeof data.id === 'string' && !receipt.requestID) receipt.requestID = data.id
      }
      if (event.type === 'permission.replied' && receipt && receipt.requestID
        && data.requestID === receipt.requestID && typeof data.reply === 'string' && !receipt.reply) {
        receipt.reply = data.reply
        receipt.wake?.()
      }
      if ((event.type === 'session.tool.failed' || event.type === 'session.tool.success') && typeof data.id === 'string') {
        const control = controls.get(data.sessionID)
        if (control?.call.id === data.id && control.call.messageID === data.assistantMessageID) {
          cancelReceipt(data.sessionID)
        }
      }
      if (event.type === 'session.tool.failed' && typeof data.id === 'string') {
        const k = key(data.sessionID, data.id)
        const pending = denials.get(k)
        const error = isRecord(data.error) ? data.error : {}
        if (pending && !pending.created && data.assistantMessageID === pending.call.messageID && data.executed === false
          && error.type === 'unknown' && error.message === pending.message) {
          settleDenial(k, pending.message)
        }
        const call = calls.get(k)
        if (call && call.call.messageID === data.assistantMessageID && call.permissionRejected && !call.shellID && !call.ambiguous) {
          try {
            sessions.get(data.sessionID)?.after(call.call.id, {
              passed: false, output: 'Native shell permission was rejected before process creation', outputAvailable: false
            })
            if (call.timer) clearTimeout(call.timer)
            calls.delete(k)
            if (!calls.size) exits.clear()
            for (const [requestID, owner] of shellPermissions) if (owner === k) shellPermissions.delete(requestID)
          } catch (error) {
            console.error('Cronus shell denial settlement failed; ownership retained for recovery:', error)
            call.ambiguous = true
          }
          return
        }
        if (call && call.call.messageID === data.assistantMessageID && !call.after) {
          call.after = { passed: false, final: false, output: 'Native tool failed without final shell evidence', outputAvailable: false }
          console.error('Cronus native tool failed without terminal shell proof; ownership retained until host completion or recovery')
          settleShell(k)
        }
      }
      if (event.type === 'session.deleted') {
        try { shutdownSession(data.sessionID) }
        catch (error) { console.error('Cronus session shutdown failed; ownership retained for recovery:', error) }
      }
    }
    const events = (async () => {
      try {
        for await (const event of host.event.subscribe({
          types: ['permission.asked', 'permission.replied', 'session.tool.failed', 'session.tool.success',
            'session.deleted', 'shell.created', 'shell.exited'],
          signal: stopped.signal
        })) onEvent(event)
      } catch (error) {
        if (!disposed) console.error('Cronus native event stream failed; evidence and controls remain unverified:', error)
      } finally {
        eventsAvailable = false
        if (!disposed) {
          console.error('Cronus native event stream ended; pending evidence and controls remain unverified')
          for (const id of receipts.keys()) cancelReceipt(id)
          for (const id of denials.keys()) {
            try { settleDenial(id, 'Native denial event stream ended without confirmation') }
            catch (error) { console.error('Cronus denial settlement failed; ownership retained for recovery:', error) }
          }
        }
      }
    })()
    void events

    const definitions: ToolDefinition[] = NATIVE_TOOLS.map(definition => ({
      name: definition.name,
      description: definition.description + (definition.name === 'cronus_status'
        ? '\nOpenCode: request cronus_control with a manual allow-once decision.\n' + NATIVE_WORKFLOW : ''),
      input: schema(definition.name === 'cronus_plan'
        ? { ...fields, advisoryNotes: { type: 'string', minLength: 1, maxLength: 200000 } }
        : definition.name === 'cronus_implemented' ? { ...fields, baseline: { type: 'boolean' } } : fields),
      options: { codemode: false },
      execute: async (input, ctx) => {
        if (!isRecord(input) || ctx.codemode || ctx.automation) throw new Error('Direct Cronus invocation required')
        return { content: JSON.stringify(session(ctx.sessionID).tool(definition.name, input)) }
      }
    }))
    definitions.push({
      name: KNOWLEDGE_TOOL.name, description: KNOWLEDGE_TOOL.description,
      input: schema({
        action: { enum: ['propose', 'lookup'] }, content: { type: 'string', minLength: 1, maxLength: 200000 },
        expectedRevision: fields.expectedRevision, operationId: { type: 'string', minLength: 1 }
      }, ['action', 'content']),
      options: { codemode: false },
      execute: async (input, ctx) => {
        if (!isRecord(input) || ctx.codemode || ctx.automation) throw new Error('Direct Cronus invocation required')
        return { content: JSON.stringify(session(ctx.sessionID).knowledgeTool(input)) }
      }
    })
    definitions.push({
      name: 'cronus_control',
      description: 'Request human Cronus control through a native manual allow-once permission.',
      input: schema({ command: { type: 'string', minLength: 1 } }, ['command']),
      options: { codemode: false },
      execute: async (input, ctx) => {
        const current = controls.get(ctx.sessionID)
        if (!isRecord(input) || typeof input.command !== 'string' || ctx.codemode || ctx.automation
          || !current || current.call.id !== ctx.id || current.call.messageID !== ctx.messageID
          || current.call.agent !== ctx.agent || current.digest !== hash(input)) {
          throw new Error('Canonical direct native control invocation is required')
        }
        if (receipts.has(ctx.sessionID)) throw new Error('Another Cronus control request is awaiting a human')
        const command = input.command
        const managed = session(ctx.sessionID)
        const tokens = command.trim().split(/\s+/)
        const snapshot = () => tokens[0] === 'start'
          ? previewNativeStart(directory, tokens[2] ?? 'cronus.native.json')
          : managed.previewHumanCommand(command)
        const before = snapshot()
        const receipt: Receipt = {
          call: current.call, nonce: randomUUID(), resource: `${command} [scope:${hash(before)}]`,
          cancel: new AbortController()
        }
        receipts.set(ctx.sessionID, receipt)
        const signal = AbortSignal.any([ctx.signal, stopped.signal, receipt.cancel.signal])
        try {
          if (signal.aborted) throw new Error('Cronus human approval was cancelled')
          await new Promise<void>((resolve, reject) => {
            const abort = () => reject(new Error('Cronus human approval was cancelled'))
            signal.addEventListener('abort', abort, { once: true })
            if (signal.aborted) abort()
            else void host.permission.assert({
              sessionID: ctx.sessionID, agent: ctx.agent, action: 'cronus_control',
              resources: [receipt.resource], save: [],
              metadata: { cronusNonce: receipt.nonce, command, scope: before },
              source: { type: 'tool', messageID: ctx.messageID, id: ctx.id }
            }).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
          })
          await waitForReply(receipt, signal)
          if (hash(snapshot()) !== hash(before)) throw new Error('Control scope/revision changed during human approval; request a new decision')
          return { content: JSON.stringify(managed.humanCommand(command)) }
        } finally {
          if (receipts.get(ctx.sessionID) === receipt) receipts.delete(ctx.sessionID)
          if (controls.get(ctx.sessionID) === current) controls.delete(ctx.sessionID)
        }
      }
    })

    const cleanup = async () => {
      if (disposed) return
      disposed = true
      stopped.abort()
      let firstError: unknown
      for (const id of sessions.keys()) {
        try { shutdownSession(id) } catch (error) { firstError ??= error }
      }
      for (const id of receipts.keys()) cancelReceipt(id)
      for (const registration of registrations.reverse()) {
        try { await registration.dispose() } catch (error) { firstError ??= error }
      }
      if (firstError) throw firstError
    }
    try {
      registrations.push(await host.permission.hook('evaluate', input => {
        if (input.action === 'cronus_control' && input.effect !== 'deny'
          && typeof input.metadata?.cronusNonce === 'string') input.effect = 'ask'
      }))
      registrations.push(await host.tool.hook('execute.before', input => {
        let seen = usedCalls.get(input.sessionID)
        const managed = sessions.get(input.sessionID)
        if (!seen && !historySaturated && usedCalls.size < maxSessions) {
          seen = { ids: new Set(), overflow: false }
          usedCalls.set(input.sessionID, seen)
        }
        if (!seen) {
          historySaturated = true
          if (managed?.active || input.tool === 'cronus_control') {
            throw new Error('Cronus invocation history capacity exceeded; restart the host for safe recovery')
          }
          return
        }
        if (!seen.ids.has(input.id) && seen.ids.size >= maxCalls) seen.overflow = true
        if (seen.overflow && (managed?.active || input.tool === 'cronus_control')) {
          throw new Error('Cronus invocation history capacity exceeded; restart the host for safe recovery')
        }
        if (seen.ids.has(input.id) && (managed?.active || input.tool === 'cronus_control')) {
          throw new Error('Duplicate native invocation')
        }
        if (!seen.overflow) seen.ids.add(input.id)
        if (input.tool === 'cronus_control') {
          if (!eventsAvailable) throw new Error('Cronus native event stream is unavailable')
          if (input.codemode || controls.has(input.sessionID)) throw new Error('Concurrent or Code Mode Cronus controls are not supported')
          controls.set(input.sessionID, { call: { ...input }, digest: hash(input.input) })
          return
        }
        if (!managed?.active) return
        if (input.codemode) throw new Error('Code Mode cannot run during a managed Cronus session')
        if (input.tool === 'shell' && !eventsAvailable) throw new Error('Cronus native event stream is unavailable')
        const invocationKey = key(input.sessionID, input.id)
        const action = input.tool === 'bash' ? { kind: 'unknown' as const }
          : nativeToolAction(input.tool === 'shell' ? 'bash' : input.tool, input.input, directory)
        const denied = managed.before(input.id, action)
        if (action.kind === 'shell' && action.command && denied?.startsWith(GUARD_BLOCK_PREFIX)) {
          const timer = setTimeout(() => {
            console.error('Cronus native denial was not confirmed; ownership retained until host completion or recovery')
          }, 30000)
          timer.unref()
          denials.set(invocationKey, { call: { ...input }, message: denied, timer })
        } else if (action.kind === 'shell' && action.command && !denied) {
          const call = { call: { ...input }, command: action.command, digest: hash(input.input),
            timer: setTimeout(() => {
              console.error('Cronus native shell has not settled; ownership retained until host completion or recovery')
            }, 30000) }
          call.timer.unref()
          calls.set(invocationKey, call)
        }
        if (denied) throw new Error(denied)
      }))
      registrations.push(await host.tool.hook('execute.after', input => {
        if (input.tool === 'cronus_control') {
          const current = controls.get(input.sessionID)
          if (current?.call.id === input.id && current.call.messageID === input.messageID) controls.delete(input.sessionID)
          return
        }
        const k = key(input.sessionID, input.id)
        const call = calls.get(k)
        if (!call || input.tool !== 'shell' || call.call.messageID !== input.messageID || call.after) return
        const result = isRecord(input.result) ? input.result : {}
        const output = isRecord(result.output) ? result.output : {}
        const metadata = isRecord(result.metadata) ? result.metadata : {}
        const final = input.status === 'completed' && metadata.status === 'completed'
          && output.shellID === undefined && metadata.shellID === undefined && typeof output.exitCode === 'number'
        const running = input.status === 'completed' && metadata.status === 'running'
        if (running && (typeof output.shellID !== 'string' || metadata.shellID !== output.shellID)) call.ambiguous = true
        call.after = {
          final, passed: final && output.exitCode === 0 && hash(input.input) === call.digest,
          output: input.status === 'completed' ? nativeText(result) : String(input.error),
          outputAvailable: input.status === 'completed' && nativeTextAvailable(result),
          ...(running && typeof output.shellID === 'string' ? { backgroundID: output.shellID } : {})
        }
        if (call.timer) clearTimeout(call.timer)
        call.timer = setTimeout(() => {
          if (calls.get(k) !== call) return
          if (call.ambiguous || !final) {
            console.error('Cronus native shell evidence is incomplete or ambiguous; ownership retained for recovery')
            return
          }
          try { sessions.get(input.sessionID)?.after(input.id, { passed: false, output: missingProof }) }
          catch (error) {
            console.error('Cronus shell evidence settlement failed; ownership retained for recovery:', error)
            call.ambiguous = true
            return
          }
          calls.delete(k)
          if (call.shellID) { shellOwners.delete(call.shellID); exits.delete(call.shellID) }
          if (!calls.size) exits.clear()
          for (const [requestID, owner] of shellPermissions) if (owner === k) shellPermissions.delete(requestID)
        }, 5000)
        call.timer.unref()
        settleShell(k)
      }))
      registrations.push(await host.tool.transform(editor => {
        for (const definition of definitions) editor.add(definition)
      }))
      return cleanup
    } catch (error) {
      await cleanup()
      throw error
    }
  }
}
