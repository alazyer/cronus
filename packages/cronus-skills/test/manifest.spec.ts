import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const skillsDir = path.join(packageDir, 'skills')

type Provenance = {
  origin: string
  license: string
  vendoredAt: string
}

type SkillEntry = {
  id: string
  tier: string
  description: string
  provenance: Provenance
}

function loadManifest(): { schemaVersion: number; skills: SkillEntry[] } {
  const raw = fs.readFileSync(path.join(packageDir, 'skills.json'), 'utf-8')
  return JSON.parse(raw) as { schemaVersion: number; skills: SkillEntry[] }
}

function unquote(value: string): string {
  if (/^"[\s\S]*"$/.test(value)) return value.slice(1, -1).replace(/\\"/g, '"')
  if (/^'[\s\S]*'$/.test(value)) return value.slice(1, -1).replace(/''/g, "'")
  return value
}

function parseFrontmatter(content: string): Record<string, string> {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(content)
  if (!match) throw new Error('SKILL.md is missing YAML frontmatter')
  const fields: Record<string, string> = {}
  for (const line of match[1]!.split(/\r?\n/)) {
    const entry = /^([A-Za-z][A-Za-z0-9-]*):\s*(.*)$/.exec(line)
    if (!entry) continue
    fields[entry[1]!] = unquote(entry[2]!)
  }
  return fields
}

describe('@cronus/skills manifest', () => {
  const manifest = loadManifest()

  it('declares schema version 1 and the built-in and vendored skill ids', () => {
    expect(manifest.schemaVersion).toBe(1)
    expect(manifest.skills.map(skill => skill.id).sort()).toEqual([
      'code-review',
      'commit-it',
      'correct',
      'create-verification-skill',
      'cronus',
      'cronus-rsi',
      'cronus-setup',
      'grilling',
      'handoff',
      'reframe',
      'resolving-merge-conflicts',
      'sharpen',
      'tdd',
      'wizard',
      'writing-for-agents',
    ])
  })

  it.each(manifest.skills)('$id: valid tier, description and provenance', (skill) => {
    expect(['core', 'optional']).toContain(skill.tier)
    expect(typeof skill.description).toBe('string')
    expect(skill.description.length).toBeGreaterThan(0)
    expect(typeof skill.provenance.origin).toBe('string')
    expect(skill.provenance.origin.length).toBeGreaterThan(0)
    expect(typeof skill.provenance.license).toBe('string')
    expect(skill.provenance.license.length).toBeGreaterThan(0)
    expect(skill.provenance.vendoredAt).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it.each(manifest.skills)('$id: SKILL.md exists with matching frontmatter', (skill) => {
    const skillPath = path.join(skillsDir, skill.id, 'SKILL.md')
    expect(fs.existsSync(skillPath), `missing ${skill.id}/SKILL.md`).toBe(true)

    const frontmatter = parseFrontmatter(fs.readFileSync(skillPath, 'utf-8'))
    expect(frontmatter.name).toBe(skill.id)
    expect(frontmatter.description).toBe(skill.description)
  })

  it('has no skill directories missing from the manifest', () => {
    const declared = new Set(manifest.skills.map(skill => skill.id))
    for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        expect(declared.has(entry.name), `undeclared skill directory: ${entry.name}`).toBe(true)
      }
    }
  })

  it('create-verification-skill detects host skill root and ships feature-map references', () => {
    const skillDir = path.join(skillsDir, 'create-verification-skill')
    const content = fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf-8')
    expect(content).toContain('<skills-dir>/verify-<app>/')
    expect(content).toContain('.github/skills')
    expect(content).toContain('.claude/skills')
    expect(content).toContain('.cursor/skills')
    expect(content).toContain('.opencode/skill')
    expect(content).toContain('.pi/skills')
    expect(content).toContain('.agents/skills')
    expect(content).not.toContain('.cursor/skills/verify-<app>/')
    expect(content).not.toContain('/maintain-verification-skill')
    for (const file of ['README.md', 'create-note.md', 'search.md']) {
      expect(fs.existsSync(path.join(skillDir, 'references', 'feature-map-example', file))).toBe(true)
    }
  })
})
