import { afterEach, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { installPluginFiles, uninstallPluginFiles } from '../src/plugin-installation.js'

const roots: string[] = []
function fixture() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-install-')))
  roots.push(root)
  const target = path.join(root, '.pi/extensions/cronus.ts')
  const record = path.join(root, '.cronus/installation.json')
  return { root, target, record, files: [{ path: target, content: 'export default () => {};\n' }] }
}
afterEach(() => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

it('previews without creating files or directories', () => {
  const f = fixture()
  expect(installPluginFiles(f.files, f.record)).toMatchObject({ apply: false, changed: true })
  expect(fs.readdirSync(f.root)).toEqual([])
})

it('installs idempotently and removes only owned files', () => {
  const f = fixture()
  installPluginFiles(f.files, f.record, true)
  fs.writeFileSync(path.join(f.root, '.pi/extensions/other.ts'), '// user plugin')
  expect(installPluginFiles(f.files, f.record, true).changed).toBe(false)
  expect(uninstallPluginFiles(f.record, [f.target]).apply).toBe(false)
  expect(fs.existsSync(f.target)).toBe(true)
  uninstallPluginFiles(f.record, [f.target], true)
  expect(fs.readFileSync(path.join(f.root, '.pi/extensions/other.ts'), 'utf8')).toBe('// user plugin')
  expect(uninstallPluginFiles(f.record, [f.target], true).changed).toBe(false)
})

it('refuses existing unowned files and subsequent user modifications', () => {
  const f = fixture()
  fs.mkdirSync(path.dirname(f.target), { recursive: true })
  fs.writeFileSync(f.target, '// existing')
  expect(() => installPluginFiles(f.files, f.record, true)).toThrow('not owned')
  fs.unlinkSync(f.target)
  installPluginFiles(f.files, f.record, true)
  fs.appendFileSync(f.target, '// user change')
  expect(() => uninstallPluginFiles(f.record, [f.target], true)).toThrow('changed')
  expect(() => installPluginFiles(f.files, f.record, true)).toThrow('changed')
})

it('refuses a dangling symlink at the installation target', () => {
  const f = fixture()
  fs.mkdirSync(path.dirname(f.target), { recursive: true })
  fs.symlinkSync(path.join(f.root, 'missing'), f.target)
  expect(() => installPluginFiles(f.files, f.record, true)).toThrow('symlink')
  expect(fs.lstatSync(f.target).isSymbolicLink()).toBe(true)
})

it.each([
  { action: 'install', apply: false },
  { action: 'install', apply: true },
  { action: 'uninstall', apply: false },
  { action: 'uninstall', apply: true }
])('preserves byte-modified files during $action (apply=$apply)', ({ action, apply }) => {
  const f = fixture()
  f.files[0]!.content = '// \ufffd\n'
  installPluginFiles(f.files, f.record, true)
  const record = fs.readFileSync(f.record)
  const modified = Buffer.from([0x2f, 0x2f, 0x20, 0xff, 0x0a])
  fs.writeFileSync(f.target, modified)
  expect(modified.toString('utf8')).toBe(f.files[0]!.content)
  const operation = () => action === 'install'
    ? installPluginFiles([{ path: f.target, content: '// new version' }], f.record, apply)
    : uninstallPluginFiles(f.record, [f.target], apply)
  expect(operation).toThrow('changed')
  expect(fs.readFileSync(f.target)).toEqual(modified)
  expect(fs.readFileSync(f.record)).toEqual(record)
  expect(fs.existsSync(f.record + '.lock')).toBe(false)
})

it('updates an unchanged owned installation without touching other config', () => {
  const f = fixture()
  fs.writeFileSync(path.join(f.root, 'opencode.jsonc'), '// user settings\n{}')
  installPluginFiles(f.files, f.record, true)
  installPluginFiles([{ path: f.target, content: '// new version' }], f.record, true)
  expect(fs.readFileSync(f.target, 'utf8')).toBe('// new version')
  expect(fs.readFileSync(path.join(f.root, 'opencode.jsonc'), 'utf8')).toBe('// user settings\n{}')
})

it('rolls back files created before an installation error', () => {
  const f = fixture()
  const other = path.join(f.root, '.pi/extensions/extra.ts')
  const rename = fs.renameSync
  vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    if (to === other) throw new Error('injected write failure')
    rename(from, to)
  })
  expect(() => installPluginFiles([...f.files, { path: other, content: '// extra' }], f.record, true)).toThrow('injected')
  expect(fs.existsSync(f.target)).toBe(false)
  expect(fs.existsSync(other + '.cronus-install.tmp')).toBe(false)
  expect(fs.existsSync(f.record)).toBe(false)
})

it('preserves byte-modified created files when installation rolls back', () => {
  const f = fixture()
  f.files[0]!.content = '// \ufffd\n'
  const other = path.join(f.root, '.pi/extensions/extra.ts')
  const modified = Buffer.from([0x2f, 0x2f, 0x20, 0xff, 0x0a])
  const rename = fs.renameSync
  vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    if (to === other) {
      fs.writeFileSync(f.target, modified)
      throw new Error('injected write failure')
    }
    rename(from, to)
  })
  expect(() => installPluginFiles([...f.files, { path: other, content: '// extra' }], f.record, true)).toThrow('injected')
  expect(fs.existsSync(f.target)).toBe(true)
  expect(fs.readFileSync(f.target)).toEqual(modified)
  expect(fs.existsSync(other + '.cronus-install.tmp')).toBe(false)
  expect(fs.existsSync(f.record)).toBe(false)
  expect(fs.existsSync(f.record + '.lock')).toBe(false)
})

it('does not trust an installation record to authorize deleting arbitrary files', () => {
  const f = fixture()
  installPluginFiles(f.files, f.record, true)
  const record = JSON.parse(fs.readFileSync(f.record, 'utf8')) as { files: { path: string }[] }
  record.files[0]!.path = path.join(f.root, 'unrelated.txt')
  fs.writeFileSync(f.record, JSON.stringify(record))
  expect(() => uninstallPluginFiles(f.record, [f.target], true)).toThrow('layout')
  expect(fs.existsSync(f.target)).toBe(true)
})
