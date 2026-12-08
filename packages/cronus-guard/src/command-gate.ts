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

const TOKEN_END = String.raw`(?=\s|$|[;&|)>` + '`' + String.raw`<])`
const SEG = String.raw`[^;&|\n)` + '`' + String.raw`]*`

const GIT_OPT_ARG = String.raw`(?:"[^"]*"|'[^']*'|[^\s"';&|)>` + '`' + String.raw`<]+)`
const GIT_GLOBAL_OPTS =
  String.raw`(?:\s+(?:-[Cc]\s*${GIT_OPT_ARG}|--(?:git-dir|work-tree|namespace)\s+(?!-)${GIT_OPT_ARG}|--[a-z-]+(?:=${GIT_OPT_ARG})?|-[pP]))*`

const DANGEROUS_TARGET =
  String.raw`['"]?(?:\/+(?:\.\.?|\*)?|~(?:\/+(?:\.\.?|\*)?)?|\.\.(?:\/+[^\s;&|)>` + '`' + String.raw`<]*)?|\.\/+\.\.(?:\/+[^\s;&|)>` + '`' + String.raw`<]*)?|\$(?:HOME|\{HOME\})(?:\/+(?:\.\.?|\*)?)?|\/+(?:etc|usr|var|bin|sbin|lib|boot|dev|proc|sys|root|home|Users|Library|opt|private|srv|mnt|System|Applications)(?:\/+(?:\.\.?|\*)?)?)['"]?`

export const DEFAULT_DESTRUCTIVE_COMMAND_RULES: CommandRule[] = [
  {
    name: 'ROOT_OR_PARENT_DELETION',
    pattern: new RegExp(
      String.raw`\brm\b(?=${SEG}\s['"]?(?:-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)['"]?${TOKEN_END})${SEG}\s${DANGEROUS_TARGET}${TOKEN_END}`
    ),
    reason: 'Recursive deletion of root, home, or system parent paths is prohibited'
  },
  {
    name: 'GIT_HARD_RESET',
    pattern: new RegExp(String.raw`\bgit${GIT_GLOBAL_OPTS}\s+reset\b${SEG}\s['"]?--hard['"]?${TOKEN_END}`),
    reason: 'git reset --hard can cause irrecoverable working tree data loss'
  },
  {
    name: 'GIT_FORCE_PUSH',
    pattern: new RegExp(
      String.raw`\bgit${GIT_GLOBAL_OPTS}\s+push\b${SEG}\s['"]?(?:--force(?:-with-lease(?:=[^\s;&|)>` + '`' + String.raw`<'"]+)?|-if-includes)?|-f|\+[^\s;&|)>` + '`' + String.raw`<'"]+)['"]?${TOKEN_END}`
    ),
    reason: 'git force push can overwrite remote repository history'
  },
  {
    name: 'GIT_CLEAN_FORCE',
    pattern: new RegExp(
      String.raw`\bgit${GIT_GLOBAL_OPTS}\s+clean\b${SEG}\s['"]?(?:-[a-zA-Z]*f[a-zA-Z]*|--force)['"]?${TOKEN_END}`
    ),
    reason: 'git clean -f deletes untracked files permanently'
  },
  {
    name: 'RAW_SQL_DROP',
    pattern: /\b(?:DROP\s+DATABASE|DROP\s+TABLE|TRUNCATE\s+TABLE)\b/i,
    reason: 'Destructive DDL operations require manual DBA confirmation'
  },
  {
    name: 'DISK_DESTRUCTION',
    pattern: new RegExp(
      String.raw`\b(?:mkfs(?:\.[a-z0-9]+)?|s?fdisk|parted|wipefs|dd\b${SEG}\sof=\/dev\/(?!null${TOKEN_END}))`
    ),
    reason: 'Direct filesystem/disk formatting commands are forbidden'
  },
  {
    name: 'PERMISSIVE_CHMOD_ROOT',
    pattern: new RegExp(
      String.raw`\bchmod\b(?=${SEG}\s['"]?(?:0*777|(?:a|ugo)?[+=]rwx)['"]?${TOKEN_END})${SEG}\s${DANGEROUS_TARGET}${TOKEN_END}`
    ),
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
  return /^\s*(?:rtk(?:\s+proxy)?\s+)?git\b/.test(command)
}

