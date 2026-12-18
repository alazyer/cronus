import fs from 'node:fs'
import path from 'node:path'
import childProcess from 'node:child_process'
import { atomicJSON, canonicalWorktree, digest, fileDigest, readJSON } from './native/storage.js'
import { isRecord, NativeDeliveryError, requireString } from './native/contracts.js'

export interface PluginFile {
  path: string
  content: string
}

interface InstallationRecord {
  schemaVersion: 1
  files: { path: string; digest: string }[]
}

export interface InstallationPreview {
  action: 'install' | 'uninstall'
  apply: boolean
  files: string[]
  changed: boolean
}

function readRecord(filename: string): InstallationRecord | undefined {
  if (!fs.existsSync(filename)) return undefined
  const data = readJSON(filename)
  if (!isRecord(data) || data.schemaVersion !== 1 || !Array.isArray(data.files)) {
    throw new NativeDeliveryError('INVALID_INSTALLATION', 'Unsupported installation record')
  }
  return {
    schemaVersion: 1,
    files: data.files.map((file: unknown) => {
      if (!isRecord(file)) throw new NativeDeliveryError('INVALID_INSTALLATION', 'Invalid installed file')
      return { path: requireString(file.path, 'file.path'), digest: requireString(file.digest, 'file.digest') }
    })
  }
}

function noSymlink(filename: string): void {
  let current = path.resolve(filename)
  while (true) {
    let stat: fs.Stats | undefined
    try { stat = fs.lstatSync(current) } catch (error) {
      if (!isRecord(error) || error.code !== 'ENOENT') throw error
    }
    if (stat?.isSymbolicLink()) {
      throw new NativeDeliveryError('INSTALL_CONFLICT', `Refusing symlinked installation target: ${filename}`)
    }
    const parent = path.dirname(current)
    if (parent === current) return
    current = parent
  }
}

function assertOwned(files: InstallationRecord['files']): void {
  for (const file of files) {
    noSymlink(file.path)
    if (!fs.existsSync(file.path) || fileDigest(file.path) !== file.digest) {
      throw new NativeDeliveryError('INSTALL_CONFLICT', `Installed file changed or disappeared: ${file.path}; preserve user changes and resolve manually`)
    }
  }
}

function lock(filename: string): () => void {
  fs.mkdirSync(path.dirname(filename), { recursive: true })
  try {
    fs.mkdirSync(filename)
  } catch (error) {
    if (isRecord(error) && error.code === 'EEXIST') throw new NativeDeliveryError('INSTALL_CONFLICT', 'Another installation is active or needs recovery')
    throw error
  }
  return () => fs.rmdirSync(filename)
}

