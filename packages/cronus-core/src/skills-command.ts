import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { resolveSkillsPayload } from './skills-payload.js'
import type { SkillsPayload } from './skills-payload.js'
import { SKILLS_CHANNELS, channelSkillsRoot } from './skills-channels.js'
import type { SkillsChannel } from './skills-channels.js'
import { readSkillsLockfile, skillsLockfilePath, upsertLockEntry, writeSkillsLockfile } from './skills-lock.js'
import type { SkillsLockEntry, SkillsLockfile } from './skills-lock.js'

export const SKILLS_HELP = `cronus skills list|install|uninstall [ids...] [options]
  list [--host <id>] [--json]
                          Cross-harness inventory: installed skills compared by
                          content hash (up-to-date/drift), foreign directories
                          reported untouched, manifest skills absent everywhere
                          listed as not installed
  install <id>... [--host <id>] [--json]
                          Copy skill directories from the @cronus/skills payload
                          into each channel (copy, never symlink); idempotent;
                          core-tier skills on plugin-capable hosts warn that the
                          plugin already ships them
  uninstall <id>... [--host <id>] [--json]
                          Remove only lockfile-owned entries; foreign skills are
                          never modified
  --host <id>             Restrict to one channel: claude-code, opencode, pi
  --json                  Emit machine-readable JSON
Harness skills directories are disposable caches of the package; the CLI is
the only writer allowed to touch Cronus-owned entries.`

export class SkillsCommandError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'SkillsCommandError'
    this.code = code
  }
}

export interface SkillsManifest {
  schemaVersion: number
  skills: Array<{ id: string; tier: string; description: string; provenance: { origin: string; license: string; vendoredAt: string } }>
}

export interface SkillsContext {
  payload?: SkillsPayload
  env?: NodeJS.ProcessEnv
  home?: string
  channels?: readonly SkillsChannel[]
}

interface ParsedCommand {
  sub: 'list' | 'install' | 'uninstall'
  ids: string[]
  host?: string
  json: boolean
}

function manifest(payload: SkillsPayload): SkillsManifest {
  let parsed: unknown
  try {
    parsed = JSON.parse(fs.readFileSync(payload.manifestPath, 'utf8'))
  } catch (error) {
    throw new SkillsCommandError('INVALID_SKILLS_MANIFEST', `Skills manifest at ${payload.manifestPath} is not valid JSON: ${(error as Error).message}`)
  }
  const record = parsed as Partial<SkillsManifest>
  if (typeof parsed !== 'object' || parsed === null || record.schemaVersion !== 1 || !Array.isArray(record.skills)) {
    throw new SkillsCommandError('INVALID_SKILLS_MANIFEST', `Skills manifest at ${payload.manifestPath} must declare schemaVersion 1 and a skills array`)
  }
  for (const skill of record.skills) {
    if (typeof skill?.id !== 'string' || (skill.tier !== 'core' && skill.tier !== 'optional') || typeof skill.description !== 'string') {
      throw new SkillsCommandError('INVALID_SKILLS_MANIFEST', `Skills manifest entry is malformed: ${JSON.stringify(skill)}`)
    }
  }
  return parsed as SkillsManifest
}

export function parseSkillsCommand(args: string[]): ParsedCommand {
  const sub = args[0]
  if (sub !== 'list' && sub !== 'install' && sub !== 'uninstall') {
    throw new SkillsCommandError('USAGE', `Expected list, install or uninstall\n${SKILLS_HELP}`)
  }
  const parsed: ParsedCommand = { sub, ids: [], json: false }
  for (let i = 1; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--json') parsed.json = true
    else if (arg === '--host') {
      const value = args[++i]
      if (!value || value.startsWith('--')) throw new SkillsCommandError('USAGE', `Missing value for --host\n${SKILLS_HELP}`)
      parsed.host = value
    } else if (arg.startsWith('--')) {
      throw new SkillsCommandError('USAGE', `Unknown option: ${arg}\n${SKILLS_HELP}`)
    } else {
      parsed.ids.push(arg)
    }
  }
  if (parsed.sub !== 'list' && parsed.ids.length === 0) {
    throw new SkillsCommandError('USAGE', `${sub} requires at least one skill id\n${SKILLS_HELP}`)
  }
  return parsed
}

export function contentHash(dir: string): string {
  const files: string[] = []
  const walk = (current: string, prefix: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(path.join(current, entry.name), relative)
      else if (entry.isFile() || entry.isSymbolicLink()) files.push(relative)
    }
  }
  walk(dir, '')
  files.sort()
  const hash = createHash('sha256')
  for (const relative of files) {
    hash.update(relative)
    hash.update('\0')
    hash.update(fs.readFileSync(path.join(dir, relative)))
    hash.update('\0')
  }
  return hash.digest('hex')
}

