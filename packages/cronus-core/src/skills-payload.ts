import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export interface SkillsPayload {
  manifestPath: string
  skillsRoot: string
}

function payloadAt(directory: string): SkillsPayload | undefined {
  const manifestPath = path.join(directory, 'skills.json')
  const skillsRoot = path.join(directory, 'skills')
  if (fs.existsSync(manifestPath) && fs.statSync(manifestPath).isFile() && fs.existsSync(skillsRoot)) {
    return { manifestPath, skillsRoot }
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
  throw new Error(`No @cronus/skills payload (skills.json + skills/) found above ${path.resolve(start)}`)
}
