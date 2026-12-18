import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export interface SkillsChannel {
  id: string
  displayName: string
  /** Skills root relative to the user's home directory. */
  homeSkillsRoot: string
  /** Environment variable overriding the skills root (tests, custom homes). */
  envVar: string
  /** Whether Cronus's native plugin bundle for this host ships core skills. */
  pluginShipsCoreSkills: boolean
}

export const SKILLS_CHANNELS: readonly SkillsChannel[] = [
  { id: 'claude-code', displayName: 'Claude Code', homeSkillsRoot: '.claude/skills', envVar: 'CRONUS_SKILLS_DIR_CLAUDE_CODE', pluginShipsCoreSkills: false },
  { id: 'opencode', displayName: 'OpenCode', homeSkillsRoot: '.config/opencode/skill', envVar: 'CRONUS_SKILLS_DIR_OPENCODE', pluginShipsCoreSkills: false },
  { id: 'pi', displayName: 'Pi', homeSkillsRoot: '.pi/agent/skills', envVar: 'CRONUS_SKILLS_DIR_PI', pluginShipsCoreSkills: false }
]

export function resolveSkillsChannel(id: string): SkillsChannel {
  const channel = SKILLS_CHANNELS.find(candidate => candidate.id === id)
  if (!channel) {
    throw new Error(`Unknown skills channel: ${id}. Known channels: ${SKILLS_CHANNELS.map(entry => entry.id).join(', ')}`)
  }
  return channel
}

export function channelSkillsRoot(
  channel: SkillsChannel,
  env: NodeJS.ProcessEnv = process.env,
  home = os.homedir()
): string {
  const override = env[channel.envVar]?.trim()
  return path.resolve(override || path.join(home, channel.homeSkillsRoot))
}

export interface SkillsPayload {
  manifestPath: string
  skillsRoot: string
}

export class SkillsPayloadError extends Error {
  readonly code = 'MISSING_SKILLS_PAYLOAD'
  constructor(message: string) {
    super(message)
    this.name = 'SkillsPayloadError'
  }
}

function payloadAt(directory: string): SkillsPayload | undefined {
  const manifestPath = path.join(directory, 'skills.json')
  const skillsRoot = path.join(directory, 'skills')
  try {
    if (fs.statSync(manifestPath).isFile() && fs.statSync(skillsRoot).isDirectory()) {
      return { manifestPath, skillsRoot }
    }
  } catch {
    return undefined
  }
  return undefined
}

/**
 * Locate the @cronus/skills payload (skills.json + skills/) by walking up from
 * `baseDir`. Packaged distributions stage the payload next to `bin/`; dev runs
 * fall back to the workspace `packages/cronus-skills` package. Explicit bases
 * (tests, alternative staging roots) always win.
 */
