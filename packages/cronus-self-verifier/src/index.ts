import { Context, Service } from 'cordis'
import { DiagnosticParser, TsDiagnostic, TestFailure } from './diagnostic-parser.js'
import {
  VerificationRunner,
  VerificationConfig,
  VerificationReport,
  StageResult
} from './verification-runner.js'

export * from './diagnostic-parser.js'
export * from './verification-runner.js'

declare module 'cordis' {
  interface Context {
    verifier: CronusSelfVerifierService
  }
}

export class CronusSelfVerifierService extends Service {
  static provide = 'verifier'

  private runner: VerificationRunner
  private parser: DiagnosticParser

  constructor(ctx: Context, config: VerificationConfig = {}) {
    super(ctx, 'verifier')
    this.runner = new VerificationRunner(config)
    this.parser = new DiagnosticParser()
  }

  async verify(options: {
    cwd?: string
    stages?: ('typecheck' | 'lint' | 'test')[]
  } = {}): Promise<VerificationReport> {
    return this.runner.verify(options)
  }

  async runStage(
    stage: 'typecheck' | 'lint' | 'test',
    command: string,
    cwd?: string
  ): Promise<StageResult> {
    return this.runner.runStage(stage, command, cwd)
  }

  parseTsDiagnostics(output: string): TsDiagnostic[] {
    return this.parser.parseTsDiagnostics(output)
  }

  parseTestFailures(output: string): TestFailure[] {
    return this.parser.parseTestFailures(output)
  }

  formatAgentFeedback(tsDiagnostics: TsDiagnostic[], testFailures: TestFailure[]): string {
    return this.parser.formatAgentFeedback(tsDiagnostics, testFailures)
  }

  formatStageSummary(report: VerificationReport): string {
    const lines = [
      `| Stage | Status | Duration |`,
      `| :--- | :--- | :--- |`
    ]
    for (const [stage, res] of Object.entries(report.stages)) {
      if (res) {
        lines.push(`| ${stage} | ${res.passed ? 'PASS ✅' : 'FAIL ❌'} | ${res.durationMs}ms |`)
      }
    }
    return lines.join('\n')
  }
}

export function isVerificationClean(report: VerificationReport): boolean {
  return report.ok && report.tsDiagnostics.length === 0 && report.testFailures.length === 0
}

export default CronusSelfVerifierService

