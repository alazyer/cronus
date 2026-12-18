import { afterEach, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  contentHash, readSkillsLockfile, runSkillsCommand, skillsInstall,
  skillsList, SkillsLockfileError, SkillsPayloadError, skillsUninstall
} from '../../src/skills-command.js'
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

it('warns on core-tier installs only for channels whose plugin ships core skills', () => {
  const f = fixture()
  const onClaude = skillsInstall(['core-skill'], { payload: f.payload, home: f.home }, 'claude-code')
  expect(onClaude.installed[0]!.warnings).toEqual([])
  const onOpencode = skillsInstall(['core-skill'], { payload: f.payload, home: f.home }, 'opencode')
  expect(onOpencode.installed[0]!.warnings).toEqual([])
  const onPi = skillsInstall(['core-skill'], { payload: f.payload, home: f.home }, 'pi')
  expect(onPi.installed[0]!.warnings).toEqual([])

  const onBundledPlugin = skillsInstall(['core-skill'], {
    payload: f.payload,
    home: f.home,
    channels: [{
      id: 'bundled-host',
      displayName: 'Bundled Host',
      homeSkillsRoot: '.bundled/skills',
      envVar: 'CRONUS_SKILLS_DIR_BUNDLED',
      pluginShipsCoreSkills: true
    }]
  }, 'bundled-host')
  expect(onBundledPlugin.installed[0]!.warnings).toEqual([expect.stringContaining('plugin already ships core skills')])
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

it('preflights multi-skill and multi-channel installs before mutating disk or lockfile', () => {
  const f = fixture()
  const foreignCore = path.join(f.home, '.claude/skills/core-skill')
  fs.mkdirSync(foreignCore, { recursive: true })
  fs.writeFileSync(path.join(foreignCore, 'SKILL.md'), 'foreign\n')

  expect(() => skillsInstall(['sample', 'core-skill'], { payload: f.payload, home: f.home }, 'claude-code'))
    .toThrow(/Refusing to overwrite unowned directory/)
  expect(fs.existsSync(path.join(f.home, '.claude/skills/sample'))).toBe(false)
  expect(fs.existsSync(path.join(f.home, '.cronus/skills-lock.json'))).toBe(false)

  fs.rmSync(foreignCore, { recursive: true, force: true })
  const foreignOpencode = path.join(f.home, '.config/opencode/skill/sample')
  fs.mkdirSync(foreignOpencode, { recursive: true })
  expect(() => skillsInstall(['sample'], { payload: f.payload, home: f.home }))
    .toThrow(/Refusing to overwrite unowned directory/)
  expect(fs.existsSync(path.join(f.home, '.claude/skills/sample'))).toBe(false)
  expect(fs.existsSync(path.join(f.home, '.cronus/skills-lock.json'))).toBe(false)
})

it('deduplicates repeated skill ids and preflights multi-skill uninstalls atomically', () => {
  const f = fixture()
  const installed = skillsInstall(['sample', 'sample'], { payload: f.payload, home: f.home }, 'claude-code')
  expect(installed.installed).toHaveLength(1)
  expect(readSkillsLockfile(path.join(f.home, '.cronus/skills-lock.json')).skills).toHaveLength(1)

  expect(() => skillsUninstall(['sample', 'core-skill'], { payload: f.payload, home: f.home }, 'claude-code'))
    .toThrow(/not installed on claude-code/)
  expect(fs.existsSync(path.join(f.home, '.claude/skills/sample/SKILL.md'))).toBe(true)
  expect(readSkillsLockfile(path.join(f.home, '.cronus/skills-lock.json')).skills).toHaveLength(1)

  const removed = skillsUninstall(['sample', 'sample'], { payload: f.payload, home: f.home }, 'claude-code')
  expect(removed.removed).toHaveLength(1)
  expect(fs.existsSync(path.join(f.home, '.claude/skills/sample'))).toBe(false)
  expect(readSkillsLockfile(path.join(f.home, '.cronus/skills-lock.json')).skills).toEqual([])
})

it('multi-channel uninstall without --host removes owned channels, skips unowned/foreign, and fails only when unowned everywhere', () => {
  const f = fixture()
  skillsInstall(['sample'], { payload: f.payload, home: f.home }, 'claude-code')
  const foreignOnOpencode = path.join(f.home, '.config/opencode/skill/sample')
  fs.mkdirSync(foreignOnOpencode, { recursive: true })
  fs.writeFileSync(path.join(foreignOnOpencode, 'SKILL.md'), 'keep foreign\n')

  const removed = skillsUninstall(['sample'], { payload: f.payload, home: f.home })
  expect(removed.removed).toHaveLength(1)
  expect(removed.removed[0]).toMatchObject({ skillId: 'sample', channel: 'claude-code' })
  expect(fs.existsSync(path.join(f.home, '.claude/skills/sample'))).toBe(false)
  expect(fs.readFileSync(path.join(foreignOnOpencode, 'SKILL.md'), 'utf8')).toBe('keep foreign\n')
  expect(readSkillsLockfile(path.join(f.home, '.cronus/skills-lock.json')).skills).toEqual([])

  // Now unowned everywhere, with foreign dir still present on opencode -> FOREIGN_SKILL_DIR
  expect(() => skillsUninstall(['sample'], { payload: f.payload, home: f.home }))
    .toThrow(/not owned by Cronus/)
  expect(fs.readFileSync(path.join(foreignOnOpencode, 'SKILL.md'), 'utf8')).toBe('keep foreign\n')

  // Remove foreign dir -> now unowned everywhere with no foreign dir -> NOT_INSTALLED
  fs.rmSync(foreignOnOpencode, { recursive: true, force: true })
  expect(() => skillsUninstall(['sample'], { payload: f.payload, home: f.home }))
    .toThrow(/not installed/)
})

it('stages installs atomically: preserves existing install if staging copy fails and writes lockfile via temp+rename', () => {
  const f = fixture()
  skillsInstall(['sample'], { payload: f.payload, home: f.home }, 'claude-code')
  const skillsDir = path.join(f.home, '.claude/skills')
  const cronusDir = path.join(f.home, '.cronus')
  const installedSkillMd = path.join(skillsDir, 'sample/SKILL.md')
  const originalContent = fs.readFileSync(installedSkillMd, 'utf8')

  const cpSpy = vi.spyOn(fs, 'cpSync').mockImplementationOnce(() => {
    throw new Error('simulated copy failure')
  })
  try {
    expect(() => skillsInstall(['sample'], { payload: f.payload, home: f.home }, 'claude-code')).toThrow('simulated copy failure')
  } finally {
    cpSpy.mockRestore()
  }
  expect(fs.readFileSync(installedSkillMd, 'utf8')).toBe(originalContent)
  expect(fs.readdirSync(skillsDir)).toEqual(['sample'])

  const renameSpy = vi.spyOn(fs, 'renameSync')
  try {
    skillsInstall(['sample'], { payload: f.payload, home: f.home }, 'claude-code')
    expect(renameSpy.mock.calls.some(([, dest]) => dest === path.join(cronusDir, 'skills-lock.json'))).toBe(true)
  } finally {
    renameSpy.mockRestore()
  }
  expect(fs.readdirSync(skillsDir)).toEqual(['sample'])
  expect(fs.readdirSync(cronusDir)).toEqual(['skills-lock.json'])
})

it('uses lstat for collision checks and refuses relocated-root overwrites and tampered owned.dir outside channel root', () => {
  const f = fixture()
  const altRoot = path.join(f.root, 'alt-claude-skills')
  skillsInstall(['sample'], { payload: f.payload, home: f.home, env: { CRONUS_SKILLS_DIR_CLAUDE_CODE: altRoot } }, 'claude-code')

  // Relocated root: foreign dir at default root must not be overwritten
  const foreignDefault = path.join(f.home, '.claude/skills/sample')
  fs.mkdirSync(foreignDefault, { recursive: true })
  fs.writeFileSync(path.join(foreignDefault, 'SKILL.md'), 'user-owned\n')

  expect(() => skillsInstall(['sample'], { payload: f.payload, home: f.home }, 'claude-code'))
    .toThrow(/Refusing to overwrite unowned directory/)
  expect(fs.readFileSync(path.join(foreignDefault, 'SKILL.md'), 'utf8')).toBe('user-owned\n')
  expect(fs.existsSync(path.join(altRoot, 'sample/SKILL.md'))).toBe(true)

  // Dangling symlink at target is detected via lstat as foreign on both install and uninstall
  const dangling = path.join(f.home, '.claude/skills/core-skill')
  fs.symlinkSync(path.join(f.root, 'does-not-exist'), dangling)
  expect(() => skillsInstall(['core-skill'], { payload: f.payload, home: f.home }, 'claude-code'))
    .toThrow(/Refusing to overwrite unowned directory/)
  expect(() => skillsUninstall(['core-skill'], { payload: f.payload, home: f.home }, 'claude-code'))
    .toThrow(/not owned by Cronus/)
  expect(fs.lstatSync(dangling).isSymbolicLink()).toBe(true)

  // Tampered lockfile owned.dir outside channel root must be rejected before rmSync/cpSync
  const victimDir = path.join(f.root, 'outside/sample')
  fs.mkdirSync(victimDir, { recursive: true })
  fs.writeFileSync(path.join(victimDir, 'keep.txt'), 'precious\n')
  const lockPath = path.join(f.home, '.cronus/skills-lock.json')
  fs.writeFileSync(lockPath, JSON.stringify({
    schemaVersion: 1,
    skills: [{ skillId: 'sample', host: 'claude-code', dir: victimDir, contentHash: 'abc', installedAt: '2026-01-01T00:00:00Z' }]
  }))
  fs.rmSync(foreignDefault, { recursive: true, force: true })
  expect(() => skillsUninstall(['sample'], { payload: f.payload, home: f.home }, 'claude-code')).toThrow(SkillsLockfileError)
  expect(() => skillsInstall(['sample'], { payload: f.payload, home: f.home }, 'claude-code')).toThrow(SkillsLockfileError)
  expect(fs.readFileSync(path.join(victimDir, 'keep.txt'), 'utf8')).toBe('precious\n')
  expect(fs.existsSync(foreignDefault)).toBe(false)
})

it('rejects unsafe skill ids, null/malformed/duplicate lockfile entries, and duplicate/traversal manifest ids', () => {
  const f = fixture()
  const lockPath = path.join(f.home, '.cronus/skills-lock.json')
  fs.mkdirSync(path.dirname(lockPath), { recursive: true })

  // null entry in lockfile
  fs.writeFileSync(lockPath, JSON.stringify({ schemaVersion: 1, skills: [null] }))
  expect(() => readSkillsLockfile(lockPath)).toThrow(SkillsLockfileError)

  // traversal skillId in lockfile
  fs.writeFileSync(lockPath, JSON.stringify({
    schemaVersion: 1,
    skills: [{ skillId: '../escape', host: 'claude-code', dir: '/tmp/escape', contentHash: 'abc', installedAt: '2026-01-01T00:00:00Z' }]
  }))
  expect(() => readSkillsLockfile(lockPath)).toThrow(SkillsLockfileError)

  // mismatched basename or relative dir in lockfile
  fs.writeFileSync(lockPath, JSON.stringify({
    schemaVersion: 1,
    skills: [{ skillId: 'sample', host: 'claude-code', dir: 'relative/sample', contentHash: 'abc', installedAt: '2026-01-01T00:00:00Z' }]
  }))
  expect(() => readSkillsLockfile(lockPath)).toThrow(SkillsLockfileError)

  // duplicate (host, skillId) entry in lockfile
  fs.writeFileSync(lockPath, JSON.stringify({
    schemaVersion: 1,
    skills: [
      { skillId: 'sample', host: 'claude-code', dir: path.join(f.home, '.claude/skills/sample'), contentHash: 'a', installedAt: '2026-01-01T00:00:00Z' },
      { skillId: 'sample', host: 'claude-code', dir: path.join(f.home, '.claude/skills/sample'), contentHash: 'b', installedAt: '2026-01-01T00:00:00Z' }
    ]
  }))
  expect(() => readSkillsLockfile(lockPath)).toThrow(SkillsLockfileError)

  // traversal skillId passed directly to uninstall/install
  fs.rmSync(lockPath, { force: true })
  expect(() => skillsUninstall(['../escape'], { payload: f.payload, home: f.home }, 'claude-code')).toThrow(/Invalid skill id/)

  // traversal skillId in manifest
  fs.writeFileSync(f.payload.manifestPath, JSON.stringify({
    schemaVersion: 1,
    skills: [{ id: '../evil', tier: 'optional', description: 'bad', provenance: { origin: 'x', license: 'MIT', vendoredAt: '2026-12-15' } }]
  }))
  expect(() => skillsList({ payload: f.payload, home: f.home }, 'claude-code')).toThrow(/malformed/)

  // duplicate skillId in manifest
  fs.writeFileSync(f.payload.manifestPath, JSON.stringify({
    schemaVersion: 1,
    skills: [
      { id: 'sample', tier: 'optional', description: 'a', provenance: { origin: 'x', license: 'MIT', vendoredAt: '2026-12-15' } },
      { id: 'sample', tier: 'optional', description: 'b', provenance: { origin: 'x', license: 'MIT', vendoredAt: '2026-12-15' } }
    ]
  }))
  expect(() => skillsList({ payload: f.payload, home: f.home }, 'claude-code')).toThrow(/duplicate skill id/)
})

it('handles symlinks safely in contentHash, rejects symlinks in shipped payload, and reports drift/missing/foreign accurately', () => {
  const f = fixture()
  const installed = skillsInstall(['sample'], { payload: f.payload, home: f.home }, 'claude-code')
  const recordedHash = installed.installed[0]!.contentHash
  const installedDir = path.join(f.home, '.claude/skills/sample')

  // Upstream payload update surfaces as drift even when installed dir matches lockfile hash
  fs.writeFileSync(path.join(f.payload.skillsRoot, 'sample/SKILL.md'), '---\nname: sample\ndescription: Sample skill\n---\n\nUpgraded.\n')
  const upgraded = skillsList({ payload: f.payload, home: f.home }, 'claude-code')
  expect(upgraded.channels[0]!.installed[0]).toMatchObject({
    skillId: 'sample',
    status: 'drift',
    installedHash: recordedHash,
    currentHash: recordedHash
  })

  // Broken symlink and directory symlink inside installed dir hash safely via readlinkSync (no ENOENT/EISDIR)
  fs.symlinkSync(path.join(f.root, 'missing-target'), path.join(installedDir, 'broken-link'))
  fs.symlinkSync(path.join(installedDir, 'agents'), path.join(installedDir, 'dir-link'))
  expect(() => contentHash(installedDir)).not.toThrow()
  expect(skillsList({ payload: f.payload, home: f.home }, 'claude-code').channels[0]!.installed[0]!.status).toBe('drift')

  // Symlinked foreign skill directory is reported under foreign
  const extSkill = path.join(f.root, 'ext-skill')
  fs.mkdirSync(extSkill, { recursive: true })
  fs.symlinkSync(extSkill, path.join(f.home, '.claude/skills/linked-foreign'))
  expect(skillsList({ payload: f.payload, home: f.home }, 'claude-code').channels[0]!.foreign).toEqual(['linked-foreign'])

  // Non-directory owned path (regular file) survives as drift with currentHash: null
  fs.rmSync(installedDir, { recursive: true, force: true })
  fs.writeFileSync(installedDir, 'not a dir\n')
  expect(skillsList({ payload: f.payload, home: f.home }, 'claude-code').channels[0]!.installed[0]).toMatchObject({
    skillId: 'sample',
    status: 'drift',
    installedHash: recordedHash,
    currentHash: null
  })

  // Missing owned path preserves installedHash from lockfile
  fs.rmSync(installedDir, { force: true })
  expect(skillsList({ payload: f.payload, home: f.home }, 'claude-code').channels[0]!.installed[0]).toMatchObject({
    skillId: 'sample',
    status: 'missing',
    installedHash: recordedHash,
    currentHash: null
  })

  // Symlink inside shipped payload is rejected before copy
  const f2 = fixture()
  fs.symlinkSync('/etc/hosts', path.join(f2.payload.skillsRoot, 'sample/escape'))
  expect(() => skillsInstall(['sample'], { payload: f2.payload, home: f2.home }, 'claude-code')).toThrow(/forbidden symlink/)
  expect(fs.existsSync(path.join(f2.home, '.claude/skills/sample'))).toBe(false)
})

it('runSkillsCommand catches parse, list extra-arg, lockfile, and payload errors into structured JSON envelopes', () => {
  const f = fixture()

  const badUsage = runSkillsCommand(['install', '--json'], { payload: f.payload, home: f.home })
  expect(badUsage.ok).toBe(false)
  expect(JSON.parse(badUsage.output)).toMatchObject({ ok: false, error: { code: 'USAGE' } })

  const extraListArg = runSkillsCommand(['list', 'extra-id', '--json'], { payload: f.payload, home: f.home })
  expect(extraListArg.ok).toBe(false)
  expect(JSON.parse(extraListArg.output)).toMatchObject({ ok: false, error: { code: 'USAGE' } })

  const dupHost = runSkillsCommand(['list', '--host', 'claude-code', '--host', 'pi', '--json'], { payload: f.payload, home: f.home })
  expect(dupHost.ok).toBe(false)
  expect(JSON.parse(dupHost.output)).toMatchObject({ ok: false, error: { code: 'USAGE' } })

  const lockPath = path.join(f.home, '.cronus/skills-lock.json')
  fs.mkdirSync(path.dirname(lockPath), { recursive: true })
  fs.writeFileSync(lockPath, '{ bad json')
  const corruptLock = runSkillsCommand(['list', '--json'], { payload: f.payload, home: f.home })
  expect(corruptLock.ok).toBe(false)
  expect(JSON.parse(corruptLock.output)).toMatchObject({ ok: false, error: { code: 'INVALID_SKILLS_LOCKFILE' } })

  const missingPayload = runSkillsCommand(['list', '--json'], {
    home: f.home,
    get payload(): never {
      throw new SkillsPayloadError('No @cronus/skills payload found')
    }
  })
  expect(missingPayload.ok).toBe(false)
  expect(JSON.parse(missingPayload.output)).toMatchObject({ ok: false, error: { code: 'MISSING_SKILLS_PAYLOAD' } })
})
