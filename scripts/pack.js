import { execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

async function pack() {
  console.log('🚀 [Packaging Engine] Starting distribution build & pack...')

  const rootDir = process.cwd()
  const distDir = path.resolve(rootDir, 'dist')
  const distBinDir = path.resolve(distDir, 'bin')
  const distPackagesDir = path.resolve(distDir, 'packages')
  const stagingDir = path.resolve(distDir, 'pack-staging', 'cronus')

  fs.mkdirSync(distBinDir, { recursive: true })
  fs.mkdirSync(distPackagesDir, { recursive: true })
  fs.mkdirSync(path.join(stagingDir, 'bin'), { recursive: true })

  // 1. Compile all TypeScript packages
  console.log('\n📦 Step 1: Building workspace packages...')
  execSync('pnpm -r run build', { stdio: 'inherit', cwd: rootDir })

  // 2. Bundle standalone CLI executable
  console.log('\n🔨 Step 2: Creating standalone CLI bundle...')
  execSync('node scripts/bundle.js', { stdio: 'inherit', cwd: rootDir })

  // 3. Create standalone distributable npm package (self-contained, zero-registry required)
  console.log('\n🎁 Step 3: Generating standalone CLI distributable tarball (cronus-0.1.0.tgz)...')
  fs.copyFileSync(path.join(distBinDir, 'cronus.mjs'), path.join(stagingDir, 'bin', 'cronus.mjs'))
  fs.chmodSync(path.join(stagingDir, 'bin', 'cronus.mjs'), 0o755)

  if (fs.existsSync(path.resolve(rootDir, 'DISTRIBUTION.md'))) {
    fs.copyFileSync(path.resolve(rootDir, 'DISTRIBUTION.md'), path.join(stagingDir, 'README.md'))
  }

  const standalonePkgJson = {
    name: 'cronus',
    version: '0.1.0',
    description: 'Cronus Full-Chain SDLC Harness CLI (Self-Contained Distribution)',
    type: 'module',
    bin: {
      cronus: './bin/cronus.mjs'
    },
    files: ['bin/cronus.mjs', 'README.md'],
    dependencies: {
      typescript: '^5.8.2'
    }
  }

  fs.writeFileSync(
    path.join(stagingDir, 'package.json'),
    JSON.stringify(standalonePkgJson, null, 2),
    'utf-8'
  )

  execSync(`pnpm pack --pack-destination "${distPackagesDir}"`, {
    stdio: 'inherit',
    cwd: stagingDir
  })

  // 4. Also package individual internal module tarballs
  console.log('\n🎁 Step 4: Generating internal module tarballs...')
  const packages = [
    'cronus-guard',
    'cronus-self-verifier',
    'cronus-repo-intel',
    'cronus-evidence',
    'cronus-llm',
    'cronus-core'
  ]

  for (const pkg of packages) {
    const pkgDir = path.resolve(rootDir, 'packages', pkg)
    if (fs.existsSync(pkgDir)) {
      execSync(`pnpm pack --pack-destination "${distPackagesDir}"`, {
        stdio: 'inherit',
        cwd: pkgDir
      })
    }
  }

  // 5. Smoke test: Actually install and execute cronus-0.1.0.tgz in clean temp environment
  console.log('\n🧪 Step 5: Smoke testing clean npm install of cronus-0.1.0.tgz...')
  const tempInstallDir = path.resolve(distDir, '.smoke-test-install')
  fs.rmSync(tempInstallDir, { recursive: true, force: true })
  fs.mkdirSync(tempInstallDir, { recursive: true })

  const tarballPath = path.join(distPackagesDir, 'cronus-0.1.0.tgz')
  execSync(`npm install -g --prefix "${tempInstallDir}" "${tarballPath}"`, {
    stdio: 'ignore'
  })

  const installedCronusBin = path.join(tempInstallDir, 'bin', 'cronus')
  const testOutput = execSync(`"${installedCronusBin}" ground examples/mock-client`, {
    encoding: 'utf-8',
    cwd: rootDir
  })

  if (!testOutput.includes('Gate 1')) {
    throw new Error('Smoke test failed: binary output did not contain Gate 1 grounding')
  }

  fs.rmSync(tempInstallDir, { recursive: true, force: true })

  const generatedTarballs = fs.readdirSync(distPackagesDir).filter(f => f.endsWith('.tgz'))

  console.log('\n==================================================')
  console.log('✅ Packaging complete! Ready for Cronus distribution.')
  console.log('==================================================')
  console.log(`📁 Standalone Executable: dist/bin/cronus.mjs`)
  console.log(`📦 Primary Tarball (Zero-Registry): dist/packages/cronus-0.1.0.tgz`)
  console.log(`📦 All Tarballs in dist/packages/ (${generatedTarballs.length} packages):`)
  for (const t of generatedTarballs) {
    const size = (fs.statSync(path.join(distPackagesDir, t)).size / 1024).toFixed(1)
    console.log(`   - ${t} (${size} KB)`)
  }
}

pack().catch(err => {
  console.error('\n❌ Packaging failed:', err)
  process.exit(1)
})
