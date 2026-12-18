import { afterEach, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'
import createCronusPlugin, { extractHumanCommand, runHookCli, startBridge } from '../src/index.js'
import { isRecord } from '@cronus/core/native'
import { enablePlaybook, enableTaste } from '../../cronus-core/test/native-fixture.js'

const roots: string[] = []
afterEach(() => {
  delete process.env.CRONUS_COPILOT_BRIDGE_DIR
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

function fixture() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-copilot-')))
  roots.push(root)
  fs.mkdirSync(path.join(root, 'src'))
  fs.mkdirSync(path.join(root, 'test'))
  execFileSync('rtk', ['proxy', 'git', 'init', '--quiet', '--template='], { cwd: root })
  fs.writeFileSync(path.join(root, 'package.json'), '{"type":"module"}')
  fs.writeFileSync(path.join(root, 'SPEC.md'), 'AC1: exported value is 2')
  fs.writeFileSync(path.join(root, 'src/value.ts'), 'export const value: number = 1;')
  execFileSync('rtk', ['proxy', 'git', 'add', 'src/value.ts'], { cwd: root })
  fs.writeFileSync(path.join(root, 'test/value.test.mjs'),
    "import assert from 'node:assert/strict'; import { value } from '../src/value.ts'; assert.equal(value, 2);")
  const command = 'rtk proxy node --test test/value.test.mjs'
  fs.writeFileSync(path.join(root, 'cronus.native.json'), JSON.stringify({
    requirements: 'SPEC.md', scope: ['src', 'test', 'package.json'], checkInputs: ['test', 'package.json'],
    checks: [{ id: 'value', description: 'AC1 value equals 2', command }],
    criteria: [{ id: 'AC1', description: 'Value equals 2', checkIds: ['value'] }],
    knowledge: { mode: 'suggest' }
  }))
  return { root, command }
}

function submitHumanPrompt(
  plugin: ReturnType<typeof createCronusPlugin>,
  sessionId: string,
  cwd: string,
  prompt: string
): Record<string, unknown> | undefined {
  plugin.handleHook('userPromptSubmitted', { sessionId, timestamp: Date.now(), cwd, prompt })
  return plugin.handleHook('userPromptTransformed', {
    sessionId, timestamp: Date.now(), cwd, prompt, transformedPrompt: prompt
  })
}

it('exposes the six delivery tools and optional knowledge tool over MCP JSON-RPC', () => {
  const { root } = fixture()
  const plugin = createCronusPlugin(root)
  const init = plugin.handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } })
  expect(init?.result).toMatchObject({ protocolVersion: '2024-11-05', serverInfo: { name: 'cronus' } })

  expect(plugin.handleMcpMessage({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeUndefined()

  const listed = plugin.handleMcpMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
  const tools = (listed?.result as { tools: { name: string }[] }).tools
  expect(tools.map(tool => tool.name).sort()).toEqual([
    'cronus_cancel', 'cronus_finalize', 'cronus_implemented', 'cronus_knowledge', 'cronus_plan', 'cronus_status', 'cronus_verify'
  ])

  const noRunStatus = plugin.handleMcpMessage({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'cronus_status', arguments: {} } })
  const noRunResult = noRunStatus?.result as { isError?: boolean; content: { text: string }[] }
  expect(noRunResult.isError).toBe(true)
  expect(noRunResult.content[0]!.text.length).toBeGreaterThan(0)

  plugin.humanCommand('start L1', 'mcp-session')
  const activeStatus = plugin.handleMcpMessage({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'cronus_status', arguments: {} } })
  const activeResult = activeStatus?.result as { isError?: boolean; content: { text: string }[] }
  expect(activeResult.isError).toBeUndefined()
  expect(JSON.parse(activeResult.content[0]!.text)).toMatchObject({ outcome: 'active', level: 'L1' })

  const unknown = plugin.handleMcpMessage({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'cronus_bogus', arguments: {} } })
  expect((unknown?.result as { isError?: boolean }).isError).toBe(true)
})