export function installPluginFiles(
  files: PluginFile[], recordPath: string, apply = false
): InstallationPreview {
  noSymlink(recordPath)
  const normalized = files.map(file => ({ path: path.resolve(file.path), content: file.content }))
  if (normalized.length === 0 || new Set(normalized.map(f => f.path)).size !== normalized.length) {
    throw new NativeDeliveryError('INVALID_INSTALLATION', 'Installation requires unique explicit files')
  }
  const inspect = (): { previous: InstallationRecord | undefined; changed: boolean } => {
    const previous = readRecord(recordPath)
    if (previous) {
      if (previous.files.length !== normalized.length || previous.files.some(f => !normalized.some(n => n.path === f.path))) {
        throw new NativeDeliveryError('INSTALL_CONFLICT', 'Installation layout changed; uninstall the previous layout first')
      }
      assertOwned(previous.files)
    }
    for (const file of normalized) {
      noSymlink(file.path)
      if (!previous && fs.existsSync(file.path)) {
        throw new NativeDeliveryError('INSTALL_CONFLICT', `Target already exists and is not owned by Cronus: ${file.path}`)
      }
    }
    return {
      previous,
      changed: !previous || normalized.some(f => previous.files.find(p => p.path === f.path)?.digest !== digest(f.content))
    }
  }
  const inspected = inspect()
  const preview: InstallationPreview = { action: 'install', apply, files: normalized.map(f => f.path), changed: inspected.changed }
  if (!apply || !inspected.changed) return preview
  const unlock = lock(`${recordPath}.lock`)
  const backups = new Map<string, string>()
  const created: string[] = []
  const temps: string[] = []
  try {
    const current = inspect()
    if (!current.changed) return { ...preview, changed: false }
    for (const file of normalized) {
      if (fs.existsSync(file.path)) backups.set(file.path, fs.readFileSync(file.path, 'utf8'))
      else created.push(file.path)
      fs.mkdirSync(path.dirname(file.path), { recursive: true })
      const temp = `${file.path}.cronus-install.tmp`
      fs.writeFileSync(temp, file.content, { flag: 'wx', mode: 0o600 })
      temps.push(temp)
      fs.renameSync(temp, file.path)
    }
    atomicJSON(recordPath, {
      schemaVersion: 1, files: normalized.map(file => ({ path: file.path, digest: digest(file.content) }))
    })
    return preview
  } catch (error) {
    for (const temp of temps) if (fs.existsSync(temp)) fs.unlinkSync(temp)
    for (const file of normalized) {
      if (!fs.existsSync(file.path) || fileDigest(file.path) !== digest(file.content)) continue
      const backup = backups.get(file.path)
      if (backup !== undefined) fs.writeFileSync(file.path, backup)
      else if (created.includes(file.path)) fs.unlinkSync(file.path)
    }
    throw error
  } finally {
    unlock()
  }
}

export function uninstallPluginFiles(recordPath: string, expectedFiles: string[], apply = false): InstallationPreview {
  noSymlink(recordPath)
  const record = readRecord(recordPath)
  if (!record) return { action: 'uninstall', apply, files: [], changed: false }
  const expected = expectedFiles.map(filename => path.resolve(filename))
  if (record.files.length !== expected.length || record.files.some(file => !expected.includes(file.path))) {
    throw new NativeDeliveryError('INSTALL_CONFLICT', 'Recorded file layout does not match the selected host installation')
  }
  assertOwned(record.files)
  const preview: InstallationPreview = { action: 'uninstall', apply, files: record.files.map(f => f.path), changed: true }
  if (!apply) return preview
  const unlock = lock(`${recordPath}.lock`)
  const removed: { path: string; content: string }[] = []
  try {
    const current = readRecord(recordPath)
    if (!current) throw new NativeDeliveryError('INSTALL_CONFLICT', 'Installation record changed')
    assertOwned(current.files)
    if (JSON.stringify(current) !== JSON.stringify(record)) throw new NativeDeliveryError('INSTALL_CONFLICT', 'Installation record changed')
    for (const file of current.files) {
      const content = fs.readFileSync(file.path, 'utf8')
      fs.unlinkSync(file.path)
      removed.push({ path: file.path, content })
    }
    fs.unlinkSync(recordPath)
    return preview
  } catch (error) {
    for (const file of removed) {
      if (!fs.existsSync(file.path)) fs.writeFileSync(file.path, file.content, { flag: 'wx', mode: 0o600 })
    }
    throw error
  } finally {
    unlock()
  }
}

type Host = 'pi' | 'opencode' | 'copilot'
type Scope = 'project' | 'user'
interface Options {
  host: Host
  scope: Scope
  apply: boolean
  project?: string
  configDir?: string
  hostVersion?: string
}

export const PLUGIN_HELP = `cronus plugin install|uninstall|doctor pi|opencode|copilot [options]
  --project <worktree>     Pi/OpenCode project scope (default: current worktree)
  --scope user            User scope; required for Pi/OpenCode, default for Copilot
  --config-dir <directory>
                          Pi agent directory / OpenCode config directory /
                          COPILOT_HOME override
  --host-version <version>
                          OpenCode only: select exact available version when
                          the executable cannot be probed
  --apply                 Write/remove owned files; default is read-only preview
Copilot delegates plugin lifecycle to the Copilot CLI plugin manager. Its
plugin scope is user-level; --config-dir overrides COPILOT_HOME.
Doctor checks native ownership/runtime, or the Copilot plugin manager state.
No host upgrade, credentials or model loop.`

