import { describe, it, expect } from 'vitest'
import { Context } from 'cordis'
import {
  CronusGuardService,
  SecretRedactor,
  maskSecret,
  PathProtector,
  ProtectedPathViolationError,
  isSystemOrHiddenPath,
  CommandGate,
  DestructiveCommandError,
  isGitCommand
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

  it('redacts value rather than key when password value matches key name, handles inner quotes, and stays idempotent', () => {
    const same = redactor.redact('password="password"')
    expect(same.text).toBe('password="[REDACTED_GENERIC_PASSWORD]"')
    expect(redactor.containsSecrets(same.text)).toBe(false)
    expect(redactor.redact(same.text).redactedCount).toBe(0)

    const innerQuote = redactor.redact(`password="p@ss'w0rd123"`)
    expect(innerQuote.text).toBe('password="[REDACTED_GENERIC_PASSWORD]"')
    expect(redactor.containsSecrets(innerQuote.text)).toBe(false)

    // Specific token inside a generic key must be redacted once without cascading double-count
    const nested = redactor.redact('token="sk-proj-1234567890abcdefghijklmnop"')
    expect(nested.text).toBe('token="[REDACTED_OPENAI_API_KEY]"')
    expect(nested.redactedCount).toBe(1)
    expect(redactor.containsSecrets(nested.text)).toBe(false)
  })

  it('supports custom patterns with named groups, suffixes, and omitted /g flag', () => {
    const custom = new SecretRedactor([
      { name: 'CUSTOM_SECRET', pattern: /my_key="(?<val>[^"]+)" \/\/ default: \1/i },
      { name: 'NO_G_TOKEN', pattern: /\bMYTOK_[A-Z0-9]{6}\b/ }
    ])
    const res = custom.redact('my_key="abcd" // default: abcd and MYTOK_111111 + MYTOK_222222')
    expect(res.text).toBe('my_key="[REDACTED_CUSTOM_SECRET]" // default: abcd and [REDACTED_NO_G_TOKEN] + [REDACTED_NO_G_TOKEN]')
    expect(res.redactedCount).toBe(3)
    expect(maskSecret('abcdefghijkl')).toBe('abcd****ijkl')
    expect(maskSecret('short')).toBe('*****')
  })

  it('redacts fine-grained GitHub PATs, AWS ASIA keys, Slack tokens, Bearer headers, and encrypted/PGP PEM blocks', () => {
    const raw = [
      'github_pat_11ABCDEFG0123456789_abcdefghijklmnop',
      'ASIAIOSFODNN7EXAMPLE',
      'xoxb-1234567890-abcdef123456',
      'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
      'client_secret="top-secret-client-val"',
      '-----BEGIN ENCRYPTED PRIVATE KEY-----\nMIIFHDBOBgkqhkiG9w0BBQ0w...\n-----END ENCRYPTED PRIVATE KEY-----',
      '-----BEGIN PGP PRIVATE KEY BLOCK-----\nlQOYBG...\n-----END PGP PRIVATE KEY BLOCK-----'
    ].join('\n')
    const res = redactor.redact(raw)
    expect(res.text).toContain('[REDACTED_GITHUB_TOKEN]')
    expect(res.text).toContain('[REDACTED_AWS_ACCESS_KEY]')
    expect(res.text).toContain('[REDACTED_SLACK_TOKEN]')
    expect(res.text).toContain('Authorization: Bearer [REDACTED_BEARER_TOKEN]')
    expect(res.text).toContain('client_secret="[REDACTED_GENERIC_PASSWORD]"')
    expect(res.text).toContain('[REDACTED_PRIVATE_KEY_BLOCK]')
    expect(res.text).not.toContain('github_pat_')
    expect(res.text).not.toContain('ASIAIOSFODNN7EXAMPLE')
    expect(res.text).not.toContain('xoxb-')
    expect(res.text).not.toContain('eyJhbGciOi')
    expect(res.text).not.toContain('top-secret-client-val')
    expect(res.redactedCount).toBe(7)
    expect(redactor.containsSecrets(res.text)).toBe(false)
  })
})

