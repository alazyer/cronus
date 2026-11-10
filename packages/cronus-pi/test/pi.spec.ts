import { afterEach, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  createAgentSession, discoverAndLoadExtensions, SessionManager, SettingsManager
} from '@earendil-works/pi-coding-agent'
import { isRecord, nativeText } from '@cronus/core/native'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

it('loads the emitted self-contained extension through the pinned Pi autodiscovery loader', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-pi-loader-')))
  roots.push(root)
  const extensions = path.join(root, '.pi/extensions')
  const agentDir = path.join(root, 'isolated-agent')
  fs.mkdirSync(extensions, { recursive: true })
  fs.mkdirSync(agentDir)
  fs.copyFileSync(new URL('../dist/index.js', import.meta.url), path.join(extensions, 'cronus.js'))
  fs.writeFileSync(path.join(root, 'package.json'), '{"type":"module"}')
  const loaded = await discoverAndLoadExtensions([], root, agentDir)
  expect(loaded.errors).toEqual([])
  expect(loaded.extensions).toHaveLength(1)
  const extension = loaded.extensions[0]!
  expect([...extension.tools.keys()].sort()).toEqual([
    'cronus_cancel', 'cronus_finalize', 'cronus_implemented', 'cronus_plan', 'cronus_status', 'cronus_verify'
  ])
  expect(extension.commands.has('cronus')).toBe(true)
})

it('runs a local delivery through actual Pi native tools and terminal check events without a model call', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-pi-flow-')))
  roots.push(root)
  const agentDir = path.join(root, 'isolated-agent')
  const extensionDir = path.join(root, '.pi/extensions')
  for (const dir of ['.git', 'src', 'test', 'isolated-agent', '.pi/extensions']) {
    fs.mkdirSync(path.join(root, dir), { recursive: true })
  }
  fs.copyFileSync(new URL('../dist/index.js', import.meta.url), path.join(extensionDir, 'cronus.js'))
  fs.writeFileSync(path.join(root, 'package.json'), '{"type":"module"}')
  fs.writeFileSync(path.join(root, 'SPEC.md'), 'AC1: exported value is 2')
  fs.writeFileSync(path.join(root, 'src/value.js'), 'export const value = 1;')
  fs.writeFileSync(path.join(root, 'test/value.test.mjs'),
    "import assert from 'node:assert/strict'; import { value } from '../src/value.js'; assert.equal(value, 2);")
  const command = 'rtk proxy node --test test/value.test.mjs'
  fs.writeFileSync(path.join(root, 'cronus.native.json'), JSON.stringify({
    requirements: 'SPEC.md', scope: ['src', 'test', 'package.json'], checkInputs: ['test', 'package.json'],
    checks: [{ id: 'value', description: 'AC1 value equals 2', command }],
    criteria: [{ id: 'AC1', description: 'Value equals 2', checkIds: ['value'] }]
  }))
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
    tools: ['bash', 'write', 'cronus_status', 'cronus_plan', 'cronus_implemented', 'cronus_verify', 'cronus_finalize']
  })
  try {
    await session.bindExtensions({ mode: 'print' })
    const runner = session.extensionRunner
    if (!runner) throw new Error('Pi extension runner missing')
    const control = runner.getCommand('cronus')
    if (!control) throw new Error('Pi Cronus human command missing')
    await control.handler('start L1', runner.createCommandContext())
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
    status = await call('cronus_plan', { expectedRevision: status.revision, content: 'Change value to 2; verify AC1 with native node test' })
    await control.handler(`approve ${status.revision}`, runner.createCommandContext())
    const written = await execute('write', { path: 'src/value.js', content: 'export const value = 2;' })
    expect(written.isError, nativeText(written.result)).toBe(false)
    status = await call('cronus_status')
    status = await call('cronus_implemented', { expectedRevision: status.revision })
    status = await call('cronus_verify', { expectedRevision: status.revision })
    const denied = await execute('bash', { command: 'rtk proxy node -e "process.exit(0)"' })
    expect(denied.isError).toBe(true)
    const checked = await execute('bash', { command })
    expect(checked.isError, nativeText(checked.result)).toBe(false)
    status = await call('cronus_status')
    status = await call('cronus_finalize', { expectedRevision: status.revision })
    expect(status.success).toBe(true)
    expect(status.achieved).toBe('local_verified')
  } finally {
    session.dispose()
  }
})
