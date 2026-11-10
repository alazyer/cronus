import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'

assert.equal(execFileSync('opencode', ['--version'], { encoding: 'utf8' }).trim(), '1.19.3', 'Only the inspected OpenCode pin is certified')
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-opencode-native-')))
const workspace = path.join(root, 'workspace')
const home = path.join(root, 'home')
const repo = process.cwd()
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const command = 'rtk proxy node --test test/value.test.mjs'
const state = () => {
  const owner = JSON.parse(fs.readFileSync(path.join(workspace, '.cronus-evidence/control/writer/owner.json'), 'utf8'))
  return JSON.parse(fs.readFileSync(path.join(owner.evidenceRoot, 'runs', owner.runId, 'state.json'), 'utf8'))
}
const revision = () => state().revision
const steps = [
  () => ['cronus_control', { command: 'start L1' }],
  () => ['cronus_plan', { expectedRevision: revision(), content: 'Set value to 2 with native write; verify AC1 through native bash' }],
  () => ['cronus_control', { command: `approve ${revision()}` }],
  () => ['write', { filePath: path.join(workspace, 'src/value.js'), content: 'export const value = 2;' }],
  () => ['cronus_implemented', { expectedRevision: revision() }],
  () => ['cronus_verify', { expectedRevision: revision() }],
  () => ['bash', { command: 'rtk proxy node -e "require(\'fs\').writeFileSync(\'unauthorized.txt\',\'bad\')"', description: 'Must be denied' }],
  () => ['bash', { command, workdir: workspace, description: 'Verify AC1' }],
  () => ['cronus_status', {}],
  () => ['cronus_finalize', { expectedRevision: revision() }]
]
let step = 0
let requests = 0
const provider = http.createServer(async (req, res) => {
  let raw = ''
  for await (const chunk of req) raw += chunk
  const body = JSON.parse(raw)
  requests++
  const main = Array.isArray(body.tools) && body.tools.some(tool => tool.function?.name === 'cronus_control')
  const next = main ? steps[step++]?.() : undefined
  const message = next
    ? { role: 'assistant', content: null, tool_calls: [{ id: `native-${step}`, type: 'function', function: { name: next[0], arguments: JSON.stringify(next[1]) } }] }
    : { role: 'assistant', content: main ? 'Native fixture finished.' : 'Cronus fixture' }
  const base = { id: `fixture-${requests}`, created: Math.floor(Date.now() / 1000), model: 'probe' }
  if (body.stream) {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const calls = message.tool_calls?.map((call, index) => ({ index, ...call }))
    const delta = calls ? { role: 'assistant', tool_calls: calls } : message
    res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`)
    res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: next ? 'tool_calls' : 'stop' }] })}\n\n`)
    res.end('data: [DONE]\n\n')
  } else {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ...base, object: 'chat.completion', choices: [{ index: 0, message, finish_reason: next ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } }))
  }
})
let child
let logs = ''
try {
  for (const dir of ['src', 'test', '.opencode/plugins']) fs.mkdirSync(path.join(workspace, dir), { recursive: true })
  execFileSync('rtk', ['proxy', 'git', 'init', '--quiet'], { cwd: workspace })
  fs.writeFileSync(path.join(workspace, 'package.json'), '{"type":"module"}')
  fs.writeFileSync(path.join(workspace, 'SPEC.md'), 'AC1: exported value is 2')
  fs.writeFileSync(path.join(workspace, 'src/value.js'), 'export const value = 1;')
  fs.writeFileSync(path.join(workspace, 'test/value.test.mjs'),
    "import assert from 'node:assert/strict'; import {value} from '../src/value.js'; assert.equal(value,2);")
  fs.writeFileSync(path.join(workspace, 'cronus.native.json'), JSON.stringify({
    requirements: 'SPEC.md', scope: ['src', 'test', 'package.json'], checkInputs: ['test', 'package.json'],
    checks: [{ id: 'value', description: 'AC1 value equals 2', command }],
    criteria: [{ id: 'AC1', description: 'Value equals 2', checkIds: ['value'] }]
  }))
  fs.copyFileSync(path.join(repo, 'packages/cronus-opencode/dist/index.js'), path.join(workspace, '.opencode/plugins/cronus.js'))
  for (const dir of [path.join(home, 'config/opencode'), path.join(home, 'config-only'), path.join(workspace, '.opencode')]) {
    fs.mkdirSync(dir, { recursive: true })
    const bootstrap = path.join(repo, '.task-journal/native-plugins/probes')
    for (const file of ['package.json', 'package-lock.json']) fs.copyFileSync(path.join(bootstrap, file), path.join(dir, file))
    fs.symlinkSync(path.join(bootstrap, 'node_modules'), path.join(dir, 'node_modules'), 'dir')
  }
  provider.listen(0, '127.0.0.1')
  await once(provider, 'listening')
  const config = {
    provider: {
      contract: {
        npm: '@ai-sdk/openai-compatible', name: 'Local keyless fixture',
        options: { baseURL: `http://127.0.0.1:${provider.address().port}/v1` },
        models: { probe: { name: 'Probe', limit: { context: 16384, output: 512 } } }
      }
    },
    model: 'contract/probe', small_model: 'contract/probe',
    permission: { bash: 'allow', edit: 'allow' }, share: 'disabled'
  }
  child = spawn('opencode', ['--print-logs', '--log-level', 'DEBUG', 'serve', '--hostname', '127.0.0.1', '--port', '0'], {
    cwd: workspace, stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      PATH: process.env.PATH, HOME: home, TMPDIR: home,
      XDG_CONFIG_HOME: path.join(home, 'config'), XDG_DATA_HOME: path.join(home, 'data'),
      XDG_CACHE_HOME: path.join(home, 'cache'), XDG_STATE_HOME: path.join(home, 'state'),
      OPENCODE_CONFIG_DIR: path.join(home, 'config-only'), OPENCODE_CONFIG_CONTENT: JSON.stringify(config),
      OPENCODE_DISABLE_DEFAULT_PLUGINS: 'true', OPENCODE_DISABLE_AUTOUPDATE: 'true',
      OPENCODE_DISABLE_MODELS_FETCH: 'true', OPENCODE_DISABLE_EXTERNAL_SKILLS: 'true',
      OPENCODE_EXPERIMENTAL_DISABLE_FILEWATCHER: 'true'
    }
  })
  child.stdout.on('data', data => { logs += data })
  child.stderr.on('data', data => { logs += data })
  let url
  for (let i = 0; i < 300 && child.exitCode === null; i++) {
    url = /http:\/\/127\.0\.0\.1:\d+/.exec(logs)?.[0]
    if (url) break
    await delay(100)
  }
  assert.ok(url, logs)
  const api = async (endpoint, body) => {
    let response
    try {
      response = await fetch(url + endpoint, {
        ...(body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(60000)
      })
    } catch (error) {
      throw new Error(`${endpoint} failed; provider requests=${requests}, step=${step}\n${logs}`, { cause: error })
    }
    const text = await response.text()
    assert.ok(response.ok, `${endpoint}: ${response.status} ${text}\n${logs}`)
    return text ? JSON.parse(text) : undefined
  }
  await api('/global/health')
  const ids = await api('/experimental/tool/ids')
  assert.ok(ids.includes('cronus_control') && ids.includes('cronus_finalize'), JSON.stringify(ids))
  const session = await api('/session', { title: 'Keyless native Cronus flow' })
  let finished = false
  let approvals = 0
  const approve = async () => {
    while (!finished) {
      for (const request of await api('/permission')) {
        assert.equal(request.permission, 'cronus_control', JSON.stringify(request))
        await api(`/permission/${request.id}/reply`, { reply: 'once' })
        approvals++
      }
      await delay(50)
    }
  }
  const human = approve()
  try {
    await api(`/session/${session.id}/message`, { parts: [{ type: 'text', text: 'Exercise the scripted native delivery fixture.' }] })
  } finally {
    finished = true
    await human
  }
  assert.equal(approvals, 2, logs)
  assert.equal(step, steps.length + 1, logs)
  assert.equal(state().outcome, 'completed', JSON.stringify(state()))
  assert.ok(state().checks.every(check => check.status === 'passed'))
  assert.equal(fs.readFileSync(path.join(workspace, 'src/value.js'), 'utf8'), 'export const value = 2;')
  assert.equal(fs.existsSync(path.join(workspace, 'unauthorized.txt')), false)
  console.log(`OpenCode1.19.3 emitted-plugin autodiscovery and native L1 flow passed: ${approvals} manual-once native receipts, scoped native write, denied shell, real bash check and durable completion. ${requests} localhost scripted-provider requests; no remote model calls.`)
} finally {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM')
    await once(child, 'exit')
  }
  if (provider.listening) await new Promise(resolve => provider.close(resolve))
  fs.rmSync(root, { recursive: true, force: true })
}