function channelsFor(context: SkillsContext, host?: string): readonly SkillsChannel[] {
  const channels = context.channels ?? SKILLS_CHANNELS
  if (host === undefined) return channels
  const channel = channels.find(candidate => candidate.id === host)
  if (!channel) {
    throw new SkillsCommandError('UNKNOWN_CHANNEL', `Unknown skills channel: ${host}. Known channels: ${channels.map(entry => entry.id).join(', ')}`)
  }
  return [channel]
}

function targetsFor(context: SkillsContext, channel: SkillsChannel): { root: string; lockPath: string; lockfile: SkillsLockfile } {
  const root = channelSkillsRoot(channel, context.env, context.home)
  const lockPath = skillsLockfilePath(context.env, context.home)
  return { root, lockPath, lockfile: readSkillsLockfile(lockPath) }
}

export interface SkillsListResult {
  ok: true
  action: 'list'
  channels: Array<{
    channel: string
    displayName: string
    root: string
    installed: Array<{ skillId: string; status: 'up-to-date' | 'drift' | 'missing'; installedHash: string | null; currentHash: string | null }>
    foreign: string[]
  }>
  notInstalled: string[]
}

export function skillsList(context: SkillsContext = {}, host?: string): SkillsListResult {
  const payload = context.payload ?? resolveSkillsPayload()
  const loaded = manifest(payload)
  const ownedAnywhere = new Set<string>()
  const channels = channelsFor(context, host).map(channel => {
    const { root, lockfile } = targetsFor(context, channel)
    const entries = lockfile.skills.filter(entry => entry.host === channel.id)
    for (const entry of entries) ownedAnywhere.add(entry.skillId)
    const ownedDirs = new Set(entries.map(entry => entry.dir))
    const installed = entries.map(entry => {
      const currentHash = fs.existsSync(entry.dir) ? contentHash(entry.dir) : null
      return {
        skillId: entry.skillId,
        status: currentHash === null ? 'missing' as const
          : currentHash === entry.contentHash ? 'up-to-date' as const : 'drift' as const,
        installedHash: currentHash === null ? null : entry.contentHash,
        currentHash
      }
    })
    const foreign = fs.existsSync(root)
      ? fs.readdirSync(root, { withFileTypes: true })
          .filter(entry => entry.isDirectory() && !ownedDirs.has(path.join(root, entry.name)))
          .map(entry => entry.name)
          .sort()
      : []
    return { channel: channel.id, displayName: channel.displayName, root, installed, foreign }
  })
  const installedEverywhere = new Set([...ownedAnywhere])
  const notInstalled = loaded.skills.map(skill => skill.id).filter(id => !installedEverywhere.has(id)).sort()
  return { ok: true, action: 'list', channels, notInstalled }
}

export interface SkillsInstallResult {
  ok: true
  action: 'install'
  installed: Array<{ skillId: string; channel: string; dir: string; contentHash: string; warnings: string[] }>
}

export function skillsInstall(ids: string[], context: SkillsContext = {}, host?: string): SkillsInstallResult {
  const payload = context.payload ?? resolveSkillsPayload()
  const loaded = manifest(payload)
  for (const id of ids) {
    if (!loaded.skills.some(skill => skill.id === id)) {
      throw new SkillsCommandError('UNKNOWN_SKILL', `Unknown skill id: ${id}. Manifest skills: ${loaded.skills.map(skill => skill.id).join(', ')}`)
    }
    if (!fs.existsSync(path.join(payload.skillsRoot, id))) {
      throw new SkillsCommandError('MISSING_SKILL_PAYLOAD', `Skill ${id} is declared in the manifest but missing from the payload at ${payload.skillsRoot}`)
    }
  }
  const installed: SkillsInstallResult['installed'] = []
  for (const channel of channelsFor(context, host)) {
    const { root, lockPath, lockfile } = targetsFor(context, channel)
    let changed = false
    for (const id of ids) {
      const source = path.join(payload.skillsRoot, id)
      const target = path.join(root, id)
      const owned = lockfile.skills.find(entry => entry.skillId === id && entry.host === channel.id)
      if (!owned && fs.existsSync(target)) {
        throw new SkillsCommandError('FOREIGN_SKILL_DIR', `Refusing to overwrite unowned directory ${target}; remove it manually or uninstall first`)
      }
      const warnings: string[] = []
      const skill = loaded.skills.find(entry => entry.id === id)!
      if (skill.tier === 'core' && channel.pluginCapable) {
        warnings.push(`core skill ${id} installed to ${channel.displayName}; the Cronus ${channel.id} plugin already ships core skills`)
      }
      if (owned && owned.dir !== target && fs.existsSync(owned.dir)) {
        fs.rmSync(owned.dir, { recursive: true, force: true })
      }
      fs.rmSync(target, { recursive: true, force: true })
      fs.mkdirSync(root, { recursive: true })
      fs.cpSync(source, target, { recursive: true, force: true })
      const hash = contentHash(target)
      if (hash !== contentHash(source)) {
        throw new SkillsCommandError('COPY_HASH_MISMATCH', `Copied skill ${id} to ${target} but the content hash differs from ${source}`)
      }
      const entry: SkillsLockEntry = { skillId: id, host: channel.id, dir: target, contentHash: hash, installedAt: new Date().toISOString() }
      upsertLockEntry(lockfile, entry)
      changed = true
      installed.push({ skillId: id, channel: channel.id, dir: target, contentHash: hash, warnings })
    }
    if (changed) writeSkillsLockfile(lockPath, lockfile)
  }
  return { ok: true, action: 'install', installed }
}

