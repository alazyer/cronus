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
const SEG = String.raw`(?:[^;&|\n)$` + '`' + String.raw`]|\$(?!\()|\$\([^)]*\)|` + '`' + String.raw`[^` + '`' + String.raw`]*` + '`' + String.raw`)*`

const GIT_OPT_ARG = String.raw`(?:"[^"]*"|'[^']*'|[^\s"';&|)>` + '`' + String.raw`<]+)`
const GIT_GLOBAL_OPTS =
  String.raw`(?:\s+(?:-[Cc]\s*${GIT_OPT_ARG}|--(?:git-dir|work-tree|namespace)\s+(?!-)${GIT_OPT_ARG}|--[a-z-]+(?:=${GIT_OPT_ARG})?|-[pP]))*`
const GIT_CLEAN_NO_FORCE_CFG =
  String.raw`-[cC]\s*['"]?[cC][lL][eE][aA][nN]\.[rR][eE][qQ][uU][iI][rR][eE][fF][oO][rR][cC][eE]=(?:[fF][aA][lL][sS][eE]|0|[nN][oO]|[oO][fF][fF])['"]?`

const PATH_TAIL = String.raw`[^\s;&|)>` + '`' + String.raw`<'"]*`
const DANGEROUS_TARGET =
  String.raw`['"]?(?:\/+(?:\.\.?|\*)?|~(?:\/+(?:\.\.?|\*)?)?|(?:~|\$(?:HOME|\{HOME\})|\/+(?:Users|home)\/+[^/\s;&|)>` +
  '`' +
  String.raw`<'"]+)\/+\.(?:ssh|aws|gnupg|kube|docker|npmrc|netrc|gitconfig|bashrc|zshrc|profile)(?:\/+${PATH_TAIL})?|\.\.(?:\/+${PATH_TAIL})?|\.\/+\.\.(?:\/+${PATH_TAIL})?|\$(?:HOME|\{HOME\})(?:\/+(?:\.\.?|\*)?)?|\/+(?:etc|usr|bin|sbin|lib|boot|dev|proc|sys|root|Library|System|Applications)(?:\/+${PATH_TAIL})?|\/+var(?:\/+(?:(?:\.\.?|\*)|(?!(?:folders|tmp)(?:\/|$))${PATH_TAIL}))?|\/+private(?:\/+(?:(?:\.\.?|\*)|(?!(?:tmp|var\/(?:folders|tmp))(?:\/|$))${PATH_TAIL}))?|\/+(?:home|Users|opt|srv|mnt)(?:\/+(?:\.\.?|\*)?)?)['"]?`

const SQL_TRUNCATE_IDENT =
  String.raw`(?:"[A-Za-z_][A-Za-z0-9_$.]*"|'[A-Za-z_][A-Za-z0-9_$.]*'|` +
  '`' +
  String.raw`[A-Za-z_][A-Za-z0-9_$.]*` +
  '`' +
  String.raw`|[A-Za-z_][A-Za-z0-9_$.]*\b)`

function normalizeShellCommand(command: string): string {
  return command.replace(/\\\r?\n/g, '').trim()
}

function splitTopLevelShellSegments(command: string): string[] {
  const segments: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null

  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!
    const next = command[i + 1]
    if (quote === "'") {
      current += ch
      if (ch === "'") quote = null
      continue
    }
    if (quote === '"') {
      current += ch
      if (ch === '\\' && next !== undefined) {
        current += next
        i++
      } else if (ch === '"') {
        quote = null
      }
      continue
    }
    if (ch === '\\' && next !== undefined) {
      current += ch + next
      i++
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      current += ch
      continue
    }
    if (ch === ';' || ch === '\n') {
      if (current.trim()) segments.push(current.trim())
      current = ''
      continue
    }
    if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) {
      if (current.trim()) segments.push(current.trim())
      current = ''
      i++
      continue
    }
    current += ch
  }
  if (current.trim()) segments.push(current.trim())
  return segments
}

