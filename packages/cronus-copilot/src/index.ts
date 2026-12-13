import { fileURLToPath } from 'node:url'
import path from 'node:path'
import type { CopilotSession, SessionHooks, Tool } from '@github/copilot-sdk'
import { NativeSession, NATIVE_TOOLS, NATIVE_WORKFLOW, KNOWLEDGE_TOOL, nativeToolAction, GUARD_BLOCK_PREFIX } from '@cronus/core/native'

export interface CronusExtension {
  tools: Tool[]
  hooks: {
    onUserPromptSubmitted: NonNullable<SessionHooks['onUserPromptSubmitted']>
    onPreToolUse: NonNullable<SessionHooks['onPreToolUse']>
    onPostToolUseFailure: NonNullable<SessionHooks['onPostToolUseFailure']>
    onSessionEnd: NonNullable<SessionHooks['onSessionEnd']>
  }
  /** Wires shell-exit-code correlation that requires a live joined session; returns an unsubscribe function. */
  attachSession(session: CopilotSession): () => void
}

const TOOL_PARAMETERS = {
  type: 'object',
  properties: {
    expectedRevision: { type: 'integer', minimum: 0 },
    content: { type: 'string' },
    operationId: { type: 'string' }
  },
  additionalProperties: false
}

/**
 * Builds the pure, synchronous extension surface (tools + hooks) for the
 * Copilot CLI native host. `attachSession` is a separate step because it
 * needs a live `CopilotSession` (only available after `joinSession()`
 * resolves) to correlate `tool.execution_complete` shell results back to the
 * `onPreToolUse` invocation that authorized the command.
 */
