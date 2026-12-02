export class ProtectedPathViolationError extends Error {
  constructor(public readonly targetPath: string, public readonly rule: string) {
    super(`Access denied to protected file or path: "${targetPath}" (matched rule: "${rule}")`)
    this.name = 'ProtectedPathViolationError'
  }
}

export const DEFAULT_PROTECTED_PATH_PATTERNS = [
  /(?:^|[\\/])\.env(?:\.[a-zA-Z0-9_-]+)*$/,
  /(?:^|[\\/])\.npmrc$/,
  /(?:^|[\\/])\.netrc$/,
  /(?:^|[\\/])id_(?:rsa|ed25519|ecdsa)(?:\.pub)?$/,
  /(?:^|[\\/]).*\.(?:pem|key|pkcs12|pfx|keystore)$/i,
  /(?:^|[\\/])(?:credentials|secret_token|service_account.*\.json)$/i
]

export class PathProtector {
  private patterns: RegExp[]

  constructor(customPatterns: RegExp[] = []) {
    this.patterns = [...DEFAULT_PROTECTED_PATH_PATTERNS, ...customPatterns]
  }

  isProtected(path: string): boolean {
    const normalized = path.replace(/\\/g, '/')
    return this.patterns.some(pattern => pattern.test(normalized))
  }

  matchesPattern(path: string): RegExp | undefined {
    const normalized = path.replace(/\\/g, '/')
    return this.patterns.find(pattern => pattern.test(normalized))
  }

  assertAllowed(path: string): void {
    const normalized = path.replace(/\\/g, '/')
    for (const pattern of this.patterns) {
      if (pattern.test(normalized)) {
        throw new ProtectedPathViolationError(path, pattern.source)
      }
    }
  }
}

export function isSystemOrHiddenPath(targetPath: string): boolean {
  const normalized = targetPath.replace(/\\/g, '/')
  return normalized.split('/').some(segment => segment.startsWith('.') || segment === 'node_modules')
}

