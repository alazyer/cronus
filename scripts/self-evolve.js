import { execSync } from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'

async function evolve() {
  const rootDir = process.cwd()
  const distDir = path.resolve(rootDir, 'dist')
  const version = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')).version
  const tarballPath = path.resolve(distDir, 'packages', `cronus-${version}.tgz`)
  const localPrefix = path.resolve(process.env.HOME || '', '.local')

  console.log(`\n=============================================================`)
  console.log(`🧬 [Cronus Self-Evolution Engine] Starting autonomous upgrade loop`)
  console.log(`⏰ Time: ${new Date().toISOString()}`)
  console.log(`=============================================================\n`)

  // Step 1: Pre-build test & verification
  console.log('🧪 Step 1: Running pre-flight verification...')
  execSync('node dist/bin/cronus.mjs verify .', { stdio: 'inherit', cwd: rootDir })

  // Step 2: Build & Pack
  console.log('\n📦 Step 2: Compiling workspace and packing fresh distribution...')
  execSync('node scripts/pack.js', { stdio: 'inherit', cwd: rootDir })

  // Step 3: Self-install globally
  console.log('\n📥 Step 3: Self-installing updated cronus package globally...')
  execSync(`npm install -g "${tarballPath}"`, { stdio: 'inherit' })
  if (fs.existsSync(localPrefix)) {
    execSync(`npm install -g --prefix "${localPrefix}" "${tarballPath}"`, { stdio: 'inherit' })
  }

  // Step 4: Verify installed global CLI
  console.log('\n🧪 Step 4: Verifying newly installed global cronus CLI...')
  execSync('cronus verify .', { stdio: 'inherit', cwd: rootDir })

  // Step 5: Signoff
  console.log('\n📦 Step 5: Emitting delivery signoff...')
  execSync('cronus signoff "Autonomous Hourly Self-Evolution" .', { stdio: 'inherit', cwd: rootDir })

  console.log(`\n=============================================================`)
  console.log(`✨ Cronus successfully self-evolved, packaged, and reinstalled!`)
  console.log(`=============================================================\n`)
}

evolve().catch(err => {
  console.error('\n❌ Self-evolution cycle failed:', err)
  process.exit(1)
})
