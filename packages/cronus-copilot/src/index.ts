import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  GUARD_BLOCK_PREFIX,
  isDeliveryRunActive,
  isRecord,
  KNOWLEDGE_TOOL,
  NATIVE_TOOLS,
  NATIVE_WORKFLOW,
  NativeSession,
  nativeToolAction
} from '@cronus/core/native'

export type CopilotHookEvent =
  | 'userPromptSubmitted'
  | 'userPromptTransformed'
  | 'preToolUse'
  | 'postToolUse'
  | 'postToolUseFailure'
  | 'sessionEnd'

export interface McpToolDefinition {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

export interface HookPayload {
  sessionId?: string
  timestamp?: number | string | Date
  cwd?: string
  workingDirectory?: string
  prompt?: string
  transformedPrompt?: string
  toolCallId?: string
  toolName?: string
  toolArgs?: unknown
  toolResult?: {
    resultType?: string
    textResultForLlm?: string
    error?: string
    shellExecution?: { exitCode?: number }
  }
  error?: string
  reason?: string
}

export interface McpRequest {
  jsonrpc?: string
  id?: string | number | null
  method: string
  params?: Record<string, unknown>
}

export interface McpResponse {
  jsonrpc: '2.0'
  id: string | number | null
  result?: unknown
  error?: { code: number; message: string; data?: unknown }
}

export interface CronusPlugin {
  tools: McpToolDefinition[]
  humanCommand(command: string, sessionId?: string, workspaceDir?: string): unknown
  handleToolCall(name: string, args?: Record<string, unknown>, sessionId?: string): unknown
  handleHook(event: CopilotHookEvent, payload: HookPayload): Record<string, unknown> | undefined
  handleMcpMessage(message: McpRequest): McpResponse | undefined
  shutdown(): void
}

interface PendingShell {
  invocationId: string
  sessionId: string
  toolCallId?: string
  command: string
}

interface PendingPromptRewrite {
  command: string
  ok: boolean
  payload: string
}

const PLUGIN_VERSION = '0.4.0'

const TOOL_PARAMETERS: Record<string, unknown> = {
  type: 'object',
  properties: {
    expectedRevision: { type: 'integer', minimum: 0 },
    content: { type: 'string' },
    operationId: { type: 'string' }
  },
  additionalProperties: false
}

const ZERO_ARG_CONTROL_VERBS = new Set(['status', 's', 'resume', 'r', 'release', 'cancel', 'c', 'help', 'h'])
const REVIEW_DIMENSIONS = new Set(['requirement', 'correctness', 'security'])
const KNOWLEDGE_SUBCOMMANDS = new Set(['open', 'close', 'inspect', 'accept', 'reject', 'deprecate'])

/**
 * Extracts a human `/cronus ...` control command from either a raw chat prompt
 * or Copilot CLI's `/cronus` skill-expanded envelope. For skill-expanded prompts,
 * only unambiguous control verbs match so natural-language `/cronus ...` skill
 * invocations continue to reach the skill undisturbed.
 */
export function extractHumanCommand(prompt: string): string | undefined {
  const direct = /^\s*\/cronus(?:\s+(.*))?$/su.exec(prompt)
  if (direct) return (direct[1] ?? '').trim()

  if (!prompt.includes('<skill-context name="cronus">')) return undefined
  const skillBlock = /<skill-context name="cronus">([\s\S]*?)<\/skill-context>/u.exec(prompt)
  if (!skillBlock) return undefined
  const argsMatch = /^\s*ARGUMENTS:\s*(.+?)\s*$/mu.exec(skillBlock[1]!)
  if (!argsMatch) return undefined
  const args = argsMatch[1]!.trim()
  if (!args) return undefined
  return isControlCommandSyntax(args) ? args : undefined
}

function isControlCommandSyntax(text: string): boolean {
  const tokens = text.trim().split(/\s+/)
  const [verb = '', a1, a2, a3] = tokens
  if (ZERO_ARG_CONTROL_VERBS.has(verb)) return tokens.length === 1
  if (verb === 'start') return (a1 === 'L1' || a1 === 'L2') && tokens.length <= 3
  if (verb === 'approve' || verb === 'a' || verb === 'approve-checks' || verb === 'reconcile') {
    return tokens.length === 2 && /^\d+$/.test(a1 ?? '')
  }
  if (verb === 'review') {
    return tokens.length >= 5 && REVIEW_DIMENSIONS.has(a1 ?? '') && (a2 === 'pass' || a2 === 'fail') && /^\d+$/.test(a3 ?? '')
  }
  if (verb === 'knowledge') return KNOWLEDGE_SUBCOMMANDS.has(a1 ?? '')
  return false
}

function parseShellOutcome(toolResult: HookPayload['toolResult']): {
  passed: boolean
  output: string
  outputAvailable: boolean
} {
  const captured = typeof toolResult?.textResultForLlm === 'string' ? toolResult.textResultForLlm : undefined
  const output = captured ?? toolResult?.error ?? 'Native shell result recorded'
  if (toolResult?.resultType !== 'success') {
    return { passed: false, output, outputAvailable: captured !== undefined }
  }
  if (typeof toolResult.shellExecution?.exitCode === 'number') {
    return { passed: toolResult.shellExecution.exitCode === 0, output, outputAvailable: captured !== undefined }
  }
  const tail = captured ? captured.trimEnd().split(/\r?\n/).slice(-3).join('\n') : ''
  const exitMatch = /(?:completed with exit code|exited with (?:error:\s*)?exit (?:status|code))\s+(\d+)/i.exec(tail)
  if (exitMatch) {
    return { passed: Number(exitMatch[1]) === 0, output, outputAvailable: captured !== undefined }
  }
  return { passed: true, output, outputAvailable: captured !== undefined }
}

/**
 * Pure, synchronous Copilot CLI Agent Plugin core (MCP tools + lifecycle hooks).
 * Runs inside the plugin's stdio MCP server process so all MCP tool calls and
 * command hooks share one `NativeSession` and writer lock per workspace.
 */
export default function createCronusPlugin(directory: string): CronusPlugin {
  const defaultDir = canonicalDir(directory)
  const sessions = new Map<string, { managed: NativeSession; cwd: string }>()
  const pendingShell: PendingShell[] = []
  const pendingPromptRewrite = new Map<string, PendingPromptRewrite>()
  let lastSessionId: string | undefined
  let lastWorkspaceDir = defaultDir

  const getSession = (id?: string, workspaceDir?: string): NativeSession => {
    const resolvedId = id || lastSessionId || 'copilot-mcp'
    const resolvedDir = workspaceDir ? canonicalDir(workspaceDir) : lastWorkspaceDir
    if (id) lastSessionId = id
    if (workspaceDir) lastWorkspaceDir = resolvedDir
    const existing = sessions.get(resolvedId)
    if (existing && (existing.cwd === resolvedDir || existing.managed.active)) {
      return existing.managed
    }
    const managed = new NativeSession(resolvedDir, 'copilot', resolvedId)
    sessions.set(resolvedId, { managed, cwd: resolvedDir })
    return managed
  }

  const tools: McpToolDefinition[] = [
    ...NATIVE_TOOLS.map(definition => ({
      name: definition.name,
      description: definition.description + (definition.name === 'cronus_status'
        ? '\nCopilot CLI: /cronus commands are typed by the human directly into the chat input'
          + ' (or via the Cronus plugin control CLI); the model cannot issue or authorize them.\n' + NATIVE_WORKFLOW
        : definition.name === 'cronus_plan'
          ? '\nNote: Submitting a plan transitions the run to waiting for human approval (/cronus approve <rev>).'
          : definition.name === 'cronus_verify'
            ? '\nNote: Run each pending check command using the native shell tool at the worktree root.'
            : ''),
      inputSchema: definition.name === 'cronus_plan' ? {
        ...TOOL_PARAMETERS,
        properties: {
          ...(TOOL_PARAMETERS.properties as Record<string, unknown>),
          advisoryNotes: { type: 'string', minLength: 1, maxLength: 200_000 }
        }
      } : definition.name === 'cronus_implemented' ? {
        ...TOOL_PARAMETERS,
        properties: {
          ...(TOOL_PARAMETERS.properties as Record<string, unknown>),
          baseline: { type: 'boolean' }
        }
      } : TOOL_PARAMETERS
    })),
    {
      name: KNOWLEDGE_TOOL.name,
      description: KNOWLEDGE_TOOL.description,
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['propose', 'lookup'] },
          content: { type: 'string', minLength: 1, maxLength: 200_000 },
          expectedRevision: { type: 'integer', minimum: 0 },
          operationId: { type: 'string', minLength: 1 }
        },
        required: ['action', 'content'],
        additionalProperties: false
      }
    }
  ]

  function handleToolCall(name: string, args: Record<string, unknown> = {}, sessionId?: string): unknown {
    const managed = getSession(sessionId)
    if (name === KNOWLEDGE_TOOL.name) return managed.knowledgeTool(args as never)
    return managed.tool(name, args as never)
  }

  function humanCommand(command: string, sessionId?: string, workspaceDir?: string): unknown {
    return getSession(sessionId, workspaceDir).humanCommand(command)
  }

  function executeHumanPrompt(sessionId: string, command: string, workspaceDir: string): PendingPromptRewrite {
    try {
      const state = getSession(sessionId, workspaceDir).humanCommand(command)
      return { command, ok: true, payload: JSON.stringify(state, null, 2) }
    } catch (error) {
      return { command, ok: false, payload: error instanceof Error ? error.message : String(error) }
    }
  }

  function formatPromptRewrite(entry: PendingPromptRewrite): string {
    const label = `/cronus ${entry.command || 'status'}`.trim()
    return entry.ok
      ? `[Cronus human control executed: ${label}]\nDo not re-execute this command. Authoritative Cronus state:\n${entry.payload}`
      : `[Cronus human control error: ${label}]\nReport this Cronus error verbatim to the user:\n${entry.payload}`
  }

  function takePendingShell(sessionId: string, toolCallId: string | undefined, command: string | undefined): PendingShell | undefined {
    if (toolCallId) {
      const index = pendingShell.findIndex(entry => entry.toolCallId === toolCallId)
      if (index !== -1) return pendingShell.splice(index, 1)[0]
    }
    if (command !== undefined) {
      const index = pendingShell.findIndex(entry => entry.sessionId === sessionId && entry.command === command)
      if (index !== -1) return pendingShell.splice(index, 1)[0]
    }
    const forSession = pendingShell.filter(entry => entry.sessionId === sessionId)
    if (forSession.length === 1) {
      const index = pendingShell.indexOf(forSession[0]!)
      return pendingShell.splice(index, 1)[0]
    }
    return undefined
  }

  function handleHook(event: CopilotHookEvent, payload: HookPayload): Record<string, unknown> | undefined {
    const sessionId = payload.sessionId || lastSessionId || 'copilot-mcp'
    const workdir = payload.workingDirectory || payload.cwd || lastWorkspaceDir || defaultDir
    lastSessionId = sessionId
    if (payload.workingDirectory || payload.cwd) lastWorkspaceDir = canonicalDir(workdir)

    switch (event) {
      case 'userPromptSubmitted': {
        const command = typeof payload.prompt === 'string' ? extractHumanCommand(payload.prompt) : undefined
        if (command === undefined) return undefined
        const outcome = executeHumanPrompt(sessionId, command, workdir)
        pendingPromptRewrite.set(sessionId, outcome)
        return undefined
      }

      case 'userPromptTransformed': {
        let outcome = pendingPromptRewrite.get(sessionId)
        if (outcome) {
          pendingPromptRewrite.delete(sessionId)
        } else {
          const candidate = typeof payload.transformedPrompt === 'string'
            ? extractHumanCommand(payload.transformedPrompt)
            : typeof payload.prompt === 'string' ? extractHumanCommand(payload.prompt) : undefined
          if (candidate !== undefined) outcome = executeHumanPrompt(sessionId, candidate, workdir)
        }
        return outcome ? { modifiedTransformedPrompt: formatPromptRewrite(outcome) } : undefined
      }

      case 'preToolUse': {
        const managed = sessions.get(sessionId)?.managed
        if (!managed?.active || typeof payload.toolName !== 'string') return undefined
        try {
          const action = nativeToolAction(payload.toolName, payload.toolArgs, workdir)
          const invocationId = payload.toolCallId || crypto.randomUUID()
          const denied = managed.before(invocationId, action)
          if (denied?.startsWith(GUARD_BLOCK_PREFIX)) {
            // Copilot CLI does not emit postToolUse/postToolUseFailure for denied calls,
            // so the activation-guard probe denial settles synchronously here.
            managed.after(invocationId, { passed: false, output: denied, observedCommand: action.command! })
          } else if (!denied && action.kind === 'shell' && action.command) {
            pendingShell.push({ invocationId, sessionId, toolCallId: payload.toolCallId, command: action.command })
          }
          return denied ? { permissionDecision: 'deny', permissionDecisionReason: denied } : undefined
        } catch (error) {
          return { permissionDecision: 'deny', permissionDecisionReason: error instanceof Error ? error.message : String(error) }
        }
      }

      case 'postToolUse': {
        const managed = sessions.get(sessionId)?.managed
        if (!managed?.active || typeof payload.toolName !== 'string') return undefined
        const action = nativeToolAction(payload.toolName, payload.toolArgs, workdir)
        if (action.kind !== 'shell') return undefined
        const pending = takePendingShell(sessionId, payload.toolCallId, action.command)
        if (!pending) return undefined
        const outcome = parseShellOutcome(payload.toolResult)
        managed.after(pending.invocationId, {
          passed: outcome.passed,
          output: outcome.output,
          outputAvailable: outcome.outputAvailable,
          observedCommand: action.command ?? pending.command
        })
        return undefined
      }

      case 'postToolUseFailure': {
        const managed = sessions.get(sessionId)?.managed
        if (!managed?.active || typeof payload.toolName !== 'string') return undefined
        const action = nativeToolAction(payload.toolName, payload.toolArgs, workdir)
        const pending = takePendingShell(sessionId, payload.toolCallId, action.command)
        if (!pending) return undefined
        managed.after(pending.invocationId, {
          passed: false,
          output: typeof payload.error === 'string' ? payload.error : 'Native shell tool failed',
          outputAvailable: false,
          observedCommand: action.command ?? pending.command
        })
        return undefined
      }

      case 'sessionEnd': {
        const entry = sessions.get(sessionId)
        pendingPromptRewrite.delete(sessionId)
        if (!entry) return undefined
        try {
          entry.managed.shutdown()
        } finally {
          sessions.delete(sessionId)
          for (let i = pendingShell.length - 1; i >= 0; i--) {
            if (pendingShell[i]!.sessionId === sessionId) pendingShell.splice(i, 1)
          }
          if (lastSessionId === sessionId) lastSessionId = undefined
        }
        return undefined
      }
    }
  }

  function handleMcpMessage(message: McpRequest): McpResponse | undefined {
    const hasId = message.id !== undefined
    if (!hasId) return undefined
    const id = message.id ?? null

    switch (message.method) {
      case 'initialize':
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: typeof message.params?.protocolVersion === 'string'
              ? message.params.protocolVersion
              : '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: { name: 'cronus', version: PLUGIN_VERSION }
          }
        }
      case 'ping':
        return { jsonrpc: '2.0', id, result: {} }
      case 'tools/list':
        return { jsonrpc: '2.0', id, result: { tools } }
      case 'tools/call': {
        const params = isRecord(message.params) ? message.params : {}
        const name = typeof params.name === 'string' ? params.name : ''
        const args = isRecord(params.arguments) ? params.arguments : {}
        try {
          const result = handleToolCall(name, args)
          return {
            jsonrpc: '2.0',
            id,
            result: { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] }
          }
        } catch (error) {
          return {
            jsonrpc: '2.0',
            id,
            result: {
              isError: true,
              content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }]
            }
          }
        }
      }
      default:
        return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${message.method}` } }
    }
  }

  function shutdown(): void {
    for (const [id, entry] of [...sessions]) {
      try {
        entry.managed.shutdown()
      } catch {
        // Ignore pending-work errors during process exit so remaining sessions still release.
      } finally {
        sessions.delete(id)
      }
    }
    pendingShell.length = 0
    pendingPromptRewrite.clear()
    lastSessionId = undefined
  }

  return { tools, humanCommand, handleToolCall, handleHook, handleMcpMessage, shutdown }
}

// ---------------------------------------------------------------------------
// Local IPC bridge (connects short-lived command hooks to the live MCP server)
// ---------------------------------------------------------------------------

interface BridgeRecord {
  port: number
  token: string
  pid: number
  ppid: number
  cwd: string
}

interface BridgeRequest {
  token: string
  kind: 'hook' | 'control'
  event?: CopilotHookEvent
  payload?: HookPayload
  command?: string
  sessionId?: string
  cwd?: string
}

export interface BridgeHandle {
  recordPath: string
  port: number
  close(): Promise<void>
}

function bridgeRoot(): string {
  if (process.env.CRONUS_COPILOT_BRIDGE_DIR) return process.env.CRONUS_COPILOT_BRIDGE_DIR
  const pluginData = process.env.COPILOT_PLUGIN_DATA || process.env.PLUGIN_DATA
  if (pluginData) return path.join(pluginData, 'bridges')
  return path.join(os.tmpdir(), 'cronus-copilot-bridges')
}

function canonicalDir(dir: string): string {
  try {
    return fs.realpathSync(dir)
  } catch {
    return path.resolve(dir)
  }
}

function dirHash(dir: string): string {
  return crypto.createHash('sha256').update(dir).digest('hex')
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return !(isRecord(error) && error.code === 'ESRCH')
  }
}

function tokensEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a)
  const bufB = Buffer.from(b)
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB)
}

function readBridgeRecord(file: string): BridgeRecord | undefined {
  if (!fs.existsSync(file)) return undefined
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown
    if (isRecord(parsed)
      && typeof parsed.port === 'number'
      && parsed.port > 0
      && typeof parsed.token === 'string'
      && typeof parsed.pid === 'number'
      && typeof parsed.cwd === 'string'
      && pidAlive(parsed.pid)) {
      return parsed as unknown as BridgeRecord
    }
  } catch {
    // Ignore corrupt or concurrently replaced bridge metadata.
  }
  return undefined
}

function findBridgeForDirectory(cwd: string, hostPpid = process.ppid): BridgeRecord | undefined {
  const root = bridgeRoot()
  const byHost = readBridgeRecord(path.join(root, `host-${hostPpid}.json`))
  if (byHost) return byHost

  let current = canonicalDir(cwd)
  for (;;) {
    const byDir = readBridgeRecord(path.join(root, `${dirHash(current)}.json`))
    if (byDir) return byDir
    const parent = path.dirname(current)
    if (parent === current) return undefined
    current = parent
  }
}

export async function startBridge(directory: string, plugin: CronusPlugin): Promise<BridgeHandle> {
  const root = bridgeRoot()
  fs.mkdirSync(root, { recursive: true, mode: 0o700 })
  const cwd = canonicalDir(directory)
  const hash = dirHash(cwd)
  const token = crypto.randomBytes(32).toString('hex')
  const recordPath = path.join(root, `${hash}.json`)
  const hostRecordPath = path.join(root, `host-${process.ppid}.json`)

  const server = net.createServer(socket => {
    let buffer = ''
    socket.setEncoding('utf8')
    socket.on('data', chunk => {
      buffer += chunk
      const nl = buffer.indexOf('\n')
      if (nl === -1) return
      const line = buffer.slice(0, nl)
      buffer = buffer.slice(nl + 1)
      try {
        const req = JSON.parse(line) as BridgeRequest
        if (!isRecord(req) || typeof req.token !== 'string' || !tokensEqual(req.token, token)) {
          socket.end(JSON.stringify({ ok: false, error: 'Unauthorized bridge request' }) + '\n')
          return
        }
        const result = req.kind === 'control'
          ? plugin.humanCommand(req.command ?? '', req.sessionId, req.cwd)
          : plugin.handleHook(req.event!, req.payload ?? {})
        socket.end(JSON.stringify({ ok: true, result: result ?? null }) + '\n')
      } catch (error) {
        socket.end(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }) + '\n')
      }
    })
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })

  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    throw new Error('Failed to bind Cronus Copilot bridge on 127.0.0.1')
  }
  const port = address.port
  const record: BridgeRecord = { port, token, pid: process.pid, ppid: process.ppid, cwd }
  const writeRecord = (target: string) => {
    const tmp = `${target}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(record), { mode: 0o600 })
    fs.renameSync(tmp, target)
  }
  writeRecord(recordPath)
  writeRecord(hostRecordPath)

  let closed = false
  return {
    recordPath,
    port,
    async close() {
      if (closed) return
      closed = true
      await new Promise<void>(resolve => server.close(() => resolve()))
      for (const target of [recordPath, hostRecordPath]) {
        try {
          const current = JSON.parse(fs.readFileSync(target, 'utf8')) as unknown
          if (isRecord(current) && current.pid === process.pid && current.port === port) {
            fs.unlinkSync(target)
          }
        } catch {
          // Already removed or replaced by a newer session.
        }
      }
    }
  }
}

