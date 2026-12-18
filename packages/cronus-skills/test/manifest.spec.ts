import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = path.resolve(packageDir, '..', '..')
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

  it('declares schema version 1 and the exact 10 curated skill ids and tiers', () => {
    expect(manifest.schemaVersion).toBe(1)
    expect(manifest.skills.map(skill => skill.id).sort()).toEqual([
      'blast-radius',
      'code-review',
      'correct',
      'create-verification-skill',
      'cronus',
      'cronus-setup',
      'diagnosing-bugs',
      'grilling',
      'in-your-own-words',
      'tdd',
    ])
    expect(manifest.skills.filter(skill => skill.tier === 'core').map(skill => skill.id).sort()).toEqual([
      'cronus',
      'cronus-setup',
    ])
    expect(manifest.skills.filter(skill => skill.tier === 'optional').map(skill => skill.id).sort()).toEqual([
      'blast-radius',
      'code-review',
      'correct',
      'create-verification-skill',
      'diagnosing-bugs',
      'grilling',
      'in-your-own-words',
      'tdd',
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

  it('sets disable-model-invocation: true on exactly the 4 explicit-invocation skills', () => {
    const manualOnly = new Set(['blast-radius', 'correct', 'create-verification-skill', 'in-your-own-words'])
    for (const skill of manifest.skills) {
      const skillPath = path.join(skillsDir, skill.id, 'SKILL.md')
      expect(fs.existsSync(skillPath), `missing ${skill.id}/SKILL.md`).toBe(true)
      const frontmatter = parseFrontmatter(fs.readFileSync(skillPath, 'utf-8'))
      if (manualOnly.has(skill.id)) {
        expect(frontmatter['disable-model-invocation'], `${skill.id} must disable model invocation`).toBe('true')
      } else {
        expect(frontmatter['disable-model-invocation'], `${skill.id} must allow model invocation`).toBeUndefined()
      }
    }
  })

  it('has no skill directories missing from the manifest', () => {
    const declared = new Set(manifest.skills.map(skill => skill.id))
    for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        expect(declared.has(entry.name), `undeclared skill directory: ${entry.name}`).toBe(true)
      }
    }
  })

  it('cronus core skill focuses on PRD drafting and native /cronus delivery without legacy CLI commands', () => {
    const content = fs.readFileSync(path.join(skillsDir, 'cronus', 'SKILL.md'), 'utf-8')
    expect(content).toContain('cronus prd context')
    expect(content).toContain('cronus prd draft')
    expect(content).toContain('/cronus start L1|L2')
    expect(content).toContain('cronus setup validate')
    for (const legacy of ['cronus ground', 'cronus diff', 'cronus plan', 'cronus audit', 'cronus verify', 'cronus fix', 'cronus signoff', 'cronus run', 'cronus playbook']) {
      expect(content, `legacy command "${legacy}" must be removed from cronus/SKILL.md`).not.toContain(legacy)
    }
  })

  it('code-review removes /setup-matt-pocock-skills and points Spec axis at local SPEC.md', () => {
    const content = fs.readFileSync(path.join(skillsDir, 'code-review', 'SKILL.md'), 'utf-8')
    expect(content).not.toContain('/setup-matt-pocock-skills')
    expect(content).toContain('SPEC.md')
  })

  it('blast-radius uses host-neutral instructions without Cursor-only skill references', () => {
    const skillPath = path.join(skillsDir, 'blast-radius', 'SKILL.md')
    expect(fs.existsSync(skillPath), 'missing blast-radius/SKILL.md').toBe(true)
    const content = fs.readFileSync(skillPath, 'utf-8')
    expect(content).not.toContain('/arena')
    expect(content).not.toContain('`arena`')
    expect(content).not.toContain('`unslop`')
  })

  it('diagnosing-bugs ships its HITL loop template script', () => {
    const skillDir = path.join(skillsDir, 'diagnosing-bugs')
    expect(fs.existsSync(path.join(skillDir, 'SKILL.md'))).toBe(true)
    expect(fs.existsSync(path.join(skillDir, 'scripts', 'hitl-loop.template.sh'))).toBe(true)
  })

  it('tdd is self-contained with concise vertical-slice red-green seam discipline', () => {
    const skillDir = path.join(skillsDir, 'tdd')
    const content = fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf-8')
    expect(content).toContain('vertical slice')
    expect(content).toContain('seam')
    expect(content).not.toContain('tests.md')
    expect(content).not.toContain('mocking.md')
    expect(content).not.toContain('codebase-design')
  })

  it('in-your-own-words requires code-grounded restatement and confirmation before planning or editing', () => {
    const content = fs.readFileSync(path.join(skillsDir, 'in-your-own-words', 'SKILL.md'), 'utf-8')
    expect(content).toContain('Non-goals')
    expect(content).toContain('Acceptance checks')
    expect(content).toContain('confirm')
    expect(content).not.toContain('.cursor/')
  })

  it('grilling ends with an in-your-own-words restatement before planning or acting', () => {
    const content = fs.readFileSync(path.join(skillsDir, 'grilling', 'SKILL.md'), 'utf-8')
    expect(content).toContain('in your own words')
    expect(content).toContain('non-goals')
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

describe('docs, SPEC template, and packaging alignment', () => {
  const manifest = loadManifest()
  const skillsDocPath = path.join(repoRoot, 'docs', 'skills.md')
  const specTemplatePath = path.join(repoRoot, 'templates', 'SPEC.md')
  const packScriptPath = path.join(repoRoot, 'scripts', 'pack.js')

  it('documents every curated skill with matching invocation mode and removes deleted skill IDs', () => {
    const content = fs.readFileSync(skillsDocPath, 'utf-8')
    const tableRows = new Map<string, string>()
    for (const line of content.split(/\r?\n/)) {
      const match = /^\|\s*`([a-z0-9-]+)`\s*\|\s*([^|]+?)\s*\|/.exec(line)
      if (match) tableRows.set(match[1]!, match[2]!.trim())
    }

    expect([...tableRows.keys()].sort()).toEqual(manifest.skills.map(skill => skill.id).sort())

    for (const skill of manifest.skills) {
      const frontmatter = parseFrontmatter(fs.readFileSync(path.join(skillsDir, skill.id, 'SKILL.md'), 'utf-8'))
      const invocation = tableRows.get(skill.id)
      expect(invocation, `missing table row for ${skill.id}`).toBeDefined()
      if (frontmatter['disable-model-invocation'] === 'true') {
        expect(invocation, `${skill.id} must be documented as user-only`).toMatch(/^user\b/)
        expect(invocation, `${skill.id} must not be documented as model-invoked`).not.toContain('model')
      } else {
        expect(invocation, `${skill.id} must be documented as model / user`).toBe('model / user')
      }
    }

    const deletedIds = [
      'cronus-rsi',
      'reframe',
      'sharpen',
      'handoff',
      'wizard',
      'commit-it',
      'resolving-merge-conflicts',
      'writing-for-agents',
    ]
    for (const deleted of deletedIds) {
      expect(content, `deleted skill "${deleted}" must not remain in docs/skills.md`).not.toMatch(
        new RegExp(`(?<![a-z0-9-])${deleted}(?![a-z0-9-])`)
      )
    }
  })

  it('resolves all relative markdown links in docs/skills.md to existing files', () => {
    const content = fs.readFileSync(skillsDocPath, 'utf-8')
    const linkPattern = /\[[^\]]+\]\(([^)]+)\)/g
    const links: string[] = []
    for (const match of content.matchAll(linkPattern)) {
      const rawTarget = match[1]!.trim()
      if (/^(?:https?:|mailto:|#)/.test(rawTarget)) continue
      const targetPath = rawTarget.split('#')[0]!
      if (!targetPath) continue
      links.push(targetPath)
      const resolved = path.resolve(path.dirname(skillsDocPath), targetPath)
      expect(fs.existsSync(resolved), `broken relative link in docs/skills.md: ${rawTarget}`).toBe(true)
    }
    expect(links.length).toBeGreaterThan(0)
  })

  it('includes cronus_implemented between cronus_plan and cronus_verify in the managed-delivery workflow', () => {
    const content = fs.readFileSync(skillsDocPath, 'utf-8')
    const workflowLine = content.split(/\r?\n/).find(line => line.includes('/cronus start L1|L2'))
    expect(workflowLine, 'missing native managed-delivery workflow line').toBeDefined()
    const planIdx = workflowLine!.indexOf('cronus_plan')
    const implementedIdx = workflowLine!.indexOf('cronus_implemented')
    const verifyIdx = workflowLine!.indexOf('cronus_verify')
    const finalizeIdx = workflowLine!.indexOf('cronus_finalize')
    expect(planIdx).toBeGreaterThan(-1)
    expect(implementedIdx).toBeGreaterThan(planIdx)
    expect(verifyIdx).toBeGreaterThan(implementedIdx)
    expect(finalizeIdx).toBeGreaterThan(verifyIdx)
  })

  it('documents schema v2 policy.requirements and 1:N policy.criteria[].checkIds in templates/SPEC.md', () => {
    const content = fs.readFileSync(specTemplatePath, 'utf-8')
    expect(content).toContain('policy.requirements')
    expect(content).toContain('policy.criteria[].checkIds')
    expect(content).toContain('1:N')
    expect(content).not.toContain('1:1')
  })

  it('stages, packages, and smoke-verifies templates/SPEC.md in scripts/pack.js', () => {
    const content = fs.readFileSync(packScriptPath, 'utf-8')
    expect(content).toContain("path.join(stagingDir, 'templates', 'SPEC.md')")
    expect(content).toContain("'templates/SPEC.md'")
    expect(content).toContain('lib/node_modules/cronus/templates/SPEC.md')
  })
})