it('extracts human /cronus control commands from raw prompts and skill-expanded envelopes without hijacking natural-language skill usage', () => {
  expect(extractHumanCommand('/cronus start L1')).toBe('start L1')
  expect(extractHumanCommand('/cronus')).toBe('')
  expect(extractHumanCommand('Please fix src/value.ts')).toBeUndefined()

  const skillEnvelope = (args: string) =>
    `The user explicitly invoked the "/cronus" skill.\n<skill-context name="cronus">\n# Cronus\n\nARGUMENTS: ${args}\n</skill-context>`
  expect(extractHumanCommand(skillEnvelope('start L1'))).toBe('start L1')
  expect(extractHumanCommand(skillEnvelope('approve 4'))).toBe('approve 4')
  expect(extractHumanCommand(skillEnvelope('resume'))).toBe('resume')
  expect(extractHumanCommand(skillEnvelope('review security pass 6 looks good'))).toBe('review security pass 6 looks good')
  expect(extractHumanCommand(skillEnvelope('what can i do to verify the old run?'))).toBeUndefined()
  expect(extractHumanCommand(skillEnvelope('help me draft a PRD'))).toBeUndefined()
})

it('executes /cronus commands through userPromptSubmitted + userPromptTransformed and passes through normal prompts', () => {
  const { root } = fixture()
  const plugin = createCronusPlugin(root)
  const started = submitHumanPrompt(plugin, 's1', root, '/cronus start L1')
  expect(String(started?.modifiedTransformedPrompt)).toContain('[Cronus human control executed: /cronus start L1]')
  expect(String(started?.modifiedTransformedPrompt)).toContain('"stage": "understand"')

  const skillStatus = `The user explicitly invoked the "/cronus" skill.\n<skill-context name="cronus">\nARGUMENTS: status\n</skill-context>`
  const transformed = submitHumanPrompt(plugin, 's1', root, skillStatus)
  expect(String(transformed?.modifiedTransformedPrompt)).toContain('[Cronus human control executed: /cronus status]')

  const passthrough = submitHumanPrompt(plugin, 's1', root, 'Please fix the bug in src/value.ts')
  expect(passthrough).toBeUndefined()
})

it('loads a new investigation playbook from the packaged plugin server bundle', async () => {
  const { root } = fixture()
  enablePlaybook(root, 'read-only-investigation')
  const filename = path.resolve('packages/cronus-copilot/plugin/server/index.mjs')
  const packaged: typeof import('../src/index.js') = await import(pathToFileURL(filename).href)
  const plugin = packaged.default(root)
  expect(plugin.tools.find(tool => tool.name === 'cronus_implemented')?.inputSchema).toMatchObject({
    properties: { baseline: { type: 'boolean' } }
  })
  const started = plugin.humanCommand('start L1', 'packaged')
  expect(started).toMatchObject({
    playbook: { id: 'read-only-investigation', source: 'builtin' }
  })
})

it('reports an error rewrite for an invalid /cronus command', () => {
  const { root } = fixture()
  const plugin = createCronusPlugin(root)
  const rewritten = submitHumanPrompt(plugin, 's1', root, '/cronus not-a-real-command')
  expect(String(rewritten?.modifiedTransformedPrompt)).toContain('[Cronus human control error: /cronus not-a-real-command]')
  expect(String(rewritten?.modifiedTransformedPrompt)).toMatch(/Use start, status, approve/)
})

it('does not guard tool calls before a human has started a managed run', () => {
  const { root } = fixture()
  const plugin = createCronusPlugin(root)
  const result = plugin.handleHook('preToolUse', {
    sessionId: 's1', timestamp: Date.now(), cwd: root, toolCallId: 't1',
    toolName: 'bash', toolArgs: { command: 'rm -rf /' }
  })
  expect(result).toBeUndefined()
})

