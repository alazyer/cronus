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
    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf-8')) as { version: string }
    expect(fs.existsSync(manifestPath)).toBe(true)

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'))
    expect(manifest.$schema).toBe('https://agent-plugins.org/schemas/1.0.0/plugin.schema.json')
    expect(manifest.name).toBe('cronus')
    expect(manifest.version).toBe(pkg.version)
    expect(manifest.author).toEqual({ name: 'Cronus Team' })
    expect(manifest.engines).toBeUndefined()
    expect(manifest.skills).toBeUndefined()
    expect(manifest.agents).toBeUndefined()
    expect(manifest.extensions).toBeUndefined()
  })

  it('sources the cronus delivery skill from @cronus/skills without legacy standalone CLI sections', () => {
    const skillPath = path.join(skillsSourceDir, 'cronus/SKILL.md')
    expect(fs.existsSync(skillPath)).toBe(true)

    const content = fs.readFileSync(skillPath, 'utf-8')
    expect(content).toContain('name: cronus')
    expect(content).toContain('description:')
    expect(content).toContain('cronus prd context')
    expect(content).toContain('cronus prd draft')
    expect(content).toContain('/cronus start L1|L2')
    expect(content).toContain('cronus setup validate')
    for (const legacy of ['cronus ground', 'cronus signoff', 'cronus fix', 'cronus run', 'cronus playbook']) {
      expect(content, `legacy command "${legacy}" must not appear in cronus/SKILL.md`).not.toContain(legacy)
    }
  })

  it('bundles only the 2 core skills (cronus and cronus-setup) byte-identical to @cronus/skills', () => {
    const bundled = fs
      .readdirSync(path.join(pluginDir, 'skills'), { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name)
      .sort()
    expect(bundled).toEqual(['cronus', 'cronus-setup'])

    for (const skill of ['cronus', 'cronus-setup']) {
      const pluginSkill = path.join(pluginDir, 'skills', skill, 'SKILL.md')
      const sourceSkill = path.join(skillsSourceDir, skill, 'SKILL.md')
      expect(fs.existsSync(pluginSkill), `missing plugin/skills/${skill}/SKILL.md; run the @cronus/copilot build`).toBe(true)
      expect(fs.readFileSync(pluginSkill, 'utf-8')).toBe(fs.readFileSync(sourceSkill, 'utf-8'))
    }
  })

  it('excludes cronus-rsi and all 8 optional-tier skills from the bundled plugin/skills', () => {
    for (const skill of [
      'cronus-rsi',
      'blast-radius',
      'diagnosing-bugs',
      'grilling',
      'in-your-own-words',
      'tdd',
      'code-review',
      'correct',
      'create-verification-skill',
    ]) {
      const pluginSkillDir = path.join(pluginDir, 'skills', skill)
      expect(fs.existsSync(pluginSkillDir), `skill ${skill} must not be bundled into plugin/skills`).toBe(false)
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

  it('declares an Agent Plugins 1.0 MCP server and Copilot hooks without shipping a Copilot extension', () => {
    const mcpPath = path.join(pluginDir, 'mcp.json')
    expect(fs.existsSync(mcpPath)).toBe(true)
    const mcp = JSON.parse(fs.readFileSync(mcpPath, 'utf-8'))
    expect(mcp.$schema).toBe('https://agent-plugins.org/schemas/1.0.0/mcp.schema.json')
    expect(mcp.mcpServers.cronus).toEqual({
      type: 'stdio',
      command: 'node',
      args: ['${PLUGIN_ROOT}/server/index.mjs']
    })

    const hooksPath = path.join(pluginDir, 'com.github.copilot/hooks/hooks.json')
    expect(fs.existsSync(hooksPath)).toBe(true)
    const hooks = JSON.parse(fs.readFileSync(hooksPath, 'utf-8'))
    expect(hooks.version).toBe(1)
    expect(Object.keys(hooks.hooks).sort()).toEqual([
      'postToolUse', 'postToolUseFailure', 'preToolUse', 'sessionEnd', 'userPromptSubmitted', 'userPromptTransformed'
    ])
    for (const [event, entries] of Object.entries(hooks.hooks)) {
      expect(entries).toEqual([{
        type: 'command',
        bash: `exec node "\${PLUGIN_ROOT}/server/index.mjs" --hook ${event}`,
        powershell: `node "\${PLUGIN_ROOT}/server/index.mjs" --hook ${event}`,
        timeoutSec: expect.any(Number)
      }])
    }

    const serverPath = path.join(pluginDir, 'server/index.mjs')
    expect(fs.existsSync(serverPath)).toBe(true)
    const content = fs.readFileSync(serverPath, 'utf-8')
    expect(content).toContain('cronus_status')
    expect(content).toContain('cronus_plan')
    expect(content).toContain('userPromptSubmitted')
    expect(content).toContain('preToolUse')

    expect(fs.existsSync(path.join(pluginDir, 'com.github.copilot/extensions'))).toBe(false)
  })
})