const openCodeV2Version = '2.5.1'
const versions: Record<Host, readonly string[]> = {
  pi: ['1.5.1'], opencode: ['1.19.3', openCodeV2Version], copilot: ['1.0.106']
}

function invalid(message: string): never {
  throw new NativeDeliveryError('INVALID_INSTALLATION', message + '\n' + PLUGIN_HELP)
}

function parse(args: string[]): { action: 'install' | 'uninstall' | 'doctor'; options: Options } {
  const action = args[0]
  if (action !== 'install' && action !== 'uninstall' && action !== 'doctor') invalid('Expected install, uninstall or doctor')
  const host = args[1]
  if (host !== 'pi' && host !== 'opencode' && host !== 'copilot') invalid('Expected pi, opencode or copilot')
  const options: Options = {
    host,
    scope: host === 'copilot' ? 'user' : 'project',
    apply: false
  }
  const seen = new Set<string>()
  for (let i = 2; i < args.length; i++) {
    const flag = args[i]!
    if (seen.has(flag)) invalid(`Duplicate option: ${flag}`)
    seen.add(flag)
    if (flag === '--apply') { options.apply = true; continue }
    const value = args[++i]
    if (!value || value.startsWith('--')) invalid(`Missing value for ${flag}`)
    if (flag === '--scope') {
      if (value !== 'project' && value !== 'user') invalid('Unknown installation scope')
      options.scope = value
    } else if (flag === '--project') options.project = value
    else if (flag === '--config-dir') options.configDir = value
    else if (flag === '--host-version') options.hostVersion = value
    else invalid(`Unknown option: ${flag}`)
  }
  if (action === 'doctor' && options.apply) invalid('Doctor is read-only; do not use --apply')
  if (options.hostVersion && (host !== 'opencode' || action === 'uninstall' || !versions.opencode.includes(options.hostVersion))) {
    invalid('--host-version requires install or doctor for an exact available OpenCode version')
  }
  if (host === 'copilot') {
    if (options.scope !== 'user' || options.project) {
      invalid('Copilot plugins use user scope; omit --project and use --config-dir only to override COPILOT_HOME')
    }
  } else if ((options.scope === 'project' && options.configDir)
    || (options.scope === 'user' && (!options.configDir || options.project))) {
    invalid('Pi/OpenCode require project scope or explicit --scope user --config-dir <native-directory>')
  }
  return { action, options }
}

function directory(filename: string): string {
  const root = fs.realpathSync(filename)
  if (!fs.statSync(root).isDirectory()) invalid(`Not a native configuration directory: ${filename}`)
  return root
}

function layout(options: Options, cwd: string) {
  const root = options.scope === 'project'
    ? canonicalWorktree(path.resolve(cwd, options.project ?? '.'))
    : directory(path.resolve(cwd, options.configDir!))
  const pluginDir = options.scope === 'project'
    ? path.join(root, options.host === 'pi' ? '.pi/extensions' : '.opencode/plugins')
    : path.join(root, options.host === 'pi' ? 'extensions' : 'plugins')
  const module = path.join(pluginDir, 'cronus.js')
  return {
    module, record: path.join(root, '.cronus/plugins', options.host, 'installation.json'),
    targets: [module], activation: { executable: options.host, args: [], discovery: pluginDir }
  }
}

function payload(host: Host, target: ReturnType<typeof layout>, assetDirectories: string[], hostVersion?: string): PluginFile[] {
  const asset = host === 'opencode' && hostVersion === openCodeV2Version ? 'index-v2.mjs' : 'index.mjs'
  const filename = assetDirectories.map(root => path.join(root, host, asset)).find(file => fs.existsSync(file))
  if (!filename) throw new NativeDeliveryError('MISSING_PLUGIN_ASSET', `Missing bundled ${host} asset; distribute plugins/ with the CLI or build all native packages`)
  return [{ path: target.module, content: fs.readFileSync(filename, 'utf8') }]
}

