import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { Type } from 'typebox'
import {
  NativeSession, NATIVE_TOOLS, NATIVE_WORKFLOW, KNOWLEDGE_TOOL, isRecord, nativeText, nativeTextAvailable, nativeToolAction, NativeDeliveryError
} from '@cronus/core/native'

export default function cronus(pi: ExtensionAPI): void {
  if (![pi?.on, pi?.registerTool, pi?.registerCommand, pi?.sendMessage].every(value => typeof value === 'function')) {
    throw new NativeDeliveryError('MISSING_HOST_CAPABILITY', 'Pi required native tool/command/event/message APIs are unavailable')
  }
  const sessions = new Map<string, NativeSession>()
  const finalCommands = new Map<string, string>()
  const session = (cwd: string, id: string): NativeSession => {
    let value = sessions.get(id)
    if (!value) {
      value = new NativeSession(cwd, 'pi', id)
      sessions.set(id, value)
    }
    return value
  }
  const properties = {
    expectedRevision: Type.Optional(Type.Integer({ minimum: 0 })),
    content: Type.Optional(Type.String()),
    operationId: Type.Optional(Type.String())
  }
  const parameters = Type.Object(properties, { additionalProperties: false })
  const planParameters = Type.Object({
    ...properties,
    advisoryNotes: Type.Optional(Type.String({ minLength: 1, maxLength: 200_000 }))
  }, { additionalProperties: false })
  const implementedParameters = Type.Object({
    ...properties, baseline: Type.Optional(Type.Boolean())
  }, { additionalProperties: false })

  pi.registerCommand('cronus', {
    description: 'Human Cronus controls: start L1|L2, status, approve <revision>, review, cancel, release, resume, knowledge',
    handler: async (raw, ctx) => {
      const state = session(ctx.cwd, ctx.sessionManager.getSessionId()).humanCommand(raw)
      pi.sendMessage({ customType: 'cronus', content: JSON.stringify(state, null, 2), display: true })
    }
  })

  for (const definition of NATIVE_TOOLS) {
    pi.registerTool({
      name: definition.name,
      label: definition.name,
      description: definition.description,
      parameters: definition.name === 'cronus_plan' ? planParameters
        : definition.name === 'cronus_implemented' ? implementedParameters : parameters,
      execute: async (_callId, args, _signal, _update, ctx) => {
        const status = session(ctx.cwd, ctx.sessionManager.getSessionId()).tool(definition.name, args)
        return { content: [{ type: 'text', text: JSON.stringify(status) }], details: status }
      }
    })
  }

  pi.registerTool({
    name: KNOWLEDGE_TOOL.name,
    label: KNOWLEDGE_TOOL.name,
    description: KNOWLEDGE_TOOL.description,
    parameters: Type.Object({
      action: Type.Union([Type.Literal('propose'), Type.Literal('lookup')]),
      content: Type.String({ minLength: 1, maxLength: 200_000 }),
      expectedRevision: Type.Optional(Type.Integer({ minimum: 0 })),
      operationId: Type.Optional(Type.String({ minLength: 1 }))
    }, { additionalProperties: false }),
    execute: async (_callId, args, _signal, _update, ctx) => {
      const result = session(ctx.cwd, ctx.sessionManager.getSessionId()).knowledgeTool(args)
      return { content: [{ type: 'text', text: JSON.stringify(result) }], details: result }
    }
  })

  pi.on('before_agent_start', (event, ctx) => {
    if (sessions.get(ctx.sessionManager.getSessionId())?.active) {
      return { systemPrompt: event.systemPrompt + '\n' + NATIVE_WORKFLOW }
    }
    return undefined
  })

  pi.on('tool_call', (event, ctx) => {
    const managed = sessions.get(ctx.sessionManager.getSessionId())
    if (!managed?.active) return undefined
    try {
      const action = nativeToolAction(event.toolName, event.input, ctx.cwd)
      const denied = managed.before(event.toolCallId, action)
      return denied ? { block: true, reason: denied } : undefined
    } catch (error) {
      return { block: true, reason: String(error) }
    }
  })

  pi.on('tool_result', (event, ctx) => {
    const id = ctx.sessionManager.getSessionId()
    if (event.toolName === 'bash' && sessions.get(id)?.active
      && isRecord(event.input) && typeof event.input.command === 'string') {
      finalCommands.set(`${id}:${event.toolCallId}`, event.input.command)
    }
  })

  pi.on('tool_execution_end', (event, ctx) => {
    if (event.toolName !== 'bash') return
    const id = ctx.sessionManager.getSessionId()
    const command = finalCommands.get(`${id}:${event.toolCallId}`)
    finalCommands.delete(`${id}:${event.toolCallId}`)
    const managed = sessions.get(id)
    if (!managed?.active) return
    const result = isRecord(event.result) ? event.result : {}
    const structured = isRecord(result.structuredContent) ? result.structuredContent : {}
    const details = isRecord(result.details) ? result.details : {}
    const truncation = isRecord(details.truncation) ? details.truncation : {}
    const structuredOutput = typeof structured.output === 'string' ? structured.output : undefined
    managed.after(event.toolCallId, {
      passed: !event.isError && structured.exit_code === 0 && command !== undefined,
      output: structuredOutput ?? nativeText(result),
      outputAvailable: structuredOutput !== undefined || nativeTextAvailable(result),
      outputTruncated: structuredOutput !== undefined ? structured.truncated === true : truncation.truncated === true,
      ...(command !== undefined ? { observedCommand: command } : {})
    })
  })

  pi.on('session_shutdown', () => {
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
      sessions.clear()
      finalCommands.clear()
    }
    if (hasError) throw firstError
  })
}
