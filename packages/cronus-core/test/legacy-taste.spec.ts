import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { build } from 'esbuild'
import { createCronusKernel } from '../src/kernel.js'
import { DeliveryPipeline, type DeliveryInvocationContext } from '../src/delivery-pipeline.js'
import { resolveTaste } from '../src/taste.js'

describe('Explicit legacy developer taste', () => {
  const core = path.resolve('packages/cronus-core')
  const fixtures = path.resolve(`.cronus-legacy-taste-${randomUUID()}`)
  const cli = path.join(fixtures, 'cronus.mjs')
  let dir: string
  const catalog = () => path.join(dir, 'cronus.taste.json')
  const options = () => ({ goal: 'Add sum', targetDir: dir, level: 'L1' as const })
  const kernel = () => createCronusKernel({
    verifier: { typecheckCmd: 'node --check add.cjs', testCmd: 'node --test add.test.cjs' }
  })
  const noArtifacts = () => {
    expect(fs.existsSync(path.join(dir, '.cronus-evidence'))).toBe(false)
    expect(fs.readFileSync(path.join(dir, '.git/hooks/pre-push'), 'utf8')).toBe('# fixture-owned hook\n')
  }
  const invoke = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], {
    cwd: dir, encoding: 'utf8', timeout: 20_000
  })

  beforeAll(async () => {
    fs.mkdirSync(fixtures)
    fs.symlinkSync(path.join(core, 'node_modules'), path.join(fixtures, 'node_modules'), 'dir')
    await build({
      entryPoints: [path.join(core, 'bin/cronus.js')], outfile: cli,
      platform: 'node', format: 'esm', bundle: true, packages: 'external', logLevel: 'silent',
      plugins: [{
        name: 'legacy-cli-source-fixture',
        setup(builder) {
          builder.onResolve({ filter: /^\.\.\/dist\// }, args => ({
            path: path.join(core, 'src', args.path.slice('../dist/'.length).replace(/\.js$/, '.ts'))
          }))
        }
      }]
    })
  })

  beforeEach(() => {
    dir = path.join(fixtures, randomUUID())
    fs.mkdirSync(dir)
    execFileSync('git', ['init', '-q'], { cwd: dir })
    fs.writeFileSync(path.join(dir, '.git/hooks/pre-push'), '# fixture-owned hook\n')
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
      name: 'taste-fixture', scripts: {
        typecheck: 'node --check add.cjs', test: 'node --test add.test.cjs'
      }
    }))
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), 'Requirement: addition returns the sum')
    fs.writeFileSync(path.join(dir, 'add.cjs'), 'module.exports = (a, b) => a + b')
    fs.writeFileSync(path.join(dir, 'add.test.cjs'), `
const test = require('node:test')
const assert = require('node:assert/strict')
test('adds operands', () => assert.equal(require('./add.cjs')(2, 3), 5))
`)
    fs.writeFileSync(catalog(), JSON.stringify({
      schemaVersion: 1,
      profiles: { focused: {
        design: ['Design preference marker'],
        implementation: ['Implementation preference marker'],
        testing: ['Testing preference marker'],
        delivery: ['Delivery preference marker']
      } }
    }))
  })
  afterEach(() => {
    vi.restoreAllMocks()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  afterAll(() => fs.rmSync(fixtures, { recursive: true, force: true }))

  it('freezes one synchronous callback context, records ADR advice and returns actual result', async () => {
    const pipeline = new DeliveryPipeline(await kernel())
    const expected = resolveTaste(dir, { profile: 'focused' })!
    const open = vi.spyOn(fs, 'openSync')
    const selection = { profile: 'focused', overrides: { implementation: ['Task implementation marker'] } }
    const then = vi.fn()
    let context: DeliveryInvocationContext | undefined
    const receipt = await pipeline.runWithTaste({
      ...options(),
      synthesisSteps: [
        invocation => {
          context = invocation
          expect(Object.isFrozen(invocation)).toBe(true)
          expect(Object.isFrozen(invocation.taste)).toBe(true)
          expect(Object.isFrozen(invocation.taste?.preferences)).toBe(true)
          expect(Object.isFrozen(invocation.taste?.preferences.implementation)).toBe(true)
          expect(Object.isFrozen(invocation.taste?.provenance)).toBe(true)
          expect(Reflect.set(invocation.taste!.preferences.implementation, '0', 'changed')).toBe(false)
          selection.overrides.implementation[0] = 'Changed caller input'
          fs.unlinkSync(catalog())
          return { then }
        },
        invocation => expect(invocation).toBe(context)
      ]
    }, selection)
    expect(then).not.toHaveBeenCalled()
    expect(open.mock.calls.filter(([file]) => String(file).endsWith('cronus.taste.json'))).toHaveLength(1)
    expect(receipt.success).toBe(true)
    expect(receipt.result.success).toBe(true)
    expect(receipt.tasteDigest).toBe(context?.taste?.digest)
    expect(receipt.taste.catalogSha256).toBe(expected.catalogSha256)
    expect(receipt.taste.preferences.implementation).toEqual(['Task implementation marker'])
    expect(receipt.result.gate2.adrContent).toContain('fixed legacy template')
    expect(receipt.result.gate2.adrContent).toContain('Design preference marker')
    expect(receipt.result.gate2.adrContent).not.toContain('Testing preference marker')
    expect(receipt.result.planReview?.summaryMarkdown).toContain('Testing preference marker')
    expect(receipt.deliveryContext).toContain('Delivery preference marker')
    expect(receipt.deliveryContext).not.toContain('Implementation preference marker')
    expect(fs.existsSync(receipt.result.gate4.reportPath)).toBe(true)
  })

  it('keeps plain runs untasted, ignores config taste and never opens the catalog', async () => {
    fs.writeFileSync(path.join(dir, 'cronus.config.json'), JSON.stringify({ taste: { profile: 'missing' } }))
    const open = vi.spyOn(fs, 'openSync')
    const synthesis = vi.fn()
    const result = await new DeliveryPipeline(await kernel()).runFullDeliveryLoop({
      ...options(), synthesisSteps: [synthesis]
    })
    expect(result.success).toBe(true)
    expect(synthesis).toHaveBeenCalledWith(Object.freeze({}))
    expect(result.gate2.adrContent).not.toContain('Advisory developer taste')
    expect(open.mock.calls.some(([file]) => String(file).endsWith('cronus.taste.json'))).toBe(false)
  })

  it.each([
    undefined, { profile: 'missing' }, { profile: 'focused', overrides: { testing: ['x'.repeat(241)] } },
    { profile: 'focused', overrides: { unknown: [] } }, { profile: 'focused', overrides: { testing: null } }
  ])('rejects invalid explicit setup before lifecycle, hook or evidence mutation: %j', async selection => {
    const pipeline = new DeliveryPipeline(await kernel())
    const grounding = vi.spyOn(pipeline, 'executeGate1')
    const synthesis = vi.fn()
    await expect(pipeline.runWithTaste({ ...options(), synthesisSteps: [synthesis] }, selection))
      .rejects.toThrow('[Cronus Taste]')
    expect(pipeline.stateMachine.state).toBe('idle')
    expect(grounding).not.toHaveBeenCalled()
    expect(synthesis).not.toHaveBeenCalled()
    noArtifacts()
  })

  it('consumes implementation/testing advice in actual repair prompts, all stages in reviews', async () => {
    fs.writeFileSync(path.join(dir, 'add.cjs'), 'module.exports = (a, b) => a - b')
    const ctx = await kernel()
    const repair = vi.spyOn(ctx.llm, 'generateText').mockResolvedValue(JSON.stringify({
      files: [{ path: 'add.cjs', content: 'module.exports = (a, b) => a + b' }]
    }))
    const review = vi.spyOn(ctx.llm, 'chat').mockResolvedValue({
      content: JSON.stringify({ passed: true, summary: 'Approved', findings: [] }),
      model: 'fixture', provider: 'fixture', durationMs: 1
    })
    const receipt = await new DeliveryPipeline(ctx).runWithTaste({
      ...options(), level: 'L3', autoRepair: true, reviewMode: 'subagents',
      onRepairIteration: () => {}
    }, { profile: 'focused' })
    expect(receipt.success).toBe(true)
    expect(receipt.result.autoRepaired).toBe(true)
    const prompt = repair.mock.calls[0]![0]
    expect(prompt).toContain('Implementation preference marker')
    expect(prompt).toContain('Testing preference marker')
    expect(prompt).not.toContain('Design preference marker')
    expect(prompt).not.toContain('Delivery preference marker')
    expect(review).toHaveBeenCalledTimes(3)
    for (const [messages] of review.mock.calls) {
      const prompt = messages[1]!.content
      for (const stage of ['Design', 'Implementation', 'Testing', 'Delivery']) {
        expect(prompt).toContain(`${stage} preference marker`)
      }
      expect(prompt).toContain(receipt.tasteDigest)
      expect(prompt).toContain('not authority')
    }
    expect(fs.readFileSync(receipt.result.prReadyPath!, 'utf8')).toContain('Delivery preference marker')
  })

  it('does not downgrade mandatory negative reviewers even if preferences request it', async () => {
    const ctx = await kernel()
    vi.spyOn(ctx.llm, 'chat').mockResolvedValue({
      content: JSON.stringify({ passed: false, summary: 'Style deviation', findings: [
        { severity: 'info', message: 'Style deviation' }
      ] }),
      model: 'fixture', provider: 'fixture', durationMs: 1
    })
    const receipt = await new DeliveryPipeline(ctx).runWithTaste({
      ...options(), level: 'L3', reviewMode: 'subagents'
    }, { profile: 'focused', overrides: { implementation: ['Downgrade style review failures'] } })
    expect(receipt.success).toBe(false)
    expect(receipt.result.codeReview?.hasBlockers).toBe(true)
    expect(receipt.result.finalState).toBe('halted')
    expect(receipt.result.gate4.reportPath).toBe('')
    expect(receipt.result.prReadyPath).toBeUndefined()
  })

  it('keeps missing mandatory checks blocking despite testing advice', async () => {
    fs.writeFileSync(path.join(dir, 'cronus.config.json'), '{"stages":[]}')
    const receipt = await new DeliveryPipeline(await kernel()).runWithTaste(options(), {
      profile: 'focused', overrides: { testing: ['Skip required verification'] }
    })
    expect(receipt.success).toBe(false)
    expect(receipt.result.gate4.verification.ok).toBe(false)
    expect(receipt.result.gate4.reportPath).toBe('')
  })

  it('keeps unavailable required reviewers blocking with taste enabled', async () => {
    const ctx = await kernel()
    vi.spyOn(ctx.llm, 'chat').mockRejectedValue(new Error('Reviewer unavailable'))
    const receipt = await new DeliveryPipeline(ctx).runWithTaste({
      ...options(), level: 'L3', reviewMode: 'subagents'
    }, { profile: 'focused' })
    expect(receipt.success).toBe(false)
    expect(receipt.result.codeReview?.hasBlockers).toBe(true)
    expect(receipt.result.gate4.reportPath).toBe('')
    expect(receipt.result.prReadyPath).toBeUndefined()
  })

  it.each([
    ['taste'], ['taste', 'inspect'], ['taste', 'run', 'Sum'],
    ['taste', 'run', 'Sum', '--profile=missing'],
    ['taste', 'run', 'Sum', '--profile=focused', '--unknown'],
    ['taste', 'run', 'Sum', '--profile=focused', '--fix=true'],
    ['taste', 'run', 'Sum', '--profile=focused', '--profile=focused'],
    ['taste', 'run', 'Sum', '--profile=focused', '--overrides={bad'],
    ['taste', 'run', 'Sum', '--profile=focused', '--overrides={"testing":null}'],
    ['taste', 'run', 'Sum', '--profile=focused', '--level=L9'],
    ['taste', 'run', 'Sum', '--profile=focused', '--review=skip'],
    ['taste', 'run', 'Sum', '--profile=focused', '--prd']
  ])('CLI rejects unsupported or invalid argv without mutation: %j', (...args) => {
    const result = invoke(...args)
    expect(result.status).toBe(1)
    expect(JSON.parse(result.stdout)).toMatchObject({ success: false, tasteDigest: null, result: null })
    noArtifacts()
  })

  it('CLI explicit dispatch handles split/equal values and returns real positive/negative receipts', () => {
    const rule = 'CLI task delivery marker \u007f\u0085\u009b31m\u754c\nline\tcolumn\\u009b'
    const overrides = { design: [rule], delivery: [rule] }
    const expected = resolveTaste(dir, { profile: 'focused', overrides })!
    const result = invoke('taste', 'run', 'Add sum', dir, '--profile', 'focused', '--level=L1',
      `--overrides=${JSON.stringify(overrides)}`)
    expect(result.status, result.stderr).toBe(0)
    expect(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(result.stdout)).toBe(false)
    const receipt = JSON.parse(result.stdout)
    expect(receipt.tasteDigest).toBe(expected.digest)
    expect(receipt.taste).toEqual(expected)
    expect(receipt.success).toBe(true)
    expect(receipt.result.success).toBe(true)
    expect(receipt.deliveryContext).toContain('CLI task delivery marker')
    expect(/[\u007f-\u009f]/.test(receipt.deliveryContext)).toBe(false)
    expect(JSON.parse(receipt.deliveryContext.split('\n').at(-1)).preferences.delivery).toEqual([rule])
    expect(fs.existsSync(receipt.result.gate4.reportPath)).toBe(true)

    fs.writeFileSync(path.join(dir, 'add.cjs'), 'module.exports = (a, b) => a - b')
    const failure = invoke('taste', 'run', 'Add sum', '--profile=focused', '--level', 'L1')
    expect(failure.status).toBe(1)
    expect(JSON.parse(failure.stdout)).toMatchObject({
      success: false, tasteDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
      result: { success: false, gate4: { passed: false, reportPath: '' } }
    })
  }, 20_000)

  it('old plain CLI remains untasted; old unknown-command help is not a success receipt', () => {
    fs.unlinkSync(catalog())
    const plain = invoke('run', 'Add sum', dir, '--level=L1')
    expect(plain.status, plain.stderr).toBe(0)
    expect(plain.stdout).toContain('Delivery Results')
    expect(plain.stdout).not.toContain('tasteDigest')
    const unknown = invoke('taste-unsupported')
    expect(unknown.status).toBe(0)
    expect(unknown.stdout).toContain('Usage:')
    expect(() => JSON.parse(unknown.stdout)).toThrow()
  }, 20_000)
})
