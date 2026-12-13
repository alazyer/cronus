import { afterEach, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import childProcess from 'node:child_process'
import { nativePluginCommand } from '../src/plugin-command.js'

const roots: string[] = []
function fixture() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-plugin-command-')))
  roots.push(root)
  fs.mkdirSync(path.join(root, '.git'))
  for (const host of ['pi', 'dsh', 'opencode', 'copilot']) {
    fs.mkdirSync(path.join(root, 'assets', host), { recursive: true })
    fs.writeFileSync(path.join(root, 'assets', host, 'index.mjs'), 'export default () => {};\n')
  }
  fs.mkdirSync(path.join(root, 'assets/copilot/plugin'), { recursive: true })
  fs.writeFileSync(path.join(root, 'assets/copilot/plugin/plugin.json'), JSON.stringify({
    name: 'cronus', version: '0.2.3'
  }))
  fs.writeFileSync(path.join(root, 'assets/opencode/index-v2.mjs'), 'export default () => "v2";\n')
  vi.spyOn(childProcess, 'spawnSync').mockReturnValue({
    pid: 123, status: 0, signal: null, stdout: '1.19.3\n', stderr: '', output: ['', '', '']
  })
  const run = (...args: string[]) => nativePluginCommand(args, { cwd: root, assetDirectories: [path.join(root, 'assets')] })
  return { root, run }
}
afterEach(() => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

it('selects exact OpenCode assets, updates owned installs, and diagnoses version changes', () => {
  const f = fixture()
  const probe = vi.mocked(childProcess.spawnSync)
  const installed = f.run('install', 'opencode', '--apply')
  expect(f.run('doctor', 'opencode')).toMatchObject({ ok: true, hostVersion: '1.19.3', supportedHostVersions: ['1.19.3', '2.5.1'] })
  probe.mockReturnValue({ pid: 123, status: 0, signal: null, stdout: 'opencode v2.5.1\n', stderr: '', output: ['', '', ''] })
  expect(f.run('doctor', 'opencode')).toMatchObject({ ok: false, installed: true, updateAvailable: true, hostVersion: '2.5.1' })
  expect(f.run('install', 'opencode', '--apply')).toMatchObject({ changed: true })
  expect(fs.readFileSync(installed.files[0]!, 'utf8')).toContain('"v2"')
  expect(f.run('doctor', 'opencode')).toMatchObject({
    ok: true, installed: true, updateAvailable: false, issues: []
  })
  probe.mockReturnValue({ pid: 123, status: 0, signal: null, stdout: '2.5.2\n', stderr: '', output: ['', '', ''] })
  expect(() => f.run('install', 'opencode', '--apply')).toThrow('Unsupported host version')
  expect(f.run('doctor', 'opencode')).toMatchObject({ ok: false, issues: expect.arrayContaining([expect.stringContaining('Unsupported host version')]) })
  expect(f.run('doctor', 'opencode')).not.toHaveProperty('remediation')
  expect(fs.readFileSync(installed.files[0]!, 'utf8')).toContain('"v2"')
  f.run('uninstall', 'opencode', '--apply')
})

it('requires explicit OpenCode selection when host is missing and refuses mismatches and unowned files', () => {
  const f = fixture()
  const probe = vi.mocked(childProcess.spawnSync)
  probe.mockReturnValue({ pid: 0, status: null, signal: null, stdout: '', stderr: '', output: ['', '', ''] })
  expect(() => f.run('install', 'opencode', '--apply')).toThrow('--host-version')
  expect(f.run('doctor', 'opencode')).toMatchObject({ ok: false, issues: expect.arrayContaining([expect.stringContaining('--host-version')]) })
  const target = path.join(f.root, '.opencode/plugins/cronus.js')
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, '// user-owned\n')
  expect(() => f.run('install', 'opencode', '--host-version', '2.5.1', '--apply')).toThrow('not owned')
  expect(fs.readFileSync(target, 'utf8')).toBe('// user-owned\n')
  fs.unlinkSync(target)
  f.run('install', 'opencode', '--host-version', '2.5.1', '--apply')
  expect(fs.readFileSync(target, 'utf8')).toContain('"v2"')
  expect(f.run('doctor', 'opencode', '--host-version', '2.5.1')).toMatchObject({
    ok: false, installed: true, updateAvailable: false, issues: expect.arrayContaining([expect.stringContaining('probe failed')])
  })
  expect(f.run('doctor', 'opencode', '--host-version', '1.19.3')).toMatchObject({
    ok: false, updateAvailable: true, remediation: expect.stringContaining('--host-version 1.19.3')
  })
  probe.mockReturnValue({ pid: 123, status: 0, signal: null, stdout: '1.19.3\n', stderr: '', output: ['', '', ''] })
  expect(() => f.run('install', 'opencode', '--host-version', '2.5.1', '--apply')).toThrow('does not match')
  expect(f.run('doctor', 'opencode', '--host-version', '2.5.1')).not.toHaveProperty('remediation')
  expect(fs.readFileSync(target, 'utf8')).toContain('"v2"')
})

