import { randomUUID, createHash } from 'node:crypto'
import fs from 'node:fs'
import { tool, type Plugin, type Hooks } from '@opencode-ai/plugin'
import {
  NativeSession, NATIVE_TOOLS, NATIVE_WORKFLOW, KNOWLEDGE_TOOL, GUARD_BLOCK_PREFIX, isRecord,
  nativeToolAction, previewNativeStart
} from '@cronus/core/native'

interface HumanReceipt {
  callID: string
  messageID: string
  nonce: string
  pattern: string
  requestID?: string
  reply?: string
  wake?: () => void
}

function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

async function manualReply(receipt: HumanReceipt, signal: AbortSignal): Promise<void> {
  if (signal.aborted) throw new Error('Cronus human approval was cancelled')
  if (!receipt.reply) {
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer)
        signal.removeEventListener('abort', abort)
        delete receipt.wake
      }
      const abort = () => {
        cleanup()
        reject(new Error('Cronus human approval was cancelled'))
      }
      const timer = setTimeout(() => {
        cleanup()
        reject(new Error('No matching manual permission receipt; automatic allow cannot authorize Cronus controls'))
      }, 5000)
      receipt.wake = () => { cleanup(); resolve() }
      signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) abort()
    })
  }
  if (receipt.reply !== 'once') throw new Error('Cronus controls require a manual allow-once decision; permanent/automatic permission is insufficient')
}

