import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {
  createFdeKernel,
  DeliveryPipeline,
  loadFdeConfig,
  saveFdeConfig,
  formatConfig,
  FdeDoctor,
  WorkspaceStatusInspector
} from '../src/index.js'

describe('FDE CLI Evolution: Config, Doctor, Status, and Pipeline Enhancements', () => {
  describe('FDE Config Management', () => {
    it('returns default config when no config file exists', () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fde-conf-test-'))
      try {
        const loaded = loadFdeConfig(tempDir)
        expect(loaded.isDefault).toBe(true)
        expect(loaded.config.stages).toEqual(['typecheck', 'test'])
        expect(loaded.config.evidenceDir).toBe('.fde-evidence')
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true })
      }
    })

    it('loads and merges custom fde.config.json', () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fde-conf-custom-'))
      try {
        const customConfig = {
          name: 'custom-client-app',
          version: '2.0',
          clientName: 'Acme Corp',
          stages: ['typecheck' as const],
          evidenceDir: '.custom-evidence',
          autoRepairMaxRetries: 5
        }
        saveFdeConfig(tempDir, customConfig)

        const loaded = loadFdeConfig(tempDir)
        expect(loaded.isDefault).toBe(false)
        expect(loaded.config.name).toBe('custom-client-app')
        expect(loaded.config.clientName).toBe('Acme Corp')
        expect(loaded.config.stages).toEqual(['typecheck'])
        expect(loaded.config.evidenceDir).toBe('.custom-evidence')
        expect(loaded.config.autoRepairMaxRetries).toBe(5)

        const md = formatConfig(loaded)
        expect(md).toContain('Acme Corp')
        expect(md).toContain('.custom-evidence')
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true })
      }
    })
  })

  describe('FdeDoctor', () => {
    it('runs diagnostic check on workspace and returns comprehensive scorecard', async () => {
      const kernel = await createFdeKernel()
      const doctor = new FdeDoctor(kernel)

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
      expect(formatted).toContain('🩺 FDE Diagnostic Doctor Scorecard')
      expect(formatted).toContain('Total Checks:')
    })
  })

  describe('WorkspaceStatusInspector', () => {
    it('inspects workspace topology, VCS, and signoff status', async () => {
      const kernel = await createFdeKernel()
      const inspector = new WorkspaceStatusInspector(kernel)

      const status = await inspector.inspect(process.cwd())

      expect(status.targetDir).toBe(process.cwd())
      expect(status.scannedFilesCount).toBeGreaterThan(0)
      expect(typeof status.auditSafe).toBe('boolean')
      expect(typeof status.uncommittedFilesCount).toBe('number')

      const formatted = inspector.formatStatus(status)
      expect(formatted).toContain('📊 FDE Workspace Status')
      expect(formatted).toContain('Analyzed Files')
      expect(formatted).toContain('Pre-flight Audit')
    })
  })

  describe('DeliveryPipeline Auto-Repair Loop in runFullDeliveryLoop', () => {
    it('triggers auto-repair when Gate 4 fails and autoRepair is true', async () => {
      const kernel = await createFdeKernel()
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
              typecheck: { stage: 'typecheck', passed: false, durationMs: 10, errorOutput: 'Type error' }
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
              typecheck: { stage: 'typecheck', passed: false, durationMs: 10, errorOutput: 'Type error' }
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
              typecheck: { stage: 'typecheck', passed: true, durationMs: 10 }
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

      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fde-loop-repair-'))
      try {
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