describe('PathProtector', () => {
  const protector = new PathProtector()

  it('identifies protected .env, keys, .npmrc, and allows safe template/source files', () => {
    for (const p of [
      '.env', '.env.local', 'apps/web/.env.production', '.env.example.local',
      '.npmrc', 'certs/server.key', 'secrets/id_rsa',
      '.ENV', '.Env.Local', '.NPMRC', '.NETRC', 'ID_ED25519',
      '.env/', '.env/.', '.env.', ' .env ', '.env/secret', '.ssh/id_rsa/foo',
      'apps/web/.env.local///', 'a/b/../.env', 'C:\\app\\.ENV\\', 'C:.env', 'C:id_rsa',
      '.pypirc', '.pgpass', '.aws/credentials', 'home/.docker/config.json', '.kube/config',
      'src/safe.ts\0.txt'
    ]) {
      expect(protector.isProtected(p), p).toBe(true)
    }
    for (const safe of [
      'src/environment.ts', 'package.json', 'src/config.json', 'a/.env/..',
      '.env.example', '.env.sample', '.env.template',
      'src/service_account/package.json', 'src/service_account_module/tsconfig.json'
    ]) {
      expect(protector.isProtected(safe), safe).toBe(false)
    }
    expect(isSystemOrHiddenPath('./src/index.ts')).toBe(false)
    expect(isSystemOrHiddenPath('.git/config')).toBe(true)
    expect(isSystemOrHiddenPath('NODE_MODULES/pkg/index.js')).toBe(true)
  })

  it('throws on assertAllowed with protected path', () => {
    expect(() => protector.assertAllowed('.env.production')).toThrow(ProtectedPathViolationError)
    expect(() => protector.assertAllowed('src/index.ts')).not.toThrow()
  })
})

describe('CommandGate', () => {
  const gate = new CommandGate()

  it('blocks flag-order, subshell, quoted-flag, traversal, and git-global-option bypasses while allowing safe commands', () => {
    for (const dangerous of [
      'rm -rf /', 'rm -rf /etc', 'rm -rf ..',
      'rm -r -f /', 'rm -f -r /', 'rm --recursive --force /etc/',
      'rm -rf /*', 'rm -rf //', 'rm -rf /.', 'rm -rf /..', 'rm -rf ../foo', 'rm -rf ./..',
      'rm -rf ~', 'rm -rf ~/', 'rm -rf "$HOME"', 'rm -rf /Users', 'rm -rf -- /',
      'rm / -rf', 'rm / -rf; echo ok', '(rm -rf /)', '$(rm -rf /)', 'rm -rf />/dev/null', 'rm "-rf" /',
      'git reset --hard HEAD~1', 'git -C /tmp/repo reset --hard', 'git -C/tmp/repo reset --hard',
      'git -p reset --hard', 'git reset HEAD~1 --hard', '(git reset --hard)', 'git reset "--hard"',
      'git push --force origin main', 'git push -f origin main', 'git push origin main --force',
      'git push origin main -f', 'git push --force-with-lease origin main', 'git push origin +main',
      'git push origin "+main"', 'git -C "my repo" push -f origin main',
      'git clean -d -f', 'git -c core.autocrlf=false clean --force', '(git clean -fd)', 'git clean "-fd"',
      'chmod 777 -R /', 'chmod -R 0777 /etc', 'chmod -R 00777 /', 'chmod -R a+rwx /',
      'chmod -R ugo=rwx /', 'chmod -R +rwx /root', 'chmod -R 777 $HOME', 'chmod / -R 777; echo ok',
      'dd of=/dev/sda bs=1M', 'mkfs.ext4 /dev/sdb', 'wipefs -a /dev/sda',
      'mysql -e "DROP TABLE users;"', 'psql -c "DROP DATABASE production;"',
      'echo ok && git push origin main --force'
    ]) {
      expect(gate.check(dangerous).allowed, dangerous).toBe(false)
    }
    for (const safe of [
      'rm -rf ./dist', 'rm -rf /tmp/cronus-auto-grow', 'rm -rf /var/folders/kn/temp-dir',
      'rm -rf /Users/dev/project/dist', 'rm ./tmp.txt && ls /',
      'git status', 'git status && echo "--force"', 'git commit -m "document reset --hard"',
      'git push -u origin feat/a+b', 'git clean -nd',
      'dd if=./in.bin of=./out.bin', 'dd if=/dev/zero of=/dev/null bs=1M count=1',
      'chmod 755 ./bin/cli.js'
    ]) {
      expect(gate.check(safe).allowed, safe).toBe(true)
    }
    expect(isGitCommand('git status')).toBe(true)
    expect(isGitCommand('rtk git log')).toBe(true)
    expect(isGitCommand('rtk proxy git diff')).toBe(true)
    expect(isGitCommand('echo git')).toBe(false)
  })

  it('does not suffer catastrophic ReDoS on repeated git global options', () => {
    const start = Date.now()
    expect(gate.check(`git ${'--git-dir=a '.repeat(40)}status`).allowed).toBe(true)
    expect(gate.check(`git ${'--git-dir a '.repeat(40)}status`).allowed).toBe(true)
    expect(gate.check(`git ${'-C "a" '.repeat(40)}status`).allowed).toBe(true)
    expect(Date.now() - start).toBeLessThan(100)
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
    expect(ctx.guard.filterFiles(['src/a.ts', '.ENV', '.env.example'])).toEqual({
      allowed: ['src/a.ts', '.env.example'],
      blocked: ['.ENV']
    })
    expect(ctx.guard.summarizeAudit(safeTurn)).toContain('SAFE')
    expect(ctx.guard.summarizeAudit(dangerousTurn)).toContain('BLOCKED')
  })
})