export default async function cronus({ directory }: Pick<Parameters<Plugin>[0], 'directory'>): Promise<Hooks> {
  const sessions = new Map<string, NativeSession>()
  const controlCalls = new Map<string, { callID: string; argumentsDigest: string }>()
  const receipts = new Map<string, HumanReceipt>()
  const bashCalls = new Map<string, { sessionID: string; command: string; cwdVerified: boolean }>()
  const clearControl = (sessionID: string, callID: string) => {
    if (controlCalls.get(sessionID)?.callID === callID) controlCalls.delete(sessionID)
  }
  const session = (id: string): NativeSession => {
    let value = sessions.get(id)
    if (!value) {
      value = new NativeSession(directory, 'opencode', id)
      sessions.set(id, value)
    }
    return value
  }
  const args = {
    expectedRevision: tool.schema.number().int().nonnegative().optional(),
    content: tool.schema.string().optional(),
    operationId: tool.schema.string().optional()
  }
  const tools: NonNullable<Hooks['tool']> = {}
  for (const definition of NATIVE_TOOLS) {
    tools[definition.name] = tool({
      description: definition.description + (definition.name === 'cronus_status'
        ? '\nOpenCode: /cronus instructions below mean request cronus_control({command: "..."}), then obtain a native manual allow-once permission. Slash commands are not an authorization channel.\n' + NATIVE_WORKFLOW : ''),
      args: definition.name === 'cronus_plan'
        ? { ...args, advisoryNotes: tool.schema.string().min(1).max(200_000).optional() }
        : definition.name === 'cronus_implemented'
          ? { ...args, baseline: tool.schema.boolean().optional() }
        : args,
      execute: async (input, ctx) => JSON.stringify(session(ctx.sessionID).tool(definition.name, input))
    })
  }
  tools[KNOWLEDGE_TOOL.name] = tool({
    description: KNOWLEDGE_TOOL.description,
    args: {
      action: tool.schema.enum(['propose', 'lookup']),
      content: tool.schema.string().min(1).max(200_000),
      expectedRevision: tool.schema.number().int().nonnegative().optional(),
      operationId: tool.schema.string().min(1).optional()
    },
    execute: async (input, ctx) => JSON.stringify(session(ctx.sessionID).knowledgeTool(input))
  })
  tools.cronus_control = tool({
    description: 'Request human Cronus control through a native allow-once permission dialog. Agent text or automatic allow cannot authorize it.',
    args: { command: tool.schema.string().min(1) },
    execute: async ({ command }, ctx) => {
      const call = controlCalls.get(ctx.sessionID)
      if (!call || call.argumentsDigest !== hash({ command })) throw new Error('Canonical native control invocation is required')
      if (receipts.has(ctx.sessionID)) throw new Error('Another Cronus control request is awaiting a human')
      const managed = session(ctx.sessionID)
      const commandTokens = command.trim().split(/\s+/)
      const snapshot = () => commandTokens[0] === 'start'
        ? previewNativeStart(directory, commandTokens[2] ?? 'cronus.native.json')
        : managed.previewHumanCommand(command)
      const before = snapshot()
      const receipt: HumanReceipt = {
        callID: call.callID, messageID: ctx.messageID, nonce: randomUUID(),
        pattern: `${command} [scope:${hash(before)}]`
      }
      receipts.set(ctx.sessionID, receipt)
      try {
        await ctx.ask({
          permission: 'cronus_control', patterns: [receipt.pattern], always: [],
          metadata: { cronusNonce: receipt.nonce, command, scope: before }
        })
        await manualReply(receipt, ctx.abort)
        if (hash(snapshot()) !== hash(before)) throw new Error('Control scope/revision changed during human approval; request a new decision')
        return JSON.stringify(managed.humanCommand(command))
      } finally {
        receipts.delete(ctx.sessionID)
        clearControl(ctx.sessionID, call.callID)
      }
    }
  })

  return {
    tool: tools,
    config: async (value: unknown) => {
      if (!isRecord(value)) throw new Error('Invalid OpenCode configuration')
      const config = value
      const permission = config.permission
      if (permission === undefined) config.permission = { cronus_control: 'ask' }
      else if (permission === 'allow') config.permission = { '*': 'allow', cronus_control: 'ask' }
      else if (isRecord(permission) && permission.cronus_control === undefined && permission['*'] !== 'deny') {
        config.permission = { ...permission, cronus_control: 'ask' }
      }
    },
    'tool.execute.before': async (input, output) => {
      if (input.tool === 'cronus_control') {
        if (controlCalls.has(input.sessionID)) throw new Error('Concurrent Cronus control requests are not supported')
        controlCalls.set(input.sessionID, { callID: input.callID, argumentsDigest: hash(output.args) })
        return
      }
      const managed = sessions.get(input.sessionID)
      if (!managed?.active) return
      const action = nativeToolAction(input.tool, output.args, directory)
      const denied = managed.before(input.callID, action)
      if (action.kind === 'shell' && action.command && (!denied || denied.startsWith(GUARD_BLOCK_PREFIX))) {
        bashCalls.set(`${input.sessionID}:${input.callID}`, { sessionID: input.sessionID, command: action.command, cwdVerified: false })
      }
      if (denied) throw new Error(denied)
    },
    'shell.env': async ({ cwd, sessionID, callID }) => {
      if (!sessionID || !callID || !bashCalls.has(`${sessionID}:${callID}`)) return
      const managed = sessions.get(sessionID)
      let resolvedCwd: string | undefined
      try {
        resolvedCwd = fs.realpathSync(cwd)
      } catch {
        resolvedCwd = undefined
      }
      if (!managed || resolvedCwd !== managed.worktreeRoot) {
        throw new Error('Resolved native shell cwd does not match the approved check worktree')
      }
      const call = bashCalls.get(`${sessionID}:${callID}`)
      if (call) call.cwdVerified = true
    },
    'tool.execute.after': async (input, output) => {
      const key = `${input.sessionID}:${input.callID}`
      if (input.tool === 'cronus_control') clearControl(input.sessionID, input.callID)
      const call = bashCalls.get(key)
      if (!call) return
      bashCalls.delete(key)
      const managed = sessions.get(call.sessionID)
      if (!managed) return
      const metadata = isRecord(output.metadata) ? output.metadata : {}
      const actual = isRecord(input.args) ? input.args : {}
      managed.after(input.callID, {
        passed: metadata.exit === 0 && call.cwdVerified && typeof actual.command === 'string',
        output: !call.cwdVerified || typeof actual.command !== 'string'
          ? 'Native shell command/cwd proof is missing; check not verified\n' + output.output : output.output,
        ...(typeof actual.command === 'string' ? { observedCommand: actual.command } : {})
      })
    },
    // The pinned plugin package still types legacy events; validate actual v2 events at this boundary.
    event: async (input: unknown) => {
      if (!isRecord(input) || !isRecord(input.event)) return
      const event = input.event
      const props: Record<string, unknown> = isRecord(event.properties) ? event.properties : {}
      if (event.type === 'permission.asked' && typeof props.sessionID === 'string') {
        const receipt = receipts.get(props.sessionID)
        const nativeTool = isRecord(props.tool) ? props.tool : {}
        const metadata = isRecord(props.metadata) ? props.metadata : {}
        if (receipt && nativeTool.callID === receipt.callID && nativeTool.messageID === receipt.messageID
          && props.permission === 'cronus_control' && metadata.cronusNonce === receipt.nonce
          && Array.isArray(props.patterns) && props.patterns.length === 1 && props.patterns[0] === receipt.pattern
          && typeof props.id === 'string') receipt.requestID = props.id
      }
      if (event.type === 'permission.replied' && typeof props.sessionID === 'string') {
        const receipt = receipts.get(props.sessionID)
        if (receipt && receipt.requestID !== undefined && typeof props.requestID === 'string'
          && receipt.requestID === props.requestID && typeof props.reply === 'string') {
          receipt.reply = props.reply
          receipt.wake?.()
        }
      }
      if (event.type === 'message.part.updated' && isRecord(props.part)) {
        const part = props.part
        if (part.type !== 'tool' || typeof part.sessionID !== 'string' || typeof part.callID !== 'string') return
        const state = isRecord(part.state) ? part.state : {}
        if (part.tool === 'cronus_control' && state.status === 'error') clearControl(part.sessionID, part.callID)
        const key = `${part.sessionID}:${part.callID}`
        const call = bashCalls.get(key)
        if (call && state.status === 'error') {
          bashCalls.delete(key)
          sessions.get(call.sessionID)?.after(part.callID, { passed: false, output: String(state.error), outputAvailable: false })
        }
      }
      if (event.type === 'session.deleted' && isRecord(props.info) && typeof props.info.id === 'string') {
        const id = props.info.id
        const receipt = receipts.get(id)
        if (receipt) {
          receipt.reply = 'deleted'
          receipt.wake?.()
          receipts.delete(id)
        }
        try {
          sessions.get(id)?.shutdown()
        } finally {
          sessions.delete(id)
          controlCalls.delete(id)
          for (const [key, call] of bashCalls) {
            if (call.sessionID === id) bashCalls.delete(key)
          }
        }
      }
      if (event.type === 'server.instance.disposed' && props.directory === directory) {
        for (const receipt of receipts.values()) {
          receipt.reply = 'disposed'
          receipt.wake?.()
        }
        let hasError = false
        let firstError: unknown
        try {
          for (const managed of sessions.values()) {
            try {
              managed.shutdown()
            } catch (error) {
              if (!hasError) {
                hasError = true
                firstError = error
              }
            }
          }
        } finally {
          receipts.clear()
          sessions.clear()
          controlCalls.clear()
          bashCalls.clear()
        }
        if (hasError) throw firstError
      }
    }
  }
}
