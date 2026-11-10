import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createCronusKernel } from '../src/kernel.js'
import { SpecFreshnessEngine } from '../src/spec-freshness.js'

describe('Cronus Spec Freshness Engine', () => {
  it('captures initial fingerprint and verifies freshness when unchanged', async () => {
    const kernel = await createCronusKernel()
    const engine = new SpecFreshnessEngine(kernel)

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-freshness-test-'))
    try {
      fs.writeFileSync(path.join(tempDir, 'AGENTS.md'), '# Spec v1\nMust have strict typing.', 'utf-8')
      fs.writeFileSync(path.join(tempDir, 'package.json'), JSON.stringify({ name: 'fresh-app' }), 'utf-8')

      const baseline = engine.captureFingerprint(tempDir, 'Implement Auth Feature')
      expect(baseline.goal).toBe('Implement Auth Feature')
      expect(baseline.combinedHash).toBeDefined()
      expect(baseline.specFilesHash['AGENTS.md']).toBeDefined()

      const verification = engine.verifyFreshness(tempDir, baseline)
      expect(verification.fresh).toBe(true)
      expect(verification.driftedFiles).toHaveLength(0)
      expect(verification.topologyDrifted).toBe(false)
      expect(verification.summary).toContain('Fresh')
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })

  it('detects requirement specification drift when AGENTS.md is altered', async () => {
    const kernel = await createCronusKernel()
    const engine = new SpecFreshnessEngine(kernel)

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-freshness-drift-'))
    try {
      fs.writeFileSync(path.join(tempDir, 'AGENTS.md'), '# Spec v1\nOriginal requirements.', 'utf-8')

      const baseline = engine.captureFingerprint(tempDir, 'Implement User Route')

      // Drift spec mid-flight
      fs.writeFileSync(path.join(tempDir, 'AGENTS.md'), '# Spec v2\nSubstantive requirement change.', 'utf-8')

      const verification = engine.verifyFreshness(tempDir, baseline)
      expect(verification.fresh).toBe(false)
      expect(verification.driftedFiles).toContain('AGENTS.md')
      expect(verification.summary).toContain('Drift detected in 1 specification file')
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })
})