it('denies an unrelated shell command once a run is managed, and settles a claimed probe through postToolUseFailure', () => {
  const { root } = fixture()
  const plugin = createCronusPlugin(root)
  submitHumanPrompt(plugin, 's1', root, '/cronus start L1')
  const denied = plugin.handleHook('preToolUse', {
    sessionId: 's1', timestamp: Date.now(), cwd: root, toolCallId: 't-denied',
    toolName: 'bash', toolArgs: { command: 'echo unrelated' }
  })
  expect(isRecord(denied) && denied.permissionDecision).toBe('deny')

  const status = plugin.handleToolCall('cronus_status', {}) as Record<string, unknown>
  const activation = status.activation as { probes: { id: string; command: string }[] }
  const guardProbe = activation.probes.find(p => p.id === 'activation-guard')!
  const inventoryProbe = activation.probes.find(p => p.id === 'activation-inventory')!

  const guardDecision = plugin.handleHook('preToolUse', {
    sessionId: 's1', timestamp: Date.now(), cwd: root,
    toolName: 'bash', toolArgs: { command: guardProbe.command }
  })
  expect(isRecord(guardDecision) && guardDecision.permissionDecision).toBe('deny')

  const inventoryDecision = plugin.handleHook('preToolUse', {
    sessionId: 's1', timestamp: Date.now(), cwd: root,
    toolName: 'bash', toolArgs: { command: inventoryProbe.command }
  })
  expect(inventoryDecision).toBeUndefined()
  const failureResult = plugin.handleHook('postToolUseFailure', {
    sessionId: 's1', timestamp: Date.now(), cwd: root,
    toolName: 'bash', toolArgs: { command: inventoryProbe.command }, error: 'spawn ENOENT'
  })
  expect(failureResult).toBeUndefined()

  const after = plugin.handleToolCall('cronus_status', {}) as Record<string, unknown>
  const afterActivation = after.activation as { probes: { id: string; status: string }[] }
  expect(afterActivation.probes.find(p => p.id === 'activation-inventory')?.status).toBe('unverified')
})

it('releases ownership and forgets pending shell correlations on sessionEnd', () => {
  const { root } = fixture()
  const plugin = createCronusPlugin(root)
  submitHumanPrompt(plugin, 's1', root, '/cronus start L1')
  plugin.handleHook('preToolUse', {
    sessionId: 's1', timestamp: Date.now(), cwd: root, toolCallId: 't-pending',
    toolName: 'bash', toolArgs: { command: 'echo pending' }
  })
  expect(() => plugin.handleHook('sessionEnd', {
    sessionId: 's1', timestamp: Date.now(), cwd: root, reason: 'user_exit'
  })).not.toThrow()
  const status = plugin.humanCommand('status', 's1')
  expect(isRecord(status) && status.stage).toBe('understand')
})