function isInertEchoSegment(segment: string): boolean {
  if (!/^echo(?:\s|$)/.test(segment)) return false
  let quote: '"' | "'" | null = null
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i]!
    const next = segment[i + 1]
    if (quote === "'") {
      if (ch === "'") quote = null
      continue
    }
    if (quote === '"') {
      if (ch === '\\' && next !== undefined) {
        i++
        continue
      }
      if (ch === '"') {
        quote = null
        continue
      }
      if ((ch === '$' && next === '(') || ch === '`') return false
      continue
    }
    if (ch === '\\' && next !== undefined) {
      i++
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '|' || ch === '`' || (ch === '$' && next === '(')) return false
  }
  return true
}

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
      String.raw`\bgit${GIT_GLOBAL_OPTS}\s+push\b${SEG}\s['"]?(?:--force(?:-with-lease(?:=[^\s;&|)>` +
        '`' +
        String.raw`<'"]+)?|-if-includes)?|--delete|--mirror|-[a-zA-Z]*[fd][a-zA-Z]*|[+:][^\s;&|)>` +
        '`' +
        String.raw`<'"]+)['"]?${TOKEN_END}`
    ),
    reason: 'git force push can overwrite remote repository history'
  },
  {
    name: 'GIT_CLEAN_FORCE',
    pattern: new RegExp(
      String.raw`\bgit${GIT_GLOBAL_OPTS}\s+clean\b${SEG}\s['"]?(?:-[a-zA-Z]*f[a-zA-Z]*|--force)['"]?${TOKEN_END}|\bgit${GIT_GLOBAL_OPTS}\s+${GIT_CLEAN_NO_FORCE_CFG}${GIT_GLOBAL_OPTS}\s+clean\b`
    ),
    reason: 'git clean -f deletes untracked files permanently'
  },
  {
    name: 'RAW_SQL_DROP',
    pattern: new RegExp(
      String.raw`\b(?:DROP\s+(?:DATABASE|TABLE|SCHEMA)\b|TRUNCATE\s+(?:TABLE\s+)?(?:ONLY\s+)?${SQL_TRUNCATE_IDENT})`,
      'i'
    ),
    reason: 'Destructive DDL operations require manual DBA confirmation'
  },
  {
    name: 'DISK_DESTRUCTION',
    pattern: new RegExp(
      String.raw`\b(?:mkfs(?:\.[a-z0-9]+)?|s?fdisk|parted|wipefs|dd\b${SEG}\s['"]?of=['"]?\/dev\/(?!null['"]?${TOKEN_END}))`
    ),
    reason: 'Direct filesystem/disk formatting commands are forbidden'
  },
  {
    name: 'PERMISSIVE_CHMOD_ROOT',
    pattern: new RegExp(
      String.raw`\bchmod\b(?=${SEG}\s['"]?(?:0*[0-7]?777|0*[2467][0-7]{3}|(?:a|ugo)?[+=]rwx|[augo]*[+=][rwxXst]*s[rwxXst]*)['"]?${TOKEN_END})${SEG}\s${DANGEROUS_TARGET}${TOKEN_END}`
    ),
    reason: 'Broad permissive chmod on root/system folders is prohibited'
  }
]

export interface CommandCheckResult {
  allowed: boolean
  matchedRule?: CommandRule
  reason?: string
}

function cloneStatelessRegExp(pattern: RegExp): RegExp {
  return new RegExp(pattern.source, pattern.flags.replace(/g/g, ''))
}

function testStatelessRegExp(pattern: RegExp, value: string): boolean {
  pattern.lastIndex = 0
  return pattern.test(value)
}

export class CommandGate {
  private rules: Array<{ rule: CommandRule; matcher: RegExp }>

  constructor(customRules: CommandRule[] = []) {
    this.rules = [...DEFAULT_DESTRUCTIVE_COMMAND_RULES, ...customRules].map(rule => ({
      rule,
      matcher: cloneStatelessRegExp(rule.pattern)
    }))
  }

  check(command: string): CommandCheckResult {
    const normalized = normalizeShellCommand(command)
    let nonEchoText: string | undefined
    for (const { rule, matcher } of this.rules) {
      const target =
        rule.name === 'RAW_SQL_DROP'
          ? (nonEchoText ??= splitTopLevelShellSegments(normalized)
              .filter(segment => !isInertEchoSegment(segment))
              .join('\n'))
          : normalized
      if (testStatelessRegExp(matcher, target)) {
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
  return /^(?:rtk(?:\s+proxy)?\s+)?git\b/.test(normalizeShellCommand(command))
}

