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
  const run = (...args: string[]) => nativePluginCommand(args, { cwd: root, assetDirectories: [path.join(root, 'assets')] })
  return { root, run }
}
afterEach(() => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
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

it('installs an owned Copilot extension subdirectory and preserves existing host config', () => {
  const f = fixture()
  fs.writeFileSync(path.join(f.root, 'copilot-instructions.md'), '# preserve user configuration')
  const preview = f.run('install', 'copilot')
  expect(preview).toMatchObject({ apply: false, changed: true })
  expect(fs.existsSync(path.join(f.root, '.cronus'))).toBe(false)
  const installed = f.run('install', 'copilot', '--apply')
  expect(installed.files).toEqual([path.join(f.root, '.github/extensions/cronus/extension.mjs')])
  expect(fs.readFileSync(installed.files[0]!, 'utf8')).toBe('export default () => {};\n')
  expect(f.run('install', 'copilot', '--apply')).toMatchObject({ changed: false })
  f.run('uninstall', 'copilot', '--apply')
  expect(fs.existsSync(installed.files[0]!)).toBe(false)
  expect(fs.readFileSync(path.join(f.root, 'copilot-instructions.md'), 'utf8')).toBe('# preserve user configuration')
})

it('installs Copilot into an explicit user-scoped extensions subdirectory', () => {
  const f = fixture()
  const home = path.join(f.root, 'isolated-copilot-config')
  fs.mkdirSync(home)
  const result = f.run('install', 'copilot', '--scope', 'user', '--config-dir', home, '--apply')
  expect(result.files).toEqual([path.join(home, 'extensions/cronus/extension.mjs')])
  f.run('uninstall', 'copilot', '--scope', 'user', '--config-dir', home, '--apply')
  expect(fs.existsSync(path.join(home, 'extensions/cronus/extension.mjs'))).toBe(false)
})

it('parses the Copilot CLI version banner for doctor', () => {
  const f = fixture()
  const probe = vi.spyOn(childProcess, 'spawnSync').mockReturnValue({
    pid: 123, status: 0, signal: null,
    stdout: "GitHub Copilot CLI 1.0.106.\nRun 'copilot update' to check for updates.\n", stderr: '', output: ['', '', '']
  })
  f.run('install', 'copilot', '--apply')
  expect(f.run('doctor', 'copilot')).toMatchObject({ ok: true, installed: true, hostVersion: '1.0.106' })
  expect(probe).toHaveBeenCalledWith('copilot', ['--version'], expect.objectContaining({ timeout: 5000 }))
  probe.mockReturnValue({ pid: 123, status: 0, signal: null, stdout: 'GitHub Copilot CLI 1.0.110.\n', stderr: '', output: ['', '', ''] })
  expect(f.run('doctor', 'copilot')).toMatchObject({ ok: false, issues: [expect.stringContaining('Unsupported host version')] })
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
})

it.each([
  ['install', 'other'],
  ['install', 'pi', '--scope', 'other'],
  ['install', 'pi', '--apply', '--apply'],
  ['install', 'pi', '--profile', 'demo'],
  ['install', 'pi', '--config-dir', 'somewhere'],
  ['doctor', 'pi', '--apply'],
  ['install', 'dsh', '--profile', '../escape', '--config-dir', '.']
])('rejects invalid or ambiguous installation arguments: %j', (...args) => {
  const f = fixture()
  expect(() => f.run(...args)).toThrow()
  expect(fs.existsSync(path.join(f.root, '.cronus'))).toBe(false)
})
