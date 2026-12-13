import { afterEach, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import {
  createAgentSession, discoverAndLoadExtensions, SessionManager, SettingsManager
} from '@earendil-works/pi-coding-agent'
import { isRecord, nativeText, KnowledgeStore } from '@cronus/core/native'
import { enablePlaybook, enableTaste } from '../../cronus-core/test/native-fixture.js'

const roots: string[] = []
const shellLogs: string[] = []
function trackShellLog(result: unknown): void {
  if (!isRecord(result) || !isRecord(result.details) || typeof result.details.fullOutputPath !== 'string') return
  const filename = result.details.fullOutputPath
  if (fs.realpathSync(path.dirname(filename)) === fs.realpathSync(os.tmpdir())
    && /^pi-bash-[a-f0-9]+\.log$/.test(path.basename(filename))) shellLogs.push(filename)
}
afterEach(() => {
  for (const filename of shellLogs.splice(0)) fs.rmSync(filename, { force: true })
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

it('loads the emitted self-contained extension through pinned Pi autodiscovery in a CommonJS project', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-pi-loader-')))
  roots.push(root)
  const extensions = path.join(root, '.pi/extensions')
  const agentDir = path.join(root, 'isolated-agent')
  fs.mkdirSync(extensions, { recursive: true })
  fs.mkdirSync(agentDir)
  fs.copyFileSync(new URL('../dist/index.js', import.meta.url), path.join(extensions, 'cronus.js'))
  fs.writeFileSync(path.join(root, 'package.json'), '{"type":"commonjs"}')
  const loaded = await discoverAndLoadExtensions([], root, agentDir)
  expect(loaded.errors).toEqual([])
  expect(loaded.extensions).toHaveLength(1)
  const extension = loaded.extensions[0]!
  expect([...extension.tools.keys()].sort()).toEqual([
    'cronus_cancel', 'cronus_finalize', 'cronus_implemented', 'cronus_knowledge', 'cronus_plan', 'cronus_status', 'cronus_verify'
  ])
  expect(extension.tools.get('cronus_implemented')).toHaveProperty('definition.parameters.properties.baseline')
  expect(extension.commands.has('cronus')).toBe(true)
})

it.each([
  { level: 'L1', taste: false, baseline: false }, { level: 'L2', taste: false, baseline: false },
  { level: 'L1', taste: true, baseline: false }, { level: 'L2', taste: true, baseline: false },
  { level: 'L1', taste: false, baseline: true }
] as const)('runs $level through actual Pi tools without a model call (taste: $taste, baseline: $baseline)', async ({ level, taste, baseline }) => {
  const temporary = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-pi-flow-')))
  roots.push(temporary)
  const root = path.join(temporary, ' project ')
  fs.mkdirSync(root)
  const agentDir = path.join(root, 'isolated-agent')
  const extensionDir = path.join(root, '.pi/extensions')
  for (const dir of ['.git', 'src', 'test', 'isolated-agent', '.pi/extensions']) {
    fs.mkdirSync(path.join(root, dir), { recursive: true })
  }
  execFileSync('rtk', ['proxy', 'git', 'init', '--quiet', '--template='], { cwd: root })
  fs.copyFileSync(new URL('../dist/index.js', import.meta.url), path.join(extensionDir, 'cronus.js'))
  fs.writeFileSync(path.join(root, 'package.json'), '{"type":"module"}')
  fs.writeFileSync(path.join(root, 'SPEC.md'), 'AC1: exported value is 2')
  fs.writeFileSync(path.join(root, 'src/value.ts'), 'export const value: number = 1;')
  execFileSync('rtk', ['proxy', 'git', 'add', 'src/value.ts'], { cwd: root })
  fs.writeFileSync(path.join(root, 'user-notes.txt'), 'Pre-existing user notes')
  fs.writeFileSync(path.join(root, ' '), 'Pre-existing whitespace-named file')
  fs.writeFileSync(path.join(root, 'test/value.test.mjs'),
    (baseline ? "console.log('metric=100ms\\n' + 'x\\n'.repeat(2100)); " : '')
    + "import assert from 'node:assert/strict'; import { value } from '../src/value.ts'; assert.equal(value, 2);")
  const command = 'rtk proxy node --test test/value.test.mjs'
  fs.writeFileSync(path.join(root, 'cronus.native.json'), JSON.stringify({
    requirements: 'SPEC.md', scope: ['src', 'test', 'package.json'], checkInputs: ['test', 'package.json'],
    checks: [{ id: 'value', description: 'AC1 value equals 2', command }],
    criteria: [{ id: 'AC1', description: 'Value equals 2', checkIds: ['value'] }],
    knowledge: { mode: 'suggest' }
  }))
  if (taste) enableTaste(root)
  if (baseline) enablePlaybook(root, 'performance-investigation')
  const extensions = await discoverAndLoadExtensions([], root, agentDir)
  const resourceLoader = {
    getExtensions: () => extensions,
    getSkills: () => ({ diagnostics: [], skills: [] }),
    getPrompts: () => ({ diagnostics: [], prompts: [] }),
    getThemes: () => ({ diagnostics: [], themes: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => 'Keyless native delivery fixture; no model calls.',
    getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => [],
    getAppendSystemPromptSources: () => [],
    extendResources() {},
    async reload() {}
  }
  const { session } = await createAgentSession({
    cwd: root, agentDir, resourceLoader,
    settingsManager: SettingsManager.inMemory({ compaction: { enabled: false } }),
    sessionManager: SessionManager.inMemory(root),
    tools: ['bash', 'write', 'cronus_status', 'cronus_plan', 'cronus_implemented', 'cronus_verify', 'cronus_finalize', 'cronus_knowledge']
  })
  try {
    await session.bindExtensions({ mode: 'print' })
    const runner = session.extensionRunner
    if (!runner) throw new Error('Pi extension runner missing')
    const control = runner.getCommand('cronus')
    if (!control) throw new Error('Pi Cronus human command missing')
    await control.handler(`start ${level}`, runner.createCommandContext())
    let stimulus = 0
    const execute = async (name: string, args: Record<string, unknown> = {}) => {
      const parentId = `workflow-${++stimulus}`
      session.agent.state.messages = [{
      role: 'assistant',
      content: [{ type: 'toolCall', id: parentId, name: 'cronus_status', arguments: {} }],
      api: 'openai-completions', provider: 'keyless-fixture', model: 'keyless-fixture',
      stopReason: 'toolUse', timestamp: Date.now(),
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }
      }]
      const ctx = runner.createToolContext(parentId, new AbortController().signal)
      return ctx.executeTool(name, args)
    }
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const result = await execute(name, args)
      expect(result.isError, nativeText(result.result)).toBe(false)
      const parsed: unknown = JSON.parse(nativeText(result.result))
      if (!isRecord(parsed) || typeof parsed.revision !== 'number') throw new Error('Invalid Cronus result')
      return parsed
    }
    let status = await call('cronus_status')
    const tasteContext = status.taste
    if (taste) expect(tasteContext).toMatchObject({ profileId: 'minimal-change' })
    else expect(tasteContext).toBeUndefined()
    if (!isRecord(status.activation) || !Array.isArray(status.activation.probes)) throw new Error('Native activation work missing')
    for (const probe of status.activation.probes) {
      if (!isRecord(probe) || typeof probe.command !== 'string') throw new Error('Invalid native activation command')
      const result = await execute('bash', { command: probe.command })
      expect(result.isError, nativeText(result.result)).toBe(probe.id === 'activation-guard')
    }
    status = await call('cronus_status')
    if (!isRecord(status.activation) || !isRecord(status.activation.initialInventory)) throw new Error('Native initial inventory missing')
    expect(status.activation.initialInventory.entries).toContainEqual({ status: 'A ', path: 'src/value.ts' })
    expect(status.activation.initialInventory.entries).toContainEqual({ status: '??', path: 'user-notes.txt' })
    expect(status.activation.initialInventory.entries).toContainEqual({ status: '??', path: ' ' })
    const advisoryNotes = 'Prefer a localized diff; mandatory value check remains unchanged.'
    status = await call('cronus_plan', {
      expectedRevision: status.revision,
      content: baseline
        ? '## Workload & Metric\nValue check.\n## Evidence & Hypothesis\nValue is wrong.\n## Change & Verification Plan\nChange value and run check.'
        : 'Change value to 2; verify AC1 with native node test',
      ...(taste ? { advisoryNotes } : {})
    })
    if (taste) {
      if (!isRecord(status.plan) || typeof status.plan.artifact !== 'string') throw new Error('Missing plan')
      expect(JSON.parse(fs.readFileSync(path.join(root, status.plan.artifact), 'utf8'))).toMatchObject({ advisoryNotes })
    }
    await control.handler(`approve ${status.revision}`, runner.createCommandContext())
    if (baseline) {
      status = await call('cronus_status')
      status = await call('cronus_implemented', { expectedRevision: status.revision, baseline: true })
      await call('cronus_verify', { expectedRevision: status.revision })
      const observed = await execute('bash', { command })
      trackShellLog(observed.result)
      expect(observed.isError).toBe(true)
      status = await call('cronus_status')
      expect(status.baseline).toMatchObject({
        checks: [{ output: expect.stringContaining('metric=100ms'), outputTruncated: false, outputUnavailable: false }]
      })
    }
    const written = await execute('write', { path: 'src/value.ts', content: 'export const value: number = 2;' })
    expect(written.isError, nativeText(written.result)).toBe(false)
    status = await call('cronus_status')
    status = await call('cronus_implemented', { expectedRevision: status.revision })
    status = await call('cronus_verify', { expectedRevision: status.revision })
    const denied = await execute('bash', { command: 'rtk proxy node -e "process.exit(0)"' })
    expect(denied.isError).toBe(true)
    const checked = await execute('bash', { command })
    trackShellLog(checked.result)
    expect(checked.isError, nativeText(checked.result)).toBe(false)
    status = await call('cronus_status')
    if (level === 'L2') {
      for (const dimension of ['requirement', 'correctness', 'security']) {
        await control.handler(`review ${dimension} pass ${status.revision} Native fixture review of current inputs`, runner.createCommandContext())
        status = await call('cronus_status')
      }
    }
    const forbidden = await execute('cronus_knowledge', { action: 'accept', content: '{}' })
    expect(forbidden.isError).toBe(true)
    if (!Array.isArray(status.checks) || !isRecord(status.checks[0])) throw new Error('Missing native check')
    const candidate = {
      claim: 'Preserve surrounding whitespace in the canonical worktree path when matching native check cwd.',
      reuseWhen: 'When using native verification in a whitespace-suffixed worktree.',
      reasonToKeep: 'Avoids binding the check to a different directory after trimming its path.',
      evidenceRefs: [status.checks[0].artifact],
      appliesTo: ['src/value.ts']
    }
    const proposal = await execute('cronus_knowledge', {
      action: 'propose', content: JSON.stringify(candidate), expectedRevision: status.revision, operationId: 'pi-knowledge'
    })
    expect(proposal.isError, nativeText(proposal.result)).toBe(false)
    const proposed: unknown = JSON.parse(nativeText(proposal.result))
    if (!isRecord(proposed) || !isRecord(proposed.record) || typeof proposed.record.id !== 'string') {
      throw new Error('Missing knowledge proposal')
    }
    const recordId = proposed.record.id
    const store = new KnowledgeStore(root)
    const premature = store.preview(recordId)
    await expect(control.handler(`knowledge accept ${recordId} ${premature.revision} ${premature.digest}`,
      runner.createCommandContext())).rejects.toThrow()
    status = await call('cronus_status')
    status = await call('cronus_finalize', { expectedRevision: status.revision })
    expect(status.success).toBe(true)
    expect(status.achieved).toBe(level === 'L1' ? 'local_verified' : 'review_completed')
    expect(status.taste).toEqual(tasteContext)
    const late = await execute('cronus_knowledge', { action: 'propose', content: JSON.stringify(candidate) })
    expect(late.isError).toBe(true)
    const preview = store.preview(recordId)
    await control.handler(`knowledge inspect ${recordId}`, runner.createCommandContext())
    await control.handler(`knowledge accept ${recordId} ${preview.revision} ${preview.digest}`, runner.createCommandContext())
    await control.handler(`knowledge open ${status.runId}`, runner.createCommandContext())
    const found = await execute('cronus_knowledge', {
      action: 'lookup', content: '{"query":"whitespace","paths":["src/value.ts"]}'
    })
    expect(found.isError, nativeText(found.result)).toBe(false)
    expect(JSON.parse(nativeText(found.result))).toMatchObject({ outcome: 'found', records: [{ id: recordId }] })
    const accepted = store.preview(recordId)
    await control.handler(`knowledge deprecate ${recordId} ${accepted.revision} ${accepted.digest}`, runner.createCommandContext())
    const excluded = await execute('cronus_knowledge', {
      action: 'lookup', content: '{"query":"whitespace","paths":["src/value.ts"]}'
    })
    expect(JSON.parse(nativeText(excluded.result))).toMatchObject({ records: [] })
    await control.handler('knowledge close', runner.createCommandContext())
    expect(fs.readFileSync(path.join(root, 'user-notes.txt'), 'utf8')).toBe('Pre-existing user notes')
    expect(fs.readFileSync(path.join(root, ' '), 'utf8')).toBe('Pre-existing whitespace-named file')
  } finally {
    session.dispose()
  }
})

it('drains remaining Pi sessions on session_shutdown even when one session has pending checks', async () => {
  const { default: cronusPi } = await import('../src/index.js')
  const makeWorkspace = (label: string) => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `cronus-pi-${label}-`)))
    roots.push(dir)
    fs.mkdirSync(path.join(dir, '.git'))
    fs.mkdirSync(path.join(dir, 'src'))
    fs.writeFileSync(path.join(dir, 'SPEC.md'), 'AC1')
    fs.writeFileSync(path.join(dir, 'package.json'), '{}')
    fs.writeFileSync(path.join(dir, 'cronus.native.json'), JSON.stringify({
      requirements: 'SPEC.md', scope: ['src'], checkInputs: ['package.json'],
      checks: [{ id: 'test', description: 'AC1', command: 'rtk proxy node --test' }],
      criteria: [{ id: 'AC1', description: 'AC1', checkIds: ['test'] }]
    }))
    return dir
  }
  const root1 = makeWorkspace('pending')
  const root2 = makeWorkspace('idle')
  const handlers = new Map<string, (...args: any[]) => any>()
  const tools = new Map<string, any>()
  let cronusCmd: any
  cronusPi({
    on: (name: string, fn: any) => handlers.set(name, fn),
    registerTool: (def: any) => tools.set(def.name, def),
    registerCommand: (_name: string, def: any) => { cronusCmd = def },
    sendMessage: () => {}
  } as any)
  const ctx1 = { cwd: root1, sessionManager: { getSessionId: () => 's1' } }
  const ctx2 = { cwd: root2, sessionManager: { getSessionId: () => 's2' } }
  await cronusCmd.handler('start L1', ctx1)
  await cronusCmd.handler('start L1', ctx2)
  const status1 = (await tools.get('cronus_status').execute('call-1', {}, undefined, undefined, ctx1)).details
  const guardProbe = status1.activation.probes[0]
  // Claim guard probe on s1 so s1 has pending work at shutdown
  const blocked = handlers.get('tool_call')!({ toolName: 'bash', toolCallId: 'probe-1', input: { command: guardProbe.command } }, ctx1)
  expect(blocked.block).toBe(true)
  expect(blocked.reason).toContain('CRONUS_GUARD_BLOCK')
  expect(() => handlers.get('session_shutdown')!()).toThrow('not settled')
  // s2 must still have been cleanly detached
  const owner2 = JSON.parse(fs.readFileSync(path.join(root2, '.cronus-evidence/control/writer/owner.json'), 'utf8'))
  expect(owner2.released).toBe(true)
})