export function resolveSkillsPayload(baseDir?: string): SkillsPayload {
  const start = baseDir ?? path.dirname(fileURLToPath(import.meta.url))
  let current = path.resolve(start)
  for (;;) {
    const direct = payloadAt(current)
    if (direct) return direct
    const workspace = payloadAt(path.join(current, 'packages', 'cronus-skills'))
    if (workspace) return workspace
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  throw new SkillsPayloadError(`No @cronus/skills payload (skills.json + skills/) found above ${path.resolve(start)}`)
}

export const SAFE_SKILL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

export function isValidSkillId(id: unknown): id is string {
  return typeof id === 'string' && SAFE_SKILL_ID.test(id)
}

export function assertSafeOwnedDir(dir: string, skillId: string): string {
  if (!path.isAbsolute(dir)) {
    throw new SkillsLockfileError(`Owned skill directory must be an absolute path: ${dir}`)
  }
  const resolved = path.resolve(dir)
  if (resolved === path.parse(resolved).root || path.basename(resolved) !== skillId) {
    throw new SkillsLockfileError(`Owned skill directory ${dir} does not safely match skill id ${skillId}`)
  }
  return resolved
}

export interface SkillsLockEntry {
  skillId: string
  host: string
  dir: string
  contentHash: string
  installedAt: string
}

export interface SkillsLockfile {
  schemaVersion: 1
  skills: SkillsLockEntry[]
}

export class SkillsLockfileError extends Error {
  readonly code = 'INVALID_SKILLS_LOCKFILE'
  constructor(message: string) {
    super(message)
    this.name = 'SkillsLockfileError'
  }
}

/** Cronus home (~/.cronus by default); the lockfile lives directly inside it. */
export function cronusHome(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  const override = env['CRONUS_HOME']?.trim()
  return path.resolve(override || path.join(home, '.cronus'))
}

export function skillsLockfilePath(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  return path.join(cronusHome(env, home), 'skills-lock.json')
}

/**
 * Read the ownership lockfile. A missing file is an empty lockfile; a corrupt
 * one is a hard error — ownership is never guessed and a broken lockfile is
 * never silently overwritten.
 */
export function readSkillsLockfile(lockPath: string): SkillsLockfile {
  let raw: string
  try {
    raw = fs.readFileSync(lockPath, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      try {
        fs.lstatSync(lockPath)
      } catch (lstatError) {
        if ((lstatError as NodeJS.ErrnoException).code === 'ENOENT') {
          return { schemaVersion: 1, skills: [] }
        }
      }
    }
    throw new SkillsLockfileError(`Skills lockfile at ${lockPath} could not be read: ${(error as Error).message}`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new SkillsLockfileError(`Skills lockfile at ${lockPath} is not valid JSON: ${(error as Error).message}`)
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new SkillsLockfileError(`Skills lockfile at ${lockPath} must be an object`)
  }
  const record = parsed as { schemaVersion?: unknown; skills?: unknown }
  if (record.schemaVersion !== 1 || !Array.isArray(record.skills)) {
    throw new SkillsLockfileError(`Skills lockfile at ${lockPath} must declare schemaVersion 1 and a skills array`)
  }
  const seen = new Set<string>()
  for (const entry of record.skills) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new SkillsLockfileError(`Skills lockfile at ${lockPath} has a malformed entry: ${JSON.stringify(entry)}`)
    }
    const candidate = entry as Partial<SkillsLockEntry>
    if (!isValidSkillId(candidate.skillId)
      || typeof candidate.host !== 'string' || candidate.host.trim().length === 0
      || typeof candidate.dir !== 'string' || candidate.dir.trim().length === 0
      || typeof candidate.contentHash !== 'string' || candidate.contentHash.trim().length === 0
      || typeof candidate.installedAt !== 'string' || candidate.installedAt.trim().length === 0) {
      throw new SkillsLockfileError(`Skills lockfile at ${lockPath} has a malformed entry: ${JSON.stringify(entry)}`)
    }
    assertSafeOwnedDir(candidate.dir, candidate.skillId)
    const key = `${candidate.host}\0${candidate.skillId}`
    if (seen.has(key)) {
      throw new SkillsLockfileError(`Skills lockfile at ${lockPath} has duplicate entry for ${candidate.skillId} on ${candidate.host}`)
    }
    seen.add(key)
  }
  return parsed as SkillsLockfile
}

export function writeSkillsLockfile(lockPath: string, lockfile: SkillsLockfile): void {
  const dir = path.dirname(lockPath)
  fs.mkdirSync(dir, { recursive: true })
  const tmpPath = path.join(dir, `.skills-lock.${process.pid}.${randomBytes(6).toString('hex')}.tmp`)
  try {
    fs.writeFileSync(tmpPath, `${JSON.stringify(lockfile, null, 2)}\n`)
    fs.renameSync(tmpPath, lockPath)
  } catch (error) {
    fs.rmSync(tmpPath, { force: true })
    throw error
  }
}

export function upsertLockEntry(lockfile: SkillsLockfile, entry: SkillsLockEntry): void {
  const existing = lockfile.skills.findIndex(candidate => candidate.skillId === entry.skillId && candidate.host === entry.host)
  if (existing >= 0) lockfile.skills[existing] = entry
  else lockfile.skills.push(entry)
}