it('does not fall back to the legacy payload when the v2 asset is missing', () => {
  const f = fixture()
  vi.mocked(childProcess.spawnSync).mockReturnValue({
    pid: 123, status: 0, signal: null, stdout: '2.5.1\n', stderr: '', output: ['', '', '']
  })
  fs.unlinkSync(path.join(f.root, 'assets/opencode/index-v2.mjs'))
  expect(() => f.run('install', 'opencode', '--apply')).toThrow('Missing bundled opencode asset')
  expect(fs.existsSync(path.join(f.root, '.opencode/plugins/cronus.js'))).toBe(false)
})

it.each(['pi', 'opencode'])('installs an owned %s autodiscovery file and preserves existing host config', host => {
  const f = fixture()
  fs.writeFileSync(path.join(f.root, 'opencode.jsonc'), '// preserve user configuration\n{}')
  const preview = f.run('install', host)
  expect(preview).toMatchObject({ apply: false, changed: true })
  expect(fs.existsSync(path.join(f.root, '.cronus'))).toBe(false)
  const installed = f.run('install', host, '--apply')
  expect(installed.files).toHaveLength(1)
  expect(installed.files[0]).toMatch(/cronus\.js$/)
  expect(fs.readFileSync(installed.files[0]!, 'utf8')).toBe('export default () => {};\n')
  expect(f.run('install', host, '--apply')).toMatchObject({ changed: false })
  f.run('uninstall', host, '--apply')
  expect(fs.existsSync(installed.files[0]!)).toBe(false)
  expect(fs.readFileSync(path.join(f.root, 'opencode.jsonc'), 'utf8')).toBe('// preserve user configuration\n{}')
})

it('delegates Copilot plugin install and uninstall to the Copilot plugin manager', () => {
  const f = fixture()
  const probe = vi.mocked(childProcess.spawnSync)
  const pluginDir = path.join(f.root, 'assets/copilot/plugin')
  const preview = f.run('install', 'copilot')
  expect(preview).toMatchObject({
    scope: 'user', action: 'install', apply: false, changed: true,
    plugin: { name: 'cronus', version: '0.2.3', directory: pluginDir },
    command: ['copilot', 'plugin', 'install', pluginDir]
  })
  expect(probe).not.toHaveBeenCalled()

  probe.mockReturnValueOnce({
    pid: 123, status: 0, signal: null, stdout: 'GitHub Copilot CLI 1.0.106.\n', stderr: '', output: ['', '', '']
  }).mockReturnValueOnce({
    pid: 123, status: 0, signal: null, stdout: 'Plugin "cronus" installed successfully.\n', stderr: '', output: ['', '', '']
  })
  expect(f.run('install', 'copilot', '--apply')).toMatchObject({
    installed: true, hostVersion: '1.0.106', output: 'Plugin "cronus" installed successfully.'
  })
  expect(probe).toHaveBeenNthCalledWith(2, 'copilot', ['plugin', 'install', pluginDir], expect.objectContaining({ encoding: 'utf8' }))

  expect(f.run('uninstall', 'copilot')).toMatchObject({
    scope: 'user', action: 'uninstall', apply: false, command: ['copilot', 'plugin', 'uninstall', 'cronus']
  })
  probe.mockReturnValueOnce({
    pid: 123, status: 0, signal: null, stdout: 'Plugin "cronus" uninstalled successfully.\n', stderr: '', output: ['', '', '']
  })
  expect(f.run('uninstall', 'copilot', '--apply')).toMatchObject({
    installed: false, output: 'Plugin "cronus" uninstalled successfully.'
  })
  expect(probe).toHaveBeenLastCalledWith('copilot', ['plugin', 'uninstall', 'cronus'], expect.objectContaining({ encoding: 'utf8' }))
})

