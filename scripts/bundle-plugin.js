import { build } from 'esbuild'
import fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const host = process.argv[2]
if (!['pi', 'dsh', 'opencode', 'copilot'].includes(host)) {
  throw new Error('Expected plugin host: pi, dsh, opencode or copilot')
}
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const packageRoot = path.join(root, 'packages', `cronus-${host}`)
const variants = host === 'opencode' ? ['index', 'v2'] : ['index']
for (const variant of variants) {
  if (!existsSync(path.join(packageRoot, `src/${variant}.ts`))) {
    throw new Error(`Missing ${host} adapter source: src/${variant}.ts`)
  }
}
for (const variant of variants) {
  const outfile = path.join(packageRoot, `dist/${variant}.js`)
  const built = await build({
    absWorkingDir: root,
    entryPoints: [path.join(packageRoot, `src/${variant}.ts`)],
    outfile,
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'esm',
    metafile: true,
    legalComments: 'inline',
    // Copilot CLI resolves its own SDK into extension child processes at
    // runtime; only `import type` usages of it remain after bundling, so
    // marking it external keeps its heavy native-binding dependencies
    // (koffi/ws/zod) out of the emitted self-contained plugin entirely.
    external: host === 'copilot' ? ['@github/copilot-sdk/extension'] : []
  })
  const notices = new Map()
  for (const input of Object.keys(built.metafile.inputs)) {
    for (let dir = path.dirname(path.resolve(root, input)); dir !== root && path.dirname(dir) !== dir; dir = path.dirname(dir)) {
      const manifest = path.join(dir, 'package.json')
      if (!existsSync(manifest)) continue
      const metadata = JSON.parse(await fs.readFile(manifest, 'utf8'))
      if (typeof metadata.name !== 'string') continue
      if (metadata.name.startsWith('@cronus/')) break
      const id = `${metadata.name}@${metadata.version}`
      if (notices.has(id)) break
      const filename = (await fs.readdir(dir)).find(name => /^licen[cs]e(?:\.[\w.-]+)?$/i.test(name))
      const vendor = id === '@opencode-ai/plugin@1.19.3' ? path.join(root, 'licenses/opencode-plugin-1.19.3.txt') : undefined
      if (!filename && !vendor) throw new Error(`Missing redistribution notice for ${id}`)
      notices.set(id, await fs.readFile(filename ? path.join(dir, filename) : vendor, 'utf8'))
      break
    }
  }
  if (notices.size > 0) {
    const text = [...notices].sort(([a], [b]) => a.localeCompare(b)).map(([id, license]) => `${id}\n${license}`).join('\n\n')
    await fs.appendFile(outfile, `\n/* Third-party redistribution notices:\n${text.replaceAll('*/', '* /')}\n*/\n`)
  }
  const asset = variant === 'v2' ? 'index-v2.mjs' : 'index.mjs'
  const distribution = path.join(root, 'dist/plugins', host, asset)
  await fs.mkdir(path.dirname(distribution), { recursive: true })
  await fs.copyFile(outfile, distribution)
  const coreAsset = path.join(root, 'packages/cronus-core/dist/plugins', host, asset)
  await fs.mkdir(path.dirname(coreAsset), { recursive: true })
  await fs.copyFile(outfile, coreAsset)
  if (host === 'copilot') {
    const pluginSrc = path.join(packageRoot, 'plugin')
    const extDst = path.join(pluginSrc, 'com.github.copilot/extensions/cronus/extension.mjs')
    await fs.mkdir(path.dirname(extDst), { recursive: true })
    await fs.copyFile(outfile, extDst)

    const pluginDist = path.join(root, 'dist/plugins/copilot/plugin')
    await fs.rm(pluginDist, { recursive: true, force: true })
    await fs.cp(pluginSrc, pluginDist, { recursive: true })
  }

  console.log(`Built self-contained Cronus ${host} ${variant} native plugin`)
}
