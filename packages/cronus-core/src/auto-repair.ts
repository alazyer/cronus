import fs from 'node:fs'
import path from 'node:path'
import { CronusKernelContext } from './kernel.js'
import { VerificationReport } from '@cronus/self-verifier'
import { productInputPath } from './native/storage.js'
import { formatTasteContext, type TasteSnapshot } from './taste.js'
import {
  StateMachine,
  AutoRepairLifecycleState,
  AutoRepairLifecycleContext,
  createAutoRepairStateMachine,
  StateTransitionEvent
} from './state-machine.js'

export interface AutoRepairOptions {
  targetDir?: string
  maxRetries?: number
  onIteration?: (iteration: number, message: string) => void
  taste?: TasteSnapshot
  onStateTransition?: (event: StateTransitionEvent<AutoRepairLifecycleState, AutoRepairLifecycleContext>) => void
}

export interface RepairedFile {
  relativePath: string
  content: string
}

export interface AutoRepairResult {
  fixed: boolean
  iterations: number
  repairedFiles: string[]
  summary: string
  finalVerification: VerificationReport
  finalState?: AutoRepairLifecycleState
  stateHistory?: readonly StateTransitionEvent<AutoRepairLifecycleState, AutoRepairLifecycleContext>[]
}

export class AutoRepairEngine {
  public stateMachine: StateMachine<AutoRepairLifecycleState, AutoRepairLifecycleContext>

  constructor(private ctx: CronusKernelContext) {
    this.stateMachine = createAutoRepairStateMachine()
  }

  /**
   * Parses repaired files from LLM output.
   * Supports JSON format and FILE: <path> \n ```code``` format.
   */
  parseRepairedFiles(responseContent: string): RepairedFile[] {
    const files: RepairedFile[] = []

    // 1. Try parsing JSON
    try {
      const jsonMatch = responseContent.match(/\{[\s\S]*"files"[\s\S]*\}/)
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0])
        if (Array.isArray(parsed.files)) {
          for (const f of parsed.files) {
            if (f.path && typeof f.content === 'string') {
              files.push({ relativePath: f.path, content: f.content })
            }
          }
          if (files.length > 0) return files
        }
      }
    } catch {
      // Continue to regex format
    }

    // 2. Try parsing FILE: <path> \n ```[lang] ... ```
    const fileBlockRegex = /(?:###\s*)?FILE:\s*([^\r\n]+)\s*\r?\n```(?:[a-zA-Z0-9_-]+)?\r?\n([\s\S]*?)```/g
    let match: RegExpExecArray | null
    while ((match = fileBlockRegex.exec(responseContent)) !== null) {
      const filePath = match[1]?.trim()
      const content = match[2]
      if (filePath && content !== undefined) {
        files.push({ relativePath: filePath, content })
      }
    }

    return files
  }

  /**
   * Executes the auto-repair loop until verification passes or maxRetries is reached.
   */
  async repair(options: AutoRepairOptions = {}): Promise<AutoRepairResult> {
    const configuredRoot = path.resolve(options.targetDir ?? process.cwd())
    const targetDir = fs.realpathSync(configuredRoot)
    const maxRetries = options.maxRetries ?? 3
    const notify = options.onIteration ?? ((iter, msg) => console.log(`🔧 [Repair Loop ${iter}] ${msg}`))

    this.stateMachine = createAutoRepairStateMachine(targetDir, maxRetries)
    if (options.onStateTransition) {
      this.stateMachine.onTransition(options.onStateTransition)
    }

    try {
      // Initial Gate 4 check
      this.stateMachine.transition('diagnosing', 'Running baseline verification', { iteration: 0 })
      notify(0, `Running baseline verification on ${targetDir}...`)
      let currentVerify = await this.ctx.verifier.verify({ cwd: targetDir })

      if (currentVerify.ok) {
        this.stateMachine.transition('resolved', 'Target is already clean; no repairs needed.')
        return {
          fixed: true,
          iterations: 0,
          repairedFiles: [],
          summary: 'Target is already clean; no repairs needed.',
          finalVerification: currentVerify,
          finalState: this.stateMachine.state,
          stateHistory: this.stateMachine.getHistory()
        }
      }

      const modifiedFilesSet = new Set<string>()

      for (let iter = 1; iter <= maxRetries; iter++) {
        this.stateMachine.transition('diagnosing', `Diagnosing verification failure (${iter}/${maxRetries})`, {
          iteration: iter,
          activeDiagnostics: currentVerify.feedbackPrompt
        })
        notify(iter, `Attempt ${iter}/${maxRetries} to resolve ${currentVerify.tsDiagnostics.length} TS errors, ${currentVerify.testFailures.length} test failures...`)

        // Identify affected files from diagnostics
        const candidateFiles = new Set<string>()
        for (const diag of currentVerify.tsDiagnostics) {
          if (diag.file) candidateFiles.add(diag.file)
        }
        for (const fail of currentVerify.testFailures) {
          if (fail.suite) candidateFiles.add(fail.suite)
        }

        // Read current file contents
        const fileContexts: { path: string; content: string }[] = []
        for (const relPath of candidateFiles) {
          const relative = path.isAbsolute(relPath)
            ? path.relative(relPath.startsWith(`${configuredRoot}${path.sep}`) ? configuredRoot : targetDir, relPath)
            : relPath
          const absPath = productInputPath(targetDir, relative)
          this.ctx.guard.assertSafePath(absPath)
          if (fs.existsSync(absPath)) {
            const content = fs.readFileSync(absPath, 'utf-8')
            const displayPath = path.relative(targetDir, absPath)
            fileContexts.push({ path: displayPath, content })
          }
        }

        const prompt = [
          `You are the Cronus Autonomous Repair Agent. The codebase failed verification with the following diagnostics:`,
          `\n\`\`\`\n${currentVerify.feedbackPrompt}\n\`\`\``,
          `\nHere are the relevant source file(s) that need fixing:`,
          ...fileContexts.map(f => `\n### FILE: ${f.path}\n\`\`\`typescript\n${f.content}\n\`\`\``),
          ...(options.taste ? [
            formatTasteContext(options.taste, 'implementation'),
            formatTasteContext(options.taste, 'testing')
          ] : []),
          `\nPlease provide the complete, surgically corrected file content for each file that needs changes.`,
          `Format your response strictly using this pattern for each file:`,
          `FILE: <path>`,
          `\`\`\`typescript`,
          `<complete updated file content>`,
          `\`\`\``
        ].join('\n')

        this.stateMachine.transition('prompting', `Generating repair prompt for LLM (${iter}/${maxRetries})`, { iteration: iter })
        const response = await this.ctx.llm.generateText(prompt)
        const repairs = this.parseRepairedFiles(response)

        if (repairs.length === 0) {
          notify(iter, `No structured file repairs returned from LLM. Aborting iteration.`)
          this.stateMachine.transition('aborted', 'No structured file repairs returned from LLM')
          break
        }

        this.stateMachine.transition('patching', `Applying surgical file patches (${iter}/${maxRetries})`, {
          iteration: iter,
          patchedFiles: Array.from(new Set([...modifiedFilesSet, ...repairs.map(r => r.relativePath)]))
        })

        const validatedRepairs = repairs.map(repair => {
          const absPath = productInputPath(targetDir, repair.relativePath)
          this.ctx.guard.assertSafePath(absPath)
          if (this.ctx.guard.containsSecrets(repair.content)) {
            throw new Error(`AutoRepair aborted: LLM output contained secret credentials`)
          }
          return { ...repair, absPath }
        })

        for (const repair of validatedRepairs) {
          fs.mkdirSync(path.dirname(repair.absPath), { recursive: true })
          fs.writeFileSync(repair.absPath, repair.content, 'utf-8')
          modifiedFilesSet.add(repair.relativePath)
          notify(iter, `Applied surgical patch to: ${repair.relativePath}`)
        }

        // Re-verify
        this.stateMachine.transition('verifying', `Re-running verification (${iter}/${maxRetries})`, { iteration: iter })
        notify(iter, `Re-running verification...`)
        currentVerify = await this.ctx.verifier.verify({ cwd: targetDir })

        if (currentVerify.ok) {
          this.stateMachine.transition('resolved', `Successfully auto-repaired in ${iter} iteration(s)`)
          notify(iter, `Verification passed! Project is green.`)
          return {
            fixed: true,
            iterations: iter,
            repairedFiles: Array.from(modifiedFilesSet),
            summary: `Successfully auto-repaired in ${iter} iteration(s).`,
            finalVerification: currentVerify,
            finalState: this.stateMachine.state,
            stateHistory: this.stateMachine.getHistory()
          }
        }
      }

      if (this.stateMachine.canTransitionTo('exhausted')) {
        this.stateMachine.transition('exhausted', `Failed to resolve all issues within ${maxRetries} iterations`)
      }

      return {
        fixed: false,
        iterations: maxRetries,
        repairedFiles: Array.from(modifiedFilesSet),
        summary: `Failed to resolve all issues within ${maxRetries} iterations.`,
        finalVerification: currentVerify,
        finalState: this.stateMachine.state,
        stateHistory: this.stateMachine.getHistory()
      }
    } catch (err) {
      if (this.stateMachine.canTransitionTo('aborted')) {
        this.stateMachine.transition('aborted', `Error: ${String(err)}`)
      }
      throw err
    }
  }
}