it('uses COPILOT_HOME for an explicitly selected user plugin directory', () => {
  const f = fixture()
  const home = path.join(f.root, 'isolated-copilot-config')
  fs.mkdirSync(home)
  const probe = vi.mocked(childProcess.spawnSync)
  probe.mockReturnValueOnce({
    pid: 123, status: 0, signal: null, stdout: 'GitHub Copilot CLI 1.0.106.\n', stderr: '', output: ['', '', '']
  }).mockReturnValueOnce({
    pid: 123, status: 0, signal: null, stdout: '', stderr: '', output: ['', '', '']
  })
  f.run('install', 'copilot', '--scope', 'user', '--config-dir', home, '--apply')
  expect(probe).toHaveBeenNthCalledWith(2, 'copilot', ['plugin', 'install', path.join(f.root, 'assets/copilot/plugin')], expect.objectContaining({
    env: expect.objectContaining({ COPILOT_HOME: home })
  }))
})

it('diagnoses Copilot plugin-manager state and suggests host-native remediation', () => {
  const f = fixture()
  const probe = vi.mocked(childProcess.spawnSync)
  probe.mockReturnValueOnce({
    pid: 123, status: 0, signal: null, stdout: 'GitHub Copilot CLI 1.0.106.\n', stderr: '', output: ['', '', '']
  }).mockReturnValueOnce({
    pid: 123, status: 0, signal: null,
    stdout: JSON.stringify([{ name: 'cronus', version: '0.2.3', enabled: true }]),
    stderr: '', output: ['', '', '']
  })
  expect(f.run('doctor', 'copilot')).toMatchObject({
    ok: true, installed: true, updateAvailable: false, hostVersion: '1.0.106', issues: []
  })
  expect(probe).toHaveBeenNthCalledWith(2, 'copilot', ['plugin', 'list', '--json'], expect.any(Object))

  probe.mockReturnValueOnce({
    pid: 123, status: 0, signal: null, stdout: 'GitHub Copilot CLI 1.0.106.\n', stderr: '', output: ['', '', '']
  }).mockReturnValueOnce({
    pid: 123, status: 0, signal: null, stdout: '[]', stderr: '', output: ['', '', '']
  })
  expect(f.run('doctor', 'copilot')).toMatchObject({
    ok: false, installed: false, remediation: 'cronus plugin install copilot --apply'
  })

  probe.mockReturnValueOnce({
    pid: 123, status: 0, signal: null, stdout: 'GitHub Copilot CLI 1.0.110.\n', stderr: '', output: ['', '', '']
  }).mockReturnValueOnce({
    pid: 123, status: 0, signal: null, stdout: '[]', stderr: '', output: ['', '', '']
  })
  expect(f.run('doctor', 'copilot')).toMatchObject({
    ok: false, issues: expect.arrayContaining([expect.stringContaining('Unsupported host version')])
  })
})