export const SKILLS_HELP = `cronus skills list|install|uninstall [ids...] [options]
  list [--host <id>] [--json]
                          Cross-harness inventory: installed skills compared by
                          content hash (up-to-date/drift), foreign directories
                          reported untouched, manifest skills absent everywhere
                          listed as not installed
  install <id>... [--host <id>] [--json]
                          Copy skill directories from the @cronus/skills payload
                          into each channel (copy, never symlink); idempotent;
                          core-tier skills warn on hosts whose plugin ships them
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

function lstatOrNull(targetPath: string): fs.Stats | null {
  try {
    return fs.lstatSync(targetPath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

function isAccessibleDirectory(targetPath: string): boolean {
  try {
    return fs.statSync(targetPath).isDirectory()
  } catch {
    return false
  }
}

function resolveWithinRoot(root: string, skillId: string): string {
  if (!isValidSkillId(skillId)) {
    throw new SkillsCommandError('INVALID_SKILL_ID', `Invalid skill id: ${skillId}`)
  }
  const resolvedRoot = path.resolve(root)
  const target = path.resolve(resolvedRoot, skillId)
  if (path.dirname(target) !== resolvedRoot || path.basename(target) !== skillId || target === resolvedRoot) {
    throw new SkillsCommandError('INVALID_SKILL_ID', `Skill path escapes root: ${skillId}`)
  }
  return target
}

function manifest(payload: SkillsPayload): SkillsManifest {
  let parsed: unknown
  try {
    parsed = JSON.parse(fs.readFileSync(payload.manifestPath, 'utf8'))
  } catch (error) {
    throw new SkillsCommandError('INVALID_SKILLS_MANIFEST', `Skills manifest at ${payload.manifestPath} is not valid JSON: ${(error as Error).message}`)
  }
  const record = parsed as Partial<SkillsManifest>
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed) || record.schemaVersion !== 1 || !Array.isArray(record.skills)) {
    throw new SkillsCommandError('INVALID_SKILLS_MANIFEST', `Skills manifest at ${payload.manifestPath} must declare schemaVersion 1 and a skills array`)
  }
  const seen = new Set<string>()
  for (const skill of record.skills) {
    if (typeof skill !== 'object' || skill === null || Array.isArray(skill)
      || !isValidSkillId(skill.id)
      || (skill.tier !== 'core' && skill.tier !== 'optional')
      || typeof skill.description !== 'string') {
      throw new SkillsCommandError('INVALID_SKILLS_MANIFEST', `Skills manifest entry is malformed: ${JSON.stringify(skill)}`)
    }
    if (seen.has(skill.id)) {
      throw new SkillsCommandError('INVALID_SKILLS_MANIFEST', `Skills manifest contains duplicate skill id: ${skill.id}`)
    }
    seen.add(skill.id)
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
      if (parsed.host !== undefined) throw new SkillsCommandError('USAGE', `Duplicate --host option\n${SKILLS_HELP}`)
      const value = args[++i]
      if (!value || value.startsWith('--')) throw new SkillsCommandError('USAGE', `Missing value for --host\n${SKILLS_HELP}`)
      parsed.host = value
    } else if (arg.startsWith('--')) {
      throw new SkillsCommandError('USAGE', `Unknown option: ${arg}\n${SKILLS_HELP}`)
    } else {
      parsed.ids.push(arg)
    }
  }
  if (parsed.sub === 'list' && parsed.ids.length > 0) {
    throw new SkillsCommandError('USAGE', `list does not accept positional arguments: ${parsed.ids.join(', ')}\n${SKILLS_HELP}`)
  }
  if (parsed.sub !== 'list' && parsed.ids.length === 0) {
    throw new SkillsCommandError('USAGE', `${sub} requires at least one skill id\n${SKILLS_HELP}`)
  }
  return parsed
}

function assertNoSymlinks(dir: string, skillId: string): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isSymbolicLink()) {
      throw new SkillsCommandError('SYMLINK_IN_PAYLOAD', `Skill payload ${skillId} contains forbidden symlink: ${full}`)
    }
    if (entry.isDirectory()) assertNoSymlinks(full, skillId)
  }
}

export function contentHash(dir: string): string {
  const entries: Array<{ relative: string; kind: 'file' | 'symlink' }> = []
  const walk = (current: string, prefix: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(path.join(current, entry.name), relative)
      else if (entry.isFile()) entries.push({ relative, kind: 'file' })
      else if (entry.isSymbolicLink()) entries.push({ relative, kind: 'symlink' })
    }
  }
  walk(dir, '')
  entries.sort((a, b) => (a.relative < b.relative ? -1 : a.relative > b.relative ? 1 : 0))
  const hash = createHash('sha256')
  for (const entry of entries) {
    const full = path.join(dir, entry.relative)
    if (entry.kind === 'symlink') {
      hash.update('L\0')
      hash.update(entry.relative)
      hash.update('\0')
      hash.update(fs.readlinkSync(full))
      hash.update('\0')
    } else {
      const content = fs.readFileSync(full)
      hash.update('F\0')
      hash.update(entry.relative)
      hash.update('\0')
      hash.update(String(content.byteLength))
      hash.update('\0')
      hash.update(content)
      hash.update('\0')
    }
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

const INTERNAL_TEMP_PREFIX = '.cronus-'

function loadLockfile(context: SkillsContext): { lockPath: string; lockfile: SkillsLockfile } {
  const lockPath = skillsLockfilePath(context.env, context.home)
  return { lockPath, lockfile: readSkillsLockfile(lockPath) }
}

function swapDirectory(staged: string, target: string, root: string, id: string): void {
  if (lstatOrNull(target) === null) {
    fs.renameSync(staged, target)
    return
  }
  const backup = path.join(root, `${INTERNAL_TEMP_PREFIX}backup-${id}-${randomBytes(6).toString('hex')}`)
  fs.renameSync(target, backup)
  try {
    fs.renameSync(staged, target)
  } catch (error) {
    try {
      fs.renameSync(backup, target)
    } catch {
      // Preserve original error if rollback also fails
    }
    throw error
  }
  fs.rmSync(backup, { recursive: true, force: true })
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
  const { lockfile } = loadLockfile(context)
  const payloadHashes = new Map<string, string | null>()
  const payloadHashFor = (skillId: string): string | null => {
    if (payloadHashes.has(skillId)) return payloadHashes.get(skillId)!
    const source = resolveWithinRoot(payload.skillsRoot, skillId)
    const stat = lstatOrNull(source)
    const hash = stat?.isDirectory() ? contentHash(source) : null
    payloadHashes.set(skillId, hash)
    return hash
  }
  const ownedAnywhere = new Set<string>()
  const channels = channelsFor(context, host).map(channel => {
    const root = channelSkillsRoot(channel, context.env, context.home)
    const entries = lockfile.skills.filter(entry => entry.host === channel.id)
    for (const entry of entries) ownedAnywhere.add(entry.skillId)
    const ownedDirs = new Set(entries.map(entry => path.resolve(entry.dir)))
    const installed = entries.map(entry => {
      const stat = lstatOrNull(entry.dir)
      if (stat === null) {
        return { skillId: entry.skillId, status: 'missing' as const, installedHash: entry.contentHash, currentHash: null }
      }
      if (!stat.isDirectory()) {
        return { skillId: entry.skillId, status: 'drift' as const, installedHash: entry.contentHash, currentHash: null }
      }
      const currentHash = contentHash(entry.dir)
      const expectedPayloadHash = payloadHashFor(entry.skillId)
      const upToDate = currentHash === entry.contentHash
        && expectedPayloadHash !== null
        && currentHash === expectedPayloadHash
      return {
        skillId: entry.skillId,
        status: upToDate ? 'up-to-date' as const : 'drift' as const,
        installedHash: entry.contentHash,
        currentHash
      }
    })
    const foreign = isAccessibleDirectory(root)
      ? fs.readdirSync(root, { withFileTypes: true })
          .filter(entry => (entry.isDirectory() || entry.isSymbolicLink())
            && !entry.name.startsWith(INTERNAL_TEMP_PREFIX)
            && !ownedDirs.has(path.resolve(root, entry.name)))
          .map(entry => entry.name)
          .sort()
      : []
    return { channel: channel.id, displayName: channel.displayName, root, installed, foreign }
  })
  const notInstalled = loaded.skills.map(skill => skill.id).filter(id => !ownedAnywhere.has(id)).sort()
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
  const uniqueIds = [...new Set(ids)]
  const skillById = new Map(loaded.skills.map(skill => [skill.id, skill]))
  const sourceHashes = new Map<string, string>()
  for (const id of uniqueIds) {
    if (!isValidSkillId(id)) {
      throw new SkillsCommandError('INVALID_SKILL_ID', `Invalid skill id: ${id}`)
    }
    if (!skillById.has(id)) {
      throw new SkillsCommandError('UNKNOWN_SKILL', `Unknown skill id: ${id}. Manifest skills: ${loaded.skills.map(skill => skill.id).join(', ')}`)
    }
    const source = resolveWithinRoot(payload.skillsRoot, id)
    const sourceStat = lstatOrNull(source)
    if (sourceStat?.isSymbolicLink()) {
      throw new SkillsCommandError('SYMLINK_IN_PAYLOAD', `Skill payload ${id} contains forbidden symlink: ${source}`)
    }
    if (!sourceStat || !sourceStat.isDirectory()) {
      throw new SkillsCommandError('MISSING_SKILL_PAYLOAD', `Skill ${id} is declared in the manifest but missing from the payload at ${payload.skillsRoot}`)
    }
    assertNoSymlinks(source, id)
    sourceHashes.set(id, contentHash(source))
  }

  const targetChannels = channelsFor(context, host)
  const { lockPath, lockfile } = loadLockfile(context)

  const plan: Array<{
    channel: SkillsChannel
    root: string
    id: string
    source: string
    target: string
    owned?: SkillsLockEntry
    sourceHash: string
  }> = []
  for (const channel of targetChannels) {
    const root = channelSkillsRoot(channel, context.env, context.home)
    if (lstatOrNull(root) !== null && !isAccessibleDirectory(root)) {
      throw new SkillsCommandError('INVALID_CHANNEL_ROOT', `Channel skills root ${root} exists but is not a directory`)
    }
    for (const id of uniqueIds) {
      const target = resolveWithinRoot(root, id)
      const owned = lockfile.skills.find(entry => entry.skillId === id && entry.host === channel.id)
      const ownedDir = owned ? assertSafeOwnedDir(owned.dir, id) : undefined
      const targetStat = lstatOrNull(target)
      if (targetStat !== null && ownedDir !== target) {
        throw new SkillsCommandError('FOREIGN_SKILL_DIR', `Refusing to overwrite unowned directory ${target}; remove it manually or uninstall first`)
      }
      if (owned && ownedDir !== target) {
        throw new SkillsLockfileError(`Owned skill directory ${owned.dir} for ${id} on ${channel.id} does not match channel target ${target}`)
      }
      plan.push({
        channel,
        root,
        id,
        source: resolveWithinRoot(payload.skillsRoot, id),
        target,
        owned,
        sourceHash: sourceHashes.get(id)!
      })
    }
  }

  const installed: SkillsInstallResult['installed'] = []
  let changed = false
  try {
    for (const item of plan) {
      const warnings: string[] = []
      const skill = skillById.get(item.id)!
      if (skill.tier === 'core' && item.channel.pluginShipsCoreSkills) {
        warnings.push(`core skill ${item.id} installed to ${item.channel.displayName}; the Cronus ${item.channel.id} plugin already ships core skills`)
      }
      fs.mkdirSync(item.root, { recursive: true })
      const staged = path.join(item.root, `${INTERNAL_TEMP_PREFIX}staging-${item.id}-${randomBytes(6).toString('hex')}`)
      try {
        fs.cpSync(item.source, staged, { recursive: true, force: true })
        const hash = contentHash(staged)
        if (hash !== item.sourceHash) {
          throw new SkillsCommandError('COPY_HASH_MISMATCH', `Copied skill ${item.id} to ${item.target} but the content hash differs from ${item.source}`)
        }
        swapDirectory(staged, item.target, item.root, item.id)
        const entry: SkillsLockEntry = { skillId: item.id, host: item.channel.id, dir: item.target, contentHash: hash, installedAt: new Date().toISOString() }
        upsertLockEntry(lockfile, entry)
        changed = true
        installed.push({ skillId: item.id, channel: item.channel.id, dir: item.target, contentHash: hash, warnings })
      } finally {
        if (lstatOrNull(staged) !== null) fs.rmSync(staged, { recursive: true, force: true })
      }
    }
  } finally {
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
  const uniqueIds = [...new Set(ids)]
  for (const id of uniqueIds) {
    if (!isValidSkillId(id)) {
      throw new SkillsCommandError('INVALID_SKILL_ID', `Invalid skill id: ${id}`)
    }
  }
  const targetChannels = channelsFor(context, host)
  const { lockPath, lockfile } = loadLockfile(context)

  const plan: Array<{ channel: SkillsChannel; entry: SkillsLockEntry; dir: string }> = []
  if (host !== undefined) {
    const channel = targetChannels[0]!
    const root = channelSkillsRoot(channel, context.env, context.home)
    for (const id of uniqueIds) {
      const target = resolveWithinRoot(root, id)
      const owned = lockfile.skills.find(entry => entry.skillId === id && entry.host === channel.id)
      if (!owned) {
        if (lstatOrNull(target) !== null) {
          throw new SkillsCommandError('FOREIGN_SKILL_DIR', `Refusing to remove ${target}: it is not owned by Cronus (no lockfile entry)`)
        }
        throw new SkillsCommandError('NOT_INSTALLED', `Skill ${id} is not installed on ${channel.id}`)
      }
      const ownedDir = assertSafeOwnedDir(owned.dir, owned.skillId)
      if (ownedDir !== target) {
        throw new SkillsLockfileError(`Owned skill directory ${owned.dir} for ${owned.skillId} on ${channel.id} does not match channel target ${target}`)
      }
      plan.push({ channel, entry: owned, dir: ownedDir })
    }
  } else {
    for (const id of uniqueIds) {
      let ownedCount = 0
      let foreignTarget: string | undefined
      for (const channel of targetChannels) {
        const root = channelSkillsRoot(channel, context.env, context.home)
        const target = resolveWithinRoot(root, id)
        const owned = lockfile.skills.find(entry => entry.skillId === id && entry.host === channel.id)
        if (owned) {
          const ownedDir = assertSafeOwnedDir(owned.dir, owned.skillId)
          if (ownedDir !== target) {
            throw new SkillsLockfileError(`Owned skill directory ${owned.dir} for ${owned.skillId} on ${channel.id} does not match channel target ${target}`)
          }
          plan.push({ channel, entry: owned, dir: ownedDir })
          ownedCount++
        } else if (!foreignTarget && lstatOrNull(target) !== null) {
          foreignTarget = target
        }
      }
      if (ownedCount === 0) {
        if (foreignTarget) {
          throw new SkillsCommandError('FOREIGN_SKILL_DIR', `Refusing to remove ${foreignTarget}: it is not owned by Cronus (no lockfile entry)`)
        }
        throw new SkillsCommandError('NOT_INSTALLED', `Skill ${id} is not installed on any configured channel`)
      }
    }
  }

  const removed: SkillsUninstallResult['removed'] = []
  let changed = false
  try {
    for (const item of plan) {
      fs.rmSync(item.dir, { recursive: true, force: true })
      lockfile.skills = lockfile.skills.filter(entry => entry !== item.entry)
      changed = true
      removed.push({ skillId: item.entry.skillId, channel: item.channel.id, dir: item.dir })
    }
  } finally {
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
  const wantJson = args.includes('--json')
  try {
    const parsed = parseSkillsCommand(args)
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
    if (error instanceof SkillsCommandError || error instanceof SkillsLockfileError || error instanceof SkillsPayloadError) {
      return {
        ok: false,
        output: wantJson
          ? JSON.stringify({ ok: false, error: { code: error.code, message: error.message } }, null, 2)
          : `✗ ${error.message}`
      }
    }
    throw error
  }
}
