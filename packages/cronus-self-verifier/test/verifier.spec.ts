import { describe, it, expect } from 'vitest'
import { Context } from 'cordis'
import fs from 'node:fs'
import path from 'node:path'
import {
  CronusSelfVerifierService,
  DiagnosticParser,
  VerificationRunner
} from '../src/index.js'

describe('DiagnosticParser', () => {
  const parser = new DiagnosticParser()

  it('parses patternA format TS errors: file(line,col): error TSXXXX: msg', () => {
    const raw = `
src/server/routes.ts(45,12): error TS2322: Type 'string' is not assignable to type 'number'.
src/client/App.tsx(10,5): error TS2304: Cannot find name 'useUserData'.
`
    const diags = parser.parseTsDiagnostics(raw)
    expect(diags).toHaveLength(2)

    expect(diags[0]).toMatchObject({
      file: 'src/server/routes.ts',
      line: 45,
      col: 12,
      code: 'TS2322',
      severity: 'error',
      message: "Type 'string' is not assignable to type 'number'."
    })

    expect(diags[1]).toMatchObject({
      file: 'src/client/App.tsx',
      line: 10,
      col: 5,
      code: 'TS2304'
    })
  })

  it('parses patternB format TS errors: file:line:col - error TSXXXX: msg', () => {
    const raw = `packages/core/src/index.ts:18:9 - error TS2345: Argument of type 'null' is not assignable to parameter of type 'string'.`
    const diags = parser.parseTsDiagnostics(raw)
    expect(diags).toHaveLength(1)
    expect(diags[0]?.file).toBe('packages/core/src/index.ts')
    expect(diags[0]?.line).toBe(18)
    expect(diags[0]?.col).toBe(9)
    expect(diags[0]?.code).toBe('TS2345')
  })

  it('parses test runner failures', () => {
    const testOutput = `
FAIL packages/auth/test/auth.spec.ts > Authentication Service > rejects invalid password
AssertionError: expected 401 to be 200
  ❯ packages/auth/test/auth.spec.ts:32:15
`
    const failures = parser.parseTestFailures(testOutput)
    expect(failures).toHaveLength(1)
    expect(failures[0]?.testName).toContain('Authentication Service > rejects invalid password')
    expect(failures[0]?.message).toBe('AssertionError: expected 401 to be 200')
  })

  it('formats structured markdown feedback for agent turns', () => {
    const diags = parser.parseTsDiagnostics('src/app.ts(1,2): error TS1005: ";" expected.')
    const fails = parser.parseTestFailures('FAIL test/app.spec.ts > app test\nAssertionError: failed')

    const feedback = parser.formatAgentFeedback(diags, fails)
    expect(feedback).toContain('### 🔴 TypeScript Compiler Errors (1)')
    expect(feedback).toContain('src/app.ts:1:2')
    expect(feedback).toContain('### 🔴 Test Suite Failures (1)')
    expect(feedback).toContain('Suggested Action')
  })
})

describe('VerificationRunner', () => {
  it('executes passing command and returns structured stage result', async () => {
    const runner = new VerificationRunner()
    const res = await runner.runStage('typecheck', 'node -e "process.exit(0)"')

    expect(res.passed).toBe(true)
    expect(res.exitCode).toBe(0)
    expect(res.durationMs).toBeGreaterThanOrEqual(0)
  })

  it('captures failing commands with exit code and output', async () => {
    const runner = new VerificationRunner()
    const res = await runner.runStage('lint', 'node -e "console.error(\'lint error: unused var\'); process.exit(1)"')

    expect(res.passed).toBe(false)
    expect(res.exitCode).toBe(1)
    expect(res.stderr).toContain('lint error: unused var')
  })

  it('does not pass an empty mandatory verification selection', async () => {
    const report = await new VerificationRunner().verify({ stages: [] })
    expect(report.ok).toBe(false)
    expect(report.stages).toEqual({})
    expect(report.summary).toContain('UNVERIFIED')
    expect(report.feedbackPrompt).not.toContain('All verification checks passed')
  })

  it('rejects empty commands instead of passing an empty shell', async () => {
    const report = await new VerificationRunner({ testCmd: '  ' }).verify({ stages: ['test'] })
    expect(report.ok).toBe(false)
    expect(report.stages.test?.passed).toBe(false)
    expect(report.feedbackPrompt).toContain('command is empty')
  })

  it('leaves missing repository scripts unverified instead of running ancestor project checks', async () => {
    const dir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-no-checks-'))
    try {
      fs.writeFileSync(path.join(dir, 'package.json'), '{"scripts":{}}')
      const report = await new VerificationRunner().verify({ cwd: dir, stages: ['typecheck', 'test'] })
      expect(report.ok).toBe(false)
      expect(report.summary).toContain('UNVERIFIED')
      expect(report.stages.typecheck?.command).toBe('')
      expect(report.stages.test?.command).toBe('')
      expect(report.feedbackPrompt).not.toContain('All verification checks passed')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reports unreadable check configuration instead of falling back to other commands', async () => {
    const dir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-bad-check-config-'))
    try {
      fs.writeFileSync(path.join(dir, 'package.json'), '{')
      const report = await new VerificationRunner({ testCmd: 'node --test' }).verify({ cwd: dir, stages: ['test'] })
      expect(report.ok).toBe(false)
      expect(report.stages).toEqual({})
      expect(report.summary).toContain('UNVERIFIED: Cannot read verification configuration')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reports timeouts and missing commands as failures without claiming clean verification', async () => {
    const timeout = await new VerificationRunner({ timeoutMs: 30 }).runStage(
      'test', 'node -e "setTimeout(() => {}, 1000)"'
    )
    expect(timeout.passed).toBe(false)
    expect(timeout.exitCode).not.toBe(0)
    const missing = await new VerificationRunner({ testCmd: 'cronus-command-that-does-not-exist' }).verify({ stages: ['test'] })
    expect(missing.ok).toBe(false)
    expect(missing.feedbackPrompt).not.toContain('All verification checks passed')
    expect(missing.stages.test?.stderr).toContain('not found')
  })
})

describe('CronusSelfVerifierService in Cordis Context', () => {
  it('registers through Cordis and provides verification tools', async () => {
    const ctx = new Context()
    await ctx.plugin(CronusSelfVerifierService, {
      typecheckCmd: 'node -e "process.exit(0)"',
      testCmd: 'node -e "process.exit(0)"'
    })

    expect(ctx.verifier).toBeDefined()
    const report = await ctx.verifier.verify({ stages: ['typecheck', 'test'] })

    expect(report.ok).toBe(true)
    expect(report.stages['typecheck']?.passed).toBe(true)
    expect(report.stages['test']?.passed).toBe(true)
    expect(report.tsDiagnostics).toHaveLength(0)
  })
})
