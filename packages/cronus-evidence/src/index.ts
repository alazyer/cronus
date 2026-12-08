import fs from 'node:fs'
import path from 'node:path'
import { Context, Service } from 'cordis'
import { GitDiffCollector, GitDiffSnapshot } from './git-diff-collector.js'
import {
  SignoffGenerator,
  SignoffOptions,
  isSafeReportFilename,
  resolveSafeDirectory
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
    const resolvedDir = targetDir ?? options.outputDir ?? this.defaultOutputDir
    return this.signoffGenerator.saveReport(
      {
        ...options,
        outputDir: resolvedDir,
        reportFilename: options.reportFilename ?? this.defaultFilename
      },
      resolvedDir
    )
  }
}

export function hasSignoffFile(targetDir: string = process.cwd(), filename = 'DELIVERY_SIGNOFF.md'): boolean {
  if (typeof targetDir !== 'string' || !targetDir.trim() || targetDir.includes('\0')) return false
  if (!isSafeReportFilename(filename)) return false
  try {
    const safeEvidenceDir = resolveSafeDirectory(path.join(targetDir.trim(), '.cronus-evidence'), false)
    return fs.lstatSync(path.join(safeEvidenceDir, filename)).isFile()
  } catch {
    return false
  }
}

export default CronusEvidenceService

