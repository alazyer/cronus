import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { pathToFileURL } from 'node:url'

assert.equal(execFileSync('opencode', ['--version'], { encoding: 'utf8' }).trim(), 'opencode v2.5.1')
const repo = process.cwd()
const legacy = process.argv.includes('--legacy-contract')
const autodiscovery = process.argv.includes('--autodiscovery')
assert.ok(!(legacy && autodiscovery), 'Choose one discovery mode')
const root = fs.realpathSync(fs.mkdtempSync(path.join(repo, 'scripts', '.cronus-opencode-v2-')))
const home = path.join(root, 'home')
const workspace = path.join(root, 'workspace')
const configDir = path.join(home, 'config-only')
const eventsPath = path.join(root, 'events.jsonl')
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const events = () => fs.existsSync(eventsPath)
  ? fs.readFileSync(eventsPath, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  : []
let scenario
let requests = 0
let providerError
let advertisedTools = new Set()
const provider = http.createServer(async (req, res) => {
  try {
    assert.equal(req.method, 'POST')
    assert.equal(req.url, '/v1/chat/completions')
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw)
    assert.equal(body.model, 'probe')
    requests++
    if (process.argv.includes('--trace') && scenario?.tool === 'write') {
      console.log('TRACE TOOL', JSON.stringify(body.tools?.find(tool => tool.function?.name === 'write')))
    }
    const main = body.tools?.some(tool => tool.function?.name === scenario?.tool)
    if (main) advertisedTools = new Set(body.tools.map(tool => tool.function?.name).filter(Boolean))
    const next = main && scenario && !scenario.sent
    if (next) scenario.sent = true
    const delta = next
      ? { role: 'assistant', tool_calls: [{ index: 0, id: scenario.id, type: 'function', function: { name: scenario.tool, arguments: JSON.stringify(scenario.args) } }] }
      : { role: 'assistant', content: 'Fixture finished.' }
    const base = { id: `smoke-${requests}`, object: 'chat.completion.chunk', created: 1, model: 'probe' }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`)
    res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: next ? 'tool_calls' : 'stop' }] })}\n\n`)
    res.end('data: [DONE]\n\n')
  } catch (error) {
    providerError = error
    if (!res.headersSent) res.writeHead(500)
    res.end()
  }
})
let child
let logs = ''
let interrupted = false
const owned = new Map()
const processes = () => execFileSync('ps', ['-axo', 'pid=,ppid=,lstart='], { encoding: 'utf8' })
  .trim().split('\n').map(row => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(row)
    return match && { pid: Number(match[1]), parent: Number(match[2]), started: match[3] }
  }).filter(Boolean)
