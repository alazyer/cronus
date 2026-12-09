import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
import {
  createCronusKernel,
  DeliveryPipeline,
  AutoRepairEngine,
  loadCronusConfig,
  saveCronusConfig,
  getCronusConfigPath,
  hasCustomConfig,
  formatConfig,
  CronusDoctor,
  WorkspaceStatusInspector
} from '../src/index.js'

describe('Cronus CLI Evolution: Config, Doctor, Status, and Pipeline Enhancements', () => {
  describe('Cronus Config Management', () => {
    it('returns default config when no config file exists', () => {
      const tempDir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-conf-test-'))
      try {
        const loaded = loadCronusConfig(tempDir)
        expect(loaded.isDefault).toBe(true)
        expect(loaded.config.stages).toEqual(['typecheck', 'test'])
        expect(loaded.config.evidenceDir).toBe('.cronus-evidence')
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true })
      }
    })

    it('loads and merges custom cronus.config.json', () => {
      const tempDir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-conf-custom-'))
      try {
        const customConfig = {
          name: 'custom-client-app',
          version: '2.0',
          clientName: 'Acme Corp',
          stages: ['typecheck' as const],
          evidenceDir: '.custom-evidence',
          autoRepairMaxRetries: 5
        }
        saveCronusConfig(tempDir, customConfig)

        const loaded = loadCronusConfig(tempDir)
        expect(loaded.isDefault).toBe(false)
        expect(loaded.config.name).toBe('custom-client-app')
        expect(loaded.config.clientName).toBe('Acme Corp')
        expect(loaded.config.stages).toEqual(['typecheck'])
        expect(loaded.config.evidenceDir).toBe('.custom-evidence')
        expect(loaded.config.autoRepairMaxRetries).toBe(5)

        expect(getCronusConfigPath(tempDir)).toBe(path.join(tempDir, 'cronus.config.json'))

        const md = formatConfig(loaded)
        expect(md).toContain('Acme Corp')
        expect(md).toContain('.custom-evidence')
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true })
      }
    })

    it.each([
      ['invalid JSON', '{'],
      ['unknown level', '{"level":"L9"}'],
      ['null level', '{"level":null}'],
      ['non-object config', '[]'],
      ['unknown stage', '{"stages":["unknown"]}'],
      ['prototype pollution __proto__', '{"__proto__":{"polluted":true}}'],
      ['escaping relative evidenceDir', '{"evidenceDir":"../../outside"}'],
      ['escaping absolute evidenceDir', '{"evidenceDir":"/etc"}'],
      ['dot evidenceDir', '{"evidenceDir":"."}'],
      ['dot-dot lexical evidenceDir', '{"evidenceDir":"sub/../evidence"}'],
      ['backslash evidenceDir on POSIX', '{"evidenceDir":"a\\\\b"}'],
      ['protected .git evidenceDir', '{"evidenceDir":".git/hooks"}'],
      ['case-insensitive .GIT evidenceDir', '{"evidenceDir":".GIT/hooks"}'],
      ['protected .env evidenceDir', '{"evidenceDir":".env.local"}'],
      ['case-insensitive .Env evidenceDir', '{"evidenceDir":".Env.local"}'],
      ['config filename evidenceDir', '{"evidenceDir":"CRONUS.CONFIG.JSON"}'],
      ['config filename nested evidenceDir', '{"evidenceDir":"cronus.config.json/sub"}'],
      ['negative autoRepairMaxRetries', '{"autoRepairMaxRetries":-1}'],
      ['fractional autoRepairMaxRetries', '{"autoRepairMaxRetries":1.5}'],
      ['excessive autoRepairMaxRetries', '{"autoRepairMaxRetries":99}'],
      ['invalid protectedPaths type', '{"protectedPaths":"secrets"}'],
      ['invalid customRules type', '{"customRules":"no-eval"}'],
      ['empty customRules entry', '{"customRules":[""]}'],
      ['invalid review.mode', '{"review":{"mode":"bogus"}}'],
      ['unknown review key', '{"review":{"model":"m"}}'],
      ['unknown review.models key', '{"review":{"models":{"extra":"m"}}}'],
      ['empty review.models value', '{"review":{"models":{"security":""}}}'],
      ['non-string name', '{"name":123}'],
      ['NUL byte in clientName', '{"clientName":"Acme\\u0000Corp"}']
    ])('throws explicit errors for %s rather than falling back to defaults', (_label, content) => {
      const dir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-invalid-config-'))
      try {
        fs.writeFileSync(path.join(dir, 'cronus.config.json'), content)
        fs.writeFileSync(path.join(dir, '.cronusrc.json'), '{"level":"L1"}')
        expect(() => loadCronusConfig(dir)).toThrow('[Cronus Config] Invalid configuration')
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it('accurately reports hasCustomConfig, isolates default clones, and blocks symlink/size/save/markdown attacks', () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-conf-hardening-'))
      const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-conf-outside-'))
      try {
        // Bug fix: hasCustomConfig must be false when no config exists
        expect(hasCustomConfig(dir)).toBe(false)
        expect(getCronusConfigPath(dir)).toBeUndefined()

        // Default config clones must not share mutable array/object references globally
        const def1 = loadCronusConfig(dir)
        def1.config.stages?.push('lint')
        def1.config.protectedPaths?.push('mutated')
        def1.config.customRules?.push('mutated-rule')
        if (def1.config.review) def1.config.review.mode = 'hybrid'
        const def2 = loadCronusConfig(dir)
        expect(def2.config.stages).toEqual(['typecheck', 'test'])
        expect(def2.config.protectedPaths).toEqual([])
        expect(def2.config.customRules).toEqual([])
        expect(def2.config.review?.mode).toBe('heuristic')

        // Symlinked config file is rejected on load (no fallback to .cronusrc.json) and on save
        const outsideSecret = path.join(outsideDir, 'secret.json')
        fs.writeFileSync(outsideSecret, '{"level":"L1"}')
        fs.writeFileSync(path.join(dir, '.cronusrc.json'), '{"level":"L1"}')
        fs.symlinkSync(outsideSecret, path.join(dir, 'cronus.config.json'))
        expect(hasCustomConfig(dir)).toBe(false)
        expect(() => loadCronusConfig(dir)).toThrow('[Cronus Config] Invalid configuration')
        expect(() => saveCronusConfig(dir, { level: 'L2' })).toThrow('Refusing to overwrite non-regular config path')
        expect(fs.readFileSync(outsideSecret, 'utf-8')).toBe('{"level":"L1"}')
        fs.unlinkSync(path.join(dir, 'cronus.config.json'))

        // Directory-typed config path is rejected on load (no fallback) and save
        fs.mkdirSync(path.join(dir, 'cronus.config.json'))
        expect(hasCustomConfig(dir)).toBe(false)
        expect(() => loadCronusConfig(dir)).toThrow('[Cronus Config] Invalid configuration')
        expect(() => saveCronusConfig(dir, { level: 'L2' })).toThrow('Refusing to overwrite non-regular config path')
        fs.rmdirSync(path.join(dir, 'cronus.config.json'))
        fs.unlinkSync(path.join(dir, '.cronusrc.json'))

        // Symlinked evidenceDir and symlink/.. traversal (relative & absolute) are rejected
        fs.symlinkSync(outsideDir, path.join(dir, 'evil-evidence'))
        fs.writeFileSync(path.join(dir, 'cronus.config.json'), JSON.stringify({ evidenceDir: 'evil-evidence' }))
        expect(() => loadCronusConfig(dir)).toThrow('symlink or non-directory')
        fs.writeFileSync(path.join(dir, 'cronus.config.json'), JSON.stringify({ evidenceDir: `${dir}/evil-evidence/../pwned` }))
        expect(() => loadCronusConfig(dir)).toThrow('path segments')
        fs.writeFileSync(path.join(dir, 'cronus.config.json'), JSON.stringify({ evidenceDir: 'evil-evidence/../pwned' }))
        expect(() => loadCronusConfig(dir)).toThrow('path segments')
        fs.unlinkSync(path.join(dir, 'cronus.config.json'))

        // Invalid UTF-8 bytes in config file are rejected on load
        fs.writeFileSync(path.join(dir, 'cronus.config.json'), Buffer.from([0x7b, 0xff, 0x7d]))
        expect(() => loadCronusConfig(dir)).toThrow('valid UTF-8')
        fs.unlinkSync(path.join(dir, 'cronus.config.json'))

        // Oversized config (> 256 KiB) rejected on both load and save
        fs.writeFileSync(path.join(dir, 'cronus.config.json'), JSON.stringify({ name: 'x'.repeat(270 * 1024) }))
        expect(() => loadCronusConfig(dir)).toThrow('exceeds')
        fs.unlinkSync(path.join(dir, 'cronus.config.json'))

        const hugeValidArrays = {
          protectedPaths: Array.from({ length: 200 }, (_, i) => `p${i}-${'a'.repeat(900)}`),
          customRules: Array.from({ length: 200 }, (_, i) => `r${i}-${'b'.repeat(900)}`)
        }
        expect(() => saveCronusConfig(dir, hugeValidArrays)).toThrow('exceeds')
        expect(fs.existsSync(path.join(dir, 'cronus.config.json'))).toBe(false)

        // Non-plain objects and toJSON tricks are rejected by saveCronusConfig
        expect(() => saveCronusConfig(dir, new Date() as unknown as Record<string, never>))
          .toThrow('[Cronus Config] Invalid configuration')
        expect(() => saveCronusConfig(dir, { toJSON: () => 'hijacked' } as unknown as Record<string, never>))
          .toThrow('[Cronus Config] Invalid configuration')

        // Valid ..evidence directory name and legacy absolute evidenceDir inside targetDir normalize cleanly
        saveCronusConfig(dir, { evidenceDir: '..evidence', customRules: ['no-eval'] })
        expect(loadCronusConfig(dir).config.evidenceDir).toBe('..evidence')
        expect(loadCronusConfig(dir).config.customRules).toEqual(['no-eval'])
        fs.writeFileSync(path.join(dir, 'cronus.config.json'), JSON.stringify({ evidenceDir: path.join(dir, 'abs-evidence') }))
        expect(loadCronusConfig(dir).config.evidenceDir).toBe('abs-evidence')
        fs.unlinkSync(path.join(dir, 'cronus.config.json'))

        // saveCronusConfig validates schema before writing and preserves file permissions atomically
        expect(() => saveCronusConfig(dir, { evidenceDir: '../../escape' })).toThrow('[Cronus Config] Invalid configuration')
        expect(fs.existsSync(path.join(dir, 'cronus.config.json'))).toBe(false)

        const savedPath = saveCronusConfig(dir, { name: 'app', level: 'L4', review: { mode: 'hybrid', models: { security: 'model-a' } } })
        expect(hasCustomConfig(dir)).toBe(true)
        fs.chmodSync(savedPath, 0o600)
        saveCronusConfig(dir, { name: 'app-v2', level: 'L4', autoRepairMaxRetries: 2 })
        expect(fs.statSync(savedPath).mode & 0o777).toBe(0o600)

        // formatConfig sanitizes pipes, backticks, newlines, and closes empty code cells cleanly
        const formatted = formatConfig({
          isDefault: false,
          loadedFrom: '/tmp/foo\n| fake | row',
          config: {
            name: 'bad` | col |\n| evil | row',
            version: '1.0',
            clientName: 'Client `Corp`',
            stages: [],
            evidenceDir: '.cronus-evidence',
            autoRepairMaxRetries: 1,
            llmProvider: 'auto',
            llmModel: 'm',
            protectedPaths: ['a|b']
          }
        })
        expect(formatted).not.toContain('\n| evil | row')
        expect(formatted).not.toContain('\n| fake | row')
        expect(formatted).toContain('``bad` \\| col \\| \\| evil \\| row``')
        expect(formatted).toContain('| Verification Stages | ` ` |')
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
        fs.rmSync(outsideDir, { recursive: true, force: true })
      }
    })
  })

  describe('CronusDoctor', () => {
    it('runs diagnostic check on workspace and returns comprehensive scorecard', async () => {
      const kernel = await createCronusKernel()
      const doctor = new CronusDoctor(kernel)

      const report = await doctor.diagnose(process.cwd())

      expect(report.targetDir).toBe(process.cwd())
      expect(report.items.length).toBeGreaterThanOrEqual(7)
      expect(report.passedCount).toBeGreaterThan(0)

      const categories = report.items.map(i => i.category)
      expect(categories).toContain('Runtime')
      expect(categories).toContain('Toolchain')
      expect(categories).toContain('VCS')
      expect(categories).toContain('AI Synthesis')
      expect(categories).toContain('Security')

      const formatted = doctor.formatReport(report)
      expect(formatted).toContain('🩺 Cronus Diagnostic Doctor Scorecard')
      expect(formatted).toContain('Total Checks:')
    })
  })

  describe('WorkspaceStatusInspector', () => {
    it('inspects workspace topology, VCS, and signoff status', async () => {
      const kernel = await createCronusKernel()
      const inspector = new WorkspaceStatusInspector(kernel)
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-status-'))
      try {
        execFileSync('git', ['init', '-q'], { cwd: dir })
        fs.writeFileSync(path.join(dir, 'domain.ts'), 'export interface Domain { id: string }')
        const status = await inspector.inspect(dir)
        expect(status.targetDir).toBe(dir)
        expect(status.scannedFilesCount).toBeGreaterThan(0)
        expect(typeof status.auditSafe).toBe('boolean')
        expect(typeof status.uncommittedFilesCount).toBe('number')
        const formatted = inspector.formatStatus(status)
        expect(formatted).toContain('📊 Cronus Workspace Status')
        expect(formatted).toContain('Analyzed Files')
        expect(formatted).toContain('Pre-flight Audit')
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it('enforces configured blockedPatterns in WorkspaceStatusInspector for parity with executeAudit', async () => {
      const kernel = await createCronusKernel()
      const inspector = new WorkspaceStatusInspector(kernel)
      const pipeline = new DeliveryPipeline(kernel)
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-status-blocked-pattern-'))
      try {
        execFileSync('git', ['init', '-q'], { cwd: dir })
        saveCronusConfig(dir, {
          name: 'status-parity-app',
          blockedPatterns: ['FORBIDDEN_DEBUG_TOKEN=']
        })
        fs.writeFileSync(path.join(dir, 'index.ts'), 'export const cfg = "FORBIDDEN_DEBUG_TOKEN=enabled";\n')

        const audit = await pipeline.executeAudit(dir)
        const status = await inspector.inspect(dir)

        expect(audit.safe).toBe(false)
        expect(status.auditSafe).toBe(false)
        expect(status.auditIssues).toContain('Configured blocked pattern detected in diff: FORBIDDEN_DEBUG_TOKEN=')
        const formatted = inspector.formatStatus(status)
        expect(formatted).toContain('🔴 BLOCKED (Audit issues present)')
        expect(formatted).toContain('BLOCKED ❌')
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })
  })

  describe('DeliveryPipeline Auto-Repair Loop in runFullDeliveryLoop', () => {
    it('triggers auto-repair when Gate 4 fails and autoRepair is true', async () => {
      const kernel = await createCronusKernel()
      const pipeline = new DeliveryPipeline(kernel)

      let verifyCallCount = 0
      vi.spyOn(kernel.verifier, 'verify').mockImplementation(async () => {
        verifyCallCount++
        if (verifyCallCount === 1) {
          // Initial Gate 4 fails
          return {
            ok: false,
            totalDurationMs: 10,
            stages: {
              typecheck: { stage: 'typecheck', passed: false, durationMs: 10, command: 'tsc --noEmit', exitCode: 1, stdout: '', stderr: 'Type error' },
              test: { stage: 'test', passed: true, durationMs: 1, command: 'node --test', exitCode: 0, stdout: '', stderr: '' }
            },
            tsDiagnostics: [{ file: 'src/index.ts', line: 1, message: 'Type error' }],
            testFailures: [],
            feedbackPrompt: 'Fix type error',
            summary: 'Type check failed'
          }
        } else if (verifyCallCount === 2) {
          // Inside autoRepair baseline check
          return {
            ok: false,
            totalDurationMs: 10,
            stages: {
              typecheck: { stage: 'typecheck', passed: false, durationMs: 10, command: 'tsc --noEmit', exitCode: 1, stdout: '', stderr: 'Type error' },
              test: { stage: 'test', passed: true, durationMs: 1, command: 'node --test', exitCode: 0, stdout: '', stderr: '' }
            },
            tsDiagnostics: [{ file: 'src/index.ts', line: 1, message: 'Type error' }],
            testFailures: [],
            feedbackPrompt: 'Fix type error',
            summary: 'Type check failed'
          }
        } else {
          // After repair
          return {
            ok: true,
            totalDurationMs: 10,
            stages: {
              typecheck: { stage: 'typecheck', passed: true, durationMs: 10, command: 'tsc --noEmit', exitCode: 0, stdout: '', stderr: '' },
              test: { stage: 'test', passed: true, durationMs: 1, command: 'node --test', exitCode: 0, stdout: '', stderr: '' }
            },
            tsDiagnostics: [],
            testFailures: [],
            feedbackPrompt: '',
            summary: 'All checks passed'
          }
        }
      })

      // Mock LLM response to provide valid repair
      vi.spyOn(kernel.llm, 'generateText').mockResolvedValue(`
### FILE: src/dummy.ts
\`\`\`typescript
export const fixed = true;
\`\`\`
`)

      const tempDir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-loop-repair-'))
      try {
        execFileSync('git', ['init', '-q'], { cwd: tempDir })
        const loopRes = await pipeline.runFullDeliveryLoop({
          goal: 'Test Auto-Repair Feature',
          targetDir: tempDir,
          autoRepair: true,
          maxRetries: 1
        })

        expect(loopRes.autoRepaired).toBe(true)
        expect(loopRes.gate4.passed).toBe(true)
        expect(loopRes.success).toBe(true)
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true })
      }
    })

    it('enforces configured stages and autoRepairMaxRetries across AutoRepairEngine and DeliveryPipeline', async () => {
      const kernel = await createCronusKernel()
      const pipeline = new DeliveryPipeline(kernel)
      const repairEngine = new AutoRepairEngine(kernel)
      const tempDir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-config-stages-retries-'))

      try {
        execFileSync('git', ['init', '-q'], { cwd: tempDir })
        // Workspace only defines typecheck (no test script) and configures stages=['typecheck'], autoRepairMaxRetries=1
        fs.writeFileSync(path.join(tempDir, 'package.json'), JSON.stringify({
          name: 'typecheck-only-app',
          scripts: {
            typecheck: 'node -e "const s=require(\\"fs\\").readFileSync(\\"src/app.ts\\",\\"utf8\\"); if(s.includes(\\"BROKEN\\")){console.error(\\"src/app.ts(1,1): error TS2322: broken\\");process.exit(1)}"'
          }
        }))
        fs.writeFileSync(path.join(tempDir, 'cronus.config.json'), JSON.stringify({
          name: 'typecheck-only-app',
          version: '1.0',
          stages: ['typecheck'],
          autoRepairMaxRetries: 1
        }))
        fs.mkdirSync(path.join(tempDir, 'src'), { recursive: true })
        fs.writeFileSync(path.join(tempDir, 'src', 'app.ts'), 'export const v = "BROKEN"\n')

        vi.spyOn(kernel.llm, 'generateText').mockResolvedValueOnce(
          'FILE: src/app.ts\n```typescript\nexport const v = "FIXED"\n```'
        )

        // 1. AutoRepairEngine.repair() with no explicit stages or maxRetries must respect config.stages=['typecheck'] and config.autoRepairMaxRetries=1
        const repairRes = await repairEngine.repair({ targetDir: tempDir })
        expect(repairRes.fixed).toBe(true)
        expect(repairRes.iterations).toBe(1)
        expect(repairEngine.stateMachine.context.maxRetries).toBe(1)

        // 2. When repair fails in runFullDeliveryLoop with maxRetries omitted, it must stop after config.autoRepairMaxRetries (1) and report 1 in the DecisionCard
        fs.writeFileSync(path.join(tempDir, 'src', 'app.ts'), 'export const v = "BROKEN"\n')
        const llmSpy = vi.spyOn(kernel.llm, 'generateText').mockResolvedValue(
          'FILE: src/app.ts\n```typescript\nexport const v = "STILL_BROKEN"\n```'
        )
        llmSpy.mockClear()

        const failedLoop = await pipeline.runFullDeliveryLoop({
          goal: 'Verify Configured Max Retries',
          targetDir: tempDir,
          autoRepair: true
        })
        expect(failedLoop.success).toBe(false)
        expect(llmSpy).toHaveBeenCalledTimes(1)
        expect(failedLoop.decisionCard?.reason).toBe('exhausted_repair')
        expect(failedLoop.decisionCard?.situation).toContain('Auto-repair loop executed 1 iterations')
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true })
      }
    })
  })
})
