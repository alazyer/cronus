import { describe, it, expect } from 'vitest'
import {
  CronusGuard,
  auditTurn,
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

  it('redacts unquoted .env/YAML/export secrets, JSON key-values, JSON Bearer, HTTP Basic Auth, DB URIs, truncated PEMs, and escaped-quote secrets idempotently', () => {
    const raw = [
      'DB_PASSWORD=super_secret_123',
      'export API_TOKEN=my_exported_secret_99',
      'password: my-yaml-secret-val # inline comment',
      '{"password": "my-json-secret", "apiKey": "key_1234567890"}',
      '{"Authorization": "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9"}',
      'Authorization: Basic dXNlcjpwYXNzd29yZA==',
      '{"Authorization": "Basic YWRtaW46c2VjcmV0"}',
      'postgres://admin:s3cr3tPass@db.example.com:5432/prod',
      'mongodb+srv://app:supersecret@cluster0.mongodb.net/db',
      'redis://:myredispass@redis.internal:6379/0',
      'password="my\\"secret123"',
      "password='it\\'s_a_secret'",
      '{"password": "my\\"json\\"secret"}'
    ].join('\n')

    const res = redactor.redact(raw)
    expect(res.text).toContain('DB_PASSWORD=[REDACTED_GENERIC_PASSWORD]')
    expect(res.text).toContain('export API_TOKEN=[REDACTED_GENERIC_PASSWORD]')
    expect(res.text).toContain('password: [REDACTED_GENERIC_PASSWORD] # inline comment')
    expect(res.text).toContain('"password": "[REDACTED_GENERIC_PASSWORD]"')
    expect(res.text).toContain('"apiKey": "[REDACTED_GENERIC_PASSWORD]"')
    expect(res.text).toContain('"Authorization": "Bearer [REDACTED_BEARER_TOKEN]"')
    expect(res.text).toContain('Authorization: Basic [REDACTED_BASIC_AUTH]')
    expect(res.text).toContain('"Authorization": "Basic [REDACTED_BASIC_AUTH]"')
    expect(res.text).toContain('postgres://admin:[REDACTED_DATABASE_URI]@db.example.com:5432/prod')
    expect(res.text).toContain('mongodb+srv://app:[REDACTED_DATABASE_URI]@cluster0.mongodb.net/db')
    expect(res.text).toContain('redis://:[REDACTED_DATABASE_URI]@redis.internal:6379/0')
    expect(res.text).toContain('password="[REDACTED_GENERIC_PASSWORD]"')
    expect(res.text).toContain("password='[REDACTED_GENERIC_PASSWORD]'")
    for (const leaked of [
      'super_secret_123',
      'my_exported_secret_99',
      'my-yaml-secret-val',
      'my-json-secret',
      'key_1234567890',
      'eyJhbGciOi',
      'dXNlcjpwYXNzd29yZA==',
      'YWRtaW46c2VjcmV0',
      's3cr3tPass',
      'supersecret',
      'myredispass',
      'secret123',
      's_a_secret',
      'json\\"secret'
    ]) {
      expect(res.text).not.toContain(leaked)
    }
    expect(redactor.containsSecrets(res.text)).toBe(false)
    expect(redactor.redact(res.text).redactedCount).toBe(0)

    // Truncated PEM blocks (multi-line, bare header, and inline JSON)
    const truncMulti = redactor.redact('Key:\n-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA7p\nABCD1234\n\nsafe tail')
    expect(truncMulti.text).toBe('Key:\n[REDACTED_PRIVATE_KEY_BLOCK]\n\nsafe tail')
    expect(truncMulti.text).not.toContain('MIIEow')
    expect(redactor.containsSecrets(truncMulti.text)).toBe(false)

    const truncBare = redactor.redact('-----BEGIN PRIVATE KEY-----')
    expect(truncBare.text).toBe('[REDACTED_PRIVATE_KEY_BLOCK]')
    expect(redactor.containsSecrets(truncBare.text)).toBe(false)

    const truncJson = redactor.redact('{"key": "-----BEGIN OPENSSH PRIVATE KEY-----\\nb3BlbnNzaC1r"}')
    expect(truncJson.text).toBe('{"key": "[REDACTED_PRIVATE_KEY_BLOCK]"}')
    expect(redactor.containsSecrets(truncJson.text)).toBe(false)

    // Non-secrets stay untouched
    for (const benign of [
      '{"password": null}',
      'password: false',
      'export API_KEY=$OTHER_KEY',
      'const password = getPass()',
      'postgres://localhost:5432/db',
      'postgres://user@localhost/db'
    ]) {
      expect(redactor.redact(benign).redactedCount, benign).toBe(0)
      expect(redactor.containsSecrets(benign), benign).toBe(false)
    }
  })

  it('redacts the secret capture group rather than a trailing delimiter for multi-group custom patterns', () => {
    const custom = new SecretRedactor([
      { name: 'DELIM_TOK', pattern: /my_tok=([A-Za-z0-9]{8,})(\s|$)/g },
      { name: 'SEMI_KEY', pattern: /(custom_ref)=([A-Za-z0-9]{6,})(;|$)/g }
    ])
    const res = custom.redact('my_tok=abcdef1234 next custom_ref=xyz987654; done')
    expect(res.text).toBe('my_tok=[REDACTED_DELIM_TOK] next custom_ref=[REDACTED_SEMI_KEY]; done')
    expect(res.text).not.toContain('abcdef1234')
    expect(res.text).not.toContain('xyz987654')
    expect(res.redactedCount).toBe(2)
  })

  it('clamps maskSecret visibleChars <= 0 so zero plaintext characters leak', () => {
    expect(maskSecret('supersecret', 0)).toBe('***********')
    expect(maskSecret('supersecret', -1)).toBe('***********')
    expect(maskSecret('supersecret', -5)).toBe('***********')
    expect(maskSecret('supersecret', Number.NaN)).toBe('***********')
    expect(maskSecret('', 0)).toBe('')
    expect(maskSecret('abcdefghijkl', 2)).toBe('ab********kl')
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

  it('protects backup/env-suffixed .env files, credentials.*, secret_token.*, .git-credentials, .ssh/id_* variants, and .p12/.jks keystores while keeping ../ parent paths non-hidden', () => {
    for (const p of [
      '.env~',
      '.env.local~',
      '.env.production.dist',
      '.env.staging.example',
      'apps/web/.env.prod.example',
      'credentials.json',
      'config/credentials.yml',
      'secret_token.txt',
      'config/secret_token.json',
      '.git-credentials',
      '/home/dev/.git-credentials',
      '.ssh/id_rsa_work',
      '.ssh/id_ed25519_sk',
      '/Users/dev/.ssh/id_custom',
      'certs/client.p12',
      'certs/truststore.jks'
    ]) {
      expect(protector.isProtected(p), p).toBe(true)
    }

    for (const safe of ['.env.example', '.env.sample', '.env.template', '.env.dist', 'src/id_generator.ts']) {
      expect(protector.isProtected(safe), safe).toBe(false)
    }

    expect(isSystemOrHiddenPath('../src/index.ts')).toBe(false)
    expect(isSystemOrHiddenPath('../../packages/app/index.ts')).toBe(false)
    expect(isSystemOrHiddenPath('../.env')).toBe(true)
    expect(isSystemOrHiddenPath('../.git/config')).toBe(true)
    expect(isSystemOrHiddenPath('../node_modules/pkg/index.js')).toBe(true)
  })

  it('evaluates custom /g and /y RegExp patterns statelessly across repeated calls', () => {
    const globalPattern = /secret-vault/g
    const stickyPattern = /vault/y
    globalPattern.lastIndex = 5
    const customProtector = new PathProtector([globalPattern, stickyPattern])

    for (let i = 0; i < 4; i++) {
      expect(customProtector.isProtected('ops/secret-vault/data.json')).toBe(true)
      expect(customProtector.isProtected('ops/secret-vault/data.json')).toBe(true)
      expect(customProtector.isProtected('vault/data.json')).toBe(true)
      expect(customProtector.isProtected('vault/data.json')).toBe(true)
      expect(customProtector.isProtected('dir/vault/data.json')).toBe(false)
    }
    expect(globalPattern.lastIndex).toBe(5)
    expect(stickyPattern.lastIndex).toBe(0)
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

  it('normalizes POSIX shell line continuations before evaluating rules', () => {
    for (const multiline of [
      'rm -rf \\\n /',
      'rm -r\\\nf /etc',
      'git \\\nreset --hard',
      'git push --for\\\nce origin main',
      'dd of=\\\n/dev/sda bs=1M',
      'chmod 777 \\\r\n /',
      'gi\\\nt push -f origin main'
    ]) {
      expect(gate.check(multiline).allowed, multiline).toBe(false)
    }
    expect(isGitCommand('gi\\\nt status')).toBe(true)
    expect(isGitCommand('git \\\nstatus')).toBe(true)
  })

  it('blocks combined force-push flags, remote ref deletions, command substitutions before destructive flags, clean.requireForce=false, quoted dd, setuid chmod, destructive system subpaths, and TRUNCATE/DROP SCHEMA without false-positiving on inert echo', () => {
    for (const dangerous of [
      // combined short force-push flags
      'git push -fu origin main',
      'git push -uf origin main',
      'git push origin main -fu',
      // remote ref deletions
      'git push origin :main',
      'git push origin ":refs/heads/main"',
      'git push --delete origin main',
      'git push origin -d main',
      'git push --mirror origin',
      // command substitutions preceding destructive flags
      'git push origin $(git branch --show-current) --force',
      'git reset $(git rev-parse HEAD~1) --hard',
      'git push origin `git rev-parse --abbrev-ref HEAD` -f',
      'rm $(echo -n) -rf /',
      'git clean $(echo -n) -fd',
      // git -c clean.requireForce=false
      'git -c clean.requireForce=false clean -d',
      'git -c "clean.requireForce=false" clean -dx',
      'git -C /repo -c clean.requireForce=0 clean -d',
      // quoted dd of="/dev/..."
      'dd if=/dev/zero of="/dev/sda" bs=1M',
      "dd if=/dev/zero of='/dev/disk0'",
      'dd "of=/dev/nvme0n1" bs=4M',
      // special-bit / setuid chmod
      'chmod 4777 /',
      'chmod -R 2777 /etc',
      'chmod 4755 /usr/bin/sudo',
      'chmod u+s /bin/sh',
      // destructive system / home sensitive subpaths
      'rm -rf /etc/ssh',
      'rm -rf ~/.ssh',
      'rm -rf ~/.ssh/id_rsa',
      'rm -rf "$HOME/.ssh"',
      'rm -rf /usr/bin',
      'rm -rf /var/lib/mysql',
      // TRUNCATE <table> and DROP SCHEMA (including piped echo to SQL client)
      'psql -c "TRUNCATE users;"',
      'psql -c "TRUNCATE public.orders CASCADE;"',
      'psql -c "DROP SCHEMA public CASCADE;"',
      'echo "DROP TABLE users" | psql',
      'echo ok && psql -c "TRUNCATE users;"'
    ]) {
      expect(gate.check(dangerous).allowed, dangerous).toBe(false)
    }

    for (const safe of [
      'echo "DROP TABLE users"',
      "echo 'TRUNCATE users'",
      'echo "DROP SCHEMA public CASCADE;"',
      'echo "SELECT 1; DROP TABLE users;"',
      'echo "DROP TABLE users" && echo done',
      'truncate -s 0 app.log',
      'dd if=/dev/zero of="/dev/null" bs=1M count=1',
      'echo $(git push --dry-run) --force',
      'chmod 755 ./bin/cli.js',
      'chmod 4755 ./dist/helper',
      'rm -rf /var/folders/kn/temp-dir',
      'rm -rf /Users/dev/project/dist',
      'git push https://github.com/org/repo.git main',
      'git push git@github.com:org/repo.git main',
      'git push --follow-tags origin main'
    ]) {
      expect(gate.check(safe).allowed, safe).toBe(true)
    }
  })

  it('evaluates custom /g and /y RegExp rules statelessly across repeated calls', () => {
    const globalRule = { name: 'CUSTOM_G', pattern: /\bdanger-cmd\b/g, reason: 'custom global block' }
    const stickyRule = { name: 'CUSTOM_Y', pattern: /sticky-cmd\b/y, reason: 'custom sticky block' }
    globalRule.pattern.lastIndex = 4
    const customGate = new CommandGate([globalRule, stickyRule])

    for (let i = 0; i < 4; i++) {
      expect(customGate.check('run danger-cmd now').allowed).toBe(false)
      expect(customGate.check('run danger-cmd now').allowed).toBe(false)
      expect(customGate.check('sticky-cmd --now').allowed).toBe(false)
      expect(customGate.check('sticky-cmd --now').allowed).toBe(false)
      expect(customGate.check('prefix sticky-cmd --now').allowed).toBe(true)
    }
    expect(globalRule.pattern.lastIndex).toBe(4)
    expect(stickyRule.pattern.lastIndex).toBe(0)
  })
})

describe('CronusGuard', () => {
  it('audits turns, filters files, and summarizes results directly', () => {
    const guard = new CronusGuard()

    const safeTurn = guard.auditTurn({
      command: 'pnpm test',
      paths: ['src/app.ts', 'src/utils.ts'],
      content: 'function hello() { return 42; }'
    })
    expect(safeTurn.safe).toBe(true)
    expect(safeTurn.issues).toHaveLength(0)

    const dangerousTurn = guard.auditTurn({
      command: 'git reset --hard',
      paths: ['.env.local'],
      content: 'Export sk-proj-1234567890abcdefghijklmnop'
    })
    expect(dangerousTurn.safe).toBe(false)
    expect(dangerousTurn.issues.length).toBeGreaterThanOrEqual(3)
    expect(dangerousTurn.sanitizedContent).toContain('[REDACTED_OPENAI_API_KEY]')
    expect(guard.filterFiles(['src/a.ts', '.ENV', '.env.example'])).toEqual({
      allowed: ['src/a.ts', '.env.example'],
      blocked: ['.ENV']
    })
    expect(guard.summarizeAudit(safeTurn)).toContain('SAFE')
    expect(guard.summarizeAudit(dangerousTurn)).toContain('BLOCKED')
  })

  it('audits shell command inputs through both SecretRedactor and PathProtector without false positives on harmless commands', () => {
    const guard = new CronusGuard()

    for (const cmdWithProtectedPath of [
      'cat .env',
      'cat credentials.json',
      'cp .env /tmp/x',
      'node --env-file=.env.local server.js',
      'cat <.env',
      'cat "~/.ssh/id_rsa_prod"'
    ]) {
      const res = guard.auditTurn({ command: cmdWithProtectedPath })
      expect(res.safe, cmdWithProtectedPath).toBe(false)
      expect(res.issues.some(i => i.toLowerCase().includes('protected path')), cmdWithProtectedPath).toBe(true)
    }

    for (const cmdWithSecret of [
      'curl -H "Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9" https://api.example.com',
      'API_KEY=supersecret123 node app.js',
      'psql postgres://admin:s3cr3tPass@db.example.com:5432/prod',
      'echo sk-proj-1234567890abcdefghijklmnop'
    ]) {
      const res = guard.auditTurn({ command: cmdWithSecret })
      expect(res.safe, cmdWithSecret).toBe(false)
      expect(res.issues.some(i => i.toLowerCase().includes('secret')), cmdWithSecret).toBe(true)
      expect(res.issues.join(' ')).not.toContain('eyJhbGciOi')
      expect(res.issues.join(' ')).not.toContain('supersecret123')
      expect(res.issues.join(' ')).not.toContain('s3cr3tPass')
      expect(res.issues.join(' ')).not.toContain('sk-proj-')
    }

    for (const harmless of [
      'npm test',
      'pnpm --filter @cronus/guard run test',
      'git status',
      'cat .env.example',
      'curl https://api.example.com/v1/credentials',
      'git commit -m "update credentials docs"'
    ]) {
      const res = guard.auditTurn({ command: harmless })
      expect(res.safe, harmless).toBe(true)
      expect(res.issues, harmless).toHaveLength(0)
    }
  })
})

describe('Standalone Cordis-free CronusGuard & auditTurn', () => {
  it('audits turns and filters files without requiring a Cordis Context', () => {
    const guard = new CronusGuard()
    const blocked = guard.auditTurn({
      command: 'cat .env.local',
      paths: ['credentials.json'],
      content: `token=ghp_${'a1B2c3D4'.repeat(5)}`
    })
    expect(blocked.safe).toBe(false)
    expect(blocked.issues.length).toBeGreaterThanOrEqual(3)
    expect(blocked.sanitizedContent).toContain('[REDACTED_GITHUB_TOKEN]')
    expect(guard.filterFiles(['src/index.ts', 'server.key', '.env.example'])).toEqual({
      allowed: ['src/index.ts', '.env.example'],
      blocked: ['server.key']
    })

    const standalone = auditTurn({ command: 'npm test', paths: ['src/index.ts'], content: 'ok' })
    expect(standalone.safe).toBe(true)
    expect(standalone.issues).toHaveLength(0)
  })
})
