import esbuild from 'esbuild'
import fs from 'node:fs'
import path from 'node:path'

async function bundle() {
  const outDir = path.resolve('dist/bin')
  if (!fs.existsSync(outDir)) {
    fs.mkdirSync(outDir, { recursive: true })
  }

  const outfile = path.join(outDir, 'cronus.mjs')
  console.log(`🔨 Bundling standalone Cronus CLI to ${outfile}...`)

  await esbuild.build({
    entryPoints: ['packages/cronus-core/bin/cronus.js'],
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'esm',
    outfile,
    external: [
      'typescript'
    ]
  })

  // Ensure executable permission
  fs.chmodSync(outfile, 0o755)
  console.log('✅ Standalone CLI bundle created successfully.')
}

bundle().catch(err => {
  console.error('❌ Bundling failed:', err)
  process.exit(1)
})
