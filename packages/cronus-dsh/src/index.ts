import { randomUUID } from 'node:crypto'
import {
  NativeSession, NATIVE_TOOLS, NATIVE_WORKFLOW, KNOWLEDGE_TOOL, GUARD_BLOCK_PREFIX, isRecord,
  nativeText, nativeTextAvailable, nativeToolAction, NativeDeliveryError
} from '@cronus/core/native'

interface DshAgent {
  session?: { header?: { cwd?: string } }
  sandbox?: { workspaceRoot?: string }
}

interface Execution {
  name: string
  arguments: unknown
  callId: string
  token: unknown
  agent?: DshAgent
}

interface DshTool {
  name: string
  description: string
  parameters: {
    type: 'object'
    properties: Record<string, { type: string }>
    additionalProperties: false
    required?: string[]
  }
  output: {
    schema: { type: 'string' }
    render: (args: unknown, value: string) => { type: 'text'; text: string }[]
  }
  execute: (args: unknown, execution: Execution) => Promise<string>
}

// Structural boundary for the inspected rc.5 API; no foreign Cordis context is constructed.
export interface DshHost {
  tools: {
    register: (definition: DshTool) => unknown
    guard: (guard: (execution: Execution) => string | undefined) => unknown
  }
  commands: {
    register: (command: {
      name: string
      description: string
      handler: (input: { agent: DshAgent; rawInput: string }) => { kind: 'success' | 'error'; text: string }
    }) => unknown
  }
  on: (event: 'tools/result', listener: (execution: Execution, result: unknown) => void) => unknown
  effect: (effect: () => () => void) => unknown
}

export const name = 'cronus'
export const inject = ['tools', 'commands']

