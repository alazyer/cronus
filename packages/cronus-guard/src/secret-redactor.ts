export interface SecretPattern {
  name: string
  pattern: RegExp
}

const PRIVATE_KEY_LABEL = String.raw`(?:RSA |EC |OPENSSH |DSA |ENCRYPTED |PGP )?PRIVATE KEY(?: BLOCK)?`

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
      String.raw`-----BEGIN ${PRIVATE_KEY_LABEL}-----[\s\S]*?-----END ${PRIVATE_KEY_LABEL}-----`,
      'g'
    )
  },
  {
    name: 'BEARER_TOKEN',
    pattern: /\bAuthorization\s*:\s*Bearer\s+([A-Za-z0-9._~+/=-]{16,})/gi
  },
  {
    name: 'GENERIC_PASSWORD',
    pattern: /\b(?:password|passwd|pwd|secret|secret_key|client_secret|api_key|api-key|apikey|access_token|auth_token|token)\b\s*[:=]\s*(["'])(?!\[REDACTED_[A-Z0-9_]+\]\1)((?:(?!\1)[^\r\n]){4,})\1/gi
  }
]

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

        let groupSpan: [number, number] | undefined
        if (m.indices) {
          for (let i = m.indices.length - 1; i >= 1; i--) {
            if (m.indices[i] !== undefined) {
              groupSpan = m.indices[i]
              break
            }
          }
        }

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
  if (value.length <= visibleChars * 2) return '*'.repeat(value.length)
  const start = value.slice(0, visibleChars)
  const end = value.slice(-visibleChars)
  return `${start}${'*'.repeat(Math.min(8, value.length - visibleChars * 2))}${end}`
}

