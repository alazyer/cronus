import assert from 'node:assert/strict'
import { execSync, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

async function pack() {
  console.log('🚀 [Packaging Engine] Starting distribution build & pack...')

  const rootDir = process.cwd()
  const version = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')).version
  const standaloneTarball = `cronus-${version}.tgz`
  const distDir = path.resolve(rootDir, 'dist')
  const distBinDir = path.resolve(distDir, 'bin')
  const distPackagesDir = path.resolve(distDir, 'packages')
  const stagingDir = path.resolve(distDir, 'pack-staging', 'cronus')

  fs.rmSync(stagingDir, { recursive: true, force: true })
  fs.rmSync(distPackagesDir, { recursive: true, force: true })
  fs.mkdirSync(distBinDir, { recursive: true })
  fs.mkdirSync(distPackagesDir, { recursive: true })
  fs.mkdirSync(path.join(stagingDir, 'bin'), { recursive: true })

  // 1. Compile all TypeScript packages
  console.log('\n📦 Step 1: Building workspace packages...')
  execSync('pnpm -r run build', { stdio: 'inherit', cwd: rootDir })

  // 2. Bundle standalone CLI executable
  console.log('\n🔨 Step 2: Creating standalone CLI bundle...')
  execSync('node scripts/bundle.js', { stdio: 'inherit', cwd: rootDir })

  // 3. Include self-contained native adapters alongside the native-first CLI.
  console.log(`\n🎁 Step 3: Generating standalone CLI distributable tarball (${standaloneTarball})...`)
  fs.copyFileSync(path.join(distBinDir, 'cronus.mjs'), path.join(stagingDir, 'bin', 'cronus.mjs'))
  fs.chmodSync(path.join(stagingDir, 'bin', 'cronus.mjs'), 0o755)
  const hosts = ['pi', 'opencode', 'copilot']
  for (const host of hosts) {
    const pluginDir = path.join(stagingDir, 'plugins', host)
    fs.mkdirSync(pluginDir, { recursive: true })
    fs.copyFileSync(path.join(distDir, 'plugins', host, 'index.mjs'), path.join(pluginDir, 'index.mjs'))
  }
  fs.cpSync(
    path.join(distDir, 'plugins/copilot/plugin'),
    path.join(stagingDir, 'plugins/copilot/plugin'),
    { recursive: true }
  )
  // Stage the @cronus/skills payload so `cronus skills` resolves skills.json +
  // skills/ next to bin/cronus.mjs in the distributable.
  fs.copyFileSync(path.join(rootDir, 'packages/cronus-skills/skills.json'), path.join(stagingDir, 'skills.json'))
  fs.cpSync(path.join(rootDir, 'packages/cronus-skills/skills'), path.join(stagingDir, 'skills'), { recursive: true })
  fs.copyFileSync(path.join(distDir, 'plugins/opencode/index-v2.mjs'), path.join(stagingDir, 'plugins/opencode/index-v2.mjs'))
  fs.mkdirSync(path.join(stagingDir, 'docs'), { recursive: true })
  for (const file of ['native-plugins.md', 'host-compatibility.md']) {
    fs.copyFileSync(path.join(rootDir, 'docs', file), path.join(stagingDir, 'docs', file))
  }
  fs.mkdirSync(path.join(stagingDir, 'templates'), { recursive: true })
  fs.copyFileSync(path.join(rootDir, 'templates', 'SPEC.md'), path.join(stagingDir, 'templates', 'SPEC.md'))

  if (fs.existsSync(path.resolve(rootDir, 'DISTRIBUTION.md'))) {
    fs.copyFileSync(path.resolve(rootDir, 'DISTRIBUTION.md'), path.join(stagingDir, 'README.md'))
    fs.copyFileSync(path.resolve(rootDir, 'DISTRIBUTION.md'), path.join(stagingDir, 'DISTRIBUTION.md'))
  }

  const standalonePkgJson = {
    name: 'cronus',
    version,
    description: 'Cronus native-first local delivery governance CLI and plugins',
    type: 'module',
    bin: {
      cronus: './bin/cronus.mjs'
    },
    files: ['bin/cronus.mjs', 'README.md', 'DISTRIBUTION.md', 'docs/native-plugins.md', 'docs/host-compatibility.md', 'templates/SPEC.md', ...hosts.map(host => `plugins/${host}/index.mjs`), 'plugins/opencode/index-v2.mjs', 'plugins/copilot/plugin', 'skills.json', 'skills'],
    engines: { node: '>=20' }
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
    'cronus-core',
    'cronus-pi',
    'cronus-opencode',
    'cronus-copilot',
    'cronus-skills'
  ]

  for (const pkg of packages) {
    const pkgDir = path.resolve(rootDir, 'packages', pkg)
    if (!fs.existsSync(pkgDir)) throw new Error(`Missing distribution package: ${pkg}`)
    execSync(`pnpm pack --pack-destination "${distPackagesDir}"`, {
      stdio: 'inherit',
      cwd: pkgDir
    })
  }

  // 5. Smoke test: Install and execute the current release in a clean temp environment.
  console.log(`\n🧪 Step 5: Smoke testing clean npm install of ${standaloneTarball}...`)
  const smoke = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-pack-')))
  try {
    const prefix = path.join(smoke, 'cli')
    execFileSync('npm', ['install', '-g', '--prefix', prefix, path.join(distPackagesDir, standaloneTarball), '--ignore-scripts', '--no-audit', '--no-fund'], { stdio: 'pipe' })
    assert.equal(JSON.parse(fs.readFileSync(path.join(prefix, 'lib/node_modules/cronus/package.json'), 'utf8')).version, version)
    assert.ok(fs.existsSync(path.join(prefix, 'lib/node_modules/cronus/templates/SPEC.md')), 'Packaged CLI must include templates/SPEC.md')
    const installedCronusBin = path.join(prefix, 'bin', 'cronus')
    const worktree = path.join(smoke, 'worktree')
    fs.mkdirSync(path.join(worktree, '.git'), { recursive: true })
    fs.writeFileSync(path.join(worktree, 'package.json'), '{"type":"commonjs"}')
    fs.writeFileSync(path.join(worktree, 'index.ts'), 'export const value: number = 2;\n')
    const hostBin = path.join(smoke, 'host-bin')
    fs.mkdirSync(hostBin)
    const openCodeProbe = path.join(hostBin, 'opencode')
    fs.writeFileSync(openCodeProbe, '#!/bin/sh\nprintf "1.19.3\\n"\n', { mode: 0o755 })
    const copilotProbe = path.join(hostBin, 'copilot')
    fs.writeFileSync(copilotProbe, `#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
const args = process.argv.slice(2)
const state = path.join(process.env.COPILOT_HOME, 'plugins.json')
const read = () => fs.existsSync(state) ? JSON.parse(fs.readFileSync(state, 'utf8')) : []
if (args[0] === '--version') console.log('GitHub Copilot CLI 1.0.106')
else if (args[0] !== 'plugin') process.exit(2)
else if (args[1] === 'list') console.log(JSON.stringify(read()))
else if (args[1] === 'install') {
  const manifest = JSON.parse(fs.readFileSync(path.join(args[2], 'plugin.json'), 'utf8'))
  fs.mkdirSync(path.dirname(state), { recursive: true })
  fs.writeFileSync(state, JSON.stringify([...read().filter(plugin => plugin.name !== manifest.name), { name: manifest.name, version: manifest.version, enabled: true }]))
}
else if (args[1] === 'uninstall') {
  fs.mkdirSync(path.dirname(state), { recursive: true })
  fs.writeFileSync(state, JSON.stringify(read().filter(plugin => plugin.name !== args[2])))
}
else process.exit(2)
`, { mode: 0o755 })
    const copilotHome = path.join(smoke, 'copilot-home')
    const invoke = args => execFileSync(installedCronusBin, args, { encoding: 'utf8', cwd: worktree, env: { ...process.env, COPILOT_HOME: copilotHome, PATH: `${hostBin}${path.delimiter}${process.env.PATH ?? ''}` } })
    assert.ok(invoke(['--help']).includes('Native-first'), 'Native-first CLI help must be available')
    assert.equal(JSON.parse(invoke(['skills', 'list', '--json'])).ok, true)
    for (const host of ['pi', 'opencode', 'copilot']) {
      const args = host === 'copilot'
        ? ['plugin', 'install', host]
        : ['plugin', 'install', host, '--project', worktree, ...(host === 'opencode' ? ['--host-version', '1.19.3'] : [])]
      const preview = JSON.parse(invoke(args))
      assert.equal(preview.apply, false)
      if (host === 'copilot') {
        assert.deepEqual(preview.command.slice(0, 3), ['copilot', 'plugin', 'install'])
        const installed = JSON.parse(invoke([...args, '--apply']))
        assert.equal(installed.installed, true)
        assert.equal(JSON.parse(invoke(['plugin', 'doctor', 'copilot'])).ok, true)
        invoke(['plugin', 'uninstall', 'copilot', '--apply'])
        assert.throws(
          () => invoke(['plugin', 'doctor', 'copilot']),
          err => err.status === 1 && JSON.parse(err.stdout).installed === false
        )
        continue
      }
      assert.equal(fs.existsSync(preview.files[0]), false)
      const installed = JSON.parse(invoke([...args, '--apply']))
      assert.equal(fs.readFileSync(installed.files[0], 'utf8'), fs.readFileSync(path.join(distDir, 'plugins', host, 'index.mjs'), 'utf8'))
      if (host === 'pi') {
        const sdk = path.join(rootDir, 'packages/cronus-pi/node_modules/@earendil-works/pi-coding-agent')
        const entry = JSON.parse(fs.readFileSync(path.join(sdk, 'package.json'), 'utf8')).exports['.'].import
        const { discoverAndLoadExtensions } = await import(pathToFileURL(path.resolve(sdk, entry)).href)
        const agent = path.join(smoke, 'pi-agent')
        fs.mkdirSync(agent)
        const loaded = await discoverAndLoadExtensions([], worktree, agent)
        assert.deepEqual(loaded.errors, [])
        assert.equal(loaded.extensions.length, 1)
        assert.ok(loaded.extensions[0].commands.has('cronus'))
      }
      invoke(['plugin', 'uninstall', host, '--project', worktree, '--apply'])
      assert.equal(fs.existsSync(installed.files[0]), false)
    }
    fs.writeFileSync(openCodeProbe, '#!/bin/sh\nprintf "2.5.1\\n"\n')
    const v2Args = ['plugin', 'install', 'opencode', '--project', worktree]
    const v2 = JSON.parse(invoke([...v2Args, '--apply']))
    assert.equal(fs.readFileSync(v2.files[0], 'utf8'), fs.readFileSync(path.join(distDir, 'plugins/opencode/index-v2.mjs'), 'utf8'))
    invoke(['plugin', 'uninstall', 'opencode', '--project', worktree, '--apply'])
    for (const host of hosts) {
      const fixture = path.join(smoke, host)
      fs.mkdirSync(fixture)
      fs.writeFileSync(path.join(fixture, 'package.json'), '{"private":true}')
      execFileSync('npm', ['install', '--offline', '--prefix', fixture, path.join(distPackagesDir, `cronus-${host}-${version}.tgz`), '--workspaces=false', '--ignore-scripts', '--no-audit', '--no-fund'], { stdio: 'pipe' })
      const packageDir = path.join(fixture, 'node_modules/@cronus', host)
      const metadata = JSON.parse(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf8'))
      assert.equal(metadata.version, version)
      assert.deepEqual(Object.keys(metadata.dependencies ?? {}), [], `${host} must not resolve private runtime dependencies`)
      if (host === 'copilot') {
        assert.equal(JSON.parse(fs.readFileSync(path.join(packageDir, 'plugin/plugin.json'), 'utf8')).name, 'cronus')
        assert.ok(fs.existsSync(path.join(packageDir, 'plugin/mcp.json')))
        assert.ok(fs.existsSync(path.join(packageDir, 'plugin/com.github.copilot/hooks/hooks.json')))
        assert.ok(fs.existsSync(path.join(packageDir, 'plugin/server/index.mjs')))
        assert.equal(fs.existsSync(path.join(packageDir, 'plugin/com.github.copilot/extensions')), false)
      }
      const module = await import(pathToFileURL(path.join(packageDir, 'dist/index.js')).href)
      assert.equal(typeof module.default, 'function')
      if (host === 'opencode') {
        const v2 = await import(pathToFileURL(path.join(packageDir, 'dist/v2.js')).href)
        assert.equal(v2.default?.id, 'cronus')
        assert.equal(typeof v2.default?.setup, 'function')
        execFileSync(process.execPath, ['--input-type=module', '-e',
          `import plugin from '@cronus/opencode/server'; if (plugin?.id !== 'cronus' || typeof plugin.setup !== 'function') throw new Error('Invalid v2 server export')`
        ], { cwd: fixture, stdio: 'pipe' })
      }
    }
    console.log('Clean installed CLI previews/applies/uninstalls native files without legacy config or model initialization; installed Pi asset autodiscovers in a CommonJS project. All four adapter tarballs install offline and import without workspace runtime dependencies.')
  } finally {
    fs.rmSync(smoke, { recursive: true, force: true })
  }

  const generatedTarballs = fs.readdirSync(distPackagesDir).filter(f => f.endsWith(`-${version}.tgz`))

  console.log('\n==================================================')
  console.log('✅ Packaging complete! Ready for Cronus distribution.')
  console.log('==================================================')
  console.log(`📁 Standalone Executable: dist/bin/cronus.mjs`)
  console.log(`📦 Primary Tarball (no private registry): dist/packages/${standaloneTarball}`)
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
