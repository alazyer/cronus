import path from 'node:path'

export class ProtectedPathViolationError extends Error {
  constructor(public readonly targetPath: string, public readonly rule: string) {
    super(`Access denied to protected file or path: "${targetPath}" (matched rule: "${rule}")`)
    this.name = 'ProtectedPathViolationError'
  }
}

const NULL_BYTE_PATTERN = /\0/

export const DEFAULT_PROTECTED_PATH_PATTERNS = [
  /(?:^|\/)\.env(?!(?:\.(?:example|sample|template|dist))(?:$|\/))(?:[.~][^/]*)?(?:$|\/)/i,
  /(?:^|\/)\.(?:npmrc|netrc|pypirc|pgpass|git-credentials)(?:$|\/)/i,
  /(?:^|\/)(?:\.aws\/credentials|\.docker\/config\.json|\.kube\/config)(?:$|\/)/i,
  /(?:^|\/)(?:\.ssh\/id_[^/]+|id_(?:rsa|ed25519|ecdsa|dsa)(?:[_-][^/]+)?(?:\.pub)?)(?:$|\/)/i,
  /(?:^|\/)[^/]*\.(?:pem|key|pkcs12|p12|pfx|keystore|jks)(?:$|\/)/i,
  /(?:^|\/)(?:credentials(?:\.[^/]+)?|secret_token(?:\.[^/]+)?|service_account[^/]*\.json)(?:$|\/)/i
]

function normalizeGuardPath(targetPath: string): string {
  const cleaned = targetPath.trim().replace(/\\/g, '/').replace(/^[a-zA-Z]:(?![/])/, '$&/')
  const posix = path.posix.normalize(cleaned)
  return posix.length > 1 ? posix.replace(/\/+$/, '') : posix
}

function cloneStatelessRegExp(pattern: RegExp): RegExp {
  return new RegExp(pattern.source, pattern.flags.replace(/g/g, ''))
}

function testStatelessRegExp(pattern: RegExp, value: string): boolean {
  pattern.lastIndex = 0
  return pattern.test(value)
}

export class PathProtector {
  private patterns: Array<{ original: RegExp; matcher: RegExp }>

  constructor(customPatterns: RegExp[] = []) {
    this.patterns = [...DEFAULT_PROTECTED_PATH_PATTERNS, ...customPatterns].map(original => ({
      original,
      matcher: cloneStatelessRegExp(original)
    }))
  }

  isProtected(targetPath: string): boolean {
    return this.matchesPattern(targetPath) !== undefined
  }

  matchesPattern(targetPath: string): RegExp | undefined {
    if (NULL_BYTE_PATTERN.test(targetPath)) return NULL_BYTE_PATTERN
    const normalized = normalizeGuardPath(targetPath)
    return this.patterns.find(({ matcher }) => testStatelessRegExp(matcher, normalized))?.original
  }

  assertAllowed(targetPath: string): void {
    const matched = this.matchesPattern(targetPath)
    if (matched) {
      throw new ProtectedPathViolationError(targetPath, matched.source)
    }
  }
}

export function isSystemOrHiddenPath(targetPath: string): boolean {
  return normalizeGuardPath(targetPath)
    .split('/')
    .some(segment => (segment.startsWith('.') && segment !== '.' && segment !== '..') || segment.toLowerCase() === 'node_modules')
}

