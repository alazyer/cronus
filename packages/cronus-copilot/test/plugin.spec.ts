import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pluginDir = path.join(rootDir, 'plugin')
const skillsSourceDir = path.resolve(rootDir, '..', 'cronus-skills', 'skills')

describe('Cronus Copilot CLI Plugin Package', () => {
  it('defines valid plugin.json metadata and component declarations', () => {
    const manifestPath = path.join(pluginDir, 'plugin.json')
    expect(fs.existsSync(manifestPath)).toBe(true)

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'))
    expect(manifest.$schema).toBe('https://agent-plugins.org/schemas/1.0.0/plugin.schema.json')
    expect(manifest.name).toBe('cronus')
    expect(manifest.version).toBe('0.2.4')
    expect(manifest.author).toEqual({ name: 'Cronus Team' })
    expect(manifest.engines).toBeUndefined()
    expect(manifest.skills).toBeUndefined()
    expect(manifest.agents).toBeUndefined()
    expect(manifest.extensions).toBeUndefined()
  })

  it('sources the cronus delivery skill from @cronus/skills with valid frontmatter and guide', () => {
    const skillPath = path.join(skillsSourceDir, 'cronus/SKILL.md')
    expect(fs.existsSync(skillPath)).toBe(true)

    const content = fs.readFileSync(skillPath, 'utf-8')
    expect(content).toContain('name: cronus')
    expect(content).toContain('description:')
    expect(content).toContain('L1–L5 Delivery Autonomy')
    expect(content).toContain('cronus ground')
    expect(content).toContain('cronus verify')
    expect(content).toContain('cronus prd context')
    expect(content).toContain('cronus prd draft')
    expect(content).toContain('/cronus start L1|L2')
    expect(content).toContain('cronus playbook list')
  })

  it('sources the cronus-rsi self-evolution skill from @cronus/skills with valid frontmatter and guide', () => {
    const skillPath = path.join(skillsSourceDir, 'cronus-rsi/SKILL.md')
    expect(fs.existsSync(skillPath)).toBe(true)

    const content = fs.readFileSync(skillPath, 'utf-8')
    expect(content).toContain('name: cronus-rsi')
    expect(content).toContain('description:')
    expect(content).toContain('Three-Phase Closed Loop')
    expect(content).toContain('Triage (Signals)')
    expect(content).toContain('Holdout Replay Verification')
  })

  it('regenerates plugin/skills from @cronus/skills at build time', () => {
    for (const skill of ['cronus', 'cronus-rsi']) {
      const pluginSkill = path.join(pluginDir, 'skills', skill, 'SKILL.md')
      const sourceSkill = path.join(skillsSourceDir, skill, 'SKILL.md')
      expect(fs.existsSync(pluginSkill), `missing plugin/skills/${skill}/SKILL.md; run the @cronus/copilot build`).toBe(true)
      expect(fs.readFileSync(pluginSkill, 'utf-8')).toBe(fs.readFileSync(sourceSkill, 'utf-8'))
    }
  })

  it('excludes optional-tier skills from the bundled plugin/skills', () => {
    for (const skill of ['grilling', 'tdd', 'code-review', 'handoff', 'wizard', 'writing-for-agents', 'commit-it', 'resolving-merge-conflicts']) {
      const pluginSkillDir = path.join(pluginDir, 'skills', skill)
      expect(fs.existsSync(pluginSkillDir), `optional skill ${skill} must not be bundled into plugin/skills`).toBe(false)
    }
  })

  it('declares specialized subagents for verification and adversarial review', () => {
    const verifierPath = path.join(pluginDir, 'com.github.copilot/agents/cronus-verifier.agent.md')
    const reviewerPath = path.join(pluginDir, 'com.github.copilot/agents/cronus-reviewer.agent.md')

    expect(fs.existsSync(verifierPath)).toBe(true)
    expect(fs.existsSync(reviewerPath)).toBe(true)

    const verifier = fs.readFileSync(verifierPath, 'utf-8')
    expect(verifier).toContain('name: cronus-verifier')
    expect(verifier).toContain('Gate 4 verification')

    const reviewer = fs.readFileSync(reviewerPath, 'utf-8')
    expect(reviewer).toContain('name: cronus-reviewer')
    expect(reviewer).toContain('Requirement Conformance')
    expect(reviewer).toContain('Correctness & Boundaries')
    expect(reviewer).toContain('Security & Guard Policies')
  })

  it('bundles the self-contained extension module inside plugin distribution', () => {
    const extPath = path.join(pluginDir, 'com.github.copilot/extensions/cronus/extension.mjs')
    expect(fs.existsSync(extPath)).toBe(true)

    const content = fs.readFileSync(extPath, 'utf-8')
    expect(content).toContain('cronus_status')
    expect(content).toContain('cronus_plan')
    expect(content).toContain('onUserPromptSubmitted')
    expect(content).toContain('onPreToolUse')
  })
})
