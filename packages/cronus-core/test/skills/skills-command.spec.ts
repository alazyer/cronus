import { afterEach, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { contentHash, runSkillsCommand, skillsInstall, skillsList, skillsUninstall } from '../../src/skills-command.js'
import { readSkillsLockfile, SkillsLockfileError } from '../../src/skills-lock.js'
import { cleanupFixtures, skillsFixture } from './fixtures.js'
import type { SkillsFixture } from './fixtures.js'

const roots: string[] = []
function fixture(): SkillsFixture {
  const created = skillsFixture()
  roots.push(created.root)
  return created
}

afterEach(() => {
  cleanupFixtures(roots)
})

it('installs byte-exact (including nested files) and records lockfile ownership', () => {
  const f = fixture()
  const result = skillsInstall(['sample'], { payload: f.payload, home: f.home }, 'claude-code')
  const target = path.join(f.home, '.claude/skills/sample')
  expect(result.installed).toHaveLength(1)
  expect(result.installed[0]).toMatchObject({ skillId: 'sample', channel: 'claude-code', warnings: [] })
  expect(fs.readFileSync(path.join(target, 'SKILL.md'), 'utf8'))
    .toBe(fs.readFileSync(path.join(f.payload.skillsRoot, 'sample/SKILL.md'), 'utf8'))
  expect(fs.readFileSync(path.join(target, 'agents/openai.yaml'), 'utf8'))
    .toBe(fs.readFileSync(path.join(f.payload.skillsRoot, 'sample/agents/openai.yaml'), 'utf8'))
  expect(fs.existsSync(path.join(f.home, '.claude/skills/sample/agents/openai.yaml'))).toBe(true)

  const lock = readSkillsLockfile(path.join(f.home, '.cronus/skills-lock.json'))
  expect(lock.skills).toHaveLength(1)
  expect(lock.skills[0]).toMatchObject({ skillId: 'sample', host: 'claude-code', dir: target, contentHash: result.installed[0]!.contentHash })
})

it('is idempotent: reinstalling an owned skill keeps one lock entry and the same hash', () => {
  const f = fixture()
  const first = skillsInstall(['sample'], { payload: f.payload, home: f.home }, 'claude-code')
  const second = skillsInstall(['sample'], { payload: f.payload, home: f.home }, 'claude-code')
  expect(second.installed[0]!.contentHash).toBe(first.installed[0]!.contentHash)
  const lock = readSkillsLockfile(path.join(f.home, '.cronus/skills-lock.json'))
  expect(lock.skills).toHaveLength(1)
})

it('detects drift after content mutation and returns to up-to-date after reinstall', () => {
  const f = fixture()
  skillsInstall(['sample'], { payload: f.payload, home: f.home }, 'claude-code')
  const target = path.join(f.home, '.claude/skills/sample')
  fs.writeFileSync(path.join(target, 'SKILL.md'), 'mutated by hand\n')

  const drifted = skillsList({ payload: f.payload, home: f.home }, 'claude-code')
  expect(drifted.channels[0]!.installed[0]).toMatchObject({ skillId: 'sample', status: 'drift' })

  skillsInstall(['sample'], { payload: f.payload, home: f.home }, 'claude-code')
  const restored = skillsList({ payload: f.payload, home: f.home }, 'claude-code')
  expect(restored.channels[0]!.installed[0]).toMatchObject({ skillId: 'sample', status: 'up-to-date' })
  expect(fs.readFileSync(path.join(target, 'SKILL.md'), 'utf8'))
    .toBe(fs.readFileSync(path.join(f.payload.skillsRoot, 'sample/SKILL.md'), 'utf8'))
})

it('never touches foreign skill directories on install, uninstall, or list', () => {
  const f = fixture()
  const foreignDir = path.join(f.home, '.claude/skills/sample')
  fs.mkdirSync(foreignDir, { recursive: true })
  fs.writeFileSync(path.join(foreignDir, 'SKILL.md'), 'hand-written by the user\n')

  expect(() => skillsInstall(['sample'], { payload: f.payload, home: f.home }, 'claude-code'))
    .toThrow(/Refusing to overwrite unowned directory/)
  expect(() => skillsUninstall(['sample'], { payload: f.payload, home: f.home }, 'claude-code'))
    .toThrow(/not owned by Cronus/)
  expect(fs.readFileSync(path.join(foreignDir, 'SKILL.md'), 'utf8')).toBe('hand-written by the user\n')

  const listed = skillsList({ payload: f.payload, home: f.home }, 'claude-code')
  expect(listed.channels[0]!.foreign).toEqual(['sample'])
  expect(listed.channels[0]!.installed).toEqual([])
})

it('fails closed on unknown ids, unshipped manifest ids, and unknown channels', () => {
  const f = fixture()
  expect(() => skillsInstall(['nope'], { payload: f.payload, home: f.home }, 'claude-code')).toThrow(/Unknown skill id: nope/)
  expect(() => skillsInstall(['ghost'], { payload: f.payload, home: f.home }, 'claude-code')).toThrow(/missing from the payload/)
  expect(() => skillsInstall(['sample'], { payload: f.payload, home: f.home }, 'codex')).toThrow(/Unknown skills channel: codex/)
})

it('warns when installing core-tier skills on plugin-capable channels only', () => {
  const f = fixture()
  const onClaude = skillsInstall(['core-skill'], { payload: f.payload, home: f.home }, 'claude-code')
  expect(onClaude.installed[0]!.warnings).toEqual([])
  const onOpencode = skillsInstall(['core-skill'], { payload: f.payload, home: f.home }, 'opencode')
  expect(onOpencode.installed[0]!.warnings).toEqual([expect.stringContaining('plugin already ships core skills')])
})

it('uninstalls only lockfile-owned entries and reports not-installed afterwards', () => {
  const f = fixture()
  skillsInstall(['sample'], { payload: f.payload, home: f.home }, 'claude-code')
  const foreignDir = path.join(f.home, '.claude/skills/foreign')
  fs.mkdirSync(foreignDir, { recursive: true })
  fs.writeFileSync(path.join(foreignDir, 'SKILL.md'), 'user content\n')

  const result = skillsUninstall(['sample'], { payload: f.payload, home: f.home }, 'claude-code')
  expect(result.removed[0]).toMatchObject({ skillId: 'sample', channel: 'claude-code' })
  expect(fs.existsSync(path.join(f.home, '.claude/skills/sample'))).toBe(false)
  expect(fs.existsSync(path.join(foreignDir, 'SKILL.md'))).toBe(true)
  const lock = readSkillsLockfile(path.join(f.home, '.cronus/skills-lock.json'))
  expect(lock.skills).toEqual([])
  expect(() => skillsUninstall(['sample'], { payload: f.payload, home: f.home }, 'claude-code')).toThrow(/not installed on claude-code/)
})

it('treats a corrupt lockfile as a hard error instead of overwriting it', () => {
  const f = fixture()
  const lockPath = path.join(f.home, '.cronus/skills-lock.json')
  fs.mkdirSync(path.dirname(lockPath), { recursive: true })
  fs.writeFileSync(lockPath, '{ not json')
  expect(() => skillsInstall(['sample'], { payload: f.payload, home: f.home }, 'claude-code')).toThrow(SkillsLockfileError)
  expect(() => skillsList({ payload: f.payload, home: f.home }, 'claude-code')).toThrow(SkillsLockfileError)
  expect(fs.readFileSync(lockPath, 'utf8')).toBe('{ not json')
})

it('runSkillsCommand renders text or JSON and reports command errors without throwing', () => {
  const f = fixture()
  const installed = runSkillsCommand(['install', 'sample', '--host', 'claude-code'], { payload: f.payload, home: f.home })
  expect(installed.ok).toBe(true)
  expect(installed.output).toContain('✓ installed sample → claude-code')

  const listed = runSkillsCommand(['list', '--host', 'claude-code', '--json'], { payload: f.payload, home: f.home })
  const parsed = JSON.parse(listed.output) as { channels: Array<{ channel: string; installed: Array<{ skillId: string; status: string }> }> }
  expect(parsed.channels[0]!.installed[0]).toMatchObject({ skillId: 'sample', status: 'up-to-date' })

  const unknown = runSkillsCommand(['install', 'nope'], { payload: f.payload, home: f.home })
  expect(unknown.ok).toBe(false)
  expect(unknown.output).toContain('Unknown skill id: nope')

  const unknownJson = runSkillsCommand(['install', 'nope', '--json'], { payload: f.payload, home: f.home })
  expect(JSON.parse(unknownJson.output)).toMatchObject({ ok: false, error: { code: 'UNKNOWN_SKILL' } })
})

it('contentHash is stable across readdir order and changes with content', () => {
  const f = fixture()
  const sample = path.join(f.payload.skillsRoot, 'sample')
  const direct = contentHash(sample)
  expect(contentHash(sample)).toBe(direct)
  fs.writeFileSync(path.join(sample, 'extra.md'), 'extra\n')
  expect(contentHash(sample)).not.toBe(direct)
})