export function sendBridgeRequest(
  record: BridgeRecord,
  request: Omit<BridgeRequest, 'token'>,
  timeoutMs = 5000
): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port: record.port })
    let buffer = ''
    let settled = false
    const finish = (err: Error | null, value?: { ok: boolean; result?: unknown; error?: string }) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      if (err) reject(err)
      else resolve(value!)
    }
    const timer = setTimeout(() => finish(new Error('Cronus Copilot bridge request timed out')), timeoutMs)
    socket.setEncoding('utf8')
    socket.on('error', err => finish(err))
    socket.on('connect', () => {
      socket.write(JSON.stringify({ ...request, token: record.token }) + '\n')
    })
    socket.on('data', chunk => {
      buffer += chunk
      const nl = buffer.indexOf('\n')
      if (nl === -1) return
      try {
        finish(null, JSON.parse(buffer.slice(0, nl)) as { ok: boolean; result?: unknown; error?: string })
      } catch (err) {
        finish(err instanceof Error ? err : new Error(String(err)))
      }
    })
    socket.on('end', () => {
      if (!settled) finish(new Error('Cronus Copilot bridge closed connection without response'))
    })
  })
}

export async function runHookCli(event: CopilotHookEvent, rawInput: string): Promise<string> {
  const payload = (rawInput.trim() ? JSON.parse(rawInput) : {}) as HookPayload
  const cwd = payload.workingDirectory || payload.cwd || process.cwd()
  const bridge = findBridgeForDirectory(cwd)
  if (!bridge) {
    if (event === 'preToolUse' && isDeliveryRunActive(cwd)) {
      return JSON.stringify({
        permissionDecision: 'deny',
        permissionDecisionReason: 'Cronus MCP bridge is unavailable for an active managed delivery run'
      })
    }
    return ''
  }
  try {
    const response = await sendBridgeRequest(bridge, { kind: 'hook', event, payload })
    if (!response.ok) {
      if (event === 'preToolUse') {
        return JSON.stringify({
          permissionDecision: 'deny',
          permissionDecisionReason: response.error || 'Cronus hook bridge error'
        })
      }
      return ''
    }
    return response.result ? JSON.stringify(response.result) : ''
  } catch (error) {
    if (event === 'preToolUse' && isDeliveryRunActive(cwd)) {
      return JSON.stringify({
        permissionDecision: 'deny',
        permissionDecisionReason: `Cronus MCP bridge error: ${error instanceof Error ? error.message : String(error)}`
      })
    }
    return ''
  }
}

