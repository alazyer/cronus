import fs from 'node:fs'
import path from 'node:path'
import { Context, Service } from 'cordis'
import { GitDiffCollector, GitDiffSnapshot } from './git-diff-collector.js'
import {
  SignoffGenerator,
  SignoffOptions
} from './signoff-generator.js'

export * from './git-diff-collector.js'
export * from './signoff-generator.js'

export interface CronusEvidenceConfig {
  outputDir?: string
  reportFilename?: string
}

declare module 'cordis' {
  interface Context {
    evidence: CronusEvidenceService
  }
}

export class CronusEvidenceService extends Service {
  static provide = 'evidence'

  private diffCollector = new GitDiffCollector()
  private signoffGenerator = new SignoffGenerator()
  private defaultOutputDir: string
  private defaultFilename: string

  constructor(ctx: Context, config: CronusEvidenceConfig = {}) {
    super(ctx, 'evidence')
    this.defaultOutputDir = config.outputDir ?? '.cronus-evidence'
    this.defaultFilename = config.reportFilename ?? 'DELIVERY_SIGNOFF.md'
  }

  async captureSnapshot(cwd?: string, baseRef?: string): Promise<GitDiffSnapshot> {
    return this.diffCollector.captureSnapshot(cwd, baseRef)
  }

  generateReport(options: SignoffOptions): string {
    return this.signoffGenerator.generateReportMarkdown(options)
  }

  saveReport(options: SignoffOptions, targetDir?: string): { reportPath: string; content: string } {
    return this.signoffGenerator.saveReport(
      {
        outputDir: targetDir ?? this.defaultOutputDir,
        reportFilename: options.reportFilename ?? this.defaultFilename,
        ...options
      },
      targetDir ?? this.defaultOutputDir
    )
  }
}

export function hasSignoffFile(targetDir: string = process.cwd(), filename = 'DELIVERY_SIGNOFF.md'): boolean {
  const filePath = path.join(targetDir, '.cronus-evidence', filename)
  return fs.existsSync(filePath)
}

export default CronusEvidenceService

