import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { Context } from 'cordis'
import { execFileSync } from 'node:child_process'
import { SecretRedactor } from '@cronus/guard'
import fs from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import path from 'node:path'
import {
  CronusEvidenceService,
  GitDiffCollector,
  SignoffGenerator,
  SignoffOptions,
  hasSignoffFile,
  isSignoffReportClean,
  writeFileAtomically
} from '../src/index.js'

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, lstat: vi.fn(actual.lstat), open: vi.fn(actual.open) }
})

const gitFixtures: string[] = []
function gitFixture(): string {
  const cwd = fs.mkdtempSync(path.join(process.cwd(), '.test-git-snapshot-'))
  gitFixtures.push(cwd)
  execFileSync('git', ['init', '--quiet', '--initial-branch=fixture'], { cwd })
  return cwd
}
function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' })
}
function commit(cwd: string): void {
  git(cwd, 'add', '.')
  git(cwd, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'fixture')
}
afterEach(() => {
  vi.unstubAllEnvs()
  for (const cwd of gitFixtures.splice(0)) fs.rmSync(cwd, { recursive: true, force: true })
})

describe('Atomic evidence files', () => {
  it('supports exclusive publication, private modes and default replacement', () => {
    const dir = fs.mkdtempSync(path.join(process.cwd(), '.test-atomic-evidence-'))
    try {
      const filename = 'baseline.json'
      const target = writeFileAtomically(dir, filename, '{"first":true}', { replace: false, mode: 0o600 })
      expect(fs.statSync(target).mode & 0o077).toBe(0)
      expect(() => writeFileAtomically(dir, filename, '{"second":true}', { replace: false })).toThrow()
      expect(fs.readFileSync(target, 'utf8')).toBe('{"first":true}')
      expect(fs.readdirSync(dir)).toEqual([filename])
      writeFileAtomically(dir, filename, '{"second":true}')
      expect(fs.readFileSync(target, 'utf8')).toBe('{"second":true}')
      for (const name of ['../outside.json', '.hidden', 'nested/file.json']) {
        expect(() => writeFileAtomically(dir, name, 'unsafe')).toThrow('safe basename')
      }
      for (const invalidDir of ['', '   ', '\0']) {
        expect(() => writeFileAtomically(invalidDir, filename, 'unsafe')).toThrow('non-empty path')
      }
      expect(fs.readdirSync(dir)).toEqual([filename])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('never removes a temporary file owned by a colliding writer', () => {
    const dir = fs.mkdtempSync(path.join(process.cwd(), '.test-atomic-collision-'))
    let collision: string | undefined
    const open = fs.openSync
    const spy = vi.spyOn(fs, 'openSync').mockImplementation((...args: Parameters<typeof fs.openSync>) => {
      if (typeof args[0] === 'string' && args[0].endsWith('.tmp')) {
        collision = args[0]
        const fd = open(collision, 'wx')
        try { fs.writeFileSync(fd, 'Other writer') } finally { fs.closeSync(fd) }
      }
      return open(...args)
    })
    try {
      expect(() => writeFileAtomically(dir, 'baseline.json', '{}')).toThrow()
      spy.mockRestore()
      expect(collision).toBeDefined()
      expect(fs.readFileSync(collision!, 'utf8')).toBe('Other writer')
      expect(fs.existsSync(path.join(dir, 'baseline.json'))).toBe(false)
    } finally {
      spy.mockRestore()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('GitDiffCollector', () => {
  const collector = new GitDiffCollector()

  it('captures git snapshot from local repository', async () => {
    const cwd = gitFixture()
    fs.writeFileSync(path.join(cwd, 'initial.txt'), 'initial\n')
    commit(cwd)
    const snapshot = await collector.captureSnapshot(cwd)

    expect(snapshot).toBeDefined()
    expect(snapshot.branch).toBeTruthy()
    expect(snapshot.commitSha).toBeTruthy()
    expect(Array.isArray(snapshot.files)).toBe(true)
    expect(typeof snapshot.totalInsertions).toBe('number')
    expect(typeof snapshot.totalDeletions).toBe('number')
    expect(snapshot.files).toEqual([])
    expect(snapshot.rawDiff).toBe('')
  })

  it('captures staged, unstaged and individually listed untracked files on unborn HEAD', async () => {
    const cwd = gitFixture()
    fs.writeFileSync(path.join(cwd, 'staged.txt'), 'staged\n')
    git(cwd, 'add', 'staged.txt')
    fs.appendFileSync(path.join(cwd, 'staged.txt'), 'unstaged\n')
    fs.mkdirSync(path.join(cwd, 'nested folder'))
    const names = ['nested folder/space name.txt', 'nested folder/new\nline\tname.txt']
    for (const name of names) fs.writeFileSync(path.join(cwd, name), 'untracked\n')
    const snapshot = await collector.captureSnapshot(cwd)
    expect(snapshot.branch).toBe('fixture')
    expect(snapshot.commitSha).toBe('unknown')
    expect(snapshot.files.map(file => file.path)).toEqual(expect.arrayContaining(['staged.txt', ...names]))
    expect(snapshot.files.filter(file => file.status === 'untracked')).toHaveLength(2)
    expect(snapshot.files.find(file => file.path === 'staged.txt')?.status).toBe('added')
    expect(snapshot.rawDiff).toContain('+staged')
    expect(snapshot.rawDiff).toContain('+unstaged')
    expect(snapshot.rawDiff).toContain('+untracked')
  })

  it('captures normal staged/unstaged changes and supplied base refs with exact numstat paths', async () => {
    const cwd = gitFixture()
    const name = 'space\nand\ttab.txt'
    fs.writeFileSync(path.join(cwd, name), 'initial\n')
    fs.writeFileSync(path.join(cwd, 'deleted.txt'), 'delete\n')
    commit(cwd)
    const base = git(cwd, 'rev-parse', 'HEAD').trim()
    fs.appendFileSync(path.join(cwd, name), 'committed\n')
    commit(cwd)
    fs.appendFileSync(path.join(cwd, name), 'staged\n')
    git(cwd, 'add', '--', name)
    fs.appendFileSync(path.join(cwd, name), 'unstaged\n')
    fs.unlinkSync(path.join(cwd, 'deleted.txt'))
    const current = await collector.captureSnapshot(cwd)
    expect(current.files).toContainEqual({ path: name, status: 'modified', insertions: 2, deletions: 0 })
    expect(current.files).toContainEqual({ path: 'deleted.txt', status: 'deleted', insertions: 0, deletions: 1 })
    const compared = await collector.captureSnapshot(cwd, base)
    expect(compared.files.find(file => file.path === name)?.insertions).toBe(3)
    expect(compared.rawDiff).toContain('+committed')
  })

  it('includes recognized synthetic untracked tokens for downstream guard', async () => {
    const cwd = gitFixture()
    const marker = 'ghp_' + 'A'.repeat(36)
    fs.writeFileSync(path.join(cwd, 'source.txt'), `token=${marker}\n`)
    const snapshot = await collector.captureSnapshot(cwd)
    expect(snapshot.rawDiff).toContain(marker)
    expect(new SecretRedactor().containsSecrets(snapshot.rawDiff)).toBe(true)
  })

  it('scopes tracked and untracked paths to supplied cwd', async () => {
    const cwd = gitFixture()
    fs.mkdirSync(path.join(cwd, 'inside'))
    fs.writeFileSync(path.join(cwd, 'outside.txt'), 'before\n')
    fs.writeFileSync(path.join(cwd, 'inside', 'tracked.txt'), 'before\n')
    commit(cwd)
    fs.appendFileSync(path.join(cwd, 'outside.txt'), 'outside\n')
    fs.appendFileSync(path.join(cwd, 'inside', 'tracked.txt'), 'inside\n')
    fs.writeFileSync(path.join(cwd, 'untracked-outside.txt'), 'outside\n')
    fs.writeFileSync(path.join(cwd, 'inside', 'new.txt'), 'new\n')
    const snapshot = await collector.captureSnapshot(path.join(cwd, 'inside'))
    expect(snapshot.files.map(file => file.path).sort()).toEqual(['new.txt', 'tracked.txt'])
    expect(snapshot.rawDiff).not.toContain('outside')
  })

  it('surfaces missing Git, non-repository and invalid base errors without shell interpolation', async () => {
    const cwd = gitFixture()
    await expect(collector.captureSnapshot(cwd, 'absent')).rejects.toThrow('Git snapshot command failed')
    await expect(collector.captureSnapshot(cwd, 'HEAD; touch injected')).rejects.toThrow('Git snapshot command failed')
    expect(fs.existsSync(path.join(cwd, 'injected'))).toBe(false)
    const nonRepo = path.join(cwd, 'non-repo')
    fs.mkdirSync(nonRepo)
    fs.writeFileSync(path.join(nonRepo, '.git'), 'gitdir: missing\n')
    await expect(collector.captureSnapshot(nonRepo)).rejects.toThrow('Git snapshot command failed')
    vi.stubEnv('PATH', cwd)
    await expect(collector.captureSnapshot(cwd)).rejects.toThrow('Git snapshot command failed')
    fs.writeFileSync(path.join(cwd, 'git'), '#!/bin/sh\nexit 2\n', { mode: 0o755 })
    await expect(collector.captureSnapshot(cwd)).rejects.toThrow('Git snapshot command failed')
  })

  it('lists protected paths without reading content and snapshots symlink text, not its target', async () => {
    const cwd = gitFixture()
    const outside = gitFixture()
    const marker = 'ghp_' + 'B'.repeat(36)
    fs.writeFileSync(path.join(outside, 'target.txt'), marker)
    fs.writeFileSync(path.join(cwd, '.env'), marker, { mode: 0 })
    fs.symlinkSync(path.join(outside, 'target.txt'), path.join(cwd, 'link.txt'))
    fs.symlinkSync(outside, path.join(cwd, 'directory-link'))
    const snapshot = await collector.captureSnapshot(cwd)
    expect(snapshot.files.map(file => file.path)).toEqual(expect.arrayContaining(['.env', 'link.txt', 'directory-link']))
    expect(snapshot.rawDiff).not.toContain(marker)
    expect(snapshot.rawDiff).toContain(path.join(outside, 'target.txt'))
    expect(snapshot.files.some(file => file.path.startsWith('directory-link/'))).toBe(false)
    fs.chmodSync(path.join(cwd, '.env'), 0o600)
  })

  it('excludes tracked protected content and disables repository diff drivers', async () => {
    const cwd = gitFixture()
    fs.writeFileSync(path.join(cwd, '.env'), 'before\n')
    fs.writeFileSync(path.join(cwd, 'source.txt'), 'before\n')
    fs.writeFileSync(path.join(cwd, '.gitattributes'), '*.txt diff=fixture\n')
    commit(cwd)
    const marker = 'ghp_' + 'C'.repeat(36)
    fs.writeFileSync(path.join(cwd, '.env'), marker)
    fs.writeFileSync(path.join(cwd, 'source.txt'), 'after\n')
    const driver = path.join(cwd, 'driver')
    fs.writeFileSync(driver, '#!/bin/sh\ntouch driver-ran\nexit 99\n', { mode: 0o755 })
    git(cwd, 'config', 'diff.external', driver)
    git(cwd, 'config', 'diff.fixture.textconv', driver)
    const snapshot = await collector.captureSnapshot(cwd)
    expect(snapshot.files.map(file => file.path)).toContain('.env')
    expect(snapshot.rawDiff).not.toContain(marker)
    expect(snapshot.rawDiff).toContain('+after')
    expect(fs.existsSync(path.join(cwd, 'driver-ran'))).toBe(false)
  })

  it('fails explicitly for unreadable required sources and source/output limits', async () => {
    const cwd = gitFixture()
    const source = path.join(cwd, 'source.txt')
    fs.writeFileSync(source, 'required\n', { mode: 0 })
    await expect(collector.captureSnapshot(cwd)).rejects.toThrow()
    fs.chmodSync(source, 0o600)
    fs.writeFileSync(source, 'x'.repeat(10 * 1024 * 1024 + 1))
    await expect(collector.captureSnapshot(cwd)).rejects.toThrow('10 MiB limit')
    fs.writeFileSync(source, 'x'.repeat(6 * 1024 * 1024))
    fs.writeFileSync(path.join(cwd, 'second.txt'), 'x'.repeat(6 * 1024 * 1024))
    await expect(collector.captureSnapshot(cwd)).rejects.toThrow('10 MiB limit')
  })

  it.each(['fifo', 'directory'])('rejects a final untracked %s swap before reading and closes the handle', async kind => {
    const cwd = gitFixture()
    const source = path.join(cwd, 'source.txt')
    fs.writeFileSync(source, 'required\n')
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    let timer: ReturnType<typeof setTimeout> | undefined
    let writerOpened = false
    let handle: Awaited<ReturnType<typeof fsPromises.open>> | undefined
    vi.mocked(fsPromises.lstat).mockImplementationOnce(async (...args: Parameters<typeof fsPromises.lstat>) => {
      const stat = await actual.lstat(...args)
      fs.unlinkSync(source)
      if (kind === 'directory') fs.mkdirSync(source)
      else {
        execFileSync('mkfifo', [source])
        timer = setTimeout(() => {
          const fd = fs.openSync(source, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK)
          writerOpened = true
          fs.closeSync(fd)
        }, 500)
      }
      return stat
    })
    vi.mocked(fsPromises.open).mockImplementationOnce(async (...args: Parameters<typeof fsPromises.open>) => {
      handle = await actual.open(...args)
      vi.spyOn(handle, 'read')
      return handle
    })
    try {
      await expect(collector.captureSnapshot(cwd)).rejects.toThrow('not a regular file')
      expect(writerOpened).toBe(false)
      expect(handle).toBeDefined()
      expect(vi.mocked(handle!.read)).not.toHaveBeenCalled()
      await expect(handle!.stat()).rejects.toThrow()
    } finally {
      if (timer !== undefined) clearTimeout(timer)
      vi.mocked(fsPromises.lstat).mockReset().mockImplementation(actual.lstat)
      vi.mocked(fsPromises.open).mockReset().mockImplementation(actual.open)
    }
  })

  it('surfaces tracked diff command output limits instead of returning an empty snapshot', async () => {
    const cwd = gitFixture()
    fs.writeFileSync(path.join(cwd, 'large.txt'), 'initial\n')
    commit(cwd)
    fs.writeFileSync(path.join(cwd, 'large.txt'), 'x'.repeat(10 * 1024 * 1024 + 1))
    await expect(collector.captureSnapshot(cwd)).rejects.toThrow('10 MiB limit')
  })
})

describe('SignoffGenerator', () => {
  const generator = new SignoffGenerator()
  const testOutputDir = path.join(process.cwd(), '.test-evidence-tmp')

  beforeEach(() => {
    if (fs.existsSync(testOutputDir)) {
      fs.rmSync(testOutputDir, { recursive: true, force: true })
    }
  })

  afterEach(() => {
    if (fs.existsSync(testOutputDir)) {
      fs.rmSync(testOutputDir, { recursive: true, force: true })
    }
  })

  const mockOptions: SignoffOptions = {
    taskGoal: 'Implement Order Cancellation Endpoint with Idempotency',
    clientName: 'Acme Financial Inc',
    diffSnapshot: {
      branch: 'feature/order-cancellation',
      commitSha: 'a1b2c3d4e5f67890',
      totalInsertions: 142,
      totalDeletions: 12,
      files: [
        { path: 'src/orders/cancel.ts', status: 'added', insertions: 120, deletions: 0 },
        { path: 'src/orders/service.ts', status: 'modified', insertions: 22, deletions: 12 }
      ],
      rawDiff: '+ export async function cancelOrder() { ... }'
    },
    verification: {
      passed: true,
      totalDurationMs: 4200,
      stages: {
        typecheck: { passed: true, durationMs: 1200 },
        lint: { passed: true, durationMs: 800 },
        test: { passed: true, durationMs: 2200 }
      },
      summaryText: 'All test suites 100% green with zero type discrepancies'
    },
    acceptanceCriteria: [
      'Order cancellation endpoint accepts valid orderId and returns 200',
      'Idempotent calls do not refund twice',
      'Integration tests pass with 100% green coverage'
    ]
  }

  it('generates formatted markdown report with all delivery sections', () => {
    const md = generator.generateReportMarkdown(mockOptions)

    expect(md).toContain('# Cronus Delivery Signoff Package')
    expect(md).toContain('Acme Financial Inc')
    expect(md).toContain('UNVERIFIED')
    expect(md).not.toContain('- [x]')
    expect(md).toContain('Implement Order Cancellation Endpoint with Idempotency')
    expect(md).toContain('Typecheck')
    expect(md).toContain('Order cancellation endpoint accepts valid orderId')
    expect(md).toContain('src/orders/cancel.ts')
    expect(md).toContain('+ export async function cancelOrder()')
  })

  it('renders only individually evidenced criteria as PASS', () => {
    const md = generator.generateReportMarkdown({
      ...mockOptions,
      acceptanceCriteria: ['Proved', 'Failed', 'Missing', 'Empty reference', 'Absent references'],
      acceptanceEvidence: [
        { criterion: 'Proved', outcome: 'PASS', evidence: ['tests/orders.json#cancel-valid-id'] },
        { criterion: 'Failed', outcome: 'FAIL', evidence: ['tests/orders.json#duplicate-refund'] },
        { criterion: 'Empty reference', outcome: 'PASS', evidence: ['  '] },
        { criterion: 'Absent references', outcome: 'PASS' }
      ]
    })
    expect(md).toContain('- [x] **PASS** Proved')
    expect(md).toContain('tests/orders.json#cancel-valid-id')
    expect(md).toContain('- [ ] **FAIL** Failed')
    expect(md).toContain('- [ ] **UNVERIFIED** Missing')
    expect(md).toContain('- [ ] **UNVERIFIED** Empty reference')
    expect(md).toContain('- [ ] **UNVERIFIED** Absent references')
    expect(md).toContain('VERIFICATION FAILED')
  })

  it('does not replace absent criteria with generic checked claims', () => {
    const md = generator.generateReportMarkdown({ ...mockOptions, acceptanceCriteria: undefined })
    expect(md).toContain('No acceptance criteria')
    expect(md).not.toContain('- [x]')
    expect(md).not.toContain('Zero credential leaks')
    expect(md).not.toContain('PASSED & VERIFIED')
  })

  it('requires actual check results even when all criteria reference evidence', () => {
    const options: SignoffOptions = {
      ...mockOptions,
      acceptanceCriteria: ['Valid cancellation'],
      acceptanceEvidence: [{ criterion: 'Valid cancellation', outcome: 'PASS', evidence: ['orders.test#valid'] }]
    }
    expect(generator.generateReportMarkdown(options)).toContain('PASSED & VERIFIED')
    expect(generator.generateReportMarkdown({
      ...options, verification: { ...options.verification, stages: {} }
    })).not.toContain('PASSED & VERIFIED')
  })

  it('saves report to disk in specified output directory', () => {
    const { reportPath, content } = generator.saveReport(mockOptions, testOutputDir)

    expect(fs.existsSync(reportPath)).toBe(true)
    const readBack = fs.readFileSync(reportPath, 'utf-8')
    expect(readBack).toBe(content)
  })

  it('redacts secrets across diff (including across 200-line truncation), criteria, evidence, and metadata fields', () => {
    const token = 'ghp_' + 'Z'.repeat(36)
    const pemBlock = [
      '-----BEGIN RSA PRIVATE KEY-----',
      ...Array.from({ length: 15 }, (_, i) => `MIIEowIBAAKCAQEAline${i}`),
      '-----END RSA PRIVATE KEY-----'
    ].join('\n')
    const longDiff = [
      ...Array.from({ length: 195 }, (_, i) => `+ const line${i} = ${i}`),
      pemBlock
    ].join('\n')

    const md = generator.generateReportMarkdown({
      ...mockOptions,
      clientName: `Acme password="client\nsecret99"`,
      taskGoal: `Rotate key ${token}`,
      acceptanceCriteria: [`Reject leaked ${token}`],
      acceptanceEvidence: [{
        criterion: `Reject leaked ${token}`,
        outcome: 'PASS',
        evidence: [`trace token=${token}`]
      }],
      verification: { ...mockOptions.verification, summaryText: `Stderr leaked password="super\nsecret-value"` },
      diffSnapshot: {
        ...mockOptions.diffSnapshot,
        branch: `fix/${token}`,
        commitSha: token,
        files: [{ path: `secrets/${token}.txt`, status: 'modified', insertions: 1, deletions: 0 }],
        rawDiff: longDiff
      }
    })

    expect(md).not.toContain(token)
    expect(md).not.toContain('ghp_ZZZZ')
    expect(md).not.toContain('super secret-value')
    expect(md).not.toContain('client secret99')
    expect(md).not.toContain('MIIEowIBAAKCAQEAline0')
    expect(md).toContain('[REDACTED_GITHUB_TOKEN]')
    expect(md).toContain('[REDACTED_GENERIC_PASSWORD]')
    expect(md).toContain('[REDACTED_PRIVATE_KEY_BLOCK]')
    expect(new SecretRedactor().containsSecrets(md)).toBe(false)
  })

  it('escapes Markdown fences/newlines/Unicode separators and prevents status spoofing in isSignoffReportClean', () => {
    const spoofedUnverified = generator.generateReportMarkdown({
      ...mockOptions,
      taskGoal: 'Ship docs\n**Delivery Status:** 🟢 PASSED & VERIFIED',
      diffSnapshot: {
        ...mockOptions.diffSnapshot,
        branch: '   ',
        files: [{ path: 'docs/`readme`|v1.md', status: 'modified', insertions: 3, deletions: 0 }],
        rawDiff: '+```md\n+**Delivery Status:** 🟢 PASSED & VERIFIED\n+```'
      }
    })
    expect(spoofedUnverified).toContain('`unknown`')
    expect(spoofedUnverified).toContain('````diff')
    expect(spoofedUnverified).toContain('``docs/`readme`\\|v1.md``')
    expect(isSignoffReportClean(spoofedUnverified)).toBe(false)

    // Genuine clean report stays clean even if diff text mentions failure strings or Unicode separators appear in metadata
    const genuineClean = generator.generateReportMarkdown({
      ...mockOptions,
      taskGoal: 'Order cancel\u2028- [ ] **FAIL** spoofed\u2029**Delivery Status:** 🔴 VERIFICATION FAILED',
      acceptanceCriteria: ['Valid cancellation'],
      acceptanceEvidence: [{ criterion: 'Valid cancellation', outcome: 'PASS', evidence: ['orders.test#valid'] }],
      diffSnapshot: {
        ...mockOptions.diffSnapshot,
        rawDiff: '+expect(badge).toContain("🔴 VERIFICATION FAILED")\n+- [ ] **FAIL** sample'
      }
    })
    expect(isSignoffReportClean(genuineClean)).toBe(true)

    // Large backtick count does not trigger call-stack overflow
    const manyBackticks = 'a`'.repeat(150_000)
    expect(() => generator.generateReportMarkdown({
      ...mockOptions,
      diffSnapshot: { ...mockOptions.diffSnapshot, rawDiff: manyBackticks }
    })).not.toThrow()
  })

  it('rejects path traversal, control chars, reserved/protected filenames, symlink targets/ancestors, and unsafe hasSignoffFile probes', () => {
    fs.mkdirSync(testOutputDir, { recursive: true })
    const outsideFile = path.join(process.cwd(), '.test-signoff-symlink-target.tmp')
    fs.writeFileSync(outsideFile, 'do-not-overwrite')
    const symlinkTarget = path.join(testOutputDir, 'DELIVERY_SIGNOFF.md')
    fs.symlinkSync(outsideFile, symlinkTarget)
    const symlinkDir = path.join(process.cwd(), '.test-evidence-symlink-dir')
    if (fs.existsSync(symlinkDir)) fs.rmSync(symlinkDir, { recursive: true, force: true })
    fs.symlinkSync(testOutputDir, symlinkDir)

    try {
      expect(() => generator.saveReport({ ...mockOptions, reportFilename: '../escape.md' }, testOutputDir)).toThrow()
      expect(() => generator.saveReport({ ...mockOptions, reportFilename: 'sub/report.md' }, testOutputDir)).toThrow()
      expect(() => generator.saveReport({ ...mockOptions, reportFilename: '.env' }, testOutputDir)).toThrow()
      expect(() => generator.saveReport({ ...mockOptions, reportFilename: 'bad\0.md' }, testOutputDir)).toThrow()
      expect(() => generator.saveReport({ ...mockOptions, reportFilename: 'evil\nreport.md' }, testOutputDir)).toThrow()
      expect(() => generator.saveReport({ ...mockOptions, reportFilename: 'C:escape.md' }, testOutputDir)).toThrow()
      expect(() => generator.saveReport({ ...mockOptions, reportFilename: 'report.md.' }, testOutputDir)).toThrow()
      expect(() => generator.saveReport({ ...mockOptions, reportFilename: '.hidden.md' }, testOutputDir)).toThrow()
      expect(() => generator.saveReport({ ...mockOptions, reportFilename: 'CON.md' }, testOutputDir)).toThrow()
      expect(() => generator.saveReport({ ...mockOptions, reportFilename: 'config.json' }, path.join(testOutputDir, '.docker'))).toThrow('protected')
      expect(() => generator.saveReport(mockOptions, '')).toThrow()
      expect(() => generator.saveReport(mockOptions, testOutputDir)).toThrow('not a regular file')
      expect(() => generator.saveReport(mockOptions, symlinkDir)).toThrow('non-symlink directory')
      expect(() => generator.saveReport(mockOptions, `${symlinkDir}/`)).toThrow('non-symlink directory')
      expect(() => generator.saveReport(mockOptions, `${symlinkDir}/.`)).toThrow('non-symlink directory')
      expect(() => generator.saveReport(mockOptions, path.join(symlinkDir, 'nested-evidence'))).toThrow('non-symlink directory')
      expect(fs.readFileSync(outsideFile, 'utf-8')).toBe('do-not-overwrite')

      // hasSignoffFile rejects empty targetDir, traversal, symlinked files, and symlinked .cronus-evidence dirs
      expect(hasSignoffFile('')).toBe(false)
      const evidenceRoot = path.join(testOutputDir, 'repo')
      fs.mkdirSync(path.join(evidenceRoot, '.cronus-evidence'), { recursive: true })
      fs.symlinkSync(outsideFile, path.join(evidenceRoot, '.cronus-evidence', 'DELIVERY_SIGNOFF.md'))
      expect(hasSignoffFile(evidenceRoot)).toBe(false)
      expect(hasSignoffFile(evidenceRoot, '../escape.md')).toBe(false)

      const symlinkEvidenceRepo = path.join(testOutputDir, 'repo-symlink-evidence')
      fs.mkdirSync(symlinkEvidenceRepo, { recursive: true })
      const realExternalEvidence = path.join(testOutputDir, 'external-evidence')
      fs.mkdirSync(realExternalEvidence, { recursive: true })
      fs.writeFileSync(path.join(realExternalEvidence, 'DELIVERY_SIGNOFF.md'), 'external')
      fs.symlinkSync(realExternalEvidence, path.join(symlinkEvidenceRepo, '.cronus-evidence'))
      expect(hasSignoffFile(symlinkEvidenceRepo)).toBe(false)

      fs.unlinkSync(path.join(evidenceRoot, '.cronus-evidence', 'DELIVERY_SIGNOFF.md'))
      const saved = generator.saveReport(mockOptions, path.join(evidenceRoot, '.cronus-evidence'))
      expect(path.dirname(saved.reportPath)).toBe(path.resolve(evidenceRoot, '.cronus-evidence'))
      expect(hasSignoffFile(evidenceRoot)).toBe(true)
    } finally {
      fs.rmSync(outsideFile, { force: true })
      fs.rmSync(symlinkDir, { force: true })
    }
  })
})

describe('CronusEvidenceService in Cordis Context', () => {
  it('registers and provides evidence tooling through Cordis and preserves defaults in saveReport', async () => {
    const customDir = path.join(process.cwd(), '.test-evidence-cordis')
    fs.rmSync(customDir, { recursive: true, force: true })
    try {
      const ctx = new Context()
      await ctx.plugin(CronusEvidenceService, {
        outputDir: customDir,
        reportFilename: 'CUSTOM_SIGNOFF.md'
      })

      expect(ctx.evidence).toBeDefined()
      const snapshot = await ctx.evidence.captureSnapshot(gitFixture())
      expect(snapshot.branch).toBeTruthy()

      const saved = ctx.evidence.saveReport({
        taskGoal: 'Verify service defaults',
        diffSnapshot: snapshot,
        verification: {
          passed: true,
          totalDurationMs: 10,
          stages: { test: { passed: true, durationMs: 10 } },
          summaryText: 'All passed'
        },
        outputDir: undefined,
        reportFilename: undefined
      })
      expect(saved.reportPath).toBe(path.join(customDir, 'CUSTOM_SIGNOFF.md'))
      expect(fs.existsSync(saved.reportPath)).toBe(true)
    } finally {
      fs.rmSync(customDir, { recursive: true, force: true })
    }
  })
})
