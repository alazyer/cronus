import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { formatTasteContext, resolveTaste, validateTasteSnapshot } from '../src/taste.js'

describe('Explicit developer taste', () => {
  let root: string
  const catalog = () => path.join(root, 'cronus.taste.json')
  const write = (value: unknown) => fs.writeFileSync(catalog(), JSON.stringify(value))
  const base = () => ({
    schemaVersion: 1,
    defaults: { design: ['Reuse boundaries'], implementation: ['Reuse helpers'], testing: ['Behavioral tests'] },
    profiles: { minimal: { implementation: ['Small diff'] } }
  })

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-taste-'))
    write(base())
  })
  afterEach(() => {
    vi.restoreAllMocks()
    fs.rmSync(root, { recursive: true, force: true })
  })

  it('does no filesystem work without explicit selection', () => {
    const open = vi.spyOn(fs, 'openSync')
    const realpath = vi.spyOn(fs, 'realpathSync')
    expect(resolveTaste('/does-not-exist')).toBeUndefined()
    expect(open).not.toHaveBeenCalled()
    expect(realpath).not.toHaveBeenCalled()
  })

  it('inherits omitted stages, replaces arrays, clears empty arrays and freezes caller context', () => {
    const overrides = { design: ['Named functions'], testing: [] as string[] }
    const context = resolveTaste(root, { profile: 'minimal', overrides })!
    expect(context.preferences).toEqual({
      design: ['Named functions'], implementation: ['Small diff'], testing: [], delivery: []
    })
    expect(context.provenance).toEqual({
      design: 'override', implementation: 'profile', testing: 'override', delivery: 'none'
    })
    overrides.design.push('Later change')
    expect(context.preferences.design).toEqual(['Named functions'])
    expect(Object.isFrozen(context)).toBe(true)
    expect(Reflect.set(context.preferences.design, '0', 'Mutation')).toBe(false)
    expect(Reflect.set(context.provenance, 'design', 'profile')).toBe(false)
  })

  it('validates deterministic saved context without re-reading an edited or deleted catalog', () => {
    const first = resolveTaste(root, { profile: 'minimal' })!
    expect(resolveTaste(root, { profile: 'minimal' })!.digest).toBe(first.digest)
    fs.appendFileSync(catalog(), '\n')
    expect(resolveTaste(root, { profile: 'minimal' })!.digest).not.toBe(first.digest)
    fs.unlinkSync(catalog())
    expect(validateTasteSnapshot(JSON.parse(JSON.stringify(first)))).toEqual(first)
    expect(() => validateTasteSnapshot({
      ...first, preferences: { ...first.preferences, implementation: ['Changed'] }
    })).toThrow('digest does not match')
    expect(() => validateTasteSnapshot({ ...first, extra: true })).toThrow('invalid structure')
    expect(() => validateTasteSnapshot({ ...first, provenance: { ...first.provenance, design: 'invented' } }))
      .toThrow('invalid provenance')
  })

  it.each([
    null,
    { profile: 'missing' },
    { profile: 'minimal', unexpected: true },
    { profile: 'minimal', overrides: { review: [] } },
    { profile: 'minimal', overrides: { design: [''] } },
    { profile: 'minimal', overrides: { design: ['x'.repeat(241)] } },
    { profile: 'minimal', overrides: { design: Array(9).fill('rule') } },
    { profile: 'minimal', overrides: { design: new Array(1) } },
    { profile: 'minimal', overrides: { design: ['\ud800'] } }
  ])('rejects malformed selection or override without persistence: %j', selection => {
    expect(() => resolveTaste(root, selection)).toThrow('[Cronus Taste]')
    expect(fs.readdirSync(root)).toEqual(['cronus.taste.json'])
  })

  it('rejects secret-like decoded catalog strings, profile IDs and overrides without echoing values', () => {
    const rejectedValue = 'ghp_' + 'A'.repeat(36)
    const cases = [
      () => resolveTaste(root, { profile: 'minimal', overrides: { design: [rejectedValue] } }),
      () => { write({ schemaVersion: 1, profiles: { [rejectedValue]: {} } }); resolveTaste(root, { profile: rejectedValue }) },
      () => { write({ schemaVersion: 1, profiles: { minimal: {}, [rejectedValue]: {} } }); resolveTaste(root, { profile: 'minimal' }) },
      () => {
        const value = base()
        value.defaults.design = [rejectedValue]
        fs.writeFileSync(catalog(), JSON.stringify(value).replace('ghp_', '\\u0067hp_'))
        resolveTaste(root, { profile: 'minimal' })
      }
    ]
    for (const attempt of cases) {
      try {
        attempt()
        expect.fail('Secret-like input must fail')
      } catch (error) {
        expect(error).toBeInstanceOf(Error)
        expect((error as Error).message).toContain('secret-like')
        expect((error as Error).message).not.toContain(rejectedValue)
      }
    }
  })

  it('rejects symlinked, non-file, oversized, malformed and non-UTF-8 catalogs', () => {
    fs.renameSync(catalog(), path.join(root, 'original.json'))
    fs.symlinkSync('original.json', catalog())
    expect(() => resolveTaste(root, { profile: 'minimal' })).toThrow('no-follow')
    fs.unlinkSync(catalog())
    fs.mkdirSync(catalog())
    expect(() => resolveTaste(root, { profile: 'minimal' })).toThrow('regular file')
    fs.rmdirSync(catalog())
    fs.writeFileSync(catalog(), Buffer.alloc(65537))
    expect(() => resolveTaste(root, { profile: 'minimal' })).toThrow('64 KiB')
    fs.writeFileSync(catalog(), Buffer.from([0xff]))
    expect(() => resolveTaste(root, { profile: 'minimal' })).toThrow('UTF-8')
    fs.writeFileSync(catalog(), '{"private":"bad trailing input')
    expect(() => resolveTaste(root, { profile: 'minimal' })).toThrow('valid JSON')
  })

  it('enforces resolved size even when every stage meets individual limits', () => {
    const rules = Array(8).fill('x'.repeat(240))
    write({ schemaVersion: 1, profiles: { minimal: { design: rules, implementation: rules, testing: rules } } })
    expect(() => resolveTaste(root, { profile: 'minimal' })).toThrow('4 KiB')
  })

  it('bounds the actual read when a catalog grows after its size check', () => {
    const stat = fs.fstatSync.bind(fs)
    vi.spyOn(fs, 'fstatSync').mockImplementation(fd => {
      const before = stat(fd)
      fs.appendFileSync(catalog(), Buffer.alloc(65536))
      return before
    })
    expect(() => resolveTaste(root, { profile: 'minimal' })).toThrow('64 KiB')
  })

  it('formats stage-specific advisory context without granting execution authority', () => {
    const context = resolveTaste(root, { profile: 'minimal' })!
    const implementation = formatTasteContext(context, 'implementation')
    expect(implementation).toContain(context.digest)
    expect(implementation).toContain('Small diff')
    expect(implementation).not.toContain('Behavioral tests')
    expect(formatTasteContext(context)).toContain('Behavioral tests')
    expect(implementation).toContain('mandatory checks win')
    expect(formatTasteContext()).toBe('')
  })
})