function probeVersion(host: Host, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const probe = childProcess.spawnSync(host, ['--version'], { encoding: 'utf8', timeout: 5000, env })
  const line = probe.status === 0 ? (probe.stdout.split('\n')[0] ?? '').trim() : undefined
  return line === undefined ? undefined : host === 'copilot'
    ? line.match(/^GitHub Copilot CLI (\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\.?$/)?.[1]
    : line.match(/^(?:(?:pi|opencode)\s+)?v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/)?.[1]
}

function runtimeCompatible(host: Host): boolean {
  const [major = 0, minor = 0] = process.versions.node.split('.').map(Number)
  if (host === 'pi') return major > 22 || (major === 22 && minor >= 19)
  return major >= 20
}

interface CopilotPluginAsset {
  directory: string
  name: string
  version: string
}

interface InstalledCopilotPlugin {
  name: string
  version?: string
  enabled?: boolean
}

function copilotPluginAsset(assetDirectories: string[]): CopilotPluginAsset {
  const directory = assetDirectories
    .map(root => path.join(root, 'copilot/plugin'))
    .find(candidate => fs.existsSync(path.join(candidate, 'plugin.json')))
  if (!directory) {
    throw new NativeDeliveryError('MISSING_PLUGIN_ASSET', 'Missing bundled Copilot Agent Plugin; distribute plugins/copilot/plugin with the CLI')
  }
  const manifest = readJSON(path.join(directory, 'plugin.json'))
  if (!isRecord(manifest) || manifest.name !== 'cronus' || typeof manifest.version !== 'string') {
    throw new NativeDeliveryError('MISSING_PLUGIN_ASSET', 'Bundled Copilot Agent Plugin manifest must declare Cronus name and version')
  }
  return { directory: path.resolve(directory), name: manifest.name, version: manifest.version }
}

function copilotEnvironment(options: Options, cwd: string): NodeJS.ProcessEnv {
  return options.configDir
    ? { ...process.env, COPILOT_HOME: path.resolve(cwd, options.configDir) }
    : process.env
}

function runCopilot(args: string[], options: Options, cwd: string): string {
  const env = copilotEnvironment(options, cwd)
  const result = childProcess.spawnSync('copilot', args, { cwd, env, encoding: 'utf8' })
  if (result.error) {
    throw new NativeDeliveryError('COPILOT_PLUGIN_COMMAND_FAILED', `Could not run copilot ${args.join(' ')}: ${result.error.message}`)
  }
  if (result.status !== 0) {
    const detail = result.stderr?.trim() || result.stdout?.trim()
    throw new NativeDeliveryError(
      'COPILOT_PLUGIN_COMMAND_FAILED',
      `copilot ${args.join(' ')} failed${result.status === null ? '' : ` with exit code ${result.status}`}${detail ? `: ${detail}` : ''}`
    )
  }
  return result.stdout ?? ''
}

function installedCopilotPlugins(options: Options, cwd: string): InstalledCopilotPlugin[] {
  const output = runCopilot(['plugin', 'list', '--json'], options, cwd)
  let parsed: unknown
  try {
    parsed = JSON.parse(output)
  } catch {
    throw new NativeDeliveryError('COPILOT_PLUGIN_COMMAND_FAILED', 'copilot plugin list --json returned invalid JSON')
  }
  if (!Array.isArray(parsed)) {
    throw new NativeDeliveryError('COPILOT_PLUGIN_COMMAND_FAILED', 'copilot plugin list --json did not return a plugin array')
  }
  return parsed.map((entry: unknown) => {
    if (!isRecord(entry) || typeof entry.name !== 'string') {
      throw new NativeDeliveryError('COPILOT_PLUGIN_COMMAND_FAILED', 'copilot plugin list --json returned an invalid plugin entry')
    }
    return {
      name: entry.name,
      ...(typeof entry.version === 'string' ? { version: entry.version } : {}),
      ...(typeof entry.enabled === 'boolean' ? { enabled: entry.enabled } : {})
    }
  })
}

function assertCopilotVersion(options: Options, cwd: string): string {
  const version = probeVersion('copilot', copilotEnvironment(options, cwd))
  if (!version) {
    throw new NativeDeliveryError('HOST_UNAVAILABLE', 'Copilot CLI is missing or its version could not be read')
  }
  if (!versions.copilot.includes(version)) {
    throw new NativeDeliveryError('UNSUPPORTED_HOST_VERSION', `Unsupported Copilot CLI version ${version}; expected ${versions.copilot[0]}`)
  }
  return version
}

function copilotPluginCommand(
  action: 'install' | 'uninstall' | 'doctor',
  options: Options,
  context: { cwd: string; assetDirectories: string[] }
) {
  const asset = copilotPluginAsset(context.assetDirectories)
  const command = action === 'uninstall'
    ? ['copilot', 'plugin', 'uninstall', asset.name]
    : ['copilot', 'plugin', 'install', asset.directory]
  const base = {
    host: 'copilot' as const,
    scope: 'user' as const,
    supportedHostVersion: versions.copilot[0],
    plugin: { name: asset.name, version: asset.version, directory: asset.directory },
    activation: { executable: 'copilot', args: [] }
  }

  if (action === 'install') {
    const preview = { ...base, action, apply: options.apply, changed: true, command }
    if (!options.apply) return preview
    const hostVersion = assertCopilotVersion(options, context.cwd)
    const output = runCopilot(command.slice(1), options, context.cwd).trim()
    return { ...preview, hostVersion, installed: true, ...(output ? { output } : {}) }
  }

  if (action === 'uninstall') {
    const preview = { ...base, action, apply: options.apply, changed: true, command }
    if (!options.apply) return preview
    const output = runCopilot(command.slice(1), options, context.cwd).trim()
    return { ...preview, installed: false, ...(output ? { output } : {}) }
  }

  const issues: string[] = []
  const hostVersion = probeVersion('copilot', copilotEnvironment(options, context.cwd))
  if (!hostVersion) issues.push('Copilot CLI is missing or its version could not be read')
  else if (!versions.copilot.includes(hostVersion)) {
    issues.push(`Unsupported host version ${hostVersion}; expected exact pin ${versions.copilot[0]}`)
  }

  let plugin: InstalledCopilotPlugin | undefined
  try {
    plugin = installedCopilotPlugins(options, context.cwd).find(entry => entry.name === asset.name)
  } catch (error) {
    if (!(error instanceof NativeDeliveryError)) throw error
    issues.push(error.message)
  }
  const installed = plugin !== undefined
  const updateAvailable = plugin !== undefined && plugin.version !== asset.version
  if (!installed && !issues.some(issue => issue.startsWith('copilot plugin list'))) {
    issues.push('Cronus Copilot plugin is not installed')
  }
  if (plugin && updateAvailable) {
    issues.push(`Installed Cronus plugin version ${plugin.version ?? 'unknown'} differs from bundled version ${asset.version}`)
  }
  if (plugin?.enabled === false) issues.push('Cronus Copilot plugin is installed but disabled')
  if (!runtimeCompatible('copilot')) issues.push(`Current Node ${process.versions.node} is unsupported; Cronus does not upgrade it`)

  const remediation = !installed
    ? ['cronus', 'plugin', 'install', 'copilot', ...(options.configDir ? ['--config-dir', options.configDir] : []), '--apply']
        .map(arg => /^[a-zA-Z0-9_./:-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`)
        .join(' ')
    : plugin?.enabled === false
      ? 'copilot plugin enable cronus'
      : updateAvailable ? 'copilot plugin update cronus' : undefined

  return {
    ...base, action: 'doctor' as const, ok: issues.length === 0, installed, updateAvailable,
    hostVersion: hostVersion ?? null, nodeVersion: process.versions.node,
    assurance: 'Copilot plugin-manager state and exact CLI version; MCP server and hook behavior is not probed',
    issues, ...(remediation ? { remediation } : {})
  }
}

export function nativePluginCommand(
  args: string[], context: { cwd: string; assetDirectories: string[] }
) {
  const { action, options } = parse(args)
  if (options.host === 'copilot') return copilotPluginCommand(action, options, context)
  const target = layout(options, context.cwd)
  const base = {
    host: options.host, scope: options.scope,
    ...(options.host === 'opencode'
      ? { supportedHostVersions: versions.opencode }
      : { supportedHostVersion: versions[options.host][0] }),
    activation: target.activation
  }
  if (action === 'uninstall') return {
    ...base, ...uninstallPluginFiles(target.record, target.targets, options.apply)
  }
  const hostVersion = options.host === 'opencode' || action === 'doctor' ? probeVersion(options.host) : undefined
  const issues: string[] = []
  if (options.host === 'opencode') {
    if (hostVersion && !versions.opencode.includes(hostVersion)) issues.push(`Unsupported host version ${hostVersion}; available exact versions: ${versions.opencode.join(', ')}`)
    if (hostVersion && options.hostVersion && hostVersion !== options.hostVersion) issues.push(`Requested host version ${options.hostVersion} does not match detected version ${hostVersion}`)
    if (!hostVersion && !options.hostVersion) issues.push('Host version probe failed or executable is missing; select an exact version with --host-version')
    if (action === 'install' && issues.length) invalid(issues.join('; '))
  }
  const selectedVersion = hostVersion ?? options.hostVersion
  const canSelect = options.host !== 'opencode' || (!!selectedVersion && versions.opencode.includes(selectedVersion)
    && (!options.hostVersion || !hostVersion || options.hostVersion === hostVersion))
  const files = canSelect ? payload(options.host, target, context.assetDirectories, selectedVersion) : undefined
  if (action === 'install') return {
    ...base, ...installPluginFiles(files!, target.record, options.apply),
    note: 'Files only; restart the selected native host and run plugin doctor. Existing host settings are not merged or overwritten.'
  }
  let installed = false
  let updateAvailable = false
  let remediation: string | undefined
  try {
    const preview = installPluginFiles(files ?? target.targets.map(file => ({ path: file, content: '' })), target.record)
    installed = fs.existsSync(target.record)
    updateAvailable = !!files && installed && preview.changed
    if (!installed) issues.push('Cronus-owned installation is missing')
    if (updateAvailable) issues.push('Installed payload differs from this distribution; preview install to update')
    if (files && (!installed || updateAvailable)) {
      remediation = ['cronus', 'plugin', 'install', ...args.slice(1), '--apply']
        .map(arg => /^[a-zA-Z0-9_./:-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`)
        .join(' ')
    }
  } catch (error) {
    if (!(error instanceof NativeDeliveryError) || !['INSTALL_CONFLICT', 'INVALID_INSTALLATION'].includes(error.code)) throw error
    issues.push(error.message)
  }
  if (!hostVersion && (options.host !== 'opencode' || options.hostVersion)) issues.push('Host version probe failed or executable is missing; inspect the native host separately')
  else if (hostVersion && options.host !== 'opencode' && !versions[options.host].includes(hostVersion)) issues.push(`Unsupported host version ${hostVersion}; expected exact pin ${versions[options.host][0]}`)
  if (!runtimeCompatible(options.host)) issues.push(`Current Node ${process.versions.node} is unsupported; Cronus does not upgrade it`)
  return {
    ...base, action: 'doctor' as const, ok: issues.length === 0, installed, updateAvailable,
    hostVersion: hostVersion ?? null, nodeVersion: process.versions.node,
    assurance: 'Filesystem ownership and exact CLI version only; live hook behavior is not probed',
    files: target.targets, issues, ...(remediation ? { remediation } : {})
  }
}