it.each([
  { taste: false, baseline: false, missingBaselineOutput: false, summarizedBaseline: false },
  { taste: true, baseline: false, missingBaselineOutput: false, summarizedBaseline: false },
  { taste: false, baseline: true, missingBaselineOutput: false, summarizedBaseline: false },
  { taste: false, baseline: true, missingBaselineOutput: true, summarizedBaseline: false },
  { taste: false, baseline: true, missingBaselineOutput: false, summarizedBaseline: true }
])('runs a full L1 delivery through MCP tools + command hooks and real shell execution (%j)', ({ taste, baseline, missingBaselineOutput, summarizedBaseline }) => {
  const { root, command } = fixture()
  if (taste) enableTaste(root)
  if (baseline) enablePlaybook(root, 'performance-investigation')
  const plugin = createCronusPlugin(root)
  const sessionId = 'l1-session'

  const call = (name: string, args: Record<string, unknown> = {}): Record<string, unknown> => {
    const result = plugin.handleToolCall(name, args)
    if (!isRecord(result) || typeof result.revision !== 'number') throw new Error('Invalid Cronus result')
    return result
  }
  const runBash = (cmd: string, omitOutput = false, summarize = false): { denied: boolean } => {
    const decision = plugin.handleHook('preToolUse', {
      sessionId, timestamp: Date.now(), cwd: root, toolName: 'bash', toolArgs: { command: cmd }
    })
    if (isRecord(decision) && decision.permissionDecision === 'deny') return { denied: true }
    let exitCode = 0
    let output = ''
    try {
      output = execFileSync(cmd, { shell: true, cwd: root, encoding: 'utf8' })
    } catch (error) {
      exitCode = isRecord(error) && typeof error.status === 'number' ? error.status : 1
      output = isRecord(error) && typeof error.stdout === 'string' ? error.stdout : String(error)
    }
    const textResultForLlm = omitOutput
      ? undefined
      : `${output}${summarize ? '\nfull-baseline-output' : ''}\n<shellId: 1 completed with exit code ${exitCode}>`
    plugin.handleHook('postToolUse', {
      sessionId, timestamp: Date.now(), cwd: root, toolName: 'bash', toolArgs: { command: cmd },
      toolResult: {
        resultType: 'success',
        ...(textResultForLlm !== undefined ? { textResultForLlm } : { shellExecution: { exitCode } })
      }
    })
    return { denied: false }
  }

  submitHumanPrompt(plugin, sessionId, root, '/cronus start L1')
  let status = call('cronus_status')
  const tasteContext = status.taste
  if (taste) expect(tasteContext).toMatchObject({ profileId: 'minimal-change' })
  else expect(tasteContext).toBeUndefined()
  const activation = status.activation as { probes: { id: string; command: string }[] }
  for (const probe of activation.probes) {
    const { denied } = runBash(probe.command)
    expect(denied, probe.id).toBe(probe.id === 'activation-guard')
  }
  status = call('cronus_status')
  const advisoryNotes = 'Prefer a localized diff; mandatory value check remains unchanged.'
  const plan = baseline
    ? '## Workload & Metric\nValue check.\n## Evidence & Hypothesis\nValue is wrong.\n## Change & Verification Plan\nChange value and run check.'
    : 'Change value to 2; verify AC1 with node test'
  status = call('cronus_plan', {
    expectedRevision: status.revision, content: plan,
    ...(taste ? { advisoryNotes } : {})
  })
  if (taste) {
    if (!isRecord(status.plan) || typeof status.plan.artifact !== 'string') throw new Error('Missing plan')
    expect(JSON.parse(fs.readFileSync(path.join(root, status.plan.artifact), 'utf8'))).toMatchObject({ advisoryNotes })
  }
  submitHumanPrompt(plugin, sessionId, root, `/cronus approve ${status.revision}`)
  status = call('cronus_status')
  expect(status.stage).not.toBe('planned')

  if (baseline) {
    status = call('cronus_implemented', { expectedRevision: status.revision, baseline: true })
    status = call('cronus_verify', { expectedRevision: status.revision })
    expect(runBash(command, missingBaselineOutput, summarizedBaseline).denied).toBe(false)
    status = call('cronus_status')
    expect(status.baseline).toMatchObject({ recording: true, checks: [{ status: 'failed' }] })
    if (summarizedBaseline) {
      expect(status.baseline).toMatchObject({ checks: [{ output: expect.stringContaining('full-baseline-output') }] })
    }
    if (missingBaselineOutput) {
      expect(status.baseline).toMatchObject({ checks: [{ outputUnavailable: true }] })
      expect(status.next).toEqual(expect.arrayContaining([expect.stringContaining('output unavailable')]))
      const blockedWrite = plugin.handleHook('preToolUse', {
        sessionId, timestamp: Date.now(), cwd: root,
        toolName: 'edit', toolArgs: { path: path.join(root, 'src/value.ts') }
      })
      expect(blockedWrite).toMatchObject({ permissionDecision: 'deny' })
      status = call('cronus_implemented', { expectedRevision: status.revision, baseline: true })
      status = call('cronus_verify', { expectedRevision: status.revision })
      expect(runBash(command).denied).toBe(false)
      status = call('cronus_status')
      expect(status.baseline).toMatchObject({ checks: [{ outputUnavailable: false }] })
    }
    expect(() => call('cronus_finalize', { expectedRevision: status.revision })).toThrow('baseline alone')
  }

  const writeDecision = plugin.handleHook('preToolUse', {
    sessionId, timestamp: Date.now(), cwd: root,
    toolName: 'edit', toolArgs: { path: path.join(root, 'src/value.ts') }
  })
  expect(writeDecision).toBeUndefined()
  fs.writeFileSync(path.join(root, 'src/value.ts'), 'export const value: number = 2;')

  status = call('cronus_status')
  status = call('cronus_implemented', { expectedRevision: status.revision })
  if (baseline) expect(status.baseline).toMatchObject({ recording: false, checks: [{ status: 'failed' }] })
  status = call('cronus_verify', { expectedRevision: status.revision })

  const unapproved = runBash('echo nope')
  expect(unapproved.denied).toBe(true)
  const { denied: checkDenied } = runBash(command)
  expect(checkDenied).toBe(false)

  status = call('cronus_status')
  status = call('cronus_finalize', { expectedRevision: status.revision })
  expect(status.success).toBe(true)
  expect(status.achieved).toBe('local_verified')
  expect(status.taste).toEqual(tasteContext)
}, 15_000)

