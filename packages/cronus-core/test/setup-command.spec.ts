import { afterEach, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseSetupCommand, runSetupCommand, setupValidate } from '../src/setup-command.js'

const roots: string[] = []

function fixture(files: Record<string, string> = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-setup-')))
  roots.push(root)
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(root, name), content)
  }
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

const VALID_CONFIG = JSON.stringify({ level: 'L1' })

const VALID_NATIVE = JSON.stringify({
  schemaVersion: 1,
  requirements: 'SPEC.md',
  scope: ['src'],
  checkInputs: ['src'],
  checks: [{ id: 'build', description: 'build passes', command: 'true' }],
  criteria: [{ id: 'AC1', description: 'build passes', checkIds: ['build'] }]
})

const VALID_TASTE = JSON.stringify({
  schemaVersion: 1,
  profiles: {
    default: {
      design: ['keep interfaces small'],
      implementation: ['prefer explicit code'],
      testing: ['cover edge cases'],
      delivery: ['report evidence']
    }
  }
})

it('reports a valid config with optional files absent as ok', () => {
  const root = fixture({ 'cronus.config.json': VALID_CONFIG })
  const result = setupValidate({ root })
  expect(result).toMatchObject({
    ok: true,
    action: 'validate',
    files: [
      { file: 'cronus.config.json', status: 'valid' },
      { file: 'cronus.native.json', status: 'absent' },
      { file: 'cronus.taste.json', status: 'absent' }
    ]
  })
  expect(runSetupCommand(['validate'], { root })).toMatchObject({ ok: true, output: expect.stringContaining('Setup valid') })
})

it('validates present native and taste files and supports --json output', () => {
  const root = fixture({
    'cronus.config.json': VALID_CONFIG,
    'cronus.native.json': VALID_NATIVE,
    'cronus.taste.json': VALID_TASTE
  })
  const run = runSetupCommand(['validate', '--json'], { root })
  expect(run.ok).toBe(true)
  const parsed = JSON.parse(run.output) as { ok: boolean; files: Array<{ file: string; status: string }> }
  expect(parsed.ok).toBe(true)
  expect(parsed.files.map(file => file.status)).toEqual(['valid', 'valid', 'valid'])
})

it('fails on an invalid config with an actionable message', () => {
  const root = fixture({ 'cronus.config.json': JSON.stringify({ level: 'L9' }) })
  const result = setupValidate({ root })
  expect(result.ok).toBe(false)
  expect(result.files[0]).toMatchObject({ status: 'invalid', error: expect.stringContaining('[Cronus Config]') })
})

it('fails on invalid native policy content but keeps a valid config', () => {
  const root = fixture({
    'cronus.config.json': VALID_CONFIG,
    'cronus.native.json': JSON.stringify({ schemaVersion: 1, requirements: 'SPEC.md', scope: ['src'], checkInputs: ['src'], checks: [], criteria: [] })
  })
  const result = setupValidate({ root })
  expect(result.ok).toBe(false)
  expect(result.files[0]).toMatchObject({ file: 'cronus.config.json', status: 'valid' })
  expect(result.files[1]).toMatchObject({ file: 'cronus.native.json', status: 'invalid', error: expect.stringContaining('Checks must be non-empty') })
  expect(result.files[2]).toMatchObject({ file: 'cronus.taste.json', status: 'absent' })
})

it('fails on malformed native JSON', () => {
  const root = fixture({
    'cronus.config.json': VALID_CONFIG,
    'cronus.native.json': '{ not json'
  })
  const result = setupValidate({ root })
  expect(result.files[1]).toMatchObject({ file: 'cronus.native.json', status: 'invalid' })
})

it('fails on an invalid taste catalog without resolving a selection', () => {
  const root = fixture({
    'cronus.config.json': VALID_CONFIG,
    'cronus.taste.json': JSON.stringify({ schemaVersion: 1, profiles: { '': [] } })
  })
  const result = setupValidate({ root })
  expect(result.ok).toBe(false)
  expect(result.files[2]).toMatchObject({ file: 'cronus.taste.json', status: 'invalid', error: expect.stringContaining('[Cronus Taste]') })
})

it('fails when no config file exists', () => {
  const root = fixture()
  const result = setupValidate({ root })
  expect(result.ok).toBe(false)
  expect(result.files[0]).toMatchObject({ file: 'cronus.config.json', status: 'absent', error: expect.stringContaining('Cronus requires a project config') })
})

it('accepts .cronusrc.json as the config file', () => {
  const root = fixture({ '.cronusrc.json': VALID_CONFIG })
  const result = setupValidate({ root })
  expect(result.ok).toBe(true)
  expect(result.files[0]).toMatchObject({ file: '.cronusrc.json', status: 'valid' })
})

it('rejects unknown subcommands and options deterministically', () => {
  const root = fixture({ 'cronus.config.json': VALID_CONFIG })
  expect(() => parseSetupCommand(['check'])).toThrow('Expected validate')
  expect(() => parseSetupCommand(['validate', '--verbose'])).toThrow('Unknown option: --verbose')
  const run = runSetupCommand(['check'], { root })
  expect(run).toMatchObject({ ok: false, output: expect.stringContaining('Expected validate') })
})