it('requires explicit user scope and native config directory without touching default home configuration', () => {
  const f = fixture()
  expect(() => f.run('install', 'pi', '--scope', 'user', '--apply')).toThrow('explicit')
  const home = path.join(f.root, 'isolated-agent')
  fs.mkdirSync(home)
  const result = f.run('install', 'pi', '--scope', 'user', '--config-dir', home, '--apply')
  expect(result.files).toEqual([path.join(home, 'extensions/cronus.js')])
  f.run('uninstall', 'pi', '--scope', 'user', '--config-dir', home, '--apply')
  expect(fs.existsSync(path.join(home, 'extensions/cronus.js'))).toBe(false)
})

it('registers a DSH native named-profile patch, refuses unowned YAML and offers explicit overlay mode', () => {
  const f = fixture()
  const profile = path.join(f.root, 'profiles/demo')
  fs.mkdirSync(profile, { recursive: true })
  fs.writeFileSync(path.join(profile, 'package.json'), '{"dsh":{"profile":{"bundles":["@deepseek-ai/dsh-base"]}}}')
  const base = ['dsh', '--profile', 'demo', '--config-dir', f.root]
  expect(() => f.run('install', 'dsh')).toThrow('explicit --profile')
  const nativePatch = path.join(profile, 'cordis.patch.yml')
  fs.writeFileSync(nativePatch, '# user-owned patch\n')
  expect(() => f.run('install', ...base, '--apply')).toThrow('not owned')
  const overlay = f.run('install', ...base, '--overlay', '--apply')
  expect(overlay.activation).toMatchObject({ env: { DSH_HOME: f.root }, args: ['--profile', 'demo', '--patch', expect.any(String)], automaticProfilePatch: false })
  expect(fs.readFileSync(nativePatch, 'utf8')).toBe('# user-owned patch\n')
  f.run('uninstall', ...base, '--overlay', '--apply')
  fs.unlinkSync(nativePatch)
  const direct = f.run('install', ...base, '--apply')
  expect(direct.activation).toMatchObject({ args: ['--profile', 'demo'], automaticProfilePatch: true })
  expect(fs.readFileSync(nativePatch, 'utf8')).toContain(JSON.stringify(path.join(profile, '.cronus/plugins/dsh/index.mjs')))
  f.run('uninstall', ...base, '--apply')
  expect(fs.existsSync(nativePatch)).toBe(false)
})

it('fails closed on symlinked native discovery directories and changed owned files', () => {
  const f = fixture()
  fs.mkdirSync(path.join(f.root, 'elsewhere'))
  fs.mkdirSync(path.join(f.root, '.pi'))
  fs.symlinkSync(path.join(f.root, 'elsewhere'), path.join(f.root, '.pi/extensions'), 'dir')
  expect(() => f.run('install', 'pi', '--apply')).toThrow('symlink')
  const installed = f.run('install', 'opencode', '--apply')
  fs.appendFileSync(installed.files[0]!, '// user edit')
  expect(() => f.run('uninstall', 'opencode', '--apply')).toThrow('changed')
})

it('reports exact host pin, ownership and missing/changed payloads without probing live hooks', () => {
  const f = fixture()
  const probe = vi.spyOn(childProcess, 'spawnSync').mockReturnValue({
    pid: 123, status: 0, signal: null, stdout: '1.19.3\n', stderr: '', output: ['', '1.19.3\n', '']
  })
  expect(f.run('doctor', 'opencode')).toMatchObject({ ok: false, installed: false })
  const installed = f.run('install', 'opencode', '--apply')
  expect(f.run('doctor', 'opencode')).toMatchObject({ ok: true, installed: true, hostVersion: '1.19.3' })
  expect(probe).toHaveBeenCalledWith('opencode', ['--version'], expect.objectContaining({ timeout: 5000 }))
  probe.mockReturnValue({ pid: 123, status: 0, signal: null, stdout: '1.20.0\n', stderr: '', output: ['', '1.20.0\n', ''] })
  expect(f.run('doctor', 'opencode')).toMatchObject({ ok: false, issues: [expect.stringContaining('Unsupported host version')] })
  fs.appendFileSync(installed.files[0]!, '// user edit')
  expect(f.run('doctor', 'opencode')).toMatchObject({ ok: false, installed: false, issues: expect.arrayContaining([expect.stringContaining('changed')]) })
  expect(f.run('doctor', 'opencode')).not.toHaveProperty('remediation')
})