// ---------------------------------------------------------------------------
// Stdio MCP server transport (newline-delimited JSON-RPC 2.0 + Content-Length)
// ---------------------------------------------------------------------------

function startStdioMcpServer(plugin: CronusPlugin, onClose: () => Promise<void>): void {
  let buffer = Buffer.alloc(0)
  let framing: 'unknown' | 'ndjson' | 'content-length' = 'unknown'

  const writeResponse = (response: McpResponse) => {
    const json = JSON.stringify(response)
    if (framing === 'content-length') {
      const len = Buffer.byteLength(json, 'utf8')
      process.stdout.write(`Content-Length: ${len}\r\n\r\n${json}`)
    } else {
      process.stdout.write(`${json}\n`)
    }
  }

  const dispatch = (raw: string) => {
    if (!raw.trim()) return
    let parsed: McpRequest
    try {
      parsed = JSON.parse(raw) as McpRequest
    } catch {
      writeResponse({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
      return
    }
    const response = plugin.handleMcpMessage(parsed)
    if (response) writeResponse(response)
  }

  process.stdin.on('data', (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk])
    for (;;) {
      if (framing === 'unknown') {
        const prefix = buffer.subarray(0, 32).toString('utf8').trimStart()
        if (!prefix) break
        framing = prefix.toLowerCase().startsWith('content-length:') ? 'content-length' : 'ndjson'
      }
      if (framing === 'content-length') {
        const sep = buffer.indexOf('\r\n\r\n')
        if (sep === -1) break
        const header = buffer.subarray(0, sep).toString('utf8')
        const match = /content-length:\s*(\d+)/i.exec(header)
        if (!match) {
          buffer = buffer.subarray(sep + 4)
          continue
        }
        const length = Number(match[1])
        const bodyStart = sep + 4
        if (buffer.length < bodyStart + length) break
        const body = buffer.subarray(bodyStart, bodyStart + length).toString('utf8')
        buffer = buffer.subarray(bodyStart + length)
        dispatch(body)
      } else {
        const nl = buffer.indexOf(0x0a)
        if (nl === -1) break
        const line = buffer.subarray(0, nl).toString('utf8')
        buffer = buffer.subarray(nl + 1)
        dispatch(line)
      }
    }
  })

  let exiting = false
  const shutdownAll = async () => {
    if (exiting) return
    exiting = true
    plugin.shutdown()
    await onClose()
    process.exit(0)
  }

  process.stdin.on('end', () => { void shutdownAll() })
  process.stdin.on('close', () => { void shutdownAll() })
  process.on('SIGINT', () => { void shutdownAll() })
  process.on('SIGTERM', () => { void shutdownAll() })
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  if (args[0] === '--hook' && args[1]) {
    const raw = await readStdin()
    const output = await runHookCli(args[1] as CopilotHookEvent, raw)
    if (output) process.stdout.write(`${output}\n`)
    return
  }

  if (args[0] === '--control') {
    const command = args.slice(1).join(' ')
    const cwd = process.cwd()
    const bridge = findBridgeForDirectory(cwd)
    if (bridge) {
      const response = await sendBridgeRequest(bridge, { kind: 'control', command, cwd })
      if (!response.ok) throw new Error(response.error || 'Cronus control command failed')
      process.stdout.write(`${JSON.stringify(response.result, null, 2)}\n`)
      return
    }
    const plugin = createCronusPlugin(cwd)
    const result = plugin.humanCommand(command)
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    return
  }

  const cwd = process.cwd()
  const plugin = createCronusPlugin(cwd)
  const bridge = await startBridge(cwd, plugin)
  startStdioMcpServer(plugin, () => bridge.close())
}

const isEntrypoint = process.argv[1] !== undefined
  && canonicalDir(fileURLToPath(import.meta.url)) === canonicalDir(process.argv[1])

if (isEntrypoint) {
  main().catch(error => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  })
}
