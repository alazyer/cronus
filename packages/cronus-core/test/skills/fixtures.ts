import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { SkillsPayload } from '../../src/skills-command.js'

export interface SkillsFixture {
  root: string
  home: string
  payload: SkillsPayload
}

export function skillsFixture(): SkillsFixture {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-skills-')))
  const home = path.join(root, 'home')
  const staging = path.join(root, 'staging')
  fs.mkdirSync(path.join(staging, 'skills/sample/agents'), { recursive: true })
  fs.mkdirSync(path.join(staging, 'skills/core-skill'), { recursive: true })
  fs.writeFileSync(path.join(staging, 'skills/sample/SKILL.md'), '---\nname: sample\ndescription: Sample skill\n---\n\nSample body.\n')
  fs.writeFileSync(path.join(staging, 'skills/sample/agents/openai.yaml'), 'interface:\n  display_name: "Sample"\n  short_description: "Sample skill"\n')
  fs.writeFileSync(path.join(staging, 'skills/core-skill/SKILL.md'), '---\nname: core-skill\ndescription: Core skill\n---\n\nCore body.\n')
  const manifest = {
    schemaVersion: 1,
    skills: [
      { id: 'sample', tier: 'optional', description: 'Sample skill', provenance: { origin: 'fixture', license: 'MIT', vendoredAt: '2026-12-15' } },
      { id: 'core-skill', tier: 'core', description: 'Core skill', provenance: { origin: 'fixture', license: 'MIT', vendoredAt: '2026-12-15' } },
      { id: 'ghost', tier: 'optional', description: 'Declared but not shipped', provenance: { origin: 'fixture', license: 'MIT', vendoredAt: '2026-12-15' } }
    ]
  }
  fs.writeFileSync(path.join(staging, 'skills.json'), JSON.stringify(manifest, null, 2))
  return {
    root,
    home,
    payload: { manifestPath: path.join(staging, 'skills.json'), skillsRoot: path.join(staging, 'skills') }
  }
}

export function cleanupFixtures(roots: string[]): void {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
}
