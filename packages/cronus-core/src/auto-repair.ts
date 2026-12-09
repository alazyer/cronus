import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { CronusKernelContext } from './kernel.js'
import { ProtectedPathViolationError } from '@cronus/guard'
import { VerificationReport } from '@cronus/self-verifier'
import {
  loadCronusConfig,
  matchesConfiguredProtectedPath,
  findConfiguredBlockedPatterns
} from './config.js'
import { productInputPath } from './native/storage.js'
import { formatTasteContext, validateTasteSnapshot, type TasteSnapshot } from './taste.js'
import {
  StateMachine,
  AutoRepairLifecycleState,
  AutoRepairLifecycleContext,
  createAutoRepairStateMachine,
  StateTransitionEvent
} from './state-machine.js'

const MAX_REPAIR_FILE_BYTES = 2 * 1024 * 1024
const MAX_JSON_PARSE_ATTEMPTS = 32

function maxBacktickRun(value: string): number {
  let max = 0
  let current = 0
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) === 96) {
      current++
      if (current > max) max = current
    } else {
      current = 0
    }
  }
  return max
}

function codeFence(content: string): string {
  return '`'.repeat(Math.max(3, maxBacktickRun(content) + 1))
}

function parseFileBlocks(responseContent: string): RepairedFile[] {
  const lines = responseContent.split(/\r?\n/)
  const files: RepairedFile[] = []
  let i = 0

  while (i < lines.length) {
    const headerMatch = /^[ \t]*(?:###[ \t]*)?FILE:[ \t]*([^\r\n]+)$/.exec(lines[i]!)
    if (!headerMatch || i + 1 >= lines.length) {
      i++
      continue
    }
    const fenceMatch = /^[ \t]*(`{3,})([^\r\n`]*)$/.exec(lines[i + 1]!)
    if (!fenceMatch) {
      i++
      continue
    }
    const filePath = headerMatch[1]!.trim()
    const openFence = fenceMatch[1]!
    const bodyLines: string[] = []
    let closed = false
    let j = i + 2

    while (j < lines.length) {
      const closeMatch = /^[ \t]*(`{3,})[ \t]*$/.exec(lines[j]!)
      if (closeMatch && closeMatch[1]!.length === openFence.length) {
        closed = true
        j++
        break
      }
      bodyLines.push(lines[j]!)
      j++
    }

    if (!closed) {
      // Discard truncated/unclosed block rather than matching an inner shorter fence
      break
    }
    if (filePath) {
      files.push({ relativePath: filePath, content: bodyLines.join('\n') })
    }
    i = j
  }

  return files
}

function tryParseJsonFiles(candidate: string): RepairedFile[] {
  try {
    const parsed = JSON.parse(candidate) as { files?: unknown }
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.files)) {
      const files: RepairedFile[] = []
      for (const entry of parsed.files) {
        if (
          entry &&
          typeof entry === 'object' &&
          typeof (entry as { path?: unknown }).path === 'string' &&
          (entry as { path: string }).path.trim().length > 0 &&
          typeof (entry as { content?: unknown }).content === 'string'
        ) {
          files.push({
            relativePath: (entry as { path: string }).path.trim(),
            content: (entry as { content: string }).content
          })
        }
      }
      return files
    }
  } catch {
    // Ignore malformed JSON objects
  }
  return []
}

function extractJsonFiles(responseContent: string): RepairedFile[] {
  if (!responseContent.includes('"files"')) return []

  const stack: number[] = []
  const topSpans: [number, number][] = []
  const innerSpans: [number, number][] = []
  let inString = false
  let escaped = false
  let lastFilesKey = -1

  for (let i = 0; i < responseContent.length; i++) {
    const ch = responseContent[i]!
    if (inString) {
      if (ch === '\r' || ch === '\n') {
        // Raw newlines are illegal inside JSON strings; recover from prose quotes
        inString = false
        escaped = false
      } else if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }

    if (ch === '"') {
      if (stack.length > 0) {
        if (responseContent.startsWith('"files"', i)) lastFilesKey = i
        inString = true
      }
    } else if (ch === '{') {
      stack.push(i)
    } else if (ch === '}') {
      const start = stack.pop()
      if (start === undefined) continue
      if (lastFilesKey < start) continue
      if (stack.length === 0) {
        if (topSpans.length < MAX_JSON_PARSE_ATTEMPTS) topSpans.push([start, i + 1])
      } else if (innerSpans.length < MAX_JSON_PARSE_ATTEMPTS) {
        innerSpans.push([start, i + 1])
      }
    }
  }

  for (const [start, end] of [...topSpans, ...innerSpans]) {
    const files = tryParseJsonFiles(responseContent.slice(start, end))
    if (files.length > 0) return files
  }
  return []
}

function resolveRepairPath(targetDir: string, relative: string, label: string): string {
  try {
    return productInputPath(targetDir, relative)
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOTDIR') {
      throw new Error(`AutoRepair aborted: ${label} parent path is not a directory: ${relative}`, { cause: error })
    }
    throw error
  }
}

function assertExistingAncestorsAreDirs(targetDir: string, absPath: string, label: string): void {
  const relParent = path.relative(targetDir, path.dirname(absPath))
  if (!relParent || relParent === '.') return
  let current = targetDir
  for (const segment of relParent.split(path.sep)) {
    current = path.join(current, segment)
    const stat = fs.lstatSync(current, { throwIfNoEntry: false })
    if (!stat) break
    if (!stat.isDirectory()) {
      throw new Error(`AutoRepair aborted: ${label} parent path is not a directory: ${current}`)
    }
  }
}

function readBoundedRegularFileBytes(
  absPath: string,
  label: string
): { bytes: Buffer; mode: number } | undefined {
  let preStat: fs.Stats | undefined
  try {
    preStat = fs.lstatSync(absPath, { throwIfNoEntry: false })
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOTDIR') {
      throw new Error(`AutoRepair aborted: ${label} parent path is not a directory: ${absPath}`, { cause: error })
    }
    throw error
  }
  if (!preStat) return undefined
  if (!preStat.isFile()) {
    throw new Error(`AutoRepair aborted: ${label} is not a regular file: ${absPath}`)
  }

  let fd: number | undefined
  try {
    const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | (fs.constants.O_NONBLOCK ?? 0)
    fd = fs.openSync(absPath, flags)
    const stat = fs.fstatSync(fd)
    if (!stat.isFile()) {
      throw new Error(`AutoRepair aborted: ${label} is not a regular file: ${absPath}`)
    }
    if (stat.size > MAX_REPAIR_FILE_BYTES) {
      throw new Error(`AutoRepair aborted: ${label} exceeds ${MAX_REPAIR_FILE_BYTES} bytes limit`)
    }
    return { bytes: fs.readFileSync(fd), mode: stat.mode & 0o777 }
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
      return undefined
    }
    throw error
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd) } catch { /* ignore */ }
    }
  }
}

function writeFileAtomically(absPath: string, content: string | Buffer, mode = 0o644): void {
  const existing = fs.lstatSync(absPath, { throwIfNoEntry: false })
  if (existing && !existing.isFile()) {
    throw new Error(`AutoRepair aborted: repair target is not a regular file: ${absPath}`)
  }
  const tmpPath = path.join(
    path.dirname(absPath),
    `.cronus-repair-${crypto.randomBytes(6).toString('hex')}.tmp`
  )
  let fd: number | undefined
  try {
    fd = fs.openSync(
      tmpPath,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW,
      mode
    )
    fs.fchmodSync(fd, mode)
    if (typeof content === 'string') {
      fs.writeFileSync(fd, content, 'utf-8')
    } else {
      fs.writeFileSync(fd, content)
    }
    fs.closeSync(fd)
    fd = undefined
    fs.renameSync(tmpPath, absPath)
  } catch (error) {
    if (fd !== undefined) {
      try { fs.closeSync(fd) } catch { /* ignore */ }
    }
    try { fs.rmSync(tmpPath, { force: true }) } catch { /* ignore */ }
    throw error
  }
}

function normalizeRepairPath(filePath: string): string {
  const posixPath = filePath.replace(/\\/g, '/').trim()
  if (!posixPath) return ''
  const normalized = path.posix.normalize(posixPath).replace(/^\.\//, '')
  return normalized === '.' ? '' : normalized
}

function collectMissingParentDirs(targetDir: string, filePath: string): string[] {
  const missing: string[] = []
  let current = path.dirname(filePath)
  while (current !== targetDir && current.startsWith(`${targetDir}${path.sep}`)) {
    if (fs.lstatSync(current, { throwIfNoEntry: false })) break
    missing.push(current)
    current = path.dirname(current)
  }
  return missing.reverse()
}

export interface AutoRepairOptions {
  targetDir?: string
  maxRetries?: number
  stages?: ('typecheck' | 'lint' | 'test')[]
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
   * Prefers FILE: <path> fenced blocks (including 4+ backtick fences) and falls back to JSON format.
   */
  parseRepairedFiles(responseContent: string): RepairedFile[] {
    const fileBlocks = parseFileBlocks(responseContent)
    if (fileBlocks.length > 0) return fileBlocks
    return extractJsonFiles(responseContent)
  }

  /**
   * Executes the auto-repair loop until verification passes or maxRetries is reached.
   */
  async repair(options: AutoRepairOptions = {}): Promise<AutoRepairResult> {
    const rawTargetDir = options.targetDir ?? process.cwd()
    const initialMaxRetries = options.maxRetries ?? 3
    this.stateMachine = createAutoRepairStateMachine(
      typeof rawTargetDir === 'string' && rawTargetDir.trim() ? rawTargetDir : process.cwd(),
      typeof initialMaxRetries === 'number' && Number.isFinite(initialMaxRetries) ? initialMaxRetries : 0
    )
    if (options.onStateTransition) {
      this.stateMachine.onTransition(options.onStateTransition)
    }

    try {
      if (typeof rawTargetDir !== 'string' || !rawTargetDir.trim() || rawTargetDir.includes('\0')) {
        throw new Error('AutoRepair targetDir must be a non-empty path')
      }
      if (options.maxRetries !== undefined && (!Number.isInteger(options.maxRetries) || options.maxRetries < 0)) {
        throw new Error('AutoRepair maxRetries must be a non-negative integer')
      }
      const validatedTaste = options.taste ? validateTasteSnapshot(options.taste) : undefined
      const configuredRoot = path.resolve(rawTargetDir)
      let targetDir: string
      try {
        targetDir = fs.realpathSync(configuredRoot)
        if (!fs.statSync(targetDir).isDirectory()) {
          throw new Error('AutoRepair targetDir must be an existing directory')
        }
      } catch (error) {
        if (error instanceof Error && error.message === 'AutoRepair targetDir must be an existing directory') {
          throw error
        }
        throw new Error('AutoRepair targetDir must be an existing directory', { cause: error })
      }
      const { config } = loadCronusConfig(targetDir)
      const maxRetries = options.maxRetries ?? config.autoRepairMaxRetries ?? 3
      const configuredStages = options.stages ?? config.stages ?? ['typecheck', 'test']
      this.stateMachine = createAutoRepairStateMachine(targetDir, maxRetries)
      if (options.onStateTransition) {
        this.stateMachine.onTransition(options.onStateTransition)
      }
      const configuredProtectedPaths = config.protectedPaths ?? []
      const configuredBlockedPatterns = config.blockedPatterns ?? []
      const notify = options.onIteration ?? ((iter, msg) => console.log(`🔧 [Repair Loop ${iter}] ${msg}`))

      // Initial Gate 4 check
      this.stateMachine.transition('diagnosing', 'Running baseline verification', { iteration: 0 })
      notify(0, `Running baseline verification on ${targetDir}...`)
      let currentVerify = await this.ctx.verifier.verify({ cwd: targetDir, stages: configuredStages })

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
        const redactedFeedback = this.ctx.guard.redact(currentVerify.feedbackPrompt).text
        this.stateMachine.transition('diagnosing', `Diagnosing verification failure (${iter}/${maxRetries})`, {
          iteration: iter,
          activeDiagnostics: redactedFeedback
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

        // Read current file contents safely and refuse secret-bearing source files before LLM prompt
        const fileContexts: { path: string; content: string }[] = []
        const seenDiagnosticPaths = new Set<string>()
        for (const relPath of candidateFiles) {
          const relative = path.isAbsolute(relPath)
            ? path.relative(relPath.startsWith(`${configuredRoot}${path.sep}`) ? configuredRoot : targetDir, relPath)
            : relPath
          const absPath = resolveRepairPath(targetDir, relative, 'diagnostic file')
          if (seenDiagnosticPaths.has(absPath)) continue
          seenDiagnosticPaths.add(absPath)
          this.ctx.guard.assertSafePath(absPath)
          const displayPath = path.relative(targetDir, absPath).replace(/\\/g, '/')
          const matchedDiagnosticRule = matchesConfiguredProtectedPath(displayPath, configuredProtectedPaths)
          if (matchedDiagnosticRule) {
            throw new ProtectedPathViolationError(displayPath, matchedDiagnosticRule)
          }
          const loaded = readBoundedRegularFileBytes(absPath, 'diagnostic file')
          if (loaded !== undefined) {
            const content = loaded.bytes.toString('utf-8')
            if (this.ctx.guard.containsSecrets(content)) {
              throw new Error(`AutoRepair aborted: source file contains secret credentials: ${displayPath}`)
            }
            if (findConfiguredBlockedPatterns(content, configuredBlockedPatterns).length > 0) {
              throw new Error(`AutoRepair aborted: source file contains configured blocked pattern: ${displayPath}`)
            }
            fileContexts.push({ path: displayPath, content })
          }
        }

        const feedbackFence = codeFence(redactedFeedback)
        const prompt = [
          `You are the Cronus Autonomous Repair Agent. The codebase failed verification with the following diagnostics:`,
          `\n${feedbackFence}\n${redactedFeedback}\n${feedbackFence}`,
          `\nHere are the relevant source file(s) that need fixing:`,
          ...fileContexts.map(f => {
            const fence = codeFence(f.content)
            return `\n### FILE: ${f.path}\n${fence}typescript\n${f.content}\n${fence}`
          }),
          ...(validatedTaste ? [
            formatTasteContext(validatedTaste, 'implementation'),
            formatTasteContext(validatedTaste, 'testing')
          ] : []),
          `\nPlease provide the complete, surgically corrected file content for each file that needs changes.`,
          `Format your response strictly using this pattern for each file:`,
          `FILE: <path>`,
          `\`\`\`typescript`,
          `<complete updated file content>`,
          `\`\`\``
        ].join('\n')

        if (this.ctx.guard.containsSecrets(prompt)) {
          throw new Error('AutoRepair aborted: repair prompt contained unredacted secret credentials')
        }

        this.stateMachine.transition('prompting', `Generating repair prompt for LLM (${iter}/${maxRetries})`, { iteration: iter })
        const response = await this.ctx.llm.generateText(prompt)
        const repairs = this.parseRepairedFiles(response)

        if (repairs.length === 0) {
          notify(iter, `No structured file repairs returned from LLM. Aborting iteration.`)
          this.stateMachine.transition('aborted', 'No structured file repairs returned from LLM')
          return {
            fixed: false,
            iterations: iter,
            repairedFiles: Array.from(modifiedFilesSet),
            summary: `Auto-repair aborted at iteration ${iter}: no structured file repairs returned from LLM.`,
            finalVerification: currentVerify,
            finalState: this.stateMachine.state,
            stateHistory: this.stateMachine.getHistory()
          }
        }

        const seenTargets: string[] = []
        const validatedRepairs = repairs.map(repair => {
          const absPath = resolveRepairPath(targetDir, repair.relativePath, 'repair target')
          this.ctx.guard.assertSafePath(absPath)
          const normalizedRelativePath = path.relative(targetDir, absPath).replace(/\\/g, '/')
          const matchedRepairRule = matchesConfiguredProtectedPath(normalizedRelativePath, configuredProtectedPaths)
          if (matchedRepairRule) {
            throw new ProtectedPathViolationError(normalizedRelativePath, matchedRepairRule)
          }
          if (seenTargets.includes(absPath)) {
            throw new Error(`AutoRepair aborted: duplicate repair target in batch: ${repair.relativePath}`)
          }
          for (const prev of seenTargets) {
            if (absPath.startsWith(`${prev}${path.sep}`) || prev.startsWith(`${absPath}${path.sep}`)) {
              throw new Error(`AutoRepair aborted: conflicting file and directory targets in batch: ${repair.relativePath}`)
            }
          }
          seenTargets.push(absPath)
          assertExistingAncestorsAreDirs(targetDir, absPath, 'repair target')
          if (Buffer.byteLength(repair.content, 'utf-8') > MAX_REPAIR_FILE_BYTES) {
            throw new Error(`AutoRepair aborted: repaired file exceeds ${MAX_REPAIR_FILE_BYTES} bytes limit`)
          }
          if (this.ctx.guard.containsSecrets(repair.content)) {
            throw new Error(`AutoRepair aborted: LLM output contained secret credentials`)
          }
          if (findConfiguredBlockedPatterns(repair.content, configuredBlockedPatterns).length > 0) {
            throw new Error(`AutoRepair aborted: LLM output contained configured blocked pattern`)
          }
          const original = readBoundedRegularFileBytes(absPath, 'repair target')
          return {
            relativePath: normalizedRelativePath,
            content: repair.content,
            absPath,
            originalBytes: original?.bytes,
            originalMode: original?.mode ?? 0o644
          }
        })

        this.stateMachine.transition('patching', `Applying surgical file patches (${iter}/${maxRetries})`, {
          iteration: iter,
          patchedFiles: Array.from(new Set([...modifiedFilesSet, ...validatedRepairs.map(r => r.relativePath)]))
        })

        const applied: typeof validatedRepairs = []
        const createdDirs: string[] = []
        try {
          for (const repair of validatedRepairs) {
            const missingDirs = collectMissingParentDirs(targetDir, repair.absPath)
            for (const dir of missingDirs) {
              fs.mkdirSync(dir, { mode: 0o755 })
              createdDirs.push(dir)
            }
            writeFileAtomically(repair.absPath, repair.content, repair.originalMode)
            applied.push(repair)
          }
        } catch (writeErr) {
          for (let i = applied.length - 1; i >= 0; i--) {
            const entry = applied[i]!
            try {
              if (entry.originalBytes !== undefined) {
                writeFileAtomically(entry.absPath, entry.originalBytes, entry.originalMode)
              } else {
                fs.rmSync(entry.absPath, { force: true })
              }
            } catch { /* best-effort rollback */ }
          }
          for (let i = createdDirs.length - 1; i >= 0; i--) {
            try { fs.rmdirSync(createdDirs[i]!) } catch { /* ignore non-empty */ }
          }
          throw writeErr
        }

        for (const repair of applied) {
          modifiedFilesSet.add(repair.relativePath)
          notify(iter, `Applied surgical patch to: ${repair.relativePath}`)
        }

        // Re-verify
        this.stateMachine.transition('verifying', `Re-running verification (${iter}/${maxRetries})`, { iteration: iter })
        notify(iter, `Re-running verification...`)
        currentVerify = await this.ctx.verifier.verify({ cwd: targetDir, stages: configuredStages })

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
  const normTarget = normalizeRepairPath(filePath)
  if (!normTarget) return false
  return result.repairedFiles.some(f => {
    const normRepaired = normalizeRepairPath(f)
    return normRepaired === normTarget || normRepaired.endsWith(`/${normTarget}`)
  })
}

export function calculateRepairSuccessRate(results: AutoRepairResult[]): number {
  if (results.length === 0) return 100
  const fixedCount = results.filter(r => r.fixed).length
  return Math.round((fixedCount / results.length) * 100)
}

export function deduplicateRepairedFiles(files: RepairedFile[]): RepairedFile[] {
  const map = new Map<string, RepairedFile>()
  for (const f of files) {
    map.set(normalizeRepairPath(f.relativePath) || f.relativePath, f)
  }
  return Array.from(map.values())
}


