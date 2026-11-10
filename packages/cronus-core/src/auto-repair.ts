import fs from 'node:fs'
import path from 'node:path'
import { CronusKernelContext } from './kernel.js'
import { VerificationReport } from '@cronus/self-verifier'

export interface AutoRepairOptions {
  targetDir?: string
  maxRetries?: number
  onIteration?: (iteration: number, message: string) => void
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
}

export class AutoRepairEngine {
  constructor(private ctx: CronusKernelContext) {}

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
    const targetDir = options.targetDir ?? process.cwd()
    const maxRetries = options.maxRetries ?? 3
    const notify = options.onIteration ?? ((iter, msg) => console.log(`🔧 [Repair Loop ${iter}] ${msg}`))

    // Initial Gate 4 check
    notify(0, `Running baseline verification on ${targetDir}...`)
    let currentVerify = await this.ctx.verifier.verify({ cwd: targetDir })

    if (currentVerify.ok) {
      return {
        fixed: true,
        iterations: 0,
        repairedFiles: [],
        summary: 'Target is already clean; no repairs needed.',
        finalVerification: currentVerify
      }
    }

    const modifiedFilesSet = new Set<string>()

    for (let iter = 1; iter <= maxRetries; iter++) {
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
        const absPath = path.isAbsolute(relPath) ? relPath : path.resolve(targetDir, relPath)
        if (fs.existsSync(absPath)) {
          try {
            const content = fs.readFileSync(absPath, 'utf-8')
            const displayPath = path.relative(targetDir, absPath)
            fileContexts.push({ path: displayPath, content })
          } catch {
            // ignore unreadable file
          }
        }
      }

      const prompt = [
        `You are the FDE Autonomous Repair Agent. The codebase failed verification with the following diagnostics:`,
        `\n\`\`\`\n${currentVerify.feedbackPrompt}\n\`\`\``,
        `\nHere are the relevant source file(s) that need fixing:`,
        ...fileContexts.map(f => `\n### FILE: ${f.path}\n\`\`\`typescript\n${f.content}\n\`\`\``),
        `\nPlease provide the complete, surgically corrected file content for each file that needs changes.`,
        `Format your response strictly using this pattern for each file:`,
        `FILE: <path>`,
        `\`\`\`typescript`,
        `<complete updated file content>`,
        `\`\`\``
      ].join('\n')

      const response = await this.ctx.llm.generateText(prompt)
      const repairs = this.parseRepairedFiles(response)

      if (repairs.length === 0) {
        notify(iter, `No structured file repairs returned from LLM. Aborting iteration.`)
        break
      }

      // Apply repairs under Gate 3 guard protection
      for (const repair of repairs) {
        const absPath = path.isAbsolute(repair.relativePath)
          ? repair.relativePath
          : path.resolve(targetDir, repair.relativePath)

        // Gate 3 Path Protection
        if (this.ctx.guard.isProtectedPath(absPath)) {
          throw new Error(`AutoRepair aborted: LLM attempted to write to protected path ${absPath}`)
        }

        // Gate 3 Secret Check
        if (this.ctx.guard.containsSecrets(repair.content)) {
          throw new Error(`AutoRepair aborted: LLM output contained secret credentials`)
        }

        fs.mkdirSync(path.dirname(absPath), { recursive: true })
        fs.writeFileSync(absPath, repair.content, 'utf-8')
        modifiedFilesSet.add(repair.relativePath)
        notify(iter, `Applied surgical patch to: ${repair.relativePath}`)
      }

      // Re-verify
      notify(iter, `Re-running verification...`)
      currentVerify = await this.ctx.verifier.verify({ cwd: targetDir })

      if (currentVerify.ok) {
        notify(iter, `Verification passed! Project is green.`)
        return {
          fixed: true,
          iterations: iter,
          repairedFiles: Array.from(modifiedFilesSet),
          summary: `Successfully auto-repaired in ${iter} iteration(s).`,
          finalVerification: currentVerify
        }
      }
    }

    return {
      fixed: false,
      iterations: maxRetries,
      repairedFiles: Array.from(modifiedFilesSet),
      summary: `Failed to resolve all issues within ${maxRetries} iterations.`,
      finalVerification: currentVerify
    }
  }
}
