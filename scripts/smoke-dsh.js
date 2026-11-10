import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const source = process.env.DSH_PROBE_SOURCE
if (!source) throw new Error('DSH_PROBE_SOURCE must point to the inspected rc.5 source checkout; no host is silently substituted')
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-dsh-native-')))
const repo = process.cwd()
const requireDsh = createRequire(path.join(source, 'packages/core/tools/package.json'))
const { Context } = await import(pathToFileURL(requireDsh.resolve('@deepseek-ai/cordis')).href)
const ctx = new Context()
const fibers = []
const use = async (relative, config) => {
  const module = await import(pathToFileURL(path.join(source, relative)).href)
  const fiber = ctx.plugin(module.default ?? module, config)
  fibers.push(fiber)
  await fiber
}

try {
  for (const dir of ['.git', 'src', 'test', 'spill']) fs.mkdirSync(path.join(root, dir))
  fs.writeFileSync(path.join(root, 'package.json'), '{"type":"module"}')
  fs.writeFileSync(path.join(root, 'SPEC.md'), 'AC1: exported value is 2')
  fs.writeFileSync(path.join(root, 'src/value.js'), 'export const value = 1;')
  fs.writeFileSync(path.join(root, 'test/value.test.mjs'),
    "import assert from 'node:assert/strict'; import {value} from '../src/value.js'; assert.equal(value,2);")
  const command = 'rtk proxy node --test test/value.test.mjs'
  fs.writeFileSync(path.join(root, 'cronus.native.json'), JSON.stringify({
    requirements: 'SPEC.md', scope: ['src', 'test', 'package.json'], checkInputs: ['test', 'package.json'],
    checks: [{ id: 'value', description: 'AC1 exported value', command }],
    criteria: [{ id: 'AC1', description: 'Exported value is 2', checkIds: ['value'] }]
  }))
  await use('packages/core/system-prompt/lib/index.js')
  await use('packages/core/tools/lib/index.js', { mode: 'both' })
  await use('packages/interaction/commands/lib/index.js')
  await use('packages/subprocess/subprocess-local/lib/index.js')
  ctx.subprocess.internals = { spillDir: path.join(root, 'spill') }
  await use('packages/shell/bash-local/lib/index.js', { cwd: root, graceMs: 100 })
  await use('packages/shell/shell-env/lib/index.js', { dshHome: path.join(root, 'home') })
  await use('packages/shell/tool-bash/lib/index.js', { enableRunInBackground: false })
  const adapter = await import(pathToFileURL(path.join(repo, 'packages/cronus-dsh/dist/index.js')).href)
  const fiber = ctx.plugin(adapter)
  fibers.push(fiber)
  await fiber
  const agent = {
    session: { header: { id: 'keyless-cronus-fixture', cwd: root }, append() {} }
  }
  const signal = new AbortController().signal
  const human = async raw => {
    const outcome = await ctx.commands.execute(agent, `/cronus ${raw}`, signal)
    assert.equal(outcome.result.kind, 'success', JSON.stringify(outcome.result))
    return JSON.parse(outcome.result.text)
  }
  let sequence = 0
  const dispatch = (name, args, nativeAgent = agent) => ctx.tools.execute({
    callId: `fixture-${++sequence}`, name, arguments: args, agent: nativeAgent, signal
  })
  const tool = async (name, args = {}) => {
    const result = await dispatch(name, args)
    assert.equal(result.isError, false, JSON.stringify(result))
    return JSON.parse(result.value)
  }
  let state = await human('start L1')
  state = await tool('cronus_plan', { expectedRevision: state.revision, content: 'Set value to 2; verify AC1 through native bash' })
  state = await human(`approve ${state.revision}`)
  ctx.tools.register({
    name: 'write_file', description: 'Fixture native writer',
    parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'], additionalProperties: false },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute(args) {
      fs.writeFileSync(path.resolve(root, args.path), args.content)
      return 'written'
    }
  })
  const written = await dispatch('write_file', { path: 'src/value.js', content: 'export const value = 2;' })
  assert.equal(written.isError, false, JSON.stringify(written))
  state = await tool('cronus_status')
  state = await tool('cronus_implemented', { expectedRevision: state.revision })
  await tool('cronus_verify', { expectedRevision: state.revision })
  const denied = await dispatch('bash', {
    command: 'rtk proxy node -e "process.exit(0)"', description: 'Must be denied', workdir: root
  })
  assert.equal(denied.isError, true)
  const checked = await dispatch('bash', { command, description: 'Verify AC1', workdir: root, run_in_background: false })
  assert.equal(checked.isError, false, JSON.stringify(checked))
  assert.equal(checked.value.exitCode, 0)
  state = await tool('cronus_status')
  state = await tool('cronus_finalize', { expectedRevision: state.revision })
  assert.equal(state.success, true)
  assert.equal(state.achieved, 'local_verified')
  console.log('DSH rc.5 native runtime smoke passed: canonical plugin load, human commands, guarded file write, real bash check and L1 evidence. No model calls.')
} finally {
  for (const fiber of fibers.reverse()) await fiber.dispose()
  fs.rmSync(root, { recursive: true, force: true })
}