export default function createCronusExtension(directory: string): CronusExtension {
  const sessions = new Map<string, NativeSession>()
  const pendingShell = new Map<string, { sessionId: string; command: string }>()
  const session = (id: string): NativeSession => {
    let value = sessions.get(id)
    if (!value) {
      value = new NativeSession(directory, 'copilot', id)
      sessions.set(id, value)
    }
    return value
  }

  const tools: Tool[] = NATIVE_TOOLS.map(definition => ({
    name: definition.name,
    description: definition.description + (definition.name === 'cronus_status'
      ? '\nCopilot CLI: /cronus commands are typed by the human directly into the chat input;'
        + ' the model cannot issue or authorize them.\n' + NATIVE_WORKFLOW
      : definition.name === 'cronus_plan'
        ? '\nNote: Submitting a plan transitions the run to waiting for human approval (/cronus approve <rev>).'
        : definition.name === 'cronus_verify'
          ? '\nNote: Run each pending check command using the native shell tool at the worktree root.'
          : ''),
    parameters: definition.name === 'cronus_plan' ? {
      ...TOOL_PARAMETERS,
      properties: {
        ...TOOL_PARAMETERS.properties,
        advisoryNotes: { type: 'string', minLength: 1, maxLength: 200_000 }
      }
    } : definition.name === 'cronus_implemented' ? {
      ...TOOL_PARAMETERS,
      properties: { ...TOOL_PARAMETERS.properties, baseline: { type: 'boolean' } }
    } : TOOL_PARAMETERS,
    skipPermission: true,
    handler: (args: unknown, invocation) => session(invocation.sessionId).tool(definition.name, args as never)
  }))
  tools.push({
    name: KNOWLEDGE_TOOL.name,
    description: KNOWLEDGE_TOOL.description,
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['propose', 'lookup'] },
        content: { type: 'string', minLength: 1, maxLength: 200_000 },
        expectedRevision: { type: 'integer', minimum: 0 },
        operationId: { type: 'string', minLength: 1 }
      },
      required: ['action', 'content'],
      additionalProperties: false
    },
    skipPermission: true,
    handler: (args: unknown, invocation) => session(invocation.sessionId).knowledgeTool(args as never)
  })

  const onUserPromptSubmitted: CronusExtension['hooks']['onUserPromptSubmitted'] = input => {
    const match = /^\s*\/cronus(?:\s+(.*))?$/su.exec(input.prompt)
    if (!match) return undefined
    try {
      const state = session(input.sessionId).humanCommand(match[1] ?? '')
      return { decision: 'block', reason: JSON.stringify(state, null, 2) }
    } catch (error) {
      return { decision: 'block', reason: error instanceof Error ? error.message : String(error) }
    }
  }

  const onPreToolUse: CronusExtension['hooks']['onPreToolUse'] = input => {
    const managed = sessions.get(input.sessionId)
    if (!managed?.active) return undefined
    try {
      const action = nativeToolAction(input.toolName, input.toolArgs, input.workingDirectory || directory)
      const invocationId = input.toolCallId ?? ''
      const denied = managed.before(invocationId, action)
      if (denied?.startsWith(GUARD_BLOCK_PREFIX)) {
        // Copilot CLI never fires onPostToolUseFailure/tool.execution_complete for a
        // "denied" tool result (unlike Pi/OpenCode, whose hosts still deliver a
        // terminal event when blocked), so the activation-guard probe's expected
        // denial observation must be synthesized here or it would wait forever.
        managed.after(invocationId, { passed: false, output: denied, observedCommand: action.command! })
      } else if (!denied && action.kind === 'shell' && action.command && input.toolCallId) {
        pendingShell.set(input.toolCallId, { sessionId: input.sessionId, command: action.command })
      }
      return denied ? { permissionDecision: 'deny', permissionDecisionReason: denied } : undefined
    } catch (error) {
      return { permissionDecision: 'deny', permissionDecisionReason: error instanceof Error ? error.message : String(error) }
    }
  }

  // Only "failure" tool results reach this hook; successful shell results are
  // observed through the `tool.execution_complete` session event instead,
  // since `onPostToolUse` carries no exit code (see attachSession below).
  const onPostToolUseFailure: CronusExtension['hooks']['onPostToolUseFailure'] = input => {
    const toolCallId = input.toolCallId
    const pending = toolCallId ? pendingShell.get(toolCallId) : undefined
    if (!toolCallId || !pending) return undefined
    pendingShell.delete(toolCallId)
    sessions.get(pending.sessionId)?.after(toolCallId, {
      passed: false, output: input.error, outputAvailable: false, observedCommand: pending.command
    })
    return undefined
  }

  function attachSession(copilotSession: CopilotSession): () => void {
    return copilotSession.on('tool.execution_complete', event => {
      const toolCallId = event.data.toolCallId
      const pending = pendingShell.get(toolCallId)
      if (!pending) return
      pendingShell.delete(toolCallId)
      const passed = event.data.success && event.data.shellExecution?.exitCode === 0
      const captured = event.data.result?.detailedContent ?? event.data.result?.content
      const output = captured ?? event.data.error?.message ?? 'Native shell result recorded'
      sessions.get(pending.sessionId)?.after(toolCallId, {
        passed, output, outputAvailable: typeof captured === 'string', observedCommand: pending.command
      })
    })
  }

  const onSessionEnd: CronusExtension['hooks']['onSessionEnd'] = input => {
    const managed = sessions.get(input.sessionId)
    if (!managed) return undefined
    try {
      managed.shutdown()
    } finally {
      sessions.delete(input.sessionId)
      for (const [toolCallId, pending] of pendingShell) {
        if (pending.sessionId === input.sessionId) pendingShell.delete(toolCallId)
      }
    }
    return undefined
  }

  return { tools, hooks: { onUserPromptSubmitted, onPreToolUse, onPostToolUseFailure, onSessionEnd }, attachSession }
}

async function main(): Promise<void> {
  const { joinSession } = await import('@github/copilot-sdk/extension')
  const extension = createCronusExtension(process.cwd())
  const session = await joinSession({ tools: extension.tools, hooks: extension.hooks })
  extension.attachSession(session)
}

// Copilot CLI's extension_bootstrap.mjs always loads this file with a bare
// `await import(pathToFileURL(extensionPath))` in its own forked subprocess —
// it never execs this file as argv[1], and it never calls the default export
// itself (unlike Pi/OpenCode, whose hosts invoke the exported factory). The
// host instead sets the EXTENSION_PATH env var to this exact file's path, so
// that (rather than argv[1]) is the reliable signal that we are running
// under the real bootstrap and should self-start, as opposed to being
// imported as a plain library (e.g. by tests, which set no EXTENSION_PATH).
const invokedByHost = process.env.EXTENSION_PATH !== undefined
  && fileURLToPath(import.meta.url) === path.resolve(process.env.EXTENSION_PATH)

if (invokedByHost) void main()