it('enforces playbook minLevel and plan sections through Copilot plugin hooks', () => {
  const { root } = fixture()
  enablePlaybook(root, 'risky-change')
  const plugin = createCronusPlugin(root)
  const blockedL1 = submitHumanPrompt(plugin, 's-pb', root, '/cronus start L1')
  expect(String(blockedL1?.modifiedTransformedPrompt)).toContain('requires delivery level L2')

  enablePlaybook(root, 'bug-fix')
  const started = submitHumanPrompt(plugin, 's-pb', root, '/cronus start L1')
  expect(String(started?.modifiedTransformedPrompt)).toContain('"id": "bug-fix"')
  plugin.handleHook('sessionEnd', { sessionId: 's-pb', timestamp: Date.now(), cwd: root, reason: 'user_exit' })
})

it('denies async/detached shell, protected glob paths, and escaping paths gracefully in preToolUse', () => {
  const { root, command } = fixture()
  const plugin = createCronusPlugin(root)
  submitHumanPrompt(plugin, 's-guard', root, '/cronus start L1')

  const asyncDenied = plugin.handleHook('preToolUse', {
    sessionId: 's-guard', timestamp: Date.now(), cwd: root,
    toolName: 'bash', toolArgs: { command, mode: 'async' }
  })
  expect(isRecord(asyncDenied) && asyncDenied.permissionDecision).toBe('deny')

  const detachDenied = plugin.handleHook('preToolUse', {
    sessionId: 's-guard', timestamp: Date.now(), cwd: root,
    toolName: 'bash', toolArgs: { command, detach: true }
  })
  expect(isRecord(detachDenied) && detachDenied.permissionDecision).toBe('deny')

  const globDenied = plugin.handleHook('preToolUse', {
    sessionId: 's-guard', timestamp: Date.now(), cwd: root,
    toolName: 'glob', toolArgs: { pattern: '*', paths: ['.env'] }
  })
  expect(isRecord(globDenied) && globDenied.permissionDecision).toBe('deny')

  const escapeDenied = plugin.handleHook('preToolUse', {
    sessionId: 's-guard', timestamp: Date.now(), cwd: root,
    toolName: 'view', toolArgs: { path: '../outside.txt' }
  })
  expect(isRecord(escapeDenied) && escapeDenied.permissionDecision).toBe('deny')
  expect(isRecord(escapeDenied) && String(escapeDenied.permissionDecisionReason)).toMatch(/escapes/i)

  const subDirEscape = plugin.handleHook('preToolUse', {
    sessionId: 's-guard', timestamp: Date.now(), cwd: path.join(root, 'src'),
    toolName: 'view', toolArgs: { path: '../.env' }
  })
  expect(isRecord(subDirEscape) && subDirEscape.permissionDecision).toBe('deny')

  plugin.handleHook('sessionEnd', { sessionId: 's-guard', timestamp: Date.now(), cwd: root, reason: 'user_exit' })
})