export interface SkillsUninstallResult {
  ok: true
  action: 'uninstall'
  removed: Array<{ skillId: string; channel: string; dir: string }>
}

export function skillsUninstall(ids: string[], context: SkillsContext = {}, host?: string): SkillsUninstallResult {
  const removed: SkillsUninstallResult['removed'] = []
  for (const channel of channelsFor(context, host)) {
    const { root, lockPath, lockfile } = targetsFor(context, channel)
    let changed = false
    for (const id of ids) {
      const target = path.join(root, id)
      const owned = lockfile.skills.find(entry => entry.skillId === id && entry.host === channel.id)
      if (!owned) {
        if (fs.existsSync(target)) {
          throw new SkillsCommandError('FOREIGN_SKILL_DIR', `Refusing to remove ${target}: it is not owned by Cronus (no lockfile entry)`)
        }
        throw new SkillsCommandError('NOT_INSTALLED', `Skill ${id} is not installed on ${channel.id}`)
      }
      fs.rmSync(owned.dir, { recursive: true, force: true })
      lockfile.skills = lockfile.skills.filter(entry => entry !== owned)
      changed = true
      removed.push({ skillId: id, channel: channel.id, dir: owned.dir })
    }
    if (changed) writeSkillsLockfile(lockPath, lockfile)
  }
  return { ok: true, action: 'uninstall', removed }
}

function formatList(result: SkillsListResult): string {
  const lines: string[] = []
  for (const channel of result.channels) {
    lines.push(`${channel.displayName} (${channel.root})`)
    if (channel.installed.length === 0 && channel.foreign.length === 0) lines.push('  (nothing installed)')
    for (const entry of channel.installed) {
      const mark = entry.status === 'up-to-date' ? '✓' : entry.status === 'drift' ? '!' : '×'
      lines.push(`  ${mark} ${entry.skillId} [${entry.status}]`)
    }
    for (const name of channel.foreign) lines.push(`  - ${name} [foreign]`)
  }
  if (result.notInstalled.length > 0) lines.push(`Not installed: ${result.notInstalled.join(', ')}`)
  return lines.join('\n')
}

function formatInstall(result: SkillsInstallResult): string {
  const lines = result.installed.map(entry => [
    ...entry.warnings.map(warning => `⚠ ${warning}`),
    `✓ installed ${entry.skillId} → ${entry.channel} (${entry.dir})`
  ]).flat()
  return lines.join('\n')
}

function formatUninstall(result: SkillsUninstallResult): string {
  return result.removed.map(entry => `✓ removed ${entry.skillId} from ${entry.channel} (${entry.dir})`).join('\n')
}

export function runSkillsCommand(args: string[], context: SkillsContext = {}): { ok: boolean; output: string } {
  const parsed = parseSkillsCommand(args)
  try {
    if (parsed.sub === 'list') {
      const result = skillsList(context, parsed.host)
      return { ok: true, output: parsed.json ? JSON.stringify(result, null, 2) : formatList(result) }
    }
    if (parsed.sub === 'install') {
      const result = skillsInstall(parsed.ids, context, parsed.host)
      return { ok: true, output: parsed.json ? JSON.stringify(result, null, 2) : formatInstall(result) }
    }
    const result = skillsUninstall(parsed.ids, context, parsed.host)
    return { ok: true, output: parsed.json ? JSON.stringify(result, null, 2) : formatUninstall(result) }
  } catch (error) {
    if (error instanceof SkillsCommandError) {
      return { ok: false, output: parsed.json ? JSON.stringify({ ok: false, error: { code: error.code, message: error.message } }, null, 2) : `✗ ${error.message}` }
    }
    throw error
  }
}
