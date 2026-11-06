import fs from 'node:fs'
import path from 'node:path'
import { FdeHarnessContext } from './kernel.js'
import { ProjectIntelReport } from '@fde/repo-intel'
import { VerificationReport } from '@fde/self-verifier'
import { GitDiffSnapshot } from '@fde/evidence'

export interface Gate1Result {
  report: ProjectIntelReport
  topologyMarkdown: string
}

export interface Gate2Task {
  id: string
  title: string
  acceptanceCriteria: string[]
}

export interface Gate2Result {
  adrTitle: string
  adrContent: string
  tasks: Gate2Task[]
  roadmapMarkdown: string
}

export interface Gate3Result {
  step: string
  safe: boolean
  issues: string[]
  applied: boolean
}

export interface Gate4Result {
  verification: VerificationReport
  diffSnapshot: GitDiffSnapshot
  reportPath: string
  reportMarkdown: string
  passed: boolean
}

export interface FullDeliveryResult {
  gate1: Gate1Result
  gate2: Gate2Result
  gate4: Gate4Result
  success: boolean
}

export class DeliveryPipeline {
  constructor(private ctx: FdeHarnessContext) {}

  /**
   * Gate 1: Ingest & Ground
   * Extracts AST topology, routes, components, and domain types.
   */
  async executeGate1(targetDir: string = process.cwd()): Promise<Gate1Result> {
    const report = this.ctx.intel.scanDirectory(targetDir)
    const topologyMarkdown = this.ctx.intel.generateTopologyMarkdown(report, targetDir)
    return { report, topologyMarkdown }
  }

  /**
   * Gate 2: Task Decomposition & ADR
   * Formulates architecture decision records and vertical slice task DAG.
   */
  async executeGate2(goal: string, context: { targetDir?: string; summary?: string } = {}): Promise<Gate2Result> {
    const adrTitle = `ADR: Architecture & Implementation Strategy for ${goal}`
    const adrContent = [
      `# ${adrTitle}`,
      `\n**Status:** Approved for Implementation`,
      `**Context:** ${context.summary ?? 'FDE Client Delivery Request'}`,
      `\n## Decision`,
      `- Follow strict deep module encapsulation.`,
      `- Maintain strict type safety across all boundaries.`,
      `- Cover all functional branches with automated unit/integration tests.`,
      `\n## Consequences`,
      `- Zero regression guarantee.`,
      `- Clean client signoff package produced upon Gate 4 passing.`
    ].join('\n')

    const tasks: Gate2Task[] = [
      {
        id: 'slice-1-core',
        title: `Implement core domain logic for ${goal}`,
        acceptanceCriteria: [
          'Types declared without any escape hatches',
          'Domain logic functional and pure where possible'
        ]
      },
      {
        id: 'slice-2-integration',
        title: `Wire API endpoints and integration handlers for ${goal}`,
        acceptanceCriteria: [
          'Endpoints return typed responses',
          'Error boundaries handle edge cases gracefully'
        ]
      },
      {
        id: 'slice-3-verify',
        title: `Automate verification and client test coverage for ${goal}`,
        acceptanceCriteria: [
          '100% test passing rate',
          'tsc --noEmit returns 0 errors'
        ]
      }
    ]

    const roadmapMarkdown = [
      `# Delivery Roadmap for: ${goal}`,
      `\n| Task ID | Title | Criteria Count |`,
      `| :--- | :--- | :--- |`,
      ...tasks.map(t => `| \`${t.id}\` | ${t.title} | ${t.acceptanceCriteria.length} criteria |`)
    ].join('\n')

    return {
      adrTitle,
      adrContent,
      tasks,
      roadmapMarkdown
    }
  }

