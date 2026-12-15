import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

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
  return path.resolve(env['CRONUS_HOME'] ?? path.join(home, '.cronus'))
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
  if (!fs.existsSync(lockPath)) return { schemaVersion: 1, skills: [] }
  let parsed: unknown
  try {
    parsed = JSON.parse(fs.readFileSync(lockPath, 'utf8'))
  } catch (error) {
    throw new SkillsLockfileError(`Skills lockfile at ${lockPath} is not valid JSON: ${(error as Error).message}`)
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new SkillsLockfileError(`Skills lockfile at ${lockPath} must be an object`)
  }
  const record = parsed as { schemaVersion?: unknown; skills?: unknown }
  if (record.schemaVersion !== 1 || !Array.isArray(record.skills)) {
    throw new SkillsLockfileError(`Skills lockfile at ${lockPath} must declare schemaVersion 1 and a skills array`)
  }
  for (const entry of record.skills) {
    const candidate = entry as Partial<SkillsLockEntry>
    if (typeof candidate.skillId !== 'string' || typeof candidate.host !== 'string'
      || typeof candidate.dir !== 'string' || typeof candidate.contentHash !== 'string'
      || typeof candidate.installedAt !== 'string') {
      throw new SkillsLockfileError(`Skills lockfile at ${lockPath} has a malformed entry: ${JSON.stringify(entry)}`)
    }
  }
  return parsed as SkillsLockfile
}

export function writeSkillsLockfile(lockPath: string, lockfile: SkillsLockfile): void {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true })
  fs.writeFileSync(lockPath, `${JSON.stringify(lockfile, null, 2)}\n`)
}

export function upsertLockEntry(lockfile: SkillsLockfile, entry: SkillsLockEntry): void {
  const existing = lockfile.skills.findIndex(candidate => candidate.skillId === entry.skillId && candidate.host === entry.host)
  if (existing >= 0) lockfile.skills[existing] = entry
  else lockfile.skills.push(entry)
}
