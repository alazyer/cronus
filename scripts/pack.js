import { execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

async function pack() {
  console.log('🚀 [Packaging Engine] Starting distribution build & pack...')

  const rootDir = process.cwd()
  const distDir = path.resolve(rootDir, 'dist')
  const distBinDir = path.resolve(distDir, 'bin')
  const distPackagesDir = path.resolve(distDir, 'packages')

  fs.mkdirSync(distBinDir, { recursive: true })
  fs.mkdirSync(distPackagesDir, { recursive: true })

  // 1. Compile all TypeScript packages
  console.log('\n📦 Step 1: Building workspace packages...')
  execSync('pnpm -r run build', { stdio: 'inherit', cwd: rootDir })

  // 2. Bundle standalone CLI executable
  console.log('\n🔨 Step 2: Creating standalone CLI bundle...')
  execSync('node scripts/bundle.js', { stdio: 'inherit', cwd: rootDir })

  // 3. Package npm tarballs for each core package
  console.log('\n🎁 Step 3: Generating distribution tarballs (pnpm pack)...')
  const packages = [
    'fde-guard',
    'fde-self-verifier',
    'fde-repo-intel',
    'fde-evidence',
    'fde-llm',
    'harness-core'
  ]

  const tarballPaths = []
  for (const pkg of packages) {
    const pkgDir = path.resolve(rootDir, 'packages', pkg)
    if (fs.existsSync(pkgDir)) {
      console.log(`  -> Packing @fde/${pkg}...`)
      execSync(`pnpm pack --pack-destination "${distPackagesDir}"`, {
        stdio: 'inherit',
        cwd: pkgDir
      })
    }
  }

  // 4. Verify output artifacts
  console.log('\n🔍 Step 4: Validating generated distribution artifacts...')
  const standaloneBin = path.join(distBinDir, 'fde.mjs')
  if (!fs.existsSync(standaloneBin) || fs.statSync(standaloneBin).size === 0) {
    throw new Error(`Standalone binary missing or empty at ${standaloneBin}`)
  }

  const generatedTarballs = fs.readdirSync(distPackagesDir).filter(f => f.endsWith('.tgz'))
  if (generatedTarballs.length === 0) {
    throw new Error('No package tarballs were generated')
  }

  // 5. Test execution of packaged binary
  console.log('\n🧪 Step 5: Smoke testing standalone binary on mock client...')
  const testOutput = execSync(`"${standaloneBin}" ground examples/mock-client`, {
    encoding: 'utf-8',
    cwd: rootDir
  })

  if (!testOutput.includes('Gate 1')) {
    throw new Error('Smoke test failed: binary output did not contain Gate 1 grounding')
  }

  console.log('\n==================================================')
  console.log('✅ Packaging complete! Ready for FDE distribution.')
  console.log('==================================================')
  console.log(`📁 Standalone CLI: ${path.relative(rootDir, standaloneBin)} (${(fs.statSync(standaloneBin).size / 1024).toFixed(1)} KB)`)
  console.log(`📦 Tarballs in dist/packages/ (${generatedTarballs.length} packages):`)
  for (const t of generatedTarballs) {
    const size = (fs.statSync(path.join(distPackagesDir, t)).size / 1024).toFixed(1)
    console.log(`   - ${t} (${size} KB)`)
  }
}

pack().catch(err => {
  console.error('\n❌ Packaging failed:', err)
  process.exit(1)
})
