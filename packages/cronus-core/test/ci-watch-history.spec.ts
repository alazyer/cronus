import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { AutoRepairEngine } from '../src/auto-repair.js'
import { DeliveryPipeline } from '../src/delivery-pipeline.js'
import {
  createCronusKernel,
  DeliveryHistoryTracker,
  CronusCiRunner,
  CronusWatcher
} from '../src/index.js'

describe('Cronus CLI Evolution: CI, Watch, and History Engines', () => {
  let tempDir: string

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-ci-watch-test-'))
    execFileSync('git', ['init', '-q'], { cwd: tempDir })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    try {
      fs.rmSync(tempDir, { recursive: true, force: true })
    } catch {
      // ignore
    }
  })

  describe('DeliveryHistoryTracker', () => {
    it.each(['{broken', 'null', '{}', '[null]', '[{"id":"incomplete"}]'])(
      'rejects malformed history without replacing bytes: %s', content => {
        const filename = DeliveryHistoryTracker.getHistoryFilePath(tempDir)
        fs.mkdirSync(path.dirname(filename), { recursive: true })
        fs.writeFileSync(filename, content)
        expect(() => DeliveryHistoryTracker.getRecords(tempDir)).toThrow('[Cronus History]')
        expect(() => DeliveryHistoryTracker.recordRun(tempDir, {
          goal: 'Do not overwrite', passed: true, totalDurationMs: 1, tsErrorsCount: 0, testFailuresCount: 0
        })).toThrow('[Cronus History]')
        expect(fs.readFileSync(filename, 'utf8')).toBe(content)
      }
    )

    it('does not treat unreadable history as missing', () => {
      const filename = DeliveryHistoryTracker.getHistoryFilePath(tempDir)
      fs.mkdirSync(filename, { recursive: true })
      expect(() => DeliveryHistoryTracker.getRecords(tempDir)).toThrow('[Cronus History]')
      expect(() => DeliveryHistoryTracker.recordRun(tempDir, {
        goal: 'Unreadable', passed: true, totalDurationMs: 1, tsErrorsCount: 0, testFailuresCount: 0
      })).toThrow('[Cronus History]')
      expect(fs.statSync(filename).isDirectory()).toBe(true)
    })

    it('keeps diagnostic history bytes when atomic persistence fails', () => {
      const record = { goal: 'Recorded', passed: true, totalDurationMs: 1, tsErrorsCount: 0, testFailuresCount: 0 }
      DeliveryHistoryTracker.recordRun(tempDir, record)
      const filename = DeliveryHistoryTracker.getHistoryFilePath(tempDir)
      const before = fs.readFileSync(filename)
      vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('Write denied') })
      expect(() => DeliveryHistoryTracker.recordRun(tempDir, record)).toThrow('Cannot save history')
      expect(fs.readFileSync(filename)).toEqual(before)
    })

    it.each([false, true])('refuses oversized history publication without losing prior bytes (existing=%s)', existing => {
      const record = { goal: 'Recorded', passed: true, totalDurationMs: 1, tsErrorsCount: 0, testFailuresCount: 0 }
      const filename = DeliveryHistoryTracker.getHistoryFilePath(tempDir)
      if (existing) DeliveryHistoryTracker.recordRun(tempDir, record)
      const before = existing ? fs.readFileSync(filename) : undefined
      expect(() => DeliveryHistoryTracker.recordRun(tempDir, {
        ...record, goal: '界'.repeat(2 * 1024 * 1024)
      })).toThrow('4 MiB')
      if (before) {
        expect(fs.readFileSync(filename)).toEqual(before)
        expect(DeliveryHistoryTracker.getRecords(tempDir)).toHaveLength(1)
      } else {
        expect(fs.existsSync(path.dirname(filename))).toBe(false)
      }
    })

    it('rejects a final history symlink swap instead of reading a peer workspace', () => {
      const peer = fs.mkdtempSync(path.join(process.cwd(), '.cronus-history-peer-'))
      try {
        const record = DeliveryHistoryTracker.recordRun(tempDir, {
          goal: 'Recorded', passed: true, totalDurationMs: 1, tsErrorsCount: 0, testFailuresCount: 0
        })
        const filename = DeliveryHistoryTracker.getHistoryFilePath(tempDir)
        const outside = path.join(peer, 'history.json')
        const outsideBytes = JSON.stringify([{ ...record, goal: 'Outside workspace' }])
        fs.writeFileSync(outside, outsideBytes)
        let swapped = false
        const swap = () => {
          if (!swapped) {
            swapped = true
            fs.unlinkSync(filename)
            fs.symlinkSync(outside, filename)
          }
        }
        const readFile = fs.readFileSync
        vi.spyOn(fs, 'readFileSync').mockImplementation((...args: Parameters<typeof fs.readFileSync>) => {
          if (args[0] === filename) swap()
          return readFile(...args)
        })
        const open = fs.openSync
        vi.spyOn(fs, 'openSync').mockImplementation((...args: Parameters<typeof fs.openSync>) => {
          if (args[0] === filename) swap()
          return open(...args)
        })
        expect(() => DeliveryHistoryTracker.getRecords(tempDir)).toThrow('[Cronus History]')
        expect(readFile(outside, 'utf8')).toBe(outsideBytes)
        expect(fs.lstatSync(filename).isSymbolicLink()).toBe(true)
      } finally {
        fs.rmSync(peer, { recursive: true, force: true })
      }
    })

    it('bounds history growth after stat and closes the read descriptor', () => {
      DeliveryHistoryTracker.recordRun(tempDir, {
        goal: 'Recorded', passed: true, totalDurationMs: 1, tsErrorsCount: 0, testFailuresCount: 0
      })
      const filename = DeliveryHistoryTracker.getHistoryFilePath(tempDir)
      let grown = false
      const grow = () => {
        if (!grown) {
          grown = true
          fs.appendFileSync(filename, ' '.repeat(5 * 1024 * 1024))
        }
      }
      const readFile = fs.readFileSync
      vi.spyOn(fs, 'readFileSync').mockImplementation((...args: Parameters<typeof fs.readFileSync>) => {
        if (args[0] === filename) grow()
        return readFile(...args)
      })
      const read = fs.readSync
      let descriptor: number | undefined
      let bufferSize = 0
      vi.spyOn(fs, 'readSync').mockImplementation((...args: Parameters<typeof fs.readSync>) => {
        descriptor = args[0]
        bufferSize = args[1].byteLength
        grow()
        return read(...args)
      })
      expect(() => DeliveryHistoryTracker.getRecords(tempDir)).toThrow('4 MiB')
      expect(bufferSize).toBeLessThanOrEqual(4 * 1024 * 1024 + 1)
      expect(descriptor).toBeDefined()
      expect(() => fs.fstatSync(descriptor!)).toThrow()
    })

    it('supports legacy absolute evidenceDir without native path policy constraints', () => {
      const evidenceDir = path.join(tempDir, 'custom-evidence')
      fs.writeFileSync(path.join(tempDir, 'cronus.config.json'), JSON.stringify({ evidenceDir }))
      const record = DeliveryHistoryTracker.recordRun(tempDir, {
        goal: 'Custom evidence', passed: true, totalDurationMs: 1, tsErrorsCount: 0, testFailuresCount: 0
      })
      expect(DeliveryHistoryTracker.getRecords(tempDir)).toEqual([record])
      expect(fs.existsSync(path.join(evidenceDir, 'history.json'))).toBe(true)
    })

    it('records runs and calculates performance metrics', () => {
      expect(DeliveryHistoryTracker.getRecords(tempDir)).toHaveLength(0)

      DeliveryHistoryTracker.recordRun(tempDir, {
        goal: 'Feature 1',
        passed: true,
        totalDurationMs: 100,
        tsErrorsCount: 0,
        testFailuresCount: 0
      })

      DeliveryHistoryTracker.recordRun(tempDir, {
        goal: 'Feature 2',
        passed: false,
        totalDurationMs: 200,
        tsErrorsCount: 2,
        testFailuresCount: 1
      })

      const records = DeliveryHistoryTracker.getRecords(tempDir)
      expect(records).toHaveLength(2)
      expect(records[0]?.goal).toBe('Feature 1')
      expect(records[1]?.goal).toBe('Feature 2')

      const summary = DeliveryHistoryTracker.getSummary(tempDir)
      expect(summary.totalRuns).toBe(2)
      expect(summary.passedRuns).toBe(1)
      expect(summary.failedRuns).toBe(1)
      expect(summary.passRatePercent).toBe(50)
      expect(summary.avgDurationMs).toBe(150)

      const formatted = DeliveryHistoryTracker.formatSummary(summary)
      expect(formatted).toContain('50%')
      expect(formatted).toContain('Feature 1')
      expect(formatted).toContain('Feature 2')

      // Test getRunById and formatRun
      const runId = records[0]!.id
      const found = DeliveryHistoryTracker.getRunById(tempDir, runId)
      expect(found).toBeDefined()
      expect(found?.goal).toBe('Feature 1')

      const runMd = DeliveryHistoryTracker.formatRun(found!)
      expect(runMd).toContain(runId)
      expect(runMd).toContain('Feature 1')
      expect(runMd).toContain('PASSED ✅')
    })

    it.each([
      { name: 'CSI', controls: '\u001b[31m\u001b[0m' },
      { name: 'OSC', controls: '\u001b]52;c;c2FmZQ==\u0007\u001b]0;title\u001b\\' },
      { name: 'C0 and C1', controls: '\u0000\u0007\b\r\u001bZ\u007f\u0085\u009b2J\u009f' }
    ])('removes $name controls from history display without changing records', ({ controls }) => {
      DeliveryHistoryTracker.recordRun(tempDir, {
        id: controls + 'visible-id', goal: controls + 'Visible \u754c\nline\tcolumn',
        passed: true, totalDurationMs: 1, tsErrorsCount: 0, testFailuresCount: 0,
        decisionCardReason: controls + 'visible reason', blockers: [controls + 'visible blocker']
      })
      const filename = DeliveryHistoryTracker.getHistoryFilePath(tempDir)
      const before = fs.readFileSync(filename)
      const summary = DeliveryHistoryTracker.getSummary(tempDir)
      const detail = DeliveryHistoryTracker.formatRun(summary.records[0]!)
      for (const text of [detail, DeliveryHistoryTracker.formatSummary(summary)]) {
        expect(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(text)).toBe(false)
        expect(text.includes('Visible \u754c\nline\tcolumn')).toBe(true)
      }
      expect(detail.includes('visible-id')).toBe(true)
      expect(detail.includes('visible reason')).toBe(true)
      expect(detail.includes('visible blocker')).toBe(true)
      expect(before.equals(fs.readFileSync(filename))).toBe(true)
    })

    it.each([
      { name: 'overflowing totals', durations: [1e308, 1e308], expected: 1e308 },
      {
        name: 'maximum finite values',
        durations: [Number.MAX_VALUE, Number.MAX_VALUE, Number.MAX_VALUE],
        expected: Number.MAX_VALUE
      },
      {
        name: 'unequal overflowing values',
        durations: [Number.MAX_VALUE, Number.MAX_VALUE / 2],
        expected: Number.MAX_VALUE * 0.75
      },
      {
        name: 'ordinary half-ms rounding',
        durations: [2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 2, 2],
        expected: 2
      }
    ])('keeps history averages finite for $name', ({ durations, expected }) => {
      durations.forEach((totalDurationMs, index) => {
        DeliveryHistoryTracker.recordRun(tempDir, {
          id: `average-${index}`, goal: 'Average latency', passed: true,
          totalDurationMs, tsErrorsCount: 0, testFailuresCount: 0
        })
      })
      const summary = DeliveryHistoryTracker.getSummary(tempDir)
      expect(summary.avgDurationMs).toBe(expected)
      expect(DeliveryHistoryTracker.formatSummary(summary)).toContain(`Average Latency   : ${expected}ms`)
    })
  })

  describe('CronusCiRunner', () => {
    it.each([false, true])('refuses a linked CI report target (dangling=%s)', async dangling => {
      const kernel = await createCronusKernel()
      const runner = new CronusCiRunner(kernel)
      vi.spyOn(kernel.verifier, 'verify').mockResolvedValue({
        ok: true, totalDurationMs: 1, stages: {}, tsDiagnostics: [],
        testFailures: [], feedbackPrompt: '', summary: 'Clean'
      })
      const evidenceDir = path.join(tempDir, '.cronus-evidence')
      const peer = path.join(tempDir, 'peer.json')
      fs.mkdirSync(evidenceDir)
      if (!dangling) fs.writeFileSync(peer, '{"original":true}')
      const reportPath = path.join(evidenceDir, 'ci-report.json')
      fs.symlinkSync(peer, reportPath)

      await expect(runner.run(tempDir)).rejects.toThrow('not a regular file')
      expect(fs.lstatSync(reportPath).isSymbolicLink()).toBe(true)
      if (dangling) expect(fs.existsSync(peer)).toBe(false)
      else expect(fs.readFileSync(peer, 'utf8')).toBe('{"original":true}')
    })

    it('atomically replaces a hardlinked CI report without changing its peer', async () => {
      const kernel = await createCronusKernel()
      const runner = new CronusCiRunner(kernel)
      vi.spyOn(kernel.verifier, 'verify').mockResolvedValue({
        ok: true, totalDurationMs: 1, stages: {}, tsDiagnostics: [],
        testFailures: [], feedbackPrompt: '', summary: 'Clean'
      })
      const evidenceDir = path.join(tempDir, '.cronus-evidence')
      const peer = path.join(tempDir, 'peer.json')
      fs.mkdirSync(evidenceDir)
      fs.writeFileSync(peer, '{"original":true}', { mode: 0o644 })
      fs.linkSync(peer, path.join(evidenceDir, 'ci-report.json'))

      const result = await runner.run(tempDir)
      expect(fs.readFileSync(peer, 'utf8')).toBe('{"original":true}')
      expect(fs.statSync(peer).mode & 0o777).toBe(0o644)
      expect(fs.statSync(result.reportPath).mode & 0o777).toBe(0o600)
      expect(JSON.parse(fs.readFileSync(result.reportPath, 'utf8')).verification.summary).toBe('Clean')
    })

    it.each(['write', 'rename'])('preserves prior CI evidence on %s failure without publishing summary', async fault => {
      const kernel = await createCronusKernel()
      const runner = new CronusCiRunner(kernel)
      vi.spyOn(kernel.verifier, 'verify').mockResolvedValue({
        ok: true, totalDurationMs: 1, stages: {}, tsDiagnostics: [],
        testFailures: [], feedbackPrompt: '', summary: 'Clean'
      })
      const evidenceDir = path.join(tempDir, '.cronus-evidence')
      const reportPath = path.join(evidenceDir, 'ci-report.json')
      const summaryPath = path.join(tempDir, 'step-summary.md')
      fs.mkdirSync(evidenceDir)
      fs.writeFileSync(reportPath, '{"previous":true}')
      fs.writeFileSync(summaryPath, 'Previous summary')
      vi.stubEnv('GITHUB_STEP_SUMMARY', summaryPath)
      const failure = new Error(`CI ${fault} interrupted`)
      if (fault === 'write') {
        const write = fs.writeFileSync
        vi.spyOn(fs, 'writeFileSync').mockImplementation((file, data, options) => {
          if (typeof data === 'string' && data.includes('"verification"')) {
            write(file, '{"partial":', options)
            throw failure
          }
          return write(file, data, options)
        })
      } else {
        const rename = fs.renameSync
        vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
          if (to === reportPath) throw failure
          return rename(from, to)
        })
      }

      await expect(runner.run(tempDir)).rejects.toBe(failure)
      expect(fs.readFileSync(reportPath, 'utf8')).toBe('{"previous":true}')
      expect(fs.readFileSync(summaryPath, 'utf8')).toBe('Previous summary')
      expect(fs.readdirSync(evidenceDir).sort()).toEqual(['ci-report.json', 'history.json'])
    })

    it('publishes CI evidence to the configured absolute directory', async () => {
      const evidenceDir = path.join(tempDir, 'custom-evidence')
      fs.writeFileSync(path.join(tempDir, 'cronus.config.json'), JSON.stringify({ evidenceDir }))
      const kernel = await createCronusKernel()
      const runner = new CronusCiRunner(kernel)
      vi.spyOn(kernel.verifier, 'verify').mockResolvedValue({
        ok: true, totalDurationMs: 1, stages: {}, tsDiagnostics: [],
        testFailures: [], feedbackPrompt: '', summary: 'Configured'
      })

      const result = await runner.run(tempDir)
      expect(result.reportPath).toBe(path.join(evidenceDir, 'ci-report.json'))
      expect(fs.statSync(result.reportPath).mode & 0o777).toBe(0o600)
      expect(fs.existsSync(path.join(tempDir, '.cronus-evidence', 'ci-report.json'))).toBe(false)
      expect(JSON.parse(fs.readFileSync(result.reportPath, 'utf8')).verification.summary).toBe('Configured')
    })

    it('executes CI gate and writes structured ci-report.json', async () => {
      const kernel = await createCronusKernel()
      const ciRunner = new CronusCiRunner(kernel)

      // Mock verifier to pass
      vi.spyOn(kernel.verifier, 'verify').mockResolvedValueOnce({
        ok: true,
        totalDurationMs: 42,
        stages: {
          typecheck: { stage: 'typecheck', passed: true, durationMs: 20 },
          test: { stage: 'test', passed: true, durationMs: 22 }
        },
        tsDiagnostics: [],
        testFailures: [],
        feedbackPrompt: '',
        summary: 'All clean'
      })

      const summaryFile = path.join(tempDir, 'github_step_summary.md')
      process.env['GITHUB_STEP_SUMMARY'] = summaryFile

      try {
        const result = await ciRunner.run(tempDir)

        expect(result.passed).toBe(true)
        expect(fs.existsSync(result.reportPath)).toBe(true)
        expect(result.githubSummaryWritten).toBe(true)
        expect(fs.existsSync(summaryFile)).toBe(true)

        const summaryContent = fs.readFileSync(summaryFile, 'utf-8')
        expect(summaryContent).toContain('Cronus SDLC Quality Gate Report')
        expect(summaryContent).toContain('PASSED')

        const reportJson = JSON.parse(fs.readFileSync(result.reportPath, 'utf-8'))
        expect(reportJson.passed).toBe(true)
        expect(reportJson.verification.ok).toBe(true)
        expect(fs.statSync(result.reportPath).mode & 0o777).toBe(0o600)
      } finally {
        delete process.env['GITHUB_STEP_SUMMARY']
      }
    })

    it('redacts secrets in ci-report.json and annotations, escapes GitHub Actions commands, reports lint/unparsed stage failures, and blocks symlinked GITHUB_STEP_SUMMARY', async () => {
      const kernel = await createCronusKernel()
      const ciRunner = new CronusCiRunner(kernel)
      const rawSecret = 'ghp_' + 'Z'.repeat(36)

      vi.spyOn(kernel.verifier, 'verify').mockResolvedValueOnce({
        ok: false,
        totalDurationMs: 55,
        stages: {
          typecheck: {
            stage: 'typecheck',
            command: 'pnpm run typecheck',
            exitCode: 1,
            passed: false,
            durationMs: 25,
            stdout: '',
            stderr: `UNVERIFIED: typecheck crashed with token ${rawSecret}`
          },
          lint: {
            stage: 'lint',
            command: 'pnpm run lint',
            exitCode: 1,
            passed: false,
            durationMs: 15,
            stdout: `Lint error in src/a,b:c.ts with ${rawSecret}`,
            stderr: ''
          },
          test: {
            stage: 'test',
            command: 'pnpm run test',
            exitCode: 1,
            passed: false,
            durationMs: 15,
            stdout: '',
            stderr: `Test leaked ${rawSecret}`
          }
        },
        tsDiagnostics: [],
        testFailures: [
          {
            suite: 'src/evil,file:name\n::set-output.spec.ts',
            testName: 'handles 100% of tokens\r\n::error::injected',
            message: `Expected ${rawSecret} to be masked`
          }
        ],
        feedbackPrompt: `Fix ${rawSecret}`,
        summary: `FAIL: Verification failed (${rawSecret})`
      })

      const targetSummary = path.join(tempDir, 'outside-target.md')
      fs.writeFileSync(targetSummary, 'untouched', 'utf-8')
      const symlinkSummary = path.join(tempDir, 'symlink-summary.md')
      fs.symlinkSync(targetSummary, symlinkSummary)

      vi.stubEnv('GITHUB_ACTIONS', 'true')
      vi.stubEnv('GITHUB_STEP_SUMMARY', symlinkSummary)
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

      const result = await ciRunner.run(tempDir)
      expect(result.passed).toBe(false)
      expect(result.githubSummaryWritten).toBe(false)
      expect(fs.readFileSync(targetSummary, 'utf-8')).toBe('untouched')
      expect(warnSpy).toHaveBeenCalled()

      // Verify ci-report.json contains zero raw secrets
      const reportRaw = fs.readFileSync(result.reportPath, 'utf-8')
      expect(reportRaw).not.toContain(rawSecret)
      const reportJson = JSON.parse(reportRaw)
      expect(reportJson.verification.stages.typecheck.stderr).toContain('[REDACTED_')
      expect(reportJson.verification.stages.lint.stdout).toContain('[REDACTED_')
      expect(reportJson.verification.stages.test.stderr).toContain('[REDACTED_')
      expect(reportJson.verification.summary).toContain('[REDACTED_')

      // Verify GitHub Actions annotations are redacted, escaped against workflow injection, and cover lint + unparsed typecheck failure
      const loggedLines = logSpy.mock.calls.map(call => call.join(' '))
      const allLogged = loggedLines.join('\n')
      expect(allLogged).not.toContain(rawSecret)
      const errorAnnotations = loggedLines.filter(line => line.startsWith('::error'))
      expect(errorAnnotations.length).toBeGreaterThanOrEqual(3)
      for (const line of errorAnnotations) {
        expect(line).not.toContain('\n')
        expect(line).not.toContain('\r')
      }
      expect(errorAnnotations.some(line =>
        line.includes('file=src/evil%2Cfile%3Aname%0A%3A%3Aset-output.spec.ts') &&
        line.includes('100%25 of tokens%0D%0A::error::injected')
      )).toBe(true)
      expect(errorAnnotations.some(line => line.includes('Stage "typecheck" failed:'))).toBe(true)
      expect(errorAnnotations.some(line => line.includes('Stage "lint" failed:'))).toBe(true)

      // Verify summary markdown truthfully reports failed typecheck (even with 0 parsed tsDiagnostics) and failed lint stage
      const summaryMd = ciRunner.formatCiSummary(reportJson)
      expect(summaryMd).toContain('| Gate 4 | TypeScript Verification | ❌ Errors |')
      expect(summaryMd).toContain('| Gate 4 | Linter Verification | ❌ Errors |')
      expect(summaryMd).toContain('| Gate 4 | Test Suite Verification | ❌ Failures |')
    })
  })

  describe('CronusWatcher', () => {
    it.each([
      { filename: '.env', autoFix: false },
      { filename: '.env', autoFix: true },
      { filename: 'credentials.ts', autoFix: false },
      { filename: 'credentials.ts', autoFix: true }
    ])('blocks unsafe $filename before checks or repair (autoFix=$autoFix)', async ({ filename, autoFix }) => {
      const kernel = await createCronusKernel()
      const watcher = new CronusWatcher(kernel, tempDir)
      const secret = 'ghp_' + 'Q'.repeat(36)
      fs.writeFileSync(path.join(tempDir, filename), `export const token = "${secret}"`)
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      const verify = vi.spyOn(kernel.verifier, 'verify').mockResolvedValue({
        ok: !autoFix, totalDurationMs: 1, stages: {}, tsDiagnostics: [],
        testFailures: [], feedbackPrompt: '', summary: 'Watch checks'
      })
      const repair = vi.spyOn(AutoRepairEngine.prototype, 'repair').mockRejectedValue(new Error('Unexpected repair'))

      expect(await watcher.runCycle(autoFix)).toBe(false)
      expect(verify).not.toHaveBeenCalled()
      expect(repair).not.toHaveBeenCalled()
      expect(watcher.stateMachine.state).toBe('idle')
      expect(error).toHaveBeenCalledWith(expect.stringContaining('Verification and auto-repair blocked'))
      expect(log.mock.calls.flat().join('\n')).not.toContain('[Gate 4: GREEN]')
      expect(error.mock.calls.flat().join('\n')).not.toContain(secret)
    })

    it('allows a clean retry after an unsafe cycle', async () => {
      const kernel = await createCronusKernel()
      const watcher = new CronusWatcher(kernel, tempDir)
      const protectedFile = path.join(tempDir, '.env')
      fs.writeFileSync(protectedFile, 'UNSAFE=true')
      vi.spyOn(console, 'log').mockImplementation(() => {})
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const verify = vi.spyOn(kernel.verifier, 'verify').mockResolvedValue({
        ok: true, totalDurationMs: 1, stages: {}, tsDiagnostics: [],
        testFailures: [], feedbackPrompt: '', summary: 'Clean retry'
      })

      expect(await watcher.runCycle()).toBe(false)
      expect(verify).not.toHaveBeenCalled()
      fs.unlinkSync(protectedFile)
      expect(await watcher.runCycle()).toBe(true)
      expect(verify).toHaveBeenCalledTimes(1)
      expect(verify).toHaveBeenCalledWith({ cwd: tempDir, stages: ['typecheck', 'test'] })
      expect(watcher.stateMachine.state).toBe('idle')
    })

    it('propagates audit errors without checks or repair', async () => {
      const kernel = await createCronusKernel()
      const watcher = new CronusWatcher(kernel, tempDir)
      const failure = new Error('Cannot capture audit snapshot')
      vi.spyOn(console, 'log').mockImplementation(() => {})
      vi.spyOn(DeliveryPipeline.prototype, 'executeAudit').mockRejectedValue(failure)
      const verify = vi.spyOn(kernel.verifier, 'verify')
      const repair = vi.spyOn(AutoRepairEngine.prototype, 'repair')

      await expect(watcher.runCycle(true)).rejects.toBe(failure)
      expect(verify).not.toHaveBeenCalled()
      expect(repair).not.toHaveBeenCalled()
    })

    it('runs single verification cycle and cleans up properly', async () => {
      const kernel = await createCronusKernel()
      const watcher = new CronusWatcher(kernel, tempDir)

      vi.spyOn(kernel.verifier, 'verify').mockResolvedValueOnce({
        ok: true,
        totalDurationMs: 30,
        stages: {},
        tsDiagnostics: [],
        testFailures: [],
        feedbackPrompt: '',
        summary: 'Watch cycle clean'
      })

      const success = await watcher.runCycle()
      expect(success).toBe(true)

      const running = watcher.start({ debounceMs: 50 })
      expect(running).toBeDefined()
      running.close()
    })
  })
})
