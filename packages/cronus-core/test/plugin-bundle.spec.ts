import { afterEach, expect, it } from 'vitest'
import childProcess from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

it('bundles both OpenCode variants into native, standalone and core assets', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(process.cwd(), '.cronus-bundle-test-')))
  roots.push(root)
  fs.mkdirSync(path.join(root, 'scripts'))
  fs.mkdirSync(path.join(root, 'node_modules'))
  fs.mkdirSync(path.join(root, 'packages/cronus-opencode/src'), { recursive: true })
  fs.writeFileSync(path.join(root, 'package.json'), '{"type":"module"}')
  const require = createRequire(import.meta.url)
  fs.symlinkSync(path.dirname(require.resolve('esbuild/package.json')), path.join(root, 'node_modules/esbuild'), 'dir')
  fs.copyFileSync(path.resolve('scripts/bundle-plugin.js'), path.join(root, 'scripts/bundle-plugin.js'))
  fs.writeFileSync(path.join(root, 'packages/cronus-opencode/src/index.ts'), "export default () => 'legacy'\n")
  fs.writeFileSync(path.join(root, 'packages/cronus-opencode/src/v2.ts'), "export default { id: 'cronus', setup: () => 'v2' }\n")
  childProcess.execFileSync(process.execPath, [path.join(root, 'scripts/bundle-plugin.js'), 'opencode'])
  for (const [file, asset] of [['index.js', 'index.mjs'], ['v2.js', 'index-v2.mjs']]) {
    const native = path.join(root, 'packages/cronus-opencode/dist', file!)
    const distribution = path.join(root, 'dist/plugins/opencode', asset!)
    const core = path.join(root, 'packages/cronus-core/dist/plugins/opencode', asset!)
    expect(fs.readFileSync(distribution)).toEqual(fs.readFileSync(native))
    expect(fs.readFileSync(core)).toEqual(fs.readFileSync(native))
    const plugin = (await import(pathToFileURL(distribution).href)).default
    if (file === 'index.js') expect(plugin()).toBe('legacy')
    else {
      expect(plugin.id).toBe('cronus')
      expect(plugin.setup()).toBe('v2')
    }
  }
})
