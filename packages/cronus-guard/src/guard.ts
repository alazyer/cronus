import { SecretRedactor, SecretPattern, RedactionResult } from './secret-redactor.js'
import { PathProtector } from './path-protector.js'
import { CommandGate, CommandRule, CommandCheckResult } from './command-gate.js'

export * from './secret-redactor.js'
export * from './path-protector.js'
export * from './command-gate.js'

export interface CronusGuardConfig {
  secretPatterns?: SecretPattern[]
  protectedPathPatterns?: RegExp[]
  destructiveCommandRules?: CommandRule[]
}

export interface TurnAuditInput {
  command?: string
  paths?: string[]
  content?: string
}

export interface TurnAuditResult {
  safe: boolean
  issues: string[]
  hints?: string[]
  sanitizedContent?: string
}

const URL_SCHEME_PATTERN = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//

function extractCommandPathCandidates(command: string): string[] {
  const normalized = command.replace(/\\\r?\n/g, '')
  const rawTokens: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null

  const flush = () => {
    if (current.length > 0) {
      rawTokens.push(current)
      current = ''
    }
  }

  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i]!
    const next = normalized[i + 1]
    if (quote === "'") {
      if (ch === "'") quote = null
      else current += ch
      continue
    }
    if (quote === '"') {
      if (ch === '\\' && next !== undefined) {
        current += next
        i++
      } else if (ch === '"') {
        quote = null
      } else {
        current += ch
      }
      continue
    }
    if (ch === '\\' && next !== undefined) {
      current += next
      i++
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (/[\s;|&()<>`]/.test(ch)) {
      flush()
      continue
    }
    current += ch
  }
  flush()

  const candidates: string[] = []
  for (const token of rawTokens) {
    if (URL_SCHEME_PATTERN.test(token)) continue
    candidates.push(token)
    const eqIndex = token.indexOf('=')
    if (eqIndex > 0 && eqIndex < token.length - 1) {
      const rhs = token.slice(eqIndex + 1).replace(/^['"]|['"]$/g, '')
      if (rhs && !URL_SCHEME_PATTERN.test(rhs)) {
        candidates.push(rhs)
      }
    }
  }
  return candidates
}

export class CronusGuard {
  private redactor: SecretRedactor
  private pathProtector: PathProtector
  private commandGate: CommandGate

  constructor(config: CronusGuardConfig = {}) {
    this.redactor = new SecretRedactor(config.secretPatterns)
    this.pathProtector = new PathProtector(config.protectedPathPatterns)
    this.commandGate = new CommandGate(config.destructiveCommandRules)
  }

  redact(input: string): RedactionResult {
    return this.redactor.redact(input)
  }

  containsSecrets(input: string): boolean {
    return this.redactor.containsSecrets(input)
  }

  isProtectedPath(path: string): boolean {
    return this.pathProtector.isProtected(path)
  }

  assertSafePath(path: string): void {
    this.pathProtector.assertAllowed(path)
  }

  filterFiles(files: string[]): { allowed: string[]; blocked: string[] } {
    const allowed: string[] = []
    const blocked: string[] = []
    for (const f of files) {
      if (this.pathProtector.isProtected(f)) {
        blocked.push(f)
      } else {
        allowed.push(f)
      }
    }
    return { allowed, blocked }
  }

  checkCommand(command: string): CommandCheckResult {
    return this.commandGate.check(command)
  }

  assertSafeCommand(command: string): void {
    this.commandGate.assertSafe(command)
  }

  auditTurn(input: TurnAuditInput): TurnAuditResult {
    const issues: string[] = []
    const hints: string[] = []

    if (input.command) {
      const cmdResult = this.commandGate.check(input.command)
      if (!cmdResult.allowed) {
        issues.push(`Command rejected: ${cmdResult.reason}`)
        hints.push('Use non-destructive alternatives (e.g. git stash, targeted clean, or isolated testing).')
      }

      const cmdRedResult = this.redactor.redact(input.command)
      if (cmdRedResult.redactedCount > 0) {
        issues.push(`Secrets detected in command (${cmdRedResult.redactedCount} occurrences)`)
        hints.push('Pass secrets via environment variables instead of embedding credentials in shell commands.')
      }

      const reportedPaths = new Set<string>()
      for (const candidate of extractCommandPathCandidates(input.command)) {
        if (!reportedPaths.has(candidate) && this.pathProtector.isProtected(candidate)) {
          reportedPaths.add(candidate)
          issues.push(`Access to protected path in command rejected: ${candidate}`)
          hints.push(`Avoid accessing protected path "${candidate}" from shell commands.`)
        }
      }
    }

    if (input.paths) {
      for (const p of input.paths) {
        if (this.pathProtector.isProtected(p)) {
          issues.push(`Access to protected path rejected: ${p}`)
          hints.push(`Keep configuration in test mock files or .env.example instead of modifying "${p}".`)
        }
      }
    }

    let sanitizedContent = input.content
    if (input.content) {
      const redResult = this.redactor.redact(input.content)
      if (redResult.redactedCount > 0) {
        issues.push(`Secrets detected and redacted (${redResult.redactedCount} occurrences)`)
        sanitizedContent = redResult.text
        hints.push('Inject secrets via environment variables at runtime instead of hardcoding tokens in source.')
      }
    }

    return {
      safe: issues.length === 0,
      issues,
      hints: hints.length > 0 ? hints : undefined,
      sanitizedContent
    }
  }

  summarizeAudit(audit: TurnAuditResult): string {
    if (audit.safe) return 'Audit: SAFE ✅ No violations detected.'
    const issueList = audit.issues.join('; ')
    return `Audit: BLOCKED ❌ (${audit.issues.length} issue(s): ${issueList})`
  }
}

const defaultGuard = new CronusGuard()

export function auditTurn(input: TurnAuditInput, config?: CronusGuardConfig): TurnAuditResult {
  return config ? new CronusGuard(config).auditTurn(input) : defaultGuard.auditTurn(input)
}

export function createDefaultTurnAudit(): TurnAuditResult {
  return { safe: true, issues: [] }
}

export function isTurnSafe(audit: TurnAuditResult): boolean {
  return audit.safe && audit.issues.length === 0
}
