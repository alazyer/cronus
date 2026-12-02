export class DestructiveCommandError extends Error {
  constructor(public readonly command: string, public readonly reason: string) {
    super(`Execution blocked: command "${command}" violated safety rule: ${reason}`)
    this.name = 'DestructiveCommandError'
  }
}

export interface CommandRule {
  name: string
  pattern: RegExp
  reason: string
}

export const DEFAULT_DESTRUCTIVE_COMMAND_RULES: CommandRule[] = [
  {
    name: 'ROOT_OR_PARENT_DELETION',
    pattern: /\brm\s+(?:-[a-zA-Z]*r[a-zA-Z]*f?|--recursive)\s+(?:\/|~|\.\.|\/etc|\/usr|\/var|\/System|\/Applications)(?:\s|$)/,
    reason: 'Recursive deletion of root, home, or system parent paths is prohibited'
  },
  {
    name: 'GIT_HARD_RESET',
    pattern: /\bgit\s+reset\s+--hard\b/,
    reason: 'git reset --hard can cause irrecoverable working tree data loss'
  },
  {
    name: 'GIT_FORCE_PUSH',
    pattern: /\bgit\s+push\s+(?:--force|-f)\b/,
    reason: 'git force push can overwrite remote repository history'
  },
  {
    name: 'GIT_CLEAN_FORCE',
    pattern: /\bgit\s+clean\s+-[a-zA-Z]*f\b/,
    reason: 'git clean -f deletes untracked files permanently'
  },
  {
    name: 'RAW_SQL_DROP',
    pattern: /\b(?:DROP\s+DATABASE|DROP\s+TABLE|TRUNCATE\s+TABLE)\b/i,
    reason: 'Destructive DDL operations require manual DBA confirmation'
  },
  {
    name: 'DISK_DESTRUCTION',
    pattern: /\b(?:mkfs|fdisk|dd\s+if=)/,
    reason: 'Direct filesystem/disk formatting commands are forbidden'
  },
  {
    name: 'PERMISSIVE_CHMOD_ROOT',
    pattern: /\bchmod\s+(?:-R\s+)?777\s+(?:\/|~|\/usr|\/etc)/,
    reason: 'Broad permissive chmod on root/system folders is prohibited'
  }
]

export interface CommandCheckResult {
  allowed: boolean
  matchedRule?: CommandRule
  reason?: string
}

export class CommandGate {
  private rules: CommandRule[]

  constructor(customRules: CommandRule[] = []) {
    this.rules = [...DEFAULT_DESTRUCTIVE_COMMAND_RULES, ...customRules]
  }

  check(command: string): CommandCheckResult {
    const trimmed = command.trim()
    for (const rule of this.rules) {
      if (rule.pattern.test(trimmed)) {
        return {
          allowed: false,
          matchedRule: rule,
          reason: rule.reason
        }
      }
    }
    return { allowed: true }
  }

  assertSafe(command: string): void {
    const result = this.check(command)
    if (!result.allowed) {
      throw new DestructiveCommandError(command, result.reason ?? 'Unknown violation')
    }
  }
}

export function isGitCommand(command: string): boolean {
  return /^\s*(?:git|rtk\s+git)\b/.test(command)
}

