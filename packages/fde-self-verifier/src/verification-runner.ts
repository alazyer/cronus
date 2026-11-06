import { exec } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs'
import path from 'node:path'
import { DiagnosticParser, TsDiagnostic, TestFailure } from './diagnostic-parser.js'

const execAsync = promisify(exec)

export interface StageResult {
  stage: 'typecheck' | 'lint' | 'test'
  command: string
  exitCode: number
  passed: boolean
  durationMs: number
  stdout: string
  stderr: string
}

export interface VerificationReport {
  ok: boolean
  totalDurationMs: number
  stages: Record<string, StageResult>
  tsDiagnostics: TsDiagnostic[]
  testFailures: TestFailure[]
  feedbackPrompt: string
  summary: string
}

export interface VerificationConfig {
  typecheckCmd?: string
  lintCmd?: string
  testCmd?: string
  timeoutMs?: number
}

export class VerificationRunner {
  private parser = new DiagnosticParser()

  constructor(private config: VerificationConfig = {}) {}

  async runStage(
    stage: 'typecheck' | 'lint' | 'test',
    command: string,
    cwd: string = process.cwd()
  ): Promise<StageResult> {
    const startTime = Date.now()
    try {
      const { stdout, stderr } = await execAsync(command, {
        cwd,
        timeout: this.config.timeoutMs ?? 120_000,
        maxBuffer: 10 * 1024 * 1024
      })
      const durationMs = Date.now() - startTime
      return {
        stage,
        command,
        exitCode: 0,
        passed: true,
        durationMs,
        stdout: stdout.toString(),
        stderr: stderr.toString()
      }
    } catch (err: unknown) {
      const durationMs = Date.now() - startTime
      const error = err as { code?: number; stdout?: string | Buffer; stderr?: string | Buffer }
      return {
        stage,
        command,
        exitCode: error.code ?? 1,
        passed: false,
        durationMs,
        stdout: error.stdout?.toString() ?? '',
        stderr: error.stderr?.toString() ?? ''
      }
    }
  }

  async verify(options: {
    cwd?: string
    stages?: ('typecheck' | 'lint' | 'test')[]
  } = {}): Promise<VerificationReport> {
    const cwd = options.cwd ?? process.cwd()
    const stagesToRun = options.stages ?? ['typecheck', 'test']
    const stageResults: Record<string, StageResult> = {}

    const totalStart = Date.now()
    let allPassed = true
    let combinedTsDiagnostics: TsDiagnostic[] = []
    let combinedTestFailures: TestFailure[] = []

    let packageScripts: Record<string, string> = {}
    try {
      const pkgPath = path.join(cwd, 'package.json')
      if (fs.existsSync(pkgPath)) {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'))
        packageScripts = pkg.scripts ?? {}
      }
    } catch {
      // ignore parsing error, fallback to defaults
    }

    for (const stage of stagesToRun) {
      let cmd = ''
      if (stage === 'typecheck') {
        cmd = this.config.typecheckCmd ?? (packageScripts.typecheck ? 'pnpm run typecheck' : 'pnpm tsc --noEmit')
      } else if (stage === 'lint') {
        cmd = this.config.lintCmd ?? (packageScripts.lint ? 'pnpm run lint' : 'pnpm lint')
      } else if (stage === 'test') {
        cmd = this.config.testCmd ?? (packageScripts.test ? 'pnpm test' : 'pnpm test')
      }

      const res = await this.runStage(stage, cmd, cwd)
      stageResults[stage] = res

      if (stage === 'typecheck') {
        const diags = this.parser.parseTsDiagnostics(res.stdout + '\n' + res.stderr)
        combinedTsDiagnostics = combinedTsDiagnostics.concat(diags)
      } else if (stage === 'test') {
        const fails = this.parser.parseTestFailures(res.stdout + '\n' + res.stderr)
        combinedTestFailures = combinedTestFailures.concat(fails)
      }

      if (!res.passed) {
        allPassed = false
      }
    }

    const totalDurationMs = Date.now() - totalStart
    const feedbackPrompt = this.parser.formatAgentFeedback(combinedTsDiagnostics, combinedTestFailures)

    const summary = allPassed
      ? `PASS: All stages (${stagesToRun.join(', ')}) verified clean in ${totalDurationMs}ms`
      : `FAIL: Verification failed in ${stagesToRun.filter(s => !stageResults[s]?.passed).join(', ')}`

    return {
      ok: allPassed,
      totalDurationMs,
      stages: stageResults,
      tsDiagnostics: combinedTsDiagnostics,
      testFailures: combinedTestFailures,
      feedbackPrompt,
      summary
    }
  }
}