export function apply(ctx: DshHost): void {
  if (![ctx?.tools?.register, ctx?.tools?.guard, ctx?.commands?.register, ctx?.on, ctx?.effect]
    .every(value => typeof value === 'function')) {
    throw new NativeDeliveryError('MISSING_HOST_CAPABILITY', 'DSH required native tool/command/guard/result/lifecycle APIs are unavailable')
  }
  const bindings = new WeakMap<object, NativeSession>()
  const sessions = new Set<NativeSession>()
  const invocations = new Map<unknown, { id: string; session: NativeSession }>()
  const bound = (agent: DshAgent | undefined, create: boolean): NativeSession | undefined => {
    if (!agent) return undefined
    const key = agent.session ?? agent
    let session = bindings.get(key)
    if (!session && create) {
      const directory = agent.sandbox?.workspaceRoot ?? agent.session?.header?.cwd
      if (!directory) throw new Error('DSH native session workspace is unavailable')
      session = new NativeSession(directory, 'dsh', `binding-${randomUUID()}`)
      bindings.set(key, session)
      sessions.add(session)
    }
    return session
  }

  ctx.commands.register({
    name: 'cronus',
    description: 'Human Cronus controls; use start L1|L2, status, approve <revision>, review, cancel, release, resume, knowledge',
    handler: ({ agent, rawInput }) => {
      try {
        const session = bound(agent, true)
        if (!session) throw new Error('DSH native agent context is required')
        return { kind: 'success', text: JSON.stringify(session.humanCommand(rawInput)) }
      } catch (error) {
        return { kind: 'error', text: String(error) }
      }
    }
  })

  for (const definition of NATIVE_TOOLS) {
    const properties: DshTool['parameters']['properties'] = {
      expectedRevision: { type: 'integer' }, content: { type: 'string' }, operationId: { type: 'string' }
    }
    if (definition.name === 'cronus_plan') properties.advisoryNotes = { type: 'string' }
    if (definition.name === 'cronus_implemented') properties.baseline = { type: 'boolean' }
    ctx.tools.register({
      name: definition.name,
      description: definition.description + (definition.name === 'cronus_status' ? '\n' + NATIVE_WORKFLOW : ''),
      parameters: {
        type: 'object',
        properties,
        additionalProperties: false
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }]
      },
      execute: async (value, execution) => {
        const session = bound(execution.agent, true)
        if (!session) throw new Error('DSH native agent context is required')
        if (!isRecord(value)) throw new Error('Expected tool arguments')
        if (value.advisoryNotes !== undefined
          && (definition.name !== 'cronus_plan' || typeof value.advisoryNotes !== 'string')) {
          throw new NativeDeliveryError('INVALID_INPUT', 'advisoryNotes requires plan text')
        }
        if (value.baseline !== undefined
          && (definition.name !== 'cronus_implemented' || typeof value.baseline !== 'boolean')) {
          throw new NativeDeliveryError('INVALID_INPUT', 'baseline requires cronus_implemented and a boolean value')
        }
        const args = {
          ...(typeof value.expectedRevision === 'number' ? { expectedRevision: value.expectedRevision } : {}),
          ...(typeof value.content === 'string' ? { content: value.content } : {}),
          ...(typeof value.operationId === 'string' ? { operationId: value.operationId } : {}),
          ...(typeof value.advisoryNotes === 'string' ? { advisoryNotes: value.advisoryNotes } : {}),
          ...(typeof value.baseline === 'boolean' ? { baseline: value.baseline } : {})
        }
        return JSON.stringify(session.tool(definition.name, args))
      }
    })
  }

  ctx.tools.register({
    name: KNOWLEDGE_TOOL.name,
    description: KNOWLEDGE_TOOL.description,
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string' }, content: { type: 'string' },
        expectedRevision: { type: 'integer' }, operationId: { type: 'string' }
      },
      required: ['action', 'content'],
      additionalProperties: false
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }]
    },
    execute: async (value, execution) => {
      const session = bound(execution.agent, true)
      if (!session || !isRecord(value)) throw new Error('Native knowledge context and object arguments are required')
      if (Object.keys(value).some(key => !['action', 'content', 'expectedRevision', 'operationId'].includes(key))) {
        throw new NativeDeliveryError('INVALID_INPUT', 'Unsupported knowledge tool argument')
      }
      if ((value.action !== undefined && typeof value.action !== 'string')
        || (value.content !== undefined && typeof value.content !== 'string')
        || (value.expectedRevision !== undefined && typeof value.expectedRevision !== 'number')
        || (value.operationId !== undefined && typeof value.operationId !== 'string')) {
        throw new NativeDeliveryError('INVALID_INPUT', 'Invalid knowledge argument type')
      }
      const args = {
        ...(typeof value.action === 'string' ? { action: value.action } : {}),
        ...(typeof value.content === 'string' ? { content: value.content } : {}),
        ...(typeof value.expectedRevision === 'number' ? { expectedRevision: value.expectedRevision } : {}),
        ...(typeof value.operationId === 'string' ? { operationId: value.operationId } : {})
      }
      return JSON.stringify(session.knowledgeTool(args))
    }
  })

  ctx.tools.guard(execution => {
    const session = bound(execution.agent, false)
    if (!session?.active) return undefined
    try {
      const action = nativeToolAction(execution.name, execution.arguments, session.directory)
      if (execution.token === undefined) return 'DSH execution identity is required for governed calls'
      const id = randomUUID()
      const denied = session.before(id, action)
      if (action.kind === 'shell' && (!denied || denied.startsWith(GUARD_BLOCK_PREFIX))) {
        invocations.set(execution.token, { id, session })
      }
      return denied
    } catch (error) {
      return String(error)
    }
  })

  ctx.on('tools/result', (execution, result) => {
    const invocation = invocations.get(execution.token)
    if (!invocation) return
    invocations.delete(execution.token)
    if (!isRecord(result)) throw new Error('DSH supplied an invalid canonical result')
    const value = isRecord(result.value) ? result.value : {}
    const sandbox = isRecord(value.sandbox) ? value.sandbox : {}
    const stdout = isRecord(value.stdout) && typeof value.stdout.text === 'string' ? value.stdout.text : undefined
    const stderr = isRecord(value.stderr) && typeof value.stderr.text === 'string' ? value.stderr.text : undefined
    const args = isRecord(execution.arguments) ? execution.arguments : {}
    const error = isRecord(result.error) ? result.error : {}
    invocation.session.after(invocation.id, {
      passed: result.isError === false && value.kind === 'foreground' && value.exitCode === 0
        && !value.timedOut && !value.aborted && !value.signal && !sandbox.denied && !sandbox.runnerFailed,
      output: stdout !== undefined || stderr !== undefined ? (stdout ?? '') + (stderr ?? '')
        : typeof error.message === 'string' ? error.message : nativeText(result),
      outputAvailable: stdout !== undefined || stderr !== undefined || nativeTextAvailable(result),
      ...(typeof args.command === 'string' ? { observedCommand: args.command } : {})
    })
  })

  ctx.effect(() => () => {
    let hasError = false
    let firstError: unknown
    try {
      for (const session of sessions) {
        try {
          session.shutdown()
        } catch (error) {
          if (!hasError) {
            hasError = true
            firstError = error
          }
        }
      }
    } finally {
      sessions.clear()
      invocations.clear()
    }
    if (hasError) throw firstError
  })
}
