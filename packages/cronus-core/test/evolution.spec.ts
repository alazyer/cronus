import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
import {
  createCronusKernel,
  DeliveryPipeline,
  loadCronusConfig,
  saveCronusConfig,
  getCronusConfigPath,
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
      ['unknown stage', '{"stages":["unknown"]}']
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
  })
})
