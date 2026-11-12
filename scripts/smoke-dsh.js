import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'

const source = process.env.DSH_PROBE_SOURCE
if (!source) throw new Error('DSH_PROBE_SOURCE must point to the inspected rc.5 source checkout; no host is silently substituted')
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-dsh-native-')))
const repo = process.cwd()
const level = process.argv.includes('--l2') ? 'L2' : 'L1'
const knowledge = process.argv.includes('--knowledge')
let ctx

try {
  for (const dir of ['.git', 'src', 'test', 'spill']) fs.mkdirSync(path.join(root, dir))
  execFileSync('rtk', ['proxy', 'git', 'init', '--quiet', '--template='], { cwd: root })
  fs.writeFileSync(path.join(root, 'package.json'), '{"type":"module"}')
  fs.writeFileSync(path.join(root, 'SPEC.md'), 'AC1: exported value is 2')
  fs.writeFileSync(path.join(root, 'src/value.ts'), 'export const value: number = 1;')
  execFileSync('rtk', ['proxy', 'git', 'add', 'src/value.ts'], { cwd: root })
  fs.writeFileSync(path.join(root, 'user-notes.txt'), 'Pre-existing user notes')
  fs.writeFileSync(path.join(root, 'test/value.test.mjs'),
    "import assert from 'node:assert/strict'; import {value} from '../src/value.ts'; assert.equal(value,2);")
  const command = 'rtk proxy node --test test/value.test.mjs'
  fs.writeFileSync(path.join(root, 'cronus.native.json'), JSON.stringify({
    requirements: 'SPEC.md', scope: ['src', 'test', 'package.json'], checkInputs: ['test', 'package.json'],
    checks: [{ id: 'value', description: 'AC1 exported value', command }],
    criteria: [{ id: 'AC1', description: 'Exported value is 2', checkIds: ['value'] }],
    ...(knowledge ? { knowledge: { mode: 'suggest' } } : {})
  }))
  const home = path.join(root, 'home')
  const profileDir = path.join(home, 'profiles/fixture')
  fs.mkdirSync(profileDir, { recursive: true })
  fs.writeFileSync(path.join(profileDir, 'package.json'), '{"dsh":{"profile":{"bundles":[]}}}')
  const { nativePluginCommand } = await import(pathToFileURL(path.join(repo, 'packages/cronus-core/dist/plugin-command.js')).href)
  const installArgs = ['dsh', '--profile', 'fixture', '--config-dir', home]
  const context = { cwd: root, assetDirectories: [path.join(repo, 'dist/plugins')] }
  const installed = nativePluginCommand(['install', ...installArgs, '--apply'], context)
  const { boot, loadProfile, composeEntries } = await import(pathToFileURL(path.join(source, 'packages/boot/app-boot/lib/index.js')).href)
  const profile = loadProfile('cronus-native-smoke', 'fixture', path.join(source, 'apps/cli/package.json'), home)
  const providers = [
    ['system-prompt', 'packages/core/system-prompt/lib/index.js'],
    ['tools', 'packages/core/tools/lib/index.js', { mode: 'both' }],
    ['commands', 'packages/interaction/commands/lib/index.js'],
    ['subprocess', 'packages/subprocess/subprocess-local/lib/index.js'],
    ['bash-local', 'packages/shell/bash-local/lib/index.js', { cwd: root, graceMs: 100 }],
    ['shell-env', 'packages/shell/shell-env/lib/index.js', { dshHome: home }],
    ['tool-bash', 'packages/shell/tool-bash/lib/index.js', { enableRunInBackground: false }]
  ].map(([id, name, config]) => ({ id, name: path.join(source, name), ...(config ? { config } : {}) }))
  const layers = [...profile.layers.map(layer => layer.patches), [{ insert: providers }], profile.patches]
  assert.ok(composeEntries(layers).some(entry => entry.name === installed.files[0]))
  const rootConfig = path.join(profileDir, 'cordis.yml')
  fs.writeFileSync(rootConfig, '[]\n')
  ctx = await boot('cronus-native-smoke', rootConfig, layers.flat())
  ctx.subprocess.internals = { spillDir: path.join(root, 'spill') }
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
  let state = await human(`start ${level}`)
  state = await tool('cronus_status')
  for (const probe of state.activation.probes) {
    const result = await dispatch('bash', {
      command: probe.command, description: 'Native Cronus activation probe', workdir: root, run_in_background: false
    })
    assert.equal(result.isError, probe.id === 'activation-guard', JSON.stringify(result))
  }
  state = await tool('cronus_status')
  assert.equal(state.stage, 'plan', JSON.stringify(state))
  assert.ok(state.activation.capabilities.every(capability => capability.status === 'observed'))
  assert.ok(state.activation.initialInventory.entries.some(entry => entry.path === 'src/value.ts' && entry.status === 'A '))
  assert.ok(state.activation.initialInventory.entries.some(entry => entry.path === 'user-notes.txt' && entry.status === '??'))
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
  const written = await dispatch('write_file', { path: 'src/value.ts', content: 'export const value: number = 2;' })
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
  if (level === 'L2') {
    for (const dimension of ['requirement', 'correctness', 'security']) {
      state = await human(`review ${dimension} pass ${state.revision} Native fixture review of current inputs`)
    }
  }
  let store
  let recordId
  const candidate = {
    claim: 'A foreground DSH result needs numeric zero exit; successful transport alone is insufficient.',
    reuseWhen: 'When diagnosing native DSH check output.',
    reasonToKeep: 'Avoids crediting failed or background checks as delivery proof.',
    evidenceRefs: [state.checks[0].artifact],
    appliesTo: ['src/value.ts']
  }
  if (knowledge) {
    const { KnowledgeStore } = await import(pathToFileURL(path.join(repo, 'packages/cronus-core/dist/native.js')).href)
    store = new KnowledgeStore(root)
    const forbidden = await dispatch('cronus_knowledge', { action: 'accept', content: '{}' })
    assert.equal(forbidden.isError, true, JSON.stringify(forbidden))
    const proposed = await tool('cronus_knowledge', {
      action: 'propose', content: JSON.stringify(candidate),
      expectedRevision: state.revision, operationId: 'dsh-native-lesson'
    })
    assert.equal(proposed.outcome, 'proposed', JSON.stringify(proposed))
    recordId = proposed.record.id
    const preview = store.preview(recordId)
    const premature = await ctx.commands.execute(agent,
      `/cronus knowledge accept ${recordId} ${preview.revision} ${preview.digest}`, signal)
    assert.equal(premature.result.kind, 'error', JSON.stringify(premature.result))
    state = await tool('cronus_status')
  }
  state = await tool('cronus_finalize', { expectedRevision: state.revision })
  assert.equal(state.success, true)
  assert.equal(state.achieved, level === 'L1' ? 'local_verified' : 'review_completed')
  assert.equal(fs.readFileSync(path.join(root, 'user-notes.txt'), 'utf8'), 'Pre-existing user notes')
  if (knowledge) {
    const late = await dispatch('cronus_knowledge', { action: 'propose', content: JSON.stringify(candidate) })
    assert.equal(late.isError, true, JSON.stringify(late))
    const preview = store.preview(recordId)
    assert.equal((await human(`knowledge accept ${recordId} ${preview.revision} ${preview.digest}`)).outcome, 'accepted')
    await human(`knowledge open ${state.runId}`)
    const input = { action: 'lookup', content: '{"query":"foreground","paths":["src/value.ts"]}' }
    const found = await tool('cronus_knowledge', input)
    assert.deepEqual(found.records.map(record => record.id), [recordId])
    const accepted = store.preview(recordId)
    await human(`knowledge deprecate ${recordId} ${accepted.revision} ${accepted.digest}`)
    assert.deepEqual((await tool('cronus_knowledge', input)).records, [])
    await human('knowledge close')
    assert.equal((await tool('cronus_status')).success, true)
  } else {
    assert.equal(fs.existsSync(path.join(root, '.cronus-evidence/knowledge')), false)
  }
  await ctx.fiber.dispose()
  ctx = undefined
  nativePluginCommand(['uninstall', ...installArgs, '--apply'], context)
  assert.ok(installed.files.every(file => !fs.existsSync(file)))
  console.log(`DSH rc.5 native profile install/load/uninstall ${level}${knowledge ? ' knowledge' : ''} smoke passed: native YAML/profile composition and Loader, human commands, guarded file write, real bash check and ${state.achieved} evidence. Minimal agent fixture; no model calls.`)
} finally {
  if (ctx) await ctx.fiber.dispose()
  fs.rmSync(root, { recursive: true, force: true })
}
