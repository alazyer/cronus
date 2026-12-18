export interface SecretPattern {
  name: string
  pattern: RegExp
}

const PRIVATE_KEY_LABEL = String.raw`(?:RSA |EC |OPENSSH |DSA |ENCRYPTED |PGP )?PRIVATE KEY(?: BLOCK)?`
const SECRET_KEY_NAME =
  String.raw`[A-Za-z0-9_-]*(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token|private[_-]?key|token)`
const DELIMITER_ONLY_GROUP = /^(?:\s*|[,"'`;:=)}\]>]+)$/

export const DEFAULT_SECRET_PATTERNS: SecretPattern[] = [
  {
    name: 'GITHUB_TOKEN',
    pattern: /\b(?:(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{36,255}|github_pat_[A-Za-z0-9_]{22,255})\b/g
  },
  {
    name: 'OPENAI_API_KEY',
    pattern: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/g
  },
  {
    name: 'DEEPSEEK_API_KEY',
    pattern: /\bds-[A-Za-z0-9]{24,}\b/g
  },
  {
    name: 'AWS_ACCESS_KEY',
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g
  },
  {
    name: 'SLACK_TOKEN',
    pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g
  },
  {
    name: 'PRIVATE_KEY_BLOCK',
    pattern: new RegExp(
      String.raw`-----BEGIN ${PRIVATE_KEY_LABEL}-----(?:[\s\S]*?-----END ${PRIVATE_KEY_LABEL}-----|[^\r\n"']*(?:\r?\n(?![ \t]*\r?\n)[^\r\n]*)*)`,
      'g'
    )
  },
  {
    name: 'BEARER_TOKEN',
    pattern: /\bAuthorization["']?\s*:\s*["']?Bearer\s+(?!\[REDACTED_[A-Z0-9_]+\])([A-Za-z0-9._~+/=-]{16,})/gi
  },
  {
    name: 'BASIC_AUTH',
    pattern: /\bAuthorization["']?\s*:\s*["']?Basic\s+(?!\[REDACTED_[A-Z0-9_]+\])([A-Za-z0-9+/=_-]{4,})/gi
  },
  {
    name: 'DATABASE_URI',
    pattern:
      /\b(?:postgres(?:ql)?|mysql2?|mariadb|mongodb(?:\+srv)?|rediss?|amqps?|mssql|sqlserver|cockroachdb|clickhouse):\/\/[^\s/"'@]*:(?!\[REDACTED_[A-Z0-9_]+\])([^\s/"'@]+)@[^\s"'`]+/gi
  },
  {
    name: 'GENERIC_PASSWORD',
    pattern: new RegExp(
      String.raw`\b${SECRET_KEY_NAME}\b["']?\s*[:=]\s*(?:"(?!\[REDACTED_[A-Z0-9_]+\]")((?:\\[^\r\n]|[^"\\\r\n]){4,})"|'(?!\[REDACTED_[A-Z0-9_]+\]')((?:\\[^\r\n]|[^'\\\r\n]){4,})'|(?!(?:null|true|false|undefined|none)(?=[\s,#;}\])]|$)|\[REDACTED_[A-Z0-9_]+\]|\$(?:\{[A-Za-z_][A-Za-z0-9_]*\}|[A-Za-z_][A-Za-z0-9_]*)(?=[\s,#;}\])]|$))([^\s"'#,;}\]()` +
        '`' +
        String.raw`]{4,})(?=[\s,#;}\])]|$))`,
      'gi'
    )
  }
]

function selectRedactionSpan(m: RegExpMatchArray): [number, number] | undefined {
  const indices = m.indices
  if (!indices) return undefined

  const namedGroups = indices.groups
  if (namedGroups) {
    const preferred = ['secret', 'value', 'val', 'token', 'password', 'key']
    for (const name of preferred) {
      if (namedGroups[name] !== undefined) return namedGroups[name]
    }
    for (const span of Object.values(namedGroups)) {
      if (span !== undefined) return span
    }
  }

  const captured: Array<{ span: [number, number]; text: string }> = []
  for (let i = 1; i < indices.length; i++) {
    const span = indices[i]
    if (span !== undefined) {
      captured.push({ span, text: m[i] ?? '' })
    }
  }
  if (captured.length === 0) return undefined
  if (captured.length === 1) return captured[0]!.span

  const meaningful = captured.filter(g => !DELIMITER_ONLY_GROUP.test(g.text))
  if (meaningful.length > 0) {
    return meaningful[meaningful.length - 1]!.span
  }
  return captured[0]!.span
}

export interface RedactionResult {
  text: string
  redactedCount: number
  foundSecrets: { type: string; count: number }[]
}

export class SecretRedactor {
  private patterns: SecretPattern[]

  constructor(customPatterns: SecretPattern[] = []) {
    this.patterns = [...DEFAULT_SECRET_PATTERNS, ...customPatterns]
  }

  redact(input: string): RedactionResult {
    let text = input
    let totalRedacted = 0
    const foundSecrets: { type: string; count: number }[] = []

    for (const rule of this.patterns) {
      const flags = `${rule.pattern.flags.replace(/[gd]/g, '')}gd`
      const regex = new RegExp(rule.pattern.source, flags)
      let matchCount = 0
      let out = ''
      let lastIndex = 0

      for (const m of text.matchAll(regex)) {
        const matchIndex = m.index ?? 0
        const fullMatch = m[0]
        matchCount++
        totalRedacted++

        const groupSpan = selectRedactionSpan(m)

        out += text.slice(lastIndex, matchIndex)
        if (groupSpan) {
          const [start, end] = groupSpan
          out += `${text.slice(matchIndex, start)}[REDACTED_${rule.name}]${text.slice(end, matchIndex + fullMatch.length)}`
        } else {
          out += `[REDACTED_${rule.name}]`
        }
        lastIndex = matchIndex + fullMatch.length
      }

      if (matchCount > 0) {
        text = out + text.slice(lastIndex)
        foundSecrets.push({ type: rule.name, count: matchCount })
      }
    }

    return {
      text,
      redactedCount: totalRedacted,
      foundSecrets
    }
  }

  containsSecrets(input: string): boolean {
    for (const rule of this.patterns) {
      const regex = new RegExp(rule.pattern.source, rule.pattern.flags.replace(/g/g, ''))
      if (regex.test(input)) {
        return true
      }
    }
    return false
  }
}

export function maskSecret(value: string, visibleChars = 4): string {
  const visible = Number.isFinite(visibleChars) ? Math.max(0, Math.floor(visibleChars)) : 0
  if (visible === 0 || value.length <= visible * 2) return '*'.repeat(value.length)
  const start = value.slice(0, visible)
  const end = value.slice(-visible)
  return `${start}${'*'.repeat(Math.min(8, value.length - visible * 2))}${end}`
}