export function formatRepairSummary(result: AutoRepairResult): string {
  const icon = result.fixed ? '✅' : '❌'
  const filesList = result.repairedFiles.length > 0
    ? `\nFiles modified: ${result.repairedFiles.join(', ')}`
    : ''
  return `${icon} Auto-Repair ${result.fixed ? 'Succeeded' : 'Failed'} (${result.iterations} iterations)${filesList}\nSummary: ${result.summary}`
}

export function isValidRepairedFile(file: unknown): file is RepairedFile {
  if (typeof file !== 'object' || file === null) return false
  const f = file as Record<string, unknown>
  return typeof f.relativePath === 'string' && f.relativePath.length > 0 && typeof f.content === 'string'
}

export function filterRepairedFilesByExtension(files: RepairedFile[], ext: string): RepairedFile[] {
  const normalized = ext.startsWith('.') ? ext : `.${ext}`
  return files.filter(f => f.relativePath.endsWith(normalized))
}

export function hasFileBeenRepaired(result: AutoRepairResult, filePath: string): boolean {
  return result.repairedFiles.some(f => f === filePath || f.endsWith(filePath))
}

export function calculateRepairSuccessRate(results: AutoRepairResult[]): number {
  if (results.length === 0) return 100
  const fixedCount = results.filter(r => r.fixed).length
  return Math.round((fixedCount / results.length) * 100)
}

export function deduplicateRepairedFiles(files: RepairedFile[]): RepairedFile[] {
  const map = new Map<string, RepairedFile>()
  for (const f of files) {
    map.set(f.relativePath, f)
  }
  return Array.from(map.values())
}