it.each([
  { host: 'pi', mode: 'project' },
  { host: 'opencode', mode: 'project' },
  { host: 'pi', mode: 'user' },
  { host: 'opencode', mode: 'user' },
  { host: 'dsh', mode: 'profile' },
  { host: 'dsh', mode: 'overlay' }
])('repairs the selected $host $mode installation using doctor hints', ({ host, mode }) => {
  const f = fixture()
  const directory = "selected host's $HOME config"
  const selected = path.join(f.root, directory)
  fs.mkdirSync(selected)
  if (mode === 'project') fs.mkdirSync(path.join(selected, '.git'))
  if (host === 'dsh') {
    const profile = path.join(selected, 'profiles/demo')
    fs.mkdirSync(profile, { recursive: true })
    fs.writeFileSync(path.join(profile, 'package.json'), '{"dsh":{"profile":{}}}')
  }
  const options = mode === 'project' ? ['--project', directory]
    : mode === 'user' ? ['--scope', 'user', '--config-dir', directory]
      : ['--scope', 'profile', '--profile', 'demo', '--config-dir', directory,
        ...(mode === 'overlay' ? ['--overlay'] : [])]
  const version = host === 'pi' ? '1.5.1' : host === 'opencode' ? '1.19.3' : '0.1.0-rc.5'
  vi.spyOn(childProcess, 'spawnSync').mockReturnValue({
    pid: 123, status: 0, signal: null, stdout: version + '\n', stderr: '', output: ['', '', '']
  })
  for (const update of [false, true]) {
    const report = f.run('doctor', host, ...options)
    expect(report).toMatchObject({ action: 'doctor', installed: update, updateAvailable: update })
    if (report.action !== 'doctor' || !report.remediation) throw new Error('Missing doctor remediation')
    if (!update) expect(fs.existsSync(path.join(selected, '.cronus'))).toBe(false)
    const argv = childProcess.execFileSync('sh', [
      '-c', `set -- ${report.remediation}; printf '%s\\0' "$@"`
    ], { cwd: f.root, encoding: 'utf8', timeout: 5000 }).split('\0').slice(0, -1)
    expect(argv).toEqual(['cronus', 'plugin', 'install', host, ...options, '--apply'])
    expect(f.run(...argv.slice(2)).files).toEqual(report.files)
    expect(fs.existsSync(path.join(f.root, '.cronus'))).toBe(false)
    fs.writeFileSync(path.join(f.root, 'assets', host, 'index.mjs'), '// updated distribution\n')
  }
  expect(f.run('doctor', host, ...options)).not.toHaveProperty('remediation')
})

it.each([
  ['install', 'other'],
  ['install', 'pi', '--scope', 'other'],
  ['install', 'pi', '--apply', '--apply'],
  ['install', 'pi', '--profile', 'demo'],
  ['install', 'pi', '--config-dir', 'somewhere'],
  ['install', 'copilot', '--project', 'somewhere'],
  ['install', 'copilot', '--scope', 'project'],
  ['doctor', 'pi', '--apply'],
  ['install', 'opencode', '--host-version', '2.5.2'],
  ['install', 'pi', '--host-version', '2.5.1'],
  ['uninstall', 'opencode', '--host-version', '2.5.1'],
  ['install', 'dsh', '--profile', '../escape', '--config-dir', '.']
])('rejects invalid or ambiguous installation arguments: %j', (...args) => {
  const f = fixture()
  expect(() => f.run(...args)).toThrow()
  expect(fs.existsSync(path.join(f.root, '.cronus'))).toBe(false)
})