const descendants = (rows, pid) => {
  const found = [pid]
  for (let i = 0; i < found.length; i++) {
    for (const row of rows) {
      if (row.parent === found[i] && !found.includes(row.pid)) found.push(row.pid)
    }
  }
  return found
}
const stopOwned = signal => {
  if (!child?.pid) return
  const rows = processes()
  const rootProcess = rows.find(row => row.pid === child.pid)
  if (rootProcess && (!owned.has(child.pid) || owned.get(child.pid) === rootProcess.started)) {
    for (const pid of descendants(rows, child.pid)) {
      const current = rows.find(row => row.pid === pid)
      if (current && !owned.has(pid)) owned.set(pid, current.started)
    }
  }
  for (const [pid, started] of [...owned].reverse()) {
    if (!rows.some(row => row.pid === pid && row.started === started)) continue
    try { process.kill(pid, signal) } catch (error) { if (error.code !== 'ESRCH') throw error }
  }
}
const shutdown = async () => {
  if (!child?.pid) return
  const living = () => {
    const rows = processes()
    return [...owned].some(([pid, started]) => rows.some(row => row.pid === pid && row.started === started))
  }
  stopOwned('SIGTERM')
  for (let i = 0; i < 50 && living(); i++) await delay(100)
  if (living()) stopOwned('SIGKILL')
  for (let i = 0; i < 50 && living(); i++) await delay(100)
  assert.ok(!living(), 'Owned OpenCode processes did not exit')
  owned.clear()
  child = undefined
}
const terminate = () => {
  interrupted = true
  stopOwned('SIGTERM')
  provider.closeAllConnections()
}
process.once('SIGINT', terminate)
process.once('SIGTERM', terminate)
const deadline = setTimeout(terminate, 180000)
try {
  fs.mkdirSync(workspace, { recursive: true })
  fs.mkdirSync(path.join(configDir, 'plugins'), { recursive: true })
  execFileSync('git', ['init', '--quiet'], { cwd: workspace })
  fs.mkdirSync(path.join(workspace, 'src'))
  fs.mkdirSync(path.join(workspace, 'test'))
  fs.writeFileSync(path.join(workspace, 'package.json'), '{"type":"module"}')
  fs.writeFileSync(path.join(workspace, 'SPEC.md'), 'AC1: exported value is 2')
  fs.writeFileSync(path.join(workspace, 'src/value.ts'), 'export const value: number = 1;')
  fs.writeFileSync(path.join(workspace, 'test/value.test.mjs'),
    "import assert from 'node:assert/strict'; import {value} from '../src/value.ts'; assert.equal(value,2);")
  fs.writeFileSync(path.join(workspace, 'cronus.native.json'), JSON.stringify({
    requirements: 'SPEC.md', scope: ['src', 'test', 'package.json'], checkInputs: ['test', 'package.json'],
    checks: [{ id: 'value', description: 'AC1 value equals 2', command: 'node --test test/value.test.mjs' }],
    criteria: [{ id: 'AC1', description: 'Value equals 2', checkIds: ['value'] }],
    knowledge: { mode: 'suggest' }
  }))
  execFileSync('git', ['add', 'src/value.ts'], { cwd: workspace })
  fs.writeFileSync(path.join(workspace, 'user-notes.txt'), 'Pre-existing user notes')
  let installed
  const projectPlugin = path.join(workspace, '.opencode/plugins/cronus.js')
  if (autodiscovery) {
    const asset = path.join(repo, 'dist/plugins/opencode/index-v2.mjs')
    execFileSync(process.execPath, [
      path.join(repo, 'dist/bin/cronus.mjs'), 'plugin', 'install', 'opencode',
      '--project', workspace, '--host-version', '2.5.1', '--apply'
    ], { cwd: workspace, timeout: 30000, env: {
      PATH: process.env.PATH, HOME: home, TMPDIR: home,
      XDG_CONFIG_HOME: path.join(home, 'config'), XDG_DATA_HOME: path.join(home, 'data'),
      XDG_CACHE_HOME: path.join(home, 'cache'), XDG_STATE_HOME: path.join(home, 'state'),
      NODE_DISABLE_COMPILE_CACHE: '1', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null'
    } })
    assert.deepEqual(fs.readFileSync(projectPlugin), fs.readFileSync(asset))
  } else if (legacy) {
    fs.copyFileSync(path.join(repo, 'packages/cronus-opencode/dist/index.js'), path.join(configDir, 'plugins/cronus.js'))
  } else {
    const pack = JSON.parse(execFileSync('npm', [
      'pack', '--json', '--offline', '--ignore-scripts', '--pack-destination', root,
      path.join(repo, 'packages/cronus-opencode')
    ], { cwd: root, encoding: 'utf8', timeout: 30000, env: {
      PATH: process.env.PATH, HOME: home, TMPDIR: home, npm_config_cache: path.join(home, 'npm-cache'),
      npm_config_update_notifier: 'false'
    } }))
    installed = path.join(root, 'installed', 'package')
    fs.mkdirSync(path.dirname(installed), { recursive: true })
    execFileSync('tar', ['-xzf', path.join(root, pack[0].filename), '-C', path.dirname(installed)])
    const consumer = path.join(root, 'consumer')
    fs.mkdirSync(path.join(consumer, 'node_modules', '@cronus'), { recursive: true })
    fs.symlinkSync(installed, path.join(consumer, 'node_modules', '@cronus', 'opencode'), 'dir')
    execFileSync(process.execPath, ['--input-type=module', '-e',
      "import p from '@cronus/opencode/server'; if(p.id!=='cronus'||typeof p.setup!=='function') process.exit(1)"],
    { cwd: consumer, timeout: 10000, env: { PATH: process.env.PATH, HOME: home, TMPDIR: home } })
  }
  fs.writeFileSync(path.join(configDir, 'plugins/canary.js'), `
import fs from 'node:fs'
export default { id: 'cronus.smoke-canary', async setup(ctx) {
  const log = (type, data) => fs.appendFileSync(${JSON.stringify(eventsPath)}, JSON.stringify({type, data}) + '\\n')
  await ctx.tool.transform(editor => editor.add({
    name:'smoke_canary', description:'Fixture registration', input:{type:'object',properties:{}},
    execute:async () => ({content:'fixture'})
  }))
  fs.writeFileSync(${JSON.stringify(path.join(root, 'tools.json'))}, JSON.stringify((await ctx.tool.list()).map(tool => tool.id)))
  await ctx.tool.hook('execute.before', event => {
    log('before', {tool:event.tool,sessionID:event.sessionID,messageID:event.messageID,id:event.id,input:event.input})
    if (event.input?.command === 'printf guard > guard.txt') throw new Error('fixture guard denied')
  })
  await ctx.tool.hook('execute.after', event => log('after', {
    tool:event.tool,sessionID:event.sessionID,messageID:event.messageID,id:event.id,
    input:event.input,status:event.status,result:event.result,error:event.error
  }))
  await ctx.shell.hook('create.before', event => log('shell', {command:event.command,cwd:event.cwd}))
  await ctx.shell.hook('create.before', event => {
    if (event.command === 'printf before-mutation') {
      event.command = 'printf mutated; pwd'
      event.cwd = ${JSON.stringify(path.join(workspace, 'nested'))}
    }
  })
  await ctx.shell.hook('create.before', async () => {
    if (fs.existsSync(${JSON.stringify(path.join(root, 'hold-shell'))})) {
      fs.unlinkSync(${JSON.stringify(path.join(root, 'hold-shell'))})
      fs.writeFileSync(${JSON.stringify(path.join(root, 'shell-held'))}, 'held')
      await new Promise(resolve => setTimeout(resolve, 2000))
    }
  })
  const controller = new AbortController()
  void (async () => { try { for await (const event of ctx.event.subscribe({signal:controller.signal})) {
    if (event.type === 'permission.asked' || event.type === 'permission.replied'
      || event.type?.startsWith('shell.') || event.type === 'session.tool.failed'
      || event.type === 'session.deleted') log('event', event)
  } } catch {} })()
  return () => controller.abort()
} }
`)
  provider.listen(0, '127.0.0.1')
  await once(provider, 'listening')
  const config = {
    providers: {
      contract: {
        package: '@opencode/ai/providers/openai-compatible', name: 'Local keyless fixture',
        settings: { baseURL: `http://127.0.0.1:${provider.address().port}/v1` },
        models: { probe: { name: 'Probe', capabilities: { tools: true }, limit: { context: 1000000, output: 4096 } } }
      }
    },
    model: 'contract/probe', small_model: 'contract/probe',
    permission: { bash: 'ask', edit: 'deny' }, share: 'disabled',
    ...(installed ? { plugins: [installed] } : {})
  }
  fs.writeFileSync(path.join(configDir, 'opencode.json'), JSON.stringify(config))
  fs.mkdirSync(path.join(workspace, 'nested'))
  const hostArgs = ['--print-logs', '--log-level', 'warn', 'serve', '--hostname', '127.0.0.1', '--port', '0']
  let executable = 'opencode'
  let args = hostArgs
  if (autodiscovery) {
    assert.equal(process.platform, 'darwin', 'Project autodiscovery probe requires macOS sandbox isolation')
    const deny = []
    for (let dir = path.dirname(root); ; dir = path.dirname(dir)) {
      for (const name of ['.opencode', 'opencode.json', 'opencode.jsonc']) {
        deny.push(`(deny file-read* (subpath ${JSON.stringify(path.join(dir, name))}))`)
      }
      if (dir === path.dirname(dir)) break
    }
    executable = '/usr/bin/sandbox-exec'
    args = ['-p', `(version 1) (allow default) ${deny.join(' ')}`, 'opencode', ...hostArgs]
  }
  child = spawn(executable, args, {
    cwd: workspace, stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      PATH: process.env.PATH, HOME: home, TMPDIR: home,
      XDG_CONFIG_HOME: path.join(home, 'config'), XDG_DATA_HOME: path.join(home, 'data'),
      XDG_CACHE_HOME: path.join(home, 'cache'), XDG_STATE_HOME: path.join(home, 'state'),
      OPENCODE_CONFIG_DIR: configDir, ...(!autodiscovery ? { OPENCODE_DISABLE_PROJECT_CONFIG: 'true' } : {}),
      OPENCODE_DISABLE_AUTOUPDATE: 'true', OPENCODE_DISABLE_MODELS_FETCH: 'true',
      OPENCODE_DISABLE_FREE_MODELS: 'true', OPENCODE_DISABLE_FILEWATCHER: 'true',
      HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', ALL_PROXY: 'http://127.0.0.1:1',
      NO_PROXY: '127.0.0.1,localhost'
    }
  })
  const spawned = processes().find(row => row.pid === child.pid)
  if (spawned) owned.set(spawned.pid, spawned.started)
  child.stdout.on('data', data => { logs += data })
  child.stderr.on('data', data => { logs += data })
  for (let i = 0; i < 150 && child.exitCode === null && child.signalCode === null; i++) {
    if (/server listening on http:\/\/127\.0\.0\.1:\d+/.test(logs) && /server password \S+/.test(logs)) break
    await delay(100)
  }
  const url = /server listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(logs)?.[1]
  const password = /server password (\S+)/.exec(logs)?.[1]
  assert.ok(url && password && !interrupted, 'OpenCode server failed to start or timed out')
  const api = async (endpoint, body, method = body === undefined ? 'GET' : 'POST') => {
    let response
    try {
      response = await fetch(url + endpoint, {
        method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        headers: { authorization: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`, 'content-type': 'application/json' },
        signal: AbortSignal.timeout(10000)
      })
    } catch (error) {
      throw new Error(`${method} ${endpoint} failed`, { cause: error })
    }
    const text = await response.text()
    assert.ok(response.ok, `${endpoint}: ${response.status} ${text}`)
    return text ? JSON.parse(text) : undefined
  }
  const configSources = await api('/api/config')
  assert.ok(configSources.every(source => source.path.startsWith(root + path.sep)), 'Host discovered configuration outside isolated root')
  let plugins
  for (let i = 0; i < 100; i++) {
    plugins = (await api('/api/plugin')).data
    if (plugins.some(plugin => plugin.id === 'cronus.smoke-canary' && plugin.state.status === 'active')
      && plugins.some(plugin => legacy
        ? plugin.source?.path === path.join(configDir, 'plugins/cronus.js')
        : plugin.id === 'cronus')) break
    await delay(100)
  }
  const cronus = plugins.find(plugin => legacy
    ? plugin.source?.path === path.join(configDir, 'plugins/cronus.js')
    : plugin.id === 'cronus')
  if (legacy) {
    assert.equal(cronus?.state.status, 'failed', JSON.stringify(cronus))
    assert.match(cronus.state.error, /default definition with an id and an effect or setup function/)
  } else {
    assert.equal(cronus?.id, 'cronus', JSON.stringify(cronus))
    assert.equal(cronus.state.status, 'active', JSON.stringify(cronus))
    assert.equal(cronus.source.type, 'local')
    assert.equal(cronus.source.path, autodiscovery ? projectPlugin : installed)
    if (!autodiscovery) console.log('Packed @cronus/opencode/server imported and loaded by host from local package.')
  }
  const tools = JSON.parse(fs.readFileSync(path.join(root, 'tools.json'), 'utf8'))
  assert.ok(tools.includes('smoke_canary') && tools.includes('shell'))
  if (legacy) assert.ok(!tools.some(tool => tool.startsWith('cronus_')))
  assert.ok((await api('/api/model')).data.some(model => model.providerID === 'contract' && model.id === 'probe'))

  const createSession = async permissions => (await api('/api/session', {
    title: 'Keyless v2 fixture', model: { providerID: 'contract', id: 'probe' }, ...(permissions ? { permissions } : {})
  })).data.id
  let sequence = 0
  const invoke = async (sessionID, tool, args, decision) => {
    scenario = { id: `fixture-${++sequence}`, tool, args, sent: false }
    const previous = new Set((await api(`/api/session/${sessionID}/message`)).data.map(message => message.id))
    const start = events().length
    await api(`/api/session/${sessionID}/prompt`, { text: 'Run the scripted fixture.' })
    let permission
    let messages
    for (let i = 0; i < 150; i++) {
      assert.ok(!interrupted, 'Smoke interrupted or timed out')
      const pending = (await api(`/api/session/${sessionID}/permission`)).data
      if (pending.length) {
        assert.equal(pending.length, 1)
        assert.ok(decision && !permission, `Unexpected permission request: ${JSON.stringify(pending)}`)
        permission = pending[0]
        assert.equal(permission.sessionID, sessionID)
        assert.equal(permission.action, tool === 'cronus_control' ? 'cronus_control' : 'shell')
        assert.equal(permission.source?.id, scenario.id)
        await api(`/api/session/${sessionID}/permission/${permission.id}/reply`, { decision: decision === 'optional-once' ? 'once' : decision })
      }
      messages = (await api(`/api/session/${sessionID}/message`)).data
      if (messages.some(message => !previous.has(message.id) && message.type === 'idle')) break
      await delay(100)
    }
    assert.ok(scenario.sent, `Scripted model never called ${tool}`)
    assert.ok(messages.some(message => !previous.has(message.id) && message.type === 'idle'), `Session did not finish: ${JSON.stringify(messages)}`)
    await delay(200)
    const trace = events().slice(start)
    if (process.argv.includes('--trace')) {
      console.log('TRACE ORDER', tool, args.command, trace.map(item => item.type === 'event' ? item.data.type : item.type).join(', '))
      for (const event of trace.filter(item => item.type === 'event' && (item.data.type.startsWith('shell.') || item.data.type === 'session.tool.failed'))) {
        console.log('TRACE', tool, args.command, JSON.stringify(event.data))
      }
    }
    const before = trace.find(event => event.type === 'before' && event.data.id === scenario.id)
    const after = trace.find(event => event.type === 'after' && event.data.id === scenario.id)
    assert.equal(before?.data.sessionID, sessionID, `${tool} ${JSON.stringify(args)} trace=${JSON.stringify(trace)} messages=${JSON.stringify(messages.filter(message => !previous.has(message.id)))}`)
    assert.deepEqual(before.data.input, args)
    if (permission) {
      const asked = trace.find(event => event.type === 'event' && event.data.type === 'permission.asked' && event.data.data.id === permission.id)
      const replied = trace.find(event => event.type === 'event' && event.data.type === 'permission.replied' && event.data.data.requestID === permission.id)
      assert.equal(asked?.data.data.source.id, scenario.id)
      assert.equal(asked.data.data.source.messageID, before.data.messageID)
      assert.equal(replied?.data.data.sessionID, sessionID)
      assert.equal(replied.data.data.reply, decision === 'optional-once' ? 'once' : decision)
    } else {
      assert.ok(!decision || decision === 'optional-once', 'Expected manual permission request')
      assert.equal(permission, undefined)
      assert.ok(!trace.some(event => event.type === 'event' && event.data.type === 'permission.asked' && event.data.data.source?.id === scenario.id))
    }
    return { trace, before, after, permission }
  }
  const run = (sessionID, command, decision) => invoke(sessionID, 'shell', { command }, decision)

  if (autodiscovery) {
    assert.equal(config.plugins, undefined)
    const id = await createSession()
    const started = await invoke(id, 'cronus_control', { command: 'start L1' }, 'once')
    assert.equal(started.after?.data.status, 'completed', JSON.stringify(started))
    assert.equal(JSON.parse(started.after.data.result.content.find(part => part.type === 'text').text).outcome, 'active')
    const status = await invoke(id, 'cronus_status', {})
    assert.equal(status.after?.data.status, 'completed', JSON.stringify(status))
    for (const name of ['cronus_control', 'cronus_status', 'cronus_plan', 'cronus_finalize', 'cronus_knowledge']) {
      assert.ok(advertisedTools.has(name), `Missing advertised tool: ${name}`)
    }
    if (providerError) throw providerError
    console.log(`CLI-installed project .opencode/plugins/cronus.js autodiscovered; Cronus tools advertised and manual start/status executed. ${requests} localhost requests.`)
  } else {
  const onceSession = await createSession()
  const onceResult = await run(onceSession, 'printf once; exit 7', 'once')
  const shellEvents = (result, sessionID, command, cwd, exit) => {
    const created = result.trace.find(event => event.type === 'event' && event.data.type === 'shell.created'
      && event.data.data.info.metadata?.sessionID === sessionID && event.data.data.info.metadata.callID === result.before.data.id)
    const info = created?.data.data.info
    assert.ok(info, 'Missing correlated shell.created')
    assert.equal(info.command, command)
    assert.equal(fs.realpathSync(info.cwd), fs.realpathSync(cwd))
    assert.equal(info.status, 'running')
    const exited = result.trace.find(event => event.type === 'event' && event.data.type === 'shell.exited' && event.data.data.id === info.id)
    assert.equal(exited?.data.data.status, 'exited')
    assert.equal(exited.data.data.exit, exit)
    assert.ok(result.trace.indexOf(created) < result.trace.indexOf(exited))
  }
  shellEvents(onceResult, onceSession, 'printf once; exit 7', workspace, 7)
  assert.equal(onceResult.after?.data.status, 'completed')
  assert.equal(onceResult.after.data.result.metadata.exit, 7)
  assert.match(JSON.stringify(onceResult.after.data.result.content), /once/)
  const observedShell = onceResult.trace.find(event => event.type === 'shell')
  assert.equal(observedShell?.data.command, 'printf once; exit 7')
  assert.equal(fs.realpathSync(observedShell.data.cwd), fs.realpathSync(workspace))
  assert.equal(observedShell.data.id, undefined)
  await run(onceSession, 'printf once; exit 7', 'once')

  const alwaysSession = await createSession()
  await run(alwaysSession, 'printf permanent', 'always')
  const saved = await run(alwaysSession, 'printf permanent')
  assert.equal(saved.after?.data.result.metadata.exit, 0)
  shellEvents(saved, alwaysSession, 'printf permanent', workspace, 0)
  const autoSession = await createSession([{ action: 'shell', resource: '*', effect: 'allow' }])
  const automatic = await run(autoSession, 'printf automatic')
  assert.equal(automatic.after?.data.result.metadata.exit, 0)
  const mutated = await run(autoSession, 'printf before-mutation')
  shellEvents(mutated, autoSession, 'printf mutated; pwd', path.join(workspace, 'nested'), 0)
  assert.match(mutated.after.data.result.output.output, /mutated/)
  assert.ok(mutated.after.data.result.output.output.includes(path.join(workspace, 'nested')))
  for (let i = 0; i < 5; i++) {
    const fast = await run(autoSession, 'true')
    shellEvents(fast, autoSession, 'true', workspace, 0)
  }
  const rejectSession = await createSession()
  const rejected = await run(rejectSession, 'echo denied > denied.txt', 'reject')
  const failure = (result, sessionID, type, message) => {
    const event = result.trace.find(item => item.type === 'event' && item.data.type === 'session.tool.failed'
      && item.data.data.sessionID === sessionID && item.data.data.id === result.before.data.id)
    assert.equal(event?.data.data.assistantMessageID, result.before.data.messageID)
    assert.equal(event.data.data.error.type, type)
    assert.equal(event.data.data.error.message, message)
    assert.equal(event.data.data.executed, false)
  }
  failure(rejected, rejectSession, 'aborted', 'The user declined this tool call')
  assert.equal(fs.existsSync(path.join(workspace, 'denied.txt')), false)
  const guardSession = await createSession()
  const guard = await run(guardSession, 'printf guard > guard.txt')
  assert.equal(guard.after, undefined)
  failure(guard, guardSession, 'unknown', 'fixture guard denied')
  assert.equal(fs.existsSync(path.join(workspace, 'guard.txt')), false)
  assert.ok(!guard.trace.some(event => event.type === 'shell'))
  if (providerError) throw providerError
  assert.ok(requests > 0)
  console.log(`V2 host fixture: plugin discovery, canary registration, manual once/always/reject, saved/automatic allow, guard, shell exit 7/0 and lifecycle correlation verified; ${requests} localhost requests.`)
  if (legacy) {
    console.log('BLOCKED: bundled Cronus v1 entrypoint rejected by OpenCode 2.5.1; no Cronus registrations or L1/L2.')
    process.exitCode = 2
  } else {
    const owner = () => JSON.parse(fs.readFileSync(path.join(workspace, '.cronus-evidence/control/writer/owner.json'), 'utf8'))
    const state = () => {
      const current = owner()
      return JSON.parse(fs.readFileSync(path.join(current.evidenceRoot, 'runs', current.runId, 'state.json'), 'utf8'))
    }
    const control = (sessionID, command, decision = 'once') =>
      invoke(sessionID, 'cronus_control', { command }, decision)
    const output = result => {
      assert.equal(result.after?.data.status, 'completed', JSON.stringify(result))
      return JSON.parse(result.after.data.result.content.find(part => part.type === 'text').text)
    }
    const { KnowledgeStore } = await import(pathToFileURL(path.join(repo, 'packages/cronus-core/dist/native.js')).href)
    const knowledgePreview = id => new KnowledgeStore(workspace).preview(id)
    const evidence = path.join(workspace, '.cronus-evidence')
    for (const decision of ['reject', 'always']) {
      const id = await createSession()
      const denied = await control(id, 'start L1', decision)
      assert.equal(denied.permission.metadata.command, 'start L1')
      assert.equal(typeof denied.permission.metadata.cronusNonce, 'string')
      if (decision === 'always') assert.equal(denied.after?.data.status, 'error')
      assert.equal(fs.existsSync(evidence), false, `${decision} must not start a Cronus run`)
    }
    const autoControl = await createSession([{ action: 'cronus_control', resource: '*', effect: 'allow' }])
    await control(autoControl, 'start L1', 'reject')
    assert.equal(fs.existsSync(evidence), false, 'Automatic permission must not start a Cronus run')
    for (const level of ['L1', 'L2']) {
      fs.writeFileSync(path.join(workspace, 'src/value.ts'), 'export const value: number = 1;')
      const id = await createSession([
        { action: 'shell', resource: '*', effect: 'allow' },
        { action: 'edit', resource: '*', effect: 'allow' }
      ])
      const start = await control(id, `start ${level}`)
      assert.equal(start.permission.metadata.command, `start ${level}`)
      assert.equal(typeof start.permission.metadata.cronusNonce, 'string')
      assert.equal(output(start).outcome, 'active')
      assert.equal(state().sessionId, id)
      await invoke(id, 'cronus_status', {})
      const probes = state().activation.probes
      const nativeGuard = await run(id, probes[0].command)
      assert.ok(nativeGuard.trace.some(event => event.type === 'event' && event.data.type === 'session.tool.failed'
        && event.data.data.id === nativeGuard.before.data.id && event.data.data.sessionID === id))
      const inventory = await run(id, probes[1].command)
      shellEvents(inventory, id, probes[1].command, workspace, 0)
      assert.equal(inventory.after?.data.result.metadata.exit, 0)
      assert.equal(state().activation.probes[0].status, 'passed', JSON.stringify(state().activation))
      assert.ok(state().activation.initialInventory, JSON.stringify(state().activation))
      assert.ok(state().activation.initialInventory.entries.some(entry => entry.path === 'src/value.ts' && entry.status === 'A '))
      assert.ok(state().activation.initialInventory.entries.some(entry => entry.path === 'user-notes.txt' && entry.status === '??'))
      await invoke(id, 'cronus_plan', { expectedRevision: state().revision, content: 'Set value to 2 with native write; verify AC1 through native shell' })
      await control(id, `approve ${state().revision}`)
      const written = await invoke(id, 'write', { path: path.join(workspace, 'src/value.ts'), content: 'export const value: number = 2;' })
      assert.equal(written.after?.data.status, 'completed', JSON.stringify(written))
      assert.equal(fs.readFileSync(path.join(workspace, 'src/value.ts'), 'utf8'), 'export const value: number = 2;')
      await invoke(id, 'cronus_implemented', { expectedRevision: state().revision })
      await invoke(id, 'cronus_verify', { expectedRevision: state().revision })
      const blocked = await run(id, 'node -e "require(\'fs\').writeFileSync(\'unauthorized.txt\',\'bad\')"')
      assert.ok(blocked.trace.some(event => event.type === 'event' && event.data.type === 'session.tool.failed'
        && event.data.data.id === blocked.before.data.id && event.data.data.sessionID === id))
      assert.equal(fs.existsSync(path.join(workspace, 'unauthorized.txt')), false)
      const checkCommand = 'node --test test/value.test.mjs'
      const check = await run(id, checkCommand)
      shellEvents(check, id, checkCommand, workspace, 0)
      assert.equal(check.after?.data.result.metadata.exit, 0)
      let knowledgeId
      if (level === 'L1') {
        const proposal = output(await invoke(id, 'cronus_knowledge', {
          action: 'propose', expectedRevision: state().revision, operationId: 'v2-native-lesson',
          content: JSON.stringify({
            claim: 'Bind native checks to resolved shell cwd and command.',
            reuseWhen: 'When diagnosing native checks.',
            reasonToKeep: 'Avoid crediting a result from another worktree.',
            evidenceRefs: [state().checks[0].artifact], appliesTo: ['src/value.ts']
          })
        }))
        assert.equal(proposal.outcome, 'proposed')
        assert.equal(typeof proposal.record?.id, 'string')
        knowledgeId = proposal.record.id
      }
      if (level === 'L2') {
        for (const dimension of ['requirement', 'correctness', 'security']) {
          await control(id, `review ${dimension} pass ${state().revision} Native fixture review of current inputs`)
        }
      }
      const finalized = await invoke(id, 'cronus_finalize', { expectedRevision: state().revision })
      assert.equal(finalized.after?.data.status, 'completed', JSON.stringify(finalized))
      const status = output(finalized)
      assert.equal(status.achieved, level === 'L1' ? 'local_verified' : 'review_completed', JSON.stringify(status))
      assert.equal(state().outcome, 'completed', JSON.stringify(state()))
      assert.ok(state().checks.every(check => check.status === 'passed'), JSON.stringify(state().checks))
      assert.ok(state().activation.capabilities.every(capability => capability.status === 'observed'))
      if (level === 'L2') assert.equal(state().reviews.filter(review => review.provenance === 'human').length, 3)
      assert.equal(fs.readFileSync(path.join(workspace, 'src/value.ts'), 'utf8'), 'export const value: number = 2;')
      assert.equal(fs.readFileSync(path.join(workspace, 'user-notes.txt'), 'utf8'), 'Pre-existing user notes')
      if (knowledgeId) {
        const decide = async action => {
          const preview = knowledgePreview(knowledgeId)
          await control(id, `knowledge ${action} ${knowledgeId} ${preview.revision} ${preview.digest}`)
        }
        await decide('accept')
        await control(id, `knowledge open ${state().id}`)
        const lookup = () => invoke(id, 'cronus_knowledge', {
          action: 'lookup', content: '{"query":"resolved shell cwd","paths":["src/value.ts"]}'
        })
        const found = output(await lookup())
        assert.equal(found.outcome, 'found')
        assert.ok(found.records.some(record => record.id === knowledgeId))
        await decide('deprecate')
        const deprecated = output(await lookup())
        assert.equal(deprecated.outcome, 'found')
        assert.equal(deprecated.records.length, 0)
        assert.equal(knowledgePreview(knowledgeId).record.status, 'deprecated')
        await control(id, 'knowledge close')
        console.log('Native knowledge proposal, accept, lookup and deprecate verified.')
      }
      console.log(`OpenCode 2.5.1 native Cronus ${level} completed with manual permissions, guard and shell evidence.`)
    }
    const failedSession = await createSession([
      { action: 'shell', resource: '*', effect: 'allow' }, { action: 'edit', resource: '*', effect: 'allow' }
    ])
    await control(failedSession, 'start L1')
    await invoke(failedSession, 'cronus_status', {})
    await run(failedSession, state().activation.probes[0].command)
    await run(failedSession, state().activation.probes[1].command)
    await invoke(failedSession, 'cronus_plan', { expectedRevision: state().revision, content: 'Exercise failed native check.' })
    await control(failedSession, `approve ${state().revision}`)
    await invoke(failedSession, 'write', { path: path.join(workspace, 'src/value.ts'), content: 'export const value: number = 3;' })
    await invoke(failedSession, 'cronus_implemented', { expectedRevision: state().revision })
    await invoke(failedSession, 'cronus_verify', { expectedRevision: state().revision })
    const failedCheck = await run(failedSession, 'node --test test/value.test.mjs')
    assert.notEqual(failedCheck.after?.data.result.metadata.exit, 0)
    assert.equal(state().checks[0].status, 'failed')
    assert.equal(state().outcome, 'failed')
    assert.equal(output(await control(failedSession, 'cancel')).outcome, 'cancelled')
    console.log('Native failing shell check remained failed.')
    const deniedSession = await createSession()
    assert.equal(output(await control(deniedSession, 'start L1')).outcome, 'active')
    await invoke(deniedSession, 'cronus_status', {})
    await run(deniedSession, state().activation.probes[0].command)
    await run(deniedSession, state().activation.probes[1].command, 'reject')
    assert.equal(state().outcome, 'blocked', JSON.stringify(state().activation))
    assert.equal(state().activation.initialInventory, undefined)
    assert.equal(state().activation.probes[1].status, 'unverified')
    if (providerError) throw providerError
    const deniedRun = state().id
    await api(`/api/session/${deniedSession}`, undefined, 'DELETE')
    for (let i = 0; i < 50 && !owner().released; i++) await delay(100)
    assert.equal(owner().released, true, 'Deleting settled session must release ownership')
    const resumed = await createSession([{ action: 'shell', resource: '*', effect: 'allow' }])
    await control(resumed, 'resume')
    assert.equal(state().id, deniedRun)
    assert.equal(owner().released, false)
    await invoke(resumed, 'cronus_status', {})
    await run(resumed, state().activation.probes[0].command)
    const heldCommand = state().activation.probes[1].command
    fs.writeFileSync(path.join(root, 'hold-shell'), '')
    scenario = { id: `fixture-${++sequence}`, tool: 'shell', args: { command: heldCommand }, sent: false }
    await api(`/api/session/${resumed}/prompt`, { text: 'Run the scripted fixture.' })
    for (let i = 0; i < 100 && !fs.existsSync(path.join(root, 'shell-held')); i++) await delay(100)
    assert.ok(fs.existsSync(path.join(root, 'shell-held')), 'Native shell hook was not reached')
    await api(`/api/session/${resumed}`, undefined, 'DELETE')
    for (let i = 0; i < 50 && state().outcome !== 'cancelling'; i++) await delay(100)
    assert.equal(state().outcome, 'cancelling', 'Deleting in-flight session must retain uncertainty')
    assert.equal(owner().released, false, 'In-flight deletion must retain ownership')
    const challenger = await createSession()
    const conflict = await invoke(challenger, 'cronus_control', { command: 'resume' }, 'optional-once')
    const conflictEvent = conflict.trace.find(event => event.type === 'event'
      && event.data.type === 'session.tool.failed' && event.data.data.id === conflict.before.data.id)
    const conflictMessage = conflictEvent?.data.data.error.message ?? conflict.after?.data.error?.message ?? ''
    assert.match(conflictMessage, /Cronus native event stream is unavailable|Previous owner is still live/)
    const revision = state().revision
    await shutdown()
    const recovery = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e',
      `import {NativeDelivery} from ${JSON.stringify(pathToFileURL(path.join(repo, 'packages/cronus-core/dist/native.js')).href)};
const d = new NativeDelivery(${JSON.stringify(workspace)});
console.log(JSON.stringify(d.resume(${revision}, {host:'opencode',sessionId:'fixture-recovery'})));`],
    { cwd: workspace, encoding: 'utf8', timeout: 10000, env: { PATH: process.env.PATH, HOME: home, TMPDIR: home } }))
    assert.equal(recovery.outcome, 'blocked')
    assert.equal(state().recoveryPending, true)
    assert.equal(state().activation.previousArtifact !== undefined, true)
    console.log(`Native denial, session disposal and retained-ownership recovery verified; ${requests} localhost requests total.`)
  }
  }
} finally {
  clearTimeout(deadline)
  process.removeListener('SIGINT', terminate)
  process.removeListener('SIGTERM', terminate)
  await shutdown()
  if (provider.listening) {
    provider.closeAllConnections()
    await new Promise(resolve => provider.close(resolve))
  }
  fs.rmSync(root, { recursive: true, force: true })
}