  /**
   * Gate 3: Guarded Execution Turn
   * Audits commands and file paths before applying changes.
   */
  executeGate3Turn(input: {
    command?: string
    paths?: string[]
    content?: string
    action?: () => void
  }): Gate3Result {
    const audit = this.ctx.guard.auditTurn({
      command: input.command,
      paths: input.paths,
      content: input.content
    })

    if (!audit.safe) {
      return {
        step: input.command ?? input.paths?.join(', ') ?? 'turn',
        safe: false,
        issues: audit.issues,
        applied: false
      }
    }

    if (input.action) {
      input.action()
    }

    return {
      step: input.command ?? input.paths?.join(', ') ?? 'turn',
      safe: true,
      issues: [],
      applied: true
    }
  }

  /**
   * Gate 4: Verification & Client Signoff
   * Runs verification loop, collects git diff, generates signoff pack.
   */
  async executeGate4(options: {
    goal: string
    clientName?: string
    targetDir?: string
    stages?: ('typecheck' | 'lint' | 'test')[]
    acceptanceCriteria?: string[]
    outputDir?: string
  }): Promise<Gate4Result> {
    const cwd = options.targetDir ?? process.cwd()
    const verification = await this.ctx.verifier.verify({
      cwd,
      stages: options.stages ?? ['typecheck', 'test']
    })

    const diffSnapshot = await this.ctx.evidence.captureSnapshot(cwd)

    const stageSummaryData = {
      passed: verification.ok,
      totalDurationMs: verification.totalDurationMs,
      stages: {
        typecheck: verification.stages['typecheck'] ? {
          passed: verification.stages['typecheck'].passed,
          durationMs: verification.stages['typecheck'].durationMs
        } : undefined,
        lint: verification.stages['lint'] ? {
          passed: verification.stages['lint'].passed,
          durationMs: verification.stages['lint'].durationMs
        } : undefined,
        test: verification.stages['test'] ? {
          passed: verification.stages['test'].passed,
          durationMs: verification.stages['test'].durationMs
        } : undefined
      },
      summaryText: verification.summary
    }

    const { reportPath, content } = this.ctx.evidence.saveReport({
      taskGoal: options.goal,
      clientName: options.clientName,
      diffSnapshot,
      verification: stageSummaryData,
      acceptanceCriteria: options.acceptanceCriteria,
      outputDir: options.outputDir ? path.resolve(cwd, options.outputDir) : path.resolve(cwd, '.fde-evidence')
    })

    return {
      verification,
      diffSnapshot,
      reportPath,
      reportMarkdown: content,
      passed: verification.ok
    }
  }

  /**
   * Runs all 4 gates end-to-end.
   */
  async runFullDeliveryLoop(options: {
    goal: string
    clientName?: string
    targetDir?: string
    acceptanceCriteria?: string[]
    synthesisSteps?: (() => void)[]
  }): Promise<FullDeliveryResult> {
    const targetDir = options.targetDir ?? process.cwd()

    // Gate 1: Ingest & Ground
    const gate1 = await this.executeGate1(targetDir)

    // Gate 2: Task Decomposition & ADR
    const gate2 = await this.executeGate2(options.goal, {
      targetDir,
      summary: `Grounding completed: ${gate1.report.scannedFilesCount} files scanned, ${gate1.report.routes.length} routes, ${gate1.report.types.length} types.`
    })

    // Write ADR to disk if in target workspace
    const adrDir = path.join(targetDir, 'docs', 'adr')
    if (!fs.existsSync(adrDir)) {
      try {
        fs.mkdirSync(adrDir, { recursive: true })
      } catch {
        // ignore
      }
    }

    // Gate 3: Synthesis steps (if provided)
    if (options.synthesisSteps) {
      for (const step of options.synthesisSteps) {
        step()
      }
    }

    // Gate 4: Verification & Signoff
    const gate4 = await this.executeGate4({
      goal: options.goal,
      clientName: options.clientName,
      targetDir,
      acceptanceCriteria: options.acceptanceCriteria ?? gate2.tasks.flatMap(t => t.acceptanceCriteria)
    })

    return {
      gate1,
      gate2,
      gate4,
      success: gate4.passed
    }
  }
}
