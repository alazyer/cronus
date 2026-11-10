import { build } from 'esbuild'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const host = process.argv[2]
if (!['pi', 'dsh', 'opencode'].includes(host)) {
  throw new Error('Expected plugin host: pi, dsh or opencode')
}
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const packageRoot = path.join(root, 'packages', `cronus-${host}`)
const outfile = path.join(packageRoot, 'dist/index.js')

await build({
  entryPoints: [path.join(packageRoot, 'src/index.ts')],
  outfile,
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  legalComments: 'inline'
})
const distribution = path.join(root, 'dist/plugins', host, 'index.mjs')
await fs.mkdir(path.dirname(distribution), { recursive: true })
await fs.copyFile(outfile, distribution)
console.log(`Built self-contained Cronus ${host} native plugin`)
