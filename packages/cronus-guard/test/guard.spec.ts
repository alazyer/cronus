import { describe, it, expect } from 'vitest'
import { Context } from 'cordis'
import {
  CronusGuardService,
  SecretRedactor,
  PathProtector,
  ProtectedPathViolationError,
  CommandGate,
  DestructiveCommandError
} from '../src/index.js'

describe('SecretRedactor', () => {
  const redactor = new SecretRedactor()

  it('redacts GitHub personal access tokens', () => {
    const raw = 'Authorization: token ghp_1234567890abcdefghijklmnopqrstuvwxyzAB'
    const res = redactor.redact(raw)
    expect(res.text).toContain('[REDACTED_GITHUB_TOKEN]')
    expect(res.text).not.toContain('ghp_1234')
    expect(res.redactedCount).toBe(1)
  })

  it('redacts OpenAI and DeepSeek API keys', () => {
    const raw = 'keys: sk-proj-1234567890abcdefghijklmnop and ds-1234567890abcdef12345678'
    const res = redactor.redact(raw)
    expect(res.text).toContain('[REDACTED_OPENAI_API_KEY]')
    expect(res.text).toContain('[REDACTED_DEEPSEEK_API_KEY]')
    expect(res.redactedCount).toBe(2)
  })

  it('redacts private key blocks', () => {
    const raw = 'Cert: -----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA...\n-----END RSA PRIVATE KEY-----'
    const res = redactor.redact(raw)
    expect(res.text).toContain('[REDACTED_PRIVATE_KEY_BLOCK]')
    expect(res.text).not.toContain('MIIEow')
  })

  it('redacts generic inline passwords', () => {
    const raw = 'db_config: password="my-super-secret-password-123"'
    const res = redactor.redact(raw)
    expect(res.text).toContain('[REDACTED_GENERIC_PASSWORD]')
    expect(res.text).not.toContain('my-super-secret-password-123')
  })
})

describe('PathProtector', () => {
  const protector = new PathProtector()

  it('identifies protected .env files', () => {
    expect(protector.isProtected('.env')).toBe(true)
    expect(protector.isProtected('.env.local')).toBe(true)
    expect(protector.isProtected('apps/web/.env.production')).toBe(true)
    expect(protector.isProtected('src/environment.ts')).toBe(false)
  })

  it('identifies protected keys and .npmrc', () => {
    expect(protector.isProtected('.npmrc')).toBe(true)
    expect(protector.isProtected('certs/server.key')).toBe(true)
    expect(protector.isProtected('secrets/id_rsa')).toBe(true)
    expect(protector.isProtected('package.json')).toBe(false)
  })

  it('throws on assertAllowed with protected path', () => {
    expect(() => protector.assertAllowed('.env.production')).toThrow(ProtectedPathViolationError)
    expect(() => protector.assertAllowed('src/index.ts')).not.toThrow()
  })
})

describe('CommandGate', () => {
  const gate = new CommandGate()

  it('blocks rm -rf root and parent paths', () => {
    expect(gate.check('rm -rf /').allowed).toBe(false)
    expect(gate.check('rm -rf /etc').allowed).toBe(false)
    expect(gate.check('rm -rf ..').allowed).toBe(false)
    expect(gate.check('rm -rf ./dist').allowed).toBe(true)
  })

  it('blocks git reset --hard and force push', () => {
    expect(gate.check('git reset --hard HEAD~1').allowed).toBe(false)
    expect(gate.check('git push --force origin main').allowed).toBe(false)
    expect(gate.check('git push -f origin main').allowed).toBe(false)
    expect(gate.check('git status').allowed).toBe(true)
  })

  it('blocks raw SQL drop statements', () => {
    expect(gate.check('mysql -e "DROP TABLE users;"').allowed).toBe(false)
    expect(gate.check('psql -c "DROP DATABASE production;"').allowed).toBe(false)
  })

  it('throws on assertSafe for dangerous commands', () => {
    expect(() => gate.assertSafe('git reset --hard')).toThrow(DestructiveCommandError)
    expect(() => gate.assertSafe('pnpm test')).not.toThrow()
  })
})

describe('CronusGuardService in Cordis Context', () => {
  it('registers and provides guard service through Cordis', async () => {
    const ctx = new Context()
    await ctx.plugin(CronusGuardService)

    expect(ctx.guard).toBeDefined()

    // Test turn audit with safe turn
    const safeTurn = ctx.guard.auditTurn({
      command: 'pnpm test',
      paths: ['src/app.ts', 'src/utils.ts'],
      content: 'function hello() { return 42; }'
    })
    expect(safeTurn.safe).toBe(true)
    expect(safeTurn.issues).toHaveLength(0)

    // Test turn audit with dangerous command and secret
    const dangerousTurn = ctx.guard.auditTurn({
      command: 'git reset --hard',
      paths: ['.env.local'],
      content: 'Export sk-proj-1234567890abcdefghijklmnop'
    })
    expect(dangerousTurn.safe).toBe(false)
    expect(dangerousTurn.issues.length).toBeGreaterThanOrEqual(3)
    expect(dangerousTurn.sanitizedContent).toContain('[REDACTED_OPENAI_API_KEY]')
  })
})
