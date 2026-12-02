export interface SecretPattern {
  name: string
  pattern: RegExp
}

export const DEFAULT_SECRET_PATTERNS: SecretPattern[] = [
  {
    name: 'GITHUB_TOKEN',
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{36,255}\b/g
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
    pattern: /\bAKIA[0-9A-Z]{16}\b/g
  },
  {
    name: 'PRIVATE_KEY_BLOCK',
    pattern: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/g
  },
  {
    name: 'GENERIC_PASSWORD',
    pattern: /\b(?:password|passwd|pwd|secret|api_key|apikey|token)\b\s*[:=]\s*["']([^"'\r\n]{4,})["']/gi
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
      const regex = new RegExp(rule.pattern.source, rule.pattern.flags)
      let matchCount = 0

      text = text.replace(regex, (...args: (string | number)[]) => {
        matchCount++
        totalRedacted++
        const match = args[0] as string
        // The last two items in args are offset (number) and full input string (string)
        const groups = args.slice(1, -2).filter((g): g is string => typeof g === 'string')
        if (groups.length > 0 && groups[0] !== undefined) {
          return match.replace(groups[0], `[REDACTED_${rule.name}]`)
        }
        return `[REDACTED_${rule.name}]`
      })

      if (matchCount > 0) {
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
      const regex = new RegExp(rule.pattern.source, rule.pattern.flags)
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

