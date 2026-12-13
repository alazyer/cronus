import { afterEach, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { NativeSession, formatNativeStatus, nativeTextAvailable } from '../src/native.js'
import { activateSession } from './native-fixture.js'

const roots: string[] = []
function setup() {
  const root = fs.mkdtempSync(path.resolve('.cronus-session-'))
  roots.push(root)
  fs.mkdirSync(path.join(root, '.git'))
  fs.mkdirSync(path.join(root, 'src'))
  fs.writeFileSync(path.join(root, 'src/index.ts'), 'export const x = 1')
  fs.writeFileSync(path.join(root, 'SPEC.md'), 'AC: expected output')
  fs.writeFileSync(path.join(root, 'package.json'), '{}')
  fs.writeFileSync(path.join(root, 'cronus.native.json'), JSON.stringify({
    requirements: 'SPEC.md', scope: ['src', 'package.json'], checkInputs: ['package.json'],
    checks: [{ id: 'test', description: 'Check expected output', command: 'node --test' }],
    criteria: [{ id: 'AC', description: 'Expected output', checkIds: ['test'] }]
  }))
  return new NativeSession(root, 'test', 'session')
}
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

it('distinguishes captured native text, including empty text, from placeholder results', () => {
  expect(nativeTextAvailable({ content: [{ type: 'text', text: '' }] })).toBe(true)
  expect(nativeTextAvailable({ output: '' })).toBe(true)
  expect(nativeTextAvailable({ content: [{ type: 'image' }] })).toBe(false)
  expect(nativeTextAvailable({})).toBe(false)
  expect(nativeTextAvailable(undefined)).toBe(false)
})

it('preserves ordinary host tools before explicit activation', () => {
  const session = setup()
  expect(session.before('normal', { kind: 'unknown' })).toBeUndefined()
  expect(() => session.tool('cronus_verify', { expectedRevision: 0 })).toThrow('Human')
  expect(() => session.humanCommand('start L5')).toThrow('L1|L2')
})

it('separates human authorization from model tools across a full observed check', () => {
  const session = setup()
  let state = session.humanCommand('start L1')
  state = activateSession(session)
  state = session.tool('cronus_plan', { expectedRevision: state.revision, content: 'Implement and verify AC' })
  expect(() => session.tool('approve', { expectedRevision: state.revision })).toThrow()
  state = session.humanCommand(`approve ${state.revision}`)
  state = session.tool('cronus_implemented', { expectedRevision: state.revision })
  state = session.tool('cronus_verify', { expectedRevision: state.revision })
  expect(session.before('bash', { kind: 'shell', command: 'node --test', cwd: session.directory })).toBeUndefined()
  state = session.after('bash', { passed: true, output: 'Native test output' })!
  expect(session.after('forged', { passed: true, output: 'PASS' })).toBeUndefined()
  state = session.tool('cronus_finalize', { expectedRevision: state.revision })
  expect(state.success).toBe(true)
})

it('denies overlapping identical native shell invocations without an acquired claim', () => {
  const session = setup()
  session.humanCommand('start L1')
  let state = activateSession(session)
  state = session.tool('cronus_plan', { expectedRevision: state.revision, content: 'Plan' })
  state = session.humanCommand(`approve ${state.revision}`)
  state = session.tool('cronus_implemented', { expectedRevision: state.revision })
  session.tool('cronus_verify', { expectedRevision: state.revision })
  const action = { kind: 'shell' as const, command: 'node --test', cwd: session.directory }
  expect(session.before('first', action)).toBeUndefined()
  expect(session.before('second', action)).toContain('pending')
  state = session.tool('cronus_status', {})
  expect(() => session.tool('cronus_finalize', { expectedRevision: state.revision })).toThrow('settle')
  expect(session.after('second', { passed: true, output: 'unclaimed result' })).toBeUndefined()
  state = session.after('first', { passed: true, output: 'claimed result' })!
  expect(session.tool('cronus_finalize', { expectedRevision: state.revision }).success).toBe(true)
})

it('blocks unsupported tools and preserves cancellation while native work runs', () => {
  const session = setup()
  let state = session.humanCommand('start L1')
  expect(session.before('unknown', { kind: 'unknown' })).toContain('Unclassified')
  state = activateSession(session)
  state = session.tool('cronus_plan', { expectedRevision: state.revision, content: 'Plan' })
  state = session.humanCommand(`approve ${state.revision}`)
  state = session.tool('cronus_implemented', { expectedRevision: state.revision })
  session.tool('cronus_verify', { expectedRevision: state.revision })
  session.before('running', { kind: 'shell', command: 'node --test', cwd: session.directory })
  expect(session.humanCommand('cancel').outcome).toBe('cancelling')
  expect(() => session.shutdown()).toThrow('not settled')
  expect(session.after('running', { passed: true, output: 'Late result' })?.outcome).toBe('cancelled')
  session.shutdown()
  expect(session.active).toBe(false)
})

it('preserves an idle run on reload for explicit resume rather than cancelling it', () => {
  const session = setup()
  session.humanCommand('start L1')
  session.shutdown()
  const reloaded = new NativeSession(session.directory, 'other-host', 'other-session')
  expect(reloaded.humanCommand('resume').activation?.capabilities.find(c => c.name === 'blocking-guard')?.status).toBe('pending')
  expect(reloaded.active).toBe(true)
})

it('supports /cronus help and formatNativeStatus helper', () => {
  const session = setup()
  const helpState = session.humanCommand('help')
  expect(helpState.runId).toBe('cronus-help')
  expect(helpState.next.length).toBeGreaterThan(0)

  const formatted = formatNativeStatus(helpState)
  expect(formatted).toContain('Run ID: cronus-help')
  expect(formatted).toContain('Stage: understand')
  expect(formatted).toContain('Next Actions:')

  // Test aliases
  const aliasHelp = session.humanCommand('h')
  expect(aliasHelp.runId).toBe('cronus-help')

  const started = session.humanCommand('start L1')
  expect(started.summary).toBeDefined()
  expect(started.summary).toContain('understand')

  const aliasStatus = session.humanCommand('s')
  expect(aliasStatus.runId).toBe(started.runId)
})

