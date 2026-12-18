import { expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { resolveSkillsPayload, SkillsPayloadError } from '../../src/skills-command.js'

it('finds a payload at the explicit base directory', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-payload-')))
  fs.mkdirSync(path.join(root, 'skills/sample'), { recursive: true })
  fs.writeFileSync(path.join(root, 'skills.json'), '{"schemaVersion":1,"skills":[]}')
  const payload = resolveSkillsPayload(root)
  expect(payload.manifestPath).toBe(path.join(root, 'skills.json'))
  expect(payload.skillsRoot).toBe(path.join(root, 'skills'))
  fs.rmSync(root, { recursive: true, force: true })
})

it('walks up to the workspace packages/cronus-skills fallback from a nested directory', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-payload-')))
  const pkg = path.join(root, 'packages/cronus-skills')
  fs.mkdirSync(path.join(pkg, 'skills/sample'), { recursive: true })
  fs.writeFileSync(path.join(pkg, 'skills.json'), '{"schemaVersion":1,"skills":[]}')
  const nested = path.join(root, 'packages/cronus-core/dist/bin')
  fs.mkdirSync(nested, { recursive: true })
  const payload = resolveSkillsPayload(nested)
  expect(payload.manifestPath).toBe(path.join(pkg, 'skills.json'))
  fs.rmSync(root, { recursive: true, force: true })
})

it('fails closed with SkillsPayloadError when no payload exists or skills is not a directory', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-payload-')))
  try {
    const nested = path.join(root, 'deeply/nested')
    fs.mkdirSync(nested, { recursive: true })
    expect(() => resolveSkillsPayload(nested)).toThrow(SkillsPayloadError)

    // skills.json exists, but `skills` is a regular file rather than a directory
    fs.writeFileSync(path.join(nested, 'skills.json'), '{"schemaVersion":1,"skills":[]}')
    fs.writeFileSync(path.join(nested, 'skills'), 'not a directory')
    expect(() => resolveSkillsPayload(nested)).toThrow(SkillsPayloadError)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
