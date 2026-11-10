import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createCronusKernel } from '../src/kernel.js'
import { SpecFreshnessEngine } from '../src/spec-freshness.js'

describe('Cronus Spec Freshness Engine', () => {
  it('captures initial fingerprint and verifies freshness when unchanged', async () => {
    const kernel = await createCronusKernel()
    const engine = new SpecFreshnessEngine(kernel)

    const tempDir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-freshness-test-'))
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

    const tempDir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-freshness-drift-'))
    try {
      fs.writeFileSync(path.join(tempDir, 'AGENTS.md'), '# Spec v1\nOriginal requirements.', 'utf-8')

      const baseline = engine.captureFingerprint(tempDir, 'Implement User Route')
      const savedPath = path.join(tempDir, '.cronus-evidence', 'spec-fingerprint.json')
      const savedBaseline = fs.readFileSync(savedPath, 'utf-8')

      // Drift spec mid-flight
      fs.writeFileSync(path.join(tempDir, 'AGENTS.md'), '# Spec v2\nSubstantive requirement change.', 'utf-8')

      const verification = engine.verifyFreshness(tempDir, baseline)
      expect(verification.fresh).toBe(false)
      expect(verification.driftedFiles).toContain('AGENTS.md')
      expect(verification.summary).toContain('Drift detected in 1 specification file')
      expect(fs.readFileSync(savedPath, 'utf-8')).toBe(savedBaseline)
      expect(engine.verifyFreshness(tempDir, baseline).fresh).toBe(false)
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })

  it('separates intended implementation topology from frozen requirements', async () => {
    const kernel = await createCronusKernel()
    const engine = new SpecFreshnessEngine(kernel)
    const dir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-topology-'))
    try {
      fs.writeFileSync(path.join(dir, 'README.md'), 'Requirement: expose a typed model')
      fs.writeFileSync(path.join(dir, 'model.ts'), 'export interface Initial { id: string }')
      const baseline = engine.captureFingerprint(dir, 'Add a model')
      fs.writeFileSync(path.join(dir, 'model.ts'), 'export interface Changed { id: string; name: string }')
      fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"implementation-dependency"}')
      const result = engine.verifyFreshness(dir, baseline)
      expect(result.fresh).toBe(true)
      expect(result.topologyDrifted).toBe(true)
      expect(result.currentHash).toBe(result.baselineHash)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('detects nested requirement deletion and retains historical baselines', async () => {
    const kernel = await createCronusKernel()
    const engine = new SpecFreshnessEngine(kernel)
    const dir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-nested-spec-'))
    try {
      fs.mkdirSync(path.join(dir, 'docs', 'requirements'), { recursive: true })
      const requirement = path.join(dir, 'docs', 'requirements', 'orders.md')
      fs.writeFileSync(requirement, 'No duplicate refunds')
      const baseline = engine.captureFingerprint(dir)
      fs.unlinkSync(requirement)
      expect(engine.verifyFreshness(dir, baseline).driftedFiles).toContain(path.join('docs', 'requirements', 'orders.md'))
      const next = engine.captureFingerprint(dir)
      const archive = path.join(dir, '.cronus-evidence', 'spec-baselines')
      expect(fs.existsSync(path.join(archive, `${baseline.combinedHash}.json`))).toBe(true)
      expect(fs.existsSync(path.join(archive, `${next.combinedHash}.json`))).toBe(true)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('surfaces unreadable requirement inputs instead of hashing an UNREADABLE sentinel', async () => {
    const kernel = await createCronusKernel()
    const engine = new SpecFreshnessEngine(kernel)
    const dir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-unreadable-spec-'))
    try {
      const requirement = path.join(dir, 'AGENTS.md')
      fs.writeFileSync(requirement, 'Required')
      const baseline = engine.captureFingerprint(dir)
      const read = fs.readFileSync
      const spy = vi.spyOn(fs, 'readFileSync').mockImplementation((...args: Parameters<typeof fs.readFileSync>) => {
        if (args[0] === requirement) throw new Error('EACCES')
        return read(...args)
      })
      try {
        expect(() => engine.verifyFreshness(dir, baseline)).toThrow('Cannot read required input')
      } finally {
        spy.mockRestore()
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('surfaces baseline persistence failures instead of claiming a saved baseline', async () => {
    const engine = new SpecFreshnessEngine(await createCronusKernel())
    const dir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-unsaved-spec-'))
    try {
      fs.writeFileSync(path.join(dir, '.cronus-evidence'), 'Not a writable evidence directory')
      expect(() => engine.captureFingerprint(dir)).toThrow('Cannot save requirement baseline')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
