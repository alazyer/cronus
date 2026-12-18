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

const VALID_NATIVE = JSON.stringify({
  requirements: 'SPEC.md',
  scope: ['src'],
  checkInputs: ['src'],
  checks: [{ id: 'build', description: 'build passes', command: 'true' }],
  criteria: [{ id: 'AC1', description: 'build passes', checkIds: ['build'] }]
})

it('reports a valid cronus.native.json without requiring retired cronus.config.json or taste', () => {
  const root = fixture({ 'cronus.native.json': VALID_NATIVE })
  const result = setupValidate({ root })
  expect(result).toMatchObject({
    ok: true,
    action: 'validate',
    files: [{ file: 'cronus.native.json', status: 'valid' }]
  })
  expect(runSetupCommand(['validate'], { root })).toMatchObject({ ok: true, output: expect.stringContaining('Setup valid') })
})

it('supports --json output for valid native policy', () => {
  const root = fixture({ 'cronus.native.json': VALID_NATIVE })
  const run = runSetupCommand(['validate', '--json'], { root })
  expect(run.ok).toBe(true)
  const parsed = JSON.parse(run.output) as { ok: boolean; files: Array<{ file: string; status: string }> }
  expect(parsed.ok).toBe(true)
  expect(parsed.files.map(file => file.status)).toEqual(['valid'])
})

it('fails on invalid native policy content', () => {
  const root = fixture({
    'cronus.native.json': JSON.stringify({ requirements: 'SPEC.md', scope: ['src'], checkInputs: ['src'], checks: [], criteria: [] })
  })
  const result = setupValidate({ root })
  expect(result.ok).toBe(false)
  expect(result.files[0]).toMatchObject({ file: 'cronus.native.json', status: 'invalid', error: expect.stringContaining('Checks must be non-empty') })
})

it('fails on malformed native JSON', () => {
  const root = fixture({
    'cronus.native.json': '{ not json'
  })
  const result = setupValidate({ root })
  expect(result.ok).toBe(false)
  expect(result.files[0]).toMatchObject({ file: 'cronus.native.json', status: 'invalid' })
})

it('rejects removed taste and knowledge fields in cronus.native.json', () => {
  const root = fixture({
    'cronus.native.json': JSON.stringify({
      ...JSON.parse(VALID_NATIVE),
      knowledge: { mode: 'suggest' }
    })
  })
  const result = setupValidate({ root })
  expect(result.ok).toBe(false)
  expect(result.files[0]).toMatchObject({ file: 'cronus.native.json', status: 'invalid' })
})

it('fails when cronus.native.json is missing', () => {
  const root = fixture()
  const result = setupValidate({ root })
  expect(result.ok).toBe(false)
  expect(result.files[0]).toMatchObject({ file: 'cronus.native.json', status: 'absent', error: expect.stringContaining('requires a native policy') })
})

it('rejects unknown subcommands and options deterministically', () => {
  const root = fixture({ 'cronus.native.json': VALID_NATIVE })
  expect(() => parseSetupCommand(['check'])).toThrow('Expected validate')
  expect(() => parseSetupCommand(['validate', '--verbose'])).toThrow('Unknown option: --verbose')
  const run = runSetupCommand(['check'], { root })
  expect(run).toMatchObject({ ok: false, output: expect.stringContaining('Expected validate') })
})