it('routes command hooks to the live MCP server over the authenticated local IPC bridge and fails closed if bridge disappears during an active run', async () => {
  const { root } = fixture()
  const bridgeDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-bridge-')))
  roots.push(bridgeDir)
  process.env.CRONUS_COPILOT_BRIDGE_DIR = bridgeDir

  const idle = await runHookCli('preToolUse', JSON.stringify({
    sessionId: 'b1', cwd: root, toolName: 'bash', toolArgs: { command: 'echo ok' }
  }))
  expect(idle).toBe('')

  const plugin = createCronusPlugin(root)
  const bridge = await startBridge(root, plugin)
  try {
    await runHookCli('userPromptSubmitted', JSON.stringify({
      sessionId: 'b1', cwd: root, prompt: '/cronus start L1'
    }))
    const transformed = JSON.parse(await runHookCli('userPromptTransformed', JSON.stringify({
      sessionId: 'b1', cwd: root, prompt: '/cronus start L1', transformedPrompt: '/cronus start L1'
    }))) as { modifiedTransformedPrompt: string }
    expect(transformed.modifiedTransformedPrompt).toContain('[Cronus human control executed: /cronus start L1]')

    const denied = JSON.parse(await runHookCli('preToolUse', JSON.stringify({
      sessionId: 'b1', cwd: path.join(root, 'src'), toolName: 'bash', toolArgs: { command: 'echo nope' }
    }))) as { permissionDecision: string }
    expect(denied.permissionDecision).toBe('deny')
  } finally {
    await bridge.close()
  }

  const failClosed = JSON.parse(await runHookCli('preToolUse', JSON.stringify({
    sessionId: 'b1', cwd: root, toolName: 'bash', toolArgs: { command: 'echo nope' }
  }))) as { permissionDecision: string; permissionDecisionReason: string }
  expect(failClosed.permissionDecision).toBe('deny')
  expect(failClosed.permissionDecisionReason).toContain('bridge is unavailable')

  plugin.shutdown()
})

it('resolves workspace cwd from hook payloads when MCP server starts inside PLUGIN_ROOT', async () => {
  const { root } = fixture()
  const fakePluginRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-plugin-root-')))
  const bridgeDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-bridge-host-')))
  roots.push(fakePluginRoot, bridgeDir)
  process.env.CRONUS_COPILOT_BRIDGE_DIR = bridgeDir

  const plugin = createCronusPlugin(fakePluginRoot)
  const bridge = await startBridge(fakePluginRoot, plugin)
  try {
    await runHookCli('userPromptSubmitted', JSON.stringify({
      sessionId: 'host-cwd', cwd: root, prompt: '/cronus start L1'
    }))
    const transformed = JSON.parse(await runHookCli('userPromptTransformed', JSON.stringify({
      sessionId: 'host-cwd', cwd: root, prompt: '/cronus start L1', transformedPrompt: '/cronus start L1'
    }))) as { modifiedTransformedPrompt: string }
    expect(transformed.modifiedTransformedPrompt).toContain('[Cronus human control executed: /cronus start L1]')

    const mcpStatus = plugin.handleMcpMessage({
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'cronus_status', arguments: {} }
    })
    const statusResult = mcpStatus?.result as { isError?: boolean; content: { text: string }[] }
    expect(statusResult.isError).toBeUndefined()
    expect(JSON.parse(statusResult.content[0]!.text)).toMatchObject({ outcome: 'active', level: 'L1' })
  } finally {
    await bridge.close()
    plugin.shutdown()
  }
})
