import { afterEach, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'
import createCronusExtension from '../src/index.js'
import { isRecord } from '@cronus/core/native'
import { enablePlaybook, enableTaste } from '../../cronus-core/test/native-fixture.js'

const roots: string[] = []
afterEach(() => {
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

function parseBlockReason(output: ReturnType<ReturnType<typeof createCronusExtension>['hooks']['onUserPromptSubmitted']>): unknown {
  if (!isRecord(output) || output.decision !== 'block' || typeof output.reason !== 'string') {
    throw new Error('Expected a blocked /cronus prompt with a JSON reason')
  }
  return JSON.parse(output.reason)
}

it('registers the six delivery tools and the optional knowledge tool as permission-skipped', () => {
  const extension = createCronusExtension('/tmp/does-not-matter')
  expect(extension.tools.map(tool => tool.name).sort()).toEqual([
    'cronus_cancel', 'cronus_finalize', 'cronus_implemented', 'cronus_knowledge', 'cronus_plan', 'cronus_status', 'cronus_verify'
  ])
  for (const tool of extension.tools) expect(tool.skipPermission, tool.name).toBe(true)
})

it('intercepts /cronus prompts before the model sees them and passes through everything else', () => {
  const { root } = fixture()
  const extension = createCronusExtension(root)
  extension.hooks.onUserPromptSubmitted({ sessionId: 's1', timestamp: new Date(), workingDirectory: root, prompt: '/cronus start L1' })
  const blocked = extension.hooks.onUserPromptSubmitted({
    sessionId: 's1', timestamp: new Date(), workingDirectory: root, prompt: '/cronus status'
  })
  const status = parseBlockReason(blocked)
  expect(isRecord(status) && status.stage).toBe('understand')
  const passthrough = extension.hooks.onUserPromptSubmitted({
    sessionId: 's1', timestamp: new Date(), workingDirectory: root, prompt: 'Please fix the bug in src/value.ts'
  })
  expect(passthrough).toBeUndefined()
})

it('loads a new investigation playbook from the packaged extension', async () => {
  const { root } = fixture()
  enablePlaybook(root, 'read-only-investigation')
  const filename = path.resolve('packages/cronus-copilot/plugin/com.github.copilot/extensions/cronus/extension.mjs')
  const packaged: typeof import('../src/index.js') = await import(pathToFileURL(filename).href)
  const extension = packaged.default(root)
  expect(extension.tools.find(tool => tool.name === 'cronus_implemented')?.parameters).toMatchObject({
    properties: { baseline: { type: 'boolean' } }
  })
  const result = extension.hooks.onUserPromptSubmitted({
    sessionId: 'packaged', timestamp: new Date(), workingDirectory: root, prompt: '/cronus start L1'
  })
  expect(parseBlockReason(result)).toMatchObject({
    playbook: { id: 'read-only-investigation', source: 'builtin' }
  })
})

it('blocks and reports an error for an invalid /cronus command instead of forwarding it to the model', () => {
  const { root } = fixture()
  const extension = createCronusExtension(root)
  const blocked = extension.hooks.onUserPromptSubmitted({
    sessionId: 's1', timestamp: new Date(), workingDirectory: root, prompt: '/cronus not-a-real-command'
  })
  expect(isRecord(blocked) && blocked.decision).toBe('block')
  expect(isRecord(blocked) && typeof blocked.reason === 'string' && blocked.reason).toMatch(/Use start, status, approve/)
})

it('does not guard tool calls before a human has started a managed run', () => {
  const { root } = fixture()
  const extension = createCronusExtension(root)
  const result = extension.hooks.onPreToolUse({
    sessionId: 's1', timestamp: new Date(), workingDirectory: root, toolCallId: 't1',
    toolName: 'bash', toolArgs: { command: 'rm -rf /' }
  })
  expect(result).toBeUndefined()
})

it('denies an unrelated shell command once a run is managed, and settles a claimed probe through onPostToolUseFailure', () => {
  const { root } = fixture()
  const extension = createCronusExtension(root)
  extension.hooks.onUserPromptSubmitted({ sessionId: 's1', timestamp: new Date(), workingDirectory: root, prompt: '/cronus start L1' })
  const denied = extension.hooks.onPreToolUse({
    sessionId: 's1', timestamp: new Date(), workingDirectory: root, toolCallId: 't-denied',
    toolName: 'bash', toolArgs: { command: 'echo unrelated' }
  })
  expect(isRecord(denied) && denied.permissionDecision).toBe('deny')

  const statusTool = extension.tools.find(t => t.name === 'cronus_status')!
  const status = statusTool.handler!({}, { sessionId: 's1', toolCallId: 'c1', toolName: 'cronus_status', arguments: {} }) as Record<string, unknown>
  const activation = status.activation as { probes: { id: string; command: string }[] }
  const guardProbe = activation.probes.find(p => p.id === 'activation-guard')!
  const inventoryProbe = activation.probes.find(p => p.id === 'activation-inventory')!

  // The guard probe is denied and self-settles synchronously inside onPreToolUse.
  const guardDecision = extension.hooks.onPreToolUse({
    sessionId: 's1', timestamp: new Date(), workingDirectory: root, toolCallId: 't-guard',
    toolName: 'bash', toolArgs: { command: guardProbe.command }
  })
  expect(isRecord(guardDecision) && guardDecision.permissionDecision).toBe('deny')

  // The inventory probe is genuinely claimed (allowed); simulate the host's spawn failing
  // before it ever produces a result, reaching onPostToolUseFailure instead of the shell
  // success-correlation path.
  const inventoryDecision = extension.hooks.onPreToolUse({
    sessionId: 's1', timestamp: new Date(), workingDirectory: root, toolCallId: 't-inventory',
    toolName: 'bash', toolArgs: { command: inventoryProbe.command }
  })
  expect(inventoryDecision).toBeUndefined()
  const failureResult = extension.hooks.onPostToolUseFailure({
    sessionId: 's1', timestamp: new Date(), workingDirectory: root, toolCallId: 't-inventory',
    toolName: 'bash', toolArgs: { command: inventoryProbe.command }, error: 'spawn ENOENT'
  })
  expect(failureResult).toBeUndefined()

  const after = statusTool.handler!({}, { sessionId: 's1', toolCallId: 'c2', toolName: 'cronus_status', arguments: {} }) as Record<string, unknown>
  const afterActivation = after.activation as { probes: { id: string; status: string }[] }
  expect(afterActivation.probes.find(p => p.id === 'activation-inventory')?.status).toBe('unverified')
})

it('releases ownership and forgets pending shell correlations on onSessionEnd', () => {
  const { root } = fixture()
  const extension = createCronusExtension(root)
  extension.hooks.onUserPromptSubmitted({ sessionId: 's1', timestamp: new Date(), workingDirectory: root, prompt: '/cronus start L1' })
  extension.hooks.onPreToolUse({
    sessionId: 's1', timestamp: new Date(), workingDirectory: root, toolCallId: 't-pending',
    toolName: 'bash', toolArgs: { command: 'echo pending' }
  })
  expect(() => extension.hooks.onSessionEnd({
    sessionId: 's1', timestamp: new Date(), workingDirectory: root, reason: 'user_exit'
  })).not.toThrow()
  const status = parseBlockReason(extension.hooks.onUserPromptSubmitted({
    sessionId: 's1', timestamp: new Date(), workingDirectory: root, prompt: '/cronus status'
  }))
  expect(isRecord(status) && status.stage).toBe('understand')
})

it.each([
  { taste: false, baseline: false, missingBaselineOutput: false, summarizedBaseline: false },
  { taste: true, baseline: false, missingBaselineOutput: false, summarizedBaseline: false },
  { taste: false, baseline: true, missingBaselineOutput: false, summarizedBaseline: false },
  { taste: false, baseline: true, missingBaselineOutput: true, summarizedBaseline: false },
  { taste: false, baseline: true, missingBaselineOutput: false, summarizedBaseline: true }
])('runs a full L1 delivery through actual shell execution (%j)', ({ taste, baseline, missingBaselineOutput, summarizedBaseline }) => {
  const { root, command } = fixture()
  if (taste) enableTaste(root)
  if (baseline) enablePlaybook(root, 'performance-investigation')
  const extension = createCronusExtension(root)
  const sessionId = 'l1-session'
  let completeHandler: ((event: { data: unknown }) => void) | undefined
  const fakeSession = { on: (_type: string, handler: typeof completeHandler) => { completeHandler = handler; return () => {} } }
  extension.attachSession(fakeSession as never)

  const call = (name: string, args: Record<string, unknown> = {}): unknown => {
    const tool = extension.tools.find(t => t.name === name)
    if (!tool?.handler) throw new Error(`Missing tool handler: ${name}`)
    const result = tool.handler(args, { sessionId, toolCallId: `call-${name}`, toolName: name, arguments: args })
    if (!isRecord(result) || typeof result.revision !== 'number') throw new Error('Invalid Cronus result')
    return result
  }
  const runBash = (toolCallId: string, cmd: string, omitOutput = false, summarize = false): { denied: boolean } => {
    const decision = extension.hooks.onPreToolUse({
      sessionId, timestamp: new Date(), workingDirectory: root, toolCallId, toolName: 'bash', toolArgs: { command: cmd }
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
    completeHandler?.({
      data: {
        toolCallId, success: true, shellExecution: { exitCode },
        ...(!omitOutput ? { result: summarize
          ? { content: 'summary only', detailedContent: `${output}\nfull-baseline-output` }
          : { content: output } } : {})
      }
    })
    return { denied: false }
  }

  extension.hooks.onUserPromptSubmitted({ sessionId, timestamp: new Date(), workingDirectory: root, prompt: '/cronus start L1' })
  let status = call('cronus_status') as Record<string, unknown>
  const tasteContext = status.taste
  if (taste) expect(tasteContext).toMatchObject({ profileId: 'minimal-change' })
  else expect(tasteContext).toBeUndefined()
  const activation = status.activation as { probes: { id: string; command: string }[] }
  for (const probe of activation.probes) {
    const { denied } = runBash(`probe-${probe.id}`, probe.command)
    expect(denied, probe.id).toBe(probe.id === 'activation-guard')
  }
  status = call('cronus_status') as Record<string, unknown>
  const advisoryNotes = 'Prefer a localized diff; mandatory value check remains unchanged.'
  const plan = baseline
    ? '## Workload & Metric\nValue check.\n## Evidence & Hypothesis\nValue is wrong.\n## Change & Verification Plan\nChange value and run check.'
    : 'Change value to 2; verify AC1 with node test'
  status = call('cronus_plan', {
    expectedRevision: status.revision, content: plan,
    ...(taste ? { advisoryNotes } : {})
  }) as Record<string, unknown>
  if (taste) {
    if (!isRecord(status.plan) || typeof status.plan.artifact !== 'string') throw new Error('Missing plan')
    expect(JSON.parse(fs.readFileSync(path.join(root, status.plan.artifact), 'utf8'))).toMatchObject({ advisoryNotes })
  }
  const planned = parseBlockReason(extension.hooks.onUserPromptSubmitted({
    sessionId, timestamp: new Date(), workingDirectory: root, prompt: `/cronus approve ${status.revision}`
  }))
  expect(isRecord(planned) && planned.stage).not.toBe('planned')

  if (baseline) {
    status = call('cronus_status') as Record<string, unknown>
    status = call('cronus_implemented', { expectedRevision: status.revision, baseline: true }) as Record<string, unknown>
    status = call('cronus_verify', { expectedRevision: status.revision }) as Record<string, unknown>
    expect(runBash('baseline-value', command, missingBaselineOutput, summarizedBaseline).denied).toBe(false)
    status = call('cronus_status') as Record<string, unknown>
    expect(status.baseline).toMatchObject({ recording: true, checks: [{ status: 'failed' }] })
    if (summarizedBaseline) {
      expect(status.baseline).toMatchObject({ checks: [{ output: expect.stringContaining('full-baseline-output') }] })
    }
    if (missingBaselineOutput) {
      expect(status.baseline).toMatchObject({ checks: [{ outputUnavailable: true }] })
      expect(status.next).toEqual(expect.arrayContaining([expect.stringContaining('output unavailable')]))
      const blockedWrite = extension.hooks.onPreToolUse({
        sessionId, timestamp: new Date(), workingDirectory: root, toolCallId: 'blocked-write',
        toolName: 'edit', toolArgs: { path: path.join(root, 'src/value.ts') }
      })
      expect(blockedWrite).toMatchObject({ permissionDecision: 'deny' })
      status = call('cronus_implemented', { expectedRevision: status.revision, baseline: true }) as Record<string, unknown>
      status = call('cronus_verify', { expectedRevision: status.revision }) as Record<string, unknown>
      expect(runBash('baseline-retry', command).denied).toBe(false)
      status = call('cronus_status') as Record<string, unknown>
      expect(status.baseline).toMatchObject({ checks: [{ outputUnavailable: false }] })
    }
    expect(() => call('cronus_finalize', { expectedRevision: status.revision })).toThrow('baseline alone')
  }

  const writeDecision = extension.hooks.onPreToolUse({
    sessionId, timestamp: new Date(), workingDirectory: root, toolCallId: 'write-1',
    toolName: 'edit', toolArgs: { path: path.join(root, 'src/value.ts') }
  })
  expect(writeDecision).toBeUndefined()
  fs.writeFileSync(path.join(root, 'src/value.ts'), 'export const value: number = 2;')

  status = call('cronus_status') as Record<string, unknown>
  status = call('cronus_implemented', { expectedRevision: status.revision }) as Record<string, unknown>
  if (baseline) expect(status.baseline).toMatchObject({ recording: false, checks: [{ status: 'failed' }] })
  status = call('cronus_verify', { expectedRevision: status.revision }) as Record<string, unknown>

  const unapproved = runBash('post-verify-unclaimed', 'echo nope')
  expect(unapproved.denied).toBe(true)
  const { denied: checkDenied } = runBash('check-value', command)
  expect(checkDenied).toBe(false)

  status = call('cronus_status') as Record<string, unknown>
  status = call('cronus_finalize', { expectedRevision: status.revision }) as Record<string, unknown>
  expect(status.success).toBe(true)
  expect(status.achieved).toBe('local_verified')
  expect(status.taste).toEqual(tasteContext)
}, 15_000)

it('enforces playbook minLevel and plan sections through the Copilot CLI extension hooks', () => {
  const { root } = fixture()
  enablePlaybook(root, 'risky-change')
  const extension = createCronusExtension(root)
  const blockedL1 = extension.hooks.onUserPromptSubmitted({
    sessionId: 's-pb', timestamp: new Date(), workingDirectory: root, prompt: '/cronus start L1'
  })
  expect(isRecord(blockedL1) && blockedL1.decision).toBe('block')
  expect(isRecord(blockedL1) && String(blockedL1.reason)).toContain('requires delivery level L2')

  enablePlaybook(root, 'bug-fix')
  const started = parseBlockReason(extension.hooks.onUserPromptSubmitted({
    sessionId: 's-pb', timestamp: new Date(), workingDirectory: root, prompt: '/cronus start L1'
  }))
  expect(isRecord(started) && isRecord(started.playbook) && started.playbook.id).toBe('bug-fix')
  extension.hooks.onSessionEnd({ sessionId: 's-pb', timestamp: new Date(), workingDirectory: root, reason: 'user_exit' })
})

it('denies async/detached shell, protected glob paths, and escaping paths gracefully in Copilot onPreToolUse', () => {
  const { root, command } = fixture()
  const extension = createCronusExtension(root)
  extension.hooks.onUserPromptSubmitted({
    sessionId: 's-guard', timestamp: new Date(), workingDirectory: root, prompt: '/cronus start L1'
  })

  const asyncDenied = extension.hooks.onPreToolUse({
    sessionId: 's-guard', timestamp: new Date(), workingDirectory: root, toolCallId: 't-async',
    toolName: 'bash', toolArgs: { command, mode: 'async' }
  })
  expect(isRecord(asyncDenied) && asyncDenied.permissionDecision).toBe('deny')

  const detachDenied = extension.hooks.onPreToolUse({
    sessionId: 's-guard', timestamp: new Date(), workingDirectory: root, toolCallId: 't-detach',
    toolName: 'bash', toolArgs: { command, detach: true }
  })
  expect(isRecord(detachDenied) && detachDenied.permissionDecision).toBe('deny')

  const globDenied = extension.hooks.onPreToolUse({
    sessionId: 's-guard', timestamp: new Date(), workingDirectory: root, toolCallId: 't-glob',
    toolName: 'glob', toolArgs: { pattern: '*', paths: ['.env'] }
  })
  expect(isRecord(globDenied) && globDenied.permissionDecision).toBe('deny')

  const escapeDenied = extension.hooks.onPreToolUse({
    sessionId: 's-guard', timestamp: new Date(), workingDirectory: root, toolCallId: 't-escape',
    toolName: 'view', toolArgs: { path: '../outside.txt' }
  })
  expect(isRecord(escapeDenied) && escapeDenied.permissionDecision).toBe('deny')
  expect(isRecord(escapeDenied) && String(escapeDenied.permissionDecisionReason)).toMatch(/escapes/i)

  const subDirEscape = extension.hooks.onPreToolUse({
    sessionId: 's-guard', timestamp: new Date(), workingDirectory: path.join(root, 'src'), toolCallId: 't-sub-env',
    toolName: 'view', toolArgs: { path: '../.env' }
  })
  expect(isRecord(subDirEscape) && subDirEscape.permissionDecision).toBe('deny')

  extension.hooks.onSessionEnd({ sessionId: 's-guard', timestamp: new Date(), workingDirectory: root, reason: 'user_exit' })
})
